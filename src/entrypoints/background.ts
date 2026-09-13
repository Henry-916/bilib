import {
  ASR_PORT,
  CHAT_PORT,
  TRANSLATE_PORT,
  type AsrPortCommand,
  type AsrPortEvent,
  type ChatAttachment,
  type ChatPortCommand,
  type ChatPortEvent,
  type ConversationMessage,
  type PageMessage,
  type PageVideo,
  type Request,
  errorReply,
  type TranslatePortCommand,
  type TranslatePortEvent,
  type VideoState,
} from '@/core/messaging';
import {
  getSettings,
  loadTranscript,
  loadVideoInfo,
  saveTranscript,
  saveVideoInfo,
  setSettings,
  updateSettings,
  clearTranscriptCache,
} from '@/core/storage';
import { dbClear, STORES } from '@/core/db';
import * as conversationRepository from '@/core/repositories/conversations';
import * as projectRepository from '@/core/repositories/projects';
import * as sourceRepository from '@/core/repositories/sources';
import {
  clearTranscriptsFromDB,
  getTranscriptsStats,
  loadTranscriptFromDB,
  saveTranscriptToDB,
} from '@/core/repositories/transcripts';
import {
  clearKnowledgeBase,
  deleteKnowledgeDocument,
  getKnowledgeStats,
  indexVideoTranscript,
  listKnowledgeDocuments,
  searchKnowledgeChunks,
} from '@/core/repositories/knowledge';
import { batchTranslate } from '@/core/translation';
import { capture, clearSniffedPayloads, recordSniffedPayload } from '@/capture';
import {
  autoIndexTranscript,
  clearAutoIndexStatus,
  getAutoIndexStatus,
  recordManualIndexSuccess,
  resetAutoIndexStateForTesting,
  trackPendingAutoIndex,
  waitForPendingAutoIndex,
} from '@/core/auto-index';
import { dynamicExtraMatches, injectionMatches, SUPPORTED_MATCHES } from '@/core/sites';
import { runTurn, summarize } from '@/llm/agent';
import { repairHistory, trimHistory } from '@/llm/history';
import * as asr from '@/asr/session';
import type { AsrMediaEventMessage, AsrSliceMessage } from '@/asr/protocol';
import * as mcp from '@/mcp/client';
import { CALLBACK_PATH, completeAuthorize } from '@/mcp/oauth';
import type { ChatMessage, ToolSchema } from '@/llm/openai-compat';
import type { VideoInfo } from '@/core/transcript';

/**
 * Service worker: message router, capture orchestrator, and agent host.
 *
 * Durable state belongs in chrome.storage.local or IndexedDB, and sniffed subtitle
 * payloads live in chrome.storage.session. The only state kept in worker memory
 * is the cheap, per-port in-memory chat history.
 */

