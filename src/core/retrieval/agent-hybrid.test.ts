import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runToolWithReferences, selectToolSchemas, type ToolContext } from '@/llm/tools';
import { getKnowledgeChunkWithReferenceInScope, searchKnowledge } from '../repositories/knowledge';
import { DEFAULT_EMBEDDING_SETTINGS, type KnowledgeBaseSettings } from '../messaging';
import { RETRIEVAL_EVAL_DATASET } from '@/eval/retrieval/dataset';
import { createFixtureEmbeddingClient, FIXTURE_MIN_SIMILARITY } from '@/eval/retrieval/fixture-embedding';
import { seedDataset, type SeededDataset } from '@/eval/retrieval/seed';
import { createConfiguredKnowledgeSearch } from './knowledge-search';
import { buildSemanticIndex } from './semantic-index';

const hybridSettings: KnowledgeBaseSettings = {
  autoIndex: false,
  retrievalMode: 'hybrid',
  embedding: {
    ...DEFAULT_EMBEDDING_SETTINGS,
    baseURL: 'https://embed.example.test/v1',
    model: 'fixture',
    minSimilarity: FIXTURE_MIN_SIMILARITY,
  },
};

let seeded: SeededDataset;
const fixture = createFixtureEmbeddingClient();

function parse(output: string): Array<{ chunk_id: string; video_title: string; time_range: string; content: string }> {
  return JSON.parse(output) as Array<{ chunk_id: string; video_title: string; time_range: string; content: string }>;
}

describe('Agent search_knowledge with Hybrid retrieval', () => {
  beforeAll(async () => {
    seeded = await seedDataset(RETRIEVAL_EVAL_DATASET);
    await buildSemanticIndex(fixture);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lexical mode (the default) resolves to no custom search and never creates a client', () => {
    const createClient = vi.fn(() => fixture);
    expect(createConfiguredKnowledgeSearch(undefined, { createClient })).toBeNull();
    expect(createConfiguredKnowledgeSearch({ autoIndex: true }, { createClient })).toBeNull();
    expect(createConfiguredKnowledgeSearch({ ...hybridSettings, retrievalMode: 'lexical' }, { createClient })).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
  });

  it('hybrid without a complete endpoint degrades to lexical without creating a client', async () => {
    const createClient = vi.fn(() => fixture);
    const search = createConfiguredKnowledgeSearch({ ...hybridSettings, embedding: { ...hybridSettings.embedding!, model: '' } }, { createClient });
    expect(search).not.toBeNull();
    const projectIds = [seeded.projectIdByKey.get('ml')!];
    expect(await search!('梯度下降', { projectIds }, 5)).toEqual(await searchKnowledge('梯度下降', { projectIds }, 5));
    expect(createClient).not.toHaveBeenCalled();
  });

  it('keeps the tool output and trusted reference contract, and only uses the context scope', async () => {
    const knowledgeSearch = createConfiguredKnowledgeSearch(hybridSettings, { createClient: () => fixture })!;
    const ml = seeded.projectIdByKey.get('ml')!;
    const ctx: ToolContext = { projectIds: [ml], knowledgeSearch };
    expect(selectToolSchemas(ctx).map((schema) => schema.function.name)).toEqual(['search_knowledge', 'get_knowledge_chunk']);

    const result = await runToolWithReferences(
      'search_knowledge',
      JSON.stringify({ query: 'regularisation penalty on weights', limit: 3, projectIds: [seeded.projectIdByKey.get('net')] }),
      ctx,
    );
    const rows = parse(result.output);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(Object.keys(row)).toEqual(['chunk_id', 'video_title', 'time_range', 'content']);
    expect(rows.map((row) => seeded.chunkKeyById.get(row.chunk_id))).toContain('ml-overfit#1');
    expect(result.output).not.toContain(ml);
    expect(result.output).not.toContain('reference');

    expect(result.references.map((reference) => reference.chunkId)).toEqual(rows.map((row) => row.chunk_id));
    for (const reference of result.references) {
      const trusted = await getKnowledgeChunkWithReferenceInScope(reference.chunkId!, { projectIds: [ml] });
      expect(reference).toEqual(trusted!.reference);
    }
    // Model-supplied projectIds were ignored: nothing from the net Project.
    const netSources = new Set(['net-tcp', 'net-http'].map((key) => seeded.sourceIdByKey.get(key)));
    expect(result.references.some((reference) => netSources.has(reference.sourceId))).toBe(false);
  });

  it('reports no match for a question the Knowledge cannot answer', async () => {
    const knowledgeSearch = createConfiguredKnowledgeSearch(hybridSettings, { createClient: () => fixture })!;
    const projectIds = [...seeded.projectIdByKey.values()];
    const hybrid = await runToolWithReferences('search_knowledge', JSON.stringify({ query: '区块链共识算法' }), { projectIds, knowledgeSearch });
    expect(hybrid).toEqual({ output: 'No knowledge base chunks matched "区块链共识算法".', references: [] });

    // The lexical tool (no knowledgeSearch) still returns loose matches — unchanged behaviour.
    const lexical = await runToolWithReferences('search_knowledge', JSON.stringify({ query: '区块链共识算法' }), { projectIds });
    expect(lexical.references.length).toBeGreaterThan(0);
  });

  it('falls back to the lexical tool result when the embedding service fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failing = { profileKey: fixture.profileKey, embed: async () => { throw new Error('HTTP 503'); } };
    const knowledgeSearch = createConfiguredKnowledgeSearch(hybridSettings, { createClient: () => failing })!;
    const projectIds = [seeded.projectIdByKey.get('ml')!];
    const args = JSON.stringify({ query: '学习率' });
    const hybrid = await runToolWithReferences('search_knowledge', args, { projectIds, knowledgeSearch });
    const lexical = await runToolWithReferences('search_knowledge', args, { projectIds });
    expect(hybrid).toEqual(lexical);
    expect(warn).toHaveBeenCalled();
  });

  it('is not reachable without an authorized project scope', async () => {
    const knowledgeSearch = vi.fn(async () => []);
    const result = await runToolWithReferences('search_knowledge', JSON.stringify({ query: '梯度下降' }), { projectIds: [], knowledgeSearch });
    expect(result.output).toMatch(/no knowledge base projects are authorized/);
    expect(knowledgeSearch).not.toHaveBeenCalled();
  });
});
