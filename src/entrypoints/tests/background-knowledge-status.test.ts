import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSourceKnowledgeStatusResult, SourceKnowledgeStatus } from '@/core/messaging';
import type { Transcript } from '@/core/transcript';
import { dbClear, STORES } from '@/core/db';
import { createProject } from '@/core/repositories/projects';
import { addVideoToProject, removeSourceFromProject } from '@/core/repositories/sources';
import { saveTranscriptToDB } from '@/core/repositories/transcripts';
import {
  computeTranscriptVersion,
  getKnowledgeDocument,
  indexSourceTranscript,
  recordSourceKnowledgeFailure,
} from '@/core/repositories/knowledge';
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

const { handleMessage, resetImportOperationsForTesting, resetAutoIndexStateForTesting } = await import(
  '../background'
);

const extensionId = 'test-vsub-agent';
const sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/workspace.html`,
} as chrome.runtime.MessageSender;

function transcript(tid: 'bilibili' | 'youtube', vid: string, text = '内容'): Transcript {
  return {
    tid,
    vid,
    lang: 'zh-CN',
    cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: text }],
    source: 'native',
    fetchedAt: 1,
  };
}

async function status(projectId: string): Promise<ProjectSourceKnowledgeStatusResult> {
  return (await handleMessage(
    { type: 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', projectId },
    sender,
  )) as ProjectSourceKnowledgeStatusResult;
}

function byId(result: ProjectSourceKnowledgeStatusResult): Record<string, SourceKnowledgeStatus> {
  if (!result.ok) throw new Error(result.error);
  return Object.fromEntries(result.sources.map((s) => [s.sourceId, s]));
}

describe('GET_PROJECT_SOURCE_KNOWLEDGE_STATUS', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
    const storage: Record<string, unknown> = {};
    vi.stubGlobal('chrome', {
      runtime: { id: extensionId },
      storage: {
        local: {
          get: vi.fn(async (key?: string | string[] | null) => {
            if (typeof key === 'string') return { [key]: storage[key] };
            return { ...storage };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => Object.assign(storage, items)),
          remove: vi.fn(async () => undefined),
        },
      },
    });
  });

  it('distinguishes pending, missing content, ready and failed from durable records, with a consistent summary', async () => {
    const project = await createProject('Course');
    const biliPending = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'BV1pending' },
      title: 'P pending',
      url: 'https://www.bilibili.com/video/BV1pending',
    });
    const ytNoContent = await addVideoToProject(project.id, {
      video: { tid: 'youtube', vid: 'yt-none' },
      title: 'No content',
      url: 'https://www.youtube.com/watch?v=yt-none',
    });
    const ytWithTranscript = await addVideoToProject(project.id, {
      video: { tid: 'youtube', vid: 'yt-transcript' },
      title: 'Has transcript',
      url: 'https://www.youtube.com/watch?v=yt-transcript',
    });
    await saveTranscriptToDB(transcript('youtube', 'yt-transcript'));
    const ready = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'BV1ready' },
      title: 'Ready',
      url: 'https://www.bilibili.com/video/BV1ready',
    });
    await indexSourceTranscript(ready, transcript('bilibili', 'BV1ready', 'ready content'));
    const failed = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'BV1failed' },
      title: 'Failed',
      url: 'https://www.bilibili.com/video/BV1failed',
    });
    await recordSourceKnowledgeFailure(failed, new Error('index quota exceeded'));

    const result = await status(project.id);
    const rows = byId(result);
    expect(rows[biliPending.id]).toMatchObject({ readiness: 'pending', canFetchTranscript: true, chunksCount: 0 });
    expect(rows[ytNoContent.id]).toMatchObject({ readiness: 'needs-source-content', canFetchTranscript: false });
    expect(rows[ytWithTranscript.id]).toMatchObject({ readiness: 'pending', hasOriginalTranscript: true });
    expect(rows[ready.id]).toMatchObject({ readiness: 'ready', projectCount: 1 });
    expect(rows[ready.id]!.chunksCount).toBeGreaterThan(0);
    expect(rows[failed.id]).toMatchObject({ readiness: 'failed', error: 'index quota exceeded' });

    if (!result.ok) throw new Error('unreachable');
    expect(result.summary).toEqual({ total: 5, ready: 1, indexing: 0, pending: 3, failed: 1 });
    const counted = result.sources.filter((s) => s.readiness === 'ready').length;
    expect(counted).toBe(result.summary.ready);
  });

  it('failed -> retry through IMPORT_PROJECT_SOURCE -> ready, and reads stay identical after a worker restart', async () => {
    const project = await createProject('Retry');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'youtube', vid: 'yt-retry' },
      title: 'Retry me',
      url: 'https://www.youtube.com/watch?v=yt-retry',
    });
    await recordSourceKnowledgeFailure(source, new Error('first attempt failed'));
    await saveTranscriptToDB(transcript('youtube', 'yt-retry', 'retry content'));
    expect(byId(await status(project.id))[source.id]?.readiness).toBe('failed');

    const reply = (await handleMessage(
      { type: 'IMPORT_PROJECT_SOURCE', operationId: 'retry-1', projectId: project.id, sourceId: source.id },
      sender,
    )) as { ok: boolean; status?: string };
    expect(reply).toMatchObject({ ok: true, status: 'indexed' });

    const afterRetry = byId(await status(project.id))[source.id];
    expect(afterRetry).toMatchObject({ readiness: 'ready' });
    expect(afterRetry?.error).toBeUndefined();

    // Simulated service-worker restart: all in-memory registries are gone.
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    expect(byId(await status(project.id))[source.id]).toEqual(afterRetry);
  });

  it('indexed document + refresh error at the same transcript version: only a forced import really rebuilds and clears the failure', async () => {
    const project = await createProject('Rebuild');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'youtube', vid: 'yt-rebuild' },
      title: 'Rebuild me',
      url: 'https://www.youtube.com/watch?v=yt-rebuild',
    });
    const stored = transcript('youtube', 'yt-rebuild', 'rebuild content');
    await saveTranscriptToDB(stored);
    await indexSourceTranscript(source, stored);
    const version = computeTranscriptVersion(stored);
    await recordSourceKnowledgeFailure(source, new Error('refresh failed'), version);

    const before = await getKnowledgeDocument('doc_youtube:yt-rebuild');
    expect(before).toMatchObject({ status: 'indexed', transcriptVersion: version, errorMessage: 'refresh failed' });
    expect(byId(await status(project.id))[source.id]).toMatchObject({ readiness: 'ready', error: 'refresh failed' });

    // Root cause: without force the version dedupe answers already-indexed and nothing changes.
    const unforced = (await handleMessage(
      { type: 'IMPORT_PROJECT_SOURCE', operationId: 'rebuild-unforced', projectId: project.id, sourceId: source.id },
      sender,
    )) as { ok: boolean; status?: string };
    expect(unforced).toMatchObject({ ok: true, status: 'already-indexed' });
    expect((await getKnowledgeDocument('doc_youtube:yt-rebuild'))?.errorMessage).toBe('refresh failed');

    const forced = (await handleMessage(
      { type: 'IMPORT_PROJECT_SOURCE', operationId: 'rebuild-forced', projectId: project.id, sourceId: source.id, force: true },
      sender,
    )) as { ok: boolean; status?: string };
    expect(forced).toMatchObject({ ok: true, status: 'indexed' });

    const after = await getKnowledgeDocument('doc_youtube:yt-rebuild');
    expect(after).toMatchObject({ status: 'indexed', transcriptVersion: version });
    expect(after?.errorMessage).toBeUndefined();
    const row = byId(await status(project.id))[source.id];
    expect(row).toMatchObject({ readiness: 'ready' });
    expect(row?.error).toBeUndefined();
  });

  it('a non-Bilibili Source without a stored transcript fails the retry with a clear reason and writes no Knowledge', async () => {
    const project = await createProject('Generic');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'youtube', vid: 'yt-empty' },
      title: 'Empty',
      url: 'https://www.youtube.com/watch?v=yt-empty',
    });
    const reply = (await handleMessage(
      { type: 'IMPORT_PROJECT_SOURCE', operationId: 'retry-empty', projectId: project.id, sourceId: source.id },
      sender,
    )) as { ok: boolean; reason?: string };
    expect(reply).toMatchObject({ ok: false, reason: 'unsupported' });
    expect(byId(await status(project.id))[source.id]?.readiness).toBe('needs-source-content');
  });

  it('reports indexing while an import for the Source is in flight, then the durable result', async () => {
    const project = await createProject('In flight');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'BV1flight' },
      title: 'Flight',
      url: 'https://www.bilibili.com/video/BV1flight',
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async () => {
      await gate;
      return {
        aid: 1,
        cid: 2,
        title: 'Flight',
        page: 1,
        subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/s.json' }],
        needLogin: false,
      };
    });
    vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockResolvedValue([
      { idx: 0, fromMs: 0, toMs: 1000, content: '飞行中' },
    ]);

    const pending = handleMessage(
      { type: 'IMPORT_PROJECT_SOURCE', operationId: 'flight', projectId: project.id, sourceId: source.id },
      sender,
    );
    const during = await status(project.id);
    expect(byId(during)[source.id]?.readiness).toBe('indexing');
    if (!during.ok) throw new Error('unreachable');
    expect(during.summary.indexing).toBe(1);

    release();
    await pending;
    expect(byId(await status(project.id))[source.id]?.readiness).toBe('ready');
  });

  it('a shared Source reports its membership count and stays ready in the other Project after removal from one', async () => {
    const a = await createProject('A');
    const b = await createProject('B');
    const input = {
      video: { tid: 'bilibili' as const, vid: 'BV1shared' },
      title: 'Shared',
      url: 'https://www.bilibili.com/video/BV1shared',
    };
    const source = await addVideoToProject(a.id, input);
    await addVideoToProject(b.id, input);
    await indexSourceTranscript(source, transcript('bilibili', 'BV1shared', 'shared content'));

    expect(byId(await status(a.id))[source.id]).toMatchObject({ readiness: 'ready', projectCount: 2 });
    expect(byId(await status(b.id))[source.id]).toMatchObject({ readiness: 'ready', projectCount: 2 });

    await removeSourceFromProject(a.id, source.id);
    const afterA = await status(a.id);
    if (!afterA.ok) throw new Error('unreachable');
    expect(afterA.sources).toHaveLength(0);
    expect(afterA.summary.total).toBe(0);
    expect(byId(await status(b.id))[source.id]).toMatchObject({ readiness: 'ready', projectCount: 1 });
  });

  it('answers project-not-found for an unknown Project', async () => {
    expect(await status('missing-project')).toMatchObject({ ok: false, reason: 'project-not-found' });
  });
});
