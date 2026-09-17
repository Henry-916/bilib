import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { dbClear, dbGet, dbGetAll, dbPut, STORES } from '../db';
import type { Source } from '../domain';
import type { Transcript } from '../transcript';
import { chunkEmbeddingHash, embeddingTextForChunk } from '../retrieval/embedding-profile';
import { buildSemanticIndex } from '../retrieval/semantic-index';
import { createFixtureEmbeddingClient, fixtureEmbed } from '@/eval/retrieval/fixture-embedding';
import {
  clearKnowledgeBase,
  deleteKnowledgeDocument,
  getKnowledgeChunkWithReferenceInScope,
  getKnowledgeHitsInScope,
  indexSourceTranscript,
  putKnowledgeVectors,
  readSemanticIndexInventory,
  recordSourceKnowledgeFailure,
  searchKnowledge,
  searchKnowledgeSemantic,
  type KnowledgeChunk,
  type KnowledgeVector,
} from './knowledge';
import { createProject, deleteProject } from './projects';
import { addVideoToProject, removeSourceFromProject } from './sources';

function transcript(vid: string, lines: string[]): Transcript {
  return {
    tid: 'bilibili',
    vid,
    lang: 'zh-CN',
    // Long cues force one chunk per line.
    cues: lines.map((content, idx) => ({ idx, fromMs: idx * 60_000, toMs: idx * 60_000 + 5_000, content: `${content} ${'。'.repeat(620)}` })),
    source: 'native',
    fetchedAt: 1,
  };
}

async function allVectors(): Promise<KnowledgeVector[]> {
  return dbGetAll<KnowledgeVector>(STORES.knowledgeVectors);
}

