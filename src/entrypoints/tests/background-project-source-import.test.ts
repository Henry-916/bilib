import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { send, type Request } from '@/core/messaging';
import type { Transcript, VideoRef } from '@/core/transcript';
import { dbClear, STORES } from '@/core/db';
import { createProject, deleteProject } from '@/core/repositories/projects';
import * as sourcesRepo from '@/core/repositories/sources';
import {
  addSourceToProject,
  addVideoToProject,
  getSource,
  removeSourceFromProject,
} from '@/core/repositories/sources';
import * as transcriptsRepo from '@/core/repositories/transcripts';
import {
  loadTranscriptFromDB,
  saveTranscriptToDB,
} from '@/core/repositories/transcripts';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import {
  getKnowledgeChunkInScope,
  getKnowledgeChunkWithReferenceInScope,
  getKnowledgeDocument,
  searchKnowledge,
} from '@/core/repositories/knowledge';
import { getReferenceNavigationUrl } from '@/core/references';
import { saveTranscript } from '@/core/storage';
import * as asrSession from '@/asr/session';
import * as bilibiliAdapter from '@/capture/adapters/bilibili';

const mockAsrStart = vi.fn();
vi.mock('@/asr/session', () => ({
  start: (...args: unknown[]) => mockAsrStart(...args),
  stop: vi.fn(),
  hasRun: vi.fn(),
  handleSlice: vi.fn(),
  handleMediaEvent: vi.fn(),
}));

