import type { AsrSettings } from '@/core/messaging';
import { normalizeCues, type Cue } from '@/core/transcript';
import { TRANSCRIBE_SLICE_TIMEOUT_MS, withResponseDeadline } from '@/core/net';

/**
 * The recognition endpoint answered, and said no.
 *
 * Worth its own type because the caller has to tell "this audio did not reach
 * the endpoint" apart from "the endpoint rejected our key / model / quota".
 * Only the first is worth falling back to the slow tab-recording path for;
 * retrying the second once per 25-second slice for the length of a video is
 * about a hundred doomed uploads.
 */
export class AsrHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'AsrHttpError';
  }

  /**
   * Retrying with different audio cannot fix any of these.
   *
   * 429 is deliberately absent: for slices uploaded every 25 seconds it is
   * almost always a momentary rate limit that the next slice clears, not an
   * exhausted quota, and treating it as fatal would end a working run.
   */
  get isFatal(): boolean {
    return (
      this.status === 400 ||
      this.status === 401 ||
      this.status === 403 ||
      this.status === 404 ||
      this.status === 422
    );
  }
}

/**
 * Bailian limits synchronous multimodal Data URIs to 10 MiB (10,485,760 bytes).
 */
export const BAILIAN_MAX_DATA_URI_BYTES = 10 * 1024 * 1024;

export interface BailianWord {
  begin_time?: number;
  end_time?: number;
  text?: string;
  punctuation?: string;
}

export interface BailianSentence {
  begin_time?: number;
  end_time?: number;
  text?: string;
  words?: BailianWord[];
}

export interface BailianResponse {
  status_code?: number;
  request_id?: string;
  code?: string;
  message?: string;
  output?: {
    sentence?: BailianSentence | BailianSentence[];
    sentences?: BailianSentence[];
    text?: string;
  };
  sentence?: BailianSentence | BailianSentence[];
  sentences?: BailianSentence[];
  text?: string;
  usage?: {
    duration?: number;
  };
}

/**
 * Calculates the exact character/byte length of a Base64 Data URI:
 * `data:<mime>;base64,<base64Content>`
 */
export function estimateDataUriSize(rawByteLength: number, mime: string): number {
  const prefixLength = `data:${mime};base64,`.length;
  const base64Length = Math.ceil(rawByteLength / 3) * 4;
  return prefixLength + base64Length;
}

/**
 * Validates that baseURL is an HTTP(S) host root (e.g. Workspace root in Beijing or Singapore,
 * or legacy DashScope root), rejecting queries, hashes, ports, and all path segments (such as
 * `/v1`, `/audio/transcriptions`, or full generation path), and returns the fixed generation endpoint URL.
 */
export function buildBailianGenerationUrl(rawBaseURL?: string): string {
  const trimmed = rawBaseURL?.trim();
  if (!trimmed) {
    throw new Error('还没有填百炼语音识别的接口地址。');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      '百炼语音识别接口地址格式不正确，请填写工作空间根地址（例如 https://<WorkspaceId>.cn-beijing.maas.aliyuncs.com），无需包含路径、端口或参数。',
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('百炼语音识别接口地址协议必须为 https 或 http。');
  }

  if (parsed.port) {
    throw new Error('百炼语音识别接口地址仅支持根地址，不能包含端口。');
  }

  if (parsed.search) {
    throw new Error('百炼语音识别接口地址仅支持根地址，不能包含查询参数。');
  }

  if (parsed.hash) {
    throw new Error('百炼语音识别接口地址仅支持根地址，不能包含锚点。');
  }

  // Allow optional trailing slash only; reject all paths like /v1, /audio/transcriptions, etc.
  if (parsed.pathname.replace(/\/+$/, '') !== '') {
    throw new Error(
      '百炼语音识别接口地址仅支持工作空间根地址，请勿填写任何 API 路径（如 /v1、/audio/transcriptions 或接口后缀）。',
    );
  }

  return `${parsed.protocol}//${parsed.hostname}/api/v1/services/aigc/multimodal-generation/generation`;
}

