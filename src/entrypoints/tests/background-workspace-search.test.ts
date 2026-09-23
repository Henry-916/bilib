import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSearchResult } from '@/core/messaging';
import type { Source } from '@/core/domain';
import type { Transcript } from '@/core/transcript';
import { dbClear, dbPut, STORES } from '@/core/db';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject, removeSourceFromProject } from '@/core/repositories/sources';
import { createConversation, deleteConversation, saveMessage } from '@/core/repositories/conversations';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import { getReferenceNavigationUrl } from '@/core/references';
import { WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT } from '@/core/repositories/workspace-search';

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
    await createConversation({ title: 'Alpha 笔记会话', projectIds: [projectA.id] });
    await createConversation({ title: 'Alpha 另一会话', projectIds: [projectB.id] });
    await handleMessage({ type: 'DELETE_PROJECT', projectId: projectA.id }, sender);

    const results = await search('alpha');
    expect(results.projects).toEqual([]);
    expect(results.sources).toEqual([]);
    const projectsByTitle = Object.fromEntries(
      results.conversations.map((c) => [c.title, c.projects.map((p) => p.id)]),
    );
    expect(projectsByTitle).toEqual({ 'Alpha 笔记会话': [], 'Alpha 另一会话': [projectB.id] });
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

  it('finds conversation when query matches message body only (P5.3)', async () => {
    const conv = await createConversation({ title: '日常学习闲聊', projectIds: [projectA.id] });
    await saveMessage({
      id: 'msg-body-hit-1',
      conversationId: conv.id,
      turnId: 'turn-1',
      role: 'user',
      content: '反向传播算法推导与梯度下降过程详解',
      status: 'complete',
      createdAt: 10,
    });

    const results = await search('反向传播');
    expect(results.conversations).toHaveLength(1);
    expect(results.conversations[0]).toMatchObject({
      id: conv.id,
      title: '日常学习闲聊',
      projects: [{ id: projectA.id, name: projectA.name }],
    });
    expect(results.conversations[0]?.snippet).toContain('反向传播');
  });

  it('finds conversation by title regardless of whether messages exist or match (P5.3)', async () => {
    const convWithNoMsg = await createConversation({ title: 'PyTorch 框架入门讨论', projectIds: [projectB.id] });
    const convWithUnrelatedMsg = await createConversation({ title: 'PyTorch 实战技巧' });
    await saveMessage({
      id: 'msg-unrelated',
      conversationId: convWithUnrelatedMsg.id,
      turnId: 'turn-2',
      role: 'assistant',
      content: '今天天气不错，我们来写一些代码。',
      status: 'complete',
      createdAt: 20,
    });

    const results = await search('pytorch');
    const ids = results.conversations.map((c) => c.id);
    expect(ids).toContain(convWithNoMsg.id);
    expect(ids).toContain(convWithUnrelatedMsg.id);
  });

  it('excludes deleted and soft-deleted conversations from message full-text search (P5.3)', async () => {
    const conv = await createConversation({ title: '待删除会话' });
    await saveMessage({
      id: 'msg-del-1',
      conversationId: conv.id,
      turnId: 'turn-del',
      role: 'user',
      content: 'deleted_secret_message_body_keyword',
      status: 'complete',
      createdAt: 30,
    });

    // Confirmed searchable before deletion
    expect((await search('deleted_secret_message_body_keyword')).conversations).toHaveLength(1);

    // Hard deletion deletes both conversation and messages
    await deleteConversation(conv.id);
    expect((await search('deleted_secret_message_body_keyword')).conversations).toHaveLength(0);

    // Soft-deleted row with message body directly in DB
    await dbPut(STORES.conversations, {
      id: 'soft-del-conv-1',
      title: '软删除会话',
      status: 'deleted',
      projectIds: [],
      createdAt: 40,
      updatedAt: 40,
    });
    await dbPut(STORES.messages, {
      id: 'soft-del-msg-1',
      conversationId: 'soft-del-conv-1',
      turnId: 't-soft',
      role: 'user',
      content: 'soft_deleted_body_token_unique',
      status: 'complete',
      createdAt: 40,
    });

    expect((await search('soft_deleted_body_token_unique')).conversations).toHaveLength(0);
  });

  it('enforces multi-term all semantics across title and message bodies (P5.3)', async () => {
    // Conv 1: term1 in title, term2 in message
    const conv1 = await createConversation({ title: 'Transformer 基础模型' });
    await saveMessage({
      id: 'msg-multi-1',
      conversationId: conv1.id,
      turnId: 't-1',
      role: 'assistant',
      content: '这里重点是自注意力机制的计算细节',
      status: 'complete',
      createdAt: 10,
    });

    // Conv 2: term1 in message 1, term2 in message 2
    const conv2 = await createConversation({ title: '自然语言处理' });
    await saveMessage({
      id: 'msg-multi-2a',
      conversationId: conv2.id,
      turnId: 't-2a',
      role: 'user',
      content: '请介绍 transformer 的历史背景',
      status: 'complete',
      createdAt: 20,
    });
    await saveMessage({
      id: 'msg-multi-2b',
      conversationId: conv2.id,
      turnId: 't-2b',
      role: 'assistant',
      content: '核心创新正是自注意力',
      status: 'complete',
      createdAt: 21,
    });

    // Conv 3: only term1 ('transformer')
    const conv3 = await createConversation({ title: 'Transformer 架构速览' });
    await saveMessage({
      id: 'msg-multi-3',
      conversationId: conv3.id,
      turnId: 't-3',
      role: 'user',
      content: '无相关机制',
      status: 'complete',
      createdAt: 30,
    });

    // Conv 4: only term2 ('自注意力')
    const conv4 = await createConversation({ title: 'RNN 与 CNN 对比' });
    await saveMessage({
      id: 'msg-multi-4',
      conversationId: conv4.id,
      turnId: 't-4',
      role: 'user',
      content: '这里只提到了自注意力',
      status: 'complete',
      createdAt: 40,
    });

    const multiResults = await search('transformer 自注意力');
    const matchedIds = multiResults.conversations.map((c) => c.id);
    expect(matchedIds).toContain(conv1.id);
    expect(matchedIds).toContain(conv2.id);
    expect(matchedIds).not.toContain(conv3.id);
    expect(matchedIds).not.toContain(conv4.id);
    expect(matchedIds).toHaveLength(2);
  });

  it('preserves non-conversation results without regression when conversations match (P5.3)', async () => {
    // Project A: 'Alpha 机器学习'
    // Source A: 'Alpha 线性回归'
    // Knowledge: 'alphaknow'
    const conv = await createConversation({ title: '机器学习随笔', projectIds: [projectA.id] });
    await saveMessage({
      id: 'msg-alpha-1',
      conversationId: conv.id,
      turnId: 't-alpha',
      role: 'user',
      content: '机器学习与线性回归的差异',
      status: 'complete',
      createdAt: 10,
    });

    const results = await search('alpha');
    // Projects, sources, knowledge behavior unchanged
    expect(results.projects.map((p) => p.id)).toEqual([projectA.id]);
    expect(results.sources.map((s) => s.id)).toEqual([sourceA.id]);
    expect(results.sources[0]?.projects).toEqual([{ id: projectA.id, name: projectA.name }]);
    // 'alpha' query in knowledge doesn't match 'alphaknow' directly unless indexed
    const kResults = await search('alphaknow');
    expect(kResults.knowledge).toHaveLength(1);
    expect(kResults.knowledge[0]?.sourceId).toBe(sourceA.id);
    expect(kResults.knowledge[0]?.reference.projectId).toBe(projectA.id);

    // Multi-category hit with '线性回归': matches source A AND conversation msg body
    const regressionResults = await search('线性回归');
    expect(regressionResults.sources.map((s) => s.id)).toEqual([sourceA.id]);
    expect(regressionResults.conversations.map((c) => c.id)).toEqual([conv.id]);
  });

  it('bounds message scanning to the recent N active conversations limit (P5.3)', async () => {
    expect(WORKSPACE_SEARCH_CONVERSATION_SCAN_LIMIT).toBe(50);

    // Create 55 conversations with ascending updatedAt
    // The top 50 recent are timestamps 1005..1054
    // The 5 oldest are timestamps 1000..1004
    for (let i = 0; i < 55; i++) {
      const isRecent = i >= 5; // index 5..54 (50 conversations)
      await dbPut(STORES.conversations, {
        id: `scan-bound-conv-${i}`,
        title: `会话序号 ${i}`,
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: [],
        status: 'active',
        createdAt: 1000 + i,
        updatedAt: 1000 + i,
      });
      await dbPut(STORES.messages, {
        id: `scan-bound-msg-${i}`,
        conversationId: `scan-bound-conv-${i}`,
        turnId: `t-${i}`,
        role: 'user',
        content: isRecent ? 'recent_scan_token_unique' : 'old_scan_token_unique',
        status: 'complete',
        createdAt: 1000 + i,
      });
    }

    // Message body search finds the recent 50 (capped by limitPerKind=20 in return)
    const recentResults = await search('recent_scan_token_unique');
    expect(recentResults.conversations.length).toBeGreaterThan(0);
    expect(recentResults.conversations.every((c) => c.snippet?.includes('recent_scan_token_unique'))).toBe(true);

    // Old conversation beyond the top 50 scan window is NOT found by message body
    const oldMsgResults = await search('old_scan_token_unique');
    expect(oldMsgResults.conversations).toHaveLength(0);

    // BUT an old conversation beyond the top 50 IS found if its TITLE matches
    await dbPut(STORES.conversations, {
      id: 'scan-bound-old-title-conv',
      title: 'old_title_search_token_unique',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: [],
      status: 'active',
      createdAt: 500,
      updatedAt: 500,
    });
    const oldTitleResults = await search('old_title_search_token_unique');
    expect(oldTitleResults.conversations).toHaveLength(1);
    expect(oldTitleResults.conversations[0]?.id).toBe('scan-bound-old-title-conv');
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
