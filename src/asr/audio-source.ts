import type { PageVideo } from '@/core/messaging';
import {
  AUDIO_DOWNLOAD_BODY_IDLE_TIMEOUT_MS,
  AUDIO_DOWNLOAD_HEADER_TIMEOUT_MS,
  deadline,
  type Deadline,
} from '@/core/net';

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

let dnrOwnerSeq = 0;
let activeDnrOwner = 0;
let installedDnrLease = 0;
let dnrMutex: Promise<void> = Promise.resolve();

export function getActiveDnrOwnerForTest(): number {
  return activeDnrOwner;
}

export function getInstalledDnrLeaseForTest(): number {
  return installedDnrLease;
}

export function resetDnrOwnerForTest(): void {
  activeDnrOwner = 0;
  dnrOwnerSeq = 0;
  installedDnrLease = 0;
  dnrMutex = Promise.resolve();
}

function runDnrOp<T>(op: () => Promise<T>): Promise<T> {
  const next = dnrMutex.then(op, op);
  dnrMutex = next.then(
    () => {},
    () => {},
  );
  return next;
}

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

export interface FetchAudioOptions {
  signal?: AbortSignal;
  headerTimeoutMs?: number;
  bodyIdleTimeoutMs?: number;
}

export class AudioDownloadTimeoutError extends Error {
  constructor(
    readonly stage: 'header' | 'body_idle',
    message: string,
  ) {
    super(message);
    this.name = 'AudioDownloadTimeoutError';
  }
}

/**
 * Bilibili's CDN checks the Referer, and `fetch` cannot set it — it is a
 * forbidden header. So it is added in flight, scoped to the CDN's own domains
 * and to `tabIds: [-1]`, which is requests that come from no tab: this
 * worker's. Without that scope the rewrite would apply to the page's own
 * requests too.
 */
async function ensureRefererRule(host: string, lease: number): Promise<void> {
  return runDnrOp(async () => {
    // Check token ownership inside mutex before mutating rules
    if (activeDnrOwner !== lease) return;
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

    // Always record installedDnrLease for whichever lease's install mutation actually succeeds,
    // even if no longer active logical owner.
    installedDnrLease = lease;
  });
}

async function clearRefererRule(lease: number): Promise<void> {
  return runDnrOp(async () => {
    // Logical owner is cleared only if it matches cleanup lease.
    if (activeDnrOwner === lease) {
      activeDnrOwner = 0;
    }

    // Cleanup must remove rule only when that physical installed lease equals its lease,
    // regardless of logical active owner.
    if (installedDnrLease !== lease) {
      return;
    }

    installedDnrLease = 0;
    if (!chrome.declarativeNetRequest?.updateSessionRules) return;
    try {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [REFERER_RULE_ID] });
    } catch {
      // Session rules die with the browser session anyway.
    }
  });
}

