import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KNOWLEDGE_TOOL_SCHEMAS,
  VIDEO_TOOL_SCHEMAS,
  runTool,
  selectToolSchemas,
  type ActiveVideoContext,
  type ToolContext,
} from './tools';
import type { Cue, Transcript } from '@/core/transcript';
import type { KnowledgeChunk, KnowledgeHit } from '@/core/repositories/knowledge';

const sendToTab = vi.fn();
vi.mock('@/core/messaging', () => ({
  sendToTab: (...args: unknown[]) => sendToTab(...args),
}));

const scopedSearch = vi.fn();
const scopedGetChunk = vi.fn();
const legacySearchChunks = vi.fn();
const legacyGetChunk = vi.fn();
vi.mock('@/core/repositories/knowledge', () => ({
  searchKnowledge: (...args: unknown[]) => scopedSearch(...args),
  getKnowledgeChunkInScope: (...args: unknown[]) => scopedGetChunk(...args),
  // Legacy unscoped entry points: tests assert they are never reached.
  searchKnowledgeChunks: (...args: unknown[]) => legacySearchChunks(...args),
  getKnowledgeChunk: (...args: unknown[]) => legacyGetChunk(...args),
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

const activeVideo = (patch: Partial<ActiveVideoContext> = {}): ActiveVideoContext => ({
  tabId: 1,
  transcript,
  title: 'A video',
  durationMs: 60_000,
  url: 'https://example.test/watch',
  currentMs: 5_000,
  tid: 'bilibili',
  vid: '1_1',
  ...patch,
});

/** New-shaped context: an active video by default, no knowledge scope. */
const ctx = (patch: Partial<ToolContext> = {}): ToolContext => ({
  activeVideo: activeVideo(),
  ...patch,
});

/** Deprecated flat pre-migration shape. */
const legacyCtx = (patch: Partial<ToolContext> = {}): ToolContext => ({
  tabId: 1,
  transcript,
  title: 'A video',
  durationMs: 60_000,
  url: 'https://example.test/watch',
  currentMs: 5_000,
  ...patch,
});

const search = (args: unknown) => runTool('search_transcript', JSON.stringify(args), ctx());

const chunkFixture = (patch: Partial<KnowledgeChunk> = {}): KnowledgeChunk => ({
  id: 'doc_scope_chunk_0',
  documentId: 'doc_scope',
  sourceId: 'src_scope',
  videoKey: 'bilibili:1_1',
  videoTitle: 'Saved video',
  chunkIndex: 0,
  content: 'depth first search walkthrough',
  fromMs: 60_000,
  toMs: 120_000,
  cueIndices: [0, 1],
  ...patch,
});

const hit = (chunk: KnowledgeChunk, projectIds: string[]): KnowledgeHit =>
  ({ chunk, score: 9, source: { id: chunk.sourceId }, projectIds }) as unknown as KnowledgeHit;

beforeEach(() => {
  sendToTab.mockReset().mockResolvedValue({ ok: true });
  scopedSearch.mockReset().mockResolvedValue([]);
  scopedGetChunk.mockReset().mockResolvedValue(null);
  legacySearchChunks.mockReset();
  legacyGetChunk.mockReset();
});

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
    const out = await runTool(
      'search_transcript',
      '{"query":"alpha","limit":99}',
      ctx({ activeVideo: activeVideo({ transcript: many }) }),
    );
    expect(JSON.parse(out)).toHaveLength(30);
  });

  it('says so when nothing matched, without erroring', async () => {
    const out = await search({ query: 'nothing here' });
    expect(out).toContain('No lines matched');
    expect(out.startsWith('Error:')).toBe(false);
  });

  it('reports a missing query and a missing transcript as errors', async () => {
    expect(await search({ query: '  ' })).toMatch(/^Error:/);
    const out = await runTool('search_transcript', '{"query":"a"}', ctx({ activeVideo: activeVideo({ transcript: null }) }));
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
    const out = await runTool(
      'get_transcript',
      '{"from":"00:00","to":"99:00"}',
      ctx({ activeVideo: activeVideo({ transcript: long }) }),
    );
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

  it('seeks the player carrying the snapshot identity as the expected guard', async () => {
    sendToTab.mockClear();
    const out = await runTool('seek_video', '{"to":"04:44"}', ctx());
    expect(sendToTab).toHaveBeenCalledWith(1, {
      type: 'CS_SEEK',
      ms: 284_000,
      expect: { tid: 'bilibili', vid: '1_1' },
    });
    expect(out).toContain('04:44');
  });

  it('reports unparseable arguments and unknown tools as errors', async () => {
    expect(await runTool('search_transcript', '{oops', ctx())).toMatch(/^Error:/);
    expect(await runTool('no_such_tool', '{}', ctx())).toMatch(/^Error:/);
  });

  it('still resolves video tools from the deprecated flat context', async () => {
    const info = JSON.parse(await runTool('get_video_info', '', legacyCtx())) as Record<string, unknown>;
    expect(info['title']).toBe('A video');
    expect(JSON.parse(await runTool('search_transcript', '{"query":"beta"}', legacyCtx()))).toEqual([
      { at: '00:40', text: 'beta' },
    ]);
    sendToTab.mockClear();
    const seek = await runTool('seek_video', '{"to":"01:00"}', legacyCtx());
    // A flat context records no video identity, so seeking whatever the tab
    // shows now would be unverified — refuse instead.
    expect(seek).toMatch(/^Error:/);
    expect(seek).toContain('tid/vid');
    expect(seek).not.toContain('Jumped');
    expect(sendToTab).not.toHaveBeenCalled();
  });
});

describe('seek_video identity guard (P2)', () => {
  it('refuses without sending when the active video carries no tid/vid', async () => {
    sendToTab.mockClear();
    const out = await runTool(
      'seek_video',
      '{"to":"00:30"}',
      ctx({ activeVideo: activeVideo({ tid: undefined, vid: undefined }) }),
    );
    expect(out).toMatch(/^Error:/);
    expect(out).not.toContain('Jumped');
    expect(sendToTab).not.toHaveBeenCalled();
  });

  it('builds the expected identity from the context, never from model args', async () => {
    sendToTab.mockClear();
    const out = await runTool(
      'seek_video',
      '{"to":"00:30","tid":"youtube","vid":"takeover","expect":{"tid":"youtube","vid":"takeover"}}',
      ctx(),
    );
    expect(sendToTab).toHaveBeenCalledWith(1, {
      type: 'CS_SEEK',
      ms: 30_000,
      expect: { tid: 'bilibili', vid: '1_1' },
    });
    expect(out).toContain('Jumped');
  });

  it('returns a clear error when the page refused with identity-mismatch', async () => {
    sendToTab.mockResolvedValueOnce({ ok: false, error: 'identity-mismatch' });
    const out = await runTool('seek_video', '{"to":"00:30"}', ctx());
    expect(out).toMatch(/^Error:/);
    expect(out).toContain('refused');
    expect(out).not.toContain('Jumped');
  });

  it('returns a clear error when the page found no video', async () => {
    sendToTab.mockResolvedValueOnce({ ok: false, error: 'no-video' });
    const out = await runTool('seek_video', '{"to":"00:30"}', ctx());
    expect(out).toMatch(/^Error:/);
    expect(out).not.toContain('Jumped');
  });

  it('falls back to a no-jump error for an ok:false reply without a known reason', async () => {
    sendToTab.mockResolvedValueOnce({ ok: false });
    const out = await runTool('seek_video', '{"to":"00:30"}', ctx());
    expect(out).toMatch(/^Error:/);
    expect(out).not.toContain('Jumped');
  });
});

describe('video tools without an active video', () => {
  const scoped: ToolContext = { conversationId: 'conv-1', projectIds: ['p1'] };

  it('safely rejects every video tool when no active video is present', async () => {
    expect(await runTool('get_video_info', '', scoped)).toMatch(/^Error: no active video/);
    expect(await runTool('search_transcript', '{"query":"alpha"}', scoped)).toMatch(/^Error: no active video/);
    expect(await runTool('get_transcript', '{"from":"00:00","to":"00:10"}', scoped)).toMatch(/^Error: no active video/);
    expect(await runTool('seek_video', '{"to":"00:30"}', scoped)).toMatch(/^Error: no active video/);
    expect(sendToTab).not.toHaveBeenCalled();
  });

  it('rejects an explicit null activeVideo as well', async () => {
    expect(await runTool('get_video_info', '', { activeVideo: null })).toMatch(/^Error: no active video/);
  });
});

describe('video tools coexist with a knowledge scope', () => {
  it('runs video tools unchanged while projectIds are present', async () => {
    const both: ToolContext = { activeVideo: activeVideo(), projectIds: ['p1', 'p2'], conversationId: 'conv-1' };
    const info = JSON.parse(await runTool('get_video_info', '', both)) as Record<string, unknown>;
    expect(info['title']).toBe('A video');
    expect(JSON.parse(await runTool('search_transcript', '{"query":"beta"}', both))).toEqual([
      { at: '00:40', text: 'beta' },
    ]);
    sendToTab.mockClear();
    await runTool('seek_video', '{"to":"00:30"}', both);
    expect(sendToTab).toHaveBeenCalledWith(1, {
      type: 'CS_SEEK',
      ms: 30_000,
      expect: { tid: 'bilibili', vid: '1_1' },
    });
  });
});

describe('search_knowledge scoping', () => {
  it('forwards the context project scope verbatim to the scoped repository call', async () => {
    scopedSearch.mockResolvedValue([hit(chunkFixture(), ['p1'])]);
    const out = await runTool(
      'search_knowledge',
      '{"query":"graph","limit":3}',
      ctx({ projectIds: ['p1', 'p2'] }),
    );
    expect(scopedSearch).toHaveBeenCalledWith('graph', { projectIds: ['p1', 'p2'] }, 3);
    expect(out).toContain('depth first search walkthrough');
  });

  it('maps KnowledgeHit output onto chunk fields the model can cite', async () => {
    scopedSearch.mockResolvedValue([hit(chunkFixture({ videoTitle: 'DFS deep dive' }), ['p1'])]);
    const out = await runTool('search_knowledge', '{"query":"dfs"}', ctx({ projectIds: ['p1'] }));
    expect(JSON.parse(out)).toEqual([
      {
        chunk_id: 'doc_scope_chunk_0',
        video_title: 'DFS deep dive',
        time_range: '01:00 - 02:00',
        content: 'depth first search walkthrough',
      },
    ]);
  });

  it('defaults the limit to 5 and caps it at 15', async () => {
    await runTool('search_knowledge', '{"query":"a"}', ctx({ projectIds: ['p1'] }));
    expect(scopedSearch).toHaveBeenLastCalledWith('a', { projectIds: ['p1'] }, 5);
    await runTool('search_knowledge', '{"query":"a","limit":999}', ctx({ projectIds: ['p1'] }));
    expect(scopedSearch).toHaveBeenLastCalledWith('a', { projectIds: ['p1'] }, 15);
    await runTool('search_knowledge', '{"query":"a","limit":-4}', ctx({ projectIds: ['p1'] }));
    expect(scopedSearch).toHaveBeenLastCalledWith('a', { projectIds: ['p1'] }, 5);
  });

  it('returns a not-authorized result with an empty scope and never touches the repository', async () => {
    for (const bare of [{ conversationId: 'c' }, { projectIds: [] }] as ToolContext[]) {
      const out = await runTool('search_knowledge', '{"query":"anything"}', bare);
      expect(out).toMatch(/^Error:/);
      expect(scopedSearch).not.toHaveBeenCalled();
      expect(legacySearchChunks).not.toHaveBeenCalled();
    }
  });

  it('routes even a degenerate scope through the repository, never the global search', async () => {
    await runTool('search_knowledge', '{"query":"x"}', { projectIds: [''] });
    expect(scopedSearch).toHaveBeenCalledWith('x', { projectIds: [''] }, 5);
    expect(legacySearchChunks).not.toHaveBeenCalled();
  });

  it('raw model args cannot widen or replace the authorized scope', async () => {
    await runTool(
      'search_knowledge',
      '{"query":"x","projectIds":["evil-project","another-one"]}',
      ctx({ projectIds: ['p1'] }),
    );
    expect(scopedSearch).toHaveBeenCalledTimes(1);
    expect(scopedSearch).toHaveBeenCalledWith('x', { projectIds: ['p1'] }, 5);
  });

  it('requires a query without calling the repository', async () => {
    expect(await runTool('search_knowledge', '{}', ctx({ projectIds: ['p1'] }))).toMatch(/^Error:/);
    expect(scopedSearch).not.toHaveBeenCalled();
  });

  it('reports an in-scope miss without erroring', async () => {
    scopedSearch.mockResolvedValue([]);
    const out = await runTool('search_knowledge', '{"query":"nothing"}', ctx({ projectIds: ['p1'] }));
    expect(out).toContain('No knowledge base chunks matched');
    expect(out.startsWith('Error:')).toBe(false);
  });
});

describe('get_knowledge_chunk authorization', () => {
  it('reads through the scoped repository call with the context projects', async () => {
    scopedGetChunk.mockResolvedValue(chunkFixture());
    const out = await runTool('get_knowledge_chunk', '{"chunk_id":"doc_scope_chunk_0"}', ctx({ projectIds: ['p1'] }));
    expect(scopedGetChunk).toHaveBeenCalledWith('doc_scope_chunk_0', { projectIds: ['p1'] });
    expect(JSON.parse(out)).toEqual({
      chunk_id: 'doc_scope_chunk_0',
      video_title: 'Saved video',
      time_range: '01:00 - 02:00',
      content: 'depth first search walkthrough',
    });
  });

  it('cross-project guessed ids land on not-found with no global read', async () => {
    scopedGetChunk.mockResolvedValue(null);
    const out = await runTool('get_knowledge_chunk', '{"chunk_id":"doc_other_chunk_7"}', ctx({ projectIds: ['p1'] }));
    expect(out).toMatch(/^Error: chunk "doc_other_chunk_7" not found\.$/);
    expect(scopedGetChunk).toHaveBeenCalledWith('doc_other_chunk_7', { projectIds: ['p1'] });
    expect(legacyGetChunk).not.toHaveBeenCalled();
  });

  it('empty scope returns not-authorized and never reads the repository', async () => {
    expect(await runTool('get_knowledge_chunk', '{"chunk_id":"c1"}', { conversationId: 'c' })).toMatch(/^Error:/);
    expect(await runTool('get_knowledge_chunk', '{"chunk_id":"c1"}', { projectIds: [] })).toMatch(/^Error:/);
    expect(scopedGetChunk).not.toHaveBeenCalled();
    expect(legacyGetChunk).not.toHaveBeenCalled();
    expect(legacySearchChunks).not.toHaveBeenCalled();
  });

  it('raw model args cannot widen the chunk read scope', async () => {
    scopedGetChunk.mockResolvedValue(chunkFixture());
    await runTool(
      'get_knowledge_chunk',
      '{"chunk_id":"doc_scope_chunk_0","projectIds":["project_of_the_stolen_chunk"]}',
      ctx({ projectIds: ['p1'] }),
    );
    expect(scopedGetChunk).toHaveBeenCalledWith('doc_scope_chunk_0', { projectIds: ['p1'] });
  });

  it('requires chunk_id', async () => {
    const out = await runTool('get_knowledge_chunk', '{}', ctx({ projectIds: ['p1'] }));
    expect(out).toContain('Error: chunk_id is required');
    expect(scopedGetChunk).not.toHaveBeenCalled();
  });
});

describe('selectToolSchemas', () => {
  const names = (context: ToolContext) => selectToolSchemas(context).map((s) => s.function.name);

  it('advertises nothing without an active video or a project scope', () => {
    expect(names({})).toEqual([]);
    expect(names({ conversationId: 'c' })).toEqual([]);
    expect(names({ projectIds: [] })).toEqual([]);
  });

  it('advertises video schemas only with an active video', () => {
    expect(names({ activeVideo: activeVideo() })).toEqual(
      VIDEO_TOOL_SCHEMAS.map((s) => s.function.name),
    );
    expect(names({ activeVideo: activeVideo({ transcript: null }) })).toContain('get_video_info');
  });

  it('advertises knowledge schemas only with a non-empty project scope', () => {
    expect(names({ projectIds: ['p1'] })).toEqual(KNOWLEDGE_TOOL_SCHEMAS.map((s) => s.function.name));
    expect(names({ projectIds: ['p1'] })).not.toContain('get_video_info');
  });

  it('advertises both families when both are available', () => {
    const both = names({ activeVideo: activeVideo(), projectIds: ['p1'] });
    expect([...both].sort()).toEqual(
      [...VIDEO_TOOL_SCHEMAS, ...KNOWLEDGE_TOOL_SCHEMAS].map((s) => s.function.name).sort(),
    );
  });

  it('keeps video schemas for the deprecated flat context', () => {
    expect(names(legacyCtx())).toEqual(VIDEO_TOOL_SCHEMAS.map((s) => s.function.name));
  });

  it('never exposes scope ids as parameters and always rejects extra properties', () => {
    const advertised = selectToolSchemas({ activeVideo: activeVideo(), projectIds: ['p1'] });
    for (const schema of advertised) {
      const params = schema.function.parameters as {
        properties: Record<string, unknown>;
        additionalProperties: unknown;
      };
      expect(params.additionalProperties).toBe(false);
      expect(Object.keys(params.properties)).not.toContain('projectIds');
    }
  });

  it('knowledge parameters stay limited to query/limit/chunk_id', () => {
    const byName = Object.fromEntries(
      KNOWLEDGE_TOOL_SCHEMAS.map((s) => [s.function.name, s.function.parameters.properties as Record<string, unknown>]),
    );
    expect(Object.keys(byName['search_knowledge'] ?? {}).sort()).toEqual(['limit', 'query']);
    expect(Object.keys(byName['get_knowledge_chunk'] ?? {}).sort()).toEqual(['chunk_id']);
  });

  it('knowledge descriptions do not claim a global corpus', () => {
    for (const schema of KNOWLEDGE_TOOL_SCHEMAS) {
      expect(schema.function.description.toLowerCase()).not.toMatch(
        /all saved|all video transcripts|across all|personal knowledge base/,
      );
      expect(schema.function.description.toLowerCase()).toContain('authorized');
    }
  });
});