/**
 * Maps blob MIME types and file extensions to DashScope / Qwen Audio
 * supported formats and a clean base media MIME for the Data URI.
 */
export function resolveMediaFormat(
  blob: Blob,
  filename = '',
): { mime: string; format: string } {
  const rawType = (blob.type || '').split(';')[0]?.trim().toLowerCase() || '';
  const ext = filename.split('.').pop()?.toLowerCase() || '';

  const isGenericBinaryOrEmpty =
    !rawType ||
    rawType === 'application/octet-stream' ||
    rawType === 'binary/octet-stream';

  if (!isGenericBinaryOrEmpty) {
    if (rawType.includes('webm')) return { mime: 'audio/webm', format: 'webm' };
    if (rawType.includes('mp4') || rawType.includes('m4a')) {
      return {
        mime: 'audio/mp4',
        format: ext === 'm4a' ? 'm4a' : 'mp4',
      };
    }
    if (rawType.includes('mpeg') || rawType.includes('mp3')) {
      return { mime: 'audio/mp3', format: 'mp3' };
    }
    if (rawType.includes('wav')) return { mime: 'audio/wav', format: 'wav' };
    if (rawType.includes('aac')) return { mime: 'audio/aac', format: 'aac' };
    if (rawType.includes('flac')) return { mime: 'audio/flac', format: 'flac' };
    if (rawType.includes('ogg')) return { mime: 'audio/ogg', format: 'ogg' };
    if (rawType.includes('opus')) return { mime: 'audio/opus', format: 'opus' };
    const subtype = rawType.split('/')[1] || 'webm';
    return { mime: rawType, format: subtype };
  }

  // Generic binary or empty mime type: infer from filename
  if (ext === 'webm') return { mime: 'audio/webm', format: 'webm' };
  if (ext === 'm4s' || ext === 'mp4') return { mime: 'audio/mp4', format: 'mp4' };
  if (ext === 'm4a') return { mime: 'audio/mp4', format: 'm4a' };
  if (ext === 'mp3') return { mime: 'audio/mp3', format: 'mp3' };
  if (ext === 'wav') return { mime: 'audio/wav', format: 'wav' };
  if (ext === 'aac') return { mime: 'audio/aac', format: 'aac' };
  if (ext === 'flac') return { mime: 'audio/flac', format: 'flac' };
  if (ext === 'ogg') return { mime: 'audio/ogg', format: 'ogg' };
  if (ext === 'opus') return { mime: 'audio/opus', format: 'opus' };

  return { mime: 'audio/webm', format: 'webm' };
}

/**
 * Reads a Blob's ArrayBuffer while racing against an AbortSignal.
 *
 * If the signal aborts while arrayBuffer() is pending, this rejects promptly
 * with signal.reason (or a fallback DOMException).
 * Unhandled late promise rejections are prevented by catching the arrayBuffer promise synchronously.
 */
export async function readBlobArrayBufferWithSignal(
  blob: Blob,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  let prepPromise: Promise<ArrayBuffer>;
  try {
    prepPromise = Promise.resolve(blob.arrayBuffer());
  } catch (err) {
    throw err;
  }

  // Prevent unhandled promise rejection if prepPromise rejects after abort or timeout
  prepPromise.catch(() => {});

  if (!signal) {
    return await prepPromise;
  }

  return await new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal.reason ?? new DOMException('已取消。', 'AbortError'));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    if (signal.aborted) {
      onAbort();
      return;
    }

    prepPromise.then(
      (buffer) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException('已取消。', 'AbortError'));
        } else {
          resolve(buffer);
        }
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (signal.aborted) {
          reject(signal.reason ?? new DOMException('已取消。', 'AbortError'));
        } else {
          reject(err);
        }
      },
    );
  });
}

/**
 * Universal Base64 encoder for Blob data across Node.js, Web Workers, and browsers.
 */
