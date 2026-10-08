import {
  ASR_PORT,
  CHAT_PORT,
  TRANSLATE_PORT,
  type AsrPortCommand,
  type AsrPortEvent,
  type ChatAttachment,
  type ChatPortCommand,
  type ChatPortEvent,
  type Conversation,
  type ConversationMessage,
  type ImportProjectSourceResult,
  type PageMessage,
  type PageVideo,
  type ProjectKnowledgeItem,
  type Request,
  errorReply,
  type TranslatePortCommand,
  type TranslatePortEvent,
  type VideoState,
} from '@/core/messaging';
import {
  getSettings,
  loadOriginalTranscript,
  loadTranscript,
  loadVideoInfo,
  saveTranscript,
  saveVideoInfo,
  setSettings,
  updateSettings,
  clearTranscriptCache,
} from '@/core/storage';
import { dbClear, STORES } from '@/core/db';
import { generateConversationTitle } from '@/llm/title';
import type { Provider } from '@/core/messaging';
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
  listSourceKnowledgeInScope,
  searchKnowledge,
  type KnowledgeChunk,
  listKnowledgeDocuments,
} from '@/core/repositories/knowledge';
import { readProjectSourceKnowledgeRecords } from '@/core/repositories/knowledge-status';
import { searchWorkspace } from '@/core/repositories/workspace-search';
import {
  resolveKnowledgeReadiness,
  summarizeKnowledgeReadiness,
  type SourceKnowledgeStatus,
} from '@/core/knowledge-readiness';
import { createImportJobRunner } from '@/core/import-job-runner';
import { onKnowledgeIndexed } from '@/core/knowledge-events';
import { createConfiguredKnowledgeSearch } from '@/core/retrieval/knowledge-search';
import { createSemanticIndexService } from '@/core/retrieval/semantic-index-service';
import { batchTranslate } from '@/core/translation';
import { capture, clearSniffedPayloads, recordSniffedPayload } from '@/capture';
import {
  fetchBilibiliPartsInfo,
  fetchMeta,
  fetchSubtitle,
  isConsistentBilibiliSource,
  pickSubtitle,
  type BilibiliMeta,
} from '@/capture/adapters/bilibili';
import {
  autoIndexTranscript,
  clearAutoIndexStatus,
  getAutoIndexStatus,
  getCachedAutoIndexStatus,
  recordManualIndexSuccess,
  resetAutoIndexStateForTesting,
  trackPendingAutoIndex,
  waitForPendingAutoIndex,
} from '@/core/auto-index';
import { dynamicExtraMatches, injectionMatches, SUPPORTED_MATCHES } from '@/core/sites';
import { runTurn, summarize } from '@/llm/agent';
import { repairHistory, trimHistory } from '@/llm/history';
import type { AgentExecutionContext } from '@/llm/context';
import type { PromptContext } from '@/llm/prompts';
import type { ToolContext } from '@/llm/tools';
import * as asr from '@/asr/session';
import type { AsrMediaEventMessage, AsrSliceMessage } from '@/asr/protocol';
import * as mcp from '@/mcp/client';
import { CALLBACK_PATH, completeAuthorize } from '@/mcp/oauth';
import type { ChatMessage, ToolSchema } from '@/llm/openai-compat';
import type { Source } from '@/core/domain';
import type { MessageReference } from '@/core/references';
import {
  stripAnchorPrefix,
  type Cue,
  type Tid,
  type Transcript,
  type VideoInfo,
  type VideoRef,
} from '@/core/transcript';
import { OPEN_WORKSPACE_MENU_ID, openWorkspaceTab, registerActionMenu } from '@/core/workspace-tab';

/**
 * Service worker: message router, capture orchestrator, and agent host.
 *
 * Durable state belongs in chrome.storage.local or IndexedDB, and sniffed subtitle
 * payloads live in chrome.storage.session. The only state kept in worker memory
 * is the cheap, per-port in-memory chat history.
 */

