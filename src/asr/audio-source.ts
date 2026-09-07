import type { PageVideo } from '@/core/messaging';

/**
 * Getting the audio of a video as a file the ASR endpoint will accept.
 *
 * Only Bilibili, and deliberately so: its DASH manifest exposes an
 * audio-only track, which downloads far faster than real time and carries its
 * own timestamps once transcribed. YouTube's media URLs are signed and
 * throttled, so there is nothing equivalent to reach for; that path is served
 * by recording the tab instead (see `capture-tab.ts`).
 */

/** Whisper-style endpoints top out at 25MB. Leave room for the multipart wrapper. */
export const MAX_UPLOAD_BYTES = 24 * 1024 * 1024;

/** Session-rule id for the Referer rewrite, clear of the MCP range (9000+). */
const REFERER_RULE_ID = 8901;

interface DashAudio {
  id: number;
  baseUrl: string;
  backupUrl?: string[];
  bandwidth: number;
}

export interface AudioFile {
  blob: Blob;
  filename: string;
}

/**
 * Bilibili's CDN checks the Referer, and `fetch` cannot set it — it is a
 * forbidden header. So it is added in flight, scoped to the CDN's own domains
 * and to `tabIds: [-1]`, which is requests that come from no tab: this
 * worker's. Without that scope the rewrite would apply to the page's own
 * requests too.
 */
async function ensureRefererRule(host: string): Promise<void> {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [REFERER_RULE_ID],
    addRules: [
      {
        id: REFERER_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: [
            {
              header: 'referer',
              operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
              value: 'https://www.bilibili.com/',
            },
          ],
        },
        condition: {
          requestDomains: [host],
          resourceTypes: [
            'xmlhttprequest',
            'other',
            'media',
          ] as chrome.declarativeNetRequest.ResourceType[],
          tabIds: [-1],
        },
      },
    ],
  });
}

async function clearRefererRule(): Promise<void> {
  if (!chrome.declarativeNetRequest?.updateSessionRules) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [REFERER_RULE_ID] });
  } catch {
    // Session rules die with the browser session anyway.
  }
}

/** Asks for the DASH manifest and returns the cheapest audio track. */
async function pickAudioTrack(aid: number, cid: number): Promise<DashAudio | null> {
  // fnval=16 asks for DASH, which is the only shape with a separate audio
  // stream; the older formats are muxed and would mean downloading the video.
  const res = await fetch(
    `https://api.bilibili.com/x/player/playurl?avid=${aid}&cid=${cid}&fnval=16&fourk=0`,
    { credentials: 'include' },
  );
  if (!res.ok) throw new Error(`playurl ${res.status}`);

  const body = (await res.json()) as {
    code: number;
    message?: string;
    data?: { dash?: { audio?: DashAudio[] } };
  };
  if (body.code !== 0) throw new Error(`playurl ${body.code}: ${body.message ?? ''}`);

  const tracks = body.data?.dash?.audio ?? [];
  if (tracks.length === 0) return null;
  // Lowest bitrate on purpose: speech recognition gains nothing from 192kbps,
  // and the smaller file is what keeps a long video under the upload limit.
  return tracks.reduce((cheapest, t) => (t.bandwidth < cheapest.bandwidth ? t : cheapest));
}

/**
 * Downloads the audio track for a Bilibili video.
 *
 * Returns null when the site is not Bilibili or the manifest has no audio;
 * throws when something that should have worked did not.
 */
export async function fetchBilibiliAudio(
  page: PageVideo,
  meta: { aid: number; cid: number },
  onProgress?: (receivedBytes: number, totalBytes: number | null) => void,
): Promise<AudioFile | null> {
  if (page.tid !== 'bilibili') return null;

  const track = await pickAudioTrack(meta.aid, meta.cid);
  if (!track) return null;

  const urls = [track.baseUrl, ...(track.backupUrl ?? [])];
  let lastError: unknown = null;

  // The rule outlives every return path, including the successful one: left
  // installed it would keep rewriting the Referer on this worker's requests to
  // that CDN for the rest of the browser session.
  try {
    for (const url of urls) {
      try {
        await ensureRefererRule(new URL(url).hostname);
        const res = await fetch(url, { credentials: 'omit' });
        if (!res.ok) throw new Error(`audio ${res.status}`);

        const declared = Number(res.headers.get('content-length'));
        const total = Number.isFinite(declared) && declared > 0 ? declared : null;
        if (total != null && total > MAX_UPLOAD_BYTES) {
          throw new SizeError(total);
        }

        const blob = await readWithProgress(res, total, onProgress);
        if (blob.size > MAX_UPLOAD_BYTES) throw new SizeError(blob.size);

        return { blob, filename: 'audio.m4a' };
      } catch (error) {
        // A size problem is the same on every mirror; only network faults are
        // worth trying the backup URL for.
        if (error instanceof SizeError) throw error;
        lastError = error;
      }
    }

    throw lastError instanceof Error ? lastError : new Error('音频下载失败。');
  } finally {
    await clearRefererRule();
  }
}

/** Thrown when the track is simply too big for the endpoint to accept. */
export class SizeError extends Error {
  constructor(readonly bytes: number) {
    super(
      `音频有 ${(bytes / 1024 / 1024).toFixed(1)} MB，超过了识别接口 24 MB 的上限。` +
        '这个视频太长了，直接下载这条路走不通。',
    );
    this.name = 'SizeError';
  }
}

async function readWithProgress(
  res: Response,
  total: number | null,
  onProgress?: (received: number, total: number | null) => void,
): Promise<Blob> {
  if (!res.body || !onProgress) return res.blob();

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    // Guard against a server that lied about content-length, or omitted it.
    if (received > MAX_UPLOAD_BYTES) {
      await reader.cancel();
      throw new SizeError(received);
    }
    onProgress(received, total);
  }

  return new Blob(chunks as BlobPart[], { type: 'audio/mp4' });
}
