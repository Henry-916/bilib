import {
  PAGE_MESSAGE,
  type AsrMediaEventMessage,
  type AsrMediaEventType,
  type AsrMediaSnapshot,
  type PageMessage,
  type PageVideo,
  type Request,
  type SeekResult,
} from '@/core/messaging';
import { normalizeCues, type Cue, type Tid } from '@/core/transcript';
import { SUPPORTED_MATCHES } from '@/core/sites';

/**
 * ISOLATED-world content script. Deliberately thin: it finds the video, drives
 * it, and relays what the MAIN-world hook captured. All UI lives in the side
 * panel and all network/model work in the background, so this stays cheap
 * enough to run on every page. It is purely reactive — no timers.
 */
export default defineContentScript({
  // Only the sites with an adapter are declared here. Anything the user adds
  // under Settings is registered at runtime by the background worker, so this
  // script is never on a page nobody asked it to be on.
  matches: [...SUPPORTED_MATCHES],
  runAt: 'document_idle',
  allFrames: false,

  main() {
    chrome.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
      switch (message.type) {
        case 'CS_PROBE_VIDEO':
          sendResponse(probeVideo());
          return false;

        case 'CS_SEEK': {
          sendResponse(seekVideo(message));
          return false;
        }

        case 'CS_READ_TEXT_TRACKS':
          // Async: enabling a track starts an network fetch we have to wait on.
          // The rejection arm matters — the listener has already returned true,
          // so failing to respond leaves the caller hanging until GC closes the
          // port, which it then reports as a network error rather than as
          // "this page has no subtitles".
          void readTextTracks().then(sendResponse, (error: unknown) => {
            console.warn('[vsub] reading text tracks failed', error);
            sendResponse(null);
          });
          return true;

        case 'CS_CAPTURE_FRAME':
          sendResponse(captureVideoFrame());
          return false;

        case 'CS_ASR_MEDIA_START':
          sendResponse(startAsrMediaObservation(message.observerId));
          return false;

        case 'CS_ASR_MEDIA_STOP':
          sendResponse(stopAsrMediaObservation(message.observerId));
          return false;

        default:
          return false;
      }
    });

    // Note: playback position is deliberately *not* pushed on a timer. The
    // side panel polls CS_PROBE_VIDEO directly instead — a periodic message to
    // the background worker would keep it permanently alive, which is exactly
    // what MV3 is trying to avoid.
  },
});

/** The largest playing video — heuristics beat selectors across unknown sites. */
function findVideo(): HTMLVideoElement | null {
  const videos = [...document.querySelectorAll('video')].filter(
    (v) => v.readyState > 0 && v.duration > 0,
  );
  if (videos.length === 0) return null;
  return videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]!;
}

