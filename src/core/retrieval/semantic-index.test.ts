import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { dbClear, dbGetAll, dbPut, STORES } from '../db';
import type { Transcript } from '../transcript';
import { indexSourceTranscript, type KnowledgeVector } from '../repositories/knowledge';
import { createProject } from '../repositories/projects';
import { addVideoToProject } from '../repositories/sources';
import type { EmbeddingClient } from '@/llm/embeddings';
import { createFixtureEmbeddingClient, fixtureEmbed } from '@/eval/retrieval/fixture-embedding';
import {
  buildSemanticIndex,
  createSemanticIndexJobController,
  readSemanticIndexCounts,
  resolveSemanticIndexReadiness,
} from './semantic-index';

function transcript(vid: string, count: number): Transcript {
  return {
    tid: 'bilibili',
    vid,
    lang: 'zh-CN',
    cues: Array.from({ length: count }, (_, idx) => ({
      idx,
      fromMs: idx * 10_000,
      toMs: idx * 10_000 + 5_000,
      content: `第 ${idx} 段 ${vid} ${'。'.repeat(620)}`,
    })),
    source: 'native',
    fetchedAt: 1,
  };
}

/** Fixture client that fails on the n-th embed call and records every batch. */
function flakyClient(failOnCall: number | null, profileKey?: string) {
  const base = createFixtureEmbeddingClient(profileKey);
  let calls = 0;
  const batches: string[][] = [];
  const client: EmbeddingClient = {
    profileKey: base.profileKey,
    async embed(texts) {
      calls += 1;
      batches.push([...texts]);
      if (failOnCall !== null && calls === failOnCall) throw new Error('503 from embedding service');
      return texts.map(fixtureEmbed);
    },
  };
  return { client, batches };
}

