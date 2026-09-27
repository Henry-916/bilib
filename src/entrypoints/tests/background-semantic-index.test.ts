import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  DEFAULT_SETTINGS,
  type EmbeddingTestResult,
  type ProjectKnowledgeSearchResult,
  type ProjectSourceKnowledgeStatusResult,
  type SemanticIndexRebuildResult,
  type SemanticIndexStatusResult,
  type Settings,
  type WorkspaceSearchResult,
} from '@/core/messaging';
import type { Source } from '@/core/domain';
import type { Transcript } from '@/core/transcript';
import { dbClear, dbGetAll, STORES } from '@/core/db';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject } from '@/core/repositories/sources';
import { indexSourceTranscript, searchKnowledge } from '@/core/repositories/knowledge';
import { EMBEDDING_TEST_TEXT } from '@/core/retrieval/semantic-index-service';
import { fixtureEmbed } from '@/eval/retrieval/fixture-embedding';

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

const { handleMessage, semanticIndex, resetImportOperationsForTesting, resetAutoIndexStateForTesting } = await import(
  '../background'
);

const extensionId = 'test-vsub-agent';
const sender = { id: extensionId, url: `chrome-extension://${extensionId}/options.html` } as chrome.runtime.MessageSender;
const pageSender = { id: extensionId, url: 'https://www.bilibili.com/' } as chrome.runtime.MessageSender;

const hybridKnowledgeBase: Settings['knowledgeBase'] = {
  autoIndex: false,
  retrievalMode: 'hybrid',
  embedding: {
    baseURL: 'https://embed.example.test/v1',
    apiKey: 'sk-embed',
    model: 'fixture-embedding',
    dimensions: 0,
    batchSize: 4,
    minSimilarity: 0.26,
  },
};

function transcript(vid: string, lines: string[]): Transcript {
  return {
    tid: 'bilibili',
    vid,
    lang: 'zh-CN',
    cues: lines.map((content, idx) => ({ idx, fromMs: idx * 60_000, toMs: idx * 60_000 + 5_000, content: `${content} ${'。'.repeat(620)}` })),
    source: 'native',
    fetchedAt: 1,
  };
}

type EmbeddingBody = { model: string; input: string[] };

