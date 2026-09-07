import type { Cue, Tid, Transcript, VideoInfo } from './transcript';
import type { McpServer } from '@/mcp/types';
import type { McpStatus } from '@/mcp/client';

/**
 * One typed union for every cross-context message. Keeping it in a single file
 * means the compiler catches a handler that forgets a case, which is the main
 * defence against the "silently dropped message" class of extension bug.
 *
 * Two transports, deliberately:
 *  - one-shot `chrome.runtime.sendMessage` for request/response (this file);
 *  - a long-lived Port for chat streaming (see `ChatPortEvent` below), which
 *    also keeps the MV3 service worker alive for the duration of a response.
 */

/** sidepanel/content -> background, and background -> content. */
export type Request =
  | { type: 'GET_VIDEO_STATE'; tabId?: number }
  | { type: 'FETCH_TRANSCRIPT'; tabId: number; force?: boolean }
  | { type: 'SEEK'; tabId: number; ms: number }
  | { type: 'GET_SETTINGS' }
  | { type: 'SET_SETTINGS'; settings: Settings }
  /** MCP, all from the options page. */
  | { type: 'MCP_CONNECT'; server: McpServer }
  | { type: 'MCP_TEST'; server: McpServer }
  | { type: 'MCP_DISCONNECT'; serverId: string }
  | { type: 'MCP_STATUS'; serverId: string }
  /** content-script side */
  | { type: 'CS_PROBE_VIDEO' }
  | { type: 'CS_SEEK'; ms: number }
  | { type: 'CS_READ_TEXT_TRACKS' };

export type Response<R extends Request['type']> = R extends 'GET_VIDEO_STATE'
  ? VideoState
  : R extends 'FETCH_TRANSCRIPT'
    ? { ok: true; transcript: Transcript } | { ok: false; reason: FetchFailure }
    : R extends 'GET_SETTINGS'
      ? Settings
      : R extends 'MCP_STATUS'
        ? McpStatus
        : R extends 'MCP_CONNECT' | 'MCP_TEST'
          ? { ok: true; pending?: boolean; toolCount?: number } | { ok: false; error: string }
          : R extends 'CS_PROBE_VIDEO'
            ? PageVideo | null
            : R extends 'CS_READ_TEXT_TRACKS'
              ? { lang: string; cues: Cue[] } | null
              : { ok: boolean };

export type FetchFailure =
  | 'no-video'
  | 'no-subtitles'
  /** Bilibili returns an empty list when signed out — a different user story
   * from "this video has none", so it gets its own reason. */
  | 'login-required'
  | 'unsupported-site'
  | 'network-error';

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

export type ChatPortCommand =
  | { type: 'send'; tabId: number; text: string }
  | { type: 'summarize'; tabId: number }
  | { type: 'abort' }
  /** The user's answer to a tool-confirm event. */
  | { type: 'confirm'; id: string; ok: boolean };

export type ChatPortEvent =
  | { type: 'delta'; text: string }
  /** Reasoning tokens, kept apart from `delta` so the UI can fold them away. */
  | { type: 'reasoning'; text: string }
  /** `id` is the provider's tool_call_id, which is what pairs start with end. */
  | { type: 'tool-start'; id: string; name: string; args: string }
  | { type: 'tool-end'; id: string; ok: boolean; preview: string }
  /**
   * An MCP call is waiting for the user. The turn is blocked until a
   * `confirm` command comes back, or the port closes — which counts as no.
   */
  | { type: 'tool-confirm'; id: string; name: string; display: string; args: string; write: boolean }
  /** Map-reduce progress for the summarize command, which runs no tools. */
  | { type: 'progress'; done: number; total: number }
  | { type: 'done' }
  | { type: 'error'; message: string };

/* ------------------------------------------------------------------- asr */

export const ASR_PORT = 'vsub-agent:asr';

export type AsrPortCommand = { type: 'start'; tabId: number } | { type: 'stop' };

export type AsrPortEvent =
  /** Human-readable progress: downloading, recognising, recording. */
  | { type: 'stage'; text: string }
  /** Everything recognised so far — the whole list, not a delta. */
  | { type: 'cues'; cues: Cue[] }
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
}

export interface AsrSettings {
  enabled: boolean;
  baseURL: string;
  apiKey: string;
  model: string;
}

/** `system` follows the OS; the other two override it. The panel sits next to
 * the page, so following the OS is not always what the user wants. */
export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  providers: Provider[];
  activeProviderId: string | null;
  asr: AsrSettings;
  language: 'zh-CN' | 'en';
  autoFetchOnLoad: boolean;
  theme: Theme;
  /** Configured MCP servers. The tokens they earn live elsewhere — see mcp/types.ts. */
  mcpServers: McpServer[];
  /**
   * Extra sites the user has allowed the capture scripts onto, as typed.
   * Empty by default: out of the box nothing is injected beyond YouTube and
   * Bilibili. See `core/sites.ts`.
   */
  extraSites: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  providers: [],
  activeProviderId: null,
  asr: { enabled: false, baseURL: '', apiKey: '', model: 'whisper-large-v3' },
  language: 'zh-CN',
  autoFetchOnLoad: true,
  theme: 'system',
  mcpServers: [],
  extraSites: [],
};

/** Typed wrapper so callers get the right response type without casting. */
export async function send<R extends Request>(
  message: R,
): Promise<Response<R['type']>> {
  return (await chrome.runtime.sendMessage(message)) as Response<R['type']>;
}

export async function sendToTab<R extends Request>(
  tabId: number,
  message: R,
): Promise<Response<R['type']>> {
  return (await chrome.tabs.sendMessage(tabId, message)) as Response<R['type']>;
}