describe('semantic index build', () => {
  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    const project = await createProject('P');
    const a = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1a' }, title: 'A', url: 'https://www.bilibili.com/video/BV1a' });
    const b = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1b' }, title: 'B', url: 'https://www.bilibili.com/video/BV1b' });
    await indexSourceTranscript(a, transcript('BV1a', 3));
    await indexSourceTranscript(b, transcript('BV1b', 2));
  });

  it('is idempotent: a second run reuses every fresh vector and embeds nothing', async () => {
    const first = flakyClient(null);
    const run1 = await buildSemanticIndex(first.client, { commitSize: 2 });
    expect(run1).toMatchObject({ total: 5, embedded: 5, reused: 0, skipped: 0, removedOrphans: 0 });
    expect(first.batches.map((batch) => batch.length)).toEqual([2, 2, 1]);

    const second = flakyClient(null);
    const run2 = await buildSemanticIndex(second.client, { commitSize: 2 });
    expect(run2).toMatchObject({ total: 0, embedded: 0, reused: 5 });
    expect(second.batches).toEqual([]);
    expect(await readSemanticIndexCounts(first.client.profileKey)).toEqual({ totalChunks: 5, fresh: 5, stale: 0, missing: 0, orphaned: 0 });
  });

  it('resumes after a failure: committed batches stay, the next run embeds only the rest', async () => {
    const failing = flakyClient(2);
    await expect(buildSemanticIndex(failing.client, { commitSize: 2 })).rejects.toThrow('503');
    expect(await readSemanticIndexCounts(failing.client.profileKey)).toMatchObject({ fresh: 2, missing: 3 });

    const resumed = flakyClient(null);
    const run = await buildSemanticIndex(resumed.client, { commitSize: 2 });
    expect(run).toMatchObject({ total: 3, embedded: 3, reused: 2 });
    expect(resumed.batches.flat()).toHaveLength(3);
    expect(await readSemanticIndexCounts(resumed.client.profileKey)).toMatchObject({ fresh: 5, missing: 0 });
  });

  it('a profile change (model/dimensions/endpoint) re-embeds everything and replaces stale vectors', async () => {
    await buildSemanticIndex(flakyClient(null).client);
    const changed = flakyClient(null, 'fixture:model-v2');
    expect(await readSemanticIndexCounts(changed.client.profileKey)).toMatchObject({ fresh: 0, stale: 5 });
    const run = await buildSemanticIndex(changed.client);
    expect(run).toMatchObject({ total: 5, embedded: 5, reused: 0 });
    const vectors = await dbGetAll<KnowledgeVector>(STORES.knowledgeVectors);
    expect(vectors).toHaveLength(5);
    expect(new Set(vectors.map((vector) => vector.profileKey))).toEqual(new Set(['fixture:model-v2']));
  });

  it('removes orphaned vectors and stops between batches when aborted', async () => {
    await dbPut(STORES.knowledgeVectors, {
      id: 'gone', chunkId: 'gone', documentId: 'doc_gone', sourceId: 'source:gone', profileKey: 'x',
      contentHash: 't1:x', dimensions: 1, vector: new Float32Array([1]), updatedAt: 1,
    });
    const controller = new AbortController();
    const { client } = flakyClient(null);
    const aborting: EmbeddingClient = {
      profileKey: client.profileKey,
      async embed(texts, signal) {
        const vectors = await client.embed(texts, signal);
        controller.abort(new DOMException('cancel', 'AbortError'));
        return vectors;
      },
    };
    await expect(buildSemanticIndex(aborting, { commitSize: 2, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    const counts = await readSemanticIndexCounts(client.profileKey);
    // The batch in flight when cancel arrived is not written; nothing after it runs.
    expect(counts).toMatchObject({ orphaned: 0, fresh: 0, missing: 5 });
  });

  it('resolves readiness independently of Knowledge readiness', () => {
    const counts = { totalChunks: 5, fresh: 5, stale: 0, missing: 0, orphaned: 0 };
    expect(resolveSemanticIndexReadiness({ hybridEnabled: false, configured: true, building: false, counts })).toBe('disabled');
    expect(resolveSemanticIndexReadiness({ hybridEnabled: true, configured: false, building: false, counts: null })).toBe('not-configured');
    expect(resolveSemanticIndexReadiness({ hybridEnabled: true, configured: true, building: true, counts })).toBe('building');
    expect(resolveSemanticIndexReadiness({ hybridEnabled: true, configured: true, building: false, counts: { ...counts, totalChunks: 0, fresh: 0 } })).toBe('empty');
    expect(resolveSemanticIndexReadiness({ hybridEnabled: true, configured: true, building: false, counts: { ...counts, fresh: 4, missing: 1 } })).toBe('partial');
    expect(resolveSemanticIndexReadiness({ hybridEnabled: true, configured: true, building: false, counts })).toBe('ready');
  });
});

describe('semantic index job controller', () => {
  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    const project = await createProject('P');
    const a = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1a' }, title: 'A', url: 'https://www.bilibili.com/video/BV1a' });
    await indexSourceTranscript(a, transcript('BV1a', 2));
  });

  it('runs one build at a time, reports progress, and records the result', async () => {
    const jobs = createSemanticIndexJobController();
    const { client, batches } = flakyClient(null);
    const started = jobs.start(client);
    expect(started).toMatchObject({ running: true, profileKey: client.profileKey });
    expect(jobs.start(client).running).toBe(true);
    await jobs.whenIdle();
    const state = jobs.getState();
    expect(state).toMatchObject({ running: false, lastResult: { embedded: 2, total: 2 } });
    expect(state.lastError).toBeUndefined();
    expect(batches.flat()).toHaveLength(2);
  });

  it('records a failure without throwing and can be retried', async () => {
    const jobs = createSemanticIndexJobController();
    jobs.start(flakyClient(1).client);
    await jobs.whenIdle();
    expect(jobs.getState()).toMatchObject({ running: false, lastError: '503 from embedding service', cancelled: false });
    jobs.start(flakyClient(null).client);
    await jobs.whenIdle();
    expect(jobs.getState()).toMatchObject({ running: false, lastResult: { embedded: 2 } });
  });

  it('cancel stops the run and marks it cancelled', async () => {
    const jobs = createSemanticIndexJobController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: EmbeddingClient = {
      profileKey: 'fixture:slow',
      async embed(texts) {
        await gate;
        return texts.map(fixtureEmbed);
      },
    };
    jobs.start(slow);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(jobs.cancel()).toBe(true);
    release();
    await jobs.whenIdle();
    expect(jobs.getState()).toMatchObject({ running: false, cancelled: true });
    expect(await readSemanticIndexCounts('fixture:slow')).toMatchObject({ fresh: 0 });
  });

  it('a Knowledge change during a run triggers one follow-up run that picks up new chunks', async () => {
    const jobs = createSemanticIndexJobController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const base = createFixtureEmbeddingClient();
    const slow: EmbeddingClient = {
      profileKey: base.profileKey,
      async embed(texts, signal) {
        await gate;
        return base.embed(texts, signal);
      },
    };
    jobs.start(slow);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const project = await createProject('Q');
    const c = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1c' }, title: 'C', url: 'https://www.bilibili.com/video/BV1c' });
    await indexSourceTranscript(c, transcript('BV1c', 1));
    jobs.start(slow, { rerunIfRunning: true });
    release();
    await jobs.whenIdle();
    expect(await readSemanticIndexCounts(base.profileKey)).toMatchObject({ totalChunks: 3, fresh: 3 });
  });

  it('shouldContinue is checked before every commit, including a queued follow-up run', async () => {
    const { client, batches } = flakyClient(null);
    let allowed = true;
    const shouldContinue = () => allowed;
    const stopped = await buildSemanticIndex(client, {
      commitSize: 1,
      shouldContinue: () => {
        const ok = allowed;
        allowed = false;
        return ok;
      },
    }).catch((error: unknown) => error);
    expect(stopped).toMatchObject({ name: 'SemanticIndexStoppedError' });
    expect(batches).toHaveLength(1);

    const jobs = createSemanticIndexJobController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow: EmbeddingClient = {
      profileKey: client.profileKey,
      async embed(texts, signal) {
        await gate;
        return client.embed(texts, signal);
      },
    };
    allowed = true;
    jobs.start(slow, { shouldContinue });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const project = await createProject('Q');
    const c = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1c' }, title: 'C', url: 'https://www.bilibili.com/video/BV1c' });
    await indexSourceTranscript(c, transcript('BV1c', 1));
    jobs.start(slow, { rerunIfRunning: true, shouldContinue });
    const before = batches.length;
    allowed = false;
    release();
    await jobs.whenIdle();
    // The first run was already past its only check; the follow-up never embeds.
    expect(batches.length).toBe(before + 1);
    expect(jobs.getState()).toMatchObject({ running: false, cancelled: true });
    expect(await readSemanticIndexCounts(client.profileKey)).toMatchObject({ missing: 1 });
  });
});