export async function blobToBase64(blob: Blob, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  const buffer = await readBlobArrayBufferWithSignal(blob, signal);

  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  if (typeof Buffer !== 'undefined') {
    return Buffer.from(buffer).toString('base64');
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('已取消。', 'AbortError');
    }
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * Sends audio to Alibaba Cloud Model Studio / Bailian synchronous Qwen Audio API
 * and returns timed cues.
 *
 * `offsetMs` shifts every timestamp, for callers that transcribe a slice of a
 * longer recording rather than the whole thing.
 */
export async function transcribe(
  asr: AsrSettings,
  file: { blob: Blob; filename: string },
  options: {
    language?: string;
    offsetMs?: number;
    signal?: AbortSignal;
    /** Defaults to the per-slice budget; whole-file callers need far more. */
    timeoutMs?: number;
  } = {},
): Promise<Cue[]> {
  const url = buildBailianGenerationUrl(asr.baseURL);

  const model = asr.model?.trim();
  if (!model) {
    throw new Error('还没有填百炼语音识别的模型名。');
  }

  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException('已取消。', 'AbortError');
  }

  const { mime, format } = resolveMediaFormat(file.blob, file.filename);

  // Preflight size check on raw Blob before reading into memory
  const estimatedBytes = estimateDataUriSize(file.blob.size, mime);
  if (estimatedBytes > BAILIAN_MAX_DATA_URI_BYTES) {
    throw new Error(
      `音频数据过大：百炼语音识别 Data URI 大小不能超过 10 MiB（当前预估 ${(estimatedBytes / (1024 * 1024)).toFixed(2)} MiB）。`,
    );
  }

  const timeoutMs = options.timeoutMs ?? TRANSCRIBE_SLICE_TIMEOUT_MS;

  return withResponseDeadline(
    timeoutMs,
    options.signal,
    async (signal) => {
      if (signal.aborted) {
        throw signal.reason ?? new DOMException('已取消。', 'AbortError');
      }

      const base64 = await blobToBase64(file.blob, signal);

      if (signal.aborted) {
        throw signal.reason ?? new DOMException('已取消。', 'AbortError');
      }

      const dataUri = `data:${mime};base64,${base64}`;
      if (dataUri.length > BAILIAN_MAX_DATA_URI_BYTES) {
        throw new Error('音频数据过大：百炼语音识别 Data URI 大小不能超过 10 MiB。');
      }

      const parameters: Record<string, unknown> = {
        format,
      };

      if (options.language && options.language !== 'auto') {
        if (options.language === 'zh' || options.language === 'en') {
          parameters.language_hints = [options.language];
        } else {
          parameters.language_hints = [options.language];
        }
      }

      const payload = {
        model,
        input: {
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'input_audio',
                  input_audio: {
                    data: dataUri,
                  },
                },
              ],
            },
          ],
        },
        parameters,
      };

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DashScope-SSE': 'disable',
      };
      if (asr.apiKey) {
        headers.Authorization = `Bearer ${asr.apiKey}`;
      }

      return fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal,
      });
    },
    async (res) => {
      if (!res.ok) {
        const text = await res.text();
        let message = text.slice(0, 300);
        try {
          const errObj = JSON.parse(text) as {
            code?: string;
            message?: string;
            error?: { code?: string; message?: string };
          };
          const code = errObj.code ?? errObj.error?.code;
          const msg = errObj.message ?? errObj.error?.message;
          if (code && msg) {
            message = `${code}: ${msg}`;
          } else if (msg) {
            message = msg;
          } else if (code) {
            message = code;
          }
        } catch {
          // Not JSON; the raw body is the best available explanation.
        }
        throw new AsrHttpError(`语音识别失败（HTTP ${res.status}）：${message}`, res.status);
      }

      const data = (await res.json()) as BailianResponse;
      if (data && typeof data === 'object' && data.code && data.code !== '') {
        const status = typeof data.status_code === 'number' ? data.status_code : 400;
        const msg = data.message ? `${data.code}: ${data.message}` : data.code;
        throw new AsrHttpError(`语音识别失败（HTTP ${status}）：${msg}`, status);
      }

      return toCues(data, options.offsetMs ?? 0);
    },
    () => `语音识别接口 ${Math.round(timeoutMs / 1000)} 秒内没有响应。`,
  );
}

