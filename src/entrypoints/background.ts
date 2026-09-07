import {
  ASR_PORT,
  CHAT_PORT,
  type AsrPortCommand,
  type AsrPortEvent,
  type ChatPortCommand,
  type ChatPortEvent,
  type PageMessage,
  type PageVideo,
  type Request,
  type VideoState,
} from '@/core/messaging';
import {
  getActiveProvider,
  getSettings,
  loadTranscript,
  loadVideoInfo,
  saveTranscript,
  saveVideoInfo,
  setSettings,
} from '@/core/storage';
import { capture, clearSniffedPayloads, recordSniffedPayload } from '@/capture';
import { injectionMatches, SUPPORTED_MATCHES } from '@/core/sites';
import { runTurn, summarize } from '@/llm/agent';
import { repairHistory, trimHistory } from '@/llm/history';
import * as asr from '@/asr/session';
import * as mcp from '@/mcp/client';
import { CALLBACK_PATH, completeAuthorize } from '@/mcp/oauth';
import type { ChatMessage } from '@/llm/openai-compat';

/**
 * Service worker: message router, capture orchestrator, and agent host.
 *
 * MV3 evicts this worker aggressively, so nothing that must survive a request
 * is kept in module scope — only the sniffed subtitle payloads, which are
 * cheap to rebuild by reloading the page. Anything durable goes to
 * chrome.storage.local. Playback position is read from the tab on demand
 * rather than pushed on a timer, which would keep this worker alive forever.
 */

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    void registerInjectedScript();
  });
  chrome.runtime.onStartup.addListener(() => {
    void registerInjectedScript();
  });

  // The site list is a setting, so the registration has to follow it. Storage
  // events are the only notification that survives this worker being evicted
  // between the options page saving and anything else happening.
  chrome.storage.local.onChanged.addListener((changes) => {
    if (!changes['settings']) return;
    const before = (changes['settings'].oldValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    const after = (changes['settings'].newValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    if (JSON.stringify(before) !== JSON.stringify(after)) void registerInjectedScript();
  });

  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error('[vsub] sidePanel behaviour', error));

  // A navigation invalidates everything we captured for that tab.
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) clearSniffedPayloads(tabId);
  });

  // Watches the address bar of the OAuth tab for the redirect back.
  //
  // Registered here — which is top level for the worker, run again on every
  // restart — rather than inside the connect handler: a listener added from
  // inside an async call is lost the moment the worker is evicted, and the
  // user would authorize with nobody left to catch the code.
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    const url = changeInfo.url;
    // Cheap gate: almost every tab update stops here without touching storage.
    // Matched on the path itself rather than anywhere in the URL — a perfectly
    // ordinary page carrying `?next=/vsub-mcp-oauth` is not our callback, and
    // navigating it away would be someone else's page vanishing.
    if (!url || !isCallbackUrl(url)) return;

    void completeAuthorize(url).then((result) => {
      // Not ours after all: no pending request, or a callback from a different
      // authorization. Leave the tab alone.
      if (!result.ok && result.noPending) return;
      if (!result.ok) console.warn('[vsub/mcp] authorization failed', result.error);
      const page = result.ok
        ? 'oauth-callback.html?status=ok'
        : `oauth-callback.html?status=error&message=${encodeURIComponent(result.error)}`;
      // The extension navigating to its own page is allowed; only web-initiated
      // navigations into extension pages are blocked.
      chrome.tabs.update(tabId, { url: chrome.runtime.getURL(page) }).catch(() => {
        // The user may have closed the tab already.
      });
    });
  });
  chrome.tabs.onRemoved.addListener((tabId) => clearSniffedPayloads(tabId));

  chrome.runtime.onMessage.addListener((message: RouterMessage, sender, sendResponse) => {
    // Returning true keeps the response channel open for the async work below.
    void handleMessage(message, sender).then(sendResponse, (error: unknown) => {
      console.error('[vsub] handler failed', message.type, error);
      sendResponse({ ok: false, error: String(error) });
    });
    return true;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === CHAT_PORT) attachChatPort(port);
    if (port.name === ASR_PORT) attachAsrPort(port);
  });
});

