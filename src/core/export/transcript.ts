import {
  formatTimestamp,
  type Cue,
  type CueAlignment,
  type Transcript,
  type TranscriptBundle,
} from '../transcript';

/** Formats milliseconds to SRT timestamp: `00:00:00,000` */
export function formatSrtTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const milli = ms % 1000;

  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const mmm = String(milli).padStart(3, '0');

  return `${hh}:${mm}:${ss},${mmm}`;
}

/** Formats milliseconds to WebVTT timestamp: `00:00:00.000` */
export function formatVttTimestamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const milli = ms % 1000;

  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  const mmm = String(milli).padStart(3, '0');

  return `${hh}:${mm}:${ss}.${mmm}`;
}

export function exportToSrt(cues: Cue[]): string {
  return cues
    .map((cue, i) => {
      const idx = i + 1;
      const start = formatSrtTimestamp(cue.fromMs);
      const end = formatSrtTimestamp(cue.toMs);
      return `${idx}\n${start} --> ${end}\n${cue.content}\n`;
    })
    .join('\n');
}

export function exportToVtt(cues: Cue[]): string {
  const body = cues
    .map((cue) => {
      const start = formatVttTimestamp(cue.fromMs);
      const end = formatVttTimestamp(cue.toMs);
      return `${start} --> ${end}\n${cue.content}\n`;
    })
    .join('\n');

  return `WEBVTT\n\n${body}`;
}

export function exportToTxt(cues: Cue[], includeTimestamps = true): string {
  if (!includeTimestamps) {
    return cues.map((c) => c.content).join('\n');
  }
  return cues.map((c) => `[${formatTimestamp(c.fromMs)}] ${c.content}`).join('\n');
}

export function exportToMarkdown(
  transcript: { cues: Cue[]; lang?: string; fetchedAt?: number },
  videoMeta?: { title?: string; url?: string },
  includeTimestamps = true,
): string {
  const lines: string[] = [];
  lines.push(`# ${videoMeta?.title || '视频字幕'}`);
  if (videoMeta?.url) lines.push(`> 视频链接: ${videoMeta.url}`);
  const langStr = transcript.lang ? `语言: ${transcript.lang}` : '';
  const dateStr = transcript.fetchedAt ? `抓取于: ${new Date(transcript.fetchedAt).toLocaleString()}` : '';
  const metaLine = [langStr, dateStr].filter(Boolean).join(' · ');
  if (metaLine) lines.push(`> ${metaLine}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const cue of transcript.cues) {
    if (includeTimestamps) {
      lines.push(`- **\`${formatTimestamp(cue.fromMs)}\`** ${cue.content}`);
    } else {
      lines.push(`- ${cue.content}`);
    }
  }

  return lines.join('\n');
}

export function exportToJson(
  transcript: { cues: Cue[] } & object,
  meta?: Record<string, unknown>,
): string {
  return JSON.stringify({ ...transcript, ...meta }, null, 2);
}

export function exportBilingualToSrt(alignments: CueAlignment[]): string {
  return alignments
    .map((align, i) => {
      const idx = i + 1;
      const start = formatSrtTimestamp(align.originalCue.fromMs);
      const end = formatSrtTimestamp(align.originalCue.toMs);
      const text = align.translatedCue
        ? `${align.originalCue.content}\n${align.translatedCue.content}`
        : align.originalCue.content;
      return `${idx}\n${start} --> ${end}\n${text}\n`;
    })
    .join('\n');
}

export function exportBilingualToVtt(alignments: CueAlignment[]): string {
  const body = alignments
    .map((align) => {
      const start = formatVttTimestamp(align.originalCue.fromMs);
      const end = formatVttTimestamp(align.originalCue.toMs);
      const text = align.translatedCue
        ? `${align.originalCue.content}\n${align.translatedCue.content}`
        : align.originalCue.content;
      return `${start} --> ${end}\n${text}\n`;
    })
    .join('\n');

  return `WEBVTT\n\n${body}`;
}

export function exportBilingualToTxt(alignments: CueAlignment[], includeTimestamps = true): string {
  return alignments
    .map((align) => {
      const text = align.translatedCue
        ? `${align.originalCue.content} / ${align.translatedCue.content}`
        : align.originalCue.content;
      return includeTimestamps ? `[${formatTimestamp(align.originalCue.fromMs)}] ${text}` : text;
    })
    .join('\n');
}

export function exportBilingualToMarkdown(
  bundle: TranscriptBundle,
  videoMeta?: { title?: string; url?: string },
  includeTimestamps = true,
): string {
  const lines: string[] = [];
  lines.push(`# ${videoMeta?.title || '双语视频字幕'}`);
  if (videoMeta?.url) lines.push(`> 视频链接: ${videoMeta.url}`);
  const origLang = bundle.primary.lang;
  const transLang = bundle.targetLang || bundle.translation?.lang || '翻译';
  lines.push(`> 原语言: ${origLang} · 目标语言: ${transLang}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  const alignments = bundle.alignments || [];
  for (const align of alignments) {
    if (includeTimestamps) {
      lines.push(`- **\`${formatTimestamp(align.originalCue.fromMs)}\`**`);
      lines.push(`  - **[${origLang}]** ${align.originalCue.content}`);
      if (align.translatedCue) {
        lines.push(`  - **[${transLang}]** ${align.translatedCue.content}`);
      }
    } else {
      lines.push(`- **[${origLang}]** ${align.originalCue.content}`);
      if (align.translatedCue) {
        lines.push(`  - **[${transLang}]** ${align.translatedCue.content}`);
      }
    }
  }

  return lines.join('\n');
}
