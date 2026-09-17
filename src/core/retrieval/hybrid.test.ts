import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as knowledgeRepo from '../repositories/knowledge';
import { getKnowledgeChunkWithReferenceInScope, searchKnowledge } from '../repositories/knowledge';
import type { EmbeddingClient } from '@/llm/embeddings';
import { RETRIEVAL_EVAL_DATASET } from '@/eval/retrieval/dataset';
import { createFixtureEmbeddingClient } from '@/eval/retrieval/fixture-embedding';
import { FIXTURE_GATE } from '@/eval/retrieval/hybrid';
import { seedDataset, type SeededDataset } from '@/eval/retrieval/seed';
import { dbClear, STORES } from '../db';
import { searchKnowledgeHybrid } from './hybrid';
import { buildSemanticIndex } from './semantic-index';

let seeded: SeededDataset;
const client = createFixtureEmbeddingClient();
const scope = (...keys: string[]) => ({ projectIds: keys.map((key) => seeded.projectIdByKey.get(key)!) });
const keysOf = (hits: Array<{ chunk: { id: string } }>) => hits.map((hit) => seeded.chunkKeyById.get(hit.chunk.id));

describe('Hybrid Knowledge search', () => {
  beforeAll(async () => {
    seeded = await seedDataset(RETRIEVAL_EVAL_DATASET);
    await buildSemanticIndex(client);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('finds synonym and cross-language matches that lexical search misses', async () => {
    const all = scope('ml', 'vue', 'ds', 'net');
    expect(keysOf(await searchKnowledge('regularisation penalty on weights', all, 5))).not.toContain('ml-overfit#1');
    const result = await searchKnowledgeHybrid('regularisation penalty on weights', all, 5, { client, gate: FIXTURE_GATE });
    expect(result.diagnostics).toMatchObject({ mode: 'hybrid', candidates: 44, freshVectors: 44 });
    expect(keysOf(result.hits)).toContain('ml-overfit#1');
  });

  it('returns nothing for a query with no relevant Knowledge, where lexical returns its top matches', async () => {
    const all = scope('ml', 'vue', 'ds', 'net');
    for (const query of ['卷积神经网络的池化层有什么作用', 'how does garbage collection work in Java', '区块链共识算法']) {
      expect((await searchKnowledge(query, all, 10)).length).toBeGreaterThan(0);
      const result = await searchKnowledgeHybrid(query, all, 10, { client, gate: FIXTURE_GATE });
      expect(result.diagnostics.mode).toBe('hybrid');
      expect(result.hits).toEqual([]);
    }
    // Scoped no-answer: the answer exists, but not in this Project.
    expect((await searchKnowledgeHybrid('三次握手', scope('vue'), 10, { client, gate: FIXTURE_GATE })).hits).toEqual([]);
  });

  it('keeps exact matches first, deduplicates, respects the limit and returns trusted references', async () => {
    const result = await searchKnowledgeHybrid('主动关闭的一方最后会进入 TIME_WAIT 状态', scope('ml', 'vue', 'ds', 'net'), 3, {
      client,
      gate: FIXTURE_GATE,
    });
    expect(keysOf(result.hits)[0]).toBe('net-tcp#2');
    expect(result.hits.length).toBeLessThanOrEqual(3);
    expect(new Set(result.hits.map((hit) => hit.chunk.id)).size).toBe(result.hits.length);
    for (const hit of result.hits) {
      const trusted = await getKnowledgeChunkWithReferenceInScope(hit.chunk.id, scope('ml', 'vue', 'ds', 'net'));
      expect(hit.reference).toEqual(trusted!.reference);
      expect(hit.chunk).toEqual(trusted!.chunk);
    }
    const scores = result.hits.map((hit) => hit.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
  });

  it('a Shared Source is attributed to the searched Project only', async () => {
    const inDs = await searchKnowledgeHybrid('哈希表', scope('ds'), 10, { client, gate: FIXTURE_GATE });
    const shared = inDs.hits.find((hit) => hit.source.id === seeded.sourceIdByKey.get('py-dict'))!;
    expect(shared.reference.projectId).toBe(seeded.projectIdByKey.get('ds'));
    const inMl = await searchKnowledgeHybrid('哈希表', scope('ml'), 10, { client, gate: FIXTURE_GATE });
    expect(inMl.hits.every((hit) => hit.source.id === seeded.sourceIdByKey.get('py-dict'))).toBe(true);
  });

  describe('falls back to exactly the lexical result', () => {
    const query = '梯度下降';
    const expectLexical = async (result: Awaited<ReturnType<typeof searchKnowledgeHybrid>>, reason: string) => {
      expect(result.diagnostics).toMatchObject({ mode: 'lexical-fallback', fallbackReason: reason });
      expect(result.hits).toEqual(await searchKnowledge(query, scope('ml'), 4));
    };

    it('without an embedding client', async () => {
      await expectLexical(await searchKnowledgeHybrid(query, scope('ml'), 4, { client: null, gate: FIXTURE_GATE }), 'no-embedding-client');
    });

    it('when the query embedding fails', async () => {
      const failing: EmbeddingClient = { profileKey: client.profileKey, embed: async () => { throw new Error('HTTP 500'); } };
      const result = await searchKnowledgeHybrid(query, scope('ml'), 4, { client: failing, gate: FIXTURE_GATE });
      await expectLexical(result, 'embedding-failed');
      expect(result.diagnostics.error).toBe('HTTP 500');
    });

    it('when the query embedding times out', async () => {
      const hanging: EmbeddingClient = { profileKey: client.profileKey, embed: () => new Promise(() => undefined) };
      const result = await searchKnowledgeHybrid(query, scope('ml'), 4, { client: hanging, gate: FIXTURE_GATE, timeoutMs: 20 });
      await expectLexical(result, 'embedding-failed');
      expect(result.diagnostics.error).toMatch(/timed out/);
    });

    it('when no chunk in scope has a fresh vector (other model)', async () => {
      const other = createFixtureEmbeddingClient('fixture:other-model');
      await expectLexical(await searchKnowledgeHybrid(query, scope('ml'), 4, { client: other, gate: FIXTURE_GATE }), 'semantic-index-empty');
    });
  });

  it('propagates a caller abort instead of silently falling back', async () => {
    const controller = new AbortController();
    const slow: EmbeddingClient = {
      profileKey: client.profileKey,
      embed: (_texts, signal) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true })),
    };
    const pending = searchKnowledgeHybrid('梯度下降', scope('ml'), 4, { client: slow, gate: FIXTURE_GATE, signal: controller.signal });
    setTimeout(() => controller.abort(new DOMException('stop', 'AbortError')), 5);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('re-validates fused ids through the scoped chunk read, so a leaking candidate list cannot escape scope', async () => {
    const original = knowledgeRepo.searchKnowledgeSemantic;
    const everyProject = scope('ml', 'vue', 'ds', 'net');
    const leaky = vi.spyOn(knowledgeRepo, 'searchKnowledgeSemantic').mockImplementation((vector, _scope, options) =>
      original(vector, everyProject, options),
    );
    const revalidate = vi.spyOn(knowledgeRepo, 'getKnowledgeHitsInScope');
    const result = await searchKnowledgeHybrid('TCP 三次握手 SYN ACK', scope('vue'), 10, { client, gate: FIXTURE_GATE });
    expect(leaky).toHaveBeenCalledOnce();
    // The leaked TCP chunks did reach fusion …
    const nominated = revalidate.mock.calls[0]![0].map((id) => seeded.chunkKeyById.get(id));
    expect(nominated).toContain('net-tcp#0');
    // … and none survived the scoped re-read.
    expect(result.diagnostics.mode).toBe('hybrid');
    expect(result.hits).toEqual([]);
  });

  it('degrades to lexical, not to an error, after Knowledge is cleared mid-session', async () => {
    const local = await seedDataset(RETRIEVAL_EVAL_DATASET);
    await buildSemanticIndex(client);
    await dbClear(STORES.knowledgeVectors);
    const projectIds = [local.projectIdByKey.get('ml')!];
    const result = await searchKnowledgeHybrid('梯度下降', { projectIds }, 3, { client, gate: FIXTURE_GATE });
    expect(result.diagnostics.fallbackReason).toBe('semantic-index-empty');
    expect(result.hits).toEqual(await searchKnowledge('梯度下降', { projectIds }, 3));
    seeded = await seedDataset(RETRIEVAL_EVAL_DATASET);
    await buildSemanticIndex(client);
  });
});
