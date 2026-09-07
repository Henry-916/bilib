import type { Cue, Tid, Transcript, VideoInfo } from './transcript';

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

export type PageMessage =
  | { kind: 'subtitle-payload'; url: string; body: string; lang?: string; vid?: string }
  | { kind: 'video-meta'; vid: string; title?: string; chapters?: Array<{ ms: number; title: string }> };

/* ------------------------------------------------------------------ chat */

export const CHAT_PORT = 'vsub-agent:chat';

export type ChatPortCommand =
  | { type: 'send'; tabId: number; text: string }
  | { type: 'summarize'; tabId: number }
  | { type: 'abort' };

export type ChatPortEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool-start'; name: string; args: unknown }
  | { type: 'tool-end'; name: string; ok: boolean }
  | { type: 'done' }
  | { type: 'error'; message: string };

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

export interface Settings {
  providers: Provider[];
  activeProviderId: string | null;
  asr: AsrSettings;
  language: 'zh-CN' | 'en';
  autoFetchOnLoad: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  providers: [],
  activeProviderId: null,
  asr: { enabled: false, baseURL: '', apiKey: '', model: 'whisper-large-v3' },
  language: 'zh-CN',
  autoFetchOnLoad: true,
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
