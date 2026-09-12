import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrPortCommand, AsrPortEvent, PageVideo } from '@/core/messaging';

const startMock = vi.fn();
const stopMock = vi.fn();
const hasRunMock = vi.fn();
const handleMediaEventMock = vi.fn();

vi.mock('@/asr/session', () => ({
  start: (...args: unknown[]) => startMock(...args),
  stop: (...args: unknown[]) => stopMock(...args),
  hasRun: (runId: string) => hasRunMock(runId),
  handleSlice: vi.fn(),
  handleMediaEvent: (...args: unknown[]) => handleMediaEventMock(...args),
}));

vi.mock('@/core/storage', () => ({
  getSettings: vi.fn().mockResolvedValue({
    asr: { enabled: true, baseURL: 'http://test', apiKey: 'k', model: 'm', language: 'auto' },
  }),
  saveTranscript: vi.fn(),
  loadTranscript: vi.fn(),
  loadVideoInfo: vi.fn(),
  saveVideoInfo: vi.fn(),
  clearTranscriptCache: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('@/core/db', () => ({
  STORES: { conversations: 'conversations', messages: 'messages' },
  dbClear: vi.fn(),
}));
vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB: vi.fn(),
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(),
}));
vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase: vi.fn(),
  deleteKnowledgeDocument: vi.fn(),
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));
vi.mock('@/core/repositories/conversations', () => ({
  createConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getConversation: vi.fn(),
  getConversationStats: vi.fn(),
  listConversations: vi.fn(),
  listMessages: vi.fn(),
  saveMessage: vi.fn(),
  updateConversation: vi.fn(),
}));
vi.mock('@/mcp/oauth', () => ({
  CALLBACK_PATH: '/vsub-mcp-oauth',
  completeAuthorize: vi.fn(),
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const { attachAsrPort, handleMessage } = await import('@/entrypoints/background');

function createFakePort() {
  let messageListener: ((command: AsrPortCommand) => void) | null = null;
  let disconnectListener: (() => void) | null = null;
  const postedMessages: AsrPortEvent[] = [];

  const fakePort = {
    name: 'vsub-agent:asr',
    onMessage: {
      addListener: (fn: (command: AsrPortCommand) => void) => {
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
    port: fakePort,
    sendMessage: (cmd: AsrPortCommand) => messageListener?.(cmd),
    disconnect: () => disconnectListener?.(),
    postedMessages,
  };
}

const mockPage: PageVideo = {
  tid: 'youtube',
  vid: 'v-1',
  url: 'https://youtube.com/watch?v=1',
  title: 'Title',
  durationMs: 60_000,
  currentMs: 0,
  paused: false,
};

describe('attachAsrPort ownership and generation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasRunMock.mockReturnValue(false);

    vi.stubGlobal('chrome', {
      scripting: {
        executeScript: vi.fn().mockResolvedValue([{ result: mockPage }]),
      },
      tabs: {
        sendMessage: vi.fn().mockResolvedValue({ video: mockPage }),
      },
    });
  });

  it('被拒绝/断开的 Port B 不取消 Port A', async () => {
    let portARunId = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        portARunId = runId;
        hasRunMock.mockImplementation((r) => r === portARunId);
        return new Promise(() => {}); // keeps running
      },
    );

    const portA = createFakePort();
    attachAsrPort(portA.port);
    portA.sendMessage({ type: 'start', tabId: 1 });

    await new Promise((r) => setTimeout(r, 10));
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(portARunId).toBeTruthy();

    // Port B connects while Port A is running
    const portB = createFakePort();
    attachAsrPort(portB.port);

    // Port B's start call gets rejected by asr.start
    let portBRunId = '';
    startMock.mockImplementationOnce(
      (
        _tabId: number,
        _page: PageVideo,
        _settings: unknown,
        emit: (e: AsrPortEvent) => void,
        runId: string,
      ) => {
        portBRunId = runId;
        emit({ type: 'error', message: '已经有一个识别任务在跑了。' });
      },
    );

    portB.sendMessage({ type: 'start', tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));

    expect(portB.postedMessages).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });

    // Port B now disconnects
    portB.disconnect();

    // Verify stop was NEVER called for portARunId!
    const stopCalls = stopMock.mock.calls;
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portARunId,
      ),
    ).toBe(false);

    // Port C connects and disconnects while in-flight
    const portC = createFakePort();
    attachAsrPort(portC.port);
    let portCRunId = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        portCRunId = runId;
        return new Promise(() => {}); // in-flight
      },
    );
    portC.sendMessage({ type: 'start', tabId: 3 });
    await new Promise((r) => setTimeout(r, 10));

    portC.disconnect();
    const stopCallsAfterC = stopMock.mock.calls;
    expect(
      stopCallsAfterC.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portARunId,
      ),
    ).toBe(false);
    expect(
      stopCallsAfterC.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portCRunId,
      ),
    ).toBe(true);
  });

  it('旧 port 迟到 disconnect 不取消 Port B', async () => {
    const portA = createFakePort();
    attachAsrPort(portA.port);

    let runIdA = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        runIdA = runId;
        return Promise.resolve();
      },
    );

    portA.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    // Now Port B starts
    const portB = createFakePort();
    attachAsrPort(portB.port);

    let runIdB = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        runIdB = runId;
        return Promise.resolve();
      },
    );

    portB.sendMessage({ type: 'start', tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));

    expect(runIdA).not.toBe(runIdB);
    stopMock.mockClear();

    // Port A disconnects late
    portA.disconnect();

    // Verify stop was called with runIdA and NEVER runIdB
    const stopCalls = stopMock.mock.calls;
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === runIdB,
      ),
    ).toBe(false);
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === runIdA,
      ),
    ).toBe(true);
  });

  it('同 port generation: startA -> stop -> startB，A 不能复活', async () => {
    let resolveProbeA!: (val: unknown) => void;
    const probePromiseA = new Promise((resolve) => {
      resolveProbeA = resolve;
    });

    let resolveProbeB!: (val: unknown) => void;
    const probePromiseB = new Promise((resolve) => {
      resolveProbeB = resolve;
    });

    vi.stubGlobal('chrome', {
      tabs: {
        sendMessage: vi.fn().mockImplementation((tabId: number) => {
          if (tabId === 1) return probePromiseA;
          if (tabId === 2) return probePromiseB;
          return Promise.resolve(mockPage);
        }),
      },
    });

    const fake = createFakePort();
    attachAsrPort(fake.port);

    // Send start A (tabId: 1)
    fake.sendMessage({ type: 'start', tabId: 1 });

    // Stop while start A is still in probe
    fake.sendMessage({ type: 'stop' });

    expect(fake.postedMessages).toContainEqual({
      type: 'error',
      message: '已取消。',
    });

    // Send start B (tabId: 2) immediately
    startMock.mockClear();
    fake.sendMessage({ type: 'start', tabId: 2 });

    // Now resolve probe A
    resolveProbeA(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    // startMock must NOT have been called for A (tabId: 1)
    expect(startMock).not.toHaveBeenCalled();

    // Now resolve probe B
    resolveProbeB(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    // startMock called only for B (tabId: 2)
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock.mock.calls[0]![0]).toBe(2);
  });

  it('probe await 期间 stop 发送且仅发送一个 terminal ("已取消。")', async () => {
    let resolveProbe!: (val: unknown) => void;
    const probePromise = new Promise((resolve) => {
      resolveProbe = resolve;
    });

    vi.stubGlobal('chrome', {
      tabs: {
        sendMessage: vi.fn().mockReturnValue(probePromise),
      },
    });

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    fake.sendMessage({ type: 'stop' });

    resolveProbe(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    expect(fake.postedMessages).toEqual([
      { type: 'error', message: '已取消。' },
    ]);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('settings await 期间 stop 发送且仅发送一个 terminal ("已取消。")', async () => {
    let resolveSettings!: (val: unknown) => void;
    const settingsPromise = new Promise((resolve) => {
      resolveSettings = resolve;
    });

    const storageMock = await import('@/core/storage');
    vi.mocked(storageMock.getSettings).mockReturnValueOnce(settingsPromise as never);

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 5));

    fake.sendMessage({ type: 'stop' });

    resolveSettings({
      asr: { enabled: true, baseURL: 'http://test', apiKey: 'k', model: 'm', language: 'auto' },
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(fake.postedMessages).toEqual([
      { type: 'error', message: '已取消。' },
    ]);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('recording run flush -> port exactly one done + save once', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).toHaveBeenCalledTimes(1);

    // Stop to trigger flush
    fake.sendMessage({ type: 'stop' });
    expect(stopMock).toHaveBeenCalledWith(expect.objectContaining({ mode: 'flush' }));

    // Now session finishes flush and emits done
    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'test' }],
      fetchedAt: 1000,
    };
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    // Port receives done exactly once
    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
    expect(saveTranscriptMock).toHaveBeenCalledWith(dummyTranscript);
  });

  it('flush 失败无 cue -> one error, saveTranscript 不调用', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    fake.sendMessage({ type: 'stop' });

    // Session emits error because tail flush failed and cues was empty
    sessionCallback({ type: 'error', message: '尾片识别失败。' });

    const errorEvents = fake.postedMessages.filter((e) => e.type === 'error');
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0]).toEqual({ type: 'error', message: '尾片识别失败。' });
    expect(saveTranscriptMock).not.toHaveBeenCalled();
  });

  it('flush 失败但已有 cue -> done + save once', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    fake.sendMessage({ type: 'stop' });

    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'existing cue' }],
      fetchedAt: 1000,
    };
    // Session emits stage warning then done with existing cues
    sessionCallback({ type: 'stage', text: '尾片识别失败，保留已识别内容。' });
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
  });

  it('A flush 然后立即 start B，A terminal 不误消费为 B，B 不能绕过 A teardown', async () => {
    let sessionCallbackA!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallbackA = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    // A flushes
    fake.sendMessage({ type: 'stop' });

    // User immediately clicks start B while A is flushing
    fake.sendMessage({ type: 'start', tabId: 2 });

    // B is immediately rejected with "已经有一个识别任务在跑了。"
    expect(fake.postedMessages).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });

    // A finishes flush
    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'A cue' }],
      fetchedAt: 1000,
    };
    sessionCallbackA({ type: 'done', transcript: dummyTranscript });

    // Port gets A's done
    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]).toEqual({ type: 'done', transcript: dummyTranscript });
  });

  it('重复 stop 不重复 terminal/save', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    // User calls stop multiple times
    fake.sendMessage({ type: 'stop' });
    fake.sendMessage({ type: 'stop' });

    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'cue' }],
      fetchedAt: 1000,
    };
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    expect(fake.postedMessages.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
  });

  describe('background ASR_MEDIA_EVENT routing & rejection', () => {
    it('rejects event when sender has no tab', async () => {
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play' as const,
        currentMs: 0,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = {} as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(result).toEqual({
        ok: false,
        error: 'no sender tab',
        ignored: true,
      });
      expect(handleMediaEventMock).not.toHaveBeenCalled();
    });

    it('delegates to asr.handleMediaEvent when sender.tab.id exists', async () => {
      handleMediaEventMock.mockResolvedValueOnce({ ok: true });
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play' as const,
        currentMs: 1000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = { tab: { id: 42 } } as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(handleMediaEventMock).toHaveBeenCalledWith(42, message);
      expect(result).toEqual({ ok: true });
    });

    it('returns asr.handleMediaEvent rejection when session rejects (e.g. wrong tab or observer)', async () => {
      handleMediaEventMock.mockResolvedValueOnce({
        ok: false,
        ignored: true,
        reason: 'mismatched tab',
      });
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-wrong',
        eventSeq: 1,
        eventType: 'pause' as const,
        currentMs: 2000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = { tab: { id: 99 } } as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(handleMediaEventMock).toHaveBeenCalledWith(99, message);
      expect(result).toEqual({
        ok: false,
        ignored: true,
        reason: 'mismatched tab',
      });
    });
  });
});