type RouterMessage =
  | Request
  | { type: 'PAGE_EVENT'; payload: PageMessage }
  /** A recorded slice from the offscreen document. */
  | { type: 'ASR_SLICE'; index: number; startedAt: number; mimeType: string; base64: string };

async function handleMessage(
  message: RouterMessage,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (message.type) {
    case 'ASR_SLICE':
      await asr.handleSlice(message);
      return { ok: true };

    case 'PAGE_EVENT': {
      const tabId = sender.tab?.id;
      if (tabId != null && message.payload.kind === 'subtitle-payload') {
        recordSniffedPayload(tabId, message.payload);
      }
      return { ok: true };
    }

    case 'GET_VIDEO_STATE': {
      const tabId = message.tabId ?? (await activeTabId());
      if (tabId == null) return { video: null, transcript: null, currentMs: 0 } satisfies VideoState;

      const page = await probe(tabId);
      if (!page) return { video: null, transcript: null, currentMs: 0 } satisfies VideoState;

      const stored = await loadVideoInfo(page.tid, page.vid);
      const video = {
        tid: page.tid,
        vid: page.vid,
        url: page.url,
        title: page.title,
        durationMs: page.durationMs,
        needLoginSubtitle: stored?.needLoginSubtitle,
      };
      await saveVideoInfo(video);

      return {
        video,
        transcript: await loadTranscript(page.tid, page.vid),
        currentMs: page.currentMs,
      } satisfies VideoState;
    }

    case 'FETCH_TRANSCRIPT': {
      const page = await probe(message.tabId);
      if (!page) return { ok: false, reason: 'no-video' };

      if (!message.force) {
        const cached = await loadTranscript(page.tid, page.vid);
        if (cached) return { ok: true, transcript: cached };
      }

      const settings = await getSettings();
      const result = await capture(message.tabId, page, settings.language);

      // The flag describes the video, not this one attempt, so both outcomes
      // write it: signing in and fetching successfully has to clear it again.
      // It is also written unconditionally rather than only over an existing
      // record — the first fetch is exactly when the panel has nothing else to
      // go on, so dropping it there defeats the purpose.
      const stored = await loadVideoInfo(page.tid, page.vid);
      await saveVideoInfo({
        ...stored,
        // The page is the fresher source for everything except the flag.
        tid: page.tid,
        vid: page.vid,
        url: page.url,
        title: page.title,
        durationMs: page.durationMs,
        needLoginSubtitle: !result.ok && result.reason === 'login-required',
      });

      if (result.ok) await saveTranscript(result.transcript);
      return result;
    }

    case 'SEEK':
      await chrome.tabs.sendMessage(message.tabId, { type: 'CS_SEEK', ms: message.ms });
      return { ok: true };

    case 'GET_SETTINGS':
      return getSettings();

    case 'SET_SETTINGS':
      await setSettings(message.settings);
      return { ok: true };

    case 'MCP_CONNECT':
      return mcp.connect(message.server);

    case 'MCP_TEST':
      return mcp.test(message.server);

    case 'MCP_DISCONNECT':
      await mcp.disconnect(message.serverId);
      return { ok: true };

    case 'MCP_STATUS':
      return mcp.status(message.serverId);

    default:
      return { ok: false };
  }
}

/** The redirect lands on this exact path; a query string may follow. */
function isCallbackUrl(url: string): boolean {
  try {
    return new URL(url).pathname === CALLBACK_PATH;
  } catch {
    return false;
  }
}

async function activeTabId(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id;
}

async function probe(tabId: number): Promise<PageVideo | null> {
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: 'CS_PROBE_VIDEO' })) as PageVideo | null;
  } catch {
    // No content script on this page (chrome://, the web store, a PDF viewer).
    return null;
  }
}

/**
 * Registers the capture scripts for the sites they are allowed on.
 *
 * The MAIN-world hook has to be registered at runtime rather than declared in
 * the manifest: it patches `fetch` and `XMLHttpRequest` in the page's own
 * realm, and the set of sites it may do that on is a user setting.
 *
 * The ISOLATED content script is declared statically for YouTube and Bilibili
 * (see `content.ts`); a second, runtime registration extends it to the sites
 * the user added. Both scripts refuse to initialise twice, so an overlap
 * between the two registrations is harmless.
 */
