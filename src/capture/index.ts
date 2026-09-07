import type { FetchFailure, PageVideo } from '@/core/messaging';
import { normalizeCues, type Cue, type Tid, type Transcript } from '@/core/transcript';
import { parseAny } from './parsers';
import * as youtube from './adapters/youtube';
import * as bilibili from './adapters/bilibili';

/**
 * Picks and runs a subtitle source for the active tab.
 *
 * Order matters: site adapters first (they know which track is the good one),
 * then whatever the MAIN-world hook happened to capture, then the page's own
 * <track> elements. Each returns null to mean "not my job"; only a genuine
 * failure throws.
 */

export type CaptureResult =
  | { ok: true; transcript: Transcript }
  | { ok: false; reason: FetchFailure };

/** Payloads the MAIN-world hook captured, keyed by tab. Cleared on navigation. */
const sniffed = new Map<number, Array<{ url: string; body: string; lang?: string }>>();

export function recordSniffedPayload(
  tabId: number,
  payload: { url: string; body: string; lang?: string },
): void {
  const list = sniffed.get(tabId) ?? [];
  // Keep only the few most recent — a long session can see the same track
  // refetched many times.
  list.push(payload);
  sniffed.set(tabId, list.slice(-5));
}

export function clearSniffedPayloads(tabId: number): void {
  sniffed.delete(tabId);
}

export async function capture(
  tabId: number,
  page: PageVideo,
  preferLang: string,
): Promise<CaptureResult> {
  try {
    if (youtube.isYoutube(page.url)) return await captureYoutube(tabId, page, preferLang);
    if (bilibili.isBilibili(page.url)) return await captureBilibili(tabId, page, preferLang);
    return await captureGeneric(tabId, page);
  } catch (error) {
    console.error('[vsub] capture failed', error);
    return { ok: false, reason: 'network-error' };
  }
}

async function captureYoutube(
  tabId: number,
  page: PageVideo,
  preferLang: string,
): Promise<CaptureResult> {
  // Passive first: if the player already fetched captions, that payload is
  // authoritative and free.
  const fromSniff = takeSniffed(tabId, page, 'youtube');
  if (fromSniff) return { ok: true, transcript: fromSniff };

  // Active fallback: read the track list out of the page and fetch it here.
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: youtube.readCaptionTracksInPage,
  });
  const tracks = (injection?.result ?? []) as youtube.YoutubeTrack[];
  const track = youtube.pickTrack(tracks, preferLang);
  if (!track || !track.baseUrl) return { ok: false, reason: 'no-subtitles' };

  const cues = await youtube.fetchTrack(track);
  if (cues.length === 0) return { ok: false, reason: 'no-subtitles' };

  return {
    ok: true,
    transcript: {
      tid: 'youtube',
      vid: page.vid,
      source: 'native',
      lang: track.lang,
      cues,
      fetchedAt: Date.now(),
    },
  };
}

async function captureBilibili(
  tabId: number,
  page: PageVideo,
  preferLang: string,
): Promise<CaptureResult> {
  const meta = await bilibili.fetchMeta(page.url);
  if (!meta) return { ok: false, reason: 'unsupported-site' };

  const sub = bilibili.pickSubtitle(meta.subtitles, preferLang);
  if (!sub) {
    // Signed out looks exactly like "no subtitles" at the API level, so the
    // adapter checks the login state and we surface the difference here.
    return { ok: false, reason: meta.needLogin ? 'login-required' : 'no-subtitles' };
  }

  const cues = await bilibili.fetchSubtitle(sub);
  if (cues.length === 0) return { ok: false, reason: 'no-subtitles' };

  return {
    ok: true,
    transcript: {
      tid: 'bilibili',
      vid: page.vid,
      source: 'native',
      lang: sub.lan,
      cues,
      fetchedAt: Date.now(),
    },
  };
}

async function captureGeneric(tabId: number, page: PageVideo): Promise<CaptureResult> {
  const fromSniff = takeSniffed(tabId, page, 'generic');
  if (fromSniff) return { ok: true, transcript: fromSniff };

  // Last resort: the page's own <track> elements, read in the content script
  // because TextTrack cues are only available there.
  const response = (await chrome.tabs.sendMessage(tabId, { type: 'CS_READ_TEXT_TRACKS' })) as
    | { lang: string; cues: Cue[] }
    | null;

  if (!response || response.cues.length === 0) return { ok: false, reason: 'no-subtitles' };

  return {
    ok: true,
    transcript: {
      tid: 'generic',
      vid: page.vid,
      source: 'track',
      lang: response.lang,
      cues: normalizeCues(response.cues),
      fetchedAt: Date.now(),
    },
  };
}

function takeSniffed(tabId: number, page: PageVideo, tid: Tid): Transcript | null {
  const list = sniffed.get(tabId);
  if (!list || list.length === 0) return null;

  // Newest first — a language switch should win over the initial track.
  for (const payload of [...list].reverse()) {
    const cues = parseAny(payload.body);
    if (cues.length > 0) {
      return {
        tid,
        vid: page.vid,
        source: 'network',
        lang: payload.lang ?? 'unknown',
        cues,
        fetchedAt: Date.now(),
      };
    }
  }
  return null;
}
