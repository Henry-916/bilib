import type { Cue, Tid, Transcript, VideoInfo, VideoRef } from './transcript';
import type { MessageReference } from './references';
import type { KnowledgeDocument } from './repositories/knowledge';
import type { Project, ProjectSource, Source } from './domain';
import type { McpStatus } from '@/mcp/client';
import type { McpServer } from '@/mcp/types';
import type {
  AsrMediaEventMessage,
  AsrMediaEventType,
  AsrMediaSnapshot,
} from '@/asr/protocol';
import type { BilibiliPartsInfo } from '@/capture/adapters/bilibili';
import type { ProjectKnowledgeSummary, SourceKnowledgeStatus } from './knowledge-readiness';
import type { ProjectSourceImportJob } from './import-jobs';
import type { WorkspaceSearchResults } from './repositories/workspace-search';
import { DEFAULT_EMBEDDING_SETTINGS } from './retrieval/embedding-profile';
import type {
  SemanticIndexCounts,
  SemanticIndexJobState,
  SemanticIndexReadiness,
} from './retrieval/semantic-index';

export type { AsrMediaEventMessage, AsrMediaEventType, AsrMediaSnapshot };
export { DEFAULT_EMBEDDING_SETTINGS };
export type { Project, ProjectSource, Source, SourceType } from './domain';
export type { BilibiliPartsInfo };
export type {
  KnowledgeReadiness,
  ProjectKnowledgeSummary,
  SourceKnowledgeStatus,
} from './knowledge-readiness';
export type {
  WorkspaceSearchConversationHit,
  WorkspaceSearchKnowledgeHit,
  WorkspaceSearchProjectHit,
  WorkspaceSearchProjectRef,
  WorkspaceSearchResults,
  WorkspaceSearchSourceHit,
} from './repositories/workspace-search';
export type {
  SemanticIndexCounts,
  SemanticIndexJobState,
  SemanticIndexProgress,
  SemanticIndexReadiness,
  SemanticIndexRunResult,
} from './retrieval/semantic-index';
export type {
  ImportJobItemStatus,
  ImportJobStatus,
  ProjectSourceImportJob,
  ProjectSourceImportJobItem,
} from './import-jobs';

/**
 * One typed union for every cross-context message. Keeping it in a single file
 * means the compiler catches a handler that forgets a case, which is the main
 * defence against the "silently dropped message" class of extension bug.
 *
 * One-shot requests use `chrome.runtime.sendMessage`; streaming chat, ASR, and
 * translation use the long-lived ports declared below.
 */

