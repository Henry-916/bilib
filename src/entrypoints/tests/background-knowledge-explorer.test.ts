import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectKnowledgeItem,
  ProjectKnowledgeSearchResult,
  SourceKnowledgeChunksResult,
} from '@/core/messaging';
import type { Source } from '@/core/domain';
import type { Transcript } from '@/core/transcript';
import { dbClear, dbPut, STORES } from '@/core/db';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject } from '@/core/repositories/sources';
import { indexSourceTranscript } from '@/core/repositories/knowledge';
import { getReferenceNavigationUrl } from '@/core/references';

vi.mock('@/asr/session', () => ({
  start: vi.fn(),
  stop: vi.fn(),
  hasRun: vi.fn(),
  handleSlice: vi.fn(),
  handleMediaEvent: vi.fn(),
}));
vi.mock('@/capture', () => ({
  capture: vi.fn(),
  recordSniffedPayload: vi.fn(),
  clearSniffedPayloads: vi.fn(),
}));
vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const { handleMessage, resetImportOperationsForTesting, resetAutoIndexStateForTesting } = await import(
  '../background'
);

const extensionId = 'test-vsub-agent';
const sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/workspace.html`,
} as chrome.runtime.MessageSender;

function transcript(vid: string, lines: Array<[number, string]>): Transcript {
  return {
    tid: 'bilibili',
    vid,
    lang: 'zh-CN',
    // Long enough per cue to force one chunk per cue (target 600 chars).
    cues: lines.map(([fromMs, content], idx) => ({
      idx,
      fromMs,
      toMs: fromMs + 5000,
      content: `${content} ${'填充'.repeat(320)}`,
    })),
    source: 'native',
    fetchedAt: 1,
  };
}

async function search(projectId: string, query: string): Promise<ProjectKnowledgeSearchResult> {
  return (await handleMessage({ type: 'SEARCH_PROJECT_KNOWLEDGE', projectId, query }, sender)) as ProjectKnowledgeSearchResult;
}

async function chunks(projectId: string, sourceId: string): Promise<SourceKnowledgeChunksResult> {
  return (await handleMessage({ type: 'GET_SOURCE_KNOWLEDGE_CHUNKS', projectId, sourceId }, sender)) as SourceKnowledgeChunksResult;
}

function hitSources(result: ProjectKnowledgeSearchResult): string[] {
  if (!result.ok) throw new Error(result.error);
  return [...new Set(result.hits.map((hit) => hit.sourceId))].sort();
}

function allContent(items: ProjectKnowledgeItem[]): string {
  return items.map((item) => item.content).join('\n');
}

describe('Project Knowledge Explorer: scoped search and Source browsing', () => {
  let projectA: { id: string };
  let projectB: { id: string };
  let sourceA: Source;
  let sourceB: Source;
  let shared: Source;

  beforeEach(async () => {
    vi.restoreAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    vi.stubGlobal('chrome', {
      runtime: { id: extensionId },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
    });

    projectA = await createProject('Project A');
    projectB = await createProject('Project B');
    sourceA = await addVideoToProject(projectA.id, {
      video: { tid: 'bilibili', vid: 'BV1alpha' },
      title: 'Alpha course P1',
      url: 'https://www.bilibili.com/video/BV1alpha?p=1',
    });
    sourceB = await addVideoToProject(projectB.id, {
      video: { tid: 'bilibili', vid: 'BV1bravo' },
      title: 'Bravo course',
      url: 'https://www.bilibili.com/video/BV1bravo',
    });
    const sharedInput = {
      video: { tid: 'bilibili' as const, vid: 'BV1shared_2' },
      title: 'Shared course P2',
      url: 'https://www.bilibili.com/video/BV1shared?p=2',
    };
    shared = await addVideoToProject(projectA.id, sharedInput);
    await addVideoToProject(projectB.id, sharedInput);

    await indexSourceTranscript(sourceA, transcript('BV1alpha', [[0, 'common alphaonly 第一段'], [65_000, 'common alphaonly 第二段']]));
    await indexSourceTranscript(sourceB, transcript('BV1bravo', [[1_000, 'common bravoonly']]));
    await indexSourceTranscript(shared, transcript('BV1shared_2', [[125_500, 'common sharedonly']]));
  });

  it('Project A search sees only A + Shared, Project B only B + Shared', async () => {
    expect(hitSources(await search(projectA.id, 'common'))).toEqual([sourceA.id, shared.id].sort());
    expect(hitSources(await search(projectB.id, 'common'))).toEqual([sourceB.id, shared.id].sort());

    const aBravo = await search(projectA.id, 'bravoonly');
    expect(aBravo).toMatchObject({ ok: true, hits: [] });
    const bAlpha = await search(projectB.id, 'alphaonly');
    expect(bAlpha).toMatchObject({ ok: true, hits: [] });

    const aHits = await search(projectA.id, 'common');
    if (!aHits.ok) throw new Error(aHits.error);
    expect(allContent(aHits.hits)).not.toContain('bravoonly');
    // References come from the repository and carry the searched Project.
    for (const hit of aHits.hits) {
      expect(hit.reference).toMatchObject({ sourceId: hit.sourceId, chunkId: hit.chunkId, projectId: projectA.id });
    }
  });

  it('Source browsing is scoped: A reads A and Shared in chunk order, never Source B, and a foreign id looks like a missing one', async () => {
    const own = await chunks(projectA.id, sourceA.id);
    if (!own.ok) throw new Error(own.error);
    expect(own.chunks.map((chunk) => chunk.chunkIndex)).toEqual([0, 1]);
    expect(own.chunks.map((chunk) => chunk.fromMs)).toEqual([0, 65_000]);

    expect((await chunks(projectA.id, shared.id)).ok).toBe(true);

    const foreign = await chunks(projectA.id, sourceB.id);
    const missing = await chunks(projectA.id, 'source:video:bilibili:BV1doesnotexist');
    expect(foreign).toEqual(missing);
    expect(foreign).toMatchObject({ ok: false, reason: 'not-found' });
    expect(JSON.stringify(foreign)).not.toContain('bravoonly');

    expect((await chunks(projectB.id, sourceB.id)).ok).toBe(true);
  });

  it('removing Shared from A hides it from A search and browsing while B is unaffected', async () => {
    const removed = await handleMessage(
      { type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: projectA.id, sourceId: shared.id },
      sender,
    );
    expect(removed).toEqual({ ok: true });

    expect(hitSources(await search(projectA.id, 'common'))).toEqual([sourceA.id]);
    expect(await search(projectA.id, 'sharedonly')).toMatchObject({ ok: true, hits: [] });
    expect(await chunks(projectA.id, shared.id)).toMatchObject({ ok: false, reason: 'not-found' });

    expect(hitSources(await search(projectB.id, 'sharedonly'))).toEqual([shared.id]);
    const bShared = await chunks(projectB.id, shared.id);
    expect(bShared.ok).toBe(true);
    if (bShared.ok) expect(allContent(bShared.chunks)).toContain('sharedonly');
  });

  it('a deleted Project reads nothing, and Shared stays readable from B', async () => {
    await handleMessage({ type: 'DELETE_PROJECT', projectId: projectA.id }, sender);
    expect(await search(projectA.id, 'common')).toMatchObject({ ok: true, hits: [] });
    expect(await chunks(projectA.id, sourceA.id)).toMatchObject({ ok: false, reason: 'not-found' });
    expect(await chunks(projectA.id, shared.id)).toMatchObject({ ok: false, reason: 'not-found' });
    expect(hitSources(await search(projectB.id, 'common'))).toEqual([sourceB.id, shared.id].sort());
  });

  it('stale memberships never grant access: a ghost Project row, a non-canonical row, and a row for a deleted Project', async () => {
    // Membership for a Project that does not exist.
    await dbPut(STORES.projectSources, {
      id: `ghost-project:${sourceB.id}`,
      projectId: 'ghost-project',
      sourceId: sourceB.id,
      addedAt: 1,
    });
    expect(await search('ghost-project', 'bravoonly')).toMatchObject({ ok: true, hits: [] });
    expect(await chunks('ghost-project', sourceB.id)).toMatchObject({ ok: false, reason: 'not-found' });

    // A malformed row claiming Source B for Project A (no addedAt, wrong id shape).
    await dbPut(STORES.projectSources, {
      id: `forged-${sourceB.id}`,
      projectId: projectA.id,
      sourceId: sourceB.id,
    });
    expect(await search(projectA.id, 'bravoonly')).toMatchObject({ ok: true, hits: [] });
    expect(await chunks(projectA.id, sourceB.id)).toMatchObject({ ok: false, reason: 'not-found' });
  });

  it('orphan and corrupt Knowledge rows never leak through search or browsing', async () => {
    const docB = `doc_bilibili:BV1bravo`;
    const keyA = 'bilibili:BV1alpha';
    // A chunk claiming Source A but belonging to Source B's document.
    await dbPut(STORES.knowledgeChunks, {
      id: 'forged-cross-document',
      documentId: docB,
      sourceId: sourceA.id,
      videoKey: keyA,
      videoTitle: 'forged',
      chunkIndex: 9,
      content: 'common crossleak',
      fromMs: 0,
      toMs: 1,
      cueIndices: [0],
    });
    // A chunk whose document does not exist.
    await dbPut(STORES.knowledgeChunks, {
      id: 'orphan-chunk',
      documentId: 'doc_missing',
      sourceId: sourceA.id,
      videoKey: keyA,
      videoTitle: 'orphan',
      chunkIndex: 10,
      content: 'common orphanleak',
      fromMs: 0,
      toMs: 1,
      cueIndices: [0],
    });
    // A chunk under A's document but with the wrong video identity.
    await dbPut(STORES.knowledgeChunks, {
      id: 'wrong-identity',
      documentId: `doc_${keyA}`,
      sourceId: sourceA.id,
      videoKey: 'bilibili:BV1bravo',
      videoTitle: 'wrong',
      chunkIndex: 11,
      content: 'common identityleak',
      fromMs: 0,
      toMs: 1,
      cueIndices: [0],
    });
    // A malformed chunk row.
    await dbPut(STORES.knowledgeChunks, { id: 'malformed', sourceId: sourceA.id, content: 'common malformedleak' });

    for (const query of ['crossleak', 'orphanleak', 'identityleak', 'malformedleak']) {
      expect(await search(projectA.id, query)).toMatchObject({ ok: true, hits: [] });
    }
    const aChunks = await chunks(projectA.id, sourceA.id);
    if (!aChunks.ok) throw new Error(aChunks.error);
    expect(aChunks.chunks.map((chunk) => chunk.chunkId).sort()).toEqual(
      [`doc_${keyA}_chunk_0`, `doc_${keyA}_chunk_1`].sort(),
    );
    expect(allContent(aChunks.chunks)).not.toMatch(/leak/);

    // A failed document hides its chunks too.
    await dbPut(STORES.knowledgeDocuments, {
      id: `doc_${keyA}`,
      sourceId: sourceA.id,
      videoKey: keyA,
      title: 'Alpha course P1',
      cuesCount: 2,
      chunksCount: 2,
      createdAt: 1,
      updatedAt: 2,
      status: 'failed',
      errorMessage: 'broken',
    });
    expect(await search(projectA.id, 'alphaonly')).toMatchObject({ ok: true, hits: [] });
    expect(await chunks(projectA.id, sourceA.id)).toMatchObject({ ok: true, chunks: [] });
  });

  it('search and browse references open the original Bilibili part at the chunk timestamp', async () => {
    const found = await search(projectA.id, 'sharedonly');
    if (!found.ok) throw new Error(found.error);
    expect(found.hits).toHaveLength(1);
    expect(getReferenceNavigationUrl(found.hits[0]!.reference)).toBe(
      'https://www.bilibili.com/video/BV1shared?p=2&t=125',
    );

    const browsed = await chunks(projectA.id, sourceA.id);
    if (!browsed.ok) throw new Error(browsed.error);
    expect(browsed.chunks.map((chunk) => getReferenceNavigationUrl(chunk.reference))).toEqual([
      'https://www.bilibili.com/video/BV1alpha?p=1&t=0',
      'https://www.bilibili.com/video/BV1alpha?p=1&t=65',
    ]);
  });

  it('rejects non-extension senders and malformed requests', async () => {
    const pageSender = { id: extensionId, url: 'https://www.bilibili.com/video/BV1alpha' } as chrome.runtime.MessageSender;
    await expect(
      handleMessage({ type: 'SEARCH_PROJECT_KNOWLEDGE', projectId: projectA.id, query: 'common' }, pageSender),
    ).rejects.toThrow('Unauthorized sender');
    await expect(
      handleMessage({ type: 'GET_SOURCE_KNOWLEDGE_CHUNKS', projectId: projectA.id, sourceId: sourceA.id }, pageSender),
    ).rejects.toThrow('Unauthorized sender');
    expect(await search('', 'common')).toMatchObject({ ok: false, reason: 'invalid-request' });
    expect(await chunks(projectA.id, '')).toMatchObject({ ok: false, reason: 'invalid-request' });
    expect(await search(projectA.id, '   ')).toMatchObject({ ok: true, hits: [] });
  });
});
