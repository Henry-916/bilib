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
 * The OpenAI-compatible `/audio/transcriptions` endpoint.
 *
 * `verbose_json` is the whole reason this is usable: it comes back with
 * per-segment start and end times, so the result drops straight into the same
 * cue model the subtitle parsers produce. Plain `json` would give one wall of
 * text with nothing to seek to.
 */

const RESPONSE_FORMAT = 'verbose_json';

interface VerboseResponse {
  text?: string;
  segments?: Array<{ start: number; end: number; text: string }>;
}

/**
 * Sends one audio file and returns timed cues.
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
  if (!asr.baseURL) throw new Error('还没有填语音识别的接口地址。');
  if (!asr.model) throw new Error('还没有填语音识别的模型名。');

  const form = new FormData();
  form.append('file', file.blob, file.filename);
  form.append('model', asr.model);
  form.append('response_format', RESPONSE_FORMAT);
  // A language hint measurably helps Chinese, and costs nothing when wrong —
  // the endpoints treat it as a hint, not a constraint.
  if (options.language) form.append('language', options.language);

  // The deadline has to span the body too: reading the JSON is where a
  // stalled recognition endpoint actually hangs, and `fetch` has long since
  // resolved by then.
  const timeoutMs = options.timeoutMs ?? TRANSCRIBE_SLICE_TIMEOUT_MS;

  return withResponseDeadline(
    timeoutMs,
    options.signal,
    (signal) =>
      fetch(`${asr.baseURL.replace(/\/+$/, '')}/audio/transcriptions`, {
        method: 'POST',
        // No Content-Type: the browser has to set the multipart boundary itself.
        headers: asr.apiKey ? { Authorization: `Bearer ${asr.apiKey}` } : {},
        body: form,
        signal,
      }),
    async (res) => {
      if (!res.ok) {
        const text = await res.text();
        let message = text.slice(0, 300);
        try {
          message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
        } catch {
          // Not JSON; the raw body is the best available explanation.
        }
        throw new AsrHttpError(`语音识别失败（HTTP ${res.status}）：${message}`, res.status);
      }

      return toCues((await res.json()) as VerboseResponse, options.offsetMs ?? 0);
    },
    () => `语音识别接口 ${Math.round(timeoutMs / 1000)} 秒内没有响应。`,
  );
}

/** Segment seconds to the integer-millisecond cue model. */
export function toCues(response: VerboseResponse, offsetMs = 0): Cue[] {
  const segments = response.segments ?? [];

  if (segments.length === 0) {
    // Some gateways ignore verbose_json and answer with plain text. One
    // untimed cue is a poor transcript, but it beats reporting no subtitles
    // when the recognition actually worked.
    const text = (response.text ?? '').trim();
    return text === ''
      ? []
      : normalizeCues([{ fromMs: offsetMs, toMs: offsetMs + 1000, content: text }]);
  }

  return normalizeCues(
    segments.map((segment) => ({
      fromMs: Math.round(segment.start * 1000) + offsetMs,
      toMs: Math.round(segment.end * 1000) + offsetMs,
      content: segment.text.trim(),
    })),
  );
}
