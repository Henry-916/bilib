import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { runTool, type ToolContext } from './tools';
import type { Cue, Transcript } from '@/core/transcript';

const sendToTab = vi.fn();
vi.mock('@/core/messaging', () => ({
  sendToTab: (...args: unknown[]) => sendToTab(...args),
}));

const cue = (idx: number, fromMs: number, content: string): Cue => ({
  idx,
  fromMs,
  toMs: fromMs + 2000,
  content,
});

const transcript: Transcript = {
  tid: 'bilibili',
  vid: '1_1',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: 0,
  cues: [
    cue(0, 0, 'alpha one'),
    cue(1, 10_000, 'alpha two'),
    cue(2, 20_000, 'alpha three'),
    cue(3, 30_000, 'alpha four'),
    cue(4, 40_000, 'beta'),
  ],
};

const ctx = (patch: Partial<ToolContext> = {}): ToolContext => ({
  tabId: 1,
  transcript,
  title: 'A video',
  durationMs: 60_000,
  url: 'https://example.test/watch',
  currentMs: 5_000,
  ...patch,
});

const search = (args: unknown) => runTool('search_transcript', JSON.stringify(args), ctx());

describe('search_transcript', () => {
  it('returns matches with timestamps', async () => {
    const out = await search({ query: 'beta' });
    expect(JSON.parse(out)).toEqual([{ at: '00:40', text: 'beta' }]);
  });

  it('defaults to 8 matches', async () => {
    const out = await search({ query: 'alpha' });
    expect(JSON.parse(out)).toHaveLength(4);
  });

  it('honours a positive limit', async () => {
    const out = await search({ query: 'alpha', limit: 2 });
    expect(JSON.parse(out)).toHaveLength(2);
  });

  it('ignores a negative limit instead of dropping matches off the end', async () => {
    // `slice(0, -2)` would have returned the first two of four; the model
    // asked for a count, not for a trim.
    const out = await search({ query: 'alpha', limit: -2 });
    expect(JSON.parse(out)).toHaveLength(4);
  });

  it('ignores zero and non-numeric limits', async () => {
    for (const limit of [0, 'many', null]) {
      const out = await search({ query: 'alpha', limit });
      expect(JSON.parse(out)).toHaveLength(4);
    }
  });

  it('caps the limit at 30', async () => {
    const many: Transcript = {
      ...transcript,
      cues: Array.from({ length: 50 }, (_, i) => cue(i, i * 1000, 'alpha')),
    };
    const out = await runTool('search_transcript', '{"query":"alpha","limit":99}', ctx({ transcript: many }));
    expect(JSON.parse(out)).toHaveLength(30);
  });

  it('says so when nothing matched, without erroring', async () => {
    const out = await search({ query: 'nothing here' });
    expect(out).toContain('No lines matched');
    expect(out.startsWith('Error:')).toBe(false);
  });

  it('reports a missing query and a missing transcript as errors', async () => {
    expect(await search({ query: '  ' })).toMatch(/^Error:/);
    const out = await runTool('search_transcript', '{"query":"a"}', ctx({ transcript: null }));
    expect(out).toMatch(/^Error:/);
  });
});

describe('get_transcript', () => {
  it('reads a range', async () => {
    const out = await runTool('get_transcript', '{"from":"00:10","to":"00:20"}', ctx());
    expect(out).toContain('alpha two');
    expect(out).not.toContain('beta');
  });

  it('reads a backwards range as the one that was meant', async () => {
    const forwards = await runTool('get_transcript', '{"from":"00:10","to":"00:30"}', ctx());
    const backwards = await runTool('get_transcript', '{"from":"00:30","to":"00:10"}', ctx());
    expect(backwards).toBe(forwards);
  });

  it('names the range it searched when it is empty', async () => {
    const out = await runTool('get_transcript', '{"from":"10:00","to":"11:00"}', ctx());
    expect(out).toContain('10:00');
    expect(out).toContain('11:00');
  });

  it('truncates a huge range with an explicit nudge', async () => {
    const long: Transcript = {
      ...transcript,
      cues: Array.from({ length: 2000 }, (_, i) => cue(i, i * 1000, 'x'.repeat(40))),
    };
    const out = await runTool('get_transcript', '{"from":"00:00","to":"99:00"}', ctx({ transcript: long }));
    expect(out).toContain('[truncated');
  });

  it('rejects malformed timestamps', async () => {
    expect(await runTool('get_transcript', '{"from":"soon","to":"later"}', ctx())).toMatch(/^Error:/);
  });
});

describe('runTool', () => {
  it('reports the video position and transcript availability', async () => {
    const out = JSON.parse(await runTool('get_video_info', '', ctx())) as Record<string, unknown>;
    expect(out['current_position']).toBe('00:05');
    expect(out['transcript_available']).toBe(true);
    expect(out['transcript_lines']).toBe(5);
  });

  it('seeks the player', async () => {
    sendToTab.mockClear();
    const out = await runTool('seek_video', '{"to":"04:44"}', ctx());
    expect(sendToTab).toHaveBeenCalledWith(1, { type: 'CS_SEEK', ms: 284_000 });
    expect(out).toContain('04:44');
  });

  it('reports unparseable arguments and unknown tools as errors', async () => {
    expect(await runTool('search_transcript', '{oops', ctx())).toMatch(/^Error:/);
    expect(await runTool('no_such_tool', '{}', ctx())).toMatch(/^Error:/);
  });

  it('searches knowledge base chunks', async () => {
    const out = await runTool('search_knowledge', '{"query":"machine learning"}', ctx());
    expect(typeof out).toBe('string');
  });

  it('requires chunk_id for get_knowledge_chunk', async () => {
    const out = await runTool('get_knowledge_chunk', '{}', ctx());
    expect(out).toContain('Error: chunk_id is required');
  });
});
