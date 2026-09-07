import { parseJson3 } from '../parsers';
import type { Cue, Tid } from '@/core/transcript';

export const YOUTUBE_TID: Tid = 'youtube';

export function isYoutube(url: string): boolean {
  return /^https?:\/\/(www\.|m\.|music\.)?youtube\.com\//.test(url);
}

export function youtubeVid(url: string): string | null {
  const u = new URL(url);
  return u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|embed)\/([\w-]{6,})/)?.[1] ?? null;
}

/**
 * Active fallback for when the passive `timedtext` interception never fires —
 * the player only requests captions once they are switched on, and plenty of
 * users never switch them on.
 *
 * Runs in the page (MAIN world) because `ytInitialPlayerResponse` is a page
 * global. Returns the caption track list; fetching the track itself is done by
 * the caller so the response body flows through the same parser path.
 */
export interface YoutubeTrack {
  baseUrl: string;
  lang: string;
  name: string;
  isAutomatic: boolean;
}

/** Body of a `chrome.scripting.executeScript` call — must be self-contained. */
export function readCaptionTracksInPage(): YoutubeTrack[] {
  const player =
    (window as unknown as { ytInitialPlayerResponse?: unknown }).ytInitialPlayerResponse ??
    (document.querySelector('#movie_player') as unknown as { getPlayerResponse?: () => unknown })
      ?.getPlayerResponse?.();

  const tracks =
    (player as never as Record<string, never>)?.['captions']?.[
      'playerCaptionsTracklistRenderer'
    ]?.['captionTracks'] ?? [];

  return (tracks as Array<Record<string, never>>).map((t) => ({
    baseUrl: String(t['baseUrl'] ?? ''),
    lang: String(t['languageCode'] ?? ''),
    name: String((t['name'] as never as Record<string, never>)?.['simpleText'] ?? t['languageCode'] ?? ''),
    // `kind: "asr"` marks YouTube's own auto-generated track.
    isAutomatic: t['kind'] === 'asr',
  }));
}

/** Prefer a human track, then the page language, then whatever exists. */
export function pickTrack(tracks: YoutubeTrack[], preferLang: string): YoutubeTrack | null {
  if (tracks.length === 0) return null;
  const base = preferLang.split('-')[0]!;
  const byLang = tracks.filter((t) => t.lang.split('-')[0] === base);
  const pool = byLang.length > 0 ? byLang : tracks;
  return pool.find((t) => !t.isAutomatic) ?? pool[0]!;
}

export async function fetchTrack(track: YoutubeTrack): Promise<Cue[]> {
  const url = new URL(track.baseUrl);
  url.searchParams.set('fmt', 'json3');
  const res = await fetch(url.href, { credentials: 'omit' });
  if (!res.ok) throw new Error(`timedtext ${res.status}`);
  return parseJson3(await res.text());
}
