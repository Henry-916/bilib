import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrPortCommand, AsrPortEvent, PageVideo, Project, Settings, Source } from '@/core/messaging';
import type { Transcript } from '@/core/transcript';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import * as transcriptsRepo from '@/core/repositories/transcripts';
import {
  clearKnowledgeBase,
  getKnowledgeDocument,
  searchKnowledge,
  searchKnowledgeChunks,
} from '@/core/repositories/knowledge';
import {
  clearTranscriptsFromDB,
  loadTranscriptFromDB,
  saveTranscriptToDB,
} from '@/core/repositories/transcripts';
import * as storage from '@/core/storage';
import {
  clearTranscriptCache,
  getSettings,
  loadOriginalTranscript,
  loadTranscript,
  saveTranscript,
  setSettings,
} from '@/core/storage';
import { createProject, getProject } from '@/core/repositories/projects';
import { addVideoToProject, listProjectSources } from '@/core/repositories/sources';

const mockCapture = vi.fn();
vi.mock('@/capture', () => ({
  capture: (...args: unknown[]) => mockCapture(...args),
  recordSniffedPayload: vi.fn(),
  clearSniffedPayloads: vi.fn(),
}));

const mockAsrStart = vi.fn();
const mockAsrStop = vi.fn();
const mockAsrHasRun = vi.fn();
vi.mock('@/asr/session', () => ({
  start: (...args: unknown[]) => mockAsrStart(...args),
  stop: (...args: unknown[]) => mockAsrStop(...args),
  hasRun: (runId: string) => mockAsrHasRun(runId),
  handleSlice: vi.fn(),
  handleMediaEvent: vi.fn(),
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const {
  handleMessage,
  attachAsrPort,
  clearStorageData,
  getAutoIndexStatus,
  waitForPendingAutoIndex,
  resetAutoIndexStateForTesting,
  autoIndexTranscript,
} = await import('../background');

describe('Headless Auto-Index (Stage C)', () => {
  let mockStorage: Record<string, unknown> = {};

  const mockPageVideo: PageVideo = {
    tid: 'youtube',
    vid: 'vid-test-1',
    url: 'https://www.youtube.com/watch?v=vid-test-1',
    title: 'Test Video 1',
    durationMs: 120_000,
    currentMs: 0,
    paused: false,
  };

  const sampleTranscript: Transcript = {
    tid: 'youtube',
    vid: 'vid-test-1',
    source: 'native',
    lang: 'en',
    fetchedAt: 1000,
    cues: [
      { idx: 0, fromMs: 0, toMs: 3000, content: 'Introduction to Auto Indexing' },
      { idx: 1, fromMs: 3000, toMs: 6000, content: 'Knowledge base lexical search features' },
    ],
  };

  function setupChrome() {
    mockStorage = {};
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-vsub-agent',
        onMessage: { addListener: vi.fn() },
        onConnect: { addListener: vi.fn() },
        getURL: vi.fn((p: string) => `chrome-extension://test-vsub-agent/${p}`),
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
          onChanged: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
      tabs: {
        sendMessage: vi.fn().mockImplementation(async (_tabId: number, msg: unknown) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'CS_PROBE_VIDEO') {
            return mockPageVideo;
          }
          return null;
        }),
        get: vi.fn().mockResolvedValue({ id: 1, windowId: 1 }),
        query: vi.fn().mockResolvedValue([{ id: 1 }]),
      },
      scripting: {
        getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
        unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
        registerContentScripts: vi.fn().mockResolvedValue(undefined),
      },
    });
  }

  function createFakePort() {
    let messageListener: ((cmd: AsrPortCommand) => void) | null = null;
    let disconnectListener: (() => void) | null = null;
    const postedMessages: AsrPortEvent[] = [];

    const port = {
      name: 'vsub-agent:asr',
      onMessage: {
        addListener: (fn: (cmd: AsrPortCommand) => void) => {
          messageListener = fn;
        },
      },
      onDisconnect: {
        addListener: (fn: () => void) => {
          disconnectListener = fn;
        },
      },
      postMessage: vi.fn((msg: AsrPortEvent) => {
        postedMessages.push(msg);
      }),
    } as unknown as chrome.runtime.Port;

    return {
      port,
      sendMessage: (cmd: AsrPortCommand) => messageListener?.(cmd),
      disconnect: () => disconnectListener?.(),
      postedMessages,
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    setupChrome();
    resetAutoIndexStateForTesting();
    await clearKnowledgeBase();
    await clearTranscriptsFromDB();
    await clearTranscriptCache({ removeVideoMetadata: true });
    const project = await createProject('Background auto-index');
    await addVideoToProject(project.id, mockPageVideo);

    // Enable autoIndex by default in settings
    const current = await getSettings();
    await setSettings({
      ...current,
      knowledgeBase: { autoIndex: true },
    });
  });

  describe('Fresh capture and Cache Hits', () => {
    it('indexes transcript once on successful capture with autoIndex true', async () => {
      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });

      const response = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; transcript: Transcript; autoIndex?: unknown };

      expect(response.ok).toBe(true);
      expect(response.transcript.vid).toBe('vid-test-1');

      // Transcript persisted to storage and IndexedDB
      const inStorage = await loadTranscript('youtube', 'vid-test-1');
      expect(inStorage).toBeDefined();
      const inDB = await loadTranscriptFromDB({ tid: 'youtube', vid: 'vid-test-1' });
      expect(inDB).toBeDefined();

      // Knowledge document created
      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');
      expect(doc!.cuesCount).toBe(2);
      expect(doc!.chunksCount).toBeGreaterThan(0);
      expect(doc!.transcriptVersion).toMatch(/^v1_en_2_/);

      // Searchable via chunks
      const searchResults = await searchKnowledgeChunks('lexical search');
      expect(searchResults.length).toBeGreaterThan(0);
      expect(searchResults[0]!.videoTitle).toBe('Test Video 1');

      // Queryable status via message
      const statusRes = (await handleMessage(
        { type: 'GET_AUTO_INDEX_STATUS', videoKey: 'youtube:vid-test-1' },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; status: { status: string; version?: string } };

      expect(statusRes.ok).toBe(true);
      expect(statusRes.status.status).toBe('indexed');
      expect(statusRes.status.version).toBe(doc!.transcriptVersion);
    });

    it('cache hit with up-to-date index does not cause redundant re-index', async () => {
      // First fetch: indexes document
      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });
      await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      );

      const docBefore = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(docBefore).not.toBeNull();
      const initialUpdatedAt = docBefore!.updatedAt;

      // Ensure time moves forward
      await new Promise((r) => setTimeout(r, 15));

      // Second fetch: cache hit
      const secondResponse = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; autoIndex?: { status: string; reason?: string } };

      expect(secondResponse.ok).toBe(true);
      expect(secondResponse.autoIndex?.status).toBe('skipped');
      expect(secondResponse.autoIndex?.reason).toBe('already-indexed');

      const docAfter = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(docAfter!.updatedAt).toBe(initialUpdatedAt);
      expect(mockCapture).toHaveBeenCalledTimes(1); // No new capture called
    });

    it('cache hit with missing index fills the missing index', async () => {
      // Initial capture & cache
      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });
      await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      );

      // Manually delete knowledge document (e.g. index missing)
      await handleMessage(
        { type: 'DELETE_KNOWLEDGE_DOCUMENT', documentId: 'doc_youtube:vid-test-1' },
        {} as chrome.runtime.MessageSender,
      );
      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).toBeNull();

      // Subsequent fetch (cache hit from storage)
      const cacheHitResponse = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; autoIndex?: { status: string } };

      expect(cacheHitResponse.ok).toBe(true);
      expect(cacheHitResponse.autoIndex?.status).toBe('indexed');

      // Missing index is filled
      const restoredDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(restoredDoc).not.toBeNull();
      expect(restoredDoc!.status).toBe('indexed');

      const searchHits = await searchKnowledgeChunks('Auto Indexing');
      expect(searchHits.length).toBeGreaterThan(0);
    });

    it('updates index when transcript content/version changes', async () => {
      // Initial fetch
      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });
      await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      );

      const firstDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      const firstVersion = firstDoc!.transcriptVersion;

      // Subtitle content updated
      const updatedTranscript: Transcript = {
        ...sampleTranscript,
        fetchedAt: 2000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 4000, content: 'Quantum computing revolution' },
          { idx: 1, fromMs: 4000, toMs: 8000, content: 'Qubits and superposition principles' },
        ],
      };

      mockCapture.mockResolvedValueOnce({ ok: true, transcript: updatedTranscript });

      // Force fetch with new content
      const updateResponse = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1, force: true },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; autoIndex?: { status: string } };

      expect(updateResponse.ok).toBe(true);
      expect(updateResponse.autoIndex?.status).toBe('indexed');

      const secondDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(secondDoc!.transcriptVersion).not.toBe(firstVersion);

      // New chunks are searchable, old chunks removed
      const newHits = await searchKnowledgeChunks('Quantum computing');
      expect(newHits.length).toBeGreaterThan(0);

      const oldHits = await searchKnowledgeChunks('lexical search');
      expect(oldHits.length).toBe(0);
    });

    it('distinguishes video key and version during in-flight dedupe so version B arriving while A indexes is not lost', async () => {
      const transcriptV1: Transcript = {
        ...sampleTranscript,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Version 1 cue' }],
      };
      const transcriptV2: Transcript = {
        ...sampleTranscript,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Version 2 updated cue' }],
      };

      let releaseV1!: () => void;
      const v1Barrier = new Promise<void>((res) => {
        releaseV1 = res;
      });

      const origIndex = knowledgeRepo.indexSourceTranscript;
      let firstCall = true;
      const indexSpy = vi.spyOn(knowledgeRepo, 'indexSourceTranscript').mockImplementation(async (...args) => {
        if (firstCall) {
          firstCall = false;
          await v1Barrier;
        }
        return origIndex(...args);
      });

      // Start indexing version 1
      const pV1 = autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Title 1',
        transcript: transcriptV1,
      });

      // While V1 is in-flight, request version 2 (with different content)
      const pV2_first = autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Title 2',
        transcript: transcriptV2,
      });

      // Request version 2 a second time (should coalesce with pV2_first)
      const pV2_second = autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Title 2',
        transcript: transcriptV2,
      });

      // Release V1 so it completes
      releaseV1();

      const [resV1, resV2_a, resV2_b] = await Promise.all([pV1, pV2_first, pV2_second]);

      // V1 was indexed with v1
      expect(resV1.status).toBe('indexed');

      // V2 was NOT lost or coalesced into V1; it was indexed with v2!
      expect(resV2_a.status).toBe('indexed');
      expect(resV2_a.version).not.toBe(resV1.version);

      // Concurrent V2 calls coalesced into the exact same promise/version
      expect(resV2_b.version).toBe(resV2_a.version);

      // Final document stored in IndexedDB is the latest requested version (V2)
      const finalDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(finalDoc!.transcriptVersion).toBe(resV2_a.version);

      const searchHits = await searchKnowledgeChunks('Version 2 updated');
      expect(searchHits.length).toBeGreaterThan(0);

      indexSpy.mockRestore();
    });
  });

  describe('Auto-index Disabled & Manual Preservation', () => {
    it('does not auto-index when autoIndex setting is false', async () => {
      const current = await getSettings();
      await setSettings({
        ...current,
        knowledgeBase: { autoIndex: false },
      });

      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });

      const response = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; autoIndex?: { status: string; reason?: string } };

      expect(response.ok).toBe(true);
      expect(response.autoIndex?.status).toBe('skipped');
      expect(response.autoIndex?.reason).toBe('disabled');

      // Transcript is saved
      expect(await loadTranscript('youtube', 'vid-test-1')).toBeDefined();

      // Knowledge document NOT created
      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc).toBeNull();
    });

    it('preserves manual indexing when autoIndex is off', async () => {
      const current = await getSettings();
      await setSettings({
        ...current,
        knowledgeBase: { autoIndex: false },
      });

      const manualResult = (await handleMessage(
        {
          type: 'INDEX_TRANSCRIPT',
          video: { tid: 'youtube', vid: 'vid-test-1' },
          title: 'Manual Indexed Video',
          transcript: sampleTranscript,
          url: 'https://example.com/watch',
        },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; document?: { status: string; transcriptVersion?: string } };

      expect(manualResult.ok).toBe(true);
      expect(manualResult.document?.status).toBe('indexed');
      expect(manualResult.document?.transcriptVersion).toBeDefined();

      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc).not.toBeNull();
      expect(doc!.title).toBe('Test Video 1');
      expect(doc!.sourceId).toBeDefined();
    });

    it('never auto-indexes translated transcripts', async () => {
      const translatedTranscript: Transcript = {
        ...sampleTranscript,
        source: 'translated',
        lang: 'zh-CN',
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: '自动索引简介' }],
      };

      const outcome = await autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Translated Video',
        transcript: translatedTranscript,
      });

      expect(outcome.status).toBe('skipped');
      expect(outcome.reason).toBe('translation');
      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).toBeNull();
    });

    it('successful manual INDEX_TRANSCRIPT after a failed auto-index updates status registry so GET_AUTO_INDEX_STATUS reports success', async () => {
      // 1. Cause auto-index failure
      const indexSpy = vi
        .spyOn(knowledgeRepo, 'indexSourceTranscript')
        .mockRejectedValueOnce(new Error('Temporary write error'));

      const failedRes = await autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Video',
        transcript: sampleTranscript,
      });
      expect(failedRes.status).toBe('failed');

      // Status registry reports failed
      const statusBefore = await getAutoIndexStatus('youtube:vid-test-1');
      expect(statusBefore.status).toBe('failed');
      expect(statusBefore.error).toContain('Temporary write error');

      indexSpy.mockRestore();

      // 2. User performs manual retry via INDEX_TRANSCRIPT
      const manualResponse = (await handleMessage(
        {
          type: 'INDEX_TRANSCRIPT',
          video: { tid: 'youtube', vid: 'vid-test-1' },
          title: 'Manual Retry Video',
          transcript: sampleTranscript,
          url: 'https://youtube.com/watch?v=vid-test-1',
        },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; document?: knowledgeRepo.KnowledgeDocument };

      expect(manualResponse.ok).toBe(true);
      expect(manualResponse.document?.status).toBe('indexed');

      // 3. GET_AUTO_INDEX_STATUS now reports indexed with cleared error
      const statusAfter = (await handleMessage(
        { type: 'GET_AUTO_INDEX_STATUS', videoKey: 'youtube:vid-test-1' },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; status: { status: string; error?: string; version?: string } };

      expect(statusAfter.ok).toBe(true);
      expect(statusAfter.status.status).toBe('indexed');
      expect(statusAfter.status.error).toBeUndefined();
      expect(statusAfter.status.version).toBe(manualResponse.document?.transcriptVersion);
    });
  });

  describe('Failure Resilience', () => {
    it('does not convert capture success into failure if auto-indexing encounters an error', async () => {
      const knowledgeRepo = await import('@/core/repositories/knowledge');
      const indexSpy = vi
        .spyOn(knowledgeRepo, 'indexSourceTranscript')
        .mockRejectedValueOnce(new Error('Simulated IndexedDB disk failure'));

      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });

      const response = (await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      )) as { ok: boolean; autoIndex?: { ok: boolean; status: string; error?: string } };

      // Main capture still succeeds!
      expect(response.ok).toBe(true);
      expect(response.autoIndex?.ok).toBe(false);
      expect(response.autoIndex?.status).toBe('failed');
      expect(response.autoIndex?.error).toContain('Simulated IndexedDB disk failure');

      // Status is queryable
      const queryStatus = await getAutoIndexStatus('youtube:vid-test-1');
      expect(queryStatus.status).toBe('failed');
      expect(queryStatus.error).toContain('Simulated IndexedDB disk failure');

      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc?.status).toBe('failed');
      expect(doc?.errorMessage).toContain('Simulated IndexedDB disk failure');

      indexSpy.mockRestore();
    });

    it('failed attempt to update an already successfully indexed document preserves old status, version, and chunks', async () => {
      // 1. Initial successful index with V1
      const initialRes = await autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Stable Document',
        transcript: sampleTranscript,
      });
      expect(initialRes.status).toBe('indexed');

      const initialDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(initialDoc!.status).toBe('indexed');
      expect(initialDoc!.cuesCount).toBe(2);
      expect(initialDoc!.chunksCount).toBeGreaterThan(0);
      const initialVersion = initialDoc!.transcriptVersion;

      // Verify original chunks are searchable
      const initialHits = await searchKnowledgeChunks('lexical search');
      expect(initialHits.length).toBeGreaterThan(0);

      // 2. Attempt to index V2 with content change, but indexing throws
      const updatedTranscript: Transcript = {
        ...sampleTranscript,
        cues: [{ idx: 0, fromMs: 0, toMs: 5000, content: 'Corrupted update attempt' }],
      };

      const indexSpy = vi
        .spyOn(knowledgeRepo, 'indexSourceTranscript')
        .mockRejectedValueOnce(new Error('QuotaExceeded during reindex'));

      const failRes = await autoIndexTranscript({
        video: { tid: 'youtube', vid: 'vid-test-1' },
        title: 'Attempted Update',
        transcript: updatedTranscript,
      });

      expect(failRes.status).toBe('failed');
      expect(failRes.error).toContain('QuotaExceeded during reindex');

      // 3. Document in IndexedDB MUST preserve old status ('indexed'), old version, and old chunks/cues count!
      const preservedDoc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(preservedDoc).not.toBeNull();
      expect(preservedDoc!.status).toBe('indexed');
      expect(preservedDoc!.transcriptVersion).toBe(initialVersion);
      expect(preservedDoc!.cuesCount).toBe(initialDoc!.cuesCount);
      expect(preservedDoc!.chunksCount).toBe(initialDoc!.chunksCount);
      expect(preservedDoc!.errorMessage).toContain('QuotaExceeded during reindex');
      expect(preservedDoc!.lastAttemptedVersion).toBeDefined();
      expect(preservedDoc!.lastAttemptedVersion).not.toBe(initialVersion);

      // Searchable chunks from original index are preserved!
      const hitsAfterFail = await searchKnowledgeChunks('lexical search');
      expect(hitsAfterFail.length).toBeGreaterThan(0);

      // Queryable status reports failure of the update attempt
      const queryStatus = await getAutoIndexStatus('youtube:vid-test-1');
      expect(queryStatus.status).toBe('failed');
      expect(queryStatus.error).toContain('QuotaExceeded during reindex');

      indexSpy.mockRestore();
    });
  });

  describe('Real ASR Persistence and Indexing Flow', () => {
    it('persists and finalizes auto-indexing before emitting done so client disconnect on done finds index already finalized', async () => {
      let asrEmitCallback!: (event: AsrPortEvent) => void;
      mockAsrStart.mockImplementationOnce(
        (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
          asrEmitCallback = emit;
          return Promise.resolve();
        },
      );

      const fake = createFakePort();
      // Simulate real useAsr: immediately disconnect port when 'done' is received
      let disconnectedOnDone = false;
      const originalPostMessage = fake.port.postMessage;
      fake.port.postMessage = vi.fn((msg: AsrPortEvent) => {
        originalPostMessage(msg);
        if (msg.type === 'done') {
          fake.disconnect();
          disconnectedOnDone = true;
        }
      });

      attachAsrPort(fake.port);

      // Start ASR
      fake.sendMessage({ type: 'start', tabId: 1 });
      await new Promise((r) => setTimeout(r, 10));

      expect(mockAsrStart).toHaveBeenCalledTimes(1);

      // Streaming incomplete slice cues
      asrEmitCallback({
        type: 'cues',
        cues: [{ idx: 0, fromMs: 0, toMs: 1500, content: 'Incomplete speech chunk' }],
      });

      // Assert incomplete cues are NOT indexed!
      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).toBeNull();

      // Final ASR transcript emitted with done
      const finalAsrTranscript: Transcript = {
        tid: 'youtube',
        vid: 'vid-test-1',
        source: 'asr',
        lang: 'en',
        fetchedAt: 5000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Complete speech recognition result' },
          { idx: 1, fromMs: 3000, toMs: 7000, content: 'Fully persisted into knowledge base' },
        ],
      };

      asrEmitCallback({ type: 'done', transcript: finalAsrTranscript });

      // Wait a tick for the async completion
      await new Promise((r) => setTimeout(r, 30));

      // Client disconnected immediately on done
      expect(disconnectedOnDone).toBe(true);

      // WITHOUT calling waitForPendingAutoIndex:
      // The index in IndexedDB is ALREADY finalized by the time done reached the client!
      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');
      expect(doc!.cuesCount).toBe(2);

      const hits = await searchKnowledgeChunks('Complete speech');
      expect(hits.length).toBeGreaterThan(0);
    });

    it('indexing failure during ASR done still emits done to client with queryable failure state', async () => {
      let asrEmitCallback!: (event: AsrPortEvent) => void;
      mockAsrStart.mockImplementationOnce(
        (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
          asrEmitCallback = emit;
          return Promise.resolve();
        },
      );

      const fake = createFakePort();
      let disconnectedOnDone = false;
      const originalPostMessage = fake.port.postMessage;
      fake.port.postMessage = vi.fn((msg: AsrPortEvent) => {
        originalPostMessage(msg);
        if (msg.type === 'done') {
          fake.disconnect();
          disconnectedOnDone = true;
        }
      });

      attachAsrPort(fake.port);

      fake.sendMessage({ type: 'start', tabId: 1 });
      await new Promise((r) => setTimeout(r, 10));

      // Mock indexSourceTranscript to reject
      const indexSpy = vi
        .spyOn(knowledgeRepo, 'indexSourceTranscript')
        .mockRejectedValueOnce(new Error('IndexedDB storage quota exceeded during ASR auto-index'));

      const finalAsrTranscript: Transcript = {
        tid: 'youtube',
        vid: 'vid-test-1',
        source: 'asr',
        lang: 'en',
        fetchedAt: 5000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Speech recognition content' }],
      };

      asrEmitCallback({ type: 'done', transcript: finalAsrTranscript });
      await new Promise((r) => setTimeout(r, 30));

      // 1. Port still receives done! Indexing failure does NOT convert ASR success into failure
      const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(1);
      expect(disconnectedOnDone).toBe(true);

      // 2. Transcript is persisted in storage and DB
      expect(await loadTranscript('youtube', 'vid-test-1')).toBeDefined();
      expect(await loadTranscriptFromDB({ tid: 'youtube', vid: 'vid-test-1' })).toBeDefined();

      // 3. Failure state is queryable
      const queryStatus = await getAutoIndexStatus('youtube:vid-test-1');
      expect(queryStatus.status).toBe('failed');
      expect(queryStatus.error).toContain('IndexedDB storage quota exceeded');

      const doc = await getKnowledgeDocument('doc_youtube:vid-test-1');
      expect(doc?.status).toBe('failed');
      expect(doc?.errorMessage).toContain('IndexedDB storage quota exceeded');

      indexSpy.mockRestore();
    });

    it('does not auto-index on ASR done when autoIndex is false', async () => {
      const current = await getSettings();
      await setSettings({
        ...current,
        knowledgeBase: { autoIndex: false },
      });

      let asrEmitCallback!: (event: AsrPortEvent) => void;
      mockAsrStart.mockImplementationOnce(
        (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
          asrEmitCallback = emit;
          return Promise.resolve();
        },
      );

      const fake = createFakePort();
      attachAsrPort(fake.port);

      fake.sendMessage({ type: 'start', tabId: 1 });
      await new Promise((r) => setTimeout(r, 10));

      const finalAsrTranscript: Transcript = {
        tid: 'youtube',
        vid: 'vid-test-1',
        source: 'asr',
        lang: 'en',
        fetchedAt: 5000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Speech recognition cue' }],
      };

      asrEmitCallback({ type: 'done', transcript: finalAsrTranscript });
      await waitForPendingAutoIndex('youtube:vid-test-1');

      // Transcript persisted to storage
      expect(await loadTranscript('youtube', 'vid-test-1')).toBeDefined();

      // But not auto-indexed
      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).toBeNull();
    });

    it('awaits durable transcript persistence before emitting done; persistence failure emits error not done', async () => {
      // Mock saveTranscriptToDB failure
      const dbSpy = vi
        .spyOn(transcriptsRepo, 'saveTranscriptToDB')
        .mockRejectedValueOnce(new Error('IndexedDB disk write failure'));

      let asrEmitCallback!: (event: AsrPortEvent) => void;
      mockAsrStart.mockImplementationOnce(
        (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
          asrEmitCallback = emit;
          return Promise.resolve();
        },
      );

      const fake = createFakePort();
      attachAsrPort(fake.port);

      fake.sendMessage({ type: 'start', tabId: 1 });
      await new Promise((r) => setTimeout(r, 10));

      const finalAsrTranscript: Transcript = {
        tid: 'youtube',
        vid: 'vid-asr-failure',
        source: 'asr',
        lang: 'en',
        fetchedAt: 5000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Speech recognition cue' }],
      };

      // Emit done from ASR session
      asrEmitCallback({ type: 'done', transcript: finalAsrTranscript });
      await new Promise((r) => setTimeout(r, 20));

      // MUST NOT have sent done!
      const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(0);

      // MUST have sent error!
      const errorEvents = fake.postedMessages.filter((e) => e.type === 'error');
      expect(errorEvents).toHaveLength(1);
      expect(errorEvents[0] && 'message' in errorEvents[0] ? errorEvents[0].message : '').toContain(
        'IndexedDB disk write failure',
      );

      // Active run was cleared: starting another run on the same port is permitted
      let secondCallback!: (event: AsrPortEvent) => void;
      mockAsrStart.mockImplementationOnce(
        (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
          secondCallback = emit;
          return Promise.resolve();
        },
      );

      fake.sendMessage({ type: 'start', tabId: 1 });
      await new Promise((r) => setTimeout(r, 10));

      expect(mockAsrStart).toHaveBeenCalledTimes(2);

      dbSpy.mockRestore();
    });
  });

  describe('Storage Cleanup integration', () => {
    it('resets auto-index state when knowledge storage is cleared', async () => {
      mockCapture.mockResolvedValueOnce({ ok: true, transcript: sampleTranscript });
      await handleMessage(
        { type: 'FETCH_TRANSCRIPT', tabId: 1 },
        {} as chrome.runtime.MessageSender,
      );

      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).not.toBeNull();

      // Clear knowledge
      const clearRes = await clearStorageData('knowledge');
      expect(clearRes.ok).toBe(true);

      expect(await getKnowledgeDocument('doc_youtube:vid-test-1')).toBeNull();

      const status = await getAutoIndexStatus('youtube:vid-test-1');
      expect(status.status).toBe('idle');
    });
  });

  describe('P6A: Project-membership triggered auto-index', () => {
    beforeEach(async () => {
      // P6A requires validating behavior with autoIndex disabled in settings
      const current = await getSettings();
      await setSettings({
        ...current,
        knowledgeBase: { autoIndex: false },
      });
    });

    it('indexes saved usable original transcript upon ADD_VIDEO_TO_PROJECT with autoIndex disabled, allowing immediate scoped retrieval', async () => {
      const transcript: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-add-1',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Quantum entanglement in physics research' },
          { idx: 1, fromMs: 3000, toMs: 6000, content: 'Bell test experiments and nonlocality' },
        ],
      };
      await saveTranscript(transcript);

      const project = await createProject('P6A Add Project');

      const addResponse = (await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-add-1',
            url: 'https://www.youtube.com/watch?v=vid-p6a-add-1',
            title: 'Quantum Physics Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Source;

      // Contract: ADD returns Source
      expect(addResponse).toBeDefined();
      expect(addResponse.id).toBeDefined();
      expect(addResponse.canonicalKey).toBe('video:youtube:vid-p6a-add-1');

      // Knowledge document exists
      const doc = await getKnowledgeDocument('doc_youtube:vid-p6a-add-1');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');

      // Scoped retrieval via searchKnowledge proves knowledge is retrievable within this project
      const scopedHits = await searchKnowledge('Quantum entanglement', { projectIds: [project.id] });
      expect(scopedHits.length).toBeGreaterThan(0);
      expect(scopedHits[0]!.source.id).toBe(addResponse.id);
      expect(scopedHits[0]!.projectIds).toContain(project.id);
      expect(scopedHits[0]!.chunk.content).toContain('Quantum entanglement');

      // Scoped retrieval for another project returns no hits
      const otherHits = await searchKnowledge('Quantum entanglement', { projectIds: ['unrelated-project-id'] });
      expect(otherHits).toEqual([]);
    });

    it('indexes saved transcript upon CREATE_PROJECT_WITH_VIDEO with autoIndex disabled, allowing immediate scoped retrieval', async () => {
      const transcript: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-create-1',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Photosynthesis light reactions in plant biology' },
          { idx: 1, fromMs: 3000, toMs: 6000, content: 'Chloroplast thylakoid electron transport chain' },
        ],
      };
      await saveTranscript(transcript);

      const createResponse = (await handleMessage(
        {
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: 'P6A Biology Project',
          description: 'Biology notes',
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-create-1',
            url: 'https://www.youtube.com/watch?v=vid-p6a-create-1',
            title: 'Photosynthesis Explained',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Project;

      // Contract: CREATE returns Project
      expect(createResponse).toBeDefined();
      expect(createResponse.id).toBeDefined();
      expect(createResponse.name).toBe('P6A Biology Project');

      // Knowledge document exists
      const doc = await getKnowledgeDocument('doc_youtube:vid-p6a-create-1');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');

      // Immediate scoped retrieval via searchKnowledge
      const scopedHits = await searchKnowledge('Photosynthesis light reactions', { projectIds: [createResponse.id] });
      expect(scopedHits.length).toBeGreaterThan(0);
      expect(scopedHits[0]!.projectIds).toContain(createResponse.id);
      expect(scopedHits[0]!.chunk.content).toContain('Photosynthesis light reactions');
    });

    it('resolves normally with no Knowledge doc when transcript is absent for ADD and CREATE', async () => {
      const project = await createProject('P6A Absent Transcript Project');

      // ADD_VIDEO_TO_PROJECT with absent transcript
      const addResponse = (await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-absent-add',
            url: 'https://www.youtube.com/watch?v=vid-absent-add',
            title: 'No Transcript Add Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Source;

      expect(addResponse).toBeDefined();
      expect(addResponse.id).toBeDefined();
      const addDoc = await getKnowledgeDocument('doc_youtube:vid-absent-add');
      expect(addDoc).toBeNull();
      const addHits = await searchKnowledge('anything', { projectIds: [project.id] });
      expect(addHits).toEqual([]);

      // CREATE_PROJECT_WITH_VIDEO with absent transcript
      const createResponse = (await handleMessage(
        {
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: 'P6A Absent Create Project',
          video: {
            tid: 'youtube',
            vid: 'vid-absent-create',
            url: 'https://www.youtube.com/watch?v=vid-absent-create',
            title: 'No Transcript Create Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Project;

      expect(createResponse).toBeDefined();
      expect(createResponse.id).toBeDefined();
      const createDoc = await getKnowledgeDocument('doc_youtube:vid-absent-create');
      expect(createDoc).toBeNull();
      const createHits = await searchKnowledge('anything', { projectIds: [createResponse.id] });
      expect(createHits).toEqual([]);
    });

    it('repeating ADD with same indexed transcript is a no-op that does not duplicate chunks or rewrite document', async () => {
      const transcript: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-dedupe',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Deterministic deduplication testing cue 1' },
          { idx: 1, fromMs: 3000, toMs: 6000, content: 'Deterministic deduplication testing cue 2' },
        ],
      };
      await saveTranscript(transcript);

      const projectA = await createProject('Project A');
      const projectB = await createProject('Project B');

      const videoInfo = {
        tid: 'youtube' as const,
        vid: 'vid-p6a-dedupe',
        url: 'https://www.youtube.com/watch?v=vid-p6a-dedupe',
        title: 'Dedupe Video',
        durationMs: 60_000,
      };

      // First ADD
      await handleMessage(
        { type: 'ADD_VIDEO_TO_PROJECT', projectId: projectA.id, video: videoInfo },
        {} as chrome.runtime.MessageSender,
      );

      const docBefore = await getKnowledgeDocument('doc_youtube:vid-p6a-dedupe');
      expect(docBefore).not.toBeNull();
      expect(docBefore!.status).toBe('indexed');
      const initialUpdatedAt = docBefore!.updatedAt;
      const initialChunksCount = docBefore!.chunksCount;

      const initialHits = await searchKnowledge('Deterministic deduplication', { projectIds: [projectA.id] });
      expect(initialHits.length).toBeGreaterThan(0);
      const initialChunkIds = initialHits.map((h) => h.chunk.id);

      // Advance clock slightly
      await new Promise((r) => setTimeout(r, 15));

      // Spy on indexSourceTranscript to verify it is NOT called on repeat ADD
      const indexSpy = vi.spyOn(knowledgeRepo, 'indexSourceTranscript');

      // Second ADD: add same video to project B
      await handleMessage(
        { type: 'ADD_VIDEO_TO_PROJECT', projectId: projectB.id, video: videoInfo },
        {} as chrome.runtime.MessageSender,
      );

      expect(indexSpy).not.toHaveBeenCalled();

      // Document was not rewritten
      const docAfter = await getKnowledgeDocument('doc_youtube:vid-p6a-dedupe');
      expect(docAfter!.updatedAt).toBe(initialUpdatedAt);
      expect(docAfter!.chunksCount).toBe(initialChunksCount);

      // Scoped retrieval works for BOTH projects without duplicate chunks
      const hitsProjectA = await searchKnowledge('Deterministic deduplication', { projectIds: [projectA.id] });
      const hitsProjectB = await searchKnowledge('Deterministic deduplication', { projectIds: [projectB.id] });
      expect(hitsProjectA.map((h) => h.chunk.id)).toEqual(initialChunkIds);
      expect(hitsProjectB.map((h) => h.chunk.id)).toEqual(initialChunkIds);

      // Total chunks matching query across both projects should not be doubled
      const hitsBoth = await searchKnowledge('Deterministic deduplication', {
        projectIds: [projectA.id, projectB.id],
      });
      expect(hitsBoth.map((h) => h.chunk.id)).toEqual(initialChunkIds);

      indexSpy.mockRestore();
    });

    it('falls back to IndexedDB original transcript when durable store does not have it', async () => {
      const transcript: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-db-only',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Database fallback transcript cue content' }],
      };
      // Only save to DB, not to chrome.storage
      await saveTranscriptToDB(transcript);

      const project = await createProject('P6A DB Fallback Project');
      await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-db-only',
            url: 'https://www.youtube.com/watch?v=vid-p6a-db-only',
            title: 'DB Fallback Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      );

      const hits = await searchKnowledge('Database fallback transcript', { projectIds: [project.id] });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.chunk.content).toContain('Database fallback transcript');
    });

    it('ignores translated transcript in storage and does not index it', async () => {
      const translated: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-translated',
        source: 'translated',
        lang: 'zh-CN',
        fetchedAt: 1000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Translated content should not be indexed' }],
      };
      await saveTranscript(translated);

      const project = await createProject('P6A Translated Ignore Project');
      await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-translated',
            url: 'https://www.youtube.com/watch?v=vid-p6a-translated',
            title: 'Translated Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      );

      const doc = await getKnowledgeDocument('doc_youtube:vid-p6a-translated');
      expect(doc).toBeNull();
      const hits = await searchKnowledge('Translated content', { projectIds: [project.id] });
      expect(hits).toEqual([]);
    });

    it('ignores translated in storage and falls back to original transcript in IndexedDB', async () => {
      const translated: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-hybrid',
        source: 'translated',
        lang: 'zh-CN',
        fetchedAt: 1000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Bilingual foreign subtitle track' }],
      };
      await saveTranscript(translated);

      const original: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-hybrid',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Original English transcript unique phrasing' }],
      };
      await saveTranscriptToDB(original);

      const project = await createProject('P6A Hybrid Project');
      await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-hybrid',
            url: 'https://www.youtube.com/watch?v=vid-p6a-hybrid',
            title: 'Hybrid Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      );

      const hits = await searchKnowledge('Original English transcript', { projectIds: [project.id] });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.chunk.content).toContain('Original English transcript unique phrasing');

      const transHits = await searchKnowledge('Bilingual foreign subtitle', { projectIds: [project.id] });
      expect(transHits).toEqual([]);
    });

    it('indexes storage-only original when newer storage-only translation exists and no IDB copy, enabling scoped retrieval of original', async () => {
      const original: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-storage-order',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Original stored English astrophysics stellar cosmology' },
        ],
      };
      // 1. Storage-only original saved first (no IDB copy)
      await saveTranscript(original);

      const translated: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-storage-order',
        source: 'translated',
        lang: 'zh',
        fetchedAt: 2000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Mandarin translated subtitles foreign words' },
        ],
      };
      // 2. Storage-only newer translated transcript saved second (no IDB copy)
      await saveTranscript(translated);

      // Verify no copy in IndexedDB
      const inDb = await loadTranscriptFromDB({ tid: 'youtube', vid: 'vid-p6a-storage-order' });
      expect(inDb).toBeNull();

      // Generic loadTranscript would return translated
      const newestInStorage = await loadTranscript('youtube', 'vid-p6a-storage-order');
      expect(newestInStorage?.source).toBe('translated');

      const project = await createProject('Storage Order Project');

      const addResponse = (await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-storage-order',
            url: 'https://www.youtube.com/watch?v=vid-p6a-storage-order',
            title: 'Astrophysics Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Source;

      expect(addResponse.id).toBeDefined();

      // Document is indexed with original language
      const doc = await getKnowledgeDocument('doc_youtube:vid-p6a-storage-order');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');
      expect(doc!.lang).toBe('en');

      // Scoped retrieval finds original content
      const hits = await searchKnowledge('astrophysics cosmology', { projectIds: [project.id] });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.chunk.content).toContain('Original stored English astrophysics stellar cosmology');

      // Scoped retrieval does not find translated content
      const transHits = await searchKnowledge('Mandarin foreign', { projectIds: [project.id] });
      expect(transHits).toEqual([]);
    });

    it('indexes storage-only older usable original when newer empty original exists and no IDB copy, giving immediate scoped retrieval', async () => {
      const olderUsable: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-empty-fallback',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [
          { idx: 0, fromMs: 0, toMs: 3000, content: 'Semiconductor microprocessor architecture design' },
        ],
      };
      // 1. Storage-only older usable original saved first (no IDB copy)
      await saveTranscript(olderUsable);

      const newerEmpty: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-empty-fallback',
        source: 'track',
        lang: 'fr',
        fetchedAt: 2000,
        cues: [],
      };
      // 2. Storage-only newer empty original saved second (no IDB copy)
      await saveTranscript(newerEmpty);

      // Verify no copy in IndexedDB
      const inDb = await loadTranscriptFromDB({ tid: 'youtube', vid: 'vid-p6a-empty-fallback' });
      expect(inDb).toBeNull();

      // Generic loadTranscript returns the newer empty one
      const newestInStorage = await loadTranscript('youtube', 'vid-p6a-empty-fallback');
      expect(newestInStorage?.lang).toBe('fr');
      expect(newestInStorage?.cues).toHaveLength(0);

      const project = await createProject('P6A Empty Fallback Project');

      const addResponse = (await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-empty-fallback',
            url: 'https://www.youtube.com/watch?v=vid-p6a-empty-fallback',
            title: 'Architecture Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Source;

      expect(addResponse.id).toBeDefined();

      // Document is indexed with the older usable original transcript
      const doc = await getKnowledgeDocument('doc_youtube:vid-p6a-empty-fallback');
      expect(doc).not.toBeNull();
      expect(doc!.status).toBe('indexed');
      expect(doc!.lang).toBe('en');

      // Scoped retrieval finds older usable original content
      const hits = await searchKnowledge('microprocessor architecture', { projectIds: [project.id] });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0]!.chunk.content).toContain('Semiconductor microprocessor architecture design');
    });

    it('preserves returned Source and durable project membership when loader throws during ADD', async () => {
      const project = await createProject('P6A ADD Loader Error Project');

      const loaderSpy = vi
        .spyOn(storage, 'loadOriginalTranscript')
        .mockRejectedValueOnce(new Error('Simulated loader crash'));

      const addResponse = (await handleMessage(
        {
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: project.id,
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-loader-err',
            url: 'https://www.youtube.com/watch?v=vid-p6a-loader-err',
            title: 'Loader Error Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Source;

      // Preserves returned Source
      expect(addResponse).toBeDefined();
      expect(addResponse.id).toBeDefined();

      // Preserves durable project membership in DB
      const memberSources = await listProjectSources(project.id);
      expect(memberSources.some((s) => s.id === addResponse.id)).toBe(true);

      loaderSpy.mockRestore();
    });

    it('preserves returned Project and durable project membership when indexing resolves ok:false during CREATE', async () => {
      const transcript: Transcript = {
        tid: 'youtube',
        vid: 'vid-p6a-create-fail',
        source: 'native',
        lang: 'en',
        fetchedAt: 1000,
        cues: [{ idx: 0, fromMs: 0, toMs: 3000, content: 'Create failure test cue' }],
      };
      await saveTranscript(transcript);

      // Mock indexSourceTranscript to reject, causing autoIndexTranscript to resolve ok: false
      const indexSpy = vi
        .spyOn(knowledgeRepo, 'indexSourceTranscript')
        .mockRejectedValueOnce(new Error('Simulated indexing pipeline failure'));

      const createResponse = (await handleMessage(
        {
          type: 'CREATE_PROJECT_WITH_VIDEO',
          name: 'P6A Create Fail Project',
          video: {
            tid: 'youtube',
            vid: 'vid-p6a-create-fail',
            url: 'https://www.youtube.com/watch?v=vid-p6a-create-fail',
            title: 'Create Fail Video',
            durationMs: 60_000,
          },
        },
        {} as chrome.runtime.MessageSender,
      )) as Project;

      // Preserves returned Project
      expect(createResponse).toBeDefined();
      expect(createResponse.id).toBeDefined();
      expect(createResponse.name).toBe('P6A Create Fail Project');

      // Preserves durable project in DB
      const projectInDb = await getProject(createResponse.id);
      expect(projectInDb).not.toBeNull();
      expect(projectInDb!.name).toBe('P6A Create Fail Project');

      // Preserves durable project membership in DB
      const memberSources = await listProjectSources(createResponse.id);
      expect(memberSources.length).toBe(1);
      expect(memberSources[0]!.video?.vid).toBe('vid-p6a-create-fail');

      indexSpy.mockRestore();
    });
  });
});