describe('semantic vectors in the Knowledge repository', () => {
  const client = createFixtureEmbeddingClient();
  let ml: { id: string };
  let ds: { id: string };
  let net: { id: string };
  let linear: Source;
  let dict: Source;
  let tcp: Source;

  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    ml = await createProject('ML');
    ds = await createProject('DS');
    net = await createProject('NET');
    linear = await addVideoToProject(ml.id, { video: { tid: 'bilibili', vid: 'BV1linear' }, title: '线性回归', url: 'https://www.bilibili.com/video/BV1linear' });
    // Shared Source: member of ML and DS.
    const dictInput = { video: { tid: 'bilibili' as const, vid: 'BV1dict' }, title: 'Python 字典', url: 'https://www.bilibili.com/video/BV1dict' };
    dict = await addVideoToProject(ml.id, dictInput);
    await addVideoToProject(ds.id, dictInput);
    tcp = await addVideoToProject(net.id, { video: { tid: 'bilibili', vid: 'BV1tcp' }, title: 'TCP', url: 'https://www.bilibili.com/video/BV1tcp' });

    await indexSourceTranscript(linear, transcript('BV1linear', ['梯度下降沿着梯度反方向更新参数，学习率决定步长', '特征标准化']));
    await indexSourceTranscript(dict, transcript('BV1dict', ['dict 底层是哈希表，哈希冲突用开放寻址解决']));
    await indexSourceTranscript(tcp, transcript('BV1tcp', ['TCP 三次握手建立连接']));
    await buildSemanticIndex(client);
  });

  it('stores one fresh vector per retrievable chunk, tied to its chunk identity and text', async () => {
    const vectors = await allVectors();
    expect(vectors).toHaveLength(4);
    const chunks = await dbGetAll<KnowledgeChunk>(STORES.knowledgeChunks);
    for (const chunk of chunks) {
      const vector = vectors.find((row) => row.id === chunk.id)!;
      expect(vector).toMatchObject({
        chunkId: chunk.id,
        documentId: chunk.documentId,
        sourceId: chunk.sourceId,
        profileKey: client.profileKey,
        contentHash: chunkEmbeddingHash(chunk),
      });
      expect(vector.vector).toBeInstanceOf(Float32Array);
    }
    const inventory = await readSemanticIndexInventory(client.profileKey);
    expect(inventory.items.map((item) => item.state)).toEqual(['fresh', 'fresh', 'fresh', 'fresh']);
  });

  it('semantic search follows Project scope, including a Shared Source, and builds trusted references', async () => {
    const query = fixtureEmbed('哈希表 冲突');
    const inMl = await searchKnowledgeSemantic(query, { projectIds: [ml.id] }, { profileKey: client.profileKey, limit: 10 });
    const inDs = await searchKnowledgeSemantic(query, { projectIds: [ds.id] }, { profileKey: client.profileKey, limit: 10 });
    const inNet = await searchKnowledgeSemantic(query, { projectIds: [net.id] }, { profileKey: client.profileKey, limit: 10 });

    expect(new Set(inMl.hits.map((hit) => hit.source.id))).toEqual(new Set([linear.id, dict.id]));
    expect(inDs.hits.map((hit) => hit.source.id)).toEqual([dict.id]);
    expect(inNet.hits.map((hit) => hit.source.id)).toEqual([tcp.id]);
    expect(inMl).toMatchObject({ candidates: 3, freshVectors: 3 });
    expect(inMl.hits[0]!.source.id).toBe(dict.id);

    // Same reference the scoped single-chunk read produces.
    const top = inDs.hits[0]!;
    const trusted = await getKnowledgeChunkWithReferenceInScope(top.chunk.id, { projectIds: [ds.id] });
    expect(top.reference).toEqual(trusted!.reference);
    expect(top.reference.projectId).toBe(ds.id);
    // Searching both Projects attributes the Shared Source to neither.
    const both = await searchKnowledgeSemantic(query, { projectIds: [ml.id, ds.id] }, { profileKey: client.profileKey, limit: 10 });
    expect(both.hits.find((hit) => hit.source.id === dict.id)!.reference).not.toHaveProperty('projectId');

    expect(await searchKnowledgeSemantic(query, { projectIds: [] }, { profileKey: client.profileKey, limit: 5 })).toEqual({ hits: [], candidates: 0, freshVectors: 0, freshChunkIds: new Set() });
    expect((await searchKnowledgeSemantic(query, { projectIds: ['missing'] }, { profileKey: client.profileKey, limit: 5 })).hits).toEqual([]);
  });

  it('a vector never grants scope: removing a membership hides the Shared Source there but keeps it elsewhere', async () => {
    await removeSourceFromProject(ml.id, dict.id);
    const query = fixtureEmbed('哈希表 冲突');
    const inMl = await searchKnowledgeSemantic(query, { projectIds: [ml.id] }, { profileKey: client.profileKey, limit: 10 });
    expect(inMl.hits.some((hit) => hit.source.id === dict.id)).toBe(false);
    const inDs = await searchKnowledgeSemantic(query, { projectIds: [ds.id] }, { profileKey: client.profileKey, limit: 10 });
    expect(inDs.hits.map((hit) => hit.source.id)).toEqual([dict.id]);
    // The Source is still a member of DS, so its vectors stay.
    expect((await allVectors()).filter((row) => row.sourceId === dict.id)).toHaveLength(1);

    // Last membership gone: Source, Knowledge and vectors are removed together.
    await removeSourceFromProject(ds.id, dict.id);
    expect((await allVectors()).filter((row) => row.sourceId === dict.id)).toEqual([]);
  });

  it('deleting a Project removes vectors of Sources it orphaned, not of shared ones', async () => {
    await deleteProject(net.id);
    expect((await allVectors()).some((row) => row.sourceId === tcp.id)).toBe(false);
    await deleteProject(ml.id);
    const remaining = await allVectors();
    expect(remaining.some((row) => row.sourceId === linear.id)).toBe(false);
    expect(remaining.filter((row) => row.sourceId === dict.id)).toHaveLength(1);
  });

  it('deleting a document or clearing Knowledge removes its vectors', async () => {
    await deleteKnowledgeDocument('doc_bilibili:BV1linear');
    expect((await allVectors()).some((row) => row.sourceId === linear.id)).toBe(false);
    await clearKnowledgeBase();
    expect(await allVectors()).toEqual([]);
  });

  it('re-indexing keeps vectors of unchanged chunks and drops vectors of changed or removed ones', async () => {
    const before = await allVectors();
    await indexSourceTranscript(linear, transcript('BV1linear', ['梯度下降沿着梯度反方向更新参数，学习率决定步长', '特征标准化']));
    expect(await allVectors()).toEqual(before);

    await indexSourceTranscript(linear, transcript('BV1linear', ['梯度下降沿着梯度反方向更新参数，学习率决定步长（修订）']));
    const after = await allVectors();
    expect(after.some((row) => row.id === 'doc_bilibili:BV1linear_chunk_0')).toBe(false);
    expect(after.some((row) => row.id === 'doc_bilibili:BV1linear_chunk_1')).toBe(false);
    const inventory = await readSemanticIndexInventory(client.profileKey);
    expect(inventory.items.filter((item) => item.chunk.sourceId === linear.id).map((item) => item.state)).toEqual(['missing']);
  });

  it('stale vectors (other profile, changed text, wrong dimensions) never rank', async () => {
    const query = fixtureEmbed('TCP 三次握手');
    const other = await searchKnowledgeSemantic(query, { projectIds: [net.id] }, { profileKey: 'fixture:other', limit: 5 });
    expect(other).toEqual({ hits: [], candidates: 1, freshVectors: 0, freshChunkIds: new Set() });
    expect((await readSemanticIndexInventory('fixture:other')).items.every((item) => item.state === 'stale')).toBe(true);

    const [vector] = (await allVectors()).filter((row) => row.sourceId === tcp.id);
    await dbPut(STORES.knowledgeVectors, { ...vector!, contentHash: 't1:outdated' });
    expect((await searchKnowledgeSemantic(query, { projectIds: [net.id] }, { profileKey: client.profileKey, limit: 5 })).freshVectors).toBe(0);

    await dbPut(STORES.knowledgeVectors, { ...vector!, vector: new Float32Array([1, 0]), dimensions: 2 });
    expect((await searchKnowledgeSemantic(query, { projectIds: [net.id] }, { profileKey: client.profileKey, limit: 5 })).freshVectors).toBe(0);
  });

  it('a failed document hides its chunks from semantic search even with fresh vectors', async () => {
    await recordSourceKnowledgeFailure(tcp, new Error('refresh failed'), 'v-next');
    // Indexed documents stay retrievable after a failed refresh …
    expect((await searchKnowledgeSemantic(fixtureEmbed('TCP'), { projectIds: [net.id] }, { profileKey: client.profileKey, limit: 5 })).hits).toHaveLength(1);
    // … a document marked failed does not.
    const document = await dbGet<Record<string, unknown>>(STORES.knowledgeDocuments, 'doc_bilibili:BV1tcp');
    await dbPut(STORES.knowledgeDocuments, { ...document!, id: 'doc_bilibili:BV1tcp', status: 'failed' });
    expect((await searchKnowledgeSemantic(fixtureEmbed('TCP'), { projectIds: [net.id] }, { profileKey: client.profileKey, limit: 5 })).hits).toEqual([]);
  });

  it('putKnowledgeVectors skips chunks that changed or disappeared while embedding', async () => {
    await clearKnowledgeBase();
    await indexSourceTranscript(tcp, transcript('BV1tcp', ['TCP 三次握手建立连接']));
    const [chunk] = await dbGetAll<KnowledgeChunk>(STORES.knowledgeChunks);
    const vector = fixtureEmbed(embeddingTextForChunk(chunk!));
    const written = await putKnowledgeVectors([
      { chunkId: chunk!.id, contentHash: 't1:not-the-current-text', profileKey: client.profileKey, vector },
      { chunkId: 'missing-chunk', contentHash: chunkEmbeddingHash(chunk!), profileKey: client.profileKey, vector },
      { chunkId: chunk!.id, contentHash: chunkEmbeddingHash(chunk!), profileKey: client.profileKey, vector },
    ]);
    expect(written).toBe(1);
    expect((await allVectors()).map((row) => row.id)).toEqual([chunk!.id]);
  });

  it('inventory reports orphaned vectors and getKnowledgeHitsInScope drops out-of-scope ids', async () => {
    await dbPut(STORES.knowledgeVectors, {
      id: 'ghost', chunkId: 'ghost', documentId: 'doc_ghost', sourceId: 'source:ghost', profileKey: client.profileKey,
      contentHash: 't1:x', dimensions: 2, vector: new Float32Array([1, 0]), updatedAt: 1,
    });
    expect((await readSemanticIndexInventory(client.profileKey)).orphanVectorIds).toEqual(['ghost']);

    // A row with a malformed identity field is absent from the index: stale, not missing or orphaned.
    const [tcpVector] = (await allVectors()).filter((row) => row.sourceId === tcp.id);
    await dbPut(STORES.knowledgeVectors, { ...tcpVector!, dimensions: 'many' });
    const inventory = await readSemanticIndexInventory(client.profileKey);
    expect(inventory.items.find((item) => item.chunk.id === tcpVector!.id)!.state).toBe('stale');
    expect(inventory.orphanVectorIds).toEqual(['ghost']);
    expect(inventory.vectorCount).toBe(5);

    const [tcpChunk] = (await dbGetAll<KnowledgeChunk>(STORES.knowledgeChunks)).filter((chunk) => chunk.sourceId === tcp.id);
    const hits = await getKnowledgeHitsInScope([tcpChunk!.id, 'ghost', tcpChunk!.id], { projectIds: [ml.id] });
    expect(hits.size).toBe(0);
    const inNet = await getKnowledgeHitsInScope([tcpChunk!.id], { projectIds: [net.id] });
    expect(inNet.get(tcpChunk!.id)!.reference).toEqual(
      (await getKnowledgeChunkWithReferenceInScope(tcpChunk!.id, { projectIds: [net.id] }))!.reference,
    );
  });

  it('lexical searchKnowledge is unaffected by the presence of vectors', async () => {
    const withVectors = await searchKnowledge('哈希 梯度 TCP', { projectIds: [ml.id, ds.id, net.id] }, 10);
    await dbClear(STORES.knowledgeVectors);
    const withoutVectors = await searchKnowledge('哈希 梯度 TCP', { projectIds: [ml.id, ds.id, net.id] }, 10);
    expect(withVectors).toEqual(withoutVectors);
  });
});