export default defineBackground(() => {
  chrome.runtime?.onInstalled?.addListener?.(() => {
    void registerInjectedScript();
    registerActionMenu();
  });

  chrome.contextMenus?.onClicked?.addListener?.((info) => {
    if (info.menuItemId === OPEN_WORKSPACE_MENU_ID) void openWorkspaceTab();
  });

  chrome.runtime?.onStartup?.addListener?.(() => {
    void registerInjectedScript();
  });

  // The semantic index follows Knowledge writes; this is a no-op unless the
  // user enabled Hybrid retrieval with a complete embedding endpoint.
  onKnowledgeIndexed(() => semanticIndex.scheduleRefresh());

  // A fresh worker owns no import runner, so any job persisted as queued or
  // running belongs to a worker that is gone: settle it as interrupted now.
  void importJobs.listJobs().catch((error: unknown) => {
    console.error('[vsub] could not reconcile import jobs', error);
  });

  void sweepLegacyEmptyConversationsOnce();

  chrome.storage?.local?.onChanged?.addListener?.((changes) => {
    if (!changes.settings) return;
    // Covers every save path (SET_SETTINGS, UPDATE_SETTINGS, migrations).
    void semanticIndex
      .reconcileWithSettings()
      .catch((error: unknown) => console.warn('[vsub/knowledge] semantic index reconcile failed', error));
    const before =
      (changes.settings.oldValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    const after =
      (changes.settings.newValue as { extraSites?: string[] } | undefined)?.extraSites ?? [];
    if (JSON.stringify(before) !== JSON.stringify(after)) void registerInjectedScript();
  });

  chrome.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: false })
    ?.catch?.((error) => console.error('[vsub] sidePanel behaviour', error));

  chrome.action?.onClicked?.addListener?.((tab) => {
    void handleAsrActionClick(tab);
  });

  chrome.tabs?.onUpdated?.addListener?.((tabId, changeInfo) => {
    if (changeInfo.url) {
      clearSniffedPayloads(tabId);
      handleTabUpdatedForAsr(tabId, changeInfo);
    }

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

  chrome.tabs?.onRemoved?.addListener?.((tabId) => {
    clearSniffedPayloads(tabId);
    handleTabRemovedForAsr(tabId);
  });

  chrome.runtime?.onMessage?.addListener?.((message: RouterMessage, sender, sendResponse) => {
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

      if (message.type === 'IMPORT_PROJECT_SOURCE') {
        sendResponse({
          ok: false,
          reason: 'network-error',
          operationId: typeof message.operationId === 'string' ? message.operationId : '',
          projectId: typeof message.projectId === 'string' ? message.projectId : '',
          sourceId: typeof message.sourceId === 'string' ? message.sourceId : '',
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }

      if (message.type === 'CANCEL_PROJECT_SOURCE_IMPORT' || message.type === 'CANCEL_OPERATION') {
        sendResponse({ ok: false });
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

  chrome.runtime?.onConnect?.addListener?.((port) => {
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
  'IMPORT_PROJECT_SOURCE',
  'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS',
  'SEARCH_WORKSPACE',
  'SEARCH_PROJECT_KNOWLEDGE',
  'GET_SOURCE_KNOWLEDGE_CHUNKS',
  'START_PROJECT_SOURCE_IMPORT_JOB',
  'GET_PROJECT_SOURCE_IMPORT_JOBS',
  'CANCEL_PROJECT_SOURCE_IMPORT_JOB',
  'RETRY_PROJECT_SOURCE_IMPORT_JOB',
  'CANCEL_PROJECT_SOURCE_IMPORT',
  'CANCEL_OPERATION',
  'TEST_EMBEDDING',
  'GET_SEMANTIC_INDEX_STATUS',
  'REBUILD_SEMANTIC_INDEX',
  'CANCEL_SEMANTIC_INDEX_REBUILD',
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

function isUsableOriginalTranscript(
  transcript: Transcript | null | undefined,
  expectedVideo: VideoRef,
): transcript is Transcript {
  return Boolean(
    transcript &&
      transcript.tid === expectedVideo.tid &&
      transcript.vid === expectedVideo.vid &&
      transcript.source !== 'translated' &&
      Array.isArray(transcript.cues) &&
      transcript.cues.length > 0,
  );
}

async function indexExistingTranscriptForSourceBestEffort(source: Source): Promise<void> {
  try {
    if (!source.video) return;
    const videoRef: VideoRef = { tid: source.video.tid, vid: source.video.vid };

    let transcript: Transcript | null = null;
    try {
      transcript = await loadOriginalTranscript(videoRef.tid, videoRef.vid);
    } catch (loadErr) {
      console.warn('[vsub] loadOriginalTranscript failed for membership index', loadErr);
    }

    if (!isUsableOriginalTranscript(transcript, videoRef)) {
      try {
        transcript = await loadTranscriptFromDB(videoRef, undefined, undefined, 'original');
      } catch (dbErr) {
        console.warn('[vsub] loadTranscriptFromDB failed for membership index', dbErr);
        transcript = null;
      }
    }

    if (!isUsableOriginalTranscript(transcript, videoRef)) {
      return;
    }

    const outcome = await autoIndexTranscript({
      video: videoRef,
      title: source.title,
      url: source.url,
      transcript,
      trigger: 'project-membership',
    });

    if (!outcome.ok) {
      console.warn('[vsub] auto-index on project membership failed', outcome.error ?? outcome.reason ?? outcome.status);
    }
  } catch (error: unknown) {
    console.error('[vsub] auto-index on project membership failed', error);
  }
}

export function isExtensionPageSender(sender?: chrome.runtime.MessageSender): boolean {
  if (!sender) return false;
  const runtimeId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;
  if (!runtimeId || sender.id !== runtimeId) return false;
  if (typeof sender.url !== 'string') return false;
  try {
    const parsed = new URL(sender.url);
    if (parsed.protocol !== 'chrome-extension:') return false;
    return parsed.host === runtimeId || sender.url.startsWith(`chrome-extension://${runtimeId}/`);
  } catch {
    return false;
  }
}

export const activeImportOperations = new Map<string, AbortController>();
/** sourceId -> number of import operations currently running for it. */
const activeImportSourceCounts = new Map<string, number>();

export function resetImportOperationsForTesting(): void {
  activeImportOperations.clear();
  activeImportSourceCounts.clear();
  importJobs.resetForTesting();
}

function cancelImportOperation(operationId: string): void {
  const controller = activeImportOperations.get(operationId);
  if (controller) {
    controller.abort(new DOMException('Operation cancelled', 'AbortError'));
    activeImportOperations.delete(operationId);
  }
}

/**
 * Durable multi-Source import jobs. Each item runs through the same
 * single-Source import path as IMPORT_PROJECT_SOURCE; the runner only
 * sequences items and persists their results.
 */
/**
 * Optional semantic index for Hybrid Knowledge retrieval. Its state never
 * feeds Knowledge readiness; see `createSemanticIndexService`.
 */
export const semanticIndex = createSemanticIndexService({ getSettings });

export const importJobs = createImportJobRunner({
  importSource: ({ operationId, projectId, sourceId, force }) =>
    handleImportProjectSource({
      type: 'IMPORT_PROJECT_SOURCE',
      operationId,
      projectId,
      sourceId,
      ...(force ? { force: true } : {}),
    }),
  cancelOperation: cancelImportOperation,
  listProjectSources: async (projectId) => {
    const project = await projectRepository.getProject(projectId);
    if (!project) return null;
    const sources = await sourceRepository.listProjectSources(projectId);
    return sources.map((source) => ({ id: source.id, title: source.title, video: source.video }));
  },
});

function trackImportSource(sourceId: string, delta: 1 | -1): void {
  const next = (activeImportSourceCounts.get(sourceId) ?? 0) + delta;
  if (next > 0) activeImportSourceCounts.set(sourceId, next);
  else activeImportSourceCounts.delete(sourceId);
}

/**
 * A video Source whose canonical key matches its own identity. Sources that
 * are not Bilibili parts can still be (re)indexed from a stored transcript,
 * but cannot fetch one without a tab.
 */
function consistentVideoRef(source: Source): VideoRef | null {
  if (source.type !== 'video' || !source.video) return null;
  const { tid, vid } = source.video;
  if (typeof vid !== 'string' || !vid.trim()) return null;
  if (source.canonicalKey !== `video:${tid}:${vid}`) return null;
  return { tid, vid };
}

async function getProjectSourceKnowledgeStatus(projectId: string) {
  const records = await readProjectSourceKnowledgeRecords(projectId);
  if (!records) {
    return {
      ok: false as const,
      reason: 'project-not-found' as const,
      error: `Project ${projectId} not found`,
    };
  }
  const sources: SourceKnowledgeStatus[] = records.map((record) => {
    const { source, document } = record;
    const ref = consistentVideoRef(source);
    const inFlight =
      activeImportSourceCounts.has(source.id) ||
      (ref !== null && getCachedAutoIndexStatus(`${ref.tid}:${ref.vid}`)?.status === 'indexing');
    const canFetchTranscript = isConsistentBilibiliSource(source).ok;
    const resolved = resolveKnowledgeReadiness({
      sourceId: source.id,
      document: document
        ? { status: document.status, errorMessage: document.errorMessage, updatedAt: document.updatedAt }
        : null,
      storedChunks: record.storedChunks,
      hasOriginalTranscript: record.hasOriginalTranscript,
      canFetchTranscript,
      inFlight,
    });
    return {
      sourceId: source.id,
      readiness: resolved.readiness,
      ...(resolved.error ? { error: resolved.error } : {}),
      chunksCount: record.storedChunks,
      ...(document ? { updatedAt: document.updatedAt } : {}),
      hasOriginalTranscript: record.hasOriginalTranscript,
      canFetchTranscript,
      projectCount: record.projectCount,
    };
  });
  return {
    ok: true as const,
    projectId,
    sources,
    summary: summarizeKnowledgeReadiness(sources),
  };
}

async function handleImportProjectSource(
  message: Extract<Request, { type: 'IMPORT_PROJECT_SOURCE' }>,
): Promise<ImportProjectSourceResult> {
  const { operationId, projectId, sourceId, force } = message;

  if (
    typeof operationId !== 'string' ||
    !operationId.trim() ||
    typeof projectId !== 'string' ||
    !projectId.trim() ||
    typeof sourceId !== 'string' ||
    !sourceId.trim()
  ) {
    return {
      ok: false,
      reason: 'unsupported',
      error: 'Invalid or missing operationId, projectId, or sourceId',
      operationId: operationId ?? '',
      projectId: projectId ?? '',
      sourceId: sourceId ?? '',
    };
  }

  if (activeImportOperations.has(operationId)) {
    return {
      ok: false,
      reason: 'unsupported',
      error: `An active import operation with id "${operationId}" is already in progress`,
      operationId,
      projectId,
      sourceId,
    };
  }

  const controller = new AbortController();
  activeImportOperations.set(operationId, controller);
  trackImportSource(sourceId, 1);

  try {
    if (controller.signal.aborted) {
      return {
        ok: false,
        reason: 'cancelled',
        error: 'Operation cancelled',
        operationId,
        projectId,
        sourceId,
      };
    }

    // 1. Independently load durable Project/Source and verify exact effective membership before acquisition
    const exactRecord = await sourceRepository.getExactProjectSource(projectId, sourceId);
    if (!exactRecord) {
      const project = await projectRepository.getProject(projectId);
      if (!project) {
        return {
          ok: false,
          reason: 'project-not-found',
          error: `Project ${projectId} not found`,
          operationId,
          projectId,
          sourceId,
        };
      }
      const source = await sourceRepository.getSource(sourceId);
      if (!source) {
        return {
          ok: false,
          reason: 'source-not-found',
          error: `Source ${sourceId} not found`,
          operationId,
          projectId,
          sourceId,
        };
      }
      return {
        ok: false,
        reason: 'membership-revoked',
        error: `Source ${sourceId} is not an effective member of project ${projectId}`,
        operationId,
        projectId,
        sourceId,
      };
    }

    const { source } = exactRecord;

    // 2. Validate source identity. A consistent Bilibili part can fetch its
    // transcript tablessly; any other consistent video Source can only be
    // indexed from a transcript that is already stored.
    const consistency = isConsistentBilibiliSource(source);
    const genericRef =
      !consistency.ok && consistency.reason === 'unsupported' && source.video?.tid !== 'bilibili'
        ? consistentVideoRef(source)
        : null;
    if (!consistency.ok && !genericRef) {
      return {
        ok: false,
        reason: consistency.reason,
        error: consistency.error,
        operationId,
        projectId,
        sourceId,
      };
    }

    const videoRef: VideoRef = consistency.ok ? consistency.video : genericRef!;

    if (controller.signal.aborted) {
      return {
        ok: false,
        reason: 'cancelled',
        error: 'Operation cancelled',
        operationId,
        projectId,
        sourceId,
      };
    }

    // 3. Reuse usable original transcript if already exists in IDB/storage
    let transcript: Transcript | null = null;
    let fromIDB = false;
    try {
      const idbTranscript = await loadTranscriptFromDB(videoRef, undefined, undefined, 'original');
      if (isUsableOriginalTranscript(idbTranscript, videoRef)) {
        transcript = idbTranscript;
        fromIDB = true;
      }
    } catch (loadErr) {
      console.warn('[vsub] loadTranscriptFromDB failed during source import', loadErr);
    }

    if (!transcript) {
      try {
        const cached = await loadOriginalTranscript(videoRef.tid, videoRef.vid);
        if (isUsableOriginalTranscript(cached, videoRef)) {
          transcript = cached;
          fromIDB = false;
        }
      } catch {
        // IDB is authoritative; cache miss is expected
      }
    }

    // 4. If usable transcript was only found in cache (not IDB), persist to IDB before indexing
    if (transcript && !fromIDB) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          reason: 'cancelled',
          error: 'Operation cancelled',
          operationId,
          projectId,
          sourceId,
        };
      }

      const isStillMember = await sourceRepository.hasExactProjectSourceMembership(projectId, sourceId);
      if (!isStillMember) {
        return {
          ok: false,
          reason: 'membership-revoked',
          error: `Source ${sourceId} is no longer an effective member of project ${projectId}`,
          operationId,
          projectId,
          sourceId,
        };
      }

      try {
        await saveTranscriptToDB(transcript);
      } catch (persistErr) {
        return {
          ok: false,
          reason: 'persistence-failure',
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
          operationId,
          projectId,
          sourceId,
        };
      }
    }

    // 5. If no existing usable transcript, fetch tablessly using Bilibili adapter primitives
    if (!transcript && !consistency.ok) {
      return {
        ok: false,
        reason: 'unsupported',
        error: '该来源暂无已保存的字幕，且不支持后台获取；请打开原视频获取字幕后重试',
        operationId,
        projectId,
        sourceId,
      };
    }

    if (!transcript) {
      if (controller.signal.aborted) {
        return {
          ok: false,
          reason: 'cancelled',
          error: 'Operation cancelled',
          operationId,
          projectId,
          sourceId,
        };
      }

      let meta: BilibiliMeta | null = null;
      try {
        meta = await fetchMeta(source.url, {
          signal: controller.signal,
          strictPart: true,
        });
      } catch (err) {
        if (controller.signal.aborted) {
          return {
            ok: false,
            reason: 'cancelled',
            error: 'Operation cancelled',
            operationId,
            projectId,
            sourceId,
          };
        }
        return {
          ok: false,
          reason: 'network-error',
          error: err instanceof Error ? err.message : String(err),
          operationId,
          projectId,
          sourceId,
        };
      }

      if (controller.signal.aborted) {
        return {
          ok: false,
          reason: 'cancelled',
          error: 'Operation cancelled',
          operationId,
          projectId,
          sourceId,
        };
      }

      if (!meta) {
        return {
          ok: false,
          reason: 'identity-mismatch',
          error: 'Requested video part was not found or is out of range',
          operationId,
          projectId,
          sourceId,
        };
      }

      if (meta.needLogin) {
        return {
          ok: false,
          reason: 'login-required',
          error: 'Login required to view subtitles for this video',
          operationId,
          projectId,
          sourceId,
        };
      }

      if (!meta.subtitles || meta.subtitles.length === 0) {
        return {
          ok: false,
          reason: 'no-subtitles',
          error: 'No subtitles available for this video',
          operationId,
          projectId,
          sourceId,
        };
      }

      const settings = await getSettings();
      const preferLang = settings?.language ?? 'zh-CN';
      const chosenSub = pickSubtitle(meta.subtitles, preferLang);
      if (!chosenSub) {
        return {
          ok: false,
          reason: 'no-subtitles',
          error: 'No suitable subtitle found for preferred language',
          operationId,
          projectId,
          sourceId,
        };
      }

      let cues: Cue[] = [];
      try {
        cues = await fetchSubtitle(chosenSub, { signal: controller.signal });
      } catch (err) {
        if (controller.signal.aborted) {
          return {
            ok: false,
            reason: 'cancelled',
            error: 'Operation cancelled',
            operationId,
            projectId,
            sourceId,
          };
        }
        return {
          ok: false,
          reason: 'network-error',
          error: err instanceof Error ? err.message : String(err),
          operationId,
          projectId,
          sourceId,
        };
      }

      if (controller.signal.aborted) {
        return {
          ok: false,
          reason: 'cancelled',
          error: 'Operation cancelled',
          operationId,
          projectId,
          sourceId,
        };
      }

      if (!Array.isArray(cues) || cues.length === 0) {
        return {
          ok: false,
          reason: 'no-subtitles',
          error: 'Subtitle contains no cues',
          operationId,
          projectId,
          sourceId,
        };
      }

      const fetchedTranscript: Transcript = {
        tid: videoRef.tid,
        vid: videoRef.vid,
        lang: chosenSub.lan,
        cues,
        source: 'native',
        fetchedAt: Date.now(),
      };

      // 5. Durably persist original transcript with exact Source VideoRef
      try {
        await saveTranscriptToDB(fetchedTranscript);
      } catch (persistErr) {
        return {
          ok: false,
          reason: 'persistence-failure',
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
          operationId,
          projectId,
          sourceId,
        };
      }

      try {
        await saveTranscript(fetchedTranscript);
      } catch {
        // Cache mirror failure is non-fatal
      }

      transcript = fetchedTranscript;
    }

    if (controller.signal.aborted) {
      return {
        ok: false,
        reason: 'cancelled',
        error: 'Operation cancelled',
        operationId,
        projectId,
        sourceId,
      };
    }

    // 6. Revalidate exact target membership after network work before durable commit/index
    const isStillMember = await sourceRepository.hasExactProjectSourceMembership(projectId, sourceId);
    if (!isStillMember) {
      return {
        ok: false,
        reason: 'membership-revoked',
        error: `Source ${sourceId} is no longer an effective member of project ${projectId}`,
        operationId,
        projectId,
        sourceId,
      };
    }

    // 7. Auto-index transcript with explicit project-membership semantics
    let indexOutcome;
    try {
      indexOutcome = await autoIndexTranscript({
        video: videoRef,
        title: source.title,
        url: source.url,
        transcript,
        force,
        trigger: 'project-membership',
        projectId,
      });
    } catch (indexErr) {
      return {
        ok: false,
        reason: 'index-failure',
        error: indexErr instanceof Error ? indexErr.message : String(indexErr),
        operationId,
        projectId,
        sourceId,
      };
    }

    if (!indexOutcome.ok) {
      return {
        ok: false,
        reason: indexOutcome.reason === 'membership-revoked' ? 'membership-revoked' : 'index-failure',
        error: indexOutcome.error ?? indexOutcome.reason ?? 'Failed to index transcript',
        operationId,
        projectId,
        sourceId,
      };
    }

    const finalStatus =
      indexOutcome.reason === 'already-indexed' || indexOutcome.status === 'skipped'
        ? 'already-indexed'
        : 'indexed';

    return {
      ok: true,
      status: finalStatus,
      operationId,
      projectId,
      sourceId,
      video: videoRef,
      documentId: indexOutcome.document?.id ?? `doc_bilibili:${videoRef.vid}`,
    };
  } finally {
    trackImportSource(sourceId, -1);
    if (activeImportOperations.get(operationId) === controller) {
      activeImportOperations.delete(operationId);
    }
  }
}

const DEFAULT_EXPLORER_SEARCH_RESULTS = 20;
const MAX_EXPLORER_SEARCH_RESULTS = 50;

function toProjectKnowledgeItem(
  chunk: KnowledgeChunk,
  reference: MessageReference,
  score?: number,
): ProjectKnowledgeItem {
  return {
    chunkId: chunk.id,
    sourceId: chunk.sourceId,
    chunkIndex: chunk.chunkIndex,
    content: chunk.content,
    fromMs: chunk.fromMs,
    toMs: chunk.toMs,
    ...(score === undefined ? {} : { score }),
    reference: { ...reference },
  };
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

    case 'GET_BILIBILI_PARTS':
      return await fetchBilibiliPartsInfo(message.pageUrl);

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

    case 'TEST_EMBEDDING': {
      // Sends a fixed probe sentence to a user-typed endpoint: settings pages only.
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: embedding test is restricted to extension pages');
      }
      return semanticIndex.test(message.embedding);
    }

    case 'GET_SEMANTIC_INDEX_STATUS': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: semantic index status is restricted to extension pages');
      }
      return { ok: true, status: await semanticIndex.status() };
    }

    case 'REBUILD_SEMANTIC_INDEX': {
      // Starting a build sends Knowledge text to the configured embedding service.
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: semantic index rebuild is restricted to extension pages');
      }
      return semanticIndex.rebuild();
    }

    case 'CANCEL_SEMANTIC_INDEX_REBUILD': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: semantic index control is restricted to extension pages');
      }
      return { ok: true, status: await semanticIndex.cancel() };
    }

    case 'GET_CONVERSATIONS':
      return conversationRepository.listConversations(message.videoKey);

    case 'GET_CONVERSATION':
      return conversationRepository.getConversation(message.conversationId);

    case 'GET_CONVERSATION_MESSAGES':
      return conversationRepository.listMessages(message.conversationId);

    case 'CREATE_CONVERSATION':
      if (message.draft) {
        // A new draft is a good moment to drop drafts that were abandoned.
        void conversationRepository
          .deleteStaleDraftConversations(STALE_DRAFT_MS)
          .catch((error: unknown) => console.error('[vsub] could not drop stale drafts', error));
      }
      return conversationRepository.createConversation({
        video: message.video,
        title: message.title,
        ...(message.projectIds === undefined ? {} : { projectIds: message.projectIds }),
        ...(message.draft ? { draft: true } : {}),
      });

    case 'UPDATE_CONVERSATION': {
      const patch = message.patch;
      let updated: Conversation | null;
      if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
        const projectIds = Object.prototype.hasOwnProperty.call(patch, 'projectIds')
          ? patch.projectIds
          : undefined;
        if (projectIds !== undefined) {
          const { projectIds: _projectIds, ...metadataPatch } = patch;
          updated = await conversationRepository.setConversationProjects(
            message.conversationId,
            projectIds,
            metadataPatch,
          );
        } else {
          updated = await conversationRepository.updateConversation(
            message.conversationId,
            patch,
          );
        }
      } else {
        updated = await conversationRepository.updateConversation(message.conversationId, patch);
      }
      // Revocation is post-success only: a null result or a rejection means
      // the narrowing never persisted, so in-flight scope stays authorized.
      // A successful update whose scope no longer contains a project an
      // active turn tracked revokes exactly those turns; title edits and
      // scope additions match nothing.
      if (updated) {
        revokeTurnsForNarrowedScope(
          message.conversationId,
          toDurableProjectIds(updated.projectIds),
        );
      }
      return updated;
    }

    case 'DELETE_CONVERSATION': {
      const conversationId = message.conversationId;
      // Revoke every active or in-flight turn authorized under this durable
      // conversation id, synchronously and before the repository delete even
      // starts: the abort stops the model request, the generation bump makes
      // `owns()` false so no further deltas or tool events can emit, and the
      // revocation latch blocks terminal persistence — including the
      // 'interrupted' write a plain user abort still keeps. The one thing the
      // panel does get is the turn's terminal stop notice, emitted ahead of
      // the latch below, so the deleted conversation never leaves a pending
      // assistant entry behind.
      revokeTurnsForConversation(conversationId);
      await conversationRepository.deleteConversation(conversationId);
      return { ok: true };
    }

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
      await indexExistingTranscriptForSourceBestEffort(result.source);
      return result.project;
    }

    case 'UPDATE_PROJECT': {
      const patch: projectRepository.ProjectUpdateInput = {};
      if (message.name !== undefined) patch.name = message.name;
      if (Object.prototype.hasOwnProperty.call(message, 'description')) {
        patch.description = message.description ?? null;
      }
      return projectRepository.updateProject(message.projectId, patch);
    }

    case 'DELETE_PROJECT': {
      const projectId = message.projectId;
      await projectRepository.deleteProject(projectId);
      // Only after the delete has persisted (it strips the project from every
      // Conversation scope) revoke each active turn whose tracked effective
      // scope still includes it. Turns scoped to other projects survive, and
      // a rejection above never reaches this line.
      revokeTurnsWithProjectAccess(projectId);
      return { ok: true };
    }

    case 'GET_PROJECT_SOURCES':
      return sourceRepository.listProjectSources(message.projectId);

    case 'ADD_VIDEO_TO_PROJECT': {
      const video = requireVideoInfo(message.video);
      const source = await sourceRepository.addVideoToProject(message.projectId, video);
      await indexExistingTranscriptForSourceBestEffort(source);
      return source;
    }

    case 'REMOVE_SOURCE_FROM_PROJECT': {
      const projectId = message.projectId;
      await sourceRepository.removeSourceFromProject(projectId, message.sourceId);
      // Only after the removal has persisted: the source's chunks are gone
      // from this project's retrieval set, so any in-flight durable turn
      // still authorized under the project must not keep or release
      // knowledge content fetched from it — exactly the DELETE_PROJECT
      // predicate. A rejection above never reaches this line.
      revokeTurnsWithProjectAccess(projectId);
      return { ok: true };
    }

    case 'SEARCH_WORKSPACE': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: workspace search is restricted to extension pages');
      }
      if (typeof message.query !== 'string') {
        return { ok: false, reason: 'invalid-request', error: 'Invalid query' };
      }
      try {
        const results = await searchWorkspace(message.query);
        return { ok: true, query: message.query, ...results };
      } catch (error: unknown) {
        return { ok: false, reason: 'network-error', error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'SEARCH_PROJECT_KNOWLEDGE': {
      // Knowledge content is user data: only extension pages may read it.
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: knowledge reads are restricted to extension pages');
      }
      const { projectId, query } = message;
      if (typeof projectId !== 'string' || !projectId.trim() || typeof query !== 'string') {
        return { ok: false, reason: 'invalid-request', error: 'Invalid projectId or query' };
      }
      const limit =
        typeof message.limit === 'number' && Number.isFinite(message.limit)
          ? Math.min(Math.max(Math.floor(message.limit), 1), MAX_EXPLORER_SEARCH_RESULTS)
          : DEFAULT_EXPLORER_SEARCH_RESULTS;
      try {
        // The scope is exactly the requested Project; the repository resolves
        // its effective memberships inside one readonly transaction.
        const hits = await searchKnowledge(query, { projectIds: [projectId] }, limit);
        return {
          ok: true,
          projectId,
          query,
          hits: hits.map((hit) => toProjectKnowledgeItem(hit.chunk, hit.reference, hit.score)),
        };
      } catch (error: unknown) {
        return { ok: false, reason: 'network-error', error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'GET_SOURCE_KNOWLEDGE_CHUNKS': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: knowledge reads are restricted to extension pages');
      }
      const { projectId, sourceId } = message;
      if (typeof projectId !== 'string' || !projectId.trim() || typeof sourceId !== 'string' || !sourceId.trim()) {
        return { ok: false, reason: 'invalid-request', error: 'Invalid projectId or sourceId' };
      }
      try {
        const chunks = await listSourceKnowledgeInScope(sourceId, { projectIds: [projectId] });
        if (!chunks) {
          return { ok: false, reason: 'not-found', error: '该来源不在此项目中或不存在' };
        }
        return {
          ok: true,
          projectId,
          sourceId,
          chunks: chunks.map((item) => toProjectKnowledgeItem(item.chunk, item.reference)),
        };
      } catch (error: unknown) {
        return { ok: false, reason: 'network-error', error: error instanceof Error ? error.message : String(error) };
      }
    }

    case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS': {
      if (typeof message.projectId !== 'string' || !message.projectId.trim()) {
        return { ok: false, reason: 'project-not-found', error: 'Missing projectId' };
      }
      try {
        return await getProjectSourceKnowledgeStatus(message.projectId);
      } catch (error: unknown) {
        return {
          ok: false,
          reason: 'network-error',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case 'GET_SOURCE_PROJECTS': {
      if ('sourceId' in message) return sourceRepository.listSourceProjects(message.sourceId);
      if ('video' in message) {
        return sourceRepository.listSourceProjectsByVideo(message.video);
      }
      return [];
    }

    case 'IMPORT_PROJECT_SOURCE': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: mutating import requests are restricted to extension pages');
      }
      try {
        return await handleImportProjectSource(message);
      } catch (error: unknown) {
        const messageText = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          reason: 'network-error',
          operationId: typeof message?.operationId === 'string' ? message.operationId : '',
          projectId: typeof message?.projectId === 'string' ? message.projectId : '',
          sourceId: typeof message?.sourceId === 'string' ? message.sourceId : '',
          error: messageText,
        };
      }
    }

    case 'CANCEL_PROJECT_SOURCE_IMPORT':
    case 'CANCEL_OPERATION': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: cancellation requests are restricted to extension pages');
      }
      try {
        cancelImportOperation(message.operationId);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }

    case 'START_PROJECT_SOURCE_IMPORT_JOB':
    case 'CANCEL_PROJECT_SOURCE_IMPORT_JOB':
    case 'RETRY_PROJECT_SOURCE_IMPORT_JOB': {
      if (!isExtensionPageSender(sender)) {
        throw new Error('Unauthorized sender: import job requests are restricted to extension pages');
      }
      try {
        if (message.type === 'START_PROJECT_SOURCE_IMPORT_JOB') {
          return await importJobs.startJob(message.projectId, message.sourceIds);
        }
        if (message.type === 'CANCEL_PROJECT_SOURCE_IMPORT_JOB') {
          return await importJobs.cancelJob(message.jobId);
        }
        return await importJobs.retryJob(message.jobId);
      } catch (error: unknown) {
        return {
          ok: false,
          reason: 'network-error',
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    case 'GET_PROJECT_SOURCE_IMPORT_JOBS': {
      try {
        const jobs = await importJobs.listJobs({
          ...(typeof message.projectId === 'string' ? { projectId: message.projectId } : {}),
          ...(typeof message.jobId === 'string' ? { jobId: message.jobId } : {}),
        });
        return { ok: true, jobs };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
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
      // Only after the document and its chunks are gone. The background has
      // no read mapping a document id back to the projects that were
      // retrievable from it, so this takes the secure conservative policy:
      // revoke every active project-scoped durable turn. Video-only durable
      // turns and every ephemeral/history-off turn keep running.
      revokeProjectScopedDurableTurns();
      return { ok: true };

    case 'GET_AUTO_INDEX_STATUS': {
      try {
        const status = await getAutoIndexStatus(message.videoKey);
        return { ok: true, status };
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }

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
    // Conversation records are the durable authorization behind every tracked
    // turn scope: clearing them leaves no durable grant for an in-flight
    // model, so all active durable turns are revoked synchronously before the
    // first clearing operation begins. Ephemeral/history-off turns were never
    // durable-authorized — not even when their command named an existing
    // conversation — and keep running. `transcripts` never revokes; the
    // `knowledge` lane revokes project-scoped durable turns, but only after
    // the clear itself has succeeded (below).
    if (target === 'conversations' || target === 'all') {
      revokeAllDurableTurns();
    }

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
      // A build in flight would otherwise keep embedding chunks being cleared.
      semanticIndex.stop();
      operations.push(clearKnowledgeBase());
      resetAutoIndexStateForTesting();
    }

    const results = await Promise.allSettled(operations);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    if (failure) throw failure.reason;

    // Knowledge-content removal revocation for the knowledge-only target,
    // and only once `clearKnowledgeBase` has actually succeeded: durable
    // turns holding a non-empty authorized project scope must not keep or
    // release content that is no longer retrievable. Video-only durable
    // turns never read knowledge and finish normally, and ephemeral or
    // history-off turns were never durable-authorized at all. `all` needs
    // nothing here: the up-front durable-wide revocation above (kept for
    // its own conversation-removal reason) already covers them. A rejected
    // clear returns through the catch below and revokes nothing.
    if (target === 'knowledge') {
      revokeProjectScopedDurableTurns();
    }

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
    const res = (await chrome.tabs.sendMessage(tabId, { type: 'CS_PROBE_VIDEO' })) as
      | PageVideo
      | { video?: PageVideo }
      | null;
    if (!res) return null;
    if ('tid' in res && 'vid' in res && res.tid && res.vid) return res as PageVideo;
    if ('video' in res && res.video && res.video.tid && res.video.vid) return res.video;
    return res as PageVideo;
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

export const ASR_ARMED_EXPIRY_MS = 20_000;

export interface PortAsrState {
  generation: number;
  pendingStartRunId: string | null;
  activeRunId: string | null;
  flushingRunId: string | null;
  hasEmittedTerminalForRun: Set<string>;
  hasSavedTranscriptForRun: Set<string>;
  emitPortMessage: (event: AsrPortEvent) => void;
  port: chrome.runtime.Port;
}

export interface PendingArm {
  runId: string;
  generation: number;
  tabId: number;
  windowId: number;
  video: { tid: Tid; vid: string };
  portState: PortAsrState;
  timer: ReturnType<typeof setTimeout> | null;
  expiresAt: number;
}

let globalPendingArm: PendingArm | null = null;
let mockClockNow: (() => number) | null = null;

function getNow(): number {
  return mockClockNow ? mockClockNow() : Date.now();
}

export function setArmClockForTesting(nowFn: (() => number) | null): void {
  mockClockNow = nowFn;
}

export function resetArmedStateForTesting(): void {
  if (globalPendingArm) {
    if (globalPendingArm.timer) clearTimeout(globalPendingArm.timer);
    clearActionBadge(globalPendingArm.tabId);
    globalPendingArm = null;
  }
  mockClockNow = null;
}

export function expireArmedRunForTesting(): void {
  if (globalPendingArm) {
    const arm = globalPendingArm;
    globalPendingArm = null;
    if (arm.timer) clearTimeout(arm.timer);
    clearActionBadge(arm.tabId);
    arm.portState.pendingStartRunId = null;
    if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
      arm.portState.hasEmittedTerminalForRun.add(arm.runId);
      arm.portState.emitPortMessage({ type: 'error', message: '等待超时，请重新点击开始识别。' });
    }
  }
}

export function getPendingArmForTesting(): PendingArm | null {
  return globalPendingArm;
}

function setActionBadge(tabId: number, text: string): void {
  try {
    void chrome.action?.setBadgeText?.({ tabId, text })?.catch?.(() => {});
  } catch {
    // ignore
  }
}

function clearActionBadge(tabId: number): void {
  setActionBadge(tabId, '');
}

export function handleTabUpdatedForAsr(tabId: number, changeInfo: chrome.tabs.TabChangeInfo): void {
  if (changeInfo.url && globalPendingArm && globalPendingArm.tabId === tabId) {
    const arm = globalPendingArm;
    globalPendingArm = null;
    if (arm.timer) clearTimeout(arm.timer);
    clearActionBadge(arm.tabId);
    arm.portState.pendingStartRunId = null;
    if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
      arm.portState.hasEmittedTerminalForRun.add(arm.runId);
      arm.portState.emitPortMessage({ type: 'error', message: '视频标签页已跳转，已取消等待。' });
    }
  }
}

export function handleTabRemovedForAsr(tabId: number): void {
  if (globalPendingArm && globalPendingArm.tabId === tabId) {
    const arm = globalPendingArm;
    globalPendingArm = null;
    if (arm.timer) clearTimeout(arm.timer);
    clearActionBadge(arm.tabId);
    arm.portState.pendingStartRunId = null;
    if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
      arm.portState.hasEmittedTerminalForRun.add(arm.runId);
      arm.portState.emitPortMessage({ type: 'error', message: '视频标签页已关闭。' });
    }
  }
}

export async function handleAsrActionClick(tab: chrome.tabs.Tab): Promise<void> {
  if (tab?.id != null) {
    try {
      chrome.sidePanel?.open?.({ tabId: tab.id })?.catch?.((err) => {
        console.debug?.('[vsub] sidePanel.open failed', err);
      });
    } catch {
      // catch only
    }
  }

  if (!globalPendingArm) {
    if (tab?.id != null) {
      clearActionBadge(tab.id);
    }
    return;
  }

  const arm = globalPendingArm;
  const now = getNow();

  if (now >= arm.expiresAt) {
    globalPendingArm = null;
    if (arm.timer) clearTimeout(arm.timer);
    clearActionBadge(arm.tabId);
    arm.portState.pendingStartRunId = null;
    if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
      arm.portState.hasEmittedTerminalForRun.add(arm.runId);
      arm.portState.emitPortMessage({ type: 'error', message: '等待超时，请重新点击开始识别。' });
    }
    return;
  }

  const hasValidActionWindow = typeof tab.windowId === 'number' && Number.isFinite(tab.windowId);
  const isDifferentTab = tab.id == null || tab.id !== arm.tabId;
  const isDifferentWindow = !hasValidActionWindow || tab.windowId !== arm.windowId;
  const isNotActive = tab.active !== true;

  if (isDifferentTab || isDifferentWindow || isNotActive) {
    globalPendingArm = null;
    if (arm.timer) clearTimeout(arm.timer);
    clearActionBadge(arm.tabId);
    arm.portState.pendingStartRunId = null;
    if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
      arm.portState.hasEmittedTerminalForRun.add(arm.runId);
      arm.portState.emitPortMessage({
        type: 'error',
        message: '请在视频所在的标签页及窗口点击扩展图标。',
      });
    }
    return;
  }

  // Atomically consume/clear arm before async work to prevent double start
  globalPendingArm = null;
  if (arm.timer) clearTimeout(arm.timer);
  clearActionBadge(arm.tabId);

  const { portState, runId, generation, tabId } = arm;

  if (portState.generation !== generation || portState.pendingStartRunId !== runId) {
    return;
  }

  // Fresh-probe action tab.id
  const freshPage = await probe(tabId);
  if (portState.generation !== generation || portState.pendingStartRunId !== runId) {
    return;
  }

  if (!freshPage) {
    portState.pendingStartRunId = null;
    if (!portState.hasEmittedTerminalForRun.has(runId)) {
      portState.hasEmittedTerminalForRun.add(runId);
      portState.emitPortMessage({ type: 'error', message: '这个标签页上没找到视频。' });
    }
    return;
  }

  if (freshPage.tid !== arm.video.tid || freshPage.vid !== arm.video.vid) {
    portState.pendingStartRunId = null;
    if (!portState.hasEmittedTerminalForRun.has(runId)) {
      portState.hasEmittedTerminalForRun.add(runId);
      portState.emitPortMessage({ type: 'error', message: '视频已发生改变，请重新识别。' });
    }
    return;
  }

  const settings = await getSettings();
  if (portState.generation !== generation || portState.pendingStartRunId !== runId) {
    return;
  }

  if (!settings.asr?.enabled) {
    portState.pendingStartRunId = null;
    if (!portState.hasEmittedTerminalForRun.has(runId)) {
      portState.hasEmittedTerminalForRun.add(runId);
      portState.emitPortMessage({ type: 'error', message: '语音识别没有开启，去设置页打开并填好接口。' });
    }
    return;
  }

  portState.pendingStartRunId = null;
  portState.activeRunId = runId;

  try {
    await asr.start(
      tabId,
      freshPage,
      settings,
      (event) => {
        if (runId !== portState.activeRunId && runId !== portState.flushingRunId) {
          return;
        }

        if (event.type === 'done' || event.type === 'error') {
          if (portState.hasEmittedTerminalForRun.has(runId)) return;
          portState.hasEmittedTerminalForRun.add(runId);

          if (event.type === 'done') {
            if (!portState.hasSavedTranscriptForRun.has(runId)) {
              portState.hasSavedTranscriptForRun.add(runId);
              const runTask = (async () => {
                let p1: unknown;
                try {
                  p1 = saveTranscript(event.transcript);
                  const p2 = saveTranscriptToDB(event.transcript);
                  if (p1 && typeof (p1 as Promise<unknown>).then === 'function') await p1;
                  if (p2 && typeof (p2 as Promise<unknown>).then === 'function') await p2;
                } catch (saveError) {
                  if (portState.activeRunId === runId) portState.activeRunId = null;
                  if (portState.flushingRunId === runId) portState.flushingRunId = null;
                  portState.emitPortMessage({
                    type: 'error',
                    message: `保存转录结果失败: ${saveError instanceof Error ? saveError.message : String(saveError)}`,
                  });
                  return;
                }

                try {
                  if (
                    settings?.knowledgeBase?.autoIndex ||
                    (p1 && typeof (p1 as Promise<unknown>).then === 'function')
                  ) {
                    const currentSettings = await getSettings();
                    if (currentSettings?.knowledgeBase?.autoIndex) {
                      await autoIndexTranscript({
                        video: { tid: event.transcript.tid, vid: event.transcript.vid },
                        title: freshPage.title || '未命名视频',
                        url: freshPage.url,
                        transcript: event.transcript,
                      });
                    }
                  }
                } catch (indexError) {
                  console.error('[vsub] ASR autoIndex failed', indexError);
                }

                if (portState.activeRunId === runId) portState.activeRunId = null;
                if (portState.flushingRunId === runId) portState.flushingRunId = null;

                portState.emitPortMessage(event);
              })();
              trackPendingAutoIndex(runTask);
              return;
            }
          }

          if (portState.activeRunId === runId) portState.activeRunId = null;
          if (portState.flushingRunId === runId) portState.flushingRunId = null;

          portState.emitPortMessage(event);
          return;
        }

        portState.emitPortMessage(event);
      },
      runId,
      {
        revalidateVideo: async (targetTabId: number) => {
          return await probe(targetTabId);
        },
      },
    );
  } catch (error: unknown) {
    if (
      portState.generation === generation &&
      (portState.pendingStartRunId === runId || portState.activeRunId === runId)
    ) {
      portState.pendingStartRunId = null;
      portState.activeRunId = null;
      if (!portState.hasEmittedTerminalForRun.has(runId)) {
        portState.hasEmittedTerminalForRun.add(runId);
        portState.emitPortMessage({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

export function attachAsrPort(port: chrome.runtime.Port): void {
  const portState: PortAsrState = {
    generation: 0,
    pendingStartRunId: null,
    activeRunId: null,
    flushingRunId: null,
    hasEmittedTerminalForRun: new Set<string>(),
    hasSavedTranscriptForRun: new Set<string>(),
    emitPortMessage: (event: AsrPortEvent) => {
      try {
        port.postMessage(event);
      } catch {
        // The panel may have closed.
      }
    },
    port,
  };

  port.onMessage.addListener((command: AsrPortCommand) => {
    if (command.type === 'stop') {
      portState.generation++;

      // If this port owns the pending arm:
      if (globalPendingArm && globalPendingArm.portState === portState) {
        const targetRunId = globalPendingArm.runId;
        const tabId = globalPendingArm.tabId;
        if (globalPendingArm.timer) clearTimeout(globalPendingArm.timer);
        globalPendingArm = null;
        clearActionBadge(tabId);
        portState.pendingStartRunId = null;
        if (!portState.hasEmittedTerminalForRun.has(targetRunId)) {
          portState.hasEmittedTerminalForRun.add(targetRunId);
          portState.emitPortMessage({ type: 'error', message: '已取消。' });
        }
        // Do not call asr.stop() because session never started!
        return;
      }

      // If pending start before arm (initial probe or settings await):
      if (portState.pendingStartRunId) {
        const targetRunId = portState.pendingStartRunId;
        portState.pendingStartRunId = null;
        if (!portState.hasEmittedTerminalForRun.has(targetRunId)) {
          portState.hasEmittedTerminalForRun.add(targetRunId);
          portState.emitPortMessage({ type: 'error', message: '已取消。' });
        }
        // Do not call asr.stop() because session never started!
        return;
      }

      if (portState.activeRunId) {
        const targetRunId = portState.activeRunId;
        portState.flushingRunId = targetRunId;
        portState.activeRunId = null;
        void asr.stop({ mode: 'flush', targetRunId });
        return;
      }

      if (portState.flushingRunId) {
        // Repeated stop while already flushing
        void asr.stop({ mode: 'flush', targetRunId: portState.flushingRunId });
        return;
      }

      return;
    }

    // command.type === 'start'
    if (portState.activeRunId !== null || portState.flushingRunId !== null) {
      portState.emitPortMessage({ type: 'error', message: '已经有一个识别任务在跑了。' });
      return;
    }

    // Check if arm already exists globally
    if (globalPendingArm !== null) {
      if (getNow() >= globalPendingArm.expiresAt) {
        const expiredArm = globalPendingArm;
        globalPendingArm = null;
        if (expiredArm.timer) clearTimeout(expiredArm.timer);
        clearActionBadge(expiredArm.tabId);
        expiredArm.portState.pendingStartRunId = null;
        if (!expiredArm.portState.hasEmittedTerminalForRun.has(expiredArm.runId)) {
          expiredArm.portState.hasEmittedTerminalForRun.add(expiredArm.runId);
          expiredArm.portState.emitPortMessage({ type: 'error', message: '等待超时，请重新点击开始识别。' });
        }
      } else {
        // Enforce only one armed run globally. A separate port/start while armed must receive a clear error and not disturb owner.
        // A duplicate start on same arm should be rejected predictably.
        portState.emitPortMessage({ type: 'error', message: '已经有一个识别任务在跑了。' });
        return;
      }
    }

    const requestGen = ++portState.generation;
    const runId = crypto.randomUUID();
    portState.pendingStartRunId = runId;

    void (async () => {
      try {
        const page = await probe(command.tabId);
        if (portState.generation !== requestGen || portState.pendingStartRunId !== runId) {
          return;
        }
        if (!page) {
          portState.pendingStartRunId = null;
          if (!portState.hasEmittedTerminalForRun.has(runId)) {
            portState.hasEmittedTerminalForRun.add(runId);
            portState.emitPortMessage({ type: 'error', message: '这个标签页上没找到视频。' });
          }
          return;
        }

        const settings = await getSettings();
        if (portState.generation !== requestGen || portState.pendingStartRunId !== runId) {
          return;
        }

        if (!settings.asr?.enabled) {
          portState.pendingStartRunId = null;
          if (!portState.hasEmittedTerminalForRun.has(runId)) {
            portState.hasEmittedTerminalForRun.add(runId);
            portState.emitPortMessage({ type: 'error', message: '语音识别没有开启，去设置页打开并填好接口。' });
          }
          return;
        }

        const currentPendingArm = globalPendingArm as PendingArm | null;
        if (currentPendingArm !== null && getNow() < currentPendingArm.expiresAt) {
          portState.pendingStartRunId = null;
          if (!portState.hasEmittedTerminalForRun.has(runId)) {
            portState.hasEmittedTerminalForRun.add(runId);
            portState.emitPortMessage({ type: 'error', message: '已经有一个识别任务在跑了。' });
          }
          return;
        }

        let tab: chrome.tabs.Tab | undefined;
        try {
          tab = await chrome.tabs?.get?.(command.tabId);
        } catch {
          // get rejected
        }

        if (portState.generation !== requestGen || portState.pendingStartRunId !== runId) {
          return;
        }

        if (
          !tab ||
          tab.id !== command.tabId ||
          tab.active !== true ||
          typeof tab.windowId !== 'number' ||
          !Number.isFinite(tab.windowId)
        ) {
          portState.pendingStartRunId = null;
          if (!portState.hasEmittedTerminalForRun.has(runId)) {
            portState.hasEmittedTerminalForRun.add(runId);
            portState.emitPortMessage({
              type: 'error',
              message: '无法获取有效的视频标签页信息，请确保标签页处于激活状态。',
            });
          }
          return;
        }

        const windowId = tab.windowId;

        if (portState.generation !== requestGen || portState.pendingStartRunId !== runId) {
          return;
        }

        const postAwaitArm = globalPendingArm as PendingArm | null;
        if (postAwaitArm !== null) {
          if (getNow() >= postAwaitArm.expiresAt) {
            const expiredArm = postAwaitArm;
            globalPendingArm = null;
            if (expiredArm.timer) clearTimeout(expiredArm.timer);
            clearActionBadge(expiredArm.tabId);
            if (expiredArm.portState.pendingStartRunId === expiredArm.runId) {
              expiredArm.portState.pendingStartRunId = null;
            }
            if (!expiredArm.portState.hasEmittedTerminalForRun.has(expiredArm.runId)) {
              expiredArm.portState.hasEmittedTerminalForRun.add(expiredArm.runId);
              expiredArm.portState.emitPortMessage({ type: 'error', message: '等待超时，请重新点击开始识别。' });
            }
          } else {
            if (portState.pendingStartRunId === runId) {
              portState.pendingStartRunId = null;
            }
            if (!portState.hasEmittedTerminalForRun.has(runId)) {
              portState.hasEmittedTerminalForRun.add(runId);
              portState.emitPortMessage({ type: 'error', message: '已经有一个识别任务在跑了。' });
            }
            return;
          }
        }

        const expiresAt = getNow() + ASR_ARMED_EXPIRY_MS;
        const arm: PendingArm = {
          runId,
          generation: requestGen,
          tabId: command.tabId,
          windowId,
          video: { tid: page.tid, vid: page.vid },
          portState,
          timer: null,
          expiresAt,
        };

        arm.timer = setTimeout(() => {
          if (globalPendingArm === arm) {
            globalPendingArm = null;
            clearActionBadge(arm.tabId);
            arm.portState.pendingStartRunId = null;
            if (!arm.portState.hasEmittedTerminalForRun.has(arm.runId)) {
              arm.portState.hasEmittedTerminalForRun.add(arm.runId);
              arm.portState.emitPortMessage({ type: 'error', message: '等待超时，请重新点击开始识别。' });
            }
          }
        }, ASR_ARMED_EXPIRY_MS);

        // Stale-badge defense before arming new tab
        clearActionBadge(command.tabId);
        globalPendingArm = arm;
        setActionBadge(command.tabId, 'ASR');
        portState.emitPortMessage({
          type: 'armed',
          text: '请在视频标签页点击扩展工具栏中的 Bilib 图标以开始录制（若未固定图标，请点击右上角拼图图标在扩展列表中点击 vSub）',
        });
      } catch (error: unknown) {
        if (portState.generation === requestGen && portState.pendingStartRunId === runId) {
          portState.pendingStartRunId = null;
          if (!portState.hasEmittedTerminalForRun.has(runId)) {
            portState.hasEmittedTerminalForRun.add(runId);
            portState.emitPortMessage({
              type: 'error',
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    portState.generation++;
    if (globalPendingArm && globalPendingArm.portState === portState) {
      if (globalPendingArm.timer) clearTimeout(globalPendingArm.timer);
      clearActionBadge(globalPendingArm.tabId);
      globalPendingArm = null;
    }
    const targetRunId = portState.activeRunId || portState.flushingRunId;
    portState.activeRunId = null;
    portState.flushingRunId = null;
    portState.pendingStartRunId = null;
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

/**
 * The one terminal message an authorization revocation sends when it stops a
 * live turn. It is a stop notice, not a failure: the answer is discarded
 * because the knowledge behind it changed underneath the request.
 */
const CHAT_TURN_REVOKED_MESSAGE = '知识范围已变更，本次回答已停止，请重新发送。';

/**
 * Per-turn revocation state. A turn becomes *durable-authorized* only once
 * its own per-turn durable read proves it: `settings.chat.saveHistory` is
 * on, `command.sessionId` (never the attach binding) names an existing
 * conversation, and that record resolved. Only then are `durableSessionId`
 * and `durableProjectIds` set — together, synchronously. A command that
 * merely carries a `sessionId` while history is off is an ephemeral turn
 * for every revocation lane, exactly like a command with no id at all:
 * naming a durable conversation does not make a turn durable.
 *
 * The DELETE_CONVERSATION router flips `revoked` and aborts the turn before
 * the repository delete begins, so nothing can persist against a deleted
 * conversation. The scope lanes (UPDATE_CONVERSATION narrowing,
 * DELETE_PROJECT, REMOVE_SOURCE_FROM_PROJECT, CLEAR_STORAGE_DATA of
 * conversations or knowledge, DELETE_KNOWLEDGE_DOCUMENT) revoke through the
 * tracked `durableProjectIds` of authorized turns only.
 *
 * Every one of those lanes ends the turn with exactly one terminal event —
 * see `revokeTurn` — because a turn the panel is still rendering cannot be
 * cancelled in silence: without a terminal the pending assistant entry would
 * stream forever. The identifiers on that event are this turn's own
 * (`turnId` from the accepted command, `durableSessionId` from its durable
 * read), so the panel's stale-turn guards accept it while every later event
 * of the aborted turn stays suppressed.
 *
 * `revocationController` extends the revocation latch into the durable
 * write itself: the assistant terminal's `saveMessage` transaction is
 * guarded by this signal, so a revocation that lands after persistence has
 * begun still wins before the commit. It is aborted only by `revokeTurn`,
 * never by an ordinary user stop, so interrupted/failed terminals from a
 * plain interruption keep persisting exactly as before.
 */
interface ChatTurnState {
  revoked: boolean;
  /**
   * The id this turn's events are stamped with — the accepted command's
   * `turnId` (a fresh uuid when the command carried none), resolved once in
   * the same step that owns the turn. Never a model- or tool-provided id.
   */
  turnId: string;
  /**
   * The durable conversation id this turn was authorized under; null until
   * (and unless) the per-turn durable read grants that authorization. This
   * — not `command.sessionId` — is what DELETE_CONVERSATION matches, so a
   * history-off turn is never cancelled by deleting the conversation its
   * command happened to name.
   */
  durableSessionId: string | null;
  /**
   * The turn's resolved effective project scope, recorded in the same step
   * as `durableSessionId` — never from model- or caller-provided ids. Null
   * means "not durable-authorized (yet)": ephemeral and history-off turns
   * are never marked, and a turn whose read has not resolved cannot have
   * had any project authorization revoked.
   */
  durableProjectIds: string[] | null;
  /**
   * Turn-scoped persistence guard, aborted only by `revokeTurn`. Deliberately
   * separate from the model/abort `controller`: an ordinary user interruption
   * must keep persisting its terminal, while a revocation that lands after a
   * durable write has begun must still win before that write's commit.
   */
  revocationController: AbortController;
}

/**
 * A live chat port handle. Chat turns live inside per-port closures the
 * one-shot router cannot otherwise reach, so `attachChatPort` registers one
 * of these and every revocation lane revokes through it — multiple attached
 * ports are supported because every handle is consulted.
 */
interface ChatPortHandle {
  /**
   * True when this port revoked: its latest turn was durably authorized
   * under `conversationId`. Turns never durable-authorized — ephemeral
   * ones, and history-off ones even when their command carried an existing
   * conversation's id — and turns of other conversations are never
   * cancelled, even while their port is attached to the deleted one.
   */
  revokeDurableTurn(conversationId: string): boolean;
  /**
   * True when this port revoked: its latest durable turn's identity and
   * tracked scope (null = unresolved at read time) satisfied `matches`.
   * Never-durable turns (ephemeral, history-off) are never matched.
   */
  revokeDurableTurnWhere(
    matches: (turn: { conversationId: string; projectIds: string[] | null }) => boolean,
  ): boolean;
}

const chatPortHandles = new Set<ChatPortHandle>();

/** DELETE_CONVERSATION: every durable turn authorized under this id. */
function revokeTurnsForConversation(conversationId: string): void {
  for (const handle of chatPortHandles) {
    handle.revokeDurableTurn(conversationId);
  }
}

/**
 * UPDATE_CONVERSATION: durable turns of this conversation whose tracked
 * scope contains a project the successful update removed. Additions and
 * metadata-only edits contain no removals and match nothing.
 */
function revokeTurnsForNarrowedScope(conversationId: string, updatedProjectIds: string[]): void {
  for (const handle of chatPortHandles) {
    handle.revokeDurableTurnWhere((turn) => {
      if (turn.conversationId !== conversationId || turn.projectIds === null) return false;
      return turn.projectIds.some((projectId) => !updatedProjectIds.includes(projectId));
    });
  }
}

/**
 * DELETE_PROJECT and REMOVE_SOURCE_FROM_PROJECT: every durable turn whose
 * tracked scope still includes the project, whatever conversation it
 * belongs to. Turns scoped to other projects survive.
 */
function revokeTurnsWithProjectAccess(projectId: string): void {
  for (const handle of chatPortHandles) {
    handle.revokeDurableTurnWhere((turn) =>
      turn.projectIds !== null && turn.projectIds.includes(projectId),
    );
  }
}

/**
 * Knowledge-content removal with no single project to match on: every
 * durable turn holding a non-empty authorized project scope is revoked.
 * Used by DELETE_KNOWLEDGE_DOCUMENT after the delete succeeds, and by
 * CLEAR_STORAGE_DATA(`knowledge`) after the clear succeeds — an in-flight
 * scoped turn must not keep or release content that has just been removed
 * from under it.
 *
 * Document deletion deliberately over-revokes (a conservative policy): a
 * document reaches projects only through its source's membership, and the
 * background has no read that maps a document id back to the projects it
  * was retrievable from without a new repository dependency. A revoked turn
 * sends the panel its one terminal stop notice and persists nothing; the user
 * just resends — cheaper than leaking removed knowledge. Video-only durable
 turns (empty tracked scope),
 * ephemeral turns and history-off turns hold no knowledge grant and are
 * never matched. CLEAR_STORAGE_DATA(`all`) already revoked every durable
 * turn via the conversations lane, which subsumes this one.
 */
function revokeProjectScopedDurableTurns(): void {
  for (const handle of chatPortHandles) {
    handle.revokeDurableTurnWhere((turn) =>
      turn.projectIds !== null && turn.projectIds.length > 0,
    );
  }
}

/**
 * CLEAR_STORAGE_DATA(conversations|all): no durable Conversation
 * authorization remains, so every active durable turn is revoked — while
 * ephemeral and history-off turns, never durable-authorized even when their
 * command named an existing conversation, keep running.
 */
function revokeAllDurableTurns(): void {
  for (const handle of chatPortHandles) {
    handle.revokeDurableTurnWhere(() => true);
  }
}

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
  // The port's newest turn. Only a durable authorization earned from its
  // own per-turn durable read authorizes any revocation; it is replaced by
  // every accepted send/summarize.
  let activeTurn: ChatTurnState | null = null;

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
      // A revoked turn never re-prompts and never implicitly approves a tool
      // call against a conversation that has been deleted.
      if (activeTurn?.revoked) {
        resolve(false);
        return;
      }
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
    // The turn's id belongs to the command that was accepted here, so every
    // event of this turn — the revocation terminal included — is stamped with
    // the same one. A model- or tool-provided id is never used.
    const turnId = command.turnId ?? crypto.randomUUID();
    // The turn's durable identity starts unbound and is earned, never given:
    // `command.sessionId` alone does not authorize a revocation. Only the
    // per-turn durable read inside runCommand — performed exclusively for a
    // history-saving turn — may mark this turn durable through
    // `trackDurableAuthorization`. A missing or never-granted id means an
    // ephemeral/history-off turn that no deletion or revocation lane touches.
    const turn: ChatTurnState = {
      revoked: false,
      turnId,
      durableSessionId: null,
      durableProjectIds: null,
      // The persistence guard is born with the turn and belongs to it alone:
      // it is aborted only through `revokeTurn`, never by `abort` commands,
      // supersession, or the model controller.
      revocationController: new AbortController(),
    };
    activeTurn = turn;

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
        () => turn.revoked,
        turn.revocationController.signal,
        (conversationId, projectIds) => {
          // Durable authorization is granted atomically: identity and the
          // effective scope come from the same repository read, so every
          // revocation lane sees either both or neither.
          turn.durableSessionId = conversationId;
          turn.durableProjectIds = projectIds;
        },
        turnId,
      );
    })().catch((error: unknown) => {
      // runCommand handles model and persistence errors itself. This catches a
      // failure in the restoration gate or another unexpected wrapper error.
      if (error instanceof Error && error.name === 'AbortError') return;
      // A revoked turn already delivered its single terminal stop notice.
      if (turn.revoked) return;
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    });
  });

  /**
   * Shared revocation body: end the turn in the panel first with exactly one
   * terminal event carrying *this* turn's own ids — durable session id and
   * command turn id — so the sidepanel closes its pending assistant entry
   * instead of streaming forever. Only then the revocation latch, the denied
   * confirmations, the model abort and the generation bump that make
   * `owns()` false for every later delta, tool event and terminal write.
   *
   * An already-revoked turn is left alone: overlapping scope, project and
   * knowledge removals must not hand the panel a second terminal error.
   */
  const revokeTurn = (turn: ChatTurnState): boolean => {
    if (turn.revoked) return true;
    emit({
      type: 'error',
      message: CHAT_TURN_REVOKED_MESSAGE,
      code: 'turn-revoked',
      sessionId: turn.durableSessionId ?? undefined,
      turnId: turn.turnId,
    });
    turn.revoked = true;
    // Latch the durable-write guard before anything else: an assistant
    // terminal whose saveMessage transaction is already open aborts through
    // this signal instead of committing a revoked answer.
    turn.revocationController.abort();
    settleAll();
    controller?.abort();
    controller = null;
    generation++;
    return true;
  };

  const handle: ChatPortHandle = {
    revokeDurableTurn(conversationId: string): boolean {
      const turn = activeTurn;
      // Durable authorization identity only — never the attach binding and
      // never a bare `command.sessionId`: a history-off turn naming this
      // conversation is ephemeral and must keep running across the delete.
      if (turn === null || turn.durableSessionId !== conversationId) return false;
      return revokeTurn(turn);
    },
    revokeDurableTurnWhere(
      matches: (turn: { conversationId: string; projectIds: string[] | null }) => boolean,
    ): boolean {
      const turn = activeTurn;
      // Same durable-identity rule as DELETE_CONVERSATION: never earned a
      // durable authorization, never revoked — ephemeral and history-off
      // turns are not cancelled by any scope or knowledge-removal lane.
      if (turn === null || turn.durableSessionId === null) return false;
      if (!matches({ conversationId: turn.durableSessionId, projectIds: turn.durableProjectIds })) {
        return false;
      }
      return revokeTurn(turn);
    },
  };
  chatPortHandles.add(handle);

  port.onDisconnect.addListener(() => {
    chatPortHandles.delete(handle);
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

/** A draft untouched this long lost its first turn and was left behind. */
const STALE_DRAFT_MS = 60 * 60_000;
/** Drafts whose promotion (and title request) is already in flight in this worker. */
const promotingDrafts = new Set<string>();

/** Empty conversations younger than this may still be receiving their first message. */
const EMPTY_CONVERSATION_GRACE_MS = 10 * 60_000;
const EMPTY_CONVERSATION_SWEEP_FLAG = 'sweptUnansweredConversationsV2';

/**
 * One-time cleanup of the conversations the old flow left behind: empty ones
 * and ones whose every reply failed. A conversation now becomes real only
 * after a successful turn, so this runs once and is remembered.
 */
async function sweepLegacyEmptyConversationsOnce(): Promise<void> {
  try {
    const flag = await chrome.storage?.local?.get?.(EMPTY_CONVERSATION_SWEEP_FLAG);
    if (!flag || flag[EMPTY_CONVERSATION_SWEEP_FLAG]) return;
    const removed = await conversationRepository.deleteUnansweredConversations(EMPTY_CONVERSATION_GRACE_MS);
    await chrome.storage.local.set({ [EMPTY_CONVERSATION_SWEEP_FLAG]: true });
    if (removed.length > 0) notifyConversationUpdated(removed[0]!);
  } catch (error: unknown) {
    console.error('[vsub] could not sweep empty conversations', error);
  }
}

/** Tells open pages a conversation changed (renamed or removed) so their lists refresh. */
function notifyConversationUpdated(conversationId: string): void {
  try {
    void chrome.runtime
      .sendMessage({ type: 'CONVERSATION_UPDATED', conversationId })
      ?.catch?.(() => {});
  } catch {
    // No page listening — nothing to refresh.
  }
}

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

/**
 * An active-video entry satisfying both shapes of the new execution context at
 * once: the flat `ToolContext.activeVideo` that tool execution reads, and the
 * resolver's `{ video: VideoInfo }` variant. One object, one source — the live
 * page probe plus its transcript; the conversation's stored video anchor is
 * deliberately never used here.
 */
type TurnActiveVideo = NonNullable<ToolContext['activeVideo']> &
  NonNullable<AgentExecutionContext['activeVideo']> & { tid: Tid; vid: string };

/**
 * Fail-closed mirror of the resolver's `projectIds` normalization: a missing
 * or legacy record without `projectIds` gets no scope, a single corrupt entry
 * fails the whole list rather than leaking a partial one, and a scope naming
 * more than one Project (never written any more) gets no scope either.
 * Background needs the conversation record itself to tell "existing" from
 * "missing/deleted" — which the resolver does not expose — so it performs the
 * one repository read per turn and assembles
 * `{ conversationId?, projectIds, activeVideo? }` locally from this result.
 */
function toDurableProjectIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) return [];
    if (!ids.includes(item)) ids.push(item);
  }
  return ids.length <= 1 ? ids : [];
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
  /** True once a revocation lane has cancelled this turn's durable session. */
  revoked: () => boolean,
  /**
   * The turn's revocation-only persistence guard (never the model/user abort
   * signal). Threaded into the assistant terminal's `saveMessage` so a
   * knowledge/source/project/conversation revocation that lands after
   * persistence has begun still wins before the IndexedDB commit; ordinary
   * user aborts never touch it, so their 'interrupted'/'failed' terminals
   * keep persisting as before.
   */
  revocationSignal: AbortSignal,
  /**
   * Grants this turn its durable authorization — the conversation id and
   * the resolved effective project scope — right after the single per-turn
   * durable read, so a later scope narrowing, project deletion, source
   * removal, knowledge deletion/clear or conversation delete can revoke
   * exactly the turns that were authorized under the removed grant. Only
   * ever called for a history-saving turn whose command named an *existing*
   * durable conversation; ephemeral and history-off turns stay
   * never-authorized, and a history-off turn is not durable even when its
   * command carried a real conversation id.
   */
  trackDurableScope: (conversationId: string, projectIds: string[]) => void,
  /**
   * This turn's id, resolved by the port from the accepted command. The turn's
   * own revocation terminal is stamped with the same id, so runCommand must
   * not invent another.
   */
  turnId: string,
): Promise<void> {
  const userText = command.type === 'summarize' ? '把这个视频总结成章节。' : command.text;
  const displayText = stripAnchorPrefix(userText);
  const attachments = command.type === 'send' ? command.attachments : undefined;

  let working: ChatMessage[] | null = null;
  let assistantText = '';
  let reasoningText = '';
  let terminalPersistenceAttempted = false;
  let persistenceFailed = false;
  let saveHistory = false;
  let autoTitle = false;
  let titleProvider: Provider | null = null;
  let isDraftConversation = false;
  /** A draft's title, requested from the question alone as soon as the turn starts. */
  let draftTitle: Promise<string | null> | null = null;
  let draftPromotionStarted = false;

  /**
   * Asks for the draft's title in parallel with the answer, so the name is
   * usually ready by the time the model's first words arrive.
   */
  const startDraftTitle = (): void => {
    if (draftTitle || !isDraftConversation || !autoTitle || !titleProvider) return;
    draftTitle = generateConversationTitle(titleProvider, displayText, '');
  };

  /**
   * A draft becomes a real conversation once the model is answering — its first
   * output proves the turn is going through, whereas a missing model or a
   * failed request never gets that far. The title (requested with the turn,
   * falling back to the question text) and the promotion land in one write, so
   * lists never show a nameless or failed conversation. Runs detached.
   */
  const promoteDraft = (conversationId: string): void => {
    if (draftPromotionStarted || promotingDrafts.has(conversationId)) return;
    draftPromotionStarted = true;
    promotingDrafts.add(conversationId);
    const provider = titleProvider;
    const question = displayText;
    const wantsTitle = autoTitle;
    const pendingTitle =
      draftTitle ??
      (wantsTitle && provider ? generateConversationTitle(provider, question, assistantText) : null);
    void (async () => {
      let title: string | null = null;
      if (wantsTitle) {
        title = (pendingTitle ? await pendingTitle : null) ?? (question.trim().slice(0, 24) || null);
      }
      const promoted = await conversationRepository.promoteDraftConversation(conversationId, title);
      if (promoted) notifyConversationUpdated(conversationId);
    })()
      .catch((error: unknown) => {
        console.error('[vsub] failed to promote draft conversation', error);
      })
      .finally(() => {
        promotingDrafts.delete(conversationId);
      });
  };

  /**
   * First-turn title. The question text claims the default 「新会话」 title
   * atomically (a renamed conversation is never touched); only when that claim
   * wins does the model get asked for a proper title, which replaces the
   * question text in the background unless the user renamed it meanwhile.
   */
  const claimAutoTitle = async (conversationId: string): Promise<void> => {
    const updateTitle = repositoryWithOptionalTitle.updateConversationTitleIfDefault;
    const fallback = displayText.trim().slice(0, 24);
    if (!updateTitle || !fallback) return;
    const claimed = await updateTitle(conversationId, fallback);
    if (!claimed) return;
    notifyConversationUpdated(conversationId);
    const provider = titleProvider;
    const answer = assistantText;
    if (!provider || !answer.trim()) return;
    void (async () => {
      const generated = await generateConversationTitle(provider, displayText, answer);
      if (!generated || generated === fallback) return;
      const replaced = await conversationRepository.replaceConversationTitleIf(
        conversationId,
        fallback,
        generated,
      );
      if (replaced) notifyConversationUpdated(conversationId);
    })().catch((error: unknown) => {
      console.error('[vsub] failed to generate conversation title', error);
    });
  };

  const wrappedEmit = (event: ChatPortEvent) => {
    if (!owns() || revoked()) return;
    if (event.type === 'delta') assistantText += event.text;
    if (event.type === 'reasoning') reasoningText += event.text;
    emit({ ...event, sessionId: command.sessionId, turnId });
    // The model is answering: the draft's first turn is going through.
    if (
      isDraftConversation &&
      saveHistory &&
      !persistenceFailed &&
      command.sessionId &&
      (event.type === 'delta' || event.type === 'reasoning' || event.type === 'tool-start')
    ) {
      promoteDraft(command.sessionId);
    }
  };

  // Turn-local accumulator for trusted `MessageReference`s. The only thing that
  // ever enters this list is what the agent's structured knowledge-tool channel
  // hands to `onTrustedReferences` — never model text, tool arguments, tool
  // output, ChatMessage history or the command input. Each report is cloned on
  // append (and again on persist) so neither the producer's array nor its
  // objects can mutate what we later store, and dedupe by the stable reference
  // id keeps the first appearance order the agent reported.
  const turnReferences: MessageReference[] = [];
  const seenReferenceIds = new Set<string>();
  const onTrustedReferences = (references: MessageReference[]): void => {
    if (!owns() || revoked()) return;
    if (!Array.isArray(references) || references.length === 0) return;
    const accepted: MessageReference[] = [];
    for (const reference of references) {
      if (!reference || typeof reference.id !== 'string') continue;
      if (seenReferenceIds.has(reference.id)) continue;
      seenReferenceIds.add(reference.id);
      turnReferences.push({ ...reference });
      accepted.push({ ...reference });
    }
    if (accepted.length === 0) return;
    wrappedEmit({
      type: 'references',
      references: accepted,
    });
  };

  const persistMessage = async (
    message: Parameters<typeof conversationRepository.saveMessage>[0],
    guard?: Parameters<typeof conversationRepository.saveMessage>[1],
  ): Promise<boolean> => {
    if (!saveHistory || !command.sessionId) return true;
    // A deletion revocation blocks every remaining durable write for this
    // turn, including the 'interrupted'/'failed' terminals that a plain user
    // abort still persists — the conversation itself is being deleted.
    if (revoked()) return false;
    if (message.status === 'complete' && !owns()) return false;
    try {
      // The guard (when given) closes the window between the `revoked()`
      // preflight and the transaction commit: a revocation landing while the
      // write is open aborts it, and a guard-lost write reports failure —
      // never a false storage success.
      const persisted = await conversationRepository.saveMessage(message, guard);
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
    // Revoked by a conversation delete: no terminal write and no auto-title,
    // whatever the status.
    if (revoked()) return;
    terminalPersistenceAttempted = true;

    await persistMessage(
      {
        id: crypto.randomUUID(),
        conversationId: command.sessionId ?? '',
        turnId,
        role: 'assistant',
        kind: 'chat',
        content: assistantText,
        reasoning: reasoningText || undefined,
        status,
        createdAt: Date.now(),
        // Trusted references persist on the normal assistant terminal only when
        // this turn actually collected some — complete, or an ordinary failed or
        // interrupted turn alike. The revoked gate above already blocks this
        // write entirely, so a revoked turn never reaches here with references.
        // Re-clone on the way out so the repository receives a snapshot that is
        // independent of the accumulator.
        ...(turnReferences.length > 0
          ? { references: turnReferences.map((reference): MessageReference => ({ ...reference })) }
          : {}),
      },
      // The revocation guard covers this terminal — the one write a revoked
      // turn must never complete, with its references, even when the
      // revocation wins after the transaction opened. Ordinary user
      // interruption leaves the guard un-aborted and persists as before.
      { signal: revocationSignal },
    );

    if (status === 'complete' && saveHistory && !persistenceFailed && command.sessionId) {
      if (isDraftConversation) {
        promoteDraft(command.sessionId);
      } else if (autoTitle) {
        try {
          await claimAutoTitle(command.sessionId);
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
    titleProvider = provider;

    // Resolve this turn's execution scope fresh — before any user persistence
    // or model call, never from an attach-time cache. A regular send may
    // arrive without a tab (a project-only chat), and then no tab is ever
    // probed; summarize always carries its tabId and stays video-required
    // further down.
    const tabId: number | undefined = command.tabId;
    const page = tabId === undefined ? null : await probe(tabId);
    if (!owns()) return;
    const transcript = page ? await loadTranscript(page.tid, page.vid) : null;
    if (!owns()) return;

    // `projectIds` come exclusively from the durable conversation, and the
    // conversation is only consulted at all for a turn that will persist
    // against it. Once settings establish `saveHistory === false` the turn
    // holds no durable authorization: it gets `projectIds: []` no matter
    // whether `command.sessionId` names an existing scoped conversation —
    // that record is never even read here, no Knowledge tool is advertised
    // or executable from its scope, and the in-memory attach/history
    // behavior of the ephemeral turn is untouched.
    //
    // Background needs the record itself to distinguish an existing
    // conversation from a missing or deleted one — the resolver does not
    // expose existence — so it issues exactly one `getConversation` per
    // durable turn and forms the context from its result. A second read
    // could observe a deletion and flip the scope between the existence
    // check and the model call.
    const conversation =
      saveHistory && command.sessionId
        ? await conversationRepository.getConversation(command.sessionId)
        : null;
    if (!owns()) return;

    // A missing durable conversation with history enabled fails closed
    // before persistence or the model: there is no global fallback to
    // widen to. Otherwise this is the turn's one durable authorization:
    // identity and effective scope are granted together, synchronously in
    // the read's continuation, so revocation lanes can treat the removal
    // of this already-authorized scope as immediate. The ids are the
    // repository's, never the caller's or the model's.
    if (saveHistory && command.sessionId && !conversation) {
      wrappedEmit({
        type: 'error',
        message: '会话记录不存在或已被删除，本次请求未保存，也不会调用模型。',
      });
      return;
    }
    const projectIds = conversation ? toDurableProjectIds(conversation.projectIds) : [];
    isDraftConversation = conversation?.draft === true;
    if (saveHistory && command.sessionId) startDraftTitle();
    if (command.sessionId && conversation) {
      trackDurableScope(command.sessionId, projectIds);
    }

    // The live page and its transcript are the only source for video tools.
    const activeVideo: TurnActiveVideo | null =
      tabId !== undefined && page
        ? {
            tabId,
            title: page.title,
            url: page.url,
            durationMs: page.durationMs,
            currentMs: page.currentMs,
            transcript,
            tid: page.tid,
            vid: page.vid,
            video: {
              tid: page.tid,
              vid: page.vid,
              url: page.url,
              title: page.title,
              durationMs: page.durationMs,
            },
          }
        : null;

    if (command.type !== 'summarize') {
      const persistedUser = await persistMessage({
        id: crypto.randomUUID(),
        conversationId: command.sessionId ?? '',
        turnId,
        role: 'user',
        kind: 'chat',
        content: displayText,
        status: 'complete',
        createdAt: Date.now(),
      });

      if (!owns()) return;
      // An explicit false means the durable write refused even though the
      // lookup above still saw the conversation — it was deleted in the gap.
      // Gate the model on that too, so a doomed turn never burns tokens.
      if (!persistedUser) {
        wrappedEmit({
          type: 'error',
          message: '会话在保存提问时已被删除，本次请求未保存，也不会调用模型。',
        });
        return;
      }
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

    // Remove an abandoned tool round before proceeding, then
    // keep the in-memory conversation bounded without affecting persistence.
    rewrite(history, trimHistory(repairHistory(history)));

    if (command.type === 'summarize') {
      // Summary keeps the existing video-required behavior exactly: project
      // scope never substitutes for a live video and transcript here.
      if (!page) {
        wrappedEmit({ type: 'error', message: '这个标签页上没找到视频。' });
        return;
      }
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
            content: displayText,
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
      if (saveHistory && command.sessionId && !persistenceFailed && owns()) {
        if (isDraftConversation) {
          promoteDraft(command.sessionId);
        } else if (autoTitle) {
          void claimAutoTitle(command.sessionId).catch((error: unknown) => {
            console.error('[vsub] failed to auto-title conversation', error);
          });
        }
      }
      return;
    }

    // A regular send may carry the live video, the conversation's durable
    // project scope, both — or neither: a free-standing conversation (the
    // workspace's 「最近」 ＋) is a general chat, answered from the model's own
    // knowledge with no video fields and no knowledge tools.

    // The prompt lane's discriminated context: video turns read the live page
    // exactly as before, and only gain the knowledge-tool guidance when the
    // conversation also carries a durable project scope; a project-only turn
    // never claims or carries video fields. Either way the flag is a bare
    // boolean — project ids stay out of the prompt and scope reaches the model
    // only through the agent's dynamic tool advertisement.
    const hasKnowledgeScope = projectIds.length > 0;
    const prompt: PromptContext = page
      ? {
          kind: 'video',
          title: page.title,
          url: page.url,
          durationMs: page.durationMs,
          transcript,
          hasKnowledgeScope,
        }
      : {
          kind: 'project',
          hasKnowledgeScope,
        };

    // The exact new tools-context shape `{ conversationId?, projectIds,
    // activeVideo? }`; deriving dynamic built-in schemas is the agent's job.
    // A history-off turn is scope-isolated completely: `projectIds` is []
    // (so no Knowledge schema is advertised and none is executable) and the
    // conversation id it merely named is not carried either.
    const tools: ToolContext = { projectIds };
    if (conversation && command.sessionId) tools.conversationId = command.sessionId;
    // Hybrid retrieval only when the user enabled it; otherwise the tool keeps
    // the production lexical search. Scope still comes solely from projectIds.
    const knowledgeSearch = projectIds.length > 0 ? createConfiguredKnowledgeSearch(settings.knowledgeBase) : null;
    if (knowledgeSearch) tools.knowledgeSearch = knowledgeSearch;
    if (activeVideo) tools.activeVideo = activeVideo;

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
        tools,
        emit: wrappedEmit,
        signal,
        onTrustedReferences,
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
  handleImportProjectSource,
  recordManualIndexSuccess,
  resetAutoIndexStateForTesting,
  trackPendingAutoIndex,
  waitForPendingAutoIndex,
};