export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener(() => {
    void registerInjectedScript();
  });

  chrome.runtime.onStartup.addListener(() => {
    void registerInjectedScript();
  });

  chrome.storage.local.onChanged.addListener((changes) => {
    if (!changes.settings) return;
    const before =
      (changes.settings.oldValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    const after =
      (changes.settings.newValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    if (JSON.stringify(before) !== JSON.stringify(after)) void registerInjectedScript();
  });

  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error('[vsub] sidePanel behaviour', error));

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) clearSniffedPayloads(tabId);

    const url = changeInfo.url;
    if (!url || !isCallbackUrl(url)) return;

    void completeAuthorize(url).then((result) => {
      if (!result.ok && result.noPending) return;
      if (!result.ok) console.warn('[vsub/mcp] authorization failed', result.error);
      const page = result.ok
        ? 'oauth-callback.html?status=ok'
        : `oauth-callback.html?status=error&message=${encodeURIComponent(result.error)}`;
      void chrome.tabs.update(tabId, { url: chrome.runtime.getURL(page) }).catch(() => {
        // The user may have closed the authorization tab already.
      });
    });
  });

  chrome.tabs.onRemoved.addListener((tabId) => clearSniffedPayloads(tabId));

  chrome.runtime.onMessage.addListener((message: RouterMessage, sender, sendResponse) => {
    // The handler is asynchronous, so keep the one-shot response channel open.
    void handleMessage(message, sender).then(sendResponse, (error: unknown) => {
      console.error('[vsub] handler failed', message.type, error);
      // Only the request types whose contract is actually a result object can
      // carry a failure inline. `GET_TRANSLATION` answers `Transcript | null`
      // and `GET_VIDEO_STATE` a `VideoState`: giving either an `{ok:false}`
      // made the caller read the error as the value, and `undefined` made it
      // dereference nothing. Both get a tagged reply that `send` rethrows.
      if (!RESULT_SHAPED_REQUESTS.has(message.type)) {
        sendResponse(errorReply(error instanceof Error ? error.message : String(error)));
        return;
      }

      // `reason` matters: FETCH_TRANSCRIPT's contract is a FetchFailure, and a
      // response carrying only `error` left the panel rendering a blank
      // warning while still marking the video as attempted — so auto-fetch
      // stayed off for it with nothing on screen to explain why.
      sendResponse({
        ok: false,
        reason: 'network-error',
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return true;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === CHAT_PORT) attachChatPort(port);
    if (port.name === ASR_PORT) attachAsrPort(port);
    if (port.name === TRANSLATE_PORT) attachTranslatePort(port);
  });
});

/**
 * Request types whose declared response is a `{ ok, ... }` object, and which
 * can therefore be answered with a synthetic failure when the handler throws.
 */
const RESULT_SHAPED_REQUESTS = new Set<string>([
  'FETCH_TRANSCRIPT',
  'SET_SETTINGS',
  'SEEK',
  'CS_SEEK',
  'DELETE_CONVERSATION',
  'DELETE_PROJECT',
  'REMOVE_SOURCE_FROM_PROJECT',
  'TEST_PROVIDER',
  'INDEX_TRANSCRIPT',
  'DELETE_KNOWLEDGE_DOCUMENT',
  'CLEAR_STORAGE_DATA',
  'GET_AUTO_INDEX_STATUS',
  'MCP_CONNECT',
  'MCP_TEST',
  'MCP_DISCONNECT',
  'CS_CAPTURE_FRAME',
  'CAPTURE_FRAME',
  'ASR_SLICE',
  'ASR_MEDIA_EVENT',
  'PAGE_EVENT',
]);

export type RouterMessage =
  | Request
  | { type: 'PAGE_EVENT'; payload: PageMessage }
  | AsrSliceMessage
  | AsrMediaEventMessage;

function isVideoInfo(value: unknown): value is VideoInfo {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const video = value as Record<string, unknown>;
  return (
    (video.tid === 'youtube' || video.tid === 'bilibili' || video.tid === 'generic') &&
    typeof video.vid === 'string' &&
    video.vid.trim().length > 0 &&
    typeof video.title === 'string' &&
    video.title.trim().length > 0 &&
    typeof video.url === 'string' &&
    video.url.trim().length > 0 &&
    typeof video.durationMs === 'number' &&
    Number.isFinite(video.durationMs) &&
    video.durationMs >= 0
  );
}

function requireVideoInfo(value: unknown): VideoInfo {
  if (!isVideoInfo(value)) {
    throw new Error('Invalid or incomplete VideoInfo');
  }
  return value;
}

export async function handleMessage(
  message: RouterMessage,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (message.type) {
    case 'ASR_SLICE':
      return await asr.handleSlice(message);

    case 'ASR_MEDIA_EVENT': {
      const tabId = sender.tab?.id;
      if (tabId == null) {
        return { ok: false, error: 'no sender tab', ignored: true };
      }
      return await asr.handleMediaEvent(tabId, message);
    }

    case 'PAGE_EVENT': {
      if (typeof chrome !== 'undefined' && chrome.runtime?.id && sender.id !== chrome.runtime.id) {
        return { ok: false, ignored: true, error: 'unauthorized sender id' };
      }
      const tab = sender.tab;
      if (!tab || tab.id == null) {
        return { ok: false, ignored: true, error: 'no sender tab' };
      }
      const tabId = tab.id;
      const frameId = sender.frameId;
      if (typeof frameId !== 'number' || frameId < 0) {
        return { ok: false, ignored: true, error: 'invalid sender frameId' };
      }
      const senderUrl = sender.url;
      if (!senderUrl || typeof senderUrl !== 'string') {
        return { ok: false, ignored: true, error: 'missing sender url' };
      }
      try {
        const u = new URL(senderUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          return { ok: false, ignored: true, error: 'invalid sender url protocol' };
        }
      } catch {
        return { ok: false, ignored: true, error: 'invalid sender url' };
      }

      // Validate top URL: if sender.tab.url exists, it MUST be valid http(s); do NOT silently fallback!
      let topUrl: string;
      if (tab.url !== undefined) {
        if (typeof tab.url !== 'string' || tab.url.trim() === '') {
          return { ok: false, ignored: true, error: 'invalid sender tab url' };
        }
        try {
          const u = new URL(tab.url);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') {
            return { ok: false, ignored: true, error: 'invalid sender tab url protocol' };
          }
          topUrl = tab.url;
        } catch {
          return { ok: false, ignored: true, error: 'malformed sender tab url' };
        }
      } else {
        topUrl = senderUrl;
      }

      if (
        !message.payload ||
        typeof message.payload !== 'object' ||
        Array.isArray(message.payload) ||
        message.payload.kind !== 'subtitle-payload'
      ) {
        return { ok: false, ignored: true, error: 'invalid payload kind or object' };
      }

      const p = message.payload as Record<string, unknown>;
      if (p.lang !== undefined && (typeof p.lang !== 'string' || p.lang.length > 64)) {
        return { ok: false, ignored: true, error: 'invalid lang' };
      }
      if (p.vid !== undefined && (typeof p.vid !== 'string' || p.vid.length > 128)) {
        return { ok: false, ignored: true, error: 'invalid vid' };
      }

      const attribution = {
        tabId,
        frameId,
        documentId: sender.documentId,
        frameUrl: senderUrl,
        topUrl,
        capturedAt: Date.now(),
      };

      return await recordSniffedPayload(message.payload, attribution);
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
        if (cached) {
          let autoIndexOutcome;
          try {
            autoIndexOutcome = await autoIndexTranscript({
              video: { tid: page.tid, vid: page.vid },
              title: page.title || '未命名视频',
              url: page.url,
              transcript: cached,
            });
          } catch (autoIndexErr) {
            console.error('[vsub] auto-index cache hit failed', autoIndexErr);
          }
          return { ok: true, transcript: cached, autoIndex: autoIndexOutcome };
        }
      }

      const settings = await getSettings();
      const result = await capture(message.tabId, page, settings.language);
      const stored = await loadVideoInfo(page.tid, page.vid);
      await saveVideoInfo({
        ...stored,
        tid: page.tid,
        vid: page.vid,
        url: page.url,
        title: page.title,
        durationMs: page.durationMs,
        needLoginSubtitle: !result.ok && result.reason === 'login-required',
      });

      if (result.ok) {
        await saveTranscript(result.transcript);
        // Best effort. The transcript is already in chrome.storage and on its
        // way to the panel; an IndexedDB quota or version error here must not
        // turn a successful capture into a failed one.
        try {
          await saveTranscriptToDB(result.transcript);
        } catch (error: unknown) {
          console.error('[vsub] could not mirror the transcript into IndexedDB', error);
        }

        let autoIndexOutcome;
        try {
          autoIndexOutcome = await autoIndexTranscript({
            video: { tid: page.tid, vid: page.vid },
            title: page.title || stored?.title || '未命名视频',
            url: page.url || stored?.url,
            transcript: result.transcript,
          });
        } catch (autoIndexErr) {
          console.error('[vsub] auto-index capture failed', autoIndexErr);
        }
        return { ...result, autoIndex: autoIndexOutcome };
      }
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

    case 'UPDATE_SETTINGS':
      return updateSettings(message.patch);

    case 'TEST_PROVIDER': {
      try {
        const url = `${message.provider.baseURL.replace(/\/+$/, '')}/chat/completions`;
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${message.provider.apiKey}`,
          },
          body: JSON.stringify({
            model: message.provider.model,
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 5,
          }),
        });
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          return {
            ok: false,
            error: `HTTP ${response.status}: ${text.slice(0, 100) || response.statusText}`,
          };
        }
        return { ok: true };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'GET_CONVERSATIONS':
      return conversationRepository.listConversations(message.videoKey);

    case 'GET_CONVERSATION':
      return conversationRepository.getConversation(message.conversationId);

    case 'GET_CONVERSATION_MESSAGES':
      return conversationRepository.listMessages(message.conversationId);

    case 'CREATE_CONVERSATION':
      return conversationRepository.createConversation({
        video: message.video,
        title: message.title,
        ...(message.projectIds === undefined ? {} : { projectIds: message.projectIds }),
      });

    case 'UPDATE_CONVERSATION': {
      const patch = message.patch;
      if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
        const projectIds = Object.prototype.hasOwnProperty.call(patch, 'projectIds')
          ? patch.projectIds
          : undefined;
        if (projectIds !== undefined) {
          const { projectIds: _projectIds, ...metadataPatch } = patch;
          return conversationRepository.setConversationProjects(
            message.conversationId,
            projectIds,
            metadataPatch,
          );
        }
      }
      return conversationRepository.updateConversation(message.conversationId, patch);
    }

    case 'DELETE_CONVERSATION':
      await conversationRepository.deleteConversation(message.conversationId);
      return { ok: true };

    case 'GET_PROJECTS':
      return projectRepository.listProjects();

    case 'GET_PROJECT':
      return projectRepository.getProject(message.projectId);

    case 'CREATE_PROJECT':
      return projectRepository.createProject({
        name: message.name,
        description: message.description,
      });

    case 'CREATE_PROJECT_WITH_VIDEO': {
      const video = requireVideoInfo(message.video);
      const result = await sourceRepository.createProjectWithVideo({
        name: message.name,
        description: message.description,
        video: { tid: video.tid, vid: video.vid },
        title: video.title,
        url: video.url,
      });
      return result.project;
    }

    case 'UPDATE_PROJECT': {
      return projectRepository.renameProject(message.projectId, message.name);
    }

    case 'DELETE_PROJECT':
      await projectRepository.deleteProject(message.projectId);
      return { ok: true };

    case 'GET_PROJECT_SOURCES':
      return sourceRepository.listProjectSources(message.projectId);

    case 'ADD_VIDEO_TO_PROJECT': {
      const video = requireVideoInfo(message.video);
      return sourceRepository.addVideoToProject(message.projectId, video);
    }

    case 'REMOVE_SOURCE_FROM_PROJECT':
      await sourceRepository.removeSourceFromProject(message.projectId, message.sourceId);
      return { ok: true };

    case 'GET_SOURCE_PROJECTS': {
      if ('sourceId' in message) return sourceRepository.listSourceProjects(message.sourceId);
      if ('video' in message) {
        return sourceRepository.listSourceProjectsByVideo(message.video);
      }
      return [];
    }

    case 'GET_TRANSLATION':
      // Only ever a translation. Asking without the kind returned the video's
      // own subtitles whenever their language matched the target.
      return loadTranscriptFromDB(
        message.videoRef,
        undefined,
        message.targetLang,
        'translated',
        message.originalFingerprint,
      );

    case 'CAPTURE_FRAME': {
      try {
        const contentResult = await chrome.tabs
          .sendMessage(message.tabId, { type: 'CS_CAPTURE_FRAME' })
          .catch(() => null);
        if (contentResult?.ok && contentResult.dataUrl) {
          return { ok: true, dataUrl: contentResult.dataUrl };
        }

        // Falling back to `captureVisibleTab` grabs the *whole* visible tab —
        // the page around the player, and whatever else is on screen — and
        // this image is about to be uploaded to a third-party model. That is
        // not something to do silently because a canvas was tainted, so the
        // caller is told it needs consent and asks again with `allowPageShot`.
        if (!message.allowPageShot) {
          return {
            ok: false,
            needsPageShot: true,
            error:
              contentResult?.error ??
              '无法直接截取视频画面（播放器可能有跨域或 DRM 限制）。',
          };
        }

        const tab = await chrome.tabs.get(message.tabId);
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: 'jpeg',
          quality: 85,
        });
        return { ok: true, dataUrl };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'INDEX_TRANSCRIPT': {
      try {
        const document = await indexVideoTranscript(
          message.video,
          message.title,
          message.transcript,
          message.url,
        );
        const vKey = `${message.video.tid}:${message.video.vid}`;
        recordManualIndexSuccess(vKey, document);
        return { ok: true, document };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'GET_KNOWLEDGE_DOCUMENTS':
      return listKnowledgeDocuments();

    case 'DELETE_KNOWLEDGE_DOCUMENT':
      await deleteKnowledgeDocument(message.documentId);
      if (message.documentId.startsWith('doc_')) {
        clearAutoIndexStatus(message.documentId.slice(4));
      }
      return { ok: true };

    case 'GET_AUTO_INDEX_STATUS': {
      try {
        const status = await getAutoIndexStatus(message.videoKey);
        return { ok: true, status };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'SEARCH_KNOWLEDGE':
      return searchKnowledgeChunks(message.query, message.limit);

    case 'GET_STORAGE_USAGE': {
      const [conversationStats, transcriptStats, knowledgeStats] = await Promise.all([
        conversationRepository.getConversationStats(),
        getTranscriptsStats(),
        getKnowledgeStats(),
      ]);
      return {
        transcriptsCount: transcriptStats.transcriptsCount,
        conversationsCount: conversationStats.conversationsCount,
        messagesCount: conversationStats.messagesCount,
        knowledgeDocumentsCount: knowledgeStats.documentsCount,
        knowledgeChunksCount: knowledgeStats.chunksCount,
        estimatedBytes:
          conversationStats.conversationsCount * 500 +
          conversationStats.messagesCount * 1000 +
          transcriptStats.transcriptsCount * 10000 +
          knowledgeStats.chunksCount * 1500,
      };
    }

    case 'CLEAR_STORAGE_DATA':
      return clearStorageData(message.target);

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

/**
 * Clear only the requested durable data. In particular, this never touches
 * settings, provider keys, MCP configuration/tokens, or OAuth state.
 */
export async function clearStorageData(
  target: 'transcripts' | 'conversations' | 'knowledge' | 'all',
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const operations: Promise<void>[] = [];

    if (target === 'transcripts' || target === 'all') {
      operations.push(
        clearTranscriptsFromDB(),
        clearTranscriptCache({ removeVideoMetadata: target === 'all' }),
      );
    }

    if (target === 'conversations' || target === 'all') {
      // Clearing stores directly also removes soft-deleted conversations and
      // messages whose parent conversation no longer exists.
      operations.push(dbClear(STORES.conversations), dbClear(STORES.messages));
    }

    if (target === 'knowledge' || target === 'all') {
      operations.push(clearKnowledgeBase());
      resetAutoIndexStateForTesting();
    }

    const results = await Promise.allSettled(operations);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) throw failure.reason;

    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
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

/** Register the MAIN-world network hook and any user-configured site script. */
export async function registerInjectedScript(): Promise<void> {
  const hookId = 'vsub-injected';
  const contentId = 'vsub-content-extra';
  const relayId = 'vsub-relay-extra';
  const settings = await getSettings();
  const matches = injectionMatches(settings.extraSites);
  const extras = dynamicExtraMatches(settings.extraSites);

  // Includes the per-site ids the fallback below may have created on an
  // earlier run; leaving those behind would inject the content script twice.
  const registeredIds = await chrome.scripting
    .getRegisteredContentScripts()
    .catch(() => [] as chrome.scripting.RegisteredContentScript[]);
  const stale = registeredIds
    .map((script) => script.id)
    .filter(
      (id) =>
        id === hookId ||
        id === contentId ||
        id === relayId ||
        id.startsWith(`${contentId}-`) ||
        id.startsWith(`${relayId}-`),
    );

  for (const id of new Set([hookId, contentId, relayId, ...stale])) {
    try {
      await chrome.scripting.unregisterContentScripts({ ids: [id] });
    } catch {
      // The script was not registered yet.
    }
  }

  // Registered separately, and the hook first.
  //
  // `registerContentScripts` rejects the *whole batch* on a single invalid
  // match pattern, and the unregister above has already succeeded by then. One
  // malformed site added under Settings therefore used to take the MAIN-world
  // hook down on YouTube and Bilibili too, leaving nothing but a console line.
  const register = async (script: chrome.scripting.RegisteredContentScript) => {
    try {
      await chrome.scripting.registerContentScripts([script]);
      return true;
    } catch (error) {
      console.error(`[vsub] could not register the capture script ${script.id}`, error);
      return false;
    }
  };

  // Retry with only the supported sites: if an extra pattern is what Chrome
  // refused, the built-in adapters must still work.
  const hookRegistered = await register({
    id: hookId,
    js: ['injected.js'],
    matches,
    runAt: 'document_start',
    allFrames: true,
    world: 'MAIN',
  });
  if (!hookRegistered && matches.length > SUPPORTED_MATCHES.length) {
    await register({
      id: hookId,
      js: ['injected.js'],
      matches: [...SUPPORTED_MATCHES],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
    });
  }

  if (extras.length > 0) {
    // 1. Relay script: allFrames: true, runAt: 'document_start'
    const relayRegistered = await register({
      id: relayId,
      js: ['content-scripts/relay.js'],
      matches: extras,
      runAt: 'document_start',
      allFrames: true,
    });

    if (!relayRegistered && extras.length > 1) {
      for (const [index, match] of extras.entries()) {
        await register({
          id: `${relayId}-${index}`,
          js: ['content-scripts/relay.js'],
          matches: [match],
          runAt: 'document_start',
          allFrames: true,
        });
      }
    }

    // 2. Control script: allFrames: false, runAt: 'document_idle'
    const registered = await register({
      id: contentId,
      js: ['content-scripts/content.js'],
      matches: extras,
      runAt: 'document_idle',
      allFrames: false,
    });

    if (!registered && extras.length > 1) {
      for (const [index, match] of extras.entries()) {
        await register({
          id: `${contentId}-${index}`,
          js: ['content-scripts/content.js'],
          matches: [match],
          runAt: 'document_idle',
          allFrames: false,
        });
      }
    }
  }
}

/* --------------------------------------------------------------------- ASR */

export function attachAsrPort(port: chrome.runtime.Port): void {
  let startGeneration = 0;
  let pendingStartRunId: string | null = null;
  let activeRunId: string | null = null;
  let flushingRunId: string | null = null;
  const hasEmittedTerminalForRun = new Set<string>();
  const hasSavedTranscriptForRun = new Set<string>();

  const emitPortMessage = (event: AsrPortEvent) => {
    try {
      port.postMessage(event);
    } catch {
      // The panel may have closed.
    }
  };

  port.onMessage.addListener((command: AsrPortCommand) => {
    if (command.type === 'stop') {
      startGeneration++;

      if (pendingStartRunId) {
        const targetRunId = pendingStartRunId;
        pendingStartRunId = null;
        if (!hasEmittedTerminalForRun.has(targetRunId)) {
          hasEmittedTerminalForRun.add(targetRunId);
          emitPortMessage({ type: 'error', message: '已取消。' });
        }
        void asr.stop({ mode: 'flush', targetRunId });
        return;
      }

      if (activeRunId) {
        const targetRunId = activeRunId;
        flushingRunId = targetRunId;
        activeRunId = null;
        void asr.stop({ mode: 'flush', targetRunId });
        return;
      }

      if (flushingRunId) {
        // Repeated stop while already flushing
        void asr.stop({ mode: 'flush', targetRunId: flushingRunId });
        return;
      }

      return;
    }

    // command.type === 'start'
    if (activeRunId !== null || flushingRunId !== null) {
      emitPortMessage({ type: 'error', message: '已经有一个识别任务在跑了。' });
      return;
    }

    const requestGen = ++startGeneration;
    const runId = crypto.randomUUID();
    pendingStartRunId = runId;

    void (async () => {
      try {
        const page = await probe(command.tabId);
        if (startGeneration !== requestGen || pendingStartRunId !== runId) {
          return;
        }
        if (!page) {
          pendingStartRunId = null;
          if (!hasEmittedTerminalForRun.has(runId)) {
            hasEmittedTerminalForRun.add(runId);
            emitPortMessage({ type: 'error', message: '这个标签页上没找到视频。' });
          }
          return;
        }

        const settings = await getSettings();
        if (startGeneration !== requestGen || pendingStartRunId !== runId) {
          return;
        }

        pendingStartRunId = null;
        activeRunId = runId;

        await asr.start(
          command.tabId,
          page,
          settings,
          (event) => {
            if (runId !== activeRunId && runId !== flushingRunId) {
              return;
            }

            if (event.type === 'done' || event.type === 'error') {
              if (hasEmittedTerminalForRun.has(runId)) return;
              hasEmittedTerminalForRun.add(runId);

              if (event.type === 'done') {
                if (!hasSavedTranscriptForRun.has(runId)) {
                  hasSavedTranscriptForRun.add(runId);
                  const runTask = (async () => {
                    let p1: unknown;
                    try {
                      p1 = saveTranscript(event.transcript);
                      const p2 = saveTranscriptToDB(event.transcript);
                      if (p1 && typeof (p1 as Promise<unknown>).then === 'function') await p1;
                      if (p2 && typeof (p2 as Promise<unknown>).then === 'function') await p2;
                    } catch (saveError) {
                      if (activeRunId === runId) activeRunId = null;
                      if (flushingRunId === runId) flushingRunId = null;
                      emitPortMessage({
                        type: 'error',
                        message: `保存转录结果失败: ${saveError instanceof Error ? saveError.message : String(saveError)}`,
                      });
                      return;
                    }

                    // After durable transcript persistence succeeds, await autoIndexTranscript as explicitly
                    // nonfatal BEFORE emitting success done.
                    try {
                      if (settings?.knowledgeBase?.autoIndex || (p1 && typeof (p1 as Promise<unknown>).then === 'function')) {
                        const currentSettings = await getSettings();
                        if (currentSettings?.knowledgeBase?.autoIndex) {
                          await autoIndexTranscript({
                            video: { tid: event.transcript.tid, vid: event.transcript.vid },
                            title: page.title || '未命名视频',
                            url: page.url,
                            transcript: event.transcript,
                          });
                        }
                      }
                    } catch (indexError) {
                      console.error('[vsub] ASR autoIndex failed', indexError);
                    }

                    if (activeRunId === runId) activeRunId = null;
                    if (flushingRunId === runId) flushingRunId = null;

                    emitPortMessage(event);
                  })();
                  trackPendingAutoIndex(runTask);
                  return;
                }
              }

              if (activeRunId === runId) activeRunId = null;
              if (flushingRunId === runId) flushingRunId = null;

              emitPortMessage(event);
              return;
            }

            emitPortMessage(event);
          },
          runId,
        );
      } catch (error: unknown) {
        if (startGeneration === requestGen && (pendingStartRunId === runId || activeRunId === runId)) {
          pendingStartRunId = null;
          activeRunId = null;
          if (!hasEmittedTerminalForRun.has(runId)) {
            hasEmittedTerminalForRun.add(runId);
            emitPortMessage({
              type: 'error',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    startGeneration++;
    const targetRunId = activeRunId || flushingRunId || pendingStartRunId;
    activeRunId = null;
    flushingRunId = null;
    pendingStartRunId = null;
    if (targetRunId) {
      void asr.stop({ mode: 'cancel', targetRunId, silent: true });
    }
  });
}

/* --------------------------------------------------------------- translation */

function attachTranslatePort(port: chrome.runtime.Port): void {
  let abortController: AbortController | null = null;
  let generation = 0;

  port.onMessage.addListener((command: TranslatePortCommand) => {
    if (command.type === 'abort') {
      abortController?.abort();
      abortController = null;
      generation++;
      return;
    }

    abortController?.abort();
    const turnController = new AbortController();
    abortController = turnController;
    const signal = turnController.signal;
    const mine = ++generation;

    const isCurrent = () => mine === generation && !signal.aborted;

    const emit = (event: TranslatePortEvent) => {
      if (!isCurrent()) return;
      try {
        port.postMessage(event);
      } catch {
        // The panel may have closed.
      }
    };

    void (async () => {
      try {
        const settings = await getSettings();
        if (!isCurrent()) return;

        const provider =
          settings.providers.find((candidate) => candidate.id === settings.activeProviderId) ??
          settings.providers[0] ??
          null;
        if (!provider) {
          emit({ type: 'error', message: '未配置或启用 AI 服务商，请先在设置中配置。' });
          return;
        }

        const transcript = await batchTranslate(
          provider,
          command.videoRef,
          command.cues,
          command.targetLang,
          {
            signal,
            originalFingerprint: command.originalFingerprint,
            sourceLang: command.sourceLang,
            onProgress: (done, total) => {
              if (isCurrent()) {
                emit({ type: 'progress', done, total });
              }
            },
          },
        );

        if (!isCurrent()) return;

        const committed = await saveTranscriptToDB(transcript, isCurrent);

        if (!committed || !isCurrent()) return;

        emit({ type: 'done', transcript });
      } catch (error: unknown) {
        if (!isCurrent()) return;
        emit({
          type: 'error',
          message: `翻译失败: ${error instanceof Error ? error.message : String(error)}`,
        });
      } finally {
        if (mine === generation && abortController === turnController) {
          abortController = null;
        }
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    abortController?.abort();
    abortController = null;
    generation++;
  });
}

/* -------------------------------------------------------------------- chat */

type ChatCommand = Extract<ChatPortCommand, { type: 'send' | 'summarize' }>;

/** Restore model history, excluding incomplete or failed summary pairs. */
function restoreModelMessages(
  storedMessages: Array<Partial<ConversationMessage> & { role: string; content: string }>,
): ChatMessage[] {
  let currentTurnIndex = 0;
  const turnKeys: string[] = [];
  const turnsByTurnId = new Map<
    string,
    Array<Partial<ConversationMessage> & { role: string; content: string }>
  >();

  // Pass 1: compute stable turn keys once and group turns
  for (let i = 0; i < storedMessages.length; i++) {
    const msg = storedMessages[i]!;
    let key = msg.turnId;
    if (!key) {
      if (msg.role === 'user' && turnKeys.length > 0) currentTurnIndex++;
      key = `legacy_turn_${currentTurnIndex}`;
    }
    turnKeys.push(key);
    if (!turnsByTurnId.has(key)) {
      turnsByTurnId.set(key, []);
    }
    turnsByTurnId.get(key)!.push(msg);
  }

  // Pass 2: restore messages using the precomputed stable turn keys
  const restored: ChatMessage[] = [];
  for (let i = 0; i < storedMessages.length; i++) {
    const msg = storedMessages[i]!;
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;

    const key = turnKeys[i]!;
    const turnMessages = turnsByTurnId.get(key) ?? [];

    // Explicit turn kind: check if turn has kind === 'summary' (never infer from prompt text)
    const isSummaryTurn = turnMessages.some((m) => m.kind === 'summary');

    if (isSummaryTurn) {
      const assistantMsg = turnMessages.find((m) => m.role === 'assistant');
      if (!assistantMsg || assistantMsg.status !== 'complete') {
        continue;
      }
    }

    restored.push({ role: msg.role as 'user' | 'assistant', content: msg.content });
  }

  return restored;
}

function attachChatPort(port: chrome.runtime.Port): void {
  const history: ChatMessage[] = [];
  let controller: AbortController | null = null;
  let generation = 0;
  let attachedSessionId: string | null = null;
  let attachSequence = 0;
  let restoration: Promise<void> = Promise.resolve();

  const emit = (event: ChatPortEvent) => {
    try {
      port.postMessage(event);
    } catch {
      // The panel may have closed during a stream.
    }
  };

  const awaitingConfirm = new Map<string, (ok: boolean) => void>();

  const settleAll = () => {
    for (const answer of awaitingConfirm.values()) answer(false);
    awaitingConfirm.clear();
  };

  const confirm = (call: {
    id: string;
    name: string;
    display: string;
    args: string;
    write: boolean;
  }) =>
    new Promise<boolean>((resolve) => {
      awaitingConfirm.set(call.id, resolve);
      emit({ type: 'tool-confirm', ...call });
    });

  port.onMessage.addListener((command: ChatPortCommand) => {
    if (command.type === 'attach') {
      const isSameSession =
        attachedSessionId !== null && attachedSessionId === command.sessionId;

      if (isSameSession) {
        // Same-session attach is idempotent: it must not advance active task
        // ownership/attach epoch, abort the active controller, re-restore or
        // rewrite history, or erase temporary in-memory summary history.
        return;
      }

      const sequence = ++attachSequence;
      const switchingSession =
        attachedSessionId !== null && attachedSessionId !== command.sessionId;
      attachedSessionId = command.sessionId;

      if (switchingSession || controller !== null) {
        settleAll();
        controller?.abort();
        controller = null;
        generation++;
      }

      restoration = conversationRepository
        .listMessages(command.sessionId)
        .then((storedMessages) => {
          if (sequence !== attachSequence || attachedSessionId !== command.sessionId) return;
          const restored = restoreModelMessages(storedMessages);
          rewrite(history, restored);
        })
        .catch((error) => {
          console.error('[vsub] failed to restore chat history', error);
        });
      return;
    }

    if (command.type === 'confirm') {
      const answer = awaitingConfirm.get(command.id);
      awaitingConfirm.delete(command.id);
      answer?.(command.ok);
      return;
    }

    if (command.type === 'abort') {
      settleAll();
      controller?.abort();
      generation++;
      return;
    }

    if (
      attachedSessionId !== null &&
      command.sessionId !== undefined &&
      command.sessionId !== attachedSessionId
    ) {
      return;
    }

    // A new command owns a new controller and generation immediately. The
    // actual model call waits for any in-flight session restoration below.
    settleAll();
    controller?.abort();
    const turnController = new AbortController();
    controller = turnController;
    const mine = ++generation;
    const sequence = attachSequence;
    const sessionId = attachedSessionId;

    void (async () => {
      await restoration;
      if (
        mine !== generation ||
        sequence !== attachSequence ||
        sessionId !== attachedSessionId ||
        (attachedSessionId !== null &&
          command.sessionId !== undefined &&
          command.sessionId !== attachedSessionId)
      ) {
        return;
      }

      await runCommand(
        command,
        history,
        emit,
        turnController.signal,
        confirm,
        () =>
          mine === generation &&
          sequence === attachSequence &&
          (command.sessionId === undefined ||
            attachedSessionId === null ||
            command.sessionId === attachedSessionId),
      );
    })().catch((error: unknown) => {
      // runCommand handles model and persistence errors itself. This catches a
      // failure in the restoration gate or another unexpected wrapper error.
      if (error instanceof Error && error.name === 'AbortError') return;
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    });
  });

  port.onDisconnect.addListener(() => {
    settleAll();
    controller?.abort();
    generation++;
  });
}

/** Replace a history in place so all owners keep the same array reference. */
function rewrite(history: ChatMessage[], next: ChatMessage[]): void {
  history.splice(0, history.length, ...next);
}

type ConditionalTitleRepository = typeof conversationRepository & {
  updateConversationTitleIfDefault?: (conversationId: string, title: string) => Promise<unknown>;
};

const repositoryWithOptionalTitle =
  conversationRepository as ConditionalTitleRepository;

type RunTurnOutcome = { status: 'complete' | 'failed' } | void;
type RunTurnInvoker = (
  history: ChatMessage[],
  userText: string,
  deps: Parameters<typeof runTurn>[2],
  attachments?: ChatAttachment[],
) => Promise<RunTurnOutcome>;

// Keep this router compatible with both the original three-argument agent and
// the result-returning agent. The cast is intentionally local: background.ts
// must not own or duplicate the model-loop implementation.
const invokeRunTurn = runTurn as unknown as RunTurnInvoker;

function isFailedRunTurnOutcome(value: RunTurnOutcome): value is { status: 'failed' } {
  return Boolean(value && typeof value === 'object' && value.status === 'failed');
}

async function runCommand(
  command: ChatCommand,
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
  owns: () => boolean,
): Promise<void> {
  const turnId = command.turnId ?? crypto.randomUUID();
  const userText = command.type === 'summarize' ? '把这个视频总结成章节。' : command.text;
  const attachments = command.type === 'send' ? command.attachments : undefined;

  let working: ChatMessage[] | null = null;
  let assistantText = '';
  let reasoningText = '';
  let terminalPersistenceAttempted = false;
  let persistenceFailed = false;
  let saveHistory = false;
  let autoTitle = false;

  const wrappedEmit = (event: ChatPortEvent) => {
    if (!owns()) return;
    if (event.type === 'delta') assistantText += event.text;
    if (event.type === 'reasoning') reasoningText += event.text;
    emit({ ...event, sessionId: command.sessionId, turnId });
  };

  const persistMessage = async (
    message: Parameters<typeof conversationRepository.saveMessage>[0],
  ): Promise<boolean> => {
    if (!saveHistory || !command.sessionId) return true;
    if (message.status === 'complete' && !owns()) return false;
    try {
      const persisted = await conversationRepository.saveMessage(message);
      // Older repository test doubles return void. Only an explicit false
      // means that the session was not a valid durable conversation.
      if (persisted === false) {
        persistenceFailed = true;
        return false;
      }
      return true;
    } catch (error: unknown) {
      persistenceFailed = true;
      console.error('[vsub] failed to persist chat message', error);
      return false;
    }
  };

  const persistTerminal = async (
    status: 'complete' | 'interrupted' | 'failed',
  ): Promise<void> => {
    if (terminalPersistenceAttempted) return;
    if (status === 'complete' && !owns()) return;
    terminalPersistenceAttempted = true;

    await persistMessage({
      id: crypto.randomUUID(),
      conversationId: command.sessionId ?? '',
      turnId,
      role: 'assistant',
      kind: 'chat',
      content: assistantText,
      reasoning: reasoningText || undefined,
      status,
      createdAt: Date.now(),
    });

    if (
      status === 'complete' &&
      saveHistory &&
      !persistenceFailed &&
      autoTitle &&
      command.sessionId
    ) {
      const title = userText.trim().slice(0, 24);
      const updateTitle = repositoryWithOptionalTitle.updateConversationTitleIfDefault;
      if (title && updateTitle) {
        try {
          await updateTitle(command.sessionId, title);
        } catch (error: unknown) {
          console.error('[vsub] failed to auto-title conversation', error);
        }
      }
    }
  };

  try {
    // This is intentionally the first operation for the turn. Its chat values
    // govern every later durable write, even if settings change mid-stream.
    const settings = await getSettings();
    if (!owns()) return;
    saveHistory = settings.chat.saveHistory;
    autoTitle = settings.chat.autoTitle;

    const provider =
      settings.providers.find((candidate) => candidate.id === settings.activeProviderId) ??
      settings.providers[0] ??
      null;

    if (command.type !== 'summarize') {
      await persistMessage({
        id: crypto.randomUUID(),
        conversationId: command.sessionId ?? '',
        turnId,
        role: 'user',
        kind: 'chat',
        content: userText,
        status: 'complete',
        createdAt: Date.now(),
      });

      if (!owns()) return;
    }

    if (!provider) {
      wrappedEmit({ type: 'error', message: '还没有配置模型，请到设置页加一个。' });
      if (command.type !== 'summarize') {
        await persistTerminal('failed');
      }
      return;
    }

    // Sending image content parts to a text-only model is a provider-side 400
    // whose wording comes straight from the gateway. Say what is actually
    // wrong instead, while the screenshot is still in the composer.
    if (attachments && attachments.length > 0 && provider.capabilities?.vision !== true) {
      wrappedEmit({
        type: 'error',
        message: `当前模型「${provider.name || provider.model}」没有标记为支持图片。请到设置页为它勾选「支持视觉 / 多模态截帧问答」，或换一个视觉模型。`,
      });
      if (command.type !== 'summarize') {
        await persistTerminal('failed');
      }
      return;
    }

    const page = await probe(command.tabId);
    if (!owns()) return;
    if (!page) {
      wrappedEmit({ type: 'error', message: '这个标签页上没找到视频。' });
      if (command.type !== 'summarize') {
        await persistTerminal('failed');
      }
      return;
    }

    const transcript = await loadTranscript(page.tid, page.vid);
    if (!owns()) return;
    const prompt = {
      title: page.title,
      url: page.url,
      durationMs: page.durationMs,
      transcript,
    };

    // Remove an abandoned tool round before proceeding, then
    // keep the in-memory conversation bounded without affecting persistence.
    rewrite(history, trimHistory(repairHistory(history)));

    if (command.type === 'summarize') {
      if (!transcript) {
        wrappedEmit({ type: 'error', message: '请先抓取字幕。' });
        return;
      }

      const summary = await summarize(transcript, {
        provider,
        emit: (event) => {
          if (event.type === 'done') return;
          wrappedEmit(event);
        },
        signal,
        // Chapters are always written in Chinese. `settings.language` is a
        // preference about which subtitle *track* to fetch, and using it here
        // meant watching an English video silently switched the summary out
        // of the language the reader actually wants.
        language: 'Chinese',
      });

      if (!owns()) return;

      const finalAssistantText = summary.raw || assistantText;
      assistantText = finalAssistantText;

      // Summary-specific atomic commit boundary
      if (saveHistory && command.sessionId) {
        const saved = await conversationRepository.saveSummaryTurn(
          {
            id: crypto.randomUUID(),
            conversationId: command.sessionId,
            turnId,
            role: 'user',
            kind: 'summary',
            content: userText,
            status: 'complete',
            createdAt: Date.now(),
          },
          {
            id: crypto.randomUUID(),
            conversationId: command.sessionId,
            turnId,
            role: 'assistant',
            kind: 'summary',
            content: finalAssistantText,
            reasoning: reasoningText || undefined,
            status: 'complete',
            createdAt: Date.now(),
          },
          { signal, owns },
        );

        if (!saved || !owns()) {
          if (owns()) {
            wrappedEmit({ type: 'error', message: '保存总结记录失败。' });
          }
          return;
        }

        terminalPersistenceAttempted = true;
      }

      if (!owns()) return;

      history.push({ role: 'user', content: userText });
      history.push({ role: 'assistant', content: finalAssistantText });

      wrappedEmit({ type: 'done' });

      // Move auto-title outside that critical boundary
      if (
        saveHistory &&
        command.sessionId &&
        autoTitle &&
        !persistenceFailed &&
        owns()
      ) {
        const title = userText.trim().slice(0, 24);
        const updateTitle = repositoryWithOptionalTitle.updateConversationTitleIfDefault;
        if (title && updateTitle) {
          void updateTitle(command.sessionId, title).catch((error: unknown) => {
            console.error('[vsub] failed to auto-title conversation', error);
          });
        }
      }
      return;
    }

    working = [...history];

    let schemas: ToolSchema[] = [];
    if (settings.mcpServers.length > 0) {
      try {
        schemas = await mcp.getTools(settings.mcpServers);
      } catch (error: unknown) {
        console.warn('[vsub/mcp] could not load tools for chat', error);
      }
    }

    const outcome = await invokeRunTurn(
      working,
      command.text,
      {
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
        emit: wrappedEmit,
        signal,
      },
      attachments,
    );

    if (owns()) rewrite(history, working);
    await persistTerminal(isFailedRunTurnOutcome(outcome) ? 'failed' : 'complete');
  } catch (error: unknown) {
    const errorName = error instanceof Error ? error.name : '';
    if (errorName === 'AbortError') {
      if (working && owns()) rewrite(history, repairHistory(working));
      if (command.type !== 'summarize') {
        await persistTerminal('interrupted');
      }
      return;
    }

    if (!owns()) return;

    wrappedEmit({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
    if (command.type !== 'summarize') {
      await persistTerminal('failed');
    }
  }
}

export {
  autoIndexTranscript,
  clearAutoIndexStatus,
  getAutoIndexStatus,
  recordManualIndexSuccess,
  resetAutoIndexStateForTesting,
  trackPendingAutoIndex,
  waitForPendingAutoIndex,
};
