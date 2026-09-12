import { normalizeCues, type Cue } from '@/core/transcript';

/**
 * TTML / DFXP. Parsed with regex rather than DOMParser because this also runs
 * in the service worker, where DOMParser does not exist.
 */
// `(?:[\w.-]+:)?` matches the namespace prefix in <tt:p>, which EBU-TT,
// SMPTE-TT and most CDN-served TTML use — and which `parseAny` explicitly
// routes here. Matching only a bare <p> found nothing in those files.
const P_TAG = /<(?:[\w.-]+:)?p\b([^>]*)>([\s\S]*?)<\/(?:[\w.-]+:)?p>/gi;
const ATTR = (name: string) => new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"', 'i');

export function parseTtml(input: string): Cue[] {
  const raw: Array<Omit<Cue, 'idx'>> = [];
  for (const m of input.matchAll(P_TAG)) {
    const attrs = m[1]!;
    const begin = ATTR('begin').exec(attrs)?.[1];
    const end = ATTR('end').exec(attrs)?.[1];
    const dur = ATTR('dur').exec(attrs)?.[1];
    if (!begin) continue;

    const fromMs = parseClock(begin);
    if (fromMs == null) continue;
    const toMs = end != null ? parseClock(end) : dur != null ? fromMs + (parseClock(dur) ?? 0) : null;
    if (toMs == null) continue;

    const content = decodeEntities(
      m[2]!
        .replace(/<br\s*\/?>/gi, ' ')
        .replace(/<[^>]*>/g, ''),
    )
      .replace(/\s+/g, ' ')
      .trim();
    raw.push({ fromMs, toMs, content });
  }
  return normalizeCues(raw);
}

/**
 * XML entities, `&amp;` last.
 *
 * The order is the whole point: decoding `&amp;` first turns the literal text
 * `&amp;lt;` into `&lt;` and then into a real `<`, which downstream code reads
 * as markup. Doing it last leaves it as the `&lt;` the caption actually said.
 */
/**
 * `String.fromCodePoint` throws a RangeError outside the Unicode range, and a
 * throw here escapes `parseTtml` and `parseAny` — so one malformed numeric
 * reference in a remote caption file failed the whole capture. Leave anything
 * unrepresentable as the literal text it was.
 */
function codePoint(value: number, original: string): string {
  if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return original;
  // Surrogate halves are not standalone scalar values.
  if (value >= 0xd800 && value <= 0xdfff) return original;
  return String.fromCodePoint(value);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (m, hex: string) => codePoint(parseInt(hex, 16), m))
    .replace(/&#(\d+);/g, (m, dec: string) => codePoint(Number(dec), m))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** Accepts `00:00:01.400`, `00:01.4`, and offset forms like `1.5s` / `150ms`. */
function parseClock(value: string): number | null {
  const offset = /^([\d.]+)(h|m|s|ms|f)?$/.exec(value.trim());
  if (offset) {
    const n = Number(offset[1]);
    switch (offset[2]) {
      case 'h': return Math.round(n * 3600000);
      case 'm': return Math.round(n * 60000);
      case 'ms': return Math.round(n);
      case 's': case undefined: return Math.round(n * 1000);
      default: return null;
    }
  }
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{2}(?:\.\d+)?)$/.exec(value.trim());
  if (!clock) return null;
  return Math.round(((Number(clock[1] ?? 0) * 60 + Number(clock[2])) * 60 + Number(clock[3])) * 1000);
}
