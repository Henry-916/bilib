import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ImportJobListResult,
  ImportJobMutationResult,
  ProjectSourceImportJob,
} from '@/core/messaging';
import { dbClear, STORES } from '@/core/db';
import { IMPORT_JOBS_STORAGE_KEY, resetImportJobStorageQueueForTesting } from '@/core/import-jobs';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject } from '@/core/repositories/sources';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import { getKnowledgeDocument } from '@/core/repositories/knowledge';
import { saveTranscriptToDB } from '@/core/repositories/transcripts';
import type { Source } from '@/core/domain';
import * as bilibiliAdapter from '@/capture/adapters/bilibili';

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

const background = await import('../background');
const { handleMessage, importJobs, resetImportOperationsForTesting, resetAutoIndexStateForTesting } = background;

const extensionId = 'test-vsub-agent';
const sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/sidepanel.html`,
} as chrome.runtime.MessageSender;

let storage: Record<string, unknown>;

type MetaImpl = (url: string, signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof bilibiliAdapter.fetchMeta>>>;

function meta(title: string, withSubtitles = true) {
  return {
    aid: 1,
    cid: 2,
    title,
    page: 1,
    subtitles: withSubtitles ? [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: `//example.com/${title}.json` }] : [],
    needLogin: false,
  };
}

function mockBilibili(impl: MetaImpl) {
  const fetchMeta = vi
    .spyOn(bilibiliAdapter, 'fetchMeta')
    .mockImplementation(async (url, options) =>
      impl(url, options instanceof AbortSignal ? options : options?.signal),
    );
  vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockImplementation(async (sub) => [
    { idx: 0, fromMs: 0, toMs: 1000, content: `内容 ${sub.subtitle_url}` },
  ]);
  return fetchMeta;
}

async function addParts(projectId: string, count: number): Promise<Source[]> {
  const sources: Source[] = [];
  for (let p = 1; p <= count; p += 1) {
    sources.push(
      await addVideoToProject(projectId, {
        video: { tid: 'bilibili', vid: p === 1 ? 'BV1course' : `BV1course_${p}` },
        title: `Course P${p}`,
        url: `https://www.bilibili.com/video/BV1course?p=${p}`,
      }),
    );
  }
  return sources;
}

async function start(projectId: string, sourceIds: string[]) {
  return (await handleMessage(
    { type: 'START_PROJECT_SOURCE_IMPORT_JOB', projectId, sourceIds },
    sender,
  )) as ImportJobMutationResult;
}

async function jobs(filter: { projectId?: string; jobId?: string } = {}) {
  const reply = (await handleMessage({ type: 'GET_PROJECT_SOURCE_IMPORT_JOBS', ...filter }, sender)) as ImportJobListResult;
  if (!reply.ok) throw new Error(reply.error);
  return reply.jobs;
}

