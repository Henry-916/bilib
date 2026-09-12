import type { Cue } from '@/core/transcript';
import { parseVtt } from './vtt';
import { parseJson3 } from './json3';
import { parseBilibiliJson } from './bilibili-json';
import { parseTtml } from './ttml';

export { parseVtt, parseSrt } from './vtt';
export { parseJson3 } from './json3';
export { parseBilibiliJson } from './bilibili-json';
export { parseTtml } from './ttml';

/**
 * Sniff the format from the payload itself. Network interception hands us
 * bodies whose URL/content-type is often unhelpful (YouTube serves json3 from
 * a `timedtext` path with no extension), so content sniffing is the reliable
 * discriminator.
 */
export function parseAny(input: string): Cue[] {
  // A byte-order mark counts as whitespace to `trim`, so the sniffing below
  // used to succeed while `JSON.parse` — handed the untrimmed original — threw
  // on it and every cue was silently lost.
  const body = stripBom(input);
  const head = body.slice(0, 512).trim();
  if (head.startsWith('{') || head.startsWith('[')) {
    try {
      const data = JSON.parse(body) as Record<string, unknown>;
      if (Array.isArray(data['events'])) return parseJson3(body);
      if (Array.isArray(data['body'])) return parseBilibiliJson(body);
    } catch {
      return [];
    }
    return [];
  }
  if (/^<\?xml|<tt\b|<tt:/i.test(head)) return parseTtml(body);
  if (/-->/.test(body)) return parseVtt(body);
  return [];
}

/** Strips a leading UTF-8 BOM, which `JSON.parse` rejects but `trim` hides. */
export function stripBom(input: string): string {
  return input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
}