async function registerInjectedScript(): Promise<void> {
  const hookId = 'vsub-injected';
  const contentId = 'vsub-content-extra';

  const settings = await getSettings();
  const matches = injectionMatches(settings.extraSites);
  const extras = matches.filter((m) => !(SUPPORTED_MATCHES as readonly string[]).includes(m));

  // One id at a time: Chrome rejects the whole call if any id in it is not
  // currently registered, which would leave the hook registered against its
  // old match list — silently, since the register below then fails on a
  // duplicate id.
  for (const id of [hookId, contentId]) {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    } catch {
      // Not registered — the first install, or no extra sites last time.
    }
  }

  const scripts: chrome.scripting.RegisteredContentScript[] = [
    {
      id: hookId,
      js: ['injected.js'],
      matches,
      runAt: 'document_start',
      // Embedded players live in iframes, and the hook has to be inside the
      // frame that makes the request.
      allFrames: true,
      world: 'MAIN',
    },
  ];

  if (extras.length > 0) {
    scripts.push({
      id: contentId,
      js: ['content-scripts/content.js'],
      matches: extras,
      runAt: 'document_idle',
      allFrames: false,
    });
  }

  try {
    await chrome.scripting.registerContentScripts(scripts);
  } catch (error) {
    console.error('[vsub] could not register the capture scripts', error);
  }
}

/* ---------------------------------------------------------------- asr port */

/**
 * Speech recognition, over its own port.
 *
 * A port rather than a one-shot message for the same reason chat uses one: a
 * run takes minutes, and an open port is what stops MV3 from evicting the
 * worker in the middle of it.
 */
function attachAsrPort(port: chrome.runtime.Port): void {
  const emit = (event: AsrPortEvent) => {
    try {
      port.postMessage(event);
    } catch {
      // Panel closed; the disconnect handler stops the run.
    }
  };

  port.onMessage.addListener((command: AsrPortCommand) => {
    if (command.type === 'stop') {
      void asr.stop();
      return;
    }

    void (async () => {
      const page = await probe(command.tabId);
      if (!page) {
        emit({ type: 'error', message: '这个标签页上没找到视频。' });
        return;
      }
      const settings = await getSettings();
      await asr.start(command.tabId, page, settings, (event) => {
        // Recognised subtitles are worth keeping whether or not the panel is
        // still open, so they are saved here rather than by the panel.
        if (event.type === 'done') void saveTranscript(event.transcript);
        emit(event);
      });
    })();
  });

  port.onDisconnect.addListener(() => {
    void asr.stop();
  });
}

/* --------------------------------------------------------------- chat port */

function attachChatPort(port: chrome.runtime.Port): void {
  const history: ChatMessage[] = [];
  let controller: AbortController | null = null;
  /**
   * Which turn owns `history`.
   *
   * Aborting does not stop `runTurn` where it stands: it may be suspended
   * awaiting a tool — an MCP call can take seconds — and when it resumes it
   * carries on appending. Without an owner check it would write `tool` messages
   * into the array the *next* turn is already using, and its cleanup would then
   * trim away that turn's own messages.
   */
  let generation = 0;

  const emit = (event: ChatPortEvent) => {
    try {
      port.postMessage(event);
    } catch {
      // Panel closed mid-stream; the disconnect handler aborts the request.
    }
  };

  // MCP calls that are waiting for the user to say yes. The port is what keeps
  // this worker alive while they wait, which is the whole reason the prompt
  // lives in the panel rather than in a popup window.
  const awaitingConfirm = new Map<string, (ok: boolean) => void>();

  const settleAll = () => {
    for (const [, answer] of awaitingConfirm) answer(false);
    awaitingConfirm.clear();
  };

  const confirm = (call: { id: string; name: string; display: string; args: string; write: boolean }) =>
    new Promise<boolean>((resolve) => {
      awaitingConfirm.set(call.id, resolve);
      emit({ type: 'tool-confirm', ...call });
    });

  port.onMessage.addListener((command: ChatPortCommand) => {
    if (command.type === 'confirm') {
      const answer = awaitingConfirm.get(command.id);
      awaitingConfirm.delete(command.id);
      answer?.(command.ok);
      return;
    }

    if (command.type === 'abort') {
      // Anything still waiting was part of the turn being abandoned.
      settleAll();
      controller?.abort();
      return;
    }

    settleAll();
    controller?.abort();
    controller = new AbortController();

    const mine = ++generation;
    void runCommand(command, history, emit, controller.signal, confirm, () => mine === generation);
  });

  port.onDisconnect.addListener(() => {
    // A closed panel cannot consent to anything.
    settleAll();
    controller?.abort();
  });
}