const mockCapture = vi.fn();
vi.mock('@/capture', () => ({
  capture: (...args: unknown[]) => mockCapture(...args),
  recordSniffedPayload: vi.fn(),
  clearSniffedPayloads: vi.fn(),
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const {
  default: startBackground,
  handleMessage,
  resetImportOperationsForTesting,
  resetAutoIndexStateForTesting,
} = await import('../background');

describe('Tabless Exact-Project Bilibili Per-Source Import Contract', () => {
  const extensionId = 'test-vsub-agent';
  const extensionSender = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/workspace.html`,
  } as chrome.runtime.MessageSender;

  const webSender = {
    id: extensionId,
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
  } as chrome.runtime.MessageSender;

  const foreignSender = {
    id: 'other-extension-id',
    url: 'chrome-extension://other-extension-id/popup.html',
  } as chrome.runtime.MessageSender;

  let onMessageListener:
    | ((message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void)
    | null = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    resetImportOperationsForTesting();
    resetAutoIndexStateForTesting();
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));

    const mockPageVideo = {
      tid: 'youtube' as const,
      vid: 'tab-video-1',
      url: 'https://www.youtube.com/watch?v=tab-video-1',
      title: 'Tab Video',
      durationMs: 60000,
      currentMs: 0,
      paused: false,
    };

    let mockStorage: Record<string, unknown> = {};

    onMessageListener = null;

    vi.stubGlobal('chrome', {
      runtime: {
        id: extensionId,
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        onMessage: {
          addListener: vi.fn((listener) => {
            onMessageListener = listener;
          }),
        },
        onConnect: { addListener: vi.fn() },
        getURL: vi.fn((p: string) => `chrome-extension://${extensionId}/${p}`),
        sendMessage: vi.fn(async (msg: unknown) => {
          return new Promise((resolve) => {
            if (!onMessageListener) throw new Error('No onMessage listener registered');
            onMessageListener(msg, extensionSender, (res: unknown) => {
              resolve(res);
            });
          });
        }),
      },
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (keys === null || keys === undefined) return { ...mockStorage };
            if (typeof keys === 'string') return { [keys]: mockStorage[keys] };
            if (Array.isArray(keys)) {
              const res: Record<string, unknown> = {};
              for (const k of keys) {
                if (k in mockStorage) res[k] = mockStorage[k];
              }
              return res;
            }
            return { ...mockStorage };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(mockStorage, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete mockStorage[k];
          }),
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      sidePanel: {
        setPanelBehavior: vi.fn().mockResolvedValue(undefined),
      },
      tabs: {
        sendMessage: vi.fn().mockImplementation(async (_tabId: number, msg: unknown) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'CS_PROBE_VIDEO') {
            return mockPageVideo;
          }
          return null;
        }),
        onUpdated: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() },
      },
      scripting: {
        getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
        unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
        registerContentScripts: vi.fn().mockResolvedValue(undefined),
      },
    });

    (startBackground as unknown as () => void)();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Caller authorization & sender restriction', () => {
    it('rejects web/content-script callers for mutating import', async () => {
      await expect(
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-sec-1',
            projectId: 'p1',
            sourceId: 's1',
          },
          webSender,
        ),
      ).rejects.toThrow('Unauthorized sender: mutating import requests are restricted to extension pages');
    });

    it('rejects foreign extension callers for mutating import', async () => {
      await expect(
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-sec-2',
            projectId: 'p1',
            sourceId: 's1',
          },
          foreignSender,
        ),
      ).rejects.toThrow('Unauthorized sender: mutating import requests are restricted to extension pages');
    });

    it('rejects web/content-script callers for cancellation', async () => {
      await expect(
        handleMessage(
          {
            type: 'CANCEL_PROJECT_SOURCE_IMPORT',
            operationId: 'op-sec-3',
          },
          webSender,
        ),
      ).rejects.toThrow('Unauthorized sender: cancellation requests are restricted to extension pages');
    });

    it('accepts extension page callers', async () => {
      // Non-existent project returns result-shaped rejection, NOT sender auth rejection
      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-sec-4',
          projectId: 'p-missing',
          sourceId: 's-missing',
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('project-not-found');
    });
  });

  describe('Exact projectId / source membership verification', () => {
    it('rejects before adapter/network if source is not in target project', async () => {
      const p1 = await createProject('Project 1');
      const p2 = await createProject('Project 2');
      const s1 = await addVideoToProject(p1.id, {
        video: { tid: 'bilibili', vid: 'BV1guard' },
        title: 'Video in P1 only',
        url: 'https://www.bilibili.com/video/BV1guard',
      });

      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta');

      // Request import into Project 2 (where s1 does NOT belong)
      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-guard-1',
          projectId: p2.id,
          sourceId: s1.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string; error?: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('membership-revoked');
      expect(fetchMetaSpy).not.toHaveBeenCalled();
    });

    it('fails closed when membership is removed during acquisition and does NOT index through another project', async () => {
      const p1 = await createProject('Project 1');
      const p2 = await createProject('Project 2');
      const s1 = await addVideoToProject(p1.id, {
        video: { tid: 'bilibili', vid: 'BV1race' },
        title: 'Video in P1 and P2',
        url: 'https://www.bilibili.com/video/BV1race',
      });
      // Also add to P2
      await addSourceToProject(p2.id, s1.id);

      // Simulate slow network during fetchMeta, during which s1 is removed from P1
      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async () => {
        // Remove s1 from p1 while fetchMeta is in flight!
        await removeSourceFromProject(p1.id, s1.id);

        return {
          aid: 101,
          cid: 201,
          title: 'Title',
          page: 1,
          subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/sub.json' }],
          needLogin: false,
        };
      });

      vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 1000, content: '字幕内容' },
      ]);

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-race-1',
          projectId: p1.id,
          sourceId: s1.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      // Must fail closed because membership in P1 was revoked
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('membership-revoked');

      // Knowledge document must NOT be created under B's membership
      const doc = await getKnowledgeDocument('doc_bilibili:BV1race_ab');
      expect(doc).toBeNull();
    });

    it('race: source belongs to A+B; delete project A at final commit time; import authorized by A fails with membership-revoked and produces no knowledge or failure metadata via B', async () => {
      const pA = await createProject('Project A To Delete');
      const pB = await createProject('Project B Survives');
      const s1 = await addVideoToProject(pA.id, {
        video: { tid: 'bilibili', vid: 'BV1race_delete_a' },
        title: 'Video in A and B for Delete',
        url: 'https://www.bilibili.com/video/BV1race_delete_a',
      });
      await addSourceToProject(pB.id, s1.id);

      // Usable transcript in IDB
      await saveTranscriptToDB({
        tid: 'bilibili',
        vid: 'BV1race_delete_a',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'race transcript' }],
        source: 'native',
        fetchedAt: Date.now(),
      });

      // Hook indexSourceTranscript to delete project pA right before indexSourceTranscriptMutation runs
      const originalIndexSource = knowledgeRepo.indexSourceTranscript;
      vi.spyOn(knowledgeRepo, 'indexSourceTranscript').mockImplementation(async (source, transcript, options) => {
        // Outer auto-index check has passed! Now delete project A entirely at commit time!
        await deleteProject(pA.id);
        return originalIndexSource(source, transcript, options);
      });

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-race-delete-a',
          projectId: pA.id,
          sourceId: s1.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      // Must fail closed with membership-revoked
      expect(res.ok).toBe(false);
      expect(res.reason).toBe('membership-revoked');

      // Knowledge document must NOT exist (no document, no chunks, no failure metadata via B)
      const doc = await getKnowledgeDocument('doc_bilibili:BV1race_delete_a');
      expect(doc).toBeNull();
    });

    it('race: source belongs to A+B; revoke A after outer auto-index check / just before write; import authorized by A must not create/replace knowledge via B', async () => {
      const pA = await createProject('Project A');
      const pB = await createProject('Project B');
      const s1 = await addVideoToProject(pA.id, {
        video: { tid: 'bilibili', vid: 'BV1race_ab' },
        title: 'Video in A and B',
        url: 'https://www.bilibili.com/video/BV1race_ab',
      });
      await addSourceToProject(pB.id, s1.id);

      // Usable transcript in IDB
      await saveTranscriptToDB({
        tid: 'bilibili',
        vid: 'BV1race_ab',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'race transcript' }],
        source: 'native',
        fetchedAt: Date.now(),
      });

      // Hook indexSourceTranscript to remove s1 from pA right before indexSourceTranscriptMutation runs
      const originalIndexSource = knowledgeRepo.indexSourceTranscript;
      vi.spyOn(knowledgeRepo, 'indexSourceTranscript').mockImplementation(async (source, transcript, options) => {
        // Outer auto-index check has passed! Now revoke s1 from pA before the knowledge write transaction!
        await removeSourceFromProject(pA.id, s1.id);
        return originalIndexSource(source, transcript, options);
      });

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-race-ab',
          projectId: pA.id,
          sourceId: s1.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      // Must fail closed with index-failure or membership-revoked
      expect(res.ok).toBe(false);

      // Knowledge document must NOT be created under B's membership
      const doc = await getKnowledgeDocument('doc_bilibili:BV1race_ab');
      expect(doc).toBeNull();
    });
  });

  describe('Part consistency and P2 handling', () => {
    it('persists and indexes valid P2 as P2', async () => {
      const project = await createProject('Multi P Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1multi_2' },
        title: 'Course - P2',
        url: 'https://www.bilibili.com/video/BV1multi?p=2',
      });

      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta').mockResolvedValue({
        aid: 555,
        cid: 666,
        title: 'Course - P2',
        page: 2,
        subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/p2.json' }],
        needLogin: false,
      });

      const fetchSubtitleSpy = vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 2000, content: '第二集内容' },
      ]);

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-p2-success',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; status: string; video?: VideoRef };

      expect(res.ok).toBe(true);
      expect(res.status).toBe('indexed');
      expect(res.video).toEqual({ tid: 'bilibili', vid: 'BV1multi_2' });

      expect(fetchMetaSpy).toHaveBeenCalledWith(
        'https://www.bilibili.com/video/BV1multi?p=2',
        expect.objectContaining({ strictPart: true }),
      );
      expect(fetchSubtitleSpy).toHaveBeenCalled();

      // Verify persisted transcript is for P2
      const savedTranscript = await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1multi_2' });
      expect(savedTranscript).not.toBeNull();
      expect(savedTranscript?.vid).toBe('BV1multi_2');

      // Verify knowledge document is for P2
      const doc = await getKnowledgeDocument('doc_bilibili:BV1multi_2');
      expect(doc).not.toBeNull();
      expect(doc?.videoKey).toBe('bilibili:BV1multi_2');
    });

    it('fails closed when source URL part and video ref mismatch (never falls back to P1)', async () => {
      const project = await createProject('Mismatch Project');
      // Mismatched: vid is P1 but url has ?p=2
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1mismatch' },
        title: 'Course - Mismatched',
        url: 'https://www.bilibili.com/video/BV1mismatch?p=2',
      });

      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta');

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-p2-mismatch',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('identity-mismatch');
      expect(fetchMetaSpy).not.toHaveBeenCalled();
    });

    it('fails closed when requested part is out of range on Bilibili (fetchMeta returns null under strictPart)', async () => {
      const project = await createProject('Out of Range Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1oor_5' },
        title: 'Course - P5',
        url: 'https://www.bilibili.com/video/BV1oor?p=5',
      });

      // strictPart returns null for out of range part
      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockResolvedValue(null);

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-oor',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('identity-mismatch');

      // Must never have persisted or indexed
      expect(await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1oor_5' })).toBeNull();
      expect(await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1oor' })).toBeNull();
    });
  });

  describe('Cached original reuse', () => {
    it('skips subtitle network fetch when usable transcript is already in IDB, but completes indexing', async () => {
      const project = await createProject('Cached Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1cached' },
        title: 'Cached Video',
        url: 'https://www.bilibili.com/video/BV1cached',
      });

      // Pre-populate IDB with original transcript
      await saveTranscriptToDB({
        tid: 'bilibili',
        vid: 'BV1cached',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '已有的字幕' }],
        source: 'native',
        fetchedAt: Date.now(),
      });

      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta');
      const fetchSubtitleSpy = vi.spyOn(bilibiliAdapter, 'fetchSubtitle');

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-cached',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; status: string };

      expect(res.ok).toBe(true);
      expect(res.status).toBe('indexed');

      // Network must NOT be touched
      expect(fetchMetaSpy).not.toHaveBeenCalled();
      expect(fetchSubtitleSpy).not.toHaveBeenCalled();

      // Document indexed
      const doc = await getKnowledgeDocument('doc_bilibili:BV1cached');
      expect(doc).not.toBeNull();
      expect(doc?.status).toBe('indexed');
    });

    it('persists cache-only transcript to IDB before indexing and skips adapter network', async () => {
      const project = await createProject('Cache Only Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1cacheonly' },
        title: 'Cache Only Video',
        url: 'https://www.bilibili.com/video/BV1cacheonly',
      });

      // Transcript exists in storage cache only
      await saveTranscript({
        tid: 'bilibili',
        vid: 'BV1cacheonly',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '缓存字幕' }],
        source: 'native',
        fetchedAt: Date.now(),
      });

      // Ensure it is NOT in IDB yet
      expect(await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1cacheonly' })).toBeNull();

      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta');
      const fetchSubtitleSpy = vi.spyOn(bilibiliAdapter, 'fetchSubtitle');

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-cache-only',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; status: string };

      expect(res.ok).toBe(true);
      expect(res.status).toBe('indexed');

      // Adapter fetch was NOT called
      expect(fetchMetaSpy).not.toHaveBeenCalled();
      expect(fetchSubtitleSpy).not.toHaveBeenCalled();

      // Durably saved to IDB
      const inDB = await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1cacheonly' });
      expect(inDB).not.toBeNull();
      expect(inDB?.vid).toBe('BV1cacheonly');
      expect(inDB?.cues[0]?.content).toBe('缓存字幕');

      // Document indexed
      const doc = await getKnowledgeDocument('doc_bilibili:BV1cacheonly');
      expect(doc).not.toBeNull();
      expect(doc?.status).toBe('indexed');
    });

    it('returns persistence-failure when cache-only transcript fails to save to IDB', async () => {
      const project = await createProject('Cache Save Fail Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1cachesavefail' },
        title: 'Cache Save Fail Video',
        url: 'https://www.bilibili.com/video/BV1cachesavefail',
      });

      await saveTranscript({
        tid: 'bilibili',
        vid: 'BV1cachesavefail',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '缓存字幕' }],
        source: 'native',
        fetchedAt: Date.now(),
      });

      vi.spyOn(transcriptsRepo, 'saveTranscriptToDB').mockRejectedValueOnce(new Error('IDB quota exceeded'));

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-cache-fail',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string; error?: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('persistence-failure');
      expect(res.error).toContain('IDB quota exceeded');
    });
  });

  describe('Terminal per-source failure without ASR', () => {
    it('produces terminal no-subtitles failure and never auto-starts ASR', async () => {
      const project = await createProject('No Subs Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1nosubs' },
        title: 'No Subs Video',
        url: 'https://www.bilibili.com/video/BV1nosubs',
      });

      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockResolvedValue({
        aid: 123,
        cid: 456,
        title: 'No Subs Video',
        page: 1,
        subtitles: [],
        needLogin: false,
      });

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-nosubs',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('no-subtitles');

      // ASR must NEVER be started
      expect(mockAsrStart).not.toHaveBeenCalled();
    });

    it('produces terminal login-required failure and never auto-starts ASR', async () => {
      const project = await createProject('Login Required Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1needlogin' },
        title: 'Need Login Video',
        url: 'https://www.bilibili.com/video/BV1needlogin',
      });

      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockResolvedValue({
        aid: 123,
        cid: 456,
        title: 'Need Login Video',
        page: 1,
        subtitles: [],
        needLogin: true,
      });

      const res = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-login',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string };

      expect(res.ok).toBe(false);
      expect(res.reason).toBe('login-required');
      expect(mockAsrStart).not.toHaveBeenCalled();
    });
  });

  describe('Cancellation isolation & idempotent cancel', () => {
    it('aborts active network request and returns cancelled without corrupting durable state', async () => {
      const project = await createProject('Cancel Project');
      const source = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1cancel' },
        title: 'Cancel Video',
        url: 'https://www.bilibili.com/video/BV1cancel',
      });

      let fetchStarted!: () => void;
      const fetchStartedPromise = new Promise<void>((resolve) => {
        fetchStarted = resolve;
      });
      let abortObserved = false;
      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async (_url, opts) => {
        const signal = opts && !(opts instanceof AbortSignal) ? opts.signal : undefined;
        fetchStarted();
        return new Promise<bilibiliAdapter.BilibiliMeta>((_, reject) => {
          signal?.addEventListener('abort', () => {
            abortObserved = true;
            reject(new DOMException('Aborted by user', 'AbortError'));
          });
        });
      });

      const importPromise = handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-to-cancel',
          projectId: project.id,
          sourceId: source.id,
        },
        extensionSender,
      );

      // Wait for fetchMeta to be actively in flight
      await fetchStartedPromise;

      // Trigger cancellation
      const cancelRes = await handleMessage(
        {
          type: 'CANCEL_PROJECT_SOURCE_IMPORT',
          operationId: 'op-to-cancel',
        },
        extensionSender,
      );
      expect(cancelRes).toEqual({ ok: true });

      const importRes = (await importPromise) as { ok: boolean; reason: string };
      expect(importRes.ok).toBe(false);
      expect(importRes.reason).toBe('cancelled');
      expect(abortObserved).toBe(true);

      // Verify no corrupted data in DB
      expect(await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1cancel' })).toBeNull();
      expect(await getKnowledgeDocument('doc_bilibili:BV1cancel')).toBeNull();
    });

    it('cancellation is isolated to the specified operationId and idempotent', async () => {
      // Cancelling an unknown operation returns { ok: true }
      const res1 = await handleMessage(
        { type: 'CANCEL_PROJECT_SOURCE_IMPORT', operationId: 'non-existent' },
        extensionSender,
      );
      expect(res1).toEqual({ ok: true });

      // Also supports CANCEL_OPERATION alias
      const res2 = await handleMessage(
        { type: 'CANCEL_OPERATION', operationId: 'non-existent-2' },
        extensionSender,
      );
      expect(res2).toEqual({ ok: true });
    });

    it('active-collision: rejects duplicate active operationId without aborting or replacing original, and cancellation targets original only', async () => {
      const project = await createProject('Collision Project');
      const s1 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1orig' },
        title: 'Orig Video',
        url: 'https://www.bilibili.com/video/BV1orig',
      });
      const s2 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1dup' },
        title: 'Dup Video',
        url: 'https://www.bilibili.com/video/BV1dup',
      });

      let origFetchStarted!: () => void;
      const origFetchPromise = new Promise<void>((resolve) => {
        origFetchStarted = resolve;
      });
      let origAborted = false;

      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async (url, opts) => {
        if (url.includes('BV1orig')) {
          const signal = opts && !(opts instanceof AbortSignal) ? opts.signal : undefined;
          origFetchStarted();
          return new Promise<bilibiliAdapter.BilibiliMeta>((_, reject) => {
            signal?.addEventListener('abort', () => {
              origAborted = true;
              reject(new DOMException('Orig cancelled', 'AbortError'));
            });
          });
        }
        return null;
      });

      // Start original operation
      const origPromise = handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-active-collision',
          projectId: project.id,
          sourceId: s1.id,
        },
        extensionSender,
      );

      // Wait for original to be active in activeImportOperations and in flight
      await origFetchPromise;

      // Now send duplicate with same operationId
      const collisionRes = (await handleMessage(
        {
          type: 'IMPORT_PROJECT_SOURCE',
          operationId: 'op-active-collision',
          projectId: project.id,
          sourceId: s2.id,
        },
        extensionSender,
      )) as { ok: boolean; reason: string; error?: string };

      expect(collisionRes.ok).toBe(false);
      expect(collisionRes.reason).toBe('unsupported');
      expect(collisionRes.error).toContain('already in progress');

      // Original must NOT be aborted yet
      expect(origAborted).toBe(false);

      // Cancel targeting operationId: must target the original
      await handleMessage(
        {
          type: 'CANCEL_PROJECT_SOURCE_IMPORT',
          operationId: 'op-active-collision',
        },
        extensionSender,
      );

      const origRes = (await origPromise) as { ok: boolean; reason: string };
      expect(origRes.ok).toBe(false);
      expect(origRes.reason).toBe('cancelled');
      expect(origAborted).toBe(true);
    });
  });

  describe('Round-trip send() error contract', () => {
    it('round-trip: unexpected repository/storage failure during IMPORT_PROJECT_SOURCE resolves with declared result shape instead of rejected send()', async () => {
      // Mock getExactProjectSource to throw an unexpected database exception
      vi.spyOn(sourcesRepo, 'getExactProjectSource').mockRejectedValueOnce(new Error('Unexpected DB catastrophic crash'));

      // Call via real send()
      const res = await send({
        type: 'IMPORT_PROJECT_SOURCE',
        operationId: 'op-roundtrip-throw',
        projectId: 'project-crash',
        sourceId: 'source-crash',
      });

      // send() must NOT reject! It resolves with declared ImportProjectSourceResult:
      expect(res).toEqual({
        ok: false,
        reason: 'network-error',
        operationId: 'op-roundtrip-throw',
        projectId: 'project-crash',
        sourceId: 'source-crash',
        error: 'Unexpected DB catastrophic crash',
      });
    });

    it('round-trip: cancellation returns declared { ok: boolean } even on unexpected error', async () => {
      const res = await send({
        type: 'CANCEL_PROJECT_SOURCE_IMPORT',
        operationId: 'op-cancel-test',
      });
      expect(res).toEqual({ ok: true });
    });
  });

  describe('Independent multi-source execution isolation', () => {
    it('two independently invoked sources can have one success and one failure without rollback', async () => {
      const project = await createProject('Dual Import Project');
      const s1 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1source1' },
        title: 'Source 1 (Will Succeed)',
        url: 'https://www.bilibili.com/video/BV1source1',
      });
      const s2 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: 'BV1source2' },
        title: 'Source 2 (Will Fail)',
        url: 'https://www.bilibili.com/video/BV1source2',
      });

      vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async (url) => {
        if (url.includes('BV1source1')) {
          return {
            aid: 1,
            cid: 11,
            title: 'Source 1',
            page: 1,
            subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/s1.json' }],
            needLogin: false,
          };
        }
        // Source 2 has no subtitles
        return {
          aid: 2,
          cid: 22,
          title: 'Source 2',
          page: 1,
          subtitles: [],
          needLogin: false,
        };
      });

      vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 1000, content: 'S1 Cues' },
      ]);

      const [res1, res2] = await Promise.all([
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-dual-1',
            projectId: project.id,
            sourceId: s1.id,
          },
          extensionSender,
        ) as Promise<{ ok: boolean; status: string }>,
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-dual-2',
            projectId: project.id,
            sourceId: s2.id,
          },
          extensionSender,
        ) as Promise<{ ok: boolean; reason: string }>,
      ]);

      // S1 succeeded
      expect(res1.ok).toBe(true);
      expect(res1.status).toBe('indexed');

      // S2 failed
      expect(res2.ok).toBe(false);
      expect(res2.reason).toBe('no-subtitles');

      // S1 durable state is fully intact
      const s1Doc = await getKnowledgeDocument('doc_bilibili:BV1source1');
      expect(s1Doc).not.toBeNull();
      expect(s1Doc?.status).toBe('indexed');

      const s1Transcript = await loadTranscriptFromDB({ tid: 'bilibili', vid: 'BV1source1' });
      expect(s1Transcript).not.toBeNull();

      // S2 has no durable state
      const s2Doc = await getKnowledgeDocument('doc_bilibili:BV1source2');
      expect(s2Doc).toBeNull();
    });
  });

  describe('Default active-tab FETCH_TRANSCRIPT path compatibility', () => {
    it('remains covered and unaltered', async () => {
      const mockSampleTranscript: Transcript = {
        tid: 'youtube',
        vid: 'tab-video-1',
        source: 'native',
        lang: 'en',
        fetchedAt: Date.now(),
        cues: [{ idx: 0, fromMs: 0, toMs: 2000, content: 'Active tab subtitle' }],
      };

      mockCapture.mockResolvedValueOnce({ ok: true, transcript: mockSampleTranscript });

      const res = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; transcript?: Transcript };

      expect(res.ok).toBe(true);
      expect(res.transcript?.vid).toBe('tab-video-1');
      expect(mockCapture).toHaveBeenCalledWith(1, expect.anything(), 'zh-CN');
    });
  });

  describe('P8 Bilibili evidence lane: cross-P trusted citations and failure isolation', () => {
    it('imports multi-part Bilibili sources into one project, verifies persisted records, proves distinct cross-P citation identities survive scoped search/reads, and isolates failed parts', async () => {
      // 1. Setup one project with at least P1 and P2 memberships (and P3 for failure isolation)
      const bvid = 'BV1evidence8lane';
      const project = await createProject('Evidence Lane Multi-Part Project');

      const sourceP1 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: bvid },
        title: 'Bilibili Architecture - Part 1: Core Consensus',
        url: `https://www.bilibili.com/video/${bvid}`,
      });

      const sourceP2 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: `${bvid}_2` },
        title: 'Bilibili Architecture - Part 2: Replicated Storage',
        url: `https://www.bilibili.com/video/${bvid}?p=2`,
      });

      const sourceP3 = await addVideoToProject(project.id, {
        video: { tid: 'bilibili', vid: `${bvid}_3` },
        title: 'Bilibili Architecture - Part 3: Appendix Notes',
        url: `https://www.bilibili.com/video/${bvid}?p=3`,
      });

      // 2. Controlled adapter data for P1, P2 (success) and P3 (failure: no subtitles)
      const fetchMetaSpy = vi.spyOn(bilibiliAdapter, 'fetchMeta').mockImplementation(async (url) => {
        if (url.includes('?p=2')) {
          return {
            aid: 8881,
            cid: 8882,
            title: 'Bilibili Architecture - Part 2: Replicated Storage',
            page: 2,
            subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/p2.json' }],
            needLogin: false,
          };
        }
        if (url.includes('?p=3')) {
          return {
            aid: 8881,
            cid: 8883,
            title: 'Bilibili Architecture - Part 3: Appendix Notes',
            page: 3,
            subtitles: [],
            needLogin: false,
          };
        }
        return {
          aid: 8881,
          cid: 8881,
          title: 'Bilibili Architecture - Part 1: Core Consensus',
          page: 1,
          subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/p1.json' }],
          needLogin: false,
        };
      });

      const fetchSubtitleSpy = vi.spyOn(bilibiliAdapter, 'fetchSubtitle').mockImplementation(async (sub) => {
        if (sub.subtitle_url.includes('p2.json')) {
          return [
            { idx: 0, fromMs: 45800, toMs: 52300, content: '第二部分讲解分布式存储架构与高可用保障' },
          ];
        }
        return [
          { idx: 0, fromMs: 10200, toMs: 16500, content: '第一部分讲解分布式共识架构与证据链设计' },
        ];
      });

      // 3. Invoke IMPORT_PROJECT_SOURCE background handler for all sources
      const [resP1, resP2, resP3] = await Promise.all([
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-evidence-p1',
            projectId: project.id,
            sourceId: sourceP1.id,
          },
          extensionSender,
        ) as Promise<{ ok: boolean; status?: string; video?: VideoRef }>,
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-evidence-p2',
            projectId: project.id,
            sourceId: sourceP2.id,
          },
          extensionSender,
        ) as Promise<{ ok: boolean; status?: string; video?: VideoRef }>,
        handleMessage(
          {
            type: 'IMPORT_PROJECT_SOURCE',
            operationId: 'op-evidence-p3',
            projectId: project.id,
            sourceId: sourceP3.id,
          },
          extensionSender,
        ) as Promise<{ ok: boolean; reason?: string }>,
      ]);

      // Assert handler responses
      expect(resP1.ok).toBe(true);
      expect(resP1.status).toBe('indexed');
      expect(resP1.video).toEqual({ tid: 'bilibili', vid: bvid });

      expect(resP2.ok).toBe(true);
      expect(resP2.status).toBe('indexed');
      expect(resP2.video).toEqual({ tid: 'bilibili', vid: `${bvid}_2` });

      expect(resP3.ok).toBe(false);
      expect(resP3.reason).toBe('no-subtitles');

      expect(fetchMetaSpy).toHaveBeenCalledTimes(3);
      expect(fetchSubtitleSpy).toHaveBeenCalledTimes(2);

      // 4. Verify persisted transcripts in DB
      const transcriptP1 = await loadTranscriptFromDB({ tid: 'bilibili', vid: bvid });
      expect(transcriptP1).not.toBeNull();
      expect(transcriptP1?.vid).toBe(bvid);
      expect(transcriptP1?.cues).toHaveLength(1);
      expect(transcriptP1?.cues[0]?.content).toContain('第一部分讲解分布式共识架构');

      const transcriptP2 = await loadTranscriptFromDB({ tid: 'bilibili', vid: `${bvid}_2` });
      expect(transcriptP2).not.toBeNull();
      expect(transcriptP2?.vid).toBe(`${bvid}_2`);
      expect(transcriptP2?.cues).toHaveLength(1);
      expect(transcriptP2?.cues[0]?.content).toContain('第二部分讲解分布式存储架构');

      const transcriptP3 = await loadTranscriptFromDB({ tid: 'bilibili', vid: `${bvid}_3` });
      expect(transcriptP3).toBeNull();

      // 5. Verify source-owned Knowledge records in DB
      const docP1 = await getKnowledgeDocument(`doc_bilibili:${bvid}`);
      expect(docP1).not.toBeNull();
      expect(docP1?.sourceId).toBe(sourceP1.id);
      expect(docP1?.videoKey).toBe(`bilibili:${bvid}`);
      expect(docP1?.status).toBe('indexed');

      const docP2 = await getKnowledgeDocument(`doc_bilibili:${bvid}_2`);
      expect(docP2).not.toBeNull();
      expect(docP2?.sourceId).toBe(sourceP2.id);
      expect(docP2?.videoKey).toBe(`bilibili:${bvid}_2`);
      expect(docP2?.status).toBe('indexed');

      const docP3 = await getKnowledgeDocument(`doc_bilibili:${bvid}_3`);
      expect(docP3).toBeNull();

      // 6. Real repository scoped search against this Project
      const hits = await searchKnowledge('分布式架构', { projectIds: [project.id] }, 10);
      expect(hits).toHaveLength(2);

      const hitP1 = hits.find((h) => h.source.id === sourceP1.id);
      const hitP2 = hits.find((h) => h.source.id === sourceP2.id);
      expect(hitP1).toBeDefined();
      expect(hitP2).toBeDefined();

      // Failure isolation in search: P3 has no hits
      expect(hits.some((h) => h.source.id === sourceP3.id)).toBe(false);

      // 7. Scoped chunk read & reference construction
      const scopedP1Chunk = await getKnowledgeChunkInScope(hitP1!.chunk.id, { projectIds: [project.id] });
      expect(scopedP1Chunk).not.toBeNull();
      expect(scopedP1Chunk?.sourceId).toBe(sourceP1.id);

      const scopedP2Chunk = await getKnowledgeChunkInScope(hitP2!.chunk.id, { projectIds: [project.id] });
      expect(scopedP2Chunk).not.toBeNull();
      expect(scopedP2Chunk?.sourceId).toBe(sourceP2.id);

      const scopedWithRefP1 = await getKnowledgeChunkWithReferenceInScope(hitP1!.chunk.id, { projectIds: [project.id] });
      expect(scopedWithRefP1).not.toBeNull();
      expect(scopedWithRefP1?.reference.sourceId).toBe(sourceP1.id);
      expect(scopedWithRefP1?.reference.projectId).toBe(project.id);

      const scopedWithRefP2 = await getKnowledgeChunkWithReferenceInScope(hitP2!.chunk.id, { projectIds: [project.id] });
      expect(scopedWithRefP2).not.toBeNull();
      expect(scopedWithRefP2?.reference.sourceId).toBe(sourceP2.id);
      expect(scopedWithRefP2?.reference.projectId).toBe(project.id);

      // Failure isolation in scoped read: nonexistent P3 chunk in scope is null
      expect(await getKnowledgeChunkInScope(`doc_bilibili:${bvid}_3_chunk_0`, { projectIds: [project.id] })).toBeNull();
      expect(await getKnowledgeChunkWithReferenceInScope(`doc_bilibili:${bvid}_3_chunk_0`, { projectIds: [project.id] })).toBeNull();

      // 8. Assert cross-P trusted citation behavior:
      // (a) Distinct source identities
      expect(hitP1!.reference.sourceId).toBe(sourceP1.id);
      expect(hitP2!.reference.sourceId).toBe(sourceP2.id);
      expect(hitP1!.reference.sourceId).not.toBe(hitP2!.reference.sourceId);

      // (b) Distinct video identities
      expect(hitP1!.reference.video).toEqual({ tid: 'bilibili', vid: bvid });
      expect(hitP2!.reference.video).toEqual({ tid: 'bilibili', vid: `${bvid}_2` });
      expect(hitP1!.reference.video).not.toEqual(hitP2!.reference.video);

      // (c) Canonical P2 ?p=2&t=<floor seconds> URL and correct timestamp
      const p2FloorSeconds = Math.floor(hitP2!.reference.fromMs / 1000);
      expect(p2FloorSeconds).toBe(45);
      const navUrlP2 = getReferenceNavigationUrl(hitP2!.reference);
      expect(navUrlP2).toBe(`https://www.bilibili.com/video/${bvid}?p=2&t=45`);
      expect(getReferenceNavigationUrl(scopedWithRefP2!.reference)).toBe(`https://www.bilibili.com/video/${bvid}?p=2&t=45`);

      // (d) Canonical P1 identity and URL with timestamp
      const p1FloorSeconds = Math.floor(hitP1!.reference.fromMs / 1000);
      expect(p1FloorSeconds).toBe(10);
      const navUrlP1 = getReferenceNavigationUrl(hitP1!.reference);
      expect(navUrlP1).toBe(`https://www.bilibili.com/video/${bvid}?p=1&t=10`);
      expect(getReferenceNavigationUrl(scopedWithRefP1!.reference)).toBe(`https://www.bilibili.com/video/${bvid}?p=1&t=10`);

      // (e) Raw reference URLs preserved without accidental mutation
      expect(hitP1!.reference.url).toBe(`https://www.bilibili.com/video/${bvid}`);
      expect(hitP2!.reference.url).toBe(`https://www.bilibili.com/video/${bvid}?p=2`);
    });
  });
});
