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
  kind?: string;
  content: string;
  status: string;
  turnId?: string;
}> = [];

const saveMessage = vi.fn(async (message: unknown) => {
  const candidate = message as {
    conversationId?: string;
    role?: string;
    kind?: string;
    content?: string;
    status?: string;
    turnId?: string;
  };
  if (!candidate.conversationId || !durableSessionIds.has(candidate.conversationId)) return false;
  persistedMessageStore.push({
    conversationId: candidate.conversationId,
    role: candidate.role ?? '',
    kind: candidate.kind,
    content: candidate.content ?? '',
    status: candidate.status ?? '',
    turnId: candidate.turnId,
  });
  return true;
});

const saveSummaryTurn = vi.fn(
  async (
    userMsg: any,
    assistantMsg: any,
    options?: { signal?: AbortSignal; owns?: () => boolean },
  ) => {
    if (options?.signal?.aborted || (options?.owns && !options.owns())) return false;
    if (!userMsg.conversationId || !durableSessionIds.has(userMsg.conversationId)) return false;
    persistedMessageStore.push({
      conversationId: userMsg.conversationId,
      role: userMsg.role ?? '',
      kind: userMsg.kind,
      content: userMsg.content ?? '',
      status: userMsg.status ?? '',
      turnId: userMsg.turnId,
    });
    persistedMessageStore.push({
      conversationId: assistantMsg.conversationId,
      role: assistantMsg.role ?? '',
      kind: assistantMsg.kind,
      content: assistantMsg.content ?? '',
      status: assistantMsg.status ?? '',
      turnId: assistantMsg.turnId,
    });
    return true;
  },
);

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
  saveSummaryTurn,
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