/** Asks for the DASH manifest and returns the cheapest audio track. */
async function pickAudioTrack(
  aid: number,
  cid: number,
  signal?: AbortSignal,
): Promise<DashAudio | null> {
  // fnval=16 asks for DASH, which is the only shape with a separate audio
  // stream; the older formats are muxed and would mean downloading the video.
  const res = await fetch(
    `https://api.bilibili.com/x/player/playurl?avid=${aid}&cid=${cid}&fnval=16&fourk=0`,
    { credentials: 'include', signal },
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
  options?: FetchAudioOptions | AbortSignal,
): Promise<AudioFile | null> {
  if (page.tid !== 'bilibili') return null;

  const signal = options instanceof AbortSignal ? options : options?.signal;
  const headerTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.headerTimeoutMs) ??
    AUDIO_DOWNLOAD_HEADER_TIMEOUT_MS;
  const bodyIdleTimeoutMs =
    (options instanceof AbortSignal ? undefined : options?.bodyIdleTimeoutMs) ??
    AUDIO_DOWNLOAD_BODY_IDLE_TIMEOUT_MS;

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  // Allocate operation/lease token before awaiting pickAudioTrack manifest/network work
  const lease = ++dnrOwnerSeq;
  activeDnrOwner = lease;

  // The rule and lease outlive every return path, including early exits:
  // clearRefererRule ensures only a rule actually installed by its still-current lease is cleared.
  try {
    const track = await pickAudioTrack(meta.aid, meta.cid, signal);
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('已取消。', 'AbortError');
    }
    if (activeDnrOwner !== lease) {
      throw new DOMException('已取消或被新任务替代。', 'AbortError');
    }
    if (!track) return null;

    const urls = [track.baseUrl, ...(track.backupUrl ?? [])];
    let lastError: unknown = null;

    for (const url of urls) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('已取消。', 'AbortError');
      }
      if (activeDnrOwner !== lease) {
        throw new DOMException('已取消或被新任务替代。', 'AbortError');
      }

      let headerLimit: Deadline | null = null;
      try {
        await ensureRefererRule(new URL(url).hostname, lease);
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('已取消。', 'AbortError');
        }
        if (activeDnrOwner !== lease) {
          throw new DOMException('已取消或被新任务替代。', 'AbortError');
        }

        headerLimit = deadline(headerTimeoutMs, signal);
        const res = await fetch(url, { credentials: 'omit', signal: headerLimit.signal });
        headerLimit.clearTimer();

        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('已取消。', 'AbortError');
        }
        if (activeDnrOwner !== lease) {
          throw new DOMException('已取消或被新任务替代。', 'AbortError');
        }

        if (!res.ok) throw new Error(`audio ${res.status}`);

        const declared = Number(res.headers.get('content-length'));
        const total = Number.isFinite(declared) && declared > 0 ? declared : null;
        if (total != null && total > MAX_UPLOAD_BYTES) {
          throw new SizeError(total);
        }

        const blob = await readWithProgress(res, total, onProgress, signal, bodyIdleTimeoutMs);
        if (signal?.aborted) {
          throw signal.reason ?? new DOMException('已取消。', 'AbortError');
        }
        if (activeDnrOwner !== lease) {
          throw new DOMException('已取消或被新任务替代。', 'AbortError');
        }

        if (blob.size > MAX_UPLOAD_BYTES) throw new SizeError(blob.size);

        return { blob, filename: 'audio.m4a' };
      } catch (error) {
        let failureError = error;
        if (headerLimit?.timedOut()) {
          failureError = new AudioDownloadTimeoutError(
            'header',
            `音频响应头超时（${headerTimeoutMs}ms）`,
          );
        }

        // Caller cancellation: immediately abort and do not retry mirrors
        if (signal?.aborted) {
          throw failureError;
        }
        // SizeError: size problem is the same on every mirror; only network faults are
        // worth trying the backup URL for.
        if (failureError instanceof SizeError) {
          throw failureError;
        }
        // Superseded run: do not retry
        if (activeDnrOwner !== lease) {
          throw failureError;
        }

        lastError = failureError;
      } finally {
        headerLimit?.dispose();
      }
    }

    throw lastError instanceof Error ? lastError : new Error('音频下载失败。');
  } finally {
    await clearRefererRule(lease);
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
  signal?: AbortSignal,
  bodyIdleTimeoutMs: number = AUDIO_DOWNLOAD_BODY_IDLE_TIMEOUT_MS,
): Promise<Blob> {
  if (!res.body) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('已取消。', 'AbortError');
    return res.blob();
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  try {
    for (;;) {
      if (signal?.aborted) {
        throw signal.reason ?? new DOMException('已取消。', 'AbortError');
      }

      const idleLimit = deadline(bodyIdleTimeoutMs, signal);
      let abortListener: (() => void) | null = null;

      try {
        const readRace = new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
          if (idleLimit.signal.aborted) {
            reject(idleLimit.signal.reason);
            return;
          }

          abortListener = () => {
            void reader.cancel(idleLimit.signal.reason).catch(() => {});
            reject(idleLimit.signal.reason);
          };
          idleLimit.signal.addEventListener('abort', abortListener, { once: true });

          reader.read().then(
            (result) => {
              if (abortListener) {
                idleLimit.signal.removeEventListener('abort', abortListener);
                abortListener = null;
              }
              resolve(result);
            },
            (err) => {
              if (abortListener) {
                idleLimit.signal.removeEventListener('abort', abortListener);
                abortListener = null;
              }
              reject(err);
            },
          );
        });

        const { done, value } = await readRace;
        if (done) break;

        if (value) {
          chunks.push(value);
          received += value.length;
          // Guard against a server that lied about content-length, or omitted it.
          if (received > MAX_UPLOAD_BYTES) {
            throw new SizeError(received);
          }
          onProgress?.(received, total);
        }
      } catch (error) {
        if (idleLimit.timedOut()) {
          throw new AudioDownloadTimeoutError(
            'body_idle',
            `音频响应体空闲超时（${bodyIdleTimeoutMs}ms 无数据）`,
          );
        }
        throw error;
      } finally {
        if (abortListener) {
          idleLimit.signal.removeEventListener('abort', abortListener);
        }
        idleLimit.dispose();
      }
    }

    return new Blob(chunks as BlobPart[], { type: 'audio/mp4' });
  } catch (error) {
    void reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignored if reader lock is already released
    }
  }
}