function storedJobs(): ProjectSourceImportJob[] {
  return (storage[IMPORT_JOBS_STORAGE_KEY] as ProjectSourceImportJob[] | undefined) ?? [];
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('Durable project source import jobs', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    resetImportJobStorageQueueForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    storage = {};
    vi.stubGlobal('chrome', {
      runtime: { id: extensionId },
      storage: {
        local: {
          get: vi.fn(async (key?: string | string[] | null) => {
            if (typeof key === 'string') return key in storage ? { [key]: structuredClone(storage[key]) } : {};
            return structuredClone(storage);
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(storage, structuredClone(items));
          }),
          remove: vi.fn(async () => undefined),
        },
      },
    });
  });

  it('runs items sequentially in the worker, persists per-item results, and a failure does not roll back successes', async () => {
    const project = await createProject('Course');
    const [p1, p2, p3] = await addParts(project.id, 3);
    const fetchMeta = mockBilibili(async (url) => meta(url, !url.endsWith('p=2')));

    const started = await start(project.id, [p1!.id, p2!.id, p3!.id]);
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(storedJobs()[0]).toMatchObject({ id: started.job.id, projectId: project.id });

    await importJobs.waitForJob(started.job.id);
    expect(fetchMeta.mock.calls.map(([url]) => url)).toEqual([
      'https://www.bilibili.com/video/BV1course?p=1',
      'https://www.bilibili.com/video/BV1course?p=2',
      'https://www.bilibili.com/video/BV1course?p=3',
    ]);

    const [job] = await jobs({ projectId: project.id });
    expect(job).toMatchObject({ status: 'partial' });
    expect(job!.items.map((item) => item.status)).toEqual(['indexed', 'failed', 'indexed']);
    expect(job!.items[1]).toMatchObject({ reason: 'no-subtitles' });
    expect(await getKnowledgeDocument('doc_bilibili:BV1course')).toMatchObject({ status: 'indexed' });
    expect(await getKnowledgeDocument('doc_bilibili:BV1course_3')).toMatchObject({ status: 'indexed' });
    // Durable: the stored record is what a reopened UI reads.
    expect(storedJobs()[0]).toEqual(job);
  });

  it('retry re-runs only failed items and never repeats indexed ones', async () => {
    const project = await createProject('Retry');
    const [p1, p2, p3] = await addParts(project.id, 3);
    let p2HasSubtitles = false;
    const fetchMeta = mockBilibili(async (url) => meta(url, !url.endsWith('p=2') || p2HasSubtitles));

    const started = await start(project.id, [p1!.id, p2!.id, p3!.id]);
    if (!started.ok) throw new Error(started.error);
    await importJobs.waitForJob(started.job.id);
    fetchMeta.mockClear();

    p2HasSubtitles = true;
    const retried = (await handleMessage(
      { type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId: started.job.id },
      sender,
    )) as ImportJobMutationResult;
    expect(retried).toMatchObject({ ok: true });
    if (!retried.ok) return;
    expect(retried.job.items.map((item) => item.status)).toEqual(['indexed', 'pending', 'indexed']);
    await importJobs.waitForJob(started.job.id);

    expect(fetchMeta.mock.calls.map(([url]) => url)).toEqual(['https://www.bilibili.com/video/BV1course?p=2']);
    const [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'completed' });
    expect(job!.items.every((item) => item.status === 'indexed')).toBe(true);
  });

  function storedP1Transcript(content: string) {
    return {
      tid: 'bilibili' as const,
      vid: 'BV1course',
      lang: 'zh-CN',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content }],
      source: 'native' as const,
      fetchedAt: 1,
    };
  }

  it('retry forces the reindex of an item whose refresh failed over a still-indexed document, instead of hitting already-indexed', async () => {
    const project = await createProject('Refresh');
    const [p1] = await addParts(project.id, 1);
    const stored = storedP1Transcript('已保存的字幕');
    await saveTranscriptToDB(stored);
    await knowledgeRepo.indexSourceTranscript(p1!, stored);
    const version = knowledgeRepo.computeTranscriptVersion(stored);
    const fetchMeta = mockBilibili(async (url) => meta(url));

    // First run: the version check misses once and the index write fails, so
    // the old indexed document is kept with a failure at the same version.
    vi.spyOn(knowledgeRepo, 'getKnowledgeDocument').mockResolvedValueOnce(null);
    const indexSpy = vi
      .spyOn(knowledgeRepo, 'indexSourceTranscript')
      .mockRejectedValueOnce(new Error('index write failed'));

    const started = await start(project.id, [p1!.id]);
    if (!started.ok) throw new Error(started.error);
    await importJobs.waitForJob(started.job.id);
    let [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'partial' });
    expect(job!.items[0]).toMatchObject({ status: 'failed', reason: 'index-failure' });
    expect(await getKnowledgeDocument('doc_bilibili:BV1course')).toMatchObject({
      status: 'indexed',
      transcriptVersion: version,
      errorMessage: 'index write failed',
    });

    indexSpy.mockClear();
    const retried = (await handleMessage(
      { type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId: started.job.id },
      sender,
    )) as ImportJobMutationResult;
    expect(retried.ok).toBe(true);
    await importJobs.waitForJob(started.job.id);

    // A real rebuild ran (not the already-indexed dedupe) and cleared the failure.
    expect(indexSpy).toHaveBeenCalledTimes(1);
    [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'completed' });
    expect(job!.items[0]!.status).toBe('indexed');
    const doc = await getKnowledgeDocument('doc_bilibili:BV1course');
    expect(doc).toMatchObject({ status: 'indexed', transcriptVersion: version });
    expect(doc?.errorMessage).toBeUndefined();
    expect(fetchMeta).not.toHaveBeenCalled();
  });

  it('a plain start does not force: an already-current Source is skipped without reindexing', async () => {
    const project = await createProject('Current');
    const [p1] = await addParts(project.id, 1);
    const stored = storedP1Transcript('最新字幕');
    await saveTranscriptToDB(stored);
    await knowledgeRepo.indexSourceTranscript(p1!, stored);
    const indexSpy = vi.spyOn(knowledgeRepo, 'indexSourceTranscript');

    const started = await start(project.id, [p1!.id]);
    if (!started.ok) throw new Error(started.error);
    await importJobs.waitForJob(started.job.id);
    const [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'completed' });
    expect(job!.items[0]!.status).toBe('skipped');
    expect(indexSpy).not.toHaveBeenCalled();
  });

  it('cancel aborts the current operation, keeps completed items, and cancels items that never started', async () => {
    const project = await createProject('Cancel');
    const [p1, p2, p3] = await addParts(project.id, 3);
    const p2Entered = deferred();
    let p2Aborted = false;
    const fetchMeta = mockBilibili(async (url, signal) => {
      if (!url.endsWith('p=2')) return meta(url);
      p2Entered.resolve();
      await new Promise<void>((_, reject) => {
        signal?.addEventListener('abort', () => {
          p2Aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
      return meta(url);
    });

    const started = await start(project.id, [p1!.id, p2!.id, p3!.id]);
    if (!started.ok) throw new Error(started.error);
    await p2Entered.promise;

    const running = (await jobs({ jobId: started.job.id }))[0]!;
    expect(running.status).toBe('running');
    expect(running.items.map((item) => item.status)).toEqual(['indexed', 'running', 'pending']);

    const cancelled = (await handleMessage(
      { type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB', jobId: started.job.id },
      sender,
    )) as ImportJobMutationResult;
    expect(cancelled.ok).toBe(true);
    await importJobs.waitForJob(started.job.id);

    expect(p2Aborted).toBe(true);
    expect(fetchMeta.mock.calls.some(([url]) => url.endsWith('p=3'))).toBe(false);
    const [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'cancelled' });
    expect(job!.items.map((item) => item.status)).toEqual(['indexed', 'cancelled', 'cancelled']);
    expect(await getKnowledgeDocument('doc_bilibili:BV1course')).toMatchObject({ status: 'indexed' });
  });

  it('a worker restart leaves no permanent running job: it is reconciled to interrupted and can resume the unfinished items', async () => {
    const project = await createProject('Restart');
    const [p1, p2, p3] = await addParts(project.id, 3);
    const stale: ProjectSourceImportJob = {
      id: 'job-from-dead-worker',
      projectId: project.id,
      status: 'running',
      currentIndex: 1,
      items: [
        { sourceId: p1!.id, title: 'Course P1', status: 'indexed' },
        { sourceId: p2!.id, title: 'Course P2', status: 'running' },
        { sourceId: p3!.id, title: 'Course P3', status: 'pending' },
      ],
      createdAt: 1,
      updatedAt: 2,
    };
    storage[IMPORT_JOBS_STORAGE_KEY] = [stale];

    // The worker's startup path reconciles before any UI asks.
    (background.default as unknown as () => void)();
    await vi.waitFor(() => expect(storedJobs()[0]?.status).toBe('interrupted'));
    expect(storedJobs()[0]!.items.map((item) => item.status)).toEqual(['indexed', 'pending', 'pending']);
    expect(storedJobs()[0]!.items[1]).toMatchObject({ reason: 'interrupted' });

    const fetchMeta = mockBilibili(async (url) => meta(url));
    const retried = (await handleMessage(
      { type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId: stale.id },
      sender,
    )) as ImportJobMutationResult;
    expect(retried.ok).toBe(true);
    await importJobs.waitForJob(stale.id);
    expect(fetchMeta.mock.calls.map(([url]) => url)).toEqual([
      'https://www.bilibili.com/video/BV1course?p=2',
      'https://www.bilibili.com/video/BV1course?p=3',
    ]);
    expect((await jobs({ jobId: stale.id }))[0]).toMatchObject({ status: 'completed' });
  });

  it('a read in a fresh worker (no startup hook) also settles a stale queued job', async () => {
    const project = await createProject('Queued');
    const [p1] = await addParts(project.id, 1);
    storage[IMPORT_JOBS_STORAGE_KEY] = [
      {
        id: 'queued-orphan',
        projectId: project.id,
        status: 'queued',
        currentIndex: 0,
        items: [{ sourceId: p1!.id, title: 'Course P1', status: 'pending' }],
        createdAt: 1,
        updatedAt: 1,
      } satisfies ProjectSourceImportJob,
    ];
    expect((await jobs())[0]).toMatchObject({ status: 'interrupted' });
    expect(storedJobs()[0]).toMatchObject({ status: 'interrupted' });
  });

  it('project deletion during a job fails the remaining items safely and writes no Knowledge', async () => {
    const project = await createProject('Doomed');
    const [p1, p2] = await addParts(project.id, 2);
    const p1Entered = deferred();
    const releaseP1 = deferred();
    mockBilibili(async (url) => {
      if (url.endsWith('p=1')) {
        p1Entered.resolve();
        await releaseP1.promise;
      }
      return meta(url);
    });

    const started = await start(project.id, [p1!.id, p2!.id]);
    if (!started.ok) throw new Error(started.error);
    await p1Entered.promise;
    await handleMessage({ type: 'DELETE_PROJECT', projectId: project.id }, sender);
    releaseP1.resolve();
    await importJobs.waitForJob(started.job.id);

    const [job] = await jobs({ jobId: started.job.id });
    expect(job).toMatchObject({ status: 'partial' });
    expect(job!.items.map((item) => item.status)).toEqual(['failed', 'failed']);
    expect(job!.items[0]!.reason).toMatch(/membership-revoked|project-not-found/);
    expect(job!.items[1]!.reason).toMatch(/membership-revoked|project-not-found/);
    expect(await getKnowledgeDocument('doc_bilibili:BV1course')).toBeNull();
    expect(await getKnowledgeDocument('doc_bilibili:BV1course_2')).toBeNull();
  });

  it('allows one active job per project and rejects foreign senders', async () => {
    const project = await createProject('Single');
    const [p1, p2] = await addParts(project.id, 2);
    const gate = deferred();
    mockBilibili(async (url) => {
      await gate.promise;
      return meta(url);
    });

    const first = await start(project.id, [p1!.id]);
    expect(first.ok).toBe(true);
    const second = await start(project.id, [p2!.id]);
    expect(second).toMatchObject({ ok: false, reason: 'job-already-running' });
    if (first.ok && !second.ok) expect(second.job?.id).toBe(first.job.id);

    await expect(
      handleMessage(
        { type: 'START_PROJECT_SOURCE_IMPORT_JOB', projectId: project.id, sourceIds: [p2!.id] },
        { id: extensionId, url: 'https://www.bilibili.com/video/BV1course' } as chrome.runtime.MessageSender,
      ),
    ).rejects.toThrow('Unauthorized sender');

    expect(await start(project.id, ['not-a-member'])).toMatchObject({ ok: false, reason: 'invalid-request' });
    expect(await start('missing', [p1!.id])).toMatchObject({ ok: false, reason: 'project-not-found' });

    gate.resolve();
    if (first.ok) await importJobs.waitForJob(first.job.id);
  });
});
