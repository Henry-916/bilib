import { PAGE_MESSAGE, type PageMessage, type PageVideo, type Request } from '@/core/messaging';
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
    // The background worker registers this same script at runtime for
    // user-added sites; if one of those overlaps a match above, Chrome injects
    // twice and every message would be answered twice.
    const w = window as typeof window & { __vsubLoaded?: boolean };
    if (w.__vsubLoaded) return;
    w.__vsubLoaded = true;

    chrome.runtime.onMessage.addListener((message: Request, _sender, sendResponse) => {
      switch (message.type) {
        case 'CS_PROBE_VIDEO':
          sendResponse(probeVideo());
          return false;

        case 'CS_SEEK': {
          const video = findVideo();
          if (video) video.currentTime = message.ms / 1000;
          sendResponse({ ok: video != null });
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

        default:
          return false;
      }
    });

    // Relay MAIN-world captures. The hook posts to the page's own window, which
    // is the only channel that crosses the world boundary.
    window.addEventListener('message', (event) => {
      if (event.source !== window) return;
      const data = event.data as { source?: string; payload?: PageMessage } | null;
      if (data?.source !== PAGE_MESSAGE || !data.payload) return;
      chrome.runtime.sendMessage({ type: 'PAGE_EVENT', payload: data.payload }).catch(() => {
        // The background worker may be asleep with no listener yet; the panel
        // re-requests on open, so dropping this is safe.
      });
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
    durationMs: Math.round(video.duration * 1000),
    currentMs: Math.round(video.currentTime * 1000),
    paused: video.paused,
  };
}

function detectTid(): Tid {
  if (/(^|\.)youtube\.com$/.test(location.hostname)) return 'youtube';
  if (/(^|\.)bilibili\.com$/.test(location.hostname)) return 'bilibili';
  return 'generic';
}

function detectVid(): string {
  const url = new URL(location.href);
  const v = url.searchParams.get('v');
  if (v) return v;
  const bv = /\/video\/(BV[\w]+)/.exec(url.pathname)?.[1];
  if (bv) return url.searchParams.get('p') ? `${bv}_${url.searchParams.get('p')}` : bv;
  const short = /^\/(?:shorts|embed)\/([\w-]{6,})/.exec(url.pathname)?.[1];
  if (short) return short;
  // Generic sites have no id of their own; the URL without its query is the
  // most stable thing available.
  return `${url.hostname}${url.pathname}`;
}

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
