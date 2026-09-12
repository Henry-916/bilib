import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, CHAT_PORT, type ChatPortCommand, type ChatPortEvent, type PageVideo } from '@/core/messaging';
import type { ChatMessage } from '@/llm/openai-compat';
import type { RunTurnResult } from '@/llm/agent';

const getSettings = vi.fn();
const loadTranscript = vi.fn(async () => null);
const durableSessionIds = new Set<string>();
const persistedMessageStore: Array<{ conversationId: string; role: string; content: string; status: string }> = [];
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
const modelHistorySnapshots: ChatMessage[][] = [];
const runTurn = vi.fn(
  async (
    history: ChatMessage[],
    text: string,
    deps: { emit: (event: ChatPortEvent) => void },
  ): Promise<RunTurnResult> => {
    modelHistorySnapshots.push(history.map((message) => ({ ...message })));
    history.push({ role: 'user', content: text });
    history.push({ role: 'assistant', content: `answer:${text}` });
    deps.emit({ type: 'delta', text: `answer:${text}` });
    deps.emit({ type: 'done' });
    return { status: 'complete' as const };
  },
);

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
  saveSummaryTurn: vi.fn(async () => true),
  updateConversation,
  updateConversationTitleIfDefault,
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
vi.mock('@/capture', () => ({
  capture: vi.fn(),
  clearSniffedPayloads: vi.fn(),
  recordSniffedPayload: vi.fn(),
}));
vi.mock('@/core/sites', () => ({
  injectionMatches: vi.fn(() => []),
  SUPPORTED_MATCHES: [],
}));
vi.mock('@/llm/agent', () => ({ runTurn, summarize: vi.fn() }));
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
  const port: FakePort = {
    name: CHAT_PORT,
    onMessage: {
      addListener: (listener) => {
        onMessage = listener;
      },
    },
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
  };

  onConnectListeners[0]!(port);
  return {
    send(command: ChatPortCommand) {
      onMessage!(command);
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function waitForRunTurnCount(count: number): Promise<void> {
  await vi.waitFor(() => expect(runTurn).toHaveBeenCalledTimes(count));
}

function persistedMessages(): Array<{ role: string; content: string; status: string }> {
  return saveMessage.mock.calls.map(([message]) => message as { role: string; content: string; status: string });
}

describe('background chat port', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelHistorySnapshots.length = 0;
    durableSessionIds.clear();
    durableSessionIds.add('session-1');
    persistedMessageStore.length = 0;
    getSettings.mockResolvedValue(settings(true));
    listMessages.mockResolvedValue([]);
    updateConversationTitleIfDefault.mockResolvedValue(null);
  });

  it('runs one model turn and persists exactly one user message for one send', async () => {
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-1', text: 'hello' });

    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(runTurn).toHaveBeenCalledOnce();
    expect(persistedMessages().filter((message) => message.role === 'user')).toHaveLength(1);
  });

  it('does not persist with saveHistory false and keeps port history between sends', async () => {
    getSettings.mockResolvedValue(settings(false));
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, text: 'first' });
    await waitForRunTurnCount(1);
    chat.send({ type: 'send', tabId: 1, text: 'second' });
    await waitForRunTurnCount(2);

    expect(saveMessage).not.toHaveBeenCalled();
    expect(modelHistorySnapshots[1]).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'answer:first' },
    ]);
  });

  it('persists both the user and assistant messages when history saving is enabled', async () => {
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'question' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(persistedMessages().map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(persistedMessages()[0]).toMatchObject({ content: 'question', status: 'complete' });
    expect(persistedMessages()[1]).toMatchObject({ content: 'answer:question', status: 'complete' });
  });

  it('does not persist messages for an unknown or temporary session id', async () => {
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'temporary-session', text: 'temporary question' });

    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(persistedMessageStore).toEqual([]);
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  it('does not update the title when autoTitle is disabled', async () => {
    getSettings.mockResolvedValue(settings(true, false));
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'should not title' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(updateConversation).not.toHaveBeenCalled();
  });

  it('does not overwrite a manually titled conversation', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    updateConversationTitleIfDefault.mockResolvedValue(null);
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'model generated title' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(updateConversationTitleIfDefault).toHaveBeenCalledOnce());
    expect(updateConversationTitleIfDefault).toHaveBeenCalledWith('session-1', 'model generated title');
    expect(updateConversation).not.toHaveBeenCalled();
  });

  it('persists tool-round exhaustion as failed and does not auto-title it', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      deps.emit({ type: 'delta', text: 'partial answer' });
      deps.emit({ type: 'error', message: 'tool rounds exhausted' });
      return { status: 'failed' as const };
    });
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'stuck' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(persistedMessages()[1]).toMatchObject({ content: 'partial answer', status: 'failed' });
    expect(updateConversation).not.toHaveBeenCalled();
  });

  it('uses one atomic default-title claim when turns race', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    let currentTitle = '新会话';
    let successfulClaims = 0;
    updateConversationTitleIfDefault.mockImplementation(async (_id, title) => {
      if (currentTitle !== '新会话') return null;
      currentTitle = title;
      successfulClaims += 1;
      return null;
    });
    const first = connectChatPort();
    const second = connectChatPort();

    first.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'first title' });
    second.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'second title' });

    await waitForRunTurnCount(2);
    await vi.waitFor(() => expect(updateConversationTitleIfDefault).toHaveBeenCalledTimes(2));
    expect(successfulClaims).toBe(1);
    expect(currentTitle).toMatch(/^(first title|second title)$/);
    expect(updateConversation).not.toHaveBeenCalled();
  });

  it('ignores stale attach restoration when switching sessions', async () => {
    const first = deferred<Array<{ role: 'user' | 'assistant'; content: string }>>();
    const second = deferred<Array<{ role: 'user' | 'assistant'; content: string }>>();
    listMessages.mockReset();
    listMessages.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    const chat = connectChatPort();

    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-2' });
    second.resolve([{ role: 'user', content: 'current' }, { role: 'assistant', content: 'fresh' }]);
    await Promise.resolve();
    first.resolve([{ role: 'user', content: 'stale' }, { role: 'assistant', content: 'wrong' }]);
    await Promise.resolve();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-2', text: 'follow-up' });
    await waitForRunTurnCount(1);
    expect(modelHistorySnapshots[0]).toEqual([
      { role: 'user', content: 'current' },
      { role: 'assistant', content: 'fresh' },
    ]);
  });
});
