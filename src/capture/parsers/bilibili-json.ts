import { normalizeCues, type Cue } from '@/core/transcript';

/** Bilibili subtitle files: `{ body: [{ from, to, content }] }`, times in seconds. */
interface BiliBody {
  from?: number;
  to?: number;
  content?: string;
}

export function parseBilibiliJson(input: string): Cue[] {
  const data = JSON.parse(input) as { body?: BiliBody[] };
  const raw = (data.body ?? [])
    .filter((b): b is Required<BiliBody> => b.from != null && b.to != null && b.content != null)
    .map((b) => ({
      fromMs: Math.round(b.from * 1000),
      toMs: Math.round(b.to * 1000),
      content: b.content,
    }));
  return normalizeCues(raw);
}
