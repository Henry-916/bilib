import {
  CHAT_PORT,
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
import { runTurn, summarize } from '@/llm/agent';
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

  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error('[vsub] sidePanel behaviour', error));

  // A navigation invalidates everything we captured for that tab.
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) clearSniffedPayloads(tabId);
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
  });
});

type RouterMessage = Request | { type: 'PAGE_EVENT'; payload: PageMessage };

async function handleMessage(
  message: RouterMessage,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (message.type) {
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

    default:
      return { ok: false };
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
 * The MAIN-world hook is registered at runtime rather than declared in the
 * manifest so its lifetime is ours to control, and so a future settings toggle
 * can unregister it per-site without shipping a new manifest.
 */
async function registerInjectedScript(): Promise<void> {
  const id = 'vsub-injected';
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  } catch {
    // Not registered yet — the first install takes this path.
  }
  try {
    await chrome.scripting.registerContentScripts([
      {
        id,
        js: ['injected.js'],
        matches: ['https://*/*', 'http://*/*'],
        runAt: 'document_start',
        allFrames: true,
        world: 'MAIN',
      },
    ]);
  } catch (error) {
    console.error('[vsub] could not register the MAIN-world hook', error);
  }
}

/* --------------------------------------------------------------- chat port */

function attachChatPort(port: chrome.runtime.Port): void {
  const history: ChatMessage[] = [];
  let controller: AbortController | null = null;

  const emit = (event: ChatPortEvent) => {
    try {
      port.postMessage(event);
    } catch {
      // Panel closed mid-stream; the disconnect handler aborts the request.
    }
  };

  port.onMessage.addListener((command: ChatPortCommand) => {
    if (command.type === 'abort') {
      controller?.abort();
      return;
    }

    controller?.abort();
    controller = new AbortController();
    void runCommand(command, history, emit, controller.signal);
  });

  port.onDisconnect.addListener(() => controller?.abort());
}

async function runCommand(
  command: Extract<ChatPortCommand, { tabId: number }>,
  history: ChatMessage[],
  emit: (event: ChatPortEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  try {
    const provider = await getActiveProvider();
    if (!provider) {
      emit({ type: 'error', message: 'No model configured. Open the options page and add one.' });
      return;
    }

    const page = await probe(command.tabId);
    if (!page) {
      emit({ type: 'error', message: 'No video found on this tab.' });
      return;
    }

    const transcript = await loadTranscript(page.tid, page.vid);
    const prompt = {
      title: page.title,
      url: page.url,
      durationMs: page.durationMs,
      transcript,
    };

    if (command.type === 'summarize') {
      if (!transcript) {
        emit({ type: 'error', message: 'Load a transcript first.' });
        return;
      }
      const settings = await getSettings();
      await summarize(transcript, {
        provider,
        emit,
        signal,
        language: settings.language === 'zh-CN' ? 'Chinese' : 'English',
      });
      return;
    }

    await runTurn(history, command.text, {
      provider,
      prompt,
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
  } catch (error) {
    if ((error as Error).name === 'AbortError') return;
    emit({ type: 'error', message: (error as Error).message });
  }
}
