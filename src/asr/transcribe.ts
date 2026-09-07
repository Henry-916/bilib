import type { AsrSettings } from '@/core/messaging';
import { normalizeCues, type Cue } from '@/core/transcript';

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
  options: { language?: string; offsetMs?: number; signal?: AbortSignal } = {},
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

  const res = await fetch(`${asr.baseURL.replace(/\/+$/, '')}/audio/transcriptions`, {
    method: 'POST',
    // No Content-Type: the browser has to set the multipart boundary itself.
    headers: asr.apiKey ? { Authorization: `Bearer ${asr.apiKey}` } : {},
    body: form,
    signal: options.signal,
  });

  if (!res.ok) {
    const text = await res.text();
    let message = text.slice(0, 300);
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      // Not JSON; the raw body is the best available explanation.
    }
    throw new Error(`语音识别失败（HTTP ${res.status}）：${message}`);
  }

  return toCues((await res.json()) as VerboseResponse, options.offsetMs ?? 0);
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
