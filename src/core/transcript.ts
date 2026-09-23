/**
 * Transcript data model.
 *
 * Times are integer milliseconds everywhere. Seconds-as-floats leak rounding
 * error into cue boundaries and make dedupe/merge comparisons unreliable, so
 * every parser converts to ms at the edge and nothing downstream sees floats.
 */

export type Tid = 'youtube' | 'bilibili' | 'generic';
/**
 * Where a transcript came from. `translated` matters beyond bookkeeping: a
 * machine translation must never be stored or displayed as if it were the
 * track the publisher shipped.
 */
export type TranscriptSource = 'native' | 'track' | 'network' | 'asr' | 'file' | 'translated';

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
  originalFingerprint?: string;
}

export const TRANSCRIPT_FINGERPRINT_VERSION = 'v1';

/**
 * Deterministic fingerprint of the original transcript content, timestamps,
 * cue IDs, and source language. Changes to any timing, content, or cue list
 * yield a different fingerprint; reloading the identical source yields the same.
 */
export function computeTranscriptFingerprint(cues: Cue[], sourceLang = ''): string {
  const parts: string[] = [TRANSCRIPT_FINGERPRINT_VERSION, sourceLang];
  for (const c of cues) {
    parts.push(`${c.idx}:${c.fromMs}-${c.toMs}:${c.content}`);
  }
  const raw = parts.join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x5bd1e995);
    h1 ^= h1 >>> 15;
    h2 = Math.imul(h2 ^ ch, 0x27d4eb2f);
    h2 ^= h2 >>> 13;
  }
  return `${TRANSCRIPT_FINGERPRINT_VERSION}-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export interface VideoInfo {
  tid: Tid;
  vid: string;
  url: string;
  title: string;
  durationMs: number;
  /** Bilibili returns an empty subtitle list when signed out. */
  needLoginSubtitle?: boolean;
}

export interface VideoRef {
  tid: Tid;
  vid: string;
}

/** A stable reference to one transcript revision. */
export interface TranscriptRef {
  video: VideoRef;
  revisionId: string;
  lang: string;
  source: TranscriptSource;
  contentHash?: string;
}

/** A stable reference to a cue used by chat, export, or knowledge features. */
export interface CueRef {
  transcriptRevisionId?: string;
  cueId: string;
  fromMs: number;
  toMs: number;
}

export interface CueAlignment {
  cueIdx: number;
  originalCue: Cue;
  translatedCue?: Cue;
}

export interface TranscriptBundle {
  primary: Transcript;
  translation?: Transcript;
  targetLang?: string;
  alignments?: CueAlignment[];
}

/** Build the storage and conversation key for a video. */
export function videoKey(tid: Tid, vid: string): string;
export function videoKey(video: VideoRef): string;
export function videoKey(refOrTid: Tid | VideoRef, vid?: string): string {
  if (typeof refOrTid === 'string') {
    if (vid === undefined) throw new Error('video id is required');
    return `${refOrTid}:${vid}`;
  }
  return `${refOrTid.tid}:${refOrTid.vid}`;
}

export function toVideoRef(info: { tid: Tid; vid: string }): VideoRef {
  return { tid: info.tid, vid: info.vid };
}

export function makeCueId(cue: { fromMs: number; toMs: number; idx?: number }): string {
  return `${cue.fromMs}_${cue.toMs}_${cue.idx ?? 0}`;
}

/** Renumber cues and drop empties. Every parser ends with this. */
export function normalizeCues(raw: Array<Omit<Cue, 'idx'>>): Cue[] {
  return raw
    .map((cue) => ({ ...cue, content: cue.content.trim() }))
    .filter((cue) => cue.content.length > 0 && cue.toMs > cue.fromMs)
    .sort((a, b) => a.fromMs - b.fromMs)
    .map((cue, idx) => ({ ...cue, idx }));
}

/** `12345` -> `"00:12"`, `3723000` -> `"1:02:03"`. */
export function formatTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Inverse of formatTimestamp; accepts `mm:ss` and `hh:mm:ss`. */
export function parseTimestamp(text: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;

  const [, hours, minutes, seconds] = match;
  return ((Number(hours ?? 0) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

export const ANCHOR_PREFIX_TEMPLATE = '［当前播放位置 %s，请优先围绕这一段的字幕作答］\n';

const [anchorHead = '', anchorTail = ''] = ANCHOR_PREFIX_TEMPLATE.split('%s');
const escapedHead = anchorHead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapedTail = anchorTail.replace(/\r?\n$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const ANCHOR_PREFIX_REGEX = new RegExp(`^${escapedHead}(?:\\d+:)?\\d{2}:\\d{2}${escapedTail}\\r?\\n`);

/** Build anchored prompt text prefixed with canonical playback timestamp. */
export function buildAnchoredText(text: string, atMs: number): string {
  return `${ANCHOR_PREFIX_TEMPLATE.replace('%s', formatTimestamp(atMs))}${text}`;
}

/**
 * Strip ONLY a leading valid generated anchor prefix (including its trailing newline),
 * leaving ordinary text and non-leading prefixes unchanged.
 */
export function stripAnchorPrefix(text: string): string {
  if (typeof text !== 'string') return '';
  return text.replace(ANCHOR_PREFIX_REGEX, '');
}

export function cuesInRange(cues: Cue[], fromMs: number, toMs: number): Cue[] {
  return cues.filter((cue) => cue.toMs > fromMs && cue.fromMs < toMs);
}

/** Index of the cue covering `ms`, else the last one that started before it. */
export function activeCueIndex(cues: Cue[], ms: number): number {
  let low = 0;
  let high = cues.length - 1;
  let best = -1;

  while (low <= high) {
    const middle = (low + high) >> 1;
    if (cues[middle]!.fromMs <= ms) {
      best = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return best;
}

/** Split cues into windows of at most `windowMs`, never breaking a cue. */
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
    .map((cue) => (withTimestamps ? `[${formatTimestamp(cue.fromMs)}] ${cue.content}` : cue.content))
    .join('\n');
}

/** Rough token estimate used for deciding whether to inline a transcript. */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (code >= 0x3000 && code <= 0x9fff) cjk++;
  }
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

/** Align translated cues by index first, then by overlapping timestamps. */
export function alignCues(primaryCues: Cue[], translationCues?: Cue[]): CueAlignment[] {
  if (!translationCues || translationCues.length === 0) {
    return primaryCues.map((cue) => ({ cueIdx: cue.idx, originalCue: cue }));
  }

  const translatedByIndex = new Map<number, Cue>();
  for (const cue of translationCues) translatedByIndex.set(cue.idx, cue);

  return primaryCues.map((cue) => {
    const translated =
      translatedByIndex.get(cue.idx) ??
      translationCues.find((candidate) => candidate.toMs > cue.fromMs && candidate.fromMs < cue.toMs);
    return { cueIdx: cue.idx, originalCue: cue, translatedCue: translated };
  });
}
