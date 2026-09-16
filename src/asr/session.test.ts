import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrPortEvent, PageVideo, Settings } from '@/core/messaging';
import {
  start,
  stop,
  handleSlice,
  getActiveSessionForTest,
  resetSessionForTest,
  createTimelineState,
  reduceMediaEvent,
  handleMediaEvent,
  MAX_WHOLE_FILE_DURATION_MS,
  type VideoRevalidator,
  type SessionStartOptions,
} from './session';
import type { AsrMediaEventMessage, AsrMediaSnapshot, MediaSegmentMeta } from './protocol';
import { fetchMeta, BilibiliApiTimeoutError } from '@/capture/adapters/bilibili';
import { fetchBilibiliAudio, SizeError, AudioDownloadTimeoutError, MAX_RAW_AUDIO_BYTES } from './audio-source';

const transcribeMock = vi.fn();
vi.mock('./transcribe', () => ({
  transcribe: (...args: unknown[]) => transcribeMock(...args),
  AsrHttpError: class AsrHttpError extends Error {
    isFatal = false;
  },
}));

vi.mock('@/capture/adapters/bilibili', () => ({
  fetchMeta: vi.fn(),
  BilibiliApiTimeoutError: class BilibiliApiTimeoutError extends Error {
    constructor(readonly stage: string, message: string) {
      super(message);
      this.name = 'BilibiliApiTimeoutError';
    }
  },
}));

vi.mock('./audio-source', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./audio-source')>();
  return {
    ...actual,
    fetchBilibiliAudio: vi.fn(),
  };
});

const defaultSettings = {
  asr: {
    enabled: true,
    baseURL: 'https://example.com',
    apiKey: 'secret',
    model: 'qwen-audio-3.0-asr-flash',
    language: 'auto' as const,
  },
} as unknown as Settings;

const defaultPage: PageVideo = {
  tid: 'youtube',
  vid: 'vid-1',
  url: 'https://youtube.com/watch?v=1',
  title: 'Video Title',
  durationMs: 60_000,
  currentMs: 0,
  paused: false,
};