/** sidepanel/content -> background, and background -> content. */
export type Request =
  | { type: 'GET_VIDEO_STATE'; tabId?: number }
  | { type: 'FETCH_TRANSCRIPT'; tabId: number; force?: boolean }
  | { type: 'GET_BILIBILI_PARTS'; pageUrl: string }
  | { type: 'SEEK'; tabId: number; ms: number }
  | { type: 'GET_SETTINGS' }
  | { type: 'SET_SETTINGS'; settings: Settings }
  | { type: 'UPDATE_SETTINGS'; patch: SettingsPatch }
  | { type: 'TEST_PROVIDER'; provider: Provider }
  /** Embeds one fixed probe sentence with the given (possibly unsaved) endpoint; never sends Knowledge. */
  | { type: 'TEST_EMBEDDING'; embedding: EmbeddingSettings }
  /** Semantic index health for the saved settings; independent of Knowledge readiness. */
  | { type: 'GET_SEMANTIC_INDEX_STATUS' }
  /** Embeds missing/stale Knowledge chunks with the saved endpoint. Requires Hybrid to be enabled. */
  | { type: 'REBUILD_SEMANTIC_INDEX' }
  | { type: 'CANCEL_SEMANTIC_INDEX_REBUILD' }
  | { type: 'GET_CONVERSATIONS'; videoKey?: string }
  | { type: 'GET_CONVERSATION'; conversationId: string }
  | { type: 'GET_CONVERSATION_MESSAGES'; conversationId: string }
  | { type: 'CREATE_CONVERSATION'; video?: VideoRef; title?: string; projectIds?: string[]; draft?: boolean }
  | { type: 'UPDATE_CONVERSATION'; conversationId: string; patch: ConversationUpdatePatch }
  | { type: 'DELETE_CONVERSATION'; conversationId: string }
  | { type: 'GET_TRANSLATION'; videoRef: VideoRef; targetLang?: string; originalFingerprint?: string }
  | { type: 'INDEX_TRANSCRIPT'; video: VideoRef; title: string; transcript: Transcript; url?: string }
  | { type: 'GET_KNOWLEDGE_DOCUMENTS' }
  | { type: 'DELETE_KNOWLEDGE_DOCUMENT'; documentId: string }
  | { type: 'GET_STORAGE_USAGE' }
  | { type: 'CLEAR_STORAGE_DATA'; target: 'transcripts' | 'conversations' | 'knowledge' | 'all' }
  | { type: 'GET_AUTO_INDEX_STATUS'; videoKey: string }
  | { type: 'GET_PROJECTS' }
  | { type: 'GET_PROJECT'; projectId: string }
  | { type: 'CREATE_PROJECT'; name: string; description?: string }
  | { type: 'CREATE_PROJECT_WITH_VIDEO'; name: string; description?: string; video: VideoInfo }
  /**
   * Metadata patch: an omitted field is kept, an empty description clears it.
   * `name` stays accepted on its own for the original rename-only callers.
   */
  | { type: 'UPDATE_PROJECT'; projectId: string; name?: string; description?: string | null }
  | { type: 'DELETE_PROJECT'; projectId: string }
  | { type: 'GET_PROJECT_SOURCES'; projectId: string }
  | { type: 'ADD_VIDEO_TO_PROJECT'; projectId: string; video: VideoInfo }
  | { type: 'REMOVE_SOURCE_FROM_PROJECT'; projectId: string; sourceId: string }
  /** Batched, read-only Knowledge readiness for every Source in a Project. */
  | { type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS'; projectId: string }
  /**
   * Read-only Workspace search over Projects, Sources, Conversation titles and
   * Knowledge. Knowledge stays limited to Sources of live Projects.
   */
  | { type: 'SEARCH_WORKSPACE'; query: string }
  /** Lexical Knowledge search restricted to one Project's effective Sources. */
  | { type: 'SEARCH_PROJECT_KNOWLEDGE'; projectId: string; query: string; limit?: number }
  /** A Source's chunks, readable only while it is an effective member of `projectId`. */
  | { type: 'GET_SOURCE_KNOWLEDGE_CHUNKS'; projectId: string; sourceId: string }
  | { type: 'GET_SOURCE_PROJECTS'; sourceId: string }
  | { type: 'GET_SOURCE_PROJECTS'; video: VideoRef }
  | {
      type: 'IMPORT_PROJECT_SOURCE';
      operationId: string;
      projectId: string;
      sourceId: string;
      force?: boolean;
    }
  | { type: 'CANCEL_PROJECT_SOURCE_IMPORT'; operationId: string }
  /**
   * Durable batch import owned by the worker. Closing the page that started
   * it never cancels it; only CANCEL_PROJECT_SOURCE_IMPORT_JOB does.
   */
  | { type: 'START_PROJECT_SOURCE_IMPORT_JOB'; projectId: string; sourceIds: string[] }
  | { type: 'GET_PROJECT_SOURCE_IMPORT_JOBS'; projectId?: string; jobId?: string }
  | { type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB'; jobId: string }
  /** Re-runs only the items that have not succeeded (failed / cancelled / pending). */
  | { type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB'; jobId: string }
  | { type: 'CANCEL_OPERATION'; operationId: string }
  /** MCP, all from the options page. */
  | { type: 'MCP_CONNECT'; server: McpServer }
  | { type: 'MCP_TEST'; server: McpServer }
  | { type: 'MCP_DISCONNECT'; serverId: string }
  | { type: 'MCP_STATUS'; serverId: string }
  /** content-script side */
  | { type: 'CS_PROBE_VIDEO' }
  /**
   * `expect` carries the video identity the caller snapshotted when it planned
   * the jump. When present, the content script re-derives the identity of the
   * video it is about to drive and answers
   * `{ok:false, error:'identity-mismatch'}` unless it matches — a tab that
   * navigated between the turn snapshot and this message is not the video the
   * model meant. When absent (the legacy sidepanel SEEK forwarding), there is
   * no snapshot to honour and the current video is seeked.
   */
  | { type: 'CS_SEEK'; ms: number; expect?: VideoRef }
  | { type: 'CS_READ_TEXT_TRACKS' }
  | { type: 'CS_CAPTURE_FRAME' }
  | { type: 'CS_ASR_MEDIA_START'; observerId: string }
  | { type: 'CS_ASR_MEDIA_STOP'; observerId: string }
  /**
   * `allowPageShot` opts in to the whole-visible-tab fallback when the video
   * frame itself cannot be read. It is a separate, explicit step because that
   * image contains the rest of the page and is about to leave the machine.
   */
  | { type: 'CAPTURE_FRAME'; tabId: number; allowPageShot?: boolean };

export interface AutoIndexStatus {
  videoKey: string;
  status: 'idle' | 'indexing' | 'indexed' | 'skipped' | 'failed';
  version?: string;
  updatedAt?: number;
  error?: string;
  reason?: string;
}

export type ProjectSourceKnowledgeStatusResult =
  | {
      ok: true;
      projectId: string;
      sources: SourceKnowledgeStatus[];
      summary: ProjectKnowledgeSummary;
    }
  | { ok: false; reason: 'project-not-found' | 'network-error'; error: string };

/**
 * One Knowledge chunk as shown in the Workspace explorer. `reference` is the
 * repository-built trusted reference used for opening the original video.
 */
export interface ProjectKnowledgeItem {
  chunkId: string;
  sourceId: string;
  chunkIndex: number;
  content: string;
  fromMs: number;
  toMs: number;
  score?: number;
  reference: MessageReference;
}

export type WorkspaceSearchResult =
  | ({ ok: true; query: string } & WorkspaceSearchResults)
  | { ok: false; reason: 'invalid-request' | 'network-error'; error: string };

export type ProjectKnowledgeSearchResult =
  | { ok: true; projectId: string; query: string; hits: ProjectKnowledgeItem[] }
  | { ok: false; reason: 'invalid-request' | 'network-error'; error: string };

export type SourceKnowledgeChunksResult =
  | { ok: true; projectId: string; sourceId: string; chunks: ProjectKnowledgeItem[] }
  /** `not-found` covers a missing Source and one outside the Project alike. */
  | { ok: false; reason: 'invalid-request' | 'not-found' | 'network-error'; error: string };

export type ImportJobMutationResult =
  | { ok: true; job: ProjectSourceImportJob }
  | {
      ok: false;
      reason: 'invalid-request' | 'project-not-found' | 'job-not-found' | 'job-already-running' | 'network-error';
      error: string;
      job?: ProjectSourceImportJob;
    };

export type ImportJobListResult =
  | { ok: true; jobs: ProjectSourceImportJob[] }
  | { ok: false; error: string };

export type EmbeddingTestResult = { ok: true; dimensions: number } | { ok: false; error: string };

export interface SemanticIndexStatus {
  mode: KnowledgeRetrievalMode;
  configured: boolean;
  readiness: SemanticIndexReadiness;
  /** Present when the saved embedding endpoint is complete. */
  counts: SemanticIndexCounts | null;
  job: SemanticIndexJobState;
}

export type SemanticIndexStatusResult = { ok: true; status: SemanticIndexStatus } | { ok: false; error: string };

export type SemanticIndexRebuildResult =
  | { ok: true; status: SemanticIndexStatus }
  | { ok: false; reason: 'hybrid-disabled' | 'not-configured' | 'network-error'; error: string };

export interface ProjectRequestFailure {
  ok: false;
  reason: 'network-error';
  error: string;
}

export type Response<R extends Request['type']> = R extends 'GET_VIDEO_STATE'
  ? VideoState
  : R extends 'FETCH_TRANSCRIPT'
    ?
        | {
            ok: true;
            transcript: Transcript;
            autoIndex?: {
              ok: boolean;
              status: 'indexed' | 'skipped' | 'failed';
              version?: string;
              error?: string;
              reason?: string;
            };
          }
        | { ok: false; reason: FetchFailure }
    : R extends 'GET_BILIBILI_PARTS'
      ? BilibiliPartsInfo | null
    : R extends 'GET_SETTINGS' | 'UPDATE_SETTINGS'
      ? Settings
      : R extends 'SET_SETTINGS' | 'SEEK' | 'DELETE_CONVERSATION'
        ? { ok: boolean }
        : R extends 'CS_SEEK'
          ? SeekResult
          : R extends 'TEST_PROVIDER'
          ? { ok: true } | { ok: false; error: string }
          : R extends 'GET_CONVERSATIONS'
            ? Conversation[]
            : R extends 'GET_CONVERSATION'
              ? Conversation | null
              : R extends 'GET_CONVERSATION_MESSAGES'
                ? ConversationMessage[]
                : R extends 'CREATE_CONVERSATION'
                  ? Conversation
                  : R extends 'UPDATE_CONVERSATION'
                    ? Conversation | null
                    : R extends 'GET_TRANSLATION'
                    ? Transcript | null
                    : R extends 'INDEX_TRANSCRIPT'
                      ? { ok: true; document: KnowledgeDocument } | { ok: false; error: string }
                      : R extends 'GET_KNOWLEDGE_DOCUMENTS'
                        ? KnowledgeDocument[]
                        : R extends 'DELETE_KNOWLEDGE_DOCUMENT'
                          ? { ok: true }
                          : R extends 'GET_STORAGE_USAGE'
                              ? StorageUsageInfo
                              : R extends 'CLEAR_STORAGE_DATA'
                                ? { ok: true } | { ok: false; error: string }
                                : R extends 'GET_AUTO_INDEX_STATUS'
                                  ? { ok: true; status: AutoIndexStatus } | { ok: false; error: string }
                                : R extends 'MCP_STATUS'
                                  ? McpStatus
                                  : R extends 'MCP_CONNECT' | 'MCP_TEST'
                                    ? { ok: true; pending?: boolean; toolCount?: number } | { ok: false; error: string }
                                    : R extends 'CS_PROBE_VIDEO'
                                      ? PageVideo | null
                                      : R extends 'CS_READ_TEXT_TRACKS'
                                        ? { lang: string; cues: Cue[] } | null
                                        : R extends 'CS_CAPTURE_FRAME' | 'CAPTURE_FRAME'
                                          ?
                                            | { ok: true; dataUrl: string }
                                            | { ok: false; error: string; needsPageShot?: boolean }
                                          : R extends 'CS_ASR_MEDIA_START'
                                            ? { ok: true; snapshot: AsrMediaSnapshot } | { ok: false; error: string }
                                            : R extends 'CS_ASR_MEDIA_STOP'
                                              ? { ok: boolean }
                                              : R extends 'GET_PROJECTS' ? Project[]
                                                : R extends 'GET_PROJECT' ? Project | null
                                                : R extends 'CREATE_PROJECT' ? Project
                                                : R extends 'CREATE_PROJECT_WITH_VIDEO' ? Project
                                                : R extends 'UPDATE_PROJECT' ? Project | null
                                                : R extends 'DELETE_PROJECT'
                                                  ? { ok: true } | ProjectRequestFailure
                                                : R extends 'GET_PROJECT_SOURCES' ? Source[]
                                                : R extends 'ADD_VIDEO_TO_PROJECT' ? Source
                                                : R extends 'REMOVE_SOURCE_FROM_PROJECT'
                                                  ? { ok: true } | ProjectRequestFailure
                                                : R extends 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS'
                                                  ? ProjectSourceKnowledgeStatusResult
                                                : R extends 'SEARCH_WORKSPACE' ? WorkspaceSearchResult
                                                : R extends 'SEARCH_PROJECT_KNOWLEDGE' ? ProjectKnowledgeSearchResult
                                                : R extends 'GET_SOURCE_KNOWLEDGE_CHUNKS' ? SourceKnowledgeChunksResult
                                                : R extends 'GET_SOURCE_PROJECTS' ? Project[]
                                                : R extends 'IMPORT_PROJECT_SOURCE' ? ImportProjectSourceResult
                                                : R extends
                                                    | 'START_PROJECT_SOURCE_IMPORT_JOB'
                                                    | 'CANCEL_PROJECT_SOURCE_IMPORT_JOB'
                                                    | 'RETRY_PROJECT_SOURCE_IMPORT_JOB'
                                                  ? ImportJobMutationResult
                                                : R extends 'GET_PROJECT_SOURCE_IMPORT_JOBS' ? ImportJobListResult
                                                : R extends 'TEST_EMBEDDING' ? EmbeddingTestResult
                                                : R extends 'GET_SEMANTIC_INDEX_STATUS' ? SemanticIndexStatusResult
                                                : R extends 'REBUILD_SEMANTIC_INDEX' ? SemanticIndexRebuildResult
                                                : R extends 'CANCEL_SEMANTIC_INDEX_REBUILD' ? SemanticIndexStatusResult
                                                : R extends 'CANCEL_PROJECT_SOURCE_IMPORT' | 'CANCEL_OPERATION' ? { ok: boolean }
                                                : { ok: boolean };

export type FetchFailure =
  | 'no-video'
  | 'no-subtitles'
  /** Bilibili returns an empty list when signed out — a different user story
   * from "this video has none", so it gets its own reason. */
  | 'login-required'
  | 'unsupported-site'
  | 'network-error';

/**
 * Why a content-script seek was refused instead of executed.
 * `identity-mismatch` is the guard against a turn seeking a video that is not
 * the one it snapshotted; `no-video` is the plain "nothing to drive here".
 */
export type SeekFailure = 'no-video' | 'identity-mismatch';

export type SeekResult = { ok: true } | { ok: false; error: SeekFailure };

export type ImportProjectSourceSuccessStatus = 'indexed' | 'already-indexed';

export type ImportProjectSourceFailureReason =
  | 'cancelled'
  | 'membership-revoked'
  | 'source-not-found'
  | 'project-not-found'
  | 'unsupported'
  | 'identity-mismatch'
  | 'no-subtitles'
  | 'login-required'
  | 'persistence-failure'
  | 'index-failure'
  | 'network-error';

export type ImportProjectSourceResult =
  | {
      ok: true;
      status: ImportProjectSourceSuccessStatus;
      operationId: string;
      projectId: string;
      sourceId: string;
      video?: VideoRef;
      documentId?: string;
    }
  | {
      ok: false;
      reason: ImportProjectSourceFailureReason;
      error?: string;
      operationId: string;
      projectId: string;
      sourceId: string;
    };

/** What the content script can see about the page's video element. */
export interface PageVideo {
  tid: Tid;
  vid: string;
  url: string;
  title: string;
  durationMs: number;
  currentMs: number;
  paused: boolean;
}

export interface VideoState {
  video: VideoInfo | null;
  transcript: Transcript | null;
  currentMs: number;
}

/** MAIN-world -> ISOLATED-world, over `window.postMessage`. */
export const PAGE_MESSAGE = 'vsub-agent:page';

export type PageMessage = {
  kind: 'subtitle-payload';
  url: string;
  body: string;
  lang?: string;
  vid?: string;
};

/* ------------------------------------------------------------------ chat */

export const CHAT_PORT = 'vsub-agent:chat';

export interface ChatAttachment {
  type: 'image';
  dataUrl: string;
}

export type ChatPortCommand =
  | {
      type: 'send';
      /** Turn-scoped tab; omitted for a session with no active video tab. */
      tabId?: number;
      text: string;
      sessionId?: string;
      turnId?: string;
      attachments?: ChatAttachment[];
    }
  | { type: 'summarize'; tabId: number; sessionId?: string; turnId?: string }
  | { type: 'abort'; sessionId?: string; turnId?: string }
  /** Session binding; `tabId` is omitted when the conversation has no live tab. */
  | { type: 'attach'; sessionId: string; tabId?: number }
  /** The user's answer to a tool-confirm event. */
  | { type: 'confirm'; id: string; ok: boolean; sessionId?: string; turnId?: string };

export type ChatPortEvent =
  | { type: 'delta'; text: string; sessionId?: string; turnId?: string }
  /** Reasoning tokens, kept apart from `delta` so the UI can fold them away. */
  | { type: 'reasoning'; text: string; sessionId?: string; turnId?: string }
  /** Structured references reported by trusted knowledge tools during execution. */
  | { type: 'references'; references: MessageReference[]; sessionId?: string; turnId?: string }
  /** `id` is the provider's tool_call_id, which is what pairs start with end. */
  | { type: 'tool-start'; id: string; name: string; args: string; sessionId?: string; turnId?: string }
  | { type: 'tool-end'; id: string; ok: boolean; preview: string; sessionId?: string; turnId?: string }
  /** A tool call waiting for the user's confirmation. */
  | {
      type: 'tool-confirm';
      id: string;
      name: string;
      display: string;
      args: string;
      write: boolean;
      sessionId?: string;
      turnId?: string;
    }
  /** Map-reduce progress for the summarize command, which runs no tools. */
  | { type: 'progress'; done: number; total: number; sessionId?: string; turnId?: string }
  | { type: 'done'; sessionId?: string; turnId?: string }
  | { type: 'error'; message: string; code?: 'turn-revoked'; sessionId?: string; turnId?: string };

/* ------------------------------------------------------------------- asr */

export const ASR_PORT = 'vsub-agent:asr';

export type AsrPortCommand = { type: 'start'; tabId: number } | { type: 'stop' };

export type AsrPortEvent =
  /** Human-readable progress: downloading, recognising, recording. */
  | { type: 'stage'; text: string }
  | { type: 'armed'; text: string }
  /** Everything recognised so far — the whole list, not a delta. */
  | { type: 'cues'; cues: Cue[] }
  | { type: 'done'; transcript: Transcript }
  | { type: 'error'; message: string };

/* ------------------------------------------------------------- translate */

export const TRANSLATE_PORT = 'vsub-agent:translate';

export const VIEW_MODE_STORAGE_KEY_PREFIX = 'ui.sidepanel.viewMode.';
export const viewModeStorageKey = (videoKey: string): string => `${VIEW_MODE_STORAGE_KEY_PREFIX}${videoKey}`;

export type TranslatePortCommand =
  | {
      type: 'start';
      videoRef: VideoRef;
      cues: Cue[];
      targetLang: string;
      originalFingerprint?: string;
      sourceLang?: string;
    }
  | { type: 'abort' };

export type TranslatePortEvent =
  | { type: 'progress'; done: number; total: number }
  | { type: 'done'; transcript: Transcript }
  | { type: 'error'; message: string };

/** Tool results can be a whole transcript window; the panel only needs a hint. */
export const TOOL_PREVIEW_CHARS = 400;

/* -------------------------------------------------------------- settings */

export interface Provider {
  id: string;
  name: string;
  /** OpenAI-compatible root, e.g. `https://api.openai.com/v1`. No trailing slash. */
  baseURL: string;
  apiKey: string;
  model: string;
  capabilities?: {
    vision?: boolean;
  };
}

export interface PromptPreset {
  id: string;
  name: string;
  prompt: string;
  scope: 'video' | 'selection' | 'global';
  enabled: boolean;
  order: number;
}

export interface ChatSettings {
  saveHistory: boolean;
  autoTitle: boolean;
}

export interface SubtitleSettings {
  bilingual: boolean;
  targetLang: string;
  fontSize: 'sm' | 'base' | 'lg';
}

export interface ExportSettings {
  defaultFormat: 'markdown' | 'srt' | 'vtt' | 'txt' | 'json';
  includeTimestamps: boolean;
}

export type KnowledgeRetrievalMode = 'lexical' | 'hybrid';

/**
 * OpenAI-compatible `/embeddings` endpoint used only by Hybrid retrieval.
 * Independent from the chat providers: a user can keep chatting through one
 * gateway while embeddings go somewhere else (or nowhere).
 */
export interface EmbeddingSettings {
  /** OpenAI-compatible root, e.g. `https://api.openai.com/v1`. */
  baseURL: string;
  apiKey: string;
  model: string;
  /** Requested output dimensions; 0 lets the provider use its default. */
  dimensions: number;
  /** Texts per `/embeddings` request. */
  batchSize: number;
  /**
   * Cosine similarity a chunk must reach to count as semantically relevant.
   * Similarity scales differ between models, so this is user-tunable.
   */
  minSimilarity: number;
}

export interface KnowledgeBaseSettings {
  autoIndex: boolean;
  /**
   * `lexical` (default) never contacts an embedding service. Optional so
   * settings written before Hybrid existed still type-check; read through
   * `resolveKnowledgeRetrievalSettings`.
   */
  retrievalMode?: KnowledgeRetrievalMode;
  embedding?: EmbeddingSettings;
}

export interface AsrSettings {
  enabled: boolean;
  /**
   * Bailian Workspace host root (e.g. "https://dashscope.aliyuncs.com").
   * The adapter appends the fixed multimodal generation path.
   */
  baseURL: string;
  apiKey: string;
  model: string;
  /**
   * Language hint for the recognition endpoint. `auto` sends no hint at all
   * and lets the endpoint detect it, which is the only correct default: the
   * language of the audio has nothing to do with the language of the UI.
   */
  language: 'auto' | 'zh' | 'en';
}

/** `system` follows the OS; the other two override it. */
export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  providers: Provider[];
  activeProviderId: string | null;
  asr: AsrSettings;
  /**
   * Which subtitle track to prefer when a video offers several. This is a
   * *content* preference; the interface is Chinese either way.
   */
  language: 'zh-CN' | 'en';
  autoFetchOnLoad: boolean;
  theme: Theme;
  /** Configured MCP servers. The tokens they earn live elsewhere. */
  mcpServers: McpServer[];
  /** Extra sites the user has allowed capture scripts onto. */
  extraSites: string[];
  chat: ChatSettings;
  subtitle: SubtitleSettings;
  export: ExportSettings;
  knowledgeBase: KnowledgeBaseSettings;
  quickPrompts: PromptPreset[];
}

export type SettingsPatch = Partial<
  Omit<Settings, 'asr' | 'chat' | 'subtitle' | 'export' | 'knowledgeBase'>
> & {
  asr?: Partial<AsrSettings>;
  chat?: Partial<ChatSettings>;
  subtitle?: Partial<SubtitleSettings>;
  export?: Partial<ExportSettings>;
  knowledgeBase?: Partial<KnowledgeBaseSettings>;
};

/**
 * The rail sits above a composer in a ~320px panel, so it holds three chips
 * and no more. Each one has to earn its width, which is why the old six
 * collapsed into these: the outline and the key takeaways were always asked
 * for together, and the selection preset never worked — `{{selection}}` has no
 * substitution anywhere, so clicking it sent the model the literal braces. The
 * transcript's own 提问 button already covers that case properly.
 */
export const DEFAULT_QUICK_PROMPTS: PromptPreset[] = [
  {
    id: 'preset-summary',
    name: '⚡ 总结核心要点',
    prompt:
      '请根据当前视频字幕，先给出带时间戳的章节大纲，再提炼 3–5 个最核心的观点或结论。',
    scope: 'video',
    enabled: true,
    order: 0,
  },
  {
    id: 'preset-explain',
    name: '🎯 解释专业名词',
    prompt:
      '请找出视频中出现的专业名词与术语，逐个用通俗语言解释，并标注它们首次出现的时间戳。',
    scope: 'video',
    enabled: true,
    order: 1,
  },
  {
    id: 'preset-steps',
    name: '📝 提取视频代码',
    prompt:
      '如果视频中涉及代码、命令或实操步骤，请按顺序完整整理出来，代码用代码块呈现并标注时间戳。',
    scope: 'video',
    enabled: true,
    order: 2,
  },
];

/**
 * The six presets that shipped before the rail was cut to three. A stored set
 * matching this one exactly is an untouched default, so it can be replaced;
 * anything else is the reader's own list and is left alone.
 */
export const LEGACY_QUICK_PROMPTS: ReadonlyArray<{ id: string; prompt: string }> = [
  {
    id: 'preset-summary',
    prompt: '请根据当前视频字幕，将视频总结为结构清晰的章节大纲，并带上时间戳。',
  },
  { id: 'preset-keypoints', prompt: '请提炼这个视频的 5 个最核心的观点或关键结论。' },
  {
    id: 'preset-mindmap',
    prompt: '请将视频的主要内容整理成 Markdown 格式的思维导图（树状结构或 Mermaid 格式）。',
  },
  {
    id: 'preset-steps',
    prompt: '如果视频中涉及实操步骤、代码或方法技巧，请按序条理清晰地整理出来。',
  },
  {
    id: 'preset-quiz',
    prompt: '基于本视频内容，为我设计 3 道理解测验题并附带答案解析，帮助我检验学习效果。',
  },
  {
    id: 'preset-explain-selection',
    prompt: '请详细解释选中的内容："{{selection}}"，结合视频前后上下文帮助我透彻理解。',
  },
];

/** True when `stored` is the pre-trim default set, unedited. */
export function isLegacyDefaultQuickPrompts(stored: readonly PromptPreset[]): boolean {
  if (stored.length !== LEGACY_QUICK_PROMPTS.length) return false;
  return LEGACY_QUICK_PROMPTS.every((legacy) =>
    stored.some((preset) => preset.id === legacy.id && preset.prompt === legacy.prompt),
  );
}

export const DEFAULT_SETTINGS: Settings = {
  providers: [],
  activeProviderId: null,
  asr: { enabled: false, baseURL: '', apiKey: '', model: 'qwen-audio-3.0-asr-flash', language: 'auto' },
  language: 'zh-CN',
  autoFetchOnLoad: true,
  theme: 'system',
  mcpServers: [],
  extraSites: [],
  chat: { saveHistory: true, autoTitle: true },
  subtitle: { bilingual: false, targetLang: 'zh-CN', fontSize: 'sm' },
  export: { defaultFormat: 'markdown', includeTimestamps: true },
  knowledgeBase: {
    // On, because the sidepanel no longer offers a manual re-index. Adding a
    // video to a project already indexes it regardless of this flag; what this
    // covers is the transcript *changing* afterwards — a refetch, a different
    // track, an ASR pass — which would otherwise leave the project's knowledge
    // pointing at text the video no longer has.
    autoIndex: true,
    retrievalMode: 'lexical',
    embedding: { ...DEFAULT_EMBEDDING_SETTINGS },
  },
  quickPrompts: DEFAULT_QUICK_PROMPTS,
};

/* -------------------------------------------------------- conversation & ops */

export interface Conversation {
  id: string;
  title: string;
  scope: 'video' | 'global';
  video?: VideoRef | null;
  videoKey?: string | null;
  createdAt: number;
  updatedAt: number;
  status: 'active' | 'archived' | 'deleted';
  projectIds: string[];
  /**
   * A conversation whose first exchange has not succeeded yet. It exists so
   * the turn can persist against it, but no list shows it; the worker clears
   * the flag (and names it) once a turn completes.
   */
  draft?: boolean;
}

export type ConversationPatch = Partial<Pick<Conversation, 'title' | 'scope' | 'video' | 'videoKey'>>;

/**
 * Project membership is handled by the repository's validated project-scope
 * mutation, rather than by the generic metadata update allowlist.
 */
export type ConversationUpdatePatch = ConversationPatch & { projectIds?: string[] };

export interface ConversationMessage {
  id: string;
  conversationId: string;
  turnId: string;
  role: 'user' | 'assistant' | 'tool';
  kind?: 'summary' | 'chat';
  content: string;
  reasoning?: string;
  toolName?: string;
  toolPreview?: string;
  status: 'complete' | 'interrupted' | 'failed';
  createdAt: number;
  references?: MessageReference[];
}

/* --------------------------------------------------------- project / source */

export type ProjectPatch = Partial<Pick<Project, 'name' | 'description'>>;

export interface StorageUsageInfo {
  transcriptsCount: number;
  conversationsCount: number;
  messagesCount: number;
  knowledgeDocumentsCount?: number;
  knowledgeChunksCount?: number;
  estimatedBytes: number;
}

export type OperationStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface OperationState {
  operationId: string;
  status: OperationStatus;
  progress?: { done: number; total: number };
  error?: string;
  updatedAt: number;
}

/** Typed wrapper so callers get the right response type without casting. */
/**
 * Marks a reply that is a handler failure rather than a result.
 *
 * A request whose contract is a plain value (`GET_VIDEO_STATE` answers a
 * `VideoState`, `GET_TRANSLATION` a `Transcript | null`) has nowhere to put an
 * error: an `{ok:false}` object gets read as the value, and `undefined` makes
 * the caller dereference nothing. Both happened. So the worker tags the reply
 * and `send` turns it back into a rejection, which callers can actually catch.
 */
export const ERROR_REPLY = 'vsub-agent:error';

export interface ErrorReply {
  [ERROR_REPLY]: true;
  message: string;
}

export const errorReply = (message: string): ErrorReply => ({ [ERROR_REPLY]: true, message });

function isErrorReply(value: unknown): value is ErrorReply {
  return typeof value === 'object' && value !== null && ERROR_REPLY in value;
}

export async function send<R extends Request>(message: R): Promise<Response<R['type']>> {
  const reply = (await chrome.runtime.sendMessage(message)) as unknown;
  if (isErrorReply(reply)) throw new Error(reply.message);
  return reply as Response<R['type']>;
}

export async function sendToTab<R extends Request>(
  tabId: number,
  message: R,
): Promise<Response<R['type']>> {
  return (await chrome.tabs.sendMessage(tabId, message)) as Response<R['type']>;
}