describe('background semantic index lifecycle', () => {
  let stored: Settings & { schemaVersion: number };
  let fetchMock: Mock<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;
  let embeddingBodies: EmbeddingBody[];
  let failEmbeddings: boolean;
  let project: { id: string };
  let other: { id: string };
  let source: Source;

  const send = async <T>(message: Parameters<typeof handleMessage>[0], from = sender) => (await handleMessage(message, from)) as T;
  const useSettings = (knowledgeBase: Settings['knowledgeBase']) => {
    stored = { ...DEFAULT_SETTINGS, knowledgeBase, schemaVersion: 2 };
  };

  beforeEach(async () => {
    vi.restoreAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    semanticIndex.resetForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    useSettings(DEFAULT_SETTINGS.knowledgeBase);
    vi.stubGlobal('chrome', {
      runtime: { id: extensionId },
      storage: {
        local: {
          get: vi.fn(async () => ({ settings: stored })),
          set: vi.fn(async () => undefined),
          remove: vi.fn(async () => undefined),
        },
      },
    });
    embeddingBodies = [];
    failEmbeddings = false;
    fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(url).endsWith('/embeddings')) throw new Error(`unexpected fetch ${String(url)}`);
      const body = JSON.parse(String(init!.body)) as EmbeddingBody;
      embeddingBodies.push(body);
      if (failEmbeddings) return new Response('upstream down', { status: 503 });
      return new Response(
        JSON.stringify({ data: body.input.map((text, index) => ({ index, embedding: Array.from(fixtureEmbed(text)) })) }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    project = await createProject('机器学习');
    other = await createProject('计算机网络');
    source = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1ml' }, title: '过拟合与正则化', url: 'https://www.bilibili.com/video/BV1ml' });
    const tcp = await addVideoToProject(other.id, { video: { tid: 'bilibili', vid: 'BV1tcp' }, title: 'TCP', url: 'https://www.bilibili.com/video/BV1tcp' });
    await indexSourceTranscript(source, transcript('BV1ml', ['L2 正则化在损失函数里加上权重平方和的惩罚项', '模型在训练集上表现很好却在没见过的数据上很差，这叫过拟合']));
    await indexSourceTranscript(tcp, transcript('BV1tcp', ['TCP 三次握手：SYN、SYN-ACK、ACK']));
  });

  afterEach(async () => {
    semanticIndex.resetForTesting();
    await semanticIndex.whenIdle();
  });

  it('with the default lexical settings nothing is embedded and rebuild is refused', async () => {
    const status = await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' });
    expect(status).toMatchObject({ ok: true, status: { mode: 'lexical', configured: false, readiness: 'disabled', counts: null } });
    expect(await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' })).toMatchObject({ ok: false, reason: 'hybrid-disabled' });
    useSettings({ ...hybridKnowledgeBase, embedding: { ...hybridKnowledgeBase.embedding!, model: '' } });
    expect(await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' })).toMatchObject({ ok: false, reason: 'not-configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rebuild embeds every retrievable chunk once, then reuses them; status becomes ready', async () => {
    useSettings(hybridKnowledgeBase);
    const before = await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' });
    expect(before).toMatchObject({ ok: true, status: { readiness: 'partial', counts: { totalChunks: 3, fresh: 0, missing: 3 } } });

    expect(await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' })).toMatchObject({ ok: true });
    await semanticIndex.whenIdle();
    const after = await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' });
    expect(after).toMatchObject({ ok: true, status: { readiness: 'ready', counts: { totalChunks: 3, fresh: 3 }, job: { running: false, lastResult: { embedded: 3 } } } });
    expect(embeddingBodies.flatMap((body) => body.input).join('\n')).toContain('惩罚项');
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer sk-embed' });

    const calls = fetchMock.mock.calls.length;
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('a failed build leaves Knowledge readiness untouched and reports the error for retry', async () => {
    useSettings(hybridKnowledgeBase);
    failEmbeddings = true;
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    const status = await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' });
    expect(status).toMatchObject({ ok: true, status: { readiness: 'partial', counts: { fresh: 0 }, job: { lastError: expect.stringContaining('HTTP 503') } } });

    const knowledge = await send<ProjectSourceKnowledgeStatusResult>({ type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', projectId: project.id });
    expect(knowledge).toMatchObject({ ok: true, summary: { total: 1, ready: 1, failed: 0 } });

    failEmbeddings = false;
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    expect(await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' })).toMatchObject({ ok: true, status: { readiness: 'ready' } });
  });

  it('connection test embeds only the fixed probe sentence', async () => {
    const result = await send<EmbeddingTestResult>({ type: 'TEST_EMBEDDING', embedding: hybridKnowledgeBase.embedding! });
    expect(result).toMatchObject({ ok: true, dimensions: fixtureEmbed('x').length });
    expect(embeddingBodies).toEqual([{ model: 'fixture-embedding', input: [EMBEDDING_TEST_TEXT], encoding_format: 'float' }]);

    failEmbeddings = true;
    expect(await send<EmbeddingTestResult>({ type: 'TEST_EMBEDDING', embedding: hybridKnowledgeBase.embedding! })).toMatchObject({ ok: false, error: expect.stringContaining('503') });
    expect(await send<EmbeddingTestResult>({ type: 'TEST_EMBEDDING', embedding: { ...hybridKnowledgeBase.embedding!, baseURL: 'ftp://x' } })).toMatchObject({ ok: false });
  });

  it('semantic index requests are restricted to extension pages', async () => {
    for (const message of [
      { type: 'TEST_EMBEDDING', embedding: hybridKnowledgeBase.embedding! },
      { type: 'GET_SEMANTIC_INDEX_STATUS' },
      { type: 'REBUILD_SEMANTIC_INDEX' },
      { type: 'CANCEL_SEMANTIC_INDEX_REBUILD' },
    ] as const) {
      await expect(handleMessage(message, pageSender)).rejects.toThrow(/Unauthorized sender/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clearing Knowledge stops the build and removes every vector', async () => {
    useSettings(hybridKnowledgeBase);
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    expect(await dbGetAll(STORES.knowledgeVectors)).toHaveLength(3);
    expect(await send({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' })).toEqual({ ok: true });
    expect(await dbGetAll(STORES.knowledgeVectors)).toEqual([]);
    expect(await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' })).toMatchObject({ ok: true, status: { readiness: 'empty', counts: { totalChunks: 0 } } });

    await indexSourceTranscript(source, transcript('BV1ml', ['过拟合']));
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    expect(await send({ type: 'CLEAR_STORAGE_DATA', target: 'all' })).toEqual({ ok: true });
    expect(await dbGetAll(STORES.knowledgeVectors)).toEqual([]);
  });

  it('Workspace explorer and unified search stay lexical with Hybrid enabled (P9A / P9B)', async () => {
    useSettings(hybridKnowledgeBase);
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    fetchMock.mockClear();

    // A synonym query Hybrid would answer: the explorer must return the lexical result.
    const explorer = await send<ProjectKnowledgeSearchResult>({ type: 'SEARCH_PROJECT_KNOWLEDGE', projectId: project.id, query: 'regularisation penalty' });
    const lexical = await searchKnowledge('regularisation penalty', { projectIds: [project.id] }, 20);
    if (!explorer.ok) throw new Error(explorer.error);
    expect(explorer.hits.map((hit) => hit.chunkId)).toEqual(lexical.map((hit) => hit.chunk.id));

    const workspace = await send<WorkspaceSearchResult>({ type: 'SEARCH_WORKSPACE', query: '三次握手' });
    if (!workspace.ok) throw new Error(workspace.error);
    expect(workspace.knowledge.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('switching back to lexical mid-build sends no further Knowledge text', async () => {
    const extra = await addVideoToProject(project.id, { video: { tid: 'bilibili', vid: 'BV1long' }, title: '长视频', url: 'https://www.bilibili.com/video/BV1long' });
    await indexSourceTranscript(extra, transcript('BV1long', Array.from({ length: 40 }, (_, i) => `第 ${i} 段`)));
    useSettings(hybridKnowledgeBase);
    const embed = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      // The user saves keyword search while the first commit is in flight.
      useSettings({ ...hybridKnowledgeBase, retrievalMode: 'lexical' });
      return embed(url, init);
    });

    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await semanticIndex.whenIdle();
    // One commit (32 chunks in requests of 4) finished; the other 11 chunks never left.
    expect(embeddingBodies.flatMap((body) => body.input)).toHaveLength(32);
    const status = await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' });
    expect(status).toMatchObject({ ok: true, status: { readiness: 'disabled', job: { running: false, cancelled: true } } });
  });

  it('saved settings that no longer allow the running build cancel it immediately', async () => {
    useSettings(hybridKnowledgeBase);
    let release!: () => void;
    const embed = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return embed(url, init);
    });
    await send<SemanticIndexRebuildResult>({ type: 'REBUILD_SEMANTIC_INDEX' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    // A different endpoint: the running job's profile is no longer the saved one.
    useSettings({ ...hybridKnowledgeBase, embedding: { ...hybridKnowledgeBase.embedding!, baseURL: 'https://other.example.test/v1' } });
    await semanticIndex.reconcileWithSettings();
    release();
    await semanticIndex.whenIdle();
    expect((await send<SemanticIndexStatusResult>({ type: 'GET_SEMANTIC_INDEX_STATUS' }))).toMatchObject({
      ok: true,
      status: { job: { running: false, cancelled: true } },
    });
    expect(await dbGetAll(STORES.knowledgeVectors)).toEqual([]);
  });

  it('incremental refresh after Knowledge indexing runs only with Hybrid enabled', async () => {
    vi.useFakeTimers();
    try {
      semanticIndex.scheduleRefresh();
      await vi.runAllTimersAsync();
      await semanticIndex.whenIdle();
      expect(fetchMock).not.toHaveBeenCalled();

      useSettings(hybridKnowledgeBase);
      semanticIndex.scheduleRefresh();
      semanticIndex.scheduleRefresh();
      await vi.runAllTimersAsync();
    } finally {
      vi.useRealTimers();
    }
    await semanticIndex.whenIdle();
    expect(await dbGetAll(STORES.knowledgeVectors)).toHaveLength(3);
  });
});