describe('ASR Session Lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionForTest();
  });

  it('(a) stop while ensureOffscreen is awaiting: resuming does not send OFF_START', async () => {
    let resolveGetContexts!: (val: unknown[]) => void;
    const getContextsPromise = new Promise<unknown[]>((resolve) => {
      resolveGetContexts = resolve;
    });

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockReturnValue(getContextsPromise),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        createDocument: vi.fn().mockResolvedValue(undefined),
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn(),
      },
    });

    const events: AsrPortEvent[] = [];
    const startPromise = start(1, defaultPage, defaultSettings, (e) => events.push(e));

    // User stops while ensureOffscreen is pending
    await stop({ mode: 'cancel' });

    // Now ensureOffscreen resolves
    resolveGetContexts([]);
    await startPromise;

    // Verify: OFF_START was never sent
    const offStartCalls = sendMessageMock.mock.calls.filter(
      (call: unknown[]) => (call[0] as { type?: string } | undefined)?.type === 'OFF_START',
    );
    expect(offStartCalls).toHaveLength(0);
    expect(closeDocumentMock).toHaveBeenCalled();
  });

  it('(a-2) stop while getMediaStreamId is awaiting: resuming does not send OFF_START', async () => {
    let streamCallback!: (id: string) => void;

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        createDocument: vi.fn().mockResolvedValue(undefined),
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => {
          streamCallback = cb;
        }),
      },
    });

    const events: AsrPortEvent[] = [];
    const startPromise = start(1, defaultPage, defaultSettings, (e) => events.push(e));

    await new Promise((r) => setTimeout(r, 0));
    expect(streamCallback).toBeDefined();

    // User stops while getMediaStreamId is awaiting callback
    await stop({ mode: 'cancel' });

    // Now tabCapture callback executes
    streamCallback('stream-tab-id');
    await startPromise;

    // Verify: OFF_START was never sent
    const offStartCalls = sendMessageMock.mock.calls.filter(
      (call: unknown[]) => (call[0] as { type?: string } | undefined)?.type === 'OFF_START',
    );
    expect(offStartCalls).toHaveLength(0);
    expect(closeDocumentMock).toHaveBeenCalled();
  });

  it('(c) A stop, B start: delayed slice from A is rejected and does not trigger transcribe for B', async () => {
    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    transcribeMock.mockResolvedValue([
      { idx: 0, fromMs: 0, toMs: 1000, content: 'B audio' },
    ]);

    // Start Session A
    const eventsA: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsA.push(e));
    const sessionA = getActiveSessionForTest();
    const runIdA = sessionA!.runId;
    expect(runIdA).toBeDefined();

    // Stop Session A
    await stop({ mode: 'cancel' });

    // Start Session B
    const eventsB: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsB.push(e));
    const sessionB = getActiveSessionForTest();
    const runIdB = sessionB!.runId;
    expect(runIdB).not.toBe(runIdA);

    transcribeMock.mockClear();

    // Delayed slice from Session A arrives
    const dummyBase64 = btoa('audio-data-A');
    const sliceFromA = {
      type: 'ASR_SLICE' as const,
      runId: runIdA,
      index: 0,
      startedAt: Date.now(),
      mimeType: 'audio/webm',
      base64: dummyBase64,
    };

    const response = await handleSlice(sliceFromA);
    expect(response.ok).toBe(false);
    expect(response.ignored).toBe(true);
    expect(transcribeMock).not.toHaveBeenCalled();

    // Session B cues must remain empty
    expect(sessionB!.cues).toEqual([]);
  });

  it('(e) flush waits for pending slice before emitting done', async () => {
    let resolveTranscribe!: (cues: unknown[]) => void;
    const transcribePromise = new Promise((resolve) => {
      resolveTranscribe = resolve;
    });
    transcribeMock.mockReturnValue(transcribePromise);

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e));
    const session = getActiveSessionForTest()!;

    // Send a slice into handleSlice
    const slicePromise = handleSlice({
      type: 'ASR_SLICE',
      runId: session.runId,
      index: 0,
      startedAt: 1000,
      mimeType: 'audio/webm',
      base64: btoa('test'),
    });

    // User initiates flush stop while transcribe is still pending
    let stopFinished = false;
    const stopPromise = stop({ mode: 'flush' }).then(() => {
      stopFinished = true;
    });

    // stop must NOT have finished yet because transcribe is in-flight
    await new Promise((r) => setTimeout(r, 10));
    expect(stopFinished).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);

    // Now transcribe resolves
    resolveTranscribe([{ idx: 0, fromMs: 0, toMs: 1000, content: 'transcribed' }]);
    await slicePromise;
    await stopPromise;

    expect(stopFinished).toBe(true);
    const doneEvent = events.find((e) => e.type === 'done');
    expect(doneEvent).toBeDefined();
    if (doneEvent && doneEvent.type === 'done') {
      expect(doneEvent.transcript.cues).toHaveLength(1);
      expect(doneEvent.transcript.cues[0]!.content).toBe('transcribed');
    }
  });

  it('(f) cancel does not wait for flush, and repeated stop does not emit double done', async () => {
    let resolveTranscribe!: (cues: unknown[]) => void;
    const transcribePromise = new Promise((resolve) => {
      resolveTranscribe = resolve;
    });
    transcribeMock.mockReturnValue(transcribePromise);

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e));
    const session = getActiveSessionForTest()!;

    // In-flight slice
    void handleSlice({
      type: 'ASR_SLICE',
      runId: session.runId,
      index: 0,
      startedAt: 1000,
      mimeType: 'audio/webm',
      base64: btoa('test'),
    });

    // Cancel immediately: should not wait for transcribe
    let cancelFinished = false;
    const cancelPromise = stop({ mode: 'cancel' }).then(() => {
      cancelFinished = true;
    });

    await cancelPromise;
    expect(cancelFinished).toBe(true);

    // It emitted error/cancellation immediately without waiting for transcribe
    expect(events.some((e) => e.type === 'error')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(false);

    // Repeated stop calls
    await stop({ mode: 'cancel' });
    await stop({ mode: 'flush' });

    // Terminal events count must be exactly 1
    const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEvents).toHaveLength(1);

    resolveTranscribe([]);
  });

  it('repeated flush stop calls return the same promise and emit done only once', async () => {
    transcribeMock.mockResolvedValue([
      { idx: 0, fromMs: 0, toMs: 1000, content: 'done cue' },
    ]);

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e));
    const session = getActiveSessionForTest()!;

    await handleSlice({
      type: 'ASR_SLICE',
      runId: session.runId,
      index: 0,
      startedAt: 1000,
      mimeType: 'audio/webm',
      base64: btoa('test'),
    });

    const stop1 = stop({ mode: 'flush' });
    const stop2 = stop({ mode: 'flush' });
    await Promise.all([stop1, stop2]);

    await stop({ mode: 'flush' });

    const doneEvents = events.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
  });

  it('初始化阶段 flush-stop 发送且仅发送一个 terminal (error "已取消。")', async () => {
    let resolveGetContexts!: (val: unknown[]) => void;
    const getContextsPromise = new Promise<unknown[]>((resolve) => {
      resolveGetContexts = resolve;
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockReturnValue(getContextsPromise),
        sendMessage: vi.fn().mockResolvedValue({ ok: true }),
        lastError: null,
      },
      offscreen: {
        createDocument: vi.fn().mockResolvedValue(undefined),
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn(),
      },
    });

    const events: AsrPortEvent[] = [];
    const startPromise = start(1, defaultPage, defaultSettings, (e) => events.push(e));

    // Stop with flush while in ensureOffscreen
    await stop({ mode: 'flush' });

    resolveGetContexts([]);
    await startPromise;

    const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]).toEqual({
      type: 'error',
      message: '已取消。',
    });
  });

  it('A teardown pending 时 B 不得启动，且 A teardown 完成后不得关闭 B', async () => {
    let resolveOffStop!: (val: unknown) => void;
    const offStopPromise = new Promise((resolve) => {
      resolveOffStop = resolve;
    });

    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
      if (msg?.type === 'OFF_STOP') return offStopPromise;
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    // Start Session A
    const eventsA: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsA.push(e), 'run-A');
    expect(getActiveSessionForTest()?.runId).toBe('run-A');

    // Initiate stop for Session A (teardown in flight)
    const stopPromiseA = stop({ mode: 'flush', targetRunId: 'run-A' });

    // Session A is in teardown: active is still not null!
    expect(getActiveSessionForTest()?.runId).toBe('run-A');

    // Attempt to start Session B while A is in teardown
    const eventsB: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsB.push(e), 'run-B');

    // Session B must be rejected!
    expect(eventsB).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });
    expect(getActiveSessionForTest()?.runId).toBe('run-A');

    // Complete Session A's teardown
    resolveOffStop({ ok: true, flushed: true });
    await stopPromiseA;

    expect(getActiveSessionForTest()).toBeNull();
    expect(closeDocumentMock).toHaveBeenCalledTimes(1);

    // Now Session B can start
    closeDocumentMock.mockClear();
    const eventsB2: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsB2.push(e), 'run-B');
    expect(getActiveSessionForTest()?.runId).toBe('run-B');

    // Old A teardown does not close B
    expect(closeDocumentMock).not.toHaveBeenCalled();
    await stop({ mode: 'cancel', targetRunId: 'run-B' });
  });

  it('flush-stop 尾片失败且无 cues 时不静默 finish，而是 emit error', async () => {
    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
      if (msg?.type === 'OFF_STOP') {
        return Promise.resolve({ ok: false, flushed: false, error: 'tail slice delivery failed' });
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e));

    await stop({ mode: 'flush' });

    // Must NOT emit done
    expect(events.some((e) => e.type === 'done')).toBe(false);
    // Must emit error
    const errorEvent = events.find((e) => e.type === 'error');
    expect(errorEvent).toBeDefined();
    expect((errorEvent as { message: string }).message).toContain('tail slice delivery failed');
  });

  it('final ack pending 时 cancel 不等 60s，资源释放且绝不发 done', async () => {
    let resolveOffStopFlush!: (val: unknown) => void;
    const offStopFlushPromise = new Promise((resolve) => {
      resolveOffStopFlush = resolve;
    });

    const offStopMessages: Array<{ type: string; flush: boolean }> = [];
    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);

    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; flush?: boolean }) => {
      if (msg?.type === 'OFF_STOP') {
        offStopMessages.push(msg as { type: string; flush: boolean });
        if (msg.flush) return offStopFlushPromise; // pending flush ack
        return Promise.resolve({ ok: true }); // immediate cancel ack
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-flush-cancel');

    // Flush initiated
    void stop({ mode: 'flush', targetRunId: 'run-flush-cancel' });
    expect(offStopMessages).toContainEqual(expect.objectContaining({ type: 'OFF_STOP', flush: true }));

    // Now port disconnect / cancel supersedes the pending flush
    let cancelDone = false;
    const cancelPromise = stop({ mode: 'cancel', targetRunId: 'run-flush-cancel' }).then(() => {
      cancelDone = true;
    });

    // Cancel must finish immediately without awaiting the flush promise!
    await cancelPromise;
    expect(cancelDone).toBe(true);

    // Cancel message with flush: false was sent to offscreen
    expect(offStopMessages).toContainEqual(expect.objectContaining({ type: 'OFF_STOP', flush: false }));
    expect(closeDocumentMock).toHaveBeenCalled();

    // Now the delayed flush ack finally resolves
    resolveOffStopFlush({ ok: true, flushed: true });
    await new Promise((r) => setTimeout(r, 10));

    // Must NOT have emitted done! Terminal event must only be error / cancel
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]).toEqual({ type: 'error', message: '已取消。' });
  });

  it('正常 slice pending 时 cancel: transcribe abort 且不加 cues、不发 done', async () => {
    let resolveTranscribe!: (cues: unknown[]) => void;
    const transcribePromise = new Promise((resolve) => {
      resolveTranscribe = resolve;
    });
    transcribeMock.mockReturnValue(transcribePromise);

    const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-slice-cancel');
    const session = getActiveSessionForTest()!;

    // Send in-flight normal slice
    const slicePromise = handleSlice({
      type: 'ASR_SLICE',
      runId: 'run-slice-cancel',
      index: 0,
      startedAt: 1000,
      mimeType: 'audio/webm',
      base64: btoa('test'),
    });

    // Cancel while transcribe is in-flight
    await stop({ mode: 'cancel', targetRunId: 'run-slice-cancel' });

    // Now transcribe completes
    resolveTranscribe([{ idx: 0, fromMs: 0, toMs: 1000, content: 'late cue' }]);
    const sliceResp = await slicePromise;

    expect(sliceResp.ok).toBe(false);
    expect(session.cues).toEqual([]);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('cancel 与 final ack 同一轮竞争无双 terminal', async () => {
    let resolveOffStop!: (val: unknown) => void;
    const offStopPromise = new Promise((resolve) => {
      resolveOffStop = resolve;
    });

    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; flush?: boolean }) => {
      if (msg?.type === 'OFF_STOP' && msg.flush) return offStopPromise;
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: vi.fn().mockResolvedValue(undefined),
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-race');

    // Flush initiated
    const flushPromise = stop({ mode: 'flush', targetRunId: 'run-race' });

    // Cancel called and final ack resolves in the same tick
    const cancelPromise = stop({ mode: 'cancel', targetRunId: 'run-race' });
    resolveOffStop({ ok: true, flushed: true });

    await Promise.all([flushPromise, cancelPromise]);

    const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEvents).toHaveLength(1);
  });

  it('cancel 时 OFF_STOP response pending 时 closeDocument 不得被调用，settled 后才 close', async () => {
    let resolveOffStopCancel!: (val: unknown) => void;
    const offStopCancelPromise = new Promise((resolve) => {
      resolveOffStopCancel = resolve;
    });

    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
      if (msg?.type === 'OFF_STOP') {
        return offStopCancelPromise;
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-cancel-order');

    // Trigger cancel
    const cancelPromise = stop({ mode: 'cancel', targetRunId: 'run-cancel-order' });

    // While OFF_STOP response is pending, closeDocument must NOT have been called!
    await new Promise((r) => setTimeout(r, 10));
    expect(closeDocumentMock).not.toHaveBeenCalled();

    // Now OFF_STOP settles
    resolveOffStopCancel({ ok: true });
    await cancelPromise;

    // After OFF_STOP settles, closeDocument is called
    expect(closeDocumentMock).toHaveBeenCalledTimes(1);
    expect(getActiveSessionForTest()).toBeNull();
  });

  it('session 在 OFF_START response pending 时 flush-stop: 延迟 response 后无 "正在边播边识别" stage 且 offscreen 被清理', async () => {
    let resolveOffStart!: (val: unknown) => void;
    const offStartPromise = new Promise((resolve) => {
      resolveOffStart = resolve;
    });

    const offMessages: Array<{ type: string; runId?: string; flush?: boolean }> = [];
    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);

    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; runId?: string; flush?: boolean }) => {
      offMessages.push(msg as { type: string; runId?: string; flush?: boolean });
      if (msg?.type === 'OFF_START') {
        return offStartPromise;
      }
      return Promise.resolve({ ok: true, flushed: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    const events: AsrPortEvent[] = [];
    const startPromise = start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-start-stop-race');

    // Wait until OFF_START is sent
    await new Promise((r) => setTimeout(r, 10));
    expect(offMessages).toContainEqual(expect.objectContaining({ type: 'OFF_START', runId: 'run-start-stop-race' }));

    // While OFF_START is pending, user clicks flush-stop
    const stopPromise = stop({ mode: 'flush', targetRunId: 'run-start-stop-race' });

    // Now OFF_START resolves late
    resolveOffStart({ ok: true });
    await startPromise;
    await stopPromise;

    // Verify: stage message "正在边播边识别" was NEVER emitted!
    const stageEvents = events.filter((e) => e.type === 'stage');
    expect(stageEvents.some((s) => (s as { text: string }).text.includes('正在边播边识别'))).toBe(false);

    // Offscreen got matching cleanup OFF_STOP
    expect(offMessages).toContainEqual(
      expect.objectContaining({ type: 'OFF_STOP', runId: 'run-start-stop-race' }),
    );
    expect(closeDocumentMock).toHaveBeenCalled();
  });

  it('flush 期间被 cancel 替代后，即使 flush response 先 settle，旧 flush 也绝不释放 active 或 closeOffscreen，直到 cancel response 和 close settle', async () => {
    let resolveOffStopFlush!: (val: unknown) => void;
    const offStopFlushPromise = new Promise((resolve) => {
      resolveOffStopFlush = resolve;
    });

    let resolveOffStopCancel!: (val: unknown) => void;
    const offStopCancelPromise = new Promise((resolve) => {
      resolveOffStopCancel = resolve;
    });

    let resolveCloseDocument!: () => void;
    const closeDocumentPromise = new Promise<void>((resolve) => {
      resolveCloseDocument = resolve;
    });

    const offMessages: Array<{ type: string; runId?: string; flush?: boolean }> = [];
    const closeDocumentMock = vi.fn().mockImplementation(() => closeDocumentPromise);

    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; flush?: boolean; runId?: string }) => {
      if (msg?.type === 'OFF_STOP') {
        offMessages.push(msg as { type: string; flush: boolean; runId?: string });
        if (msg.flush) return offStopFlushPromise;
        return offStopCancelPromise;
      }
      if (msg?.type === 'OFF_START') {
        offMessages.push(msg as { type: string; flush?: boolean; runId?: string });
        return Promise.resolve({ ok: true });
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    // 1. A 录音后开始 flush，阻塞 OFF_STOP {flush:true} response
    const eventsA: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsA.push(e), 'run-A');
    expect(getActiveSessionForTest()?.runId).toBe('run-A');

    const flushPromiseA = stop({ mode: 'flush', targetRunId: 'run-A' });
    expect(offMessages).toContainEqual(expect.objectContaining({ type: 'OFF_STOP', runId: 'run-A', flush: true }));

    // 2. 发 cancel，阻塞 OFF_STOP {flush:false} response
    const cancelPromiseA = stop({ mode: 'cancel', targetRunId: 'run-A' });
    expect(offMessages).toContainEqual(expect.objectContaining({ type: 'OFF_STOP', runId: 'run-A', flush: false }));

    // 3. 先放行 flush response；断言 A 仍为 active，尝试 B start 被拒绝（不得发送 OFF_START），没有 done 或双 terminal，未发生可影响 B 的单例释放
    resolveOffStopFlush({ ok: true, flushed: true });
    await new Promise((r) => setTimeout(r, 10));

    expect(getActiveSessionForTest()?.runId).toBe('run-A');
    expect(closeDocumentMock).not.toHaveBeenCalled();

    const eventsB: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsB.push(e), 'run-B');
    expect(eventsB).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });
    expect(offMessages.some((m) => m.type === 'OFF_START' && m.runId === 'run-B')).toBe(false);
    expect(eventsA.some((e) => e.type === 'done')).toBe(false);
    const terminalEventsA = eventsA.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEventsA).toHaveLength(1);
    expect(terminalEventsA[0]).toEqual({ type: 'error', message: '已取消。' });

    // 4. 再放行 cancel response 和 close；断言 A 才释放；B 此后可以启动；任何迟到 flush continuation 不改变 B
    resolveOffStopCancel({ ok: true });
    resolveCloseDocument();
    await Promise.all([flushPromiseA, cancelPromiseA]);

    expect(getActiveSessionForTest()).toBeNull();
    expect(closeDocumentMock).toHaveBeenCalledTimes(1);

    closeDocumentMock.mockClear();
    closeDocumentMock.mockResolvedValue(undefined);
    const eventsB2: AsrPortEvent[] = [];
    await start(1, defaultPage, defaultSettings, (e) => eventsB2.push(e), 'run-B');
    expect(getActiveSessionForTest()?.runId).toBe('run-B');
    expect(offMessages.some((m) => m.type === 'OFF_START' && m.runId === 'run-B')).toBe(true);

    await new Promise((r) => setTimeout(r, 10));
    expect(getActiveSessionForTest()?.runId).toBe('run-B');
    expect(closeDocumentMock).not.toHaveBeenCalled();

    await stop({ mode: 'cancel', targetRunId: 'run-B' });
  });

  it('OFF_START pending 期间用户调用 flush-stop: 延迟 response 后无额外 OFF_STOP {flush:false}，无正在边播边识别 stage，尾片 flush 不被取消', async () => {
    let resolveOffStart!: (val: unknown) => void;
    const offStartPromise = new Promise((resolve) => {
      resolveOffStart = resolve;
    });

    let resolveOffStopFlush!: (val: unknown) => void;
    const offStopFlushPromise = new Promise((resolve) => {
      resolveOffStopFlush = resolve;
    });

    const offMessages: Array<{ type: string; runId?: string; flush?: boolean }> = [];
    const closeDocumentMock = vi.fn().mockResolvedValue(undefined);

    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; runId?: string; flush?: boolean }) => {
      offMessages.push(msg as { type: string; runId?: string; flush?: boolean });
      if (msg?.type === 'OFF_START') {
        return offStartPromise;
      }
      if (msg?.type === 'OFF_STOP') {
        if (msg.flush) return offStopFlushPromise;
        return Promise.resolve({ ok: true, flushed: false });
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        getURL: vi.fn().mockReturnValue('offscreen.html'),
        getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
        sendMessage: sendMessageMock,
        lastError: null,
      },
      offscreen: {
        closeDocument: closeDocumentMock,
      },
      tabCapture: {
        getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')),
      },
    });

    transcribeMock.mockResolvedValue([
      { idx: 0, fromMs: 0, toMs: 1000, content: 'tail slice cue' },
    ]);

    const events: AsrPortEvent[] = [];
    const startPromise = start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-flush-race-test');

    // Wait until OFF_START is sent
    await new Promise((r) => setTimeout(r, 10));
    expect(offMessages).toContainEqual(expect.objectContaining({ type: 'OFF_START', runId: 'run-flush-race-test' }));

    // While OFF_START response is pending, user calls flush-stop
    const stopPromise = stop({ mode: 'flush', targetRunId: 'run-flush-race-test' });

    // Verify flush stop sent OFF_STOP { flush: true }
    expect(offMessages).toContainEqual(expect.objectContaining({ type: 'OFF_STOP', runId: 'run-flush-race-test', flush: true }));

    // Simulate offscreen delivering the final tail slice during flush
    await handleSlice({
      type: 'ASR_SLICE',
      runId: 'run-flush-race-test',
      index: 0,
      startedAt: 1000,
      mimeType: 'audio/webm',
      base64: btoa('tail-audio'),
      final: true,
    });

    // Resolve OFF_STOP flush response
    resolveOffStopFlush({ ok: true, flushed: true });

    // Now release late OFF_START response
    resolveOffStart({ ok: true });
    await startPromise;
    await stopPromise;

    // Assertions:
    // 1. NO erroneous OFF_STOP { flush: false } was sent by the late OFF_START continuation!
    const cancelStopCalls = offMessages.filter((m) => m.type === 'OFF_STOP' && m.flush === false);
    expect(cancelStopCalls).toHaveLength(0);

    // 2. Stage message "正在边播边识别" was NEVER emitted!
    const stageEvents = events.filter((e) => e.type === 'stage');
    expect(stageEvents.some((s) => (s as { text: string }).text.includes('正在边播边识别'))).toBe(false);

    // 3. Exactly one expected terminal: done (tail slice was preserved and not cancelled)
    const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
    expect(terminalEvents).toHaveLength(1);
    expect(terminalEvents[0]?.type).toBe('done');
    if (terminalEvents[0]?.type === 'done') {
      expect(terminalEvents[0].transcript.cues).toEqual([
        expect.objectContaining({ content: 'tail slice cue' }),
      ]);
    }
  });

  /* ------------------------------------------------ Phase 2 Reducer & Alignment Tests */

  describe('Media Timeline State & Reducer', () => {
    const defaultSnapshot: AsrMediaSnapshot = {
      currentMs: 10_000,
      paused: false,
      seeking: false,
      playbackRate: 1.0,
      durationMs: 60_000,
    };

    it('initial snapshot state: playing creates segment 0, paused/seeking creates no initial segment', () => {
      // 1. Playing snapshot
      const initialSeg: MediaSegmentMeta = {
        segmentId: 0,
        mediaStartMs: 10_000,
        playbackRate: 1.0,
        anchorAt: 1000,
      };
      const playingState = createTimelineState('obs-1', defaultSnapshot, initialSeg);
      expect(playingState.suspended).toBe(false);
      expect(playingState.activeSegment).toEqual(initialSeg);
      expect(playingState.nextSegmentId).toBe(1);
      expect(playingState.knownSegments.get(0)).toEqual(initialSeg);

      // 2. Paused snapshot
      const pausedState = createTimelineState('obs-1', { ...defaultSnapshot, paused: true }, null);
      expect(pausedState.suspended).toBe(true);
      expect(pausedState.activeSegment).toBeNull();
      expect(pausedState.nextSegmentId).toBe(0);
      expect(pausedState.knownSegments.size).toBe(0);

      // 3. Seeking snapshot
      const seekingState = createTimelineState('obs-1', { ...defaultSnapshot, seeking: true }, null);
      expect(seekingState.suspended).toBe(true);
      expect(seekingState.activeSegment).toBeNull();
      expect(seekingState.nextSegmentId).toBe(0);
    });

    it('dedupes observerId and eventSeq (ignores mismatched observer or duplicate/out-of-order seq)', () => {
      const seg0: MediaSegmentMeta = {
        segmentId: 0,
        mediaStartMs: 0,
        playbackRate: 1.0,
        anchorAt: 1000,
      };
      const state = createTimelineState('obs-1', defaultSnapshot, seg0);

      // Mismatched observerId
      const wrongObsEvent: AsrMediaEventMessage = {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-wrong',
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 2000,
      };
      const r1 = reduceMediaEvent(state, wrongObsEvent);
      expect(r1).toEqual({ type: 'ignore', reason: 'mismatched observerId' });
      expect(state.lastEventSeq).toBe(0);

      // Valid seq 1
      const pauseEvent1: AsrMediaEventMessage = {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 2000,
      };
      const r2 = reduceMediaEvent(state, pauseEvent1);
      expect(r2.type).toBe('suspend');
      expect(state.lastEventSeq).toBe(1);

      // Duplicate seq 1
      const dupEvent = { ...pauseEvent1 };
      const r3 = reduceMediaEvent(state, dupEvent);
      expect(r3).toEqual({ type: 'ignore', reason: 'duplicate or out-of-order eventSeq' });

      // Out-of-order seq 0
      const outOfOrderEvent = { ...pauseEvent1, eventSeq: 0 };
      const r4 = reduceMediaEvent(state, outOfOrderEvent);
      expect(r4).toEqual({ type: 'ignore', reason: 'duplicate or out-of-order eventSeq' });
    });

    it('pause & seeking: active segment seals and suspends; redundant pause/seeking returns none', () => {
      const seg0: MediaSegmentMeta = {
        segmentId: 0,
        mediaStartMs: 0,
        playbackRate: 1.0,
        anchorAt: 1000,
      };
      const state = createTimelineState('obs-1', defaultSnapshot, seg0);

      // 1. Pause seals active segment
      const r1 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 2000,
      });
      expect(r1).toEqual({
        type: 'suspend',
        expectedSegmentId: 0,
        next: null,
      });
      expect(state.suspended).toBe(true);
      expect(state.activeSegment).toBeNull();

      // 2. Redundant pause while suspended returns none
      const r2 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 2,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 2100,
      });
      expect(r2).toEqual({ type: 'none' });

      // 3. Seeking while suspended returns none
      const r3 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 3,
        eventType: 'seeking',
        currentMs: 8000,
        playbackRate: 1.0,
        paused: true,
        seeking: true,
        timestamp: 2200,
      });
      expect(r3).toEqual({ type: 'none' });

      // 4. Reset to active: seeking seals active segment
      const state2 = createTimelineState('obs-1', defaultSnapshot, seg0);
      const r4 = reduceMediaEvent(state2, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'seeking',
        currentMs: 12000,
        playbackRate: 1.0,
        paused: false,
        seeking: true,
        timestamp: 2500,
      });
      expect(r4).toEqual({
        type: 'suspend',
        expectedSegmentId: 0,
        next: null,
      });
      expect(state2.suspended).toBe(true);
    });

    it('play & seeked: starts next segment only when playing and not seeking', () => {
      // Start suspended (e.g. video was paused on load)
      const state = createTimelineState('obs-1', { ...defaultSnapshot, paused: true }, null);
      expect(state.suspended).toBe(true);

      // 1. Play with seeking: true -> cannot play, returns none
      const r1 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play',
        currentMs: 1000,
        playbackRate: 1.0,
        paused: false,
        seeking: true,
        timestamp: 100,
      });
      expect(r1).toEqual({ type: 'none' });
      expect(state.suspended).toBe(true);

      // 2. Play with paused: true -> cannot play, returns none
      const r2 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 2,
        eventType: 'play',
        currentMs: 1000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 200,
      });
      expect(r2).toEqual({ type: 'none' });
      expect(state.suspended).toBe(true);

      // 3. Play with paused: false, seeking: false -> starts segment 0!
      const r3 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 3,
        eventType: 'play',
        currentMs: 1000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 300,
      });
      expect(r3.type).toBe('start_segment');
      if (r3.type === 'start_segment') {
        expect(r3.expectedSegmentId).toBeNull();
        expect(r3.next).toMatchObject({
          segmentId: 0,
          mediaStartMs: 1000,
          playbackRate: 1.0,
        });
      }
      expect(state.suspended).toBe(false);
      expect(state.activeSegment?.segmentId).toBe(0);

      // 4. Seeked while playing: rotates to segment 1!
      const r4 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 4,
        eventType: 'seeked',
        currentMs: 50_000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 500,
      });
      expect(r4.type).toBe('rotate_segment');
      if (r4.type === 'rotate_segment') {
        expect(r4.expectedSegmentId).toBe(0);
        expect(r4.next).toMatchObject({
          segmentId: 1,
          mediaStartMs: 50_000,
          playbackRate: 1.0,
        });
      }
      expect(state.activeSegment?.segmentId).toBe(1);

      // 5. Seeked while paused -> returns none, stays suspended
      reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 5,
        eventType: 'pause',
        currentMs: 50_000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 600,
      });
      expect(state.suspended).toBe(true);

      const r6 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 6,
        eventType: 'seeked',
        currentMs: 30_000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 700,
      });
      expect(r6).toEqual({ type: 'none' });
      expect(state.suspended).toBe(true);
    });

    it('rate change: active splits into new segment; suspended updates expected rate without splitting', () => {
      const seg0: MediaSegmentMeta = {
        segmentId: 0,
        mediaStartMs: 0,
        playbackRate: 1.0,
        anchorAt: 1000,
      };
      const state = createTimelineState('obs-1', defaultSnapshot, seg0);

      // 1. Redundant ratechange (< 1e-4) returns none
      const r1 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'ratechange',
        currentMs: 2000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 2000,
      });
      expect(r1).toEqual({ type: 'none' });

      // 2. Real ratechange while active (1.0 -> 1.5): splits segment!
      const r2 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 2,
        eventType: 'ratechange',
        currentMs: 3000,
        playbackRate: 1.5,
        paused: false,
        seeking: false,
        timestamp: 2500,
      });
      expect(r2.type).toBe('rotate_segment');
      if (r2.type === 'rotate_segment') {
        expect(r2.expectedSegmentId).toBe(0);
        expect(r2.next).toMatchObject({
          segmentId: 1,
          mediaStartMs: 3000,
          playbackRate: 1.5,
        });
      }
      expect(state.lastPlaybackRate).toBe(1.5);
      expect(state.activeSegment?.segmentId).toBe(1);

      // 3. Pause
      reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 3,
        eventType: 'pause',
        currentMs: 4000,
        playbackRate: 1.5,
        paused: true,
        seeking: false,
        timestamp: 3000,
      });
      expect(state.suspended).toBe(true);

      // 4. Rate change while suspended (1.5 -> 2.0): returns none, only updates lastPlaybackRate
      const r4 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 4,
        eventType: 'ratechange',
        currentMs: 4000,
        playbackRate: 2.0,
        paused: true,
        seeking: false,
        timestamp: 3500,
      });
      expect(r4).toEqual({ type: 'none' });
      expect(state.lastPlaybackRate).toBe(2.0);
      expect(state.activeSegment).toBeNull();

      // 5. Subsequent play resumes with rate 2.0!
      const r5 = reduceMediaEvent(state, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 5,
        eventType: 'play',
        currentMs: 4000,
        playbackRate: 2.0,
        paused: false,
        seeking: false,
        timestamp: 4000,
      });
      expect(r5.type).toBe('start_segment');
      if (r5.type === 'start_segment') {
        expect(r5.next).toMatchObject({
          segmentId: 2,
          mediaStartMs: 4000,
          playbackRate: 2.0,
        });
      }
    });
  });

  describe('Session Media Event Handling & Route Validation', () => {
    it('handleMediaEvent rejects wrong tab, wrong observer, inactive or non-recording session', async () => {
      // 1. No active session
      resetSessionForTest();
      const r1 = await handleMediaEvent(1, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play',
        currentMs: 0,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 100,
      });
      expect(r1).toEqual({ ok: false, ignored: true, reason: 'no active session' });

      // Start an active session on tab 10
      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-route-test');
      const session = getActiveSessionForTest()!;
      const realObsId = session.observerId!;
      expect(realObsId).toBeTruthy();

      // 2. Mismatched tab (tab 20 instead of 10)
      const r2 = await handleMediaEvent(20, {
        type: 'ASR_MEDIA_EVENT',
        observerId: realObsId,
        eventSeq: 1,
        eventType: 'play',
        currentMs: 0,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 100,
      });
      expect(r2).toEqual({ ok: false, ignored: true, reason: 'mismatched tab' });

      // 3. Mismatched observerId
      const r3 = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: 'obs-wrong',
        eventSeq: 1,
        eventType: 'play',
        currentMs: 0,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 100,
      });
      expect(r3).toEqual({ ok: false, ignored: true, reason: 'mismatched observer' });

      // 4. Valid event on matching tab and observer sends OFF_ROTATE
      sendMessageMock.mockClear();
      const r4 = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: realObsId,
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 200,
      });
      expect(r4.ok).toBe(true);
      expect(sendMessageMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'OFF_ROTATE',
          runId: 'run-route-test',
          expectedSegmentId: 0,
          next: null,
        }),
      );

      // Clean up session
      await stop({ mode: 'cancel', targetRunId: 'run-route-test' });
    });

    it('rejected OFF_ROTATE does not commit proposed segment, aborts run, and rejects later event', async () => {
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_ROTATE') {
          return Promise.resolve({ ok: false, error: 'hardware recorder fault' });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-reject-rotate');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      // Initial state: segment 0 is active, not suspended
      expect(session.timeline?.activeSegment?.segmentId).toBe(0);
      expect(session.timeline?.suspended).toBe(false);

      // Media event: rate change to 2.0 (proposes segment 1)
      const resRotate = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'ratechange',
        currentMs: 5000,
        playbackRate: 2.0,
        paused: false,
        seeking: false,
        timestamp: 1000,
      });

      // OFF_ROTATE failed: handleMediaEvent returns error
      expect(resRotate.ok).toBe(false);
      expect(resRotate.error).toContain('hardware recorder fault');

      // Proposal was NOT committed! knownSegments does NOT contain segment 1
      expect(session.timeline?.knownSegments.has(1)).toBe(false);
      // Run was aborted/cancelled
      expect(session.cancelled).toBe(true);

      // Later event is rejected because session was aborted (observer cleaned up or inactive)
      const resLater = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 2,
        eventType: 'pause',
        currentMs: 6000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 1500,
      });
      expect(resLater.ok).toBe(false);
      expect(resLater.ignored).toBe(true);
    });

    it('ignored rate-change with old active segment cancels run and does not update timeline', async () => {
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_ROTATE') {
          // Offscreen reports ignored because activeSegmentId is still old segment 0
          return Promise.resolve({ ok: true, ignored: true, activeSegmentId: 0 });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-ignored-rate-abort');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      expect(session.timeline?.activeSegment?.segmentId).toBe(0);
      expect(session.timeline?.lastEventSeq).toBe(0);

      // Rate change proposing segment 1: offscreen ignores and reports still on segment 0
      const res = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'ratechange',
        currentMs: 5000,
        playbackRate: 2.0,
        paused: false,
        seeking: false,
        timestamp: 1000,
      });

      // Must fail because target transition is not active
      expect(res.ok).toBe(false);
      expect(res.ignored).toBe(true);
      // Timeline must NOT have been updated to advance sequence or adopt proposed segment 1
      expect(session.timeline?.lastEventSeq).toBe(0);
      expect(session.timeline?.knownSegments.has(1)).toBe(false);
      // Session must be terminally cancelled
      expect(session.cancelled).toBe(true);
    });

    it('ignored pause with old active segment cancels run and does not update timeline', async () => {
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_ROTATE') {
          // Offscreen reports ignored but activeSegmentId is 0 instead of null (did not suspend)
          return Promise.resolve({ ok: true, ignored: true, activeSegmentId: 0 });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-ignored-pause-abort');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      // Pause proposes suspend (next: null), but offscreen is still on segment 0
      const res = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 1000,
      });

      expect(res.ok).toBe(false);
      expect(res.ignored).toBe(true);
      expect(session.timeline?.lastEventSeq).toBe(0);
      expect(session.cancelled).toBe(true);
    });

    it('ignored missing or unknown activeSegmentId cancels run', async () => {
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_ROTATE') {
          // Offscreen reports ignored with unknown segmentId 99
          return Promise.resolve({ ok: true, ignored: true, activeSegmentId: 99 });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-ignored-unknown-abort');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      const res = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 1000,
      });

      expect(res.ok).toBe(false);
      expect(session.cancelled).toBe(true);
    });

    it('positive idempotent case where response exactly proves target already active safely commits', async () => {
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_ROTATE') {
          // Offscreen was already suspended: activeSegmentId is null as requested
          return Promise.resolve({ ok: true, ignored: true, activeSegmentId: null });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-idempotent-suspend');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      // Proposed suspend (pause): offscreen reports it is ALREADY suspended (activeSegmentId: null)
      const res = await handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 5000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 1000,
      });

      // Safely deemed success and committed!
      expect(res.ok).toBe(true);
      expect(session.timeline?.suspended).toBe(true);
      expect(session.timeline?.activeSegment).toBeNull();
      expect(session.cancelled).toBe(false);

      await stop({ mode: 'cancel', targetRunId: 'run-idempotent-suspend' });
    });

    it('concurrent media events serialize through mediaEventQueue and never evaluate against unconfirmed state', async () => {
      let resolveFirstRotate!: (val: unknown) => void;
      const firstRotatePromise = new Promise((resolve) => {
        resolveFirstRotate = resolve;
      });

      const offRotateCalls: Array<{ expectedSegmentId?: number | null; next?: MediaSegmentMeta | null }> = [];
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string; expectedSegmentId?: number | null; next?: MediaSegmentMeta | null }) => {
        if (msg?.type === 'OFF_ROTATE') {
          offRotateCalls.push({ expectedSegmentId: msg.expectedSegmentId, next: msg.next });
          if (offRotateCalls.length === 1) {
            return firstRotatePromise;
          }
          return Promise.resolve({ ok: true, rotated: true });
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 0,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });

      const events: AsrPortEvent[] = [];
      await start(10, defaultPage, defaultSettings, (e) => events.push(e), 'run-serialize-queue');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId!;

      // Fire Event 1: pause (will await firstRotatePromise)
      const p1 = handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 1,
        eventType: 'pause',
        currentMs: 3000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: 1000,
      });

      // Fire Event 2 concurrently before Event 1 settles: resume play
      const p2 = handleMediaEvent(10, {
        type: 'ASR_MEDIA_EVENT',
        observerId: obsId,
        eventSeq: 2,
        eventType: 'play',
        currentMs: 3000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: 1100,
      });

      await new Promise((r) => setTimeout(r, 10));
      // Only first rotate was sent; second is queued and waiting for first to settle
      expect(offRotateCalls).toHaveLength(1);
      expect(offRotateCalls[0]?.expectedSegmentId).toBe(0);

      // Now resolve first rotate successfully
      resolveFirstRotate({ ok: true, rotated: true, activeSegmentId: null });

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.ok).toBe(true);
      expect(r2.ok).toBe(true);

      // Event 2 ran after Event 1 committed: it saw suspended=true and correctly started segment 1!
      expect(offRotateCalls).toHaveLength(2);
      expect(offRotateCalls[1]?.expectedSegmentId).toBeNull();
      expect(offRotateCalls[1]?.next?.segmentId).toBe(1);

      await stop({ mode: 'cancel', targetRunId: 'run-serialize-queue' });
    });
  });

  describe('ASR Session Media Time Alignment & Slice Mapping', () => {
    beforeEach(() => {
      resetSessionForTest();
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: vi.fn().mockResolvedValue({ ok: true }),
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            ok: true,
            snapshot: {
              currentMs: 5000,
              paused: false,
              seeking: false,
              playbackRate: 1.0,
              durationMs: 60_000,
            },
          }),
        },
      });
    });

    it('maps local cues for 1x, 2x, and 0.5x playback rates using mediaStartMs + localCueMs * rate', async () => {
      const events: AsrPortEvent[] = [];
      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-rate-mapping');
      const session = getActiveSessionForTest()!;

      // 1. 1x slice (segment 0): mediaStartMs: 5000, local cue [1000, 2000] -> [6000, 7000]
      transcribeMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 1000, toMs: 2000, content: '1x text' },
      ]);
      const res1 = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-rate-mapping',
        segmentId: 0,
        mediaStartMs: 5000,
        playbackRate: 1.0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('test1'),
      });
      expect(res1.ok).toBe(true);
      expect(session.cues).toContainEqual(
        expect.objectContaining({ fromMs: 6000, toMs: 7000, content: '1x text' }),
      );

      // Manually add segment 1 (2x) and segment 2 (0.5x) to timeline for isolated slice mapping test
      const seg2x: MediaSegmentMeta = { segmentId: 1, mediaStartMs: 20_000, playbackRate: 2.0 };
      const seg05x: MediaSegmentMeta = { segmentId: 2, mediaStartMs: 40_000, playbackRate: 0.5 };
      session.timeline?.knownSegments.set(1, seg2x);
      session.timeline?.knownSegments.set(2, seg05x);

      // 2. 2x slice: mediaStartMs: 20000, local cue [1000, 2000] -> [22000, 24000] (1000*2=2000, 2000*2=4000)
      transcribeMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 1000, toMs: 2000, content: '2x text' },
      ]);
      const res2 = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-rate-mapping',
        segmentId: 1,
        mediaStartMs: 20_000,
        playbackRate: 2.0,
        index: 0,
        startedAt: 2000,
        mimeType: 'audio/webm',
        base64: btoa('test2'),
      });
      expect(res2.ok).toBe(true);
      expect(session.cues).toContainEqual(
        expect.objectContaining({ fromMs: 22000, toMs: 24000, content: '2x text' }),
      );

      // 3. 0.5x slice: mediaStartMs: 40000, local cue [1000, 2000] -> [40500, 41000] (1000*0.5=500, 2000*0.5=1000)
      transcribeMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 1000, toMs: 2000, content: '0.5x text' },
      ]);
      const res3 = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-rate-mapping',
        segmentId: 2,
        mediaStartMs: 40_000,
        playbackRate: 0.5,
        index: 0,
        startedAt: 3000,
        mimeType: 'audio/webm',
        base64: btoa('test3'),
      });
      expect(res3.ok).toBe(true);
      expect(session.cues).toContainEqual(
        expect.objectContaining({ fromMs: 40500, toMs: 41000, content: '0.5x text' }),
      );

      await stop({ mode: 'cancel', targetRunId: 'run-rate-mapping' });
    });

    it('accepts delayed slices of known old segments after rotation and correctly maps cues', async () => {
      const events: AsrPortEvent[] = [];
      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-delayed-seg');
      const session = getActiveSessionForTest()!;

      // Session starts with segment 0 (rate 1.0, mediaStartMs: 5000)
      expect(session.timeline?.knownSegments.has(0)).toBe(true);

      // Video rate change rotates to segment 1 (rate 2.0, mediaStartMs: 15000)
      await handleMediaEvent(1, {
        type: 'ASR_MEDIA_EVENT',
        observerId: session.observerId!,
        eventSeq: 1,
        eventType: 'ratechange',
        currentMs: 15_000,
        playbackRate: 2.0,
        paused: false,
        seeking: false,
        timestamp: Date.now(),
      });

      expect(session.timeline?.activeSegment?.segmentId).toBe(1);
      expect(session.timeline?.knownSegments.has(0)).toBe(true);
      expect(session.timeline?.knownSegments.has(1)).toBe(true);

      // Now a DELAYED slice for old segment 0 arrives!
      transcribeMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 0, toMs: 1000, content: 'old seg 0 cue' },
      ]);
      const sliceSeg0 = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-delayed-seg',
        segmentId: 0,
        mediaStartMs: 5000,
        playbackRate: 1.0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('old0'),
      });

      // Delayed slice is accepted!
      expect(sliceSeg0.ok).toBe(true);
      expect(session.cues).toContainEqual(
        expect.objectContaining({ fromMs: 5000, toMs: 6000, content: 'old seg 0 cue' }),
      );

      // Slice for segment 1 arrives and is also accepted
      transcribeMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 0, toMs: 1000, content: 'seg 1 cue' },
      ]);
      const sliceSeg1 = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-delayed-seg',
        segmentId: 1,
        mediaStartMs: 15_000,
        playbackRate: 2.0,
        index: 0,
        startedAt: 2000,
        mimeType: 'audio/webm',
        base64: btoa('new1'),
      });
      expect(sliceSeg1.ok).toBe(true);
      expect(session.cues).toContainEqual(
        expect.objectContaining({ fromMs: 15000, toMs: 17000, content: 'seg 1 cue' }),
      );

      await stop({ mode: 'cancel', targetRunId: 'run-delayed-seg' });
    });

    it('rejects stale run, unknown segment, duplicate slice, and mismatched immutable slice metadata', async () => {
      const events: AsrPortEvent[] = [];
      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-reject-tests');
      const session = getActiveSessionForTest()!;

      // 1. Stale runId
      const rStale = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'wrong-run-id',
        segmentId: 0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('test'),
      });
      expect(rStale.ok).toBe(false);
      expect(rStale.ignored).toBe(true);
      expect(rStale.error).toContain('mismatched or stale runId');

      // 2. Unknown segmentId (e.g. 99)
      const rUnknown = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-reject-tests',
        segmentId: 99,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('test'),
      });
      expect(rUnknown.ok).toBe(false);
      expect(rUnknown.ignored).toBe(true);
      expect(rUnknown.error).toContain('unknown segmentId: 99');

      // 3. Mismatched immutable metadata: playbackRate
      const rMismatchedRate = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-reject-tests',
        segmentId: 0,
        playbackRate: 3.0, // segment 0 was recorded at 1.0!
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('test'),
      });
      expect(rMismatchedRate.ok).toBe(false);
      expect(rMismatchedRate.ignored).toBe(true);
      expect(rMismatchedRate.error).toContain('mismatched immutable slice metadata');

      // 4. Mismatched immutable metadata: mediaStartMs < segment.mediaStartMs
      const rMismatchedStart = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-reject-tests',
        segmentId: 0,
        mediaStartMs: -500, // less than segment 0 mediaStartMs (5000)
        playbackRate: 1.0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('test'),
      });
      expect(rMismatchedStart.ok).toBe(false);
      expect(rMismatchedStart.ignored).toBe(true);
      expect(rMismatchedStart.error).toContain('mismatched immutable slice metadata');

      // 5. Valid slice processed
      transcribeMock.mockResolvedValueOnce([{ idx: 0, fromMs: 0, toMs: 1000, content: 'valid' }]);
      const rValid = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-reject-tests',
        segmentId: 0,
        mediaStartMs: 5000,
        playbackRate: 1.0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('valid'),
      });
      expect(rValid.ok).toBe(true);

      // 6. Duplicate slice (same segmentId: 0 and index: 0)
      const rDup = await handleSlice({
        type: 'ASR_SLICE',
        runId: 'run-reject-tests',
        segmentId: 0,
        mediaStartMs: 5000,
        playbackRate: 1.0,
        index: 0,
        startedAt: 1000,
        mimeType: 'audio/webm',
        base64: btoa('valid'),
      });
      expect(rDup.ok).toBe(false);
      expect(rDup.ignored).toBe(true);
      expect(rDup.error).toContain('duplicate slice: 0:0');

      await stop({ mode: 'cancel', targetRunId: 'run-reject-tests' });
    });

    it('terminal lifecycle stops content observation by sending CS_ASR_MEDIA_STOP with observerId', async () => {
      const tabsSendMessageMock = vi.fn().mockResolvedValue({
        ok: true,
        snapshot: {
          currentMs: 0,
          paused: false,
          seeking: false,
          playbackRate: 1.0,
          durationMs: 60_000,
        },
      });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: vi.fn().mockResolvedValue({ ok: true, flushed: true }),
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
        tabs: { sendMessage: tabsSendMessageMock },
      });

      const events: AsrPortEvent[] = [];
      await start(42, defaultPage, defaultSettings, (e) => events.push(e), 'run-term-obs');
      const session = getActiveSessionForTest()!;
      const obsId = session.observerId;
      expect(obsId).toBeTruthy();

      // Stop session
      await stop({ mode: 'cancel', targetRunId: 'run-term-obs' });

      // Verify CS_ASR_MEDIA_STOP was dispatched to tab 42 with matching observerId
      expect(tabsSendMessageMock).toHaveBeenCalledWith(42, {
        type: 'CS_ASR_MEDIA_STOP',
        observerId: obsId,
      });
    });
  });

  describe('Stage F: Audio Download Cancellation & Fallback Lifecycle', () => {
    const biliPage: PageVideo = {
      tid: 'bilibili',
      vid: '1001_1',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: 'Bilibili Test Video',
      durationMs: 60_000,
      currentMs: 0,
      paused: false,
    };

    it('cancellation during fetchMeta stops immediately, does not download audio, does not fall back to recording, does not transcribe', async () => {
      let resolveMeta!: (val: unknown) => void;
      const metaPromise = new Promise((resolve) => {
        resolveMeta = resolve;
      });

      let passedSignal: AbortSignal | undefined;
      vi.mocked(fetchMeta).mockImplementation(async (_url, opts) => {
        passedSignal = (opts as { signal?: AbortSignal })?.signal;
        return metaPromise as any;
      });

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      const startPromise = start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-meta-cancel');

      await new Promise((r) => setTimeout(r, 10));
      expect(passedSignal).toBeDefined();
      expect(passedSignal?.aborted).toBe(false);

      // User cancels while fetchMeta is in flight
      await stop({ mode: 'cancel', targetRunId: 'run-meta-cancel' });

      // Signal passed to fetchMeta was aborted
      expect(passedSignal?.aborted).toBe(true);

      // Late fetchMeta resolves
      resolveMeta({ aid: 1001, cid: 2001 });
      await startPromise;

      // Audio download was NEVER called
      expect(vi.mocked(fetchBilibiliAudio)).not.toHaveBeenCalled();

      // Fallback recording was NEVER started
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(0);

      // Transcribe was NEVER called
      expect(transcribeMock).not.toHaveBeenCalled();

      // Terminal event is error '已取消。'
      expect(events.filter((e) => e.type === 'done')).toHaveLength(0);
      expect(events).toContainEqual({ type: 'error', message: '已取消。' });
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('cancellation during audio download header wait / streaming stops immediately, does not fall back to recording, does not transcribe', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);

      let resolveAudio!: (val: unknown) => void;
      let rejectAudio!: (err: unknown) => void;
      const audioPromise = new Promise((resolve, reject) => {
        resolveAudio = resolve;
        rejectAudio = reject;
      });

      let passedSignal: AbortSignal | undefined;
      vi.mocked(fetchBilibiliAudio).mockImplementation(async (_page, _meta, onProgress, opts) => {
        passedSignal = (opts as { signal?: AbortSignal })?.signal;
        onProgress?.(1024, 10 * 1024 * 1024);
        return audioPromise as any;
      });

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      const startPromise = start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-audio-cancel');

      await new Promise((r) => setTimeout(r, 10));
      expect(passedSignal).toBeDefined();
      expect(passedSignal?.aborted).toBe(false);

      // Progress stage was emitted
      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('0.0/10.0 MB'))).toBe(true);

      // User cancels while fetchBilibiliAudio is in flight
      await stop({ mode: 'cancel', targetRunId: 'run-audio-cancel' });
      expect(passedSignal?.aborted).toBe(true);

      // Audio fetch rejects due to abort
      rejectAudio(new DOMException('The operation was aborted.', 'AbortError'));
      await startPromise;

      // Fallback recording was NEVER started
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(0);

      // No stage message saying "改成边播边录。"
      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('改成边播边录'))).toBe(false);

      // Transcribe was NEVER called
      expect(transcribeMock).not.toHaveBeenCalled();

      // Terminal event is error '已取消。'
      expect(events.filter((e) => e.type === 'done')).toHaveLength(0);
      expect(events).toContainEqual({ type: 'error', message: '已取消。' });
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('ordinary download failure emits stage message and falls back to recording', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockRejectedValue(new Error('audio 500: cdn down'));

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-audio-fail-fallback');

      // Emitted stage message announcing the failure and switch to recording
      expect(
        events.some(
          (e) => e.type === 'stage' && (e as any).text.includes('audio 500: cdn down 改成边播边录。'),
        ),
      ).toBe(true);

      // Offscreen recording was initiated
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);

      const session = getActiveSessionForTest();
      expect(session?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-audio-fail-fallback' });
    });

    it('SizeError (exceeding Bailian Base64 limit) falls back to recording without calling transcribe', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockRejectedValue(new SizeError(MAX_RAW_AUDIO_BYTES + 1));

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-size-error');

      // Whole-file transcribe was NOT called
      expect(transcribeMock).not.toHaveBeenCalled();

      // Emitted stage message identifying Bailian Base64 limit and switch to recording
      expect(
        events.some(
          (e) =>
            e.type === 'stage' &&
            (e as any).text.includes('Base64') &&
            (e as any).text.includes('改成边播边录。'),
        ),
      ).toBe(true);

      // Offscreen recording was started
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);
      expect(getActiveSessionForTest()?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-size-error' });
    });

    it('successful audio download transcribes and finishes without fallback to recording', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockResolvedValue({
        blob: new Blob([new Uint8Array([1, 2, 3])]),
        filename: 'audio.m4a',
      });
      transcribeMock.mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 1500, content: 'B站音频整轨转写成功' },
      ]);

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-download-success');

      // Verified stages
      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('正在下载音频…'))).toBe(true);
      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('音频下好了，正在识别…'))).toBe(true);

      // Transcribe was called with the downloaded audio file and session abort signal
      expect(transcribeMock).toHaveBeenCalledWith(
        defaultSettings.asr,
        expect.objectContaining({ filename: 'audio.m4a' }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      // Emitted done terminal
      const doneEvent = events.find((e) => e.type === 'done');
      expect(doneEvent).toBeDefined();
      if (doneEvent && doneEvent.type === 'done') {
        expect(doneEvent.transcript.tid).toBe('bilibili');
        expect(doneEvent.transcript.cues[0]?.content).toBe('B站音频整轨转写成功');
      }

      // Offscreen recording was NEVER called
      expect(sendMessageMock).not.toHaveBeenCalled();
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('delayed audio download result from cancelled run A cannot mutate new run B', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);

      let resolveDownloadA!: (val: unknown) => void;
      const downloadPromiseA = new Promise((resolve) => {
        resolveDownloadA = resolve;
      });

      vi.mocked(fetchBilibiliAudio).mockImplementation(async (_page, _meta, _prog, opts) => {
        const signal = (opts as { signal?: AbortSignal })?.signal;
        // When signal aborts, do not immediately reject to simulate delayed network continuation
        return downloadPromiseA as any;
      });

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      // Start Run A
      const eventsA: AsrPortEvent[] = [];
      const startPromiseA = start(1, biliPage, defaultSettings, (e) => eventsA.push(e), 'run-A');

      await new Promise((r) => setTimeout(r, 10));
      expect(getActiveSessionForTest()?.runId).toBe('run-A');

      // Cancel Run A
      await stop({ mode: 'cancel', targetRunId: 'run-A' });
      expect(getActiveSessionForTest()).toBeNull();

      // Start Run B
      const eventsB: AsrPortEvent[] = [];
      // Use YouTube page so it goes to recording
      const startPromiseB = start(1, defaultPage, defaultSettings, (e) => eventsB.push(e), 'run-B');
      await new Promise((r) => setTimeout(r, 10));
      expect(getActiveSessionForTest()?.runId).toBe('run-B');

      transcribeMock.mockClear();

      // Now Run A's delayed audio download resolves late
      resolveDownloadA({
        blob: new Blob([new Uint8Array([99])]),
        filename: 'audio-late.m4a',
      });
      await startPromiseA;

      // Transcribe was NOT called for Run A!
      expect(transcribeMock).not.toHaveBeenCalled();

      // Run B's session remains active and cues are NOT mutated
      const sessionB = getActiveSessionForTest();
      expect(sessionB?.runId).toBe('run-B');
      expect(sessionB?.cues).toEqual([]);

      // Run A events did not get done event
      expect(eventsA.filter((e) => e.type === 'done')).toHaveLength(0);
      expect(eventsB.filter((e) => e.type === 'done')).toHaveLength(0);

      await stop({ mode: 'cancel', targetRunId: 'run-B' });
    });

    it('metadata header/body timeout settles by timeout without manual cancellation and falls back to recording', async () => {
      vi.mocked(fetchMeta).mockRejectedValue(
        new BilibiliApiTimeoutError('header', 'view 响应头超时（25ms）'),
      );

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-meta-timeout-fallback');

      // Emitted stage announcing the timeout and fallback
      expect(
        events.some(
          (e) => e.type === 'stage' && (e as any).text.includes('view 响应头超时（25ms） 改成边播边录。'),
        ),
      ).toBe(true);

      // Successfully fell back to tab recording without manual cancel
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);
      expect(getActiveSessionForTest()?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-meta-timeout-fallback' });
    });

    it('DASH manifest header/body timeout settles by timeout without manual cancellation and falls back to recording', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockRejectedValue(
        new AudioDownloadTimeoutError('manifest_header', 'playurl 响应头超时（25ms）'),
      );

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, biliPage, defaultSettings, (e) => events.push(e), 'run-manifest-timeout-fallback');

      // Emitted stage announcing the manifest timeout and fallback
      expect(
        events.some(
          (e) => e.type === 'stage' && (e as any).text.includes('playurl 响应头超时（25ms） 改成边播边录。'),
        ),
      ).toBe(true);

      // Successfully fell back to tab recording without manual cancel
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);
      expect(getActiveSessionForTest()?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-manifest-timeout-fallback' });
    });
  });

  describe('Qwen Audio 5-Minute Whole-File Fast Path Eligibility Guard', () => {
    const biliPage: PageVideo = {
      tid: 'bilibili',
      vid: '1001_1',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: 'Bilibili Test Video',
      durationMs: 60_000,
      currentMs: 0,
      paused: false,
    };

    it('(1) under limit Bilibili still uses download+transcribe fast path and ends normally', async () => {
      const underLimitPage: PageVideo = {
        ...biliPage,
        durationMs: 4 * 60 * 1000, // 4 minutes
      };
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockResolvedValue({
        blob: new Blob([new Uint8Array([1, 2, 3])]),
        filename: 'audio.m4a',
      });
      transcribeMock.mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 2000, content: '4min video whole transcribed' },
      ]);

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, underLimitPage, defaultSettings, (e) => events.push(e), 'run-under-limit');

      expect(vi.mocked(fetchMeta)).toHaveBeenCalledWith(underLimitPage.url, expect.any(Object));
      expect(vi.mocked(fetchBilibiliAudio)).toHaveBeenCalled();
      expect(transcribeMock).toHaveBeenCalled();
      expect(sendMessageMock).not.toHaveBeenCalled(); // No offscreen recording started
      const doneEvent = events.find((e) => e.type === 'done');
      expect(doneEvent).toBeDefined();
      if (doneEvent && doneEvent.type === 'done') {
        expect(doneEvent.transcript.cues[0]?.content).toBe('4min video whole transcribed');
      }
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('(2) exactly 5min boundary remains eligible for whole-file fast path', async () => {
      expect(MAX_WHOLE_FILE_DURATION_MS).toBe(5 * 60 * 1000);
      const exactLimitPage: PageVideo = {
        ...biliPage,
        durationMs: 300_000, // exactly 5 minutes (300,000 ms)
      };
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockResolvedValue({
        blob: new Blob([new Uint8Array([1, 2, 3])]),
        filename: 'audio.m4a',
      });
      transcribeMock.mockResolvedValue([
        { idx: 0, fromMs: 0, toMs: 300_000, content: 'exact 5min whole transcribed' },
      ]);

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, exactLimitPage, defaultSettings, (e) => events.push(e), 'run-exact-limit');

      expect(vi.mocked(fetchMeta)).toHaveBeenCalled();
      expect(vi.mocked(fetchBilibiliAudio)).toHaveBeenCalled();
      expect(transcribeMock).toHaveBeenCalled();
      expect(sendMessageMock).not.toHaveBeenCalled();
      const doneEvent = events.find((e) => e.type === 'done');
      expect(doneEvent).toBeDefined();
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('(3) >5min starts existing offscreen flow without fetchMeta/fetchBilibiliAudio/transcribe', async () => {
      const overLimitPage: PageVideo = {
        ...biliPage,
        durationMs: 300_001, // 5 minutes + 1 ms
      };

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, overLimitPage, defaultSettings, (e) => events.push(e), 'run-over-limit');

      // Neither metadata nor audio download nor transcribe was ever called
      expect(vi.mocked(fetchMeta)).not.toHaveBeenCalled();
      expect(vi.mocked(fetchBilibiliAudio)).not.toHaveBeenCalled();
      expect(transcribeMock).not.toHaveBeenCalled();

      // Did NOT emit '正在下载音频…'
      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('正在下载音频'))).toBe(false);

      // Offscreen recording was initiated
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);

      const session = getActiveSessionForTest();
      expect(session?.state).toBe('recording');
      expect(session?.recording).toBe(true);

      await stop({ mode: 'cancel', targetRunId: 'run-over-limit' });
    });

    it.each([
      { name: 'zero duration', durationMs: 0 },
      { name: 'negative duration', durationMs: -5000 },
      { name: 'NaN duration', durationMs: Number.NaN },
      { name: 'infinite duration', durationMs: Number.POSITIVE_INFINITY },
      { name: 'undefined/missing duration', durationMs: undefined as unknown as number },
    ])('(4) $name falls back safely without fetchMeta/fetchBilibiliAudio/transcribe', async ({ durationMs }) => {
      const invalidPage: PageVideo = {
        ...biliPage,
        durationMs,
      };

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, invalidPage, defaultSettings, (e) => events.push(e), `run-invalid-${durationMs}`);

      expect(vi.mocked(fetchMeta)).not.toHaveBeenCalled();
      expect(vi.mocked(fetchBilibiliAudio)).not.toHaveBeenCalled();
      expect(transcribeMock).not.toHaveBeenCalled();

      expect(events.some((e) => e.type === 'stage' && (e as any).text.includes('正在下载音频'))).toBe(false);

      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);
      expect(getActiveSessionForTest()?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: `run-invalid-${durationMs}` });
    });

    it('(5) fallback stage messaging informs user about 5-minute model limit and switch to tab recording', async () => {
      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      // 5a. >5min stage messaging
      const eventsOver: AsrPortEvent[] = [];
      await start(
        1,
        { ...biliPage, durationMs: 600_000 },
        defaultSettings,
        (e) => eventsOver.push(e),
        'run-stage-over',
      );

      const overStage = eventsOver.find(
        (e) => e.type === 'stage' && (e as any).text.includes('超过 5 分钟'),
      );
      expect(overStage).toBeDefined();
      expect((overStage as any).text).toContain('模型单次识别上限 5 分钟');
      expect((overStage as any).text).toContain('改成边播边录。');
      await stop({ mode: 'cancel', targetRunId: 'run-stage-over' });

      // 5b. Invalid / unknown duration stage messaging
      const eventsInvalid: AsrPortEvent[] = [];
      await start(
        1,
        { ...biliPage, durationMs: 0 },
        defaultSettings,
        (e) => eventsInvalid.push(e),
        'run-stage-invalid',
      );

      const invalidStage = eventsInvalid.find(
        (e) => e.type === 'stage' && (e as any).text.includes('视频时长未知或无效'),
      );
      expect(invalidStage).toBeDefined();
      expect((invalidStage as any).text).toContain('模型单次识别上限 5 分钟');
      expect((invalidStage as any).text).toContain('改成边播边录。');
      await stop({ mode: 'cancel', targetRunId: 'run-stage-invalid' });
    });

    it('(6) SizeError (<5min video but audio exceeding Bailian limit) falls back independently without calling transcribe', async () => {
      const underDurationBigSizePage: PageVideo = {
        ...biliPage,
        durationMs: 4 * 60 * 1000, // 4min (<5min, passes duration guard)
      };
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockRejectedValue(new SizeError(MAX_RAW_AUDIO_BYTES + 1));

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([{ id: 'offscreen' }]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: { closeDocument: vi.fn().mockResolvedValue(undefined) },
        tabCapture: { getMediaStreamId: vi.fn((_opts, cb) => cb('stream-id')) },
      });

      const events: AsrPortEvent[] = [];
      await start(1, underDurationBigSizePage, defaultSettings, (e) => events.push(e), 'run-size-guard-compat');

      // fetchMeta and fetchBilibiliAudio WERE called because duration <= 5min (independent from duration guard)
      expect(vi.mocked(fetchMeta)).toHaveBeenCalled();
      expect(vi.mocked(fetchBilibiliAudio)).toHaveBeenCalled();
      expect(transcribeMock).not.toHaveBeenCalled();

      // Emitted stage message identifying Bailian Base64 limit
      expect(
        events.some(
          (e) =>
            e.type === 'stage' &&
            (e as any).text.includes('Base64') &&
            (e as any).text.includes('改成边播边录。'),
        ),
      ).toBe(true);

      // Offscreen recording was initiated
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(1);
      expect(getActiveSessionForTest()?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-size-guard-compat' });
    });
  });

  describe('Phase 4 Lane A: Just-in-Time Recording Revalidation Guard', () => {
    const biliShortPage: PageVideo = {
      tid: 'bilibili',
      vid: '1001_1',
      url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      title: 'Bilibili Short Video',
      durationMs: 60_000,
      currentMs: 0,
      paused: false,
    };

    it('proves exact sequence: 1) ensureOffscreen, 2) revalidation, 3) getMediaStreamId, 4) observer and OFF_START', async () => {
      const callOrder: string[] = [];
      const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
        if (msg?.type === 'OFF_START') {
          callOrder.push('offStart');
        }
        return Promise.resolve({ ok: true });
      });
      const createDocumentMock = vi.fn().mockImplementation(() => {
        callOrder.push('ensureOffscreen');
        return Promise.resolve();
      });
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => {
        callOrder.push('getMediaStreamId');
        cb('stream-id');
      });
      const tabsSendMessageMock = vi.fn().mockImplementation((_tabId, msg: { type?: string }) => {
        if (msg?.type === 'CS_ASR_MEDIA_START') {
          callOrder.push('observerStart');
        }
        return Promise.resolve({ ok: true });
      });

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
        tabs: {
          sendMessage: tabsSendMessageMock,
        },
      });

      const revalidateVideo = vi.fn().mockImplementation(() => {
        callOrder.push('revalidateVideo');
        return Promise.resolve({
          ...defaultPage,
          currentMs: 1000,
        });
      });

      const events: AsrPortEvent[] = [];
      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-exact-seq', {
        revalidateVideo,
      });

      expect(callOrder).toEqual([
        'ensureOffscreen',
        'revalidateVideo',
        'getMediaStreamId',
        'observerStart',
        'offStart',
      ]);
      await stop({ mode: 'cancel', targetRunId: 'run-exact-seq' });
    });

    it('mismatched fresh video after offscreen preparation closes cleanup, never captures, and emits terminal error', async () => {
      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      // 1. Mismatched vid
      const events1: AsrPortEvent[] = [];
      const revalidateMismatchVid = vi.fn().mockResolvedValue({
        ...defaultPage,
        vid: 'vid-different',
        currentMs: 5000,
      });

      await start(1, defaultPage, defaultSettings, (e) => events1.push(e), 'run-mismatch-vid', {
        revalidateVideo: revalidateMismatchVid,
      });

      expect(createDocumentMock).toHaveBeenCalled();
      expect(revalidateMismatchVid).toHaveBeenCalledWith(1);
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      const offStartCalls1 = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls1).toHaveLength(0);
      expect(events1).toContainEqual({
        type: 'error',
        message: '视频已变更，请重新开启语音识别。',
      });
      expect(getActiveSessionForTest()).toBeNull();

      // 2. Mismatched tid
      closeDocumentMock.mockClear();
      createDocumentMock.mockClear();
      const events2: AsrPortEvent[] = [];
      const revalidateMismatchTid = vi.fn().mockResolvedValue({
        ...defaultPage,
        tid: 'bilibili',
      });

      await start(1, defaultPage, defaultSettings, (e) => events2.push(e), 'run-mismatch-tid', {
        revalidateVideo: revalidateMismatchTid,
      });

      expect(createDocumentMock).toHaveBeenCalled();
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      expect(events2).toContainEqual({
        type: 'error',
        message: '视频已变更，请重新开启语音识别。',
      });
      expect(getActiveSessionForTest()).toBeNull();

      // 3. Revalidator returns null
      closeDocumentMock.mockClear();
      createDocumentMock.mockClear();
      const events3: AsrPortEvent[] = [];
      const revalidateNull = vi.fn().mockResolvedValue(null);

      await start(1, defaultPage, defaultSettings, (e) => events3.push(e), 'run-reval-null', {
        revalidateVideo: revalidateNull,
      });

      expect(createDocumentMock).toHaveBeenCalled();
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      expect(events3).toContainEqual({
        type: 'error',
        message: '视频已变更，请重新开启语音识别。',
      });
      expect(getActiveSessionForTest()).toBeNull();

      // 4. Revalidator throws / rejects
      closeDocumentMock.mockClear();
      createDocumentMock.mockClear();
      const events4: AsrPortEvent[] = [];
      const revalidateReject = vi.fn().mockRejectedValue(new Error('probe connection broken'));

      await start(1, defaultPage, defaultSettings, (e) => events4.push(e), 'run-reval-reject', {
        revalidateVideo: revalidateReject,
      });

      expect(createDocumentMock).toHaveBeenCalled();
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      expect(events4).toContainEqual({
        type: 'error',
        message: '视频已变更，请重新开启语音识别。',
      });
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('matching fresh video invokes capture and uses fresh timing in initial segment', async () => {
      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id-fresh'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      const freshPage: PageVideo = {
        ...defaultPage,
        currentMs: 25_000,
        paused: false,
        durationMs: 120_000,
        title: 'Updated Fresh Title',
        url: 'https://youtube.com/watch?v=1&t=25s',
      };

      const revalidateMatch = vi.fn().mockResolvedValue(freshPage);
      const events: AsrPortEvent[] = [];

      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-matching-reval', {
        revalidateVideo: revalidateMatch,
      });

      expect(createDocumentMock).toHaveBeenCalled();
      expect(revalidateMatch).toHaveBeenCalledWith(1);
      expect(getMediaStreamIdMock).toHaveBeenCalledWith({ targetTabId: 1 }, expect.any(Function));

      // Verify OFF_START payload
      const offStartCall = sendMessageMock.mock.calls.find(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCall).toBeDefined();
      const offStartMsg = offStartCall![0] as {
        type: string;
        runId: string;
        streamId: string;
        segment: MediaSegmentMeta | null;
      };
      expect(offStartMsg.streamId).toBe('stream-id-fresh');
      expect(offStartMsg.segment).toMatchObject({
        segmentId: 0,
        mediaStartMs: 25_000,
        playbackRate: 1.0,
      });

      // Verify session state updated with fresh metadata
      const session = getActiveSessionForTest();
      expect(session).not.toBeNull();
      expect(session?.state).toBe('recording');
      expect(session?.page.title).toBe('Updated Fresh Title');
      expect(session?.page.durationMs).toBe(120_000);
      expect(session?.page.currentMs).toBe(25_000);
      expect(session?.base?.currentMs).toBe(25_000);

      await stop({ mode: 'cancel', targetRunId: 'run-matching-reval' });
    });

    it('absent revalidator preserves existing behavior', async () => {
      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id-absent'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      const events: AsrPortEvent[] = [];
      await start(1, defaultPage, defaultSettings, (e) => events.push(e), 'run-absent-reval');

      expect(createDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).toHaveBeenCalled();

      const offStartCall = sendMessageMock.mock.calls.find(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCall).toBeDefined();
      const offStartMsg = offStartCall![0] as { segment: MediaSegmentMeta | null };
      expect(offStartMsg.segment?.mediaStartMs).toBe(defaultPage.currentMs);

      const session = getActiveSessionForTest();
      expect(session?.state).toBe('recording');

      await stop({ mode: 'cancel', targetRunId: 'run-absent-reval' });
    });

    it('cancellation while offscreen preparation is pending prevents revalidation and capture', async () => {
      let resolveGetContexts!: (val: unknown[]) => void;
      const getContextsPromise = new Promise<unknown[]>((resolve) => {
        resolveGetContexts = resolve;
      });

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id-off-cancel'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockReturnValue(getContextsPromise),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      const revalidateMock = vi.fn().mockResolvedValue(defaultPage);
      const events: AsrPortEvent[] = [];
      const startPromise = start(
        1,
        defaultPage,
        defaultSettings,
        (e) => events.push(e),
        'run-cancel-during-ensure-offscreen',
        { revalidateVideo: revalidateMock },
      );

      // Stop while ensureOffscreen is in-flight
      await stop({ mode: 'cancel', targetRunId: 'run-cancel-during-ensure-offscreen' });

      // Now ensureOffscreen resolves
      resolveGetContexts([]);
      await startPromise;

      // Revalidation must NEVER have been called
      expect(revalidateMock).not.toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(0);
      expect(closeDocumentMock).toHaveBeenCalled();
    });

    it('cancellation during revalidation closes offscreen and prevents capture', async () => {
      let resolveReval!: (val: PageVideo | null) => void;
      const revalPromise = new Promise<PageVideo | null>((resolve) => {
        resolveReval = resolve;
      });

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id-pending'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      const events: AsrPortEvent[] = [];
      const startPromise = start(
        1,
        defaultPage,
        defaultSettings,
        (e) => events.push(e),
        'run-cancel-during-reval',
        { revalidateVideo: () => revalPromise },
      );

      await new Promise((r) => setTimeout(r, 10));

      // Offscreen doc was prepared before revalidation started
      expect(createDocumentMock).toHaveBeenCalled();

      // User cancels while revalidation is in-flight
      await stop({ mode: 'cancel', targetRunId: 'run-cancel-during-reval' });

      // Late resolution of revalidator with matching video
      resolveReval({
        ...defaultPage,
        currentMs: 50_000,
      });

      await startPromise;

      // Assert that offscreen cleanup was called and capture was NEVER started
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      const offStartCalls = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls).toHaveLength(0);

      // Verify terminal events: exactly 1 error for cancellation
      const terminalEvents = events.filter((e) => e.type === 'done' || e.type === 'error');
      expect(terminalEvents).toHaveLength(1);
      expect(terminalEvents[0]).toEqual({ type: 'error', message: '已取消。' });
      expect(getActiveSessionForTest()).toBeNull();
    });

    it('short Bilibili fallback after failed download runs revalidation', async () => {
      vi.mocked(fetchMeta).mockResolvedValue({ aid: 1001, cid: 2001 } as any);
      vi.mocked(fetchBilibiliAudio).mockRejectedValue(new Error('audio 500: cdn down'));

      const sendMessageMock = vi.fn().mockResolvedValue({ ok: true });
      const createDocumentMock = vi.fn().mockResolvedValue(undefined);
      const closeDocumentMock = vi.fn().mockResolvedValue(undefined);
      const getMediaStreamIdMock = vi.fn((_opts, cb) => cb('stream-id-bili-fallback'));

      vi.stubGlobal('chrome', {
        runtime: {
          getURL: vi.fn().mockReturnValue('offscreen.html'),
          getContexts: vi.fn().mockResolvedValue([]),
          sendMessage: sendMessageMock,
          lastError: null,
        },
        offscreen: {
          createDocument: createDocumentMock,
          closeDocument: closeDocumentMock,
        },
        tabCapture: {
          getMediaStreamId: getMediaStreamIdMock,
        },
      });

      // Case 1: Revalidator detects video changed during/after Bilibili download failure
      const eventsMismatch: AsrPortEvent[] = [];
      const revalMismatch = vi.fn().mockResolvedValue({
        ...biliShortPage,
        vid: '1001_2', // changed episode/part
      });

      await start(
        1,
        biliShortPage,
        defaultSettings,
        (e) => eventsMismatch.push(e),
        'run-bili-fallback-mismatch',
        { revalidateVideo: revalMismatch },
      );

      // In fallback recording, ensureOffscreen prepares offscreen doc, then revalidator runs
      expect(createDocumentMock).toHaveBeenCalled();
      expect(revalMismatch).toHaveBeenCalledWith(1);
      // On mismatch, offscreen doc is closed and capture is never invoked
      expect(closeDocumentMock).toHaveBeenCalled();
      expect(getMediaStreamIdMock).not.toHaveBeenCalled();
      const offStartCalls1 = sendMessageMock.mock.calls.filter(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCalls1).toHaveLength(0);
      expect(eventsMismatch).toContainEqual({
        type: 'error',
        message: '视频已变更，请重新开启语音识别。',
      });
      expect(getActiveSessionForTest()).toBeNull();

      // Case 2: Revalidator confirms same video with fresh playback position
      getMediaStreamIdMock.mockClear();
      createDocumentMock.mockClear();
      closeDocumentMock.mockClear();
      sendMessageMock.mockClear();

      const eventsMatch: AsrPortEvent[] = [];
      const revalMatch = vi.fn().mockResolvedValue({
        ...biliShortPage,
        currentMs: 8500,
        title: 'Fresh Bili Short Video',
      });

      await start(
        1,
        biliShortPage,
        defaultSettings,
        (e) => eventsMatch.push(e),
        'run-bili-fallback-match',
        { revalidateVideo: revalMatch },
      );

      expect(createDocumentMock).toHaveBeenCalled();
      expect(revalMatch).toHaveBeenCalledWith(1);
      expect(getMediaStreamIdMock).toHaveBeenCalled();

      const offStartCall = sendMessageMock.mock.calls.find(
        (c: unknown[]) => (c[0] as { type?: string })?.type === 'OFF_START',
      );
      expect(offStartCall).toBeDefined();
      const offStartMsg = offStartCall![0] as { segment: MediaSegmentMeta | null };
      expect(offStartMsg.segment?.mediaStartMs).toBe(8500);

      const session = getActiveSessionForTest();
      expect(session?.state).toBe('recording');
      expect(session?.page.currentMs).toBe(8500);

      await stop({ mode: 'cancel', targetRunId: 'run-bili-fallback-match' });
    });
  });
});
