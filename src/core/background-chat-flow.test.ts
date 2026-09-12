import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  CHAT_PORT,
  TRANSLATE_PORT,
  type ChatPortCommand,
  type ChatPortEvent,
  type TranslatePortCommand,
  type TranslatePortEvent,
  type PageVideo,
} from '@/core/messaging';
import { saveTranscriptToDB } from '@/core/repositories/transcripts';
import type { Transcript } from '@/core/transcript';

const getSettings = vi.fn();
const loadTranscript = vi.fn(async (): Promise<Transcript | null> => null);
const durableSessionIds = new Set<string>();
const persistedMessageStore: Array<{
  conversationId: string;
  role: string;
  content: string;
  status: string;
}> = [];

const saveMessage = vi.fn(async (message: unknown) => {
  const candidate = message as {
    conversationId?: string;
    role?: string;
    content?: string;
    status?: string;
  };
  if (!candidate.conversationId || !durableSessionIds.has(candidate.conversationId)) return false;
  persistedMessageStore.push({
    conversationId: candidate.conversationId,
    role: candidate.role ?? '',
    content: candidate.content ?? '',
    status: candidate.status ?? '',
  });
  return true;
});

const listMessages = vi.fn(async (): Promise<Array<{ role: 'user' | 'assistant'; content: string }>> => []);
const updateConversation = vi.fn(async () => null);
const updateConversationTitleIfDefault = vi.fn(async (_id: string, _title: string) => null);

vi.mock('@/core/storage', () => ({
  clearTranscriptCache: vi.fn(),
  getSettings,
  loadTranscript,
  loadVideoInfo: vi.fn(),
  saveTranscript: vi.fn(),
  saveVideoInfo: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('@/core/db', () => ({
  STORES: { conversations: 'conversations', messages: 'messages' },
  dbClear: vi.fn(),
}));

vi.mock('@/core/repositories/conversations', () => ({
  createConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getConversationStats: vi.fn(),
  listConversations: vi.fn(),
  listMessages,
  saveMessage,
  updateConversation,
  updateConversationTitleIfDefault,
}));

vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB: vi.fn(),
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(async () => true),
}));

vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase: vi.fn(),
  deleteKnowledgeDocument: vi.fn(),
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));

vi.mock('@/capture', () => ({
  capture: vi.fn(),
  clearSniffedPayloads: vi.fn(),
  recordSniffedPayload: vi.fn(),
}));

vi.mock('@/core/sites', () => ({
  injectionMatches: vi.fn(() => []),
  SUPPORTED_MATCHES: [],
}));

// NOTICE: We do NOT mock '@/llm/agent'! Real Agent and real streamChat are used!

vi.mock('@/mcp/client', () => ({
  callTool: vi.fn(),
  describeTool: vi.fn(),
  getTools: vi.fn(async () => []),
  isMcpTool: vi.fn(() => false),
  needsConfirm: vi.fn(() => false),
}));

vi.mock('@/mcp/oauth', () => ({
  CALLBACK_PATH: '/vsub-mcp-oauth',
  completeAuthorize: vi.fn(),
}));

vi.mock('@/asr/session', () => ({
  handleSlice: vi.fn(),
  attach: vi.fn(),
}));

interface FakePort {
  name: string;
  onMessage: { addListener(listener: (command: ChatPortCommand) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: unknown): void;
}

const page: PageVideo = {
  tid: 'youtube',
  vid: 'video-1',
  url: 'https://www.youtube.com/watch?v=video-1',
  title: 'Video title',
  durationMs: 60_000,
  currentMs: 0,
  paused: false,
};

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
    sendMessage: vi.fn(async () => page),
    update: vi.fn(async () => {}),
  },
  scripting: {
    unregisterContentScripts: vi.fn(async () => {}),
    registerContentScripts: vi.fn(async () => {}),
  },
};

vi.stubGlobal('chrome', chromeMock);
vi.stubGlobal('defineBackground', (entrypoint: () => void) => entrypoint);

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