/** Replaces a history's contents while keeping the array the callers hold. */
function rewrite(history: ChatMessage[], next: ChatMessage[]): void {
  if (next !== history) history.splice(0, history.length, ...next);
}

async function runCommand(
  command: Extract<ChatPortCommand, { tabId: number }>,
  history: ChatMessage[],
  emit: (event: ChatPortEvent) => void,
  signal: AbortSignal,
  confirm: (call: {
    id: string;
    name: string;
    display: string;
    args: string;
    write: boolean;
  }) => Promise<boolean>,
  /** False once a later command has taken over the history. */
  owns: () => boolean,
): Promise<void> {
  // Declared out here so the abort handler can salvage it. Null until the turn
  // actually starts, which is what tells the handler there is nothing to save.
  let working: ChatMessage[] | null = null;

  try {
    const provider = await getActiveProvider();
    if (!provider) {
      emit({ type: 'error', message: '还没有配置模型，请到设置页加一个。' });
      return;
    }

    const page = await probe(command.tabId);
    if (!page) {
      emit({ type: 'error', message: '这个标签页上没找到视频。' });
      return;
    }

    const transcript = await loadTranscript(page.tid, page.vid);
    const prompt = {
      title: page.title,
      url: page.url,
      durationMs: page.durationMs,
      transcript,
    };

    const settings = await getSettings();

    if (command.type === 'summarize') {
      if (!transcript) {
        emit({ type: 'error', message: '请先抓取字幕。' });
        return;
      }
      await summarize(transcript, {
        provider,
        emit,
        signal,
        language: settings.language === 'zh-CN' ? 'Chinese' : 'English',
      });
      return;
    }

    // Both of these are about the request we are *about* to send: drop an
    // abandoned tool round left by a previous abort, then shed the oldest
    // turns so a long conversation does not re-send every transcript excerpt
    // it has ever pulled.
    rewrite(history, trimHistory(repairHistory(history)));

    // The turn works on its own array and only writes back if it still owns
    // the conversation. An aborted turn that is still suspended in a tool call
    // therefore appends to a copy nobody reads, instead of interleaving its
    // leftovers with whatever replaced it.
    working = [...history];

    // A broken MCP server must not take the chat down with it, so the tool
    // list is best-effort and an empty one just means no MCP this turn.
    const schemas = settings.mcpServers.length > 0 ? await mcp.getTools(settings.mcpServers) : [];

    await runTurn(working, command.text, {
      provider,
      prompt,
      mcp: {
        schemas,
        owns: mcp.isMcpTool,
        needsConfirm: mcp.needsConfirm,
        describe: (name) => mcp.describeTool(name) ?? { display: name, write: false },
        call: mcp.callTool,
      },
      confirm,
      tools: {
        tabId: command.tabId,
        transcript,
        title: page.title,
        durationMs: page.durationMs,
        url: page.url,
        currentMs: page.currentMs,
      },
      emit,
      signal,
    });

    if (owns()) rewrite(history, working);
  } catch (error) {
    if ((error as Error).name === 'AbortError') {
      // The turn stopped somewhere in the middle. Tidy up now rather than
      // leaving a half-written round for the next request to trip over — the
      // panel may well be closing, and this history dies with it either way.
      // Keep what the abandoned turn managed to say, but only while it is
      // still the current one; a superseded turn's leftovers are discarded.
      if (working && owns()) rewrite(history, repairHistory(working));
      return;
    }
    emit({ type: 'error', message: (error as Error).message });
  }
}