function captureVideoFrame(): { ok: boolean; dataUrl?: string; error?: string } {
  const video = findVideo();
  if (!video) return { ok: false, error: '未找到正在播放的视频' };

  try {
    const width = video.videoWidth || video.clientWidth;
    const height = video.videoHeight || video.clientHeight;
    if (!width || !height) return { ok: false, error: '视频尺寸无效' };

    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const targetW = Math.round(width * scale);
    const targetH = Math.round(height * scale);

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { ok: false, error: '无法创建画布上下文' };

    ctx.drawImage(video, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { ok: true, dataUrl };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

function probeVideo(): PageVideo | null {
  const video = findVideo();
  if (!video) return null;

  return {
    tid: detectTid(),
    vid: detectVid(),
    url: location.href,
    title: detectTitle(),
    // A live stream's duration is Infinity, which JSON.stringify turns into
    // null on the way through sendMessage — in violation of this field's type,
    // and that null then gets persisted and injected into the model prompt.
    durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0,
    currentMs: Math.round(video.currentTime * 1000),
    paused: video.paused,
  };
}

/**
 * Seek with a fresh identity check. A turn snapshots the tab's video when it
 * starts; by the time `CS_SEEK` lands the tab may have navigated. When the
 * caller supplies `expect`, the playhead only moves after the *current* page's
 * identity — re-derived here with the same detection the snapshot came from,
 * so generic pages compare their derived URL id — matches it. A mismatch is
 * refused rather than guessed at; the wrong-video seek it prevents is exactly
 * the failure where the model "jumps" a video nobody asked about. An `expect`
 * without usable fields fails closed the same way, and a missing `expect`
 * keeps the legacy behaviour: the sidepanel's own SEEK forwarding has no
 * turn snapshot to honour.
 */
export function seekVideo(message: Extract<Request, { type: 'CS_SEEK' }>): SeekResult {
  const video = findVideo();
  if (!video) return { ok: false, error: 'no-video' };

  const expect = message.expect;
  if (expect !== undefined) {
    const now = probeVideo();
    if (!now) return { ok: false, error: 'no-video' };
    if (now.tid !== expect.tid || now.vid !== expect.vid) {
      return { ok: false, error: 'identity-mismatch' };
    }
  }

  video.currentTime = message.ms / 1000;
  return { ok: true };
}

function detectTid(): Tid {
  if (/(^|\.)youtube\.com$/.test(location.hostname)) return 'youtube';
  if (/(^|\.)bilibili\.com$/.test(location.hostname)) return 'bilibili';
  return 'generic';
}

function detectVid(): string {
  const url = new URL(location.href);
  const tid = detectTid();

  // `?v=` only means "video id" on YouTube. On an arbitrary site it is far
  // more often a cache-buster, and honouring it there gave two unrelated
  // pages the same id — so one would load the other's cached transcript and
  // the model answered about the wrong video with plausible timestamps.
  if (tid === 'youtube') {
    const v = url.searchParams.get('v');
    if (v) return v;
  }

  const bv = /\/video\/(BV[\w]+)/.exec(url.pathname)?.[1];
  // `?p=1` and no `?p` are the same part, so they must produce the same id;
  // they used to be cached separately and re-fetched against each other.
  if (bv) {
    const part = url.searchParams.get('p');
    return part && part !== '1' ? `${bv}_${part}` : bv;
  }
  const short = /^\/(?:shorts|embed)\/([\w-]{6,})/.exec(url.pathname)?.[1];
  if (short) return short;
  // Generic sites have no id of their own. Some of the query has to stay:
  // plenty of players identify the video entirely by a parameter
  // (`/watch?v=…`), and dropping it gives every video on the site one shared
  // id — the second then loads the first one's cached transcript and the model
  // answers about the wrong video with timestamps that look plausible.
  //
  // But keeping *all* of it is just as wrong: referrer and playback-position
  // parameters differ per entry point, so the same episode opened from a feed
  // and from search would be two videos, re-fetched and with its conversation
  // lost. Drop those, sort the rest so parameter order does not matter.
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !isVolatileParam(key))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = params.map(([key, value]) => `${key}=${value}`).join('&');
  return `${url.hostname}${url.pathname}${query ? `?${query}` : ''}`;
}

/** Referrer, campaign and playback-position parameters: never part of identity. */
function isVolatileParam(key: string): boolean {
  const name = key.toLowerCase();
  return (
    name.startsWith('utm_') ||
    name.startsWith('spm') ||
    name.startsWith('from_spm') ||
    VOLATILE_PARAMS.has(name)
  );
}

const VOLATILE_PARAMS = new Set([
  'from',
  'seid',
  'vd_source',
  'referrer',
  'ref',
  'ref_src',
  'share_source',
  'share_medium',
  'share_plat',
  'share_tag',
  'timestamp',
  'unique_k',
  'buvid',
  'is_story_h5',
  'gclid',
  'fbclid',
  // Playback position: these move while the video plays, and some players
  // rewrite them through history.replaceState as they go.
  't',
  'time',
  'start',
  'start_time',
  'begin',
]);

function detectTitle(): string {
  const og = document
    .querySelector('meta[property="og:title"]')
    ?.getAttribute('content')
    ?.trim();
  return og || document.title.trim() || location.hostname;
}

/** Total budget for the whole walk, not per track — see `loadCues`. */
const TRACK_LOAD_BUDGET_MS = 3000;

async function readTextTracks(): Promise<{ lang: string; cues: Cue[] } | null> {
  const video = findVideo();
  if (!video) return null;

  // One deadline shared by every track. Players that advertise ten languages
  // are common, and waiting the full budget on each in turn would block this
  // response — and the panel behind it — for half a minute.
  const deadline = Date.now() + TRACK_LOAD_BUDGET_MS;

  for (const track of [...video.textTracks]) {
    if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;

    const cues = await loadCues(track, deadline);
    if (cues.length === 0) continue;

    return {
      lang: track.language || 'unknown',
      cues: normalizeCues(
        cues.map((cue) => ({
          fromMs: Math.round(cue.startTime * 1000),
          toMs: Math.round(cue.endTime * 1000),
          content: (cue as VTTCue).text?.replace(/<[^>]*>/g, '').trim() ?? '',
        })),
      ),
    };
  }
  return null;
}

/**
 * A `disabled` track has not been fetched at all. Switching it to `hidden`
 * only *starts* the request for its VTT file — `track.cues` stays null for
 * several ticks — so reading synchronously right after the switch always came
 * back empty. Wait for the cues to appear (or until the shared deadline), then
 * put the mode back so the page's own caption UI is unchanged.
 */
async function loadCues(track: TextTrack, deadline: number): Promise<TextTrackCue[]> {
  const previousMode = track.mode;
  if (track.mode === 'disabled') track.mode = 'hidden';

  try {
    while ((track.cues?.length ?? 0) === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return [...(track.cues ?? [])];
  } finally {
    track.mode = previousMode;
  }
}

/* ------------------------------------------------ ASR Media Observation */

interface ActiveObserver {
  observerId: string;
  video: HTMLVideoElement;
  eventSeq: number;
  unbind: () => void;
}

let activeObserver: ActiveObserver | null = null;

export function startAsrMediaObservation(observerId: string): {
  ok: boolean;
  snapshot?: AsrMediaSnapshot;
  error?: string;
} {
  // If an observer is already active, unbind it first
  if (activeObserver) {
    activeObserver.unbind();
    activeObserver = null;
  }

  const video = findVideo();
  if (!video) {
    return { ok: false, error: 'no-video' };
  }

  const currentObserver: ActiveObserver = {
    observerId,
    video,
    eventSeq: 0,
    unbind: () => {},
  };

  const handleMediaEvent = (eventType: AsrMediaEventType) => {
    if (activeObserver !== currentObserver || currentObserver.video !== video) return;
    const seq = ++currentObserver.eventSeq;
    const message: AsrMediaEventMessage = {
      type: 'ASR_MEDIA_EVENT',
      observerId,
      eventSeq: seq,
      eventType,
      currentMs: Math.round(video.currentTime * 1000),
      playbackRate: video.playbackRate || 1,
      paused: video.paused,
      seeking: video.seeking,
      timestamp: Date.now(),
    };
    chrome.runtime.sendMessage(message).catch(() => {
      // background may have stopped or closed
    });
  };

  const onPlay = () => handleMediaEvent('play');
  const onPause = () => handleMediaEvent('pause');
  const onSeeking = () => handleMediaEvent('seeking');
  const onSeeked = () => handleMediaEvent('seeked');
  const onRateChange = () => handleMediaEvent('ratechange');

  video.addEventListener('play', onPlay);
  video.addEventListener('pause', onPause);
  video.addEventListener('seeking', onSeeking);
  video.addEventListener('seeked', onSeeked);
  video.addEventListener('ratechange', onRateChange);

  currentObserver.unbind = () => {
    video.removeEventListener('play', onPlay);
    video.removeEventListener('pause', onPause);
    video.removeEventListener('seeking', onSeeking);
    video.removeEventListener('seeked', onSeeked);
    video.removeEventListener('ratechange', onRateChange);
  };

  activeObserver = currentObserver;

  const snapshot: AsrMediaSnapshot = {
    currentMs: Math.round(video.currentTime * 1000),
    paused: video.paused,
    seeking: video.seeking,
    playbackRate: video.playbackRate || 1,
    durationMs: Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0,
  };

  return { ok: true, snapshot };
}

export function stopAsrMediaObservation(observerId: string): { ok: boolean } {
  if (activeObserver && activeObserver.observerId === observerId) {
    activeObserver.unbind();
    activeObserver = null;
  }
  return { ok: true };
}

export function getActiveObserverForTesting(): { observerId: string; eventSeq: number } | null {
  if (!activeObserver) return null;
  return {
    observerId: activeObserver.observerId,
    eventSeq: activeObserver.eventSeq,
  };
}

export function resetObserverForTesting(): void {
  if (activeObserver) {
    activeObserver.unbind();
    activeObserver = null;
  }
}
