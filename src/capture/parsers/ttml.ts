import { normalizeCues, type Cue } from '@/core/transcript';

/**
 * TTML / DFXP. Parsed with regex rather than DOMParser because this also runs
 * in the service worker, where DOMParser does not exist.
 */
const P_TAG = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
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

    const content = m[2]!
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();
    raw.push({ fromMs, toMs, content });
  }
  return normalizeCues(raw);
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
