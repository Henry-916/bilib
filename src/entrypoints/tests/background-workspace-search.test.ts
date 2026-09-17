import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSearchResult } from '@/core/messaging';
import type { Source } from '@/core/domain';
import type { Transcript } from '@/core/transcript';
import { dbClear, dbPut, STORES } from '@/core/db';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject, removeSourceFromProject } from '@/core/repositories/sources';
import { createConversation, deleteConversation } from '@/core/repositories/conversations';
import * as knowledgeRepo from '@/core/repositories/knowledge';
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

function transcript(vid: string, content: string, fromMs = 0): Transcript {
  return {
    tid: 'bilibili',
    vid,
    lang: 'zh-CN',
    cues: [{ idx: 0, fromMs, toMs: fromMs + 5000, content }],
    source: 'native',
    fetchedAt: 1,
  };
}

async function search(query: string) {
  const reply = (await handleMessage({ type: 'SEARCH_WORKSPACE', query }, sender)) as WorkspaceSearchResult;
  if (!reply.ok) throw new Error(reply.error);
  return reply;
}

describe('SEARCH_WORKSPACE', () => {
  let projectA: { id: string; name: string };
  let projectB: { id: string; name: string };
  let sourceA: Source;
  let sourceB: Source;
  let shared: Source;

  beforeEach(async () => {
    vi.restoreAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    vi.stubGlobal('crypto', globalThis.crypto);
    vi.stubGlobal('chrome', {
      runtime: { id: extensionId },
      storage: { local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) } },
    });

    projectA = await createProject({ name: 'Alpha 机器学习', description: '监督学习 roadmap' });
    projectB = await createProject({ name: 'Bravo 前端' });
    sourceA = await addVideoToProject(projectA.id, {
      video: { tid: 'bilibili', vid: 'BV1alpha' },
      title: 'Alpha 线性回归',
      url: 'https://www.bilibili.com/video/BV1alpha?p=1',
    });
    sourceB = await addVideoToProject(projectB.id, {
      video: { tid: 'bilibili', vid: 'BV1bravo' },
      title: 'Bravo React 入门',
      url: 'https://www.bilibili.com/video/BV1bravo',
    });
    const sharedInput = {
      video: { tid: 'bilibili' as const, vid: 'BV1shared_2' },
      title: 'Shared 数学基础 P2',
      url: 'https://www.bilibili.com/video/BV1shared?p=2',
    };
    shared = await addVideoToProject(projectA.id, sharedInput);
    await addVideoToProject(projectB.id, sharedInput);

    await knowledgeRepo.indexSourceTranscript(sourceA, transcript('BV1alpha', 'gradient alphaknow'));
    await knowledgeRepo.indexSourceTranscript(sourceB, transcript('BV1bravo', 'gradient bravoknow'));
    await knowledgeRepo.indexSourceTranscript(shared, transcript('BV1shared_2', 'gradient sharedknow', 125_500));
  });

  it('finds Projects by name/description, Sources by title/video id, Conversations by title, and Knowledge', async () => {
    await createConversation({ title: 'Alpha 复习讨论', projectIds: [projectA.id] });
    await createConversation({ title: '无关会话' });

    expect((await search('alpha')).projects.map((p) => p.id)).toEqual([projectA.id]);
    expect((await search('roadmap')).projects.map((p) => p.id)).toEqual([projectA.id]);
    expect((await search('线性回归')).sources.map((s) => s.id)).toEqual([sourceA.id]);
    expect((await search('bv1bravo')).sources.map((s) => s.id)).toEqual([sourceB.id]);

    const conv = await search('复习');
    expect(conv.conversations).toHaveLength(1);
    expect(conv.conversations[0]).toMatchObject({ title: 'Alpha 复习讨论', projects: [{ id: projectA.id, name: projectA.name }] });

    const knowledge = await search('alphaknow');
    expect(knowledge.knowledge.map((k) => k.sourceId)).toEqual([sourceA.id]);
    expect(knowledge.knowledge[0]).toMatchObject({ projects: [{ id: projectA.id }], sourceTitle: 'Alpha 线性回归' });
    expect(knowledge.knowledge[0]!.reference).toMatchObject({ sourceId: sourceA.id, projectId: projectA.id });

    // Multi-term queries require every term; empty queries return nothing.
    expect((await search('alpha bravo')).projects).toEqual([]);
    expect(await search('   ')).toMatchObject({ projects: [], sources: [], conversations: [], knowledge: [] });
  });

  it('a shared Source appears once with all its Projects; its Knowledge appears once and is not attributed to one Project', async () => {
    const results = await search('shared');
    expect(results.sources).toHaveLength(1);
    expect(results.sources[0]!.projects.map((p) => p.id).sort()).toEqual([projectA.id, projectB.id].sort());

    const knowledge = await search('sharedknow');
    expect(knowledge.knowledge).toHaveLength(1);
    expect(knowledge.knowledge[0]!.projects.map((p) => p.id).sort()).toEqual([projectA.id, projectB.id].sort());
    expect(knowledge.knowledge[0]!.reference.projectId).toBeUndefined();
  });

  it('removing one membership keeps the shared Source with an updated Project list; removing the last hides it and its Knowledge', async () => {
    await removeSourceFromProject(projectA.id, shared.id);
    let results = await search('shared');
    expect(results.sources).toHaveLength(1);
    expect(results.sources[0]!.projects.map((p) => p.id)).toEqual([projectB.id]);
    let knowledge = await search('sharedknow');
    expect(knowledge.knowledge[0]!.projects.map((p) => p.id)).toEqual([projectB.id]);
    expect(knowledge.knowledge[0]!.reference.projectId).toBe(projectB.id);

    await removeSourceFromProject(projectB.id, shared.id);
    results = await search('shared');
    expect(results.sources).toEqual([]);
    knowledge = await search('sharedknow');
    expect(knowledge.knowledge).toEqual([]);
  });

  it('a deleted Project leaks nothing: not listed, its only Sources and Knowledge disappear, conversations drop it from scope', async () => {
    await createConversation({ title: 'Alpha 笔记会话', projectIds: [projectA.id, projectB.id] });
    await handleMessage({ type: 'DELETE_PROJECT', projectId: projectA.id }, sender);

    const results = await search('alpha');
    expect(results.projects).toEqual([]);
    expect(results.sources).toEqual([]);
    expect(results.conversations[0]!.projects.map((p) => p.id)).toEqual([projectB.id]);
    expect((await search('alphaknow')).knowledge).toEqual([]);
    // Shared survives through B.
    expect((await search('shared')).sources[0]!.projects.map((p) => p.id)).toEqual([projectB.id]);
  });

  it('dangling memberships, orphan Sources, corrupt Knowledge and deleted conversations never surface', async () => {
    // An orphan Source whose only membership points at a missing Project, with its own Knowledge rows.
    const orphan: Source = {
      id: 'source:video:bilibili:BV1orphan',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1orphan',
      title: 'Orphan leaksource',
      url: 'https://www.bilibili.com/video/BV1orphan',
      video: { tid: 'bilibili', vid: 'BV1orphan' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, orphan);
    await dbPut(STORES.projectSources, { id: `ghost:${orphan.id}`, projectId: 'ghost', sourceId: orphan.id, addedAt: 1 });
    // A forged, non-canonical membership row claiming the orphan for Project A.
    await dbPut(STORES.projectSources, { id: 'forged', projectId: projectA.id, sourceId: orphan.id });
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_bilibili:BV1orphan', sourceId: orphan.id, videoKey: 'bilibili:BV1orphan', title: 'Orphan',
      cuesCount: 1, chunksCount: 1, createdAt: 1, updatedAt: 1, status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'doc_bilibili:BV1orphan_chunk_0', documentId: 'doc_bilibili:BV1orphan', sourceId: orphan.id,
      videoKey: 'bilibili:BV1orphan', videoTitle: 'Orphan', chunkIndex: 0, content: 'orphanleak', fromMs: 0, toMs: 1, cueIndices: [0],
    });
    // A chunk claiming Source A under Source B's document.
    await dbPut(STORES.knowledgeChunks, {
      id: 'forged-chunk', documentId: 'doc_bilibili:BV1bravo', sourceId: sourceA.id, videoKey: 'bilibili:BV1alpha',
      videoTitle: 'forged', chunkIndex: 5, content: 'corruptleak', fromMs: 0, toMs: 1, cueIndices: [0],
    });
    // A malformed Project row and a deleted conversation.
    await dbPut(STORES.projects, { id: 'broken-project', description: 'leakproject' });
    const gone = await createConversation({ title: 'leakconversation' });
    await deleteConversation(gone.id);
    await dbPut(STORES.conversations, {
      id: 'soft-deleted', title: 'leakconversation soft', status: 'deleted', projectIds: [], createdAt: 1, updatedAt: 1,
    });

    expect((await search('leaksource')).sources).toEqual([]);
    expect((await search('orphanleak')).knowledge).toEqual([]);
    expect((await search('corruptleak')).knowledge).toEqual([]);
    expect((await search('leakproject')).projects).toEqual([]);
    expect((await search('leakconversation')).conversations).toEqual([]);
  });

  it('Knowledge is intersected with the newest memberships, even when they change during the query', async () => {
    const original = knowledgeRepo.searchKnowledge;
    vi.spyOn(knowledgeRepo, 'searchKnowledge').mockImplementation(async (...args) => {
      const hits = await original(...args);
      // The membership disappears after retrieval but before the response is built.
      await removeSourceFromProject(projectA.id, sourceA.id);
      return hits;
    });
    const results = await search('alphaknow');
    expect(results.knowledge).toEqual([]);
  });

  it('Knowledge results carry trusted references that open the Bilibili part at the timestamp', async () => {
    const results = await search('sharedknow');
    expect(getReferenceNavigationUrl(results.knowledge[0]!.reference)).toBe(
      'https://www.bilibili.com/video/BV1shared?p=2&t=125',
    );
  });

  it('rejects non-extension senders and malformed queries', async () => {
    await expect(
      handleMessage(
        { type: 'SEARCH_WORKSPACE', query: 'alpha' },
        { id: extensionId, url: 'https://www.bilibili.com/' } as chrome.runtime.MessageSender,
      ),
    ).rejects.toThrow('Unauthorized sender');
    expect(
      await handleMessage({ type: 'SEARCH_WORKSPACE', query: 42 as unknown as string }, sender),
    ).toMatchObject({ ok: false, reason: 'invalid-request' });
  });
});