function stubFetch(
  response: Response | ((input?: any, init?: any) => Promise<Response>),
) {
  const fetchMock = vi.fn().mockImplementation(
    typeof response === 'function' ? response : () => Promise.resolve(response),
  );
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
  let onDisconnect: (() => void) | undefined;
  const emittedEvents: ChatPortEvent[] = [];
  const port: FakePort = {
    name: CHAT_PORT,
    onMessage: {
      addListener: (listener) => {
        onMessage = listener;
      },
    },
    onDisconnect: {
      addListener: (listener) => {
        onDisconnect = listener;
      },
    },
    postMessage: (event) => emittedEvents.push(event as ChatPortEvent),
  };

  onConnectListeners[0]!(port);
  return {
    send(command: ChatPortCommand) {
      onMessage!(command);
    },
    disconnect() {
      onDisconnect?.();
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

  it('summarize command fails and leaves persistent-store with zero summary entries when stream is truncated', async () => {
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
    expect(persistedMessageStore).toHaveLength(0);
    expect(saveSummaryTurn).not.toHaveBeenCalled();
  });

  it('summarize followed by immediate queued followup sends final chapters once without map cues, and persists coherent messages', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [
        { idx: 0, fromMs: 0, toMs: 1000, content: 'Raw subtitle cue 1' },
        { idx: 1, fromMs: 1000, toMs: 2000, content: 'Raw subtitle cue 2' },
      ],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Map step
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map analysis chunk 1' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (callCount === 2) {
        // Reduce step
        return sseResponse([
          data({ choices: [{ delta: { content: '## 第1章：引言\n## 第2章：核心内容\n## 第3章：总结' }, finish_reason: 'stop' }] }),
        ]);
      }
      // Followup question turn
      return sseResponse([
        data({ choices: [{ delta: { content: '这是第2章的核心细节。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });

    // Send summarize
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-sum' });

    // When summarize done is received, immediately dispatch queued follow-up
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-followup', text: '展开第2章' });

    await vi.waitFor(() => {
      const doneEvents = chat.events.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(2);
    });

    // 3 fetch calls: 1 map + 1 reduce + 1 followup
    expect(callCount).toBe(3);

    // Inspect the messages sent in the 3rd fetch call (follow-up)
    const followupInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    const followupPayload = JSON.parse(followupInit.body as string);
    const followupMessages = followupPayload.messages as Array<{ role: string; content: string }>;

    // Messages must contain: system, user summary instruction, assistant final summary, user followup question
    expect(followupMessages).toHaveLength(4);
    expect(followupMessages[0]!.role).toBe('system');
    expect(followupMessages[1]).toEqual({
      role: 'user',
      content: '把这个视频总结成章节。',
    });
    expect(followupMessages[2]).toEqual({
      role: 'assistant',
      content: '## 第1章：引言\n## 第2章：核心内容\n## 第3章：总结',
    });
    expect(followupMessages[3]).toEqual({
      role: 'user',
      content: '展开第2章',
    });

    // Subtitle raw cues or map intermediate summaries must NEVER appear in history turns
    const historyTurns = followupMessages.slice(1);
    const historyContent = historyTurns.map((m) => m.content).join(' ');
    expect(historyContent).not.toContain('Raw subtitle cue 1');
    expect(historyContent).not.toContain('Raw subtitle cue 2');
    expect(historyContent).not.toContain('Map analysis chunk 1');

    // Persistence: exactly 4 coherent messages
    await vi.waitFor(() => {
      expect(persistedMessageStore).toHaveLength(4);
    });

    expect(persistedMessageStore).toEqual([
      {
        conversationId: 'session-1',
        role: 'user',
        kind: 'summary',
        content: '把这个视频总结成章节。',
        status: 'complete',
        turnId: 'turn-sum',
      },
      {
        conversationId: 'session-1',
        role: 'assistant',
        kind: 'summary',
        content: '## 第1章：引言\n## 第2章：核心内容\n## 第3章：总结',
        status: 'complete',
        turnId: 'turn-sum',
      },
      {
        conversationId: 'session-1',
        role: 'user',
        kind: 'chat',
        content: '展开第2章',
        status: 'complete',
        turnId: 'turn-followup',
      },
      {
        conversationId: 'session-1',
        role: 'assistant',
        kind: 'chat',
        content: '这是第2章的核心细节。',
        status: 'complete',
        turnId: 'turn-followup',
      },
    ]);
  });

  it('restoring conversation after summary does not duplicate summary messages on followup', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    // Populate persisted store as if summary previously completed
    persistedMessageStore.push(
      {
        conversationId: 'session-1',
        role: 'user',
        content: '把这个视频总结成章节。',
        status: 'complete',
      },
      {
        conversationId: 'session-1',
        role: 'assistant',
        content: '## 已保存的章节总结',
        status: 'complete',
      },
    );

    listMessages.mockResolvedValue([
      { role: 'user', content: '把这个视频总结成章节。' },
      { role: 'assistant', content: '## 已保存的章节总结' },
    ]);

    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '恢复后的追问回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });

    // Wait a tick for restoration to resolve
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-restore-followup', text: '展开第1章' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const followupInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const followupPayload = JSON.parse(followupInit.body as string);
    const followupMessages = followupPayload.messages as Array<{ role: string; content: string }>;

    // Must be exactly 4 messages, NOT duplicated: system, user summary, assistant summary, user followup
    expect(followupMessages).toHaveLength(4);
    expect(followupMessages[1]).toEqual({ role: 'user', content: '把这个视频总结成章节。' });
    expect(followupMessages[2]).toEqual({ role: 'assistant', content: '## 已保存的章节总结' });
    expect(followupMessages[3]).toEqual({ role: 'user', content: '展开第1章' });

    // Ensure persisted messages also has no duplicates
    const summaryUserCount = persistedMessageStore.filter(
      (m) => m.role === 'user' && m.content === '把这个视频总结成章节。',
    ).length;
    expect(summaryUserCount).toBe(1);
  });

  it('temporary session with saveHistory=false supports summary followup in memory but emits no persisted messages', async () => {
    getSettings.mockResolvedValue(settings(false, false));

    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Temp cue' }],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Map
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (callCount === 2) {
        // Reduce
        return sseResponse([
          data({ choices: [{ delta: { content: '## 临时总结' }, finish_reason: 'stop' }] }),
        ]);
      }
      // Followup
      return sseResponse([
        data({ choices: [{ delta: { content: '临时会话追问回复。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'temp-session', turnId: 'turn-temp-sum' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    chat.send({ type: 'send', tabId: 1, sessionId: 'temp-session', turnId: 'turn-temp-follow', text: '追问临时内容' });

    await vi.waitFor(() => {
      const doneEvents = chat.events.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(2);
    });

    // Verify in-memory history reached model in 3rd fetch call
    expect(callCount).toBe(3);
    const followupInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    const followupPayload = JSON.parse(followupInit.body as string);
    const followupMessages = followupPayload.messages as Array<{ role: string; content: string }>;

    expect(followupMessages).toHaveLength(4);
    expect(followupMessages[1]).toEqual({ role: 'user', content: '把这个视频总结成章节。' });
    expect(followupMessages[2]).toEqual({ role: 'assistant', content: '## 临时总结' });
    expect(followupMessages[3]).toEqual({ role: 'user', content: '追问临时内容' });

    // Crucial: NO persisted messages when saveHistory is false
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('summary failure does not pollute in-memory history for subsequent questions', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Map succeeds
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (callCount === 2) {
        // Reduce truncates bare EOF without stop
        return sseResponse([
          data({ choices: [{ delta: { content: 'Truncated reduce...' } }] }),
        ]);
      }
      // Followup question turn succeeds
      return sseResponse([
        data({ choices: [{ delta: { content: '正常回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-fail-sum' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    // Now send a regular question
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-next-q', text: '新问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // The 3rd fetch call is the question. Its history must NOT contain the failed summary
    expect(callCount).toBe(3);
    const followupInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    const followupPayload = JSON.parse(followupInit.body as string);
    const followupMessages = followupPayload.messages as Array<{ role: string; content: string }>;

    expect(followupMessages).toHaveLength(2);
    expect(followupMessages[0]!.role).toBe('system');
    expect(followupMessages[1]).toEqual({ role: 'user', content: '新问题' });
  });

  it('summary cancellation via abort mid-stream does not pollute history', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    const encoder = new TextEncoder();
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Stream left open
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'Map chunk 1' } }] })));
          },
        });
        return new Response(stream, { status: 200 });
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '正常回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-cancel-sum' });

    // Wait until map starts
    await vi.waitFor(() => {
      expect(callCount).toBe(1);
    });

    // Abort mid-stream
    chat.send({ type: 'abort', sessionId: 'session-1' });

    // Now send new question
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-after-cancel', text: '取消后的新问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const qPayload = JSON.parse(qInit.body as string);
    const qMessages = qPayload.messages as Array<{ role: string; content: string }>;

    expect(qMessages).toHaveLength(2);
    expect(qMessages[0]!.role).toBe('system');
    expect(qMessages[1]).toEqual({ role: 'user', content: '取消后的新问题' });
  });

  it('session switch during summarize aborts summary and prevents polluting the new session history', async () => {
    durableSessionIds.add('session-2');
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    const encoder = new TextEncoder();
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Stream left open for session 1 summarize
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'Map chunk 1' } }] })));
          },
        });
        return new Response(stream, { status: 200 });
      }
      return sseResponse([
        data({ choices: [{ delta: { content: 'Session 2 回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-sum-s1' });

    await vi.waitFor(() => {
      expect(callCount).toBe(1);
    });

    // Switch session to session-2
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-2' });

    // Send question in session 2
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-q-s2', text: 'Hello Session 2' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Check fetch call for session 2
    const s2Init = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const s2Payload = JSON.parse(s2Init.body as string);
    const s2Messages = s2Payload.messages as Array<{ role: string; content: string }>;

    expect(s2Messages).toHaveLength(2);
    expect(s2Messages[1]).toEqual({ role: 'user', content: 'Hello Session 2' });

    // Verify session 2 persisted messages contains only session 2
    const s2Persisted = persistedMessageStore.filter((m) => m.conversationId === 'session-2');
    expect(s2Persisted.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(s2Persisted[0]!.content).toBe('Hello Session 2');
  });

  it('stale late completion from replaced summarize does not update history or emit done', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveMapChunk!: () => void;
    const mapChunkPromise = new Promise<void>((resolve) => {
      resolveMapChunk = resolve;
    });

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isQuestion = messages.some((m) => m.content === '抢先提问');
      const isReduce = messages.some((m) => m.content.includes('合并') || m.content.includes('总结'));

      if (isQuestion) {
        return sseResponse([
          data({ choices: [{ delta: { content: '回答替换后问题。' }, finish_reason: 'stop' }] }),
        ]);
      }

      if (isReduce) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Late summary' }, finish_reason: 'stop' }] }),
        ]);
      }

      // Map step
      await mapChunkPromise;
      return sseResponse([
        data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-stale-sum' });

    // Before map resolves, send a new command that supersedes summarize
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-supersede', text: '抢先提问' });

    // Now let the delayed map chunk resolve late
    resolveMapChunk();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // The supersede question should have run
    const qCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === '抢先提问');
    });
    expect(qCall).toBeDefined();
    const qPayload = JSON.parse((qCall![1] as RequestInit).body as string);
    const qMessages = qPayload.messages as Array<{ role: string; content: string }>;

    expect(qMessages).toHaveLength(2);
    expect(qMessages[1]).toEqual({ role: 'user', content: '抢先提问' });

    // Exactly one done event (from the superseding question, NOT the stale summarize)
    const doneEvents = chat.events.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]!.turnId).toBe('turn-supersede');
  });

  it('same-session attach during normal streaming does not abort or advance epoch and preserves stream events', async () => {
    const encoder = new TextEncoder();
    let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        controllerRef = c;
        controllerRef.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'chunk 1 ' } }] })));
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-normal-stream', text: 'Hello streaming' });

    // Wait until chunk 1 delta is observed
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'delta' && (e as any).text === 'chunk 1 ')).toBe(true);
    });

    // Send same-session attach while stream is in flight
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });

    // Enqueue chunk 2 and stop
    controllerRef.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'chunk 2' }, finish_reason: 'stop' }] })));
    controllerRef.close();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    const deltas = chat.events.filter((e) => e.type === 'delta').map((e) => (e as any).text).join('');
    expect(deltas).toBe('chunk 1 chunk 2');
  });

  it('same-session attach during summary streaming does not abort summary and preserves summary done and followup', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    const encoder = new TextEncoder();
    let reduceController!: ReadableStreamDefaultController<Uint8Array>;

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isQuestion = messages.some((m) => m.content === '追问');
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('分段摘要') || m.content.includes('Cue'));

      if (isQuestion) {
        return sseResponse([
          data({ choices: [{ delta: { content: '追问成功。' }, finish_reason: 'stop' }] }),
        ]);
      }

      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }

      // Reduce step: stream with controller
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          reduceController = c;
          reduceController.enqueue(encoder.encode(data({ choices: [{ delta: { content: '## 章节 1' } }] })));
        },
      });
      return new Response(stream, { status: 200 });
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-stream-sum' });

    // Wait until reduce delta is observed
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'delta' && (e as any).text === '## 章节 1')).toBe(true);
    });

    // Send same-session attach during summary stream
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });

    // Complete reduce
    reduceController.enqueue(encoder.encode(data({ choices: [{ delta: { content: '\n## 章节 2' }, finish_reason: 'stop' }] })));
    reduceController.close();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Immediate followup
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-after-attach', text: '追问' });

    await vi.waitFor(() => {
      const doneEvents = chat.events.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(2);
    });

    const qCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === '追问');
    });
    expect(qCall).toBeDefined();
    const qMessages = JSON.parse((qCall![1] as RequestInit).body as string).messages;
    expect(qMessages[2]).toEqual({ role: 'assistant', content: '## 章节 1\n## 章节 2' });
  });

  it('same-session attach during idle temporary session retains in-memory summary and enables followup', async () => {
    getSettings.mockResolvedValue(settings(false, false));

    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isQuestion = messages.some((m) => m.content === '临时追问');
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));

      if (isQuestion) {
        return sseResponse([
          data({ choices: [{ delta: { content: '临时追问回答。' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 临时总结内容' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'temp-session' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'temp-session', turnId: 'turn-temp-1' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Port is now idle. Send same-session attach (which must not wipe in-memory history)
    chat.send({ type: 'attach', tabId: 1, sessionId: 'temp-session' });

    // Send followup
    chat.send({ type: 'send', tabId: 1, sessionId: 'temp-session', turnId: 'turn-temp-followup', text: '临时追问' });

    await vi.waitFor(() => {
      const doneEvents = chat.events.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(2);
    });

    const qCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === '临时追问');
    });
    expect(qCall).toBeDefined();
    const qMessages = JSON.parse((qCall![1] as RequestInit).body as string).messages;
    expect(qMessages).toHaveLength(4);
    expect(qMessages[2]).toEqual({ role: 'assistant', content: '## 临时总结内容' });
  });

  it('reconnect and restore after summary failure excludes failed summary from model history', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    listMessages.mockResolvedValue([
      { role: 'user', content: '把这个视频总结成章节。', turnId: 'fail-turn', kind: 'summary', status: 'complete' } as any,
      { role: 'assistant', content: '', turnId: 'fail-turn', kind: 'summary', status: 'failed' } as any,
    ]);

    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '恢复后回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '恢复后新提问' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const qMessages = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).messages;
    expect(qMessages).toHaveLength(2);
    expect(qMessages[0].role).toBe('system');
    expect(qMessages[1]).toEqual({ role: 'user', content: '恢复后新提问' });
  });

  it('reconnect and restore after summary abort excludes aborted summary from model history', async () => {
    listMessages.mockResolvedValue([
      { role: 'user', content: '把这个视频总结成章节。', turnId: 'abort-turn', kind: 'summary', status: 'complete' } as any,
      { role: 'assistant', content: 'partial', turnId: 'abort-turn', kind: 'summary', status: 'interrupted' } as any,
    ]);

    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '中止后新提问' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qMessages = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).messages;
    expect(qMessages).toHaveLength(2);
    expect(qMessages[1]).toEqual({ role: 'user', content: '中止后新提问' });
  });

  it('reconnect and restore preserves ordinary chat failure retention', async () => {
    listMessages.mockResolvedValue([
      { role: 'user', content: '普通问题', turnId: 'chat-turn', status: 'complete' } as any,
      { role: 'assistant', content: '部分截断回答', turnId: 'chat-turn', status: 'failed' } as any,
    ]);

    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '普通聊天后续回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '普通聊天后续' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qMessages = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string).messages;
    expect(qMessages).toHaveLength(4);
    expect(qMessages[1]).toEqual({ role: 'user', content: '普通问题' });
    expect(qMessages[2]).toEqual({ role: 'assistant', content: '部分截断回答' });
    expect(qMessages[3]).toEqual({ role: 'user', content: '普通聊天后续' });
  });

  it('delayed saveSummaryTurn blocks port-visible done and memory mutation until storage succeeds', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveSave!: () => void;
    const savePromise = new Promise<void>((r) => {
      resolveSave = r;
    });

    saveSummaryTurn.mockImplementationOnce(async (userMsg: any, assistantMsg: any) => {
      await savePromise;
      persistedMessageStore.push({ ...userMsg });
      persistedMessageStore.push({ ...assistantMsg });
      return true;
    });

    stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 成功总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-delay-sum' });

    // Wait until saveSummaryTurn has been called
    await vi.waitFor(() => {
      expect(saveSummaryTurn).toHaveBeenCalled();
    });

    // Before savePromise resolves: done must NOT be emitted
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);

    // Now resolve savePromise
    resolveSave();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Both storage and memory commitments established
    expect(persistedMessageStore.some((m) => m.content === '## 成功总结')).toBe(true);
  });

  it('rejected saveSummaryTurn emits error, never emits done, and does not append to memory history', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    saveSummaryTurn.mockResolvedValueOnce(false);

    stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-fail-save' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('saveSummaryTurn assistant-side rejection after user candidate leaves persistent-store with zero summary entries', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    // Simulate assistant-side candidate rejection in atomic save
    saveSummaryTurn.mockResolvedValueOnce(false);

    stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-fail-asst-save' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('superseding send during delayed saveSummaryTurn cancels summary commit and leaves history clean', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveSave!: () => void;
    const savePromise = new Promise<void>((r) => {
      resolveSave = r;
    });

    saveSummaryTurn.mockImplementationOnce(async (_u: any, _a: any, options?: { signal?: AbortSignal; owns?: () => boolean }) => {
      await savePromise;
      if (options?.signal?.aborted || (options?.owns && !options.owns())) return false;
      return true;
    });

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isSuper = messages.some((m) => m.content === '抢先提问');
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));

      if (isSuper) {
        return sseResponse([
          data({ choices: [{ delta: { content: '抢先回答。' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 迟到的总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-delayed-sum' });

    // Wait until summarize starts saving
    await vi.waitFor(() => {
      expect(saveSummaryTurn).toHaveBeenCalled();
    });

    // Send superseding send before saveSummaryTurn resolves
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-super', text: '抢先提问' });

    // Now resolve delayed saveSummaryTurn
    resolveSave();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Exactly one done event for turn-super
    const doneEvents = chat.events.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]!.turnId).toBe('turn-super');

    const superCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === '抢先提问');
    });
    expect(superCall).toBeDefined();
    const superMessages = JSON.parse((superCall![1] as RequestInit).body as string).messages;
    expect(superMessages).toHaveLength(2);
    expect(superMessages[1]).toEqual({ role: 'user', content: '抢先提问' });
  });

  it('session switch attach during delayed saveSummaryTurn cancels summary commit and does not pollute new session', async () => {
    durableSessionIds.add('session-2');
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveSave!: () => void;
    const savePromise = new Promise<void>((r) => {
      resolveSave = r;
    });

    saveSummaryTurn.mockImplementationOnce(async (_u: any, _a: any, options?: { signal?: AbortSignal; owns?: () => boolean }) => {
      await savePromise;
      if (options?.signal?.aborted || (options?.owns && !options.owns())) return false;
      return true;
    });

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isS2 = messages.some((m) => m.content === 'Session 2 提问');
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));

      if (isS2) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'S2 回答。' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## S1 迟到总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-s1-delayed' });

    await vi.waitFor(() => {
      expect(saveSummaryTurn).toHaveBeenCalled();
    });

    // Switch to session 2
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-2' });

    // Send in session 2
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-s2-send', text: 'Session 2 提问' });

    // Now resolve delayed saveSummaryTurn for session 1
    resolveSave();

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done' && e.sessionId === 'session-2')).toBe(true);
    });

    // Session 1 stale summary must NOT emit done
    expect(chat.events.some((e) => e.type === 'done' && e.sessionId === 'session-1')).toBe(false);

    const s2Call = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === 'Session 2 提问');
    });
    expect(s2Call).toBeDefined();
    const s2Messages = JSON.parse((s2Call![1] as RequestInit).body as string).messages;
    expect(s2Messages).toHaveLength(2);
    expect(s2Messages[1]).toEqual({ role: 'user', content: 'Session 2 提问' });
  });

  it('port disconnect during delayed saveSummaryTurn cancels summary commit and emits no stale done', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveSave!: () => void;
    const savePromise = new Promise<void>((r) => {
      resolveSave = r;
    });

    saveSummaryTurn.mockImplementationOnce(async (_u: any, _a: any, options?: { signal?: AbortSignal; owns?: () => boolean }) => {
      await savePromise;
      if (options?.signal?.aborted || (options?.owns && !options.owns())) return false;
      return true;
    });

    stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 断开前总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-disconnect-sum' });

    await vi.waitFor(() => {
      expect(saveSummaryTurn).toHaveBeenCalled();
    });

    // Disconnect port
    chat.disconnect();

    // Now resolve saveSummaryTurn
    resolveSave();

    await new Promise((resolve) => setTimeout(resolve, 50));

    // Stale summary must NOT emit done
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('supersession during delayed auto-title allows immediate followup without blocking', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let resolveTitle!: () => void;
    const titlePromise = new Promise<void>((r) => {
      resolveTitle = r;
    });

    updateConversationTitleIfDefault.mockImplementationOnce(async () => {
      await titlePromise;
      return null;
    });

    const fetchMock = stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isFollowup = messages.some((m) => m.content === '追问内容');
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));

      if (isFollowup) {
        return sseResponse([
          data({ choices: [{ delta: { content: '追问回答。' }, finish_reason: 'stop' }] }),
        ]);
      }
      if (isMap) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '## 章节总结' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-sum-title' });

    // Wait for summarize done
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Auto-title was started in background and is paused on titlePromise.
    // Send immediate queued followup right now:
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-followup-title', text: '追问内容' });

    // Follow-up question should complete and emit done without waiting for auto-title to resolve!
    await vi.waitFor(() => {
      const doneEvents = chat.events.filter((e) => e.type === 'done');
      expect(doneEvents).toHaveLength(2);
    });

    const followupCall = fetchMock.mock.calls.find((call) => {
      const body = JSON.parse((call[1] as RequestInit).body as string);
      return (body.messages as Array<{ role: string; content: string }>).some((m) => m.content === '追问内容');
    });
    expect(followupCall).toBeDefined();
    const followupMessages = JSON.parse((followupCall![1] as RequestInit).body as string).messages;
    expect(followupMessages).toHaveLength(4);
    expect(followupMessages[2]).toEqual({ role: 'assistant', content: '## 章节总结' });

    // Now resolve titlePromise
    resolveTitle();
  });

  it('late non-AbortError failure after ownership loss emits no error and leaves store clean', async () => {
    loadTranscript.mockResolvedValue({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Cue' }],
      fetchedAt: Date.now(),
    });

    let rejectLateError!: (err: Error) => void;
    const lateErrorPromise = new Promise<Response>((_, reject) => {
      rejectLateError = reject;
    });
    lateErrorPromise.catch(() => {});

    stubFetch(async (_input, init) => {
      const body = JSON.parse((init as RequestInit).body as string);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const isMap = messages.some((m) => m.content.includes('分段') || m.content.includes('Cue'));
      if (isMap) {
        return lateErrorPromise;
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-late-fail-sum' });

    // Supersede summarize with abort
    chat.send({ type: 'abort', sessionId: 'session-1' });

    // Now throw a regular late non-AbortError
    rejectLateError(new Error('Gateway 502 Bad Gateway'));

    await new Promise((resolve) => setTimeout(resolve, 50));

    // Stale summarize error must NOT be emitted to port
    expect(chat.events.some((e) => e.type === 'error')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('ordinary failed chat with exact same text as summarize instruction is retained after reconnect', async () => {
    // Ordinary chat message with kind: 'chat', status: 'failed'
    listMessages.mockResolvedValue([
      {
        id: 'msg-ordinary-user',
        conversationId: 'session-1',
        turnId: 'ordinary-turn',
        role: 'user',
        kind: 'chat',
        content: '把这个视频总结成章节。',
        status: 'complete',
      } as any,
      {
        id: 'msg-ordinary-asst',
        conversationId: 'session-1',
        turnId: 'ordinary-turn',
        role: 'assistant',
        kind: 'chat',
        content: '部分普通回答截断',
        status: 'failed',
      } as any,
    ]);

    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '普通追问回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '继续普通问答' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qCall = fetchMock.mock.calls[0]![1] as RequestInit;
    const qMessages = JSON.parse(qCall.body as string).messages;
    expect(qMessages).toHaveLength(4);
    expect(qMessages[1]).toEqual({ role: 'user', content: '把这个视频总结成章节。' });
    expect(qMessages[2]).toEqual({ role: 'assistant', content: '部分普通回答截断' });
    expect(qMessages[3]).toEqual({ role: 'user', content: '继续普通问答' });
  });

  it('early summarize failure due to missing provider creates zero durable records and leaves clean next model history', async () => {
    getSettings.mockResolvedValueOnce({
      ...settings(true, true),
      providers: [],
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-no-prov' });

    await vi.waitFor(() => {
      expect(
        chat.events.some(
          (e) => e.type === 'error' && (e as any).message?.includes('还没有配置模型'),
        ),
      ).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);

    // Reconnect with provider configured and send normal question
    getSettings.mockResolvedValue(settings(true, true));
    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '配置后回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat2 = connectChatPort();
    chat2.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat2.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '配置后提问' });

    await vi.waitFor(() => {
      expect(chat2.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qCall = fetchMock.mock.calls[0]![1] as RequestInit;
    const qMessages = JSON.parse(qCall.body as string).messages;
    expect(qMessages).toHaveLength(2);
    expect(qMessages[0].role).toBe('system');
    expect(qMessages[1]).toEqual({ role: 'user', content: '配置后提问' });
  });

  it('early summarize failure due to page probe failure creates zero durable records and leaves clean next model history', async () => {
    chromeMock.tabs.sendMessage.mockResolvedValueOnce(null as any);

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-no-page' });

    await vi.waitFor(() => {
      expect(
        chat.events.some(
          (e) => e.type === 'error' && (e as any).message?.includes('没找到视频'),
        ),
      ).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);

    // Reconnect after probe succeeds
    chromeMock.tabs.sendMessage.mockResolvedValue(page);
    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '页面恢复后回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat2 = connectChatPort();
    chat2.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat2.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '页面恢复后提问' });

    await vi.waitFor(() => {
      expect(chat2.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qCall = fetchMock.mock.calls[0]![1] as RequestInit;
    const qMessages = JSON.parse(qCall.body as string).messages;
    expect(qMessages).toHaveLength(2);
    expect(qMessages[0].role).toBe('system');
    expect(qMessages[1]).toEqual({ role: 'user', content: '页面恢复后提问' });
  });

  it('early summarize failure due to missing transcript creates zero durable records and leaves clean next model history', async () => {
    loadTranscript.mockResolvedValueOnce(null);

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-no-trans' });

    await vi.waitFor(() => {
      expect(
        chat.events.some(
          (e) => e.type === 'error' && (e as any).message?.includes('请先抓取字幕'),
        ),
      ).toBe(true);
    });

    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    expect(persistedMessageStore).toHaveLength(0);

    // Reconnect and ask normal question
    const fetchMock = stubFetch(async () => {
      return sseResponse([
        data({ choices: [{ delta: { content: '无字幕后回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat2 = connectChatPort();
    chat2.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();

    chat2.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '抓取字幕后提问' });

    await vi.waitFor(() => {
      expect(chat2.events.some((e) => e.type === 'done')).toBe(true);
    });

    const qCall = fetchMock.mock.calls[0]![1] as RequestInit;
    const qMessages = JSON.parse(qCall.body as string).messages;
    expect(qMessages).toHaveLength(2);
    expect(qMessages[0].role).toBe('system');
    expect(qMessages[1]).toEqual({ role: 'user', content: '抓取字幕后提问' });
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