/**
 * Converts Bailian Qwen Audio / FunASR response into integer-millisecond Cues.
 * Timestamps from Bailian are in integer milliseconds.
 *
 * When no timed word or sentence cues are valid, but text is available,
 * the parser creates a bounded 1-second fallback cue (`offsetMs` to `offsetMs + 1000`)
 * as defined by the existing subtitle contract. It never invents arbitrary
 * multi-minute duration claims.
 */
export function toCues(
  response: BailianResponse | Record<string, unknown> | null | undefined,
  offsetMs = 0,
): Cue[] {
  if (!response || typeof response !== 'object') {
    return [];
  }

  const output = (response as BailianResponse).output;
  const rawSentences =
    output?.sentence ??
    output?.sentences ??
    (response as BailianResponse).sentence ??
    (response as BailianResponse).sentences;

  const sentenceList: BailianSentence[] = Array.isArray(rawSentences)
    ? rawSentences
    : rawSentences && typeof rawSentences === 'object'
      ? [rawSentences]
      : [];

  const rawCues: Array<{ fromMs: number; toMs: number; content: string }> = [];

  for (const sentence of sentenceList) {
    if (!sentence || typeof sentence !== 'object') continue;

    const sentenceFromMs = Number(sentence.begin_time);
    const sentenceToMs = Number(sentence.end_time);
    const sentenceText = typeof sentence.text === 'string' ? sentence.text : '';
    const isSentenceTimingValid =
      Number.isFinite(sentenceFromMs) &&
      Number.isFinite(sentenceToMs) &&
      sentenceToMs > sentenceFromMs &&
      sentenceText.trim().length > 0;

    const wordCues: Array<{ fromMs: number; toMs: number; content: string }> = [];
    let hasInvalidWord = false;

    if (Array.isArray(sentence.words) && sentence.words.length > 0) {
      for (const word of sentence.words) {
        if (!word || typeof word !== 'object') continue;
        const fromMs = Number(word.begin_time);
        const toMs = Number(word.end_time);
        const text = typeof word.text === 'string' ? word.text : '';
        const punct = typeof word.punctuation === 'string' ? word.punctuation : '';
        const combined = punct && !text.endsWith(punct) ? `${text}${punct}` : text;

        if (combined.trim().length === 0) continue;

        if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs) {
          wordCues.push({
            fromMs: Math.round(fromMs) + offsetMs,
            toMs: Math.round(toMs) + offsetMs,
            content: combined,
          });
        } else {
          hasInvalidWord = true;
        }
      }
    }

    // Avoid dropping sentence content when only a subset of word timings is invalid:
    // fall back to the valid sentence-level timing and text.
    if (hasInvalidWord && isSentenceTimingValid) {
      rawCues.push({
        fromMs: Math.round(sentenceFromMs) + offsetMs,
        toMs: Math.round(sentenceToMs) + offsetMs,
        content: sentenceText,
      });
    } else if (wordCues.length > 0) {
      rawCues.push(...wordCues);
    } else if (isSentenceTimingValid) {
      rawCues.push({
        fromMs: Math.round(sentenceFromMs) + offsetMs,
        toMs: Math.round(sentenceToMs) + offsetMs,
        content: sentenceText,
      });
    }
  }

  if (rawCues.length > 0) {
    return normalizeCues(rawCues);
  }

  // Safe text-only fallback: bounded 1-second cue per existing subtitle contract
  let fallbackText = '';
  if (typeof output?.text === 'string' && output.text.trim()) {
    fallbackText = output.text.trim();
  } else if (
    typeof (response as BailianResponse).text === 'string' &&
    (response as BailianResponse).text?.trim()
  ) {
    fallbackText = (response as BailianResponse).text!.trim();
  } else if (sentenceList.length > 0) {
    const joined = sentenceList.map((s) => s?.text ?? '').join('').trim();
    if (joined) fallbackText = joined;
  }

  if (fallbackText) {
    return normalizeCues([
      {
        fromMs: offsetMs,
        toMs: offsetMs + 1000,
        content: fallbackText,
      },
    ]);
  }

  return [];
}