function stubFetch(response: Response | (() => Promise<Response>)) {
  const fetchMock = vi.fn().mockImplementation(typeof response === 'function' ? response : () => Promise.resolve(response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function settings(saveHistory: boolean, autoTitle = false) {
  return {
    ...DEFAULT_SETTINGS,
    providers: [{ id: 'provider', name: 'Provider', baseURL: 'https://example.com', apiKey: 'key', model: 'model' }],
    activeProviderId: 'provider',
    chat: { saveHistory, autoTitle },
  };
}

function connectChatPort() {
  let onMessage: ((command: ChatPortCommand) => void) | undefined;
  const emittedEvents: ChatPortEvent[] = [];
  const port: FakePort = {
    name: CHAT_PORT,
    onMessage: {
      addListener: (listener) => {
        onMessage = listener;
      },
    },
    onDisconnect: { addListener: vi.fn() },
    postMessage: (event) => emittedEvents.push(event as ChatPortEvent),
  };

  onConnectListeners[0]!(port);
  return {
    send(command: ChatPortCommand) {
      onMessage!(command);
    },
    events: emittedEvents,
  };
}

describe('background chat Port flow with real Agent and ReadableStream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chromeMock.tabs.sendMessage.mockResolvedValue(page);
    durableSessionIds.clear();
    durableSessionIds.add('session-1');
    persistedMessageStore.length = 0;
    getSettings.mockResolvedValue(settings(true, true));
    listMessages.mockResolvedValue([]);
    updateConversationTitleIfDefault.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('successful turn emits done, persists complete status and triggers auto-titling', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Complete answer.' }, finish_reason: 'stop' }] }),
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Hello' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Complete answer.',
      status: 'complete',
    });

    await vi.waitFor(() => {
      expect(updateConversationTitleIfDefault).toHaveBeenCalledWith('session-1', 'Hello');
    });
  });

  it('DONE-only turn emits done and persists complete status', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Done-only answer.' } }] }),
        'data: [DONE]\n\n',
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Hello' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Done-only answer.',
      status: 'complete',
    });
  });

  it('bare EOF truncation preserves visible text, emits error, never emits done, persists failed, skips auto-titling', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Cut off text ' } }] }),
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Hello' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(chat.events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('')).toBe(
      'Cut off text ',
    );

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Cut off text ',
      status: 'failed',
    });

    // Auto-titling must NOT be called for failed turns
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  it('finish_reason=length emits error, never emits done, persists failed', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Token budget exceeded...' }, finish_reason: 'length' }] }),
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Write a novel' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Token budget exceeded...',
      status: 'failed',
    });
  });

  it('streamed error chunk after prior deltas emits error, never emits done, persists failed with prior text', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Partial text before error. ' } }] }),
        'data: {"error":{"message":"Rate limit exceeded"}}\n\n',
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Prompt' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Partial text before error. ',
      status: 'failed',
    });
  });

  it('truncated tool call does not execute tools and persists failed', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{"bad":' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'Info' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      status: 'failed',
    });
  });

  it('summarize command fails and persists failed when stream is truncated', async () => {
    loadTranscript.mockResolvedValueOnce({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [
        { idx: 0, fromMs: 0, toMs: 1000, content: 'Segment 1' },
      ],
      fetchedAt: Date.now(),
    });

    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Truncated summary...' } }] }),
      ]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-sum' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      status: 'failed',
    });
  });

  it('abort command mid-stream persists interrupted status', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'Some initial text ' } }] })));
        // Left open to simulate in-flight streaming
      },
    });
    stubFetch(new Response(stream, { status: 200 }));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-abort', text: 'Hello' });

    // Wait until initial text is received
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'delta')).toBe(true);
    });

    // Send abort
    chat.send({ type: 'abort', sessionId: 'session-1' });

    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(2);
    });

    const assistantMsg = persistedMessageStore.find((m) => m.role === 'assistant');
    expect(assistantMsg).toMatchObject({
      content: 'Some initial text ',
      status: 'interrupted',
    });
  });

  it('translate port saves validated transcript once and attaches originalFingerprint', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: '[0] 译文' }, finish_reason: 'stop' }] }),
      ]),
    );

    let onMessage: ((command: TranslatePortCommand) => void) | undefined;
    const emittedEvents: TranslatePortEvent[] = [];
    const port: FakePort = {
      name: TRANSLATE_PORT,
      onMessage: {
        addListener: (listener) => {
          onMessage = listener as unknown as (command: TranslatePortCommand) => void;
        },
      },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (event) => emittedEvents.push(event as TranslatePortEvent),
    };

    onConnectListeners[0]!(port);

    const testCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello' }];
    onMessage!({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'video-1' },
      cues: testCues,
      targetLang: 'zh-CN',
      originalFingerprint: 'v1-test-fp',
    });

    await vi.waitFor(() => {
      expect(emittedEvents.some((e) => e.type === 'done')).toBe(true);
    });

    expect(saveTranscriptToDB).toHaveBeenCalledOnce();
    const savedArg = (saveTranscriptToDB as any).mock.calls[0][0];
    expect(savedArg.originalFingerprint).toBe('v1-test-fp');
    expect(savedArg.cues[0].content).toBe('译文');
  });

  it('translate port never saves to DB and emits error on retry exhaustion', async () => {
    // Model fails to output cue [0] across all attempts
    stubFetch(async () =>
      sseResponse([
        data({ choices: [{ delta: { content: '[99] 错位' }, finish_reason: 'stop' }] }),
      ]),
    );

    let onMessage: ((command: TranslatePortCommand) => void) | undefined;
    const emittedEvents: TranslatePortEvent[] = [];
    const port: FakePort = {
      name: TRANSLATE_PORT,
      onMessage: {
        addListener: (listener) => {
          onMessage = listener as unknown as (command: TranslatePortCommand) => void;
        },
      },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (event) => emittedEvents.push(event as TranslatePortEvent),
    };

    onConnectListeners[0]!(port);

    const testCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello' }];
    onMessage!({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'video-1' },
      cues: testCues,
      targetLang: 'zh-CN',
      originalFingerprint: 'v1-test-fp',
    });

    await vi.waitFor(() => {
      expect(emittedEvents.some((e) => e.type === 'error')).toBe(true);
    });

    expect(emittedEvents.some((e) => e.type === 'done')).toBe(false);
    expect(saveTranscriptToDB).not.toHaveBeenCalled();
    const errorEvent = emittedEvents.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent.message).toContain('重试耗尽');
  });

  it('rejects stalled task A from overwriting cache or emitting done when task B arrives (adversarial deferred save)', async () => {
    let resolveSaveA!: () => void;
    const saveAPromise = new Promise<void>((resolve) => {
      resolveSaveA = resolve;
    });

    const savedVidOrder: string[] = [];

    (saveTranscriptToDB as any).mockImplementation(async (t: any) => {
      if (t.vid === 'vid-A') {
        await saveAPromise;
      }
      savedVidOrder.push(t.vid);
      return true;
    });

    stubFetch(async () => {
      // Return translation based on prompt content
      return sseResponse([
        data({ choices: [{ delta: { content: '[0] 译文' }, finish_reason: 'stop' }] }),
      ]);
    });

    let onMessage: ((command: TranslatePortCommand) => void) | undefined;
    const emittedEvents: TranslatePortEvent[] = [];
    const port: FakePort = {
      name: TRANSLATE_PORT,
      onMessage: {
        addListener: (listener) => {
          onMessage = listener as unknown as (command: TranslatePortCommand) => void;
        },
      },
      onDisconnect: { addListener: vi.fn() },
      postMessage: (event) => emittedEvents.push(event as TranslatePortEvent),
    };

    onConnectListeners[0]!(port);

    // 1. Task A starts
    onMessage!({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'vid-A' },
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Text A' }],
      targetLang: 'zh-CN',
      originalFingerprint: 'fp-A',
    });

    // Wait until Task A reaches saveTranscriptToDB and is stalled
    await vi.waitFor(() => {
      expect(saveTranscriptToDB).toHaveBeenCalled();
    });

    // 2. Task B starts before Task A finishes saving
    onMessage!({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'vid-B' },
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Text B' }],
      targetLang: 'zh-CN',
      originalFingerprint: 'fp-B',
    });

    // Task B completes and emits done
    await vi.waitFor(() => {
      const doneEvent = emittedEvents.find((e) => e.type === 'done') as { type: 'done'; transcript: any };
      expect(doneEvent).toBeDefined();
      expect(doneEvent.transcript.vid).toBe('vid-B');
    });

    // 3. Now resolve Task A's stalled save
    resolveSaveA();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Stale Task A must NEVER emit done to the port
    const doneEvents = emittedEvents.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect((doneEvents[0] as any).transcript.vid).toBe('vid-B');

    // Stale Task A must not emit any new events after B finished
    expect(emittedEvents.some((e) => (e as any).transcript?.vid === 'vid-A')).toBe(false);
  });
});
