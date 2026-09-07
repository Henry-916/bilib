import { normalizeCues, type Cue } from '@/core/transcript';

const TIME = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/;
const CUE_LINE = new RegExp('^' + TIME.source + '\\s*-->\\s*' + TIME.source);

function toMs(h: string | undefined, m: string, s: string, frac: string): number {
  const ms = Number(frac.padEnd(3, '0'));
  return ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1000 + ms;
}

/**
 * Parses WebVTT and SRT with the same scanner — they differ only in the header,
 * the `.` vs `,` decimal separator, and SRT's leading sequence number, all of
 * which this tolerates.
 */
export function parseVtt(input: string): Cue[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  const raw: Array<Omit<Cue, 'idx'>> = [];

  let i = 0;
  while (i < lines.length) {
    const m = CUE_LINE.exec(lines[i]!.trim());
    if (!m) {
      i++;
      continue;
    }
    const fromMs = toMs(m[1], m[2]!, m[3]!, m[4]!);
    const toMsVal = toMs(m[5], m[6]!, m[7]!, m[8]!);
    i++;

    const text: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '') {
      text.push(lines[i]!);
      i++;
    }
    raw.push({ fromMs, toMs: toMsVal, content: stripMarkup(text.join('\n')) });
  }
  return normalizeCues(raw);
}

export const parseSrt = parseVtt;

/** VTT allows inline tags (<v Speaker>, <c.classname>, <00:01.000>) — drop them. */
function stripMarkup(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    // &amp; last, so that "&amp;lt;" decodes to the literal "&lt;" rather than "<".
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim();
}
