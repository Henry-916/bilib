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
  const head = input.slice(0, 512).trim();
  if (head.startsWith('{') || head.startsWith('[')) {
    try {
      const data = JSON.parse(input) as Record<string, unknown>;
      if (Array.isArray(data['events'])) return parseJson3(input);
      if (Array.isArray(data['body'])) return parseBilibiliJson(input);
    } catch {
      return [];
    }
    return [];
  }
  if (/^<\?xml|<tt\b|<tt:/i.test(head)) return parseTtml(input);
  if (/-->/.test(input)) return parseVtt(input);
  return [];
}
