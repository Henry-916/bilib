import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  TRANSLATE_PORT,
  type TranslatePortCommand,
  type TranslatePortEvent,
} from '@/core/messaging';
import * as transcriptsRepo from '@/core/repositories/transcripts';
import { loadTranscriptFromDB, saveTranscriptToDB } from '@/core/repositories/transcripts';
import { dbClear, STORES } from '@/core/db';

interface FakePort {
  name: string;
  onMessage: { addListener(listener: (command: TranslatePortCommand) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: unknown): void;
}

const onConnectListeners: Array<(port: FakePort) => void> = [];

const chromeMock = {
  runtime: {
    onInstalled: { addListener: vi.fn() },
    onStartup: { addListener: vi.fn() },
    onMessage: { addListener: vi.fn() },
    onConnect: {
      addListener: vi.fn((listener: (port: FakePort) => void) => {
        onConnectListeners.push(listener);
      }),
    },
    getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
  },
  storage: {
    local: {
      onChanged: { addListener: vi.fn() },
      get: vi.fn(async () => ({})),
      set: vi.fn(async () => {}),
    },
  },
  sidePanel: { setPanelBehavior: vi.fn(() => Promise.resolve()) },
  tabs: {
    onUpdated: { addListener: vi.fn() },
    onRemoved: { addListener: vi.fn() },
    query: vi.fn(async () => []),
    sendMessage: vi.fn(async () => null),
    update: vi.fn(async () => {}),
  },
  scripting: {
    unregisterContentScripts: vi.fn(async () => {}),
    registerContentScripts: vi.fn(async () => {}),
  },
};

vi.stubGlobal('chrome', chromeMock);
vi.stubGlobal('defineBackground', (entrypoint: () => void) => entrypoint);

const getSettings = vi.fn();
vi.mock('@/core/storage', () => ({
  clearTranscriptCache: vi.fn(),
  getSettings,
  loadTranscript: vi.fn(),
  loadVideoInfo: vi.fn(),
  saveTranscript: vi.fn(),
  saveVideoInfo: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

const { default: startBackground } = await import('@/entrypoints/background');
(startBackground as unknown as () => void)();

function sseResponse(chunks: string[], init: ResponseInit = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, ...init });
}

const data = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

function stubFetch(response: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const fetchMock = vi.fn().mockImplementation(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function settings() {
  return {
    ...DEFAULT_SETTINGS,
    providers: [
      { id: 'provider-1', name: 'Provider 1', baseURL: 'https://example.com', apiKey: 'key', model: 'model' },
    ],
    activeProviderId: 'provider-1',
  };
}

describe('TRANSLATE_PORT real background flow with adversarial deferred persistence', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await dbClear(STORES.transcripts);
    getSettings.mockResolvedValue(settings());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects stale task A from committing or emitting terminal when task B starts for SAME video and targetLang with different fingerprint', async () => {
    let resolveSaveA!: () => void;
    const saveAPromise = new Promise<void>((resolve) => {
      resolveSaveA = resolve;
    });

    const realSave = transcriptsRepo.saveTranscriptToDB;
    const saveSpy = vi.spyOn(transcriptsRepo, 'saveTranscriptToDB').mockImplementation(async (t, isCurrentOwner) => {
      if (t.originalFingerprint === 'fp-A') {
        // Adversarial stall: Task A enters save and pauses
        await saveAPromise;
      }
      return realSave(t, isCurrentOwner);
    });

    stubFetch(async (_input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (body.includes('Source A')) {
        return sseResponse([
          data({ choices: [{ delta: { content: '[0] 译文 A' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '[0] 译文 B' }, finish_reason: 'stop' }] }),
      ]);
    });

    let onMessage: ((command: TranslatePortCommand) => void) | undefined;
    const emittedEvents: TranslatePortEvent[] = [];
    const port: FakePort = {
      name: TRANSLATE_PORT,
      onMessage: {
        addListener: (listener) => {
          onMessage = listener;
        },
      },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (event) => emittedEvents.push(event as TranslatePortEvent),
    };

    onConnectListeners[0]!(port);

    const videoRef = { tid: 'youtube' as const, vid: 'same-video-id' };

    // 1. Task A starts for (same-video-id, zh-CN, fp-A)
    onMessage!({
      type: 'start',
      videoRef,
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Source A' }],
      targetLang: 'zh-CN',
      originalFingerprint: 'fp-A',
    });

    // Wait until Task A finishes batchTranslate and enters saveTranscriptToDB
    await vi.waitFor(() => {
      expect(saveSpy).toHaveBeenCalledTimes(1);
    });

    // 2. Task B starts for SAME videoRef and SAME targetLang, but different fingerprint 'fp-B'
    onMessage!({
      type: 'start',
      videoRef,
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Source B' }],
      targetLang: 'zh-CN',
      originalFingerprint: 'fp-B',
    });

    // Task B completes translation, commits to IndexedDB, and emits done
    await vi.waitFor(() => {
      const doneEvent = emittedEvents.find((e) => e.type === 'done');
      expect(doneEvent).toBeDefined();
      expect((doneEvent as { type: 'done'; transcript: any }).transcript.originalFingerprint).toBe('fp-B');
    });

    // Verify Task B committed to real IndexedDB
    const inDbAfterB = await loadTranscriptFromDB(videoRef, undefined, 'zh-CN', 'translated', 'fp-B');
    expect(inDbAfterB).not.toBeNull();
    expect(inDbAfterB?.cues[0]?.content).toBe('译文 B');
    expect(inDbAfterB?.originalFingerprint).toBe('fp-B');

    // 3. Now resolve Task A's stalled save
    resolveSaveA();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Stale Task A must NEVER overwrite Task B in IndexedDB
    const inDbAfterAStall = await loadTranscriptFromDB(videoRef, undefined, 'zh-CN', 'translated', 'fp-B');
    expect(inDbAfterAStall).not.toBeNull();
    expect(inDbAfterAStall?.cues[0]?.content).toBe('译文 B');
    expect(inDbAfterAStall?.originalFingerprint).toBe('fp-B');

    // Stale Task A must NOT exist in DB
    const inDbFpA = await loadTranscriptFromDB(videoRef, undefined, 'zh-CN', 'translated', 'fp-A');
    expect(inDbFpA).toBeNull();

    // Stale Task A must NOT have emitted done or error after B started
    const doneEvents = emittedEvents.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect((doneEvents[0] as { type: 'done'; transcript: any }).transcript.originalFingerprint).toBe('fp-B');
    expect(emittedEvents.some((e) => e.type === 'error')).toBe(false);
  });
});
