/**
 * Transcript data model.
 *
 * Times are integer milliseconds everywhere. Seconds-as-floats leak rounding
 * error into cue boundaries and make dedupe/merge comparisons unreliable, so
 * every parser converts to ms at the edge and nothing downstream sees floats.
 */

export type Tid = 'youtube' | 'bilibili' | 'generic';
export type TranscriptSource = 'native' | 'track' | 'network' | 'asr' | 'file';

export interface Cue {
  idx: number;
  fromMs: number;
  toMs: number;
  content: string;
}

export interface Transcript {
  tid: Tid;
  vid: string;
  source: TranscriptSource;
  lang: string;
  cues: Cue[];
  fetchedAt: number;
}

export interface VideoInfo {
  tid: Tid;
  vid: string;
  url: string;
  title: string;
  durationMs: number;
  /** Bilibili returns an empty subtitle list when signed out; distinguish that
   * from "this video genuinely has no subtitles" so the UI can say which. */
  needLoginSubtitle?: boolean;
}

export const videoKey = (tid: Tid, vid: string) => `${tid}:${vid}`;

/** Renumber cues and drop empties. Every parser ends with this. */
export function normalizeCues(raw: Array<Omit<Cue, 'idx'>>): Cue[] {
  return raw
    .map((c) => ({ ...c, content: c.content.trim() }))
    .filter((c) => c.content.length > 0 && c.toMs > c.fromMs)
    .sort((a, b) => a.fromMs - b.fromMs)
    .map((c, i) => ({ ...c, idx: i }));
}

/** `12345` -> `"00:12"`, `3723000` -> `"1:02:03"`. Used for prompts and UI. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${String(s).padStart(2, '0')}` : `${mm}:${String(s).padStart(2, '0')}`;
}

/** Inverse of formatTimestamp; accepts `mm:ss` and `hh:mm:ss`. */
export function parseTimestamp(text: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const [, h, mm, ss] = m;
  return ((Number(h ?? 0) * 60 + Number(mm)) * 60 + Number(ss)) * 1000;
}

export function cuesInRange(cues: Cue[], fromMs: number, toMs: number): Cue[] {
  return cues.filter((c) => c.toMs > fromMs && c.fromMs < toMs);
}

/** Index of the cue covering `ms`, else the last one that started before it. */
export function activeCueIndex(cues: Cue[], ms: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid]!.fromMs <= ms) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Split cues into windows of at most `windowMs`, never breaking a cue.
 * Feeds the map step of summary/chapter generation.
 */
export function windowCues(cues: Cue[], windowMs: number): Cue[][] {
  const out: Cue[][] = [];
  let current: Cue[] = [];
  let anchor = cues[0]?.fromMs ?? 0;
  for (const cue of cues) {
    if (current.length > 0 && cue.toMs - anchor > windowMs) {
      out.push(current);
      current = [];
      anchor = cue.fromMs;
    }
    current.push(cue);
  }
  if (current.length > 0) out.push(current);
  return out;
}

export function cuesToText(cues: Cue[], withTimestamps = true): string {
  return cues
    .map((c) => (withTimestamps ? `[${formatTimestamp(c.fromMs)}] ${c.content}` : c.content))
    .join('\n');
}

/**
 * Rough token estimate. Deliberately crude — it only has to decide
 * "inline the whole transcript" vs "make the model retrieve it".
 * CJK runs ~1 token/char, latin ~1 token per 4 chars.
 */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x3000 && code <= 0x9fff) cjk++;
  }
  const rest = text.length - cjk;
  return Math.ceil(cjk + rest / 4);
}
