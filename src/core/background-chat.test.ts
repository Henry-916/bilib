import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, CHAT_PORT, type ChatPortCommand, type ChatPortEvent, type PageVideo } from '@/core/messaging';
import { dbClear, STORES } from '@/core/db';
import type { ChatMessage } from '@/llm/openai-compat';
import type { RunTurnResult } from '@/llm/agent';
import type { MessageReference } from '@/core/references';
import { buildAnchoredText, stripAnchorPrefix } from '@/core/transcript';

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
const setConversationProjects = vi.fn();
const deleteProject = vi.fn(async () => {});
const updateConversationTitleIfDefault = vi.fn(async (_id: string, _title: string) => null);
const deleteConversation = vi.fn(async () => {});
// Knowledge-removal lanes the revocation tests drive directly: source
// removal from a project, the knowledge clear, and document deletion.
const removeSourceFromProject = vi.fn(async () => {});
const clearKnowledgeBase = vi.fn(async () => {});
const deleteKnowledgeDocument = vi.fn(async () => {});

// Durable conversation registry backing the background's single per-turn
// scope read. An entry in `durableSessionIds` exists; `durableProjectIds`
// overrides its projectIds (absent override -> legacy record without field).
const durableProjectIds = new Map<string, string[]>();
// Sessions whose record is still a draft (first exchange not yet succeeded).
const draftSessionIds = new Set<string>();
const getConversation = vi.fn(async (id: string) => {
  if (!durableSessionIds.has(id)) return null;
  const scoped = durableProjectIds.get(id);
  const draft = draftSessionIds.has(id) ? { draft: true } : {};
  return scoped === undefined ? { id, ...draft } : { id, projectIds: [...scoped], ...draft };
});
const promoteDraftConversation = vi.fn(async (id: string, title: string | null) => ({ id, title }));
const generateConversationTitle = vi.fn(async (): Promise<string | null> => '模型起的标题');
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
  deleteUnansweredConversations: vi.fn(async () => []),
  createConversation: vi.fn(),
  deleteConversation,
  getConversation,
  getConversationStats: vi.fn(),
  listConversations: vi.fn(),
  listMessages,
  saveMessage,
  saveSummaryTurn: vi.fn(async () => true),
  setConversationProjects,
  updateConversation,
  updateConversationTitleIfDefault,
  promoteDraftConversation,
  deleteStaleDraftConversations: vi.fn(async () => []),
}));
vi.mock('@/llm/title', () => ({ generateConversationTitle }));
vi.mock('@/core/repositories/projects', () => ({
  createProject: vi.fn(),
  deleteProject,
  getProject: vi.fn(),
  listProjects: vi.fn(),
  renameProject: vi.fn(),
}));
vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB: vi.fn(),
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(),
}));
vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase,
  deleteKnowledgeDocument,
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));
vi.mock('@/core/repositories/sources', () => ({
  addSourceToProject: vi.fn(),
  addVideoToProject: vi.fn(),
  createProjectWithVideo: vi.fn(),
  listProjectSources: vi.fn(),
  listSourceProjects: vi.fn(),
  listSourceProjectsByVideo: vi.fn(),
  removeSourceFromProject,
  upsertVideoSource: vi.fn(),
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

const { default: startBackground, handleMessage } = await import('@/entrypoints/background');
(startBackground as unknown as () => void)();

const sender = {} as chrome.runtime.MessageSender;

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
    port,
    send(command: ChatPortCommand) {
      onMessage!(command);
    },
  };
}

function emittedEvents(port: FakePort): ChatPortEvent[] {
  return (port.postMessage as ReturnType<typeof vi.fn>).mock.calls.map(
    ([event]) => event as ChatPortEvent,
  );
}

/** The exact terminal every authorization revocation must send. */
const REVOKED_TERMINAL: ChatPortEvent = {
  type: 'error',
  message: '知识范围已变更，本次回答已停止，请重新发送。',
  code: 'turn-revoked',
};

/**
 * Asserts a revoked turn's port carries exactly one terminal event and it is
 * the revocation stop notice stamped with that turn's own ids — the ids the
 * panel needs to accept it and close its pending assistant entry.
 */
function expectRevokedTerminal(
  events: ChatPortEvent[],
  expected: { sessionId: string; turnId: string },
): void {
  const terminals = events.filter((event) => event.type === 'done' || event.type === 'error');
  expect(terminals).toEqual([{ ...REVOKED_TERMINAL, ...expected }]);
}

function lastRunTurnDeps(): { tools: Record<string, unknown>; prompt: Record<string, unknown> } {
  const calls = runTurn.mock.calls as unknown as Array<
    [ChatMessage[], string, { tools: Record<string, unknown>; prompt: Record<string, unknown> }]
  >;
  return calls[calls.length - 1]![2];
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

/** The raw persisted assistant message object (with whatever fields exist). */
function lastAssistantMessage(): Record<string, unknown> {
  const assistants = saveMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter((message) => message.role === 'assistant');
  const last = assistants[assistants.length - 1];
  if (!last) throw new Error('no assistant message was persisted');
  return last;
}

function trustedRef(overrides: Partial<MessageReference> & { id: string }): MessageReference {
  return {
    kind: 'video',
    sourceId: 'src-trusted',
    documentId: 'doc-trusted',
    chunkId: overrides.id.replace(/^knowledge:/, ''),
    title: 'Trusted title',
    url: 'https://example.test/trusted',
    fromMs: 1000,
    toMs: 2000,
    ...overrides,
  };
}

describe('background chat port', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modelHistorySnapshots.length = 0;
    durableSessionIds.clear();
    durableSessionIds.add('session-1');
    durableProjectIds.clear();
    draftSessionIds.clear();
    persistedMessageStore.length = 0;
    getSettings.mockResolvedValue(settings(true));
    generateConversationTitle.mockResolvedValue('模型起的标题');
    listMessages.mockResolvedValue([]);
    updateConversationTitleIfDefault.mockResolvedValue(null);
    removeSourceFromProject.mockResolvedValue(undefined);
    clearKnowledgeBase.mockResolvedValue(undefined);
    deleteKnowledgeDocument.mockResolvedValue(undefined);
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

  it('fails closed for a missing durable conversation when history is on, before persistence or the model', async () => {
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'temporary-session', text: 'temporary question' });

    await vi.waitFor(() => expect(getConversation).toHaveBeenCalledWith('temporary-session'));
    await vi.waitFor(() => expect(chat.port.postMessage).toHaveBeenCalled());

    // Reject before model execution and before any durable write; no global
    // scope may be substituted for the missing conversation.
    expect(runTurn).not.toHaveBeenCalled();
    expect(saveMessage).not.toHaveBeenCalled();
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
    const events = emittedEvents(chat.port);
    expect(events.some((event) => event.type === 'error')).toBe(true);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('runs a history-disabled temporary session with the active video and persists nothing', async () => {
    getSettings.mockResolvedValue(settings(false));
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'temporary-session', text: 'temporary question' });

    await waitForRunTurnCount(1);
    expect(saveMessage).not.toHaveBeenCalled();
    const deps = lastRunTurnDeps();
    expect(deps.tools.projectIds).toEqual([]);
    expect(deps.tools.activeVideo).toBeTruthy();
  });

  it('does not update the title when autoTitle is disabled', async () => {
    getSettings.mockResolvedValue(settings(true, false));
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'should not title' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(updateConversation).not.toHaveBeenCalled();
  });

  it('promotes a draft once, named by the model from the question it was asked', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '什么是 RAG？' });

    await vi.waitFor(() => expect(promoteDraftConversation).toHaveBeenCalledOnce());
    expect(promoteDraftConversation).toHaveBeenCalledWith('draft-1', '模型起的标题');
    // Requested with the turn, from the question alone — one request per draft.
    expect(generateConversationTitle).toHaveBeenCalledOnce();
    expect(generateConversationTitle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'provider' }),
      '什么是 RAG？',
      '',
    );
    // The default-title claim is for pre-existing conversations only.
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  it('promotes the draft as soon as the model starts answering, not when the answer ends', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    let finishAnswer!: () => void;
    const answering = new Promise<void>((resolve) => {
      finishAnswer = resolve;
    });
    runTurn.mockImplementationOnce(async (history, text, deps) => {
      history.push({ role: 'user', content: text });
      deps.emit({ type: 'delta', text: '检索增强生成是' });
      await answering;
      deps.emit({ type: 'done' });
      return { status: 'complete' as const };
    });
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '什么是 RAG？' });

    // Still streaming, already listed.
    await vi.waitFor(() => expect(promoteDraftConversation).toHaveBeenCalledWith('draft-1', '模型起的标题'));
    finishAnswer();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    expect(promoteDraftConversation).toHaveBeenCalledOnce();
  });

  it('leaves a draft unpromoted when the request fails before the model says anything', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    runTurn.mockImplementationOnce(async () => {
      throw new Error('401 Unauthorized');
    });
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '你好' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(promoteDraftConversation).not.toHaveBeenCalled();
  });

  it('falls back to the question text when the model cannot name the draft', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    generateConversationTitle.mockResolvedValue(null);
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '什么是 RAG？' });

    await vi.waitFor(() => expect(promoteDraftConversation).toHaveBeenCalledWith('draft-1', '什么是 RAG？'));
  });

  it('promotes without renaming when auto-title is off', async () => {
    getSettings.mockResolvedValue(settings(true, false));
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '什么是 RAG？' });

    await vi.waitFor(() => expect(promoteDraftConversation).toHaveBeenCalledWith('draft-1', null));
    expect(generateConversationTitle).not.toHaveBeenCalled();
  });

  it('leaves a draft unpromoted when its first turn fails (no model configured)', async () => {
    getSettings.mockResolvedValue({ ...settings(true, true), providers: [], activeProviderId: null });
    durableSessionIds.add('draft-1');
    draftSessionIds.add('draft-1');
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'draft-1', text: '你好' });

    await vi.waitFor(() =>
      expect(chat.port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'error', message: '还没有配置模型，请到设置页加一个。' }),
      ),
    );
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(promoteDraftConversation).not.toHaveBeenCalled();
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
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

  it('preserves anchor prefix for model history while stripping it from persistence and auto-title on anchored send', async () => {
    getSettings.mockResolvedValue(settings(true, true));
    updateConversationTitleIfDefault.mockResolvedValue(null);
    const chat = connectChatPort();

    const rawQuestion = '请问这个推导过程是什么？';
    const atMs = 65_000;
    const anchoredText = buildAnchoredText(rawQuestion, atMs);

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: anchoredText });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(updateConversationTitleIfDefault).toHaveBeenCalledOnce());

    // 1. Persisted user payload content has no prefix
    const userPersisted = persistedMessages().find((message) => message.role === 'user');
    expect(userPersisted).toBeDefined();
    expect(userPersisted!.content).toBe(rawQuestion);
    expect(stripAnchorPrefix(userPersisted!.content)).toBe(userPersisted!.content);
    expect(userPersisted!.content).not.toContain('［当前播放位置');

    // 2. Auto-title has no prefix
    expect(updateConversationTitleIfDefault).toHaveBeenCalledWith('session-1', rawQuestion.slice(0, 24));

    // 3. Model history contains the prefix
    const runTurnCalls = runTurn.mock.calls as unknown as Array<[ChatMessage[], string, unknown]>;
    expect(runTurnCalls[0]![1]).toBe(anchoredText);
    expect(runTurnCalls[0]![1]).toContain('［当前播放位置');

    // Follow-up turn verifies the session history retained the anchored text
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: '下一步呢？' });
    await waitForRunTurnCount(2);

    const secondTurnHistory = modelHistorySnapshots[modelHistorySnapshots.length - 1]!;
    const firstUserEntryInHistory = secondTurnHistory.find((msg) => msg.role === 'user');
    expect(firstUserEntryInHistory).toBeDefined();
    expect(firstUserEntryInHistory!.content).toBe(anchoredText);
    expect(firstUserEntryInHistory!.content).toContain('［当前播放位置');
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
    // Session 2 must be a durable conversation: with history on, the
    // background fails a turn closed when its record is missing.
    durableSessionIds.add('session-2');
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

  it('runs a durable project-only send with {conversationId, projectIds} and never probes a tab', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['p1']);
    const chat = connectChatPort();

    chat.send({ type: 'send', sessionId: 'project-session', text: 'cross-video question' });

    await waitForRunTurnCount(1);
    // Absent tab -> the probe is never attempted at all.
    expect(chromeMock.tabs.sendMessage).not.toHaveBeenCalled();
    expect(getConversation).toHaveBeenCalledWith('project-session');
    const deps = lastRunTurnDeps();
    expect(Object.keys(deps.tools).sort()).toEqual(['conversationId', 'projectIds']);
    expect(deps.tools).toEqual({ conversationId: 'project-session', projectIds: ['p1'] });
  });

  it('runs a conversation outside any project, with no tab, as a general chat with no knowledge tools', async () => {
    durableProjectIds.set('session-1', []);
    const chat = connectChatPort();

    chat.send({ type: 'send', sessionId: 'session-1', text: 'hello' });

    await waitForRunTurnCount(1);
    const deps = lastRunTurnDeps();
    expect(deps.prompt).toEqual({ kind: 'project', hasKnowledgeScope: false });
    expect(deps.tools).toEqual({ conversationId: 'session-1', projectIds: [] });
    const events = emittedEvents(chat.port);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(chromeMock.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('reads a legacy conversation without projectIds as no scope, never a global one', async () => {
    // `session-1` is durable but its record carries no `projectIds` field. It
    // runs as a general chat — with an empty scope, so no knowledge tool.
    const chat = connectChatPort();

    chat.send({ type: 'send', sessionId: 'session-1', text: 'hello' });

    await waitForRunTurnCount(1);
    const deps = lastRunTurnDeps();
    expect(deps.tools.projectIds).toEqual([]);
    expect(deps.prompt).toEqual({ kind: 'project', hasKnowledgeScope: false });
  });

  it('runs project-only when the supplied tab has no page but the durable scope is valid', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['p1']);
    chromeMock.tabs.sendMessage.mockResolvedValueOnce(null as never);
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'project-session', text: 'hello' });

    await waitForRunTurnCount(1);
    const deps = lastRunTurnDeps();
    expect('activeVideo' in deps.tools).toBe(false);
    expect(deps.tools.projectIds).toEqual(['p1']);
    expect(deps.tools.conversationId).toBe('project-session');
  });

  it('exposes the live active video and the durable project scope together in the tools context', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['p1']);
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'project-session', text: 'hello' });

    await waitForRunTurnCount(1);
    const deps = lastRunTurnDeps();
    expect(deps.tools).toEqual({
      conversationId: 'project-session',
      projectIds: ['p1'],
      activeVideo: expect.objectContaining({
        tabId: 1,
        title: 'Video title',
        url: page.url,
        durationMs: 60_000,
        currentMs: 0,
        transcript: null,
        video: {
          tid: 'youtube',
          vid: 'video-1',
          url: page.url,
          title: 'Video title',
          durationMs: 60_000,
        },
      }),
    });
    // The video identity mirrors the live probe, not any stored anchor.
    expect(deps.tools.activeVideo).toMatchObject({ tid: 'youtube', vid: 'video-1' });
  });

  it('marks a video turn as knowledge-scoped only when the durable conversation grants projects', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['p1']);
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'project-session', text: 'hello' });
    await waitForRunTurnCount(1);

    // Same live video fields as an unscoped turn, plus a bare scope flag; the
    // identifiers stay in the tools context where the agent enforces them.
    expect(lastRunTurnDeps().prompt).toEqual({
      kind: 'video',
      title: 'Video title',
      url: page.url,
      durationMs: 60_000,
      transcript: null,
      hasKnowledgeScope: true,
    });

    const unscoped = connectChatPort();
    unscoped.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'hello' });
    await waitForRunTurnCount(2);
    expect(lastRunTurnDeps().prompt).toMatchObject({ kind: 'video', hasKnowledgeScope: false });

    // Project-only lane is untouched by the video change and keeps the same
    // derivation from the durable record.
    const tabless = connectChatPort();
    tabless.send({ type: 'send', sessionId: 'project-session', text: 'hello' });
    await waitForRunTurnCount(3);
    expect(lastRunTurnDeps().prompt).toEqual({ kind: 'project', hasKnowledgeScope: true });
  });

  it('reads the durable scope fresh on every turn instead of caching it at attach', async () => {
    const chat = connectChatPort();

    chat.send({ type: 'attach', sessionId: 'session-1', tabId: 1 });
    expect(getConversation).not.toHaveBeenCalled();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'first' });
    await waitForRunTurnCount(1);
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(lastRunTurnDeps().tools.projectIds).toEqual([]);

    durableProjectIds.set('session-1', ['late-added-project']);
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', text: 'second' });
    await waitForRunTurnCount(2);
    expect(getConversation).toHaveBeenCalledTimes(2);
    expect(lastRunTurnDeps().tools.projectIds).toEqual(['late-added-project']);
  });

  it('gates the model when the initial durable user persistence returns false', async () => {
    // The lookup sees the conversation, then it is deleted before the write:
    // saveMessage refuses (it is not in `durableSessionIds`) and the turn must
    // stop there instead of paying a model call for an unsavable conversation.
    getConversation.mockResolvedValueOnce({ id: 'racing-session', projectIds: [] });
    const chat = connectChatPort();

    chat.send({ type: 'send', tabId: 1, sessionId: 'racing-session', text: 'hello' });

    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(chat.port.postMessage).toHaveBeenCalled());
    expect(runTurn).not.toHaveBeenCalled();
    // The refused terminal write never happens either: exactly one attempt.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(saveMessage).toHaveBeenCalledTimes(1);
    const events = emittedEvents(chat.port);
    expect(
      events.some((event) => event.type === 'error' && event.message.includes('已被删除')),
    ).toBe(true);
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  it('deleting a conversation revokes only the turns durably authorized under it', async () => {
    durableSessionIds.add('session-2');
    const turns = new Map<string, { signal: AbortSignal; emit: (event: ChatPortEvent) => void }>();
    const release = deferred<void>();
    const hangingRunTurn = async (
      _history: ChatMessage[],
      text: string,
      deps: { emit: (event: ChatPortEvent) => void },
    ): Promise<RunTurnResult> => {
      const { signal, emit } = deps as unknown as {
        signal: AbortSignal;
        emit: (event: ChatPortEvent) => void;
      };
      turns.set(text, { signal, emit });
      await release.promise;
      emit({ type: 'delta', text: `answer:${text}` });
      emit({ type: 'done' });
      return { status: 'complete' };
    };
    // One hanging turn per port; the queue drains inside this test only.
    for (let index = 0; index < 4; index++) runTurn.mockImplementationOnce(hangingRunTurn);

    // Revocation must already have happened by the time the repository
    // delete runs, so observe the victim's signal from inside the delete.
    let victimAbortedDuringDelete = false;
    deleteConversation.mockImplementationOnce(async () => {
      victimAbortedDuringDelete = turns.get('victim')!.signal.aborted;
    });

    const victim = connectChatPort();
    const bystander = connectChatPort();
    const ephemeral = connectChatPort();
    const attachOnly = connectChatPort();

    victim.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-victim', text: 'victim' });
    bystander.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-bystander', text: 'bystander' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    attachOnly.send({ type: 'attach', sessionId: 'session-1' });
    attachOnly.send({ type: 'send', tabId: 1, text: 'attached-ephemeral' });

    await waitForRunTurnCount(4);

    const reply = await handleMessage(
      { type: 'DELETE_CONVERSATION', conversationId: 'session-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });
    expect(victimAbortedDuringDelete).toBe(true);
    expect(deleteConversation).toHaveBeenCalledWith('session-1');

    // Only the victim turn — identified by its durable sessionId, not by any
    // attach binding — is revoked; every other in-flight turn survives.
    expect(turns.get('victim')!.signal.aborted).toBe(true);
    expect(turns.get('bystander')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);
    expect(turns.get('attached-ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    // The bystander, ephemeral and attach-only turns all finish normally; the
    // victim's late delta/done are owned by nobody and must not emit.
    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(3);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The deleted conversation's turn still ends in the panel with exactly one
    // terminal stop notice — never a silently abandoned streaming entry —
    // while its late delta/done stay owned by nobody. The bystander, ephemeral
    // and attach-only turns finish normally.
    expect(emittedEvents(victim.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(victim.port), {
      sessionId: 'session-1',
      turnId: 'turn-victim',
    });
    expect(emittedEvents(bystander.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(attachOnly.port).some((event) => event.type === 'done')).toBe(true);

    // The deleted conversation keeps only its pre-delete user message; no
    // terminal write lands after the revocation.
    const victimWrites = saveMessage.mock.calls
      .map(([message]) => message as { conversationId: string; role: string })
      .filter((message) => message.conversationId === 'session-1');
    expect(victimWrites.map((message) => message.role)).toEqual(['user']);
    const bystanderWrites = saveMessage.mock.calls
      .map(([message]) => message as { conversationId: string; role: string })
      .filter((message) => message.conversationId === 'session-2');
    expect(bystanderWrites.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(saveMessage).toHaveBeenCalledTimes(3);
  });

  it('delete revocation denies a pending tool confirmation without re-prompting and ends the turn', async () => {
    const chat = connectChatPort();
    const hang = deferred<void>();
    let confirmed: boolean | undefined;
    let turnSignal: AbortSignal | undefined;
    runTurn.mockImplementationOnce(
      async (_history: ChatMessage[], _text: string, deps: { emit: (event: ChatPortEvent) => void }) => {
        const { confirm, signal } = deps as unknown as {
          confirm: (call: {
            id: string;
            name: string;
            display: string;
            args: string;
            write: boolean;
          }) => Promise<boolean>;
          signal: AbortSignal;
        };
        turnSignal = signal;
        void confirm({ id: 'call-1', name: 'demo.write', display: '写入', args: '{}', write: true }).then(
          (ok) => {
            confirmed = ok;
          },
        );
        await hang.promise;
        return { status: 'complete' as const };
      },
    );

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-confirm', text: '需要确认' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'tool-confirm')).toBe(true);
    });
    await vi.waitFor(() => {
      expect(saveMessage).toHaveBeenCalledTimes(1);
    });

    await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);

    // The pending confirmation is denied without any new prompt, and the
    // turn's model signal is aborted.
    await vi.waitFor(() => expect(confirmed).toBe(false));
    expect(turnSignal?.aborted).toBe(true);

    hang.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));

    // Only two events ever reached this port: the pre-delete prompt and the
    // revocation's single terminal. No duplicate confirm, no delta, no extra
    // terminal persistence.
    const events = emittedEvents(chat.port);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'tool-confirm' });
    expectRevokedTerminal(events, { sessionId: 'session-1', turnId: 'turn-confirm' });
    expect(saveMessage).toHaveBeenCalledTimes(1);
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  /* ------------------------------------------------- P4 scope revocation */

  interface HangingTurn {
    signal: AbortSignal;
    emit: (event: ChatPortEvent) => void;
  }

  /**
   * A runTurn double that parks the model call on `release`, recording each
   * turn's live signal and emit under its prompt text — the shape every
   * revocation test asserts against.
   */
  function hangingRunTurn(
    turns: Map<string, HangingTurn>,
    release: ReturnType<typeof deferred<void>>,
  ) {
    return async (
      _history: ChatMessage[],
      text: string,
      deps: { emit: (event: ChatPortEvent) => void },
    ): Promise<RunTurnResult> => {
      const { signal, emit } = deps as unknown as HangingTurn;
      turns.set(text, { signal, emit });
      await release.promise;
      emit({ type: 'delta', text: `answer:${text}` });
      emit({ type: 'done' });
      return { status: 'complete' };
    };
  }

  function writeRoles(conversationId: string): string[] {
    return saveMessage.mock.calls
      .map(([message]) => message as { conversationId: string; role: string })
      .filter((message) => message.conversationId === conversationId)
      .map((message) => message.role);
  }

  it('UPDATE_CONVERSATION narrowing revokes only that conversation turns, and only after the update succeeds', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['p2']);
    durableProjectIds.set('session-2', ['p3']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 3; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const victim = connectChatPort();
    const bystander = connectChatPort();
    const ephemeral = connectChatPort();
    victim.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-victim', text: 'victim' });
    bystander.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-bystander', text: 'bystander' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(3);

    // Post-success only: while the repository update is still running the
    // victim's model request must be untouched.
    const updated = { id: 'session-1', projectIds: ['p1'] };
    let abortedDuringUpdate = true;
    setConversationProjects.mockImplementationOnce(async () => {
      abortedDuringUpdate = turns.get('victim')!.signal.aborted;
      return updated;
    });

    const reply = await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { projectIds: ['p1'] } },
      sender,
    );
    expect(reply).toBe(updated);
    expect(abortedDuringUpdate).toBe(false);

    // The victim tracked ['p2'] after its durable read; the update moved the
    // conversation to p1, so p2 is gone and exactly that turn is revoked. The bystander's
    // tracked ['p3'] and the untracked ephemeral turn are none of this
    // conversation's business.
    expect(turns.get('victim')!.signal.aborted).toBe(true);
    expect(turns.get('bystander')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // The revoked turn's model call still lands after the revocation; every
    // one of its later events is owned by nobody and must be dropped.
    const victimEmit = turns.get('victim')!.emit;
    victimEmit({ type: 'tool-start', id: 'late-call', name: 'search_knowledge', args: '{}' });
    victimEmit({ type: 'tool-end', id: 'late-call', ok: true, preview: 'late' });
    victimEmit({ type: 'delta', text: 'late answer' });

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The panel's only notice for the revoked turn is the single terminal
    // stop event carrying the turn's own ids — no delta, no tool step, no
    // done, and no terminal message was written for it. The bystander and
    // ephemeral turns finish normally.
    expect(emittedEvents(victim.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(victim.port), {
      sessionId: 'session-1',
      turnId: 'turn-victim',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
    expect(emittedEvents(bystander.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);

    // Revocation is per-turn identity: the same port runs a fresh turn for
    // another conversation with its own snapshot-per-turn read.
    victim.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-recovered', text: 'recovered' });
    await waitForRunTurnCount(4);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(5));
    expect(lastRunTurnDeps().tools.projectIds).toEqual(['p3']);
    const recovered = emittedEvents(victim.port).slice(1);
    expect(recovered.some((event) => event.type === 'done')).toBe(true);
    // Nothing from the revoked turn slipped out on this port afterwards.
    expect(recovered.every((event) => (event as { sessionId?: string }).sessionId === 'session-2')).toBe(true);
  });

  it('UPDATE_CONVERSATION scope additions, title edits and failed updates never revoke', async () => {
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    runTurn.mockImplementationOnce(hangingRunTurn(turns, release));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-guarded', text: 'guarded' });
    await waitForRunTurnCount(1);
    const isAborted = () => turns.get('guarded')!.signal.aborted;

    // Re-saving the same Project: tracked ['p1'] is still the updated scope.
    setConversationProjects.mockResolvedValueOnce({ id: 'session-1', projectIds: ['p1'] });
    await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { projectIds: ['p1'] } },
      sender,
    );
    expect(isAborted()).toBe(false);

    // Title-only edit on the generic route: the scope round-trips unchanged.
    const updateMock = updateConversation as unknown as ReturnType<typeof vi.fn>;
    updateMock.mockResolvedValueOnce({ id: 'session-1', title: 'Renamed', projectIds: ['p1'] });
    await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { title: 'Renamed' } },
      sender,
    );
    expect(isAborted()).toBe(false);

    // A null update result persisted nothing, so it revokes nothing.
    updateMock.mockResolvedValueOnce(null);
    await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { title: 'Again' } },
      sender,
    );
    expect(isAborted()).toBe(false);

    // A rejected validated update propagates and revokes nothing.
    setConversationProjects.mockRejectedValueOnce(new Error('Project not found: missing-project'));
    await expect(
      handleMessage(
        { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { projectIds: ['missing-project'] } },
        sender,
      ),
    ).rejects.toThrow('Project not found');
    expect(isAborted()).toBe(false);

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'done')).toBe(true);
    });
    expect(saveMessage).toHaveBeenCalledTimes(2);
  });

  it('DELETE_PROJECT revokes exactly the tracked turns scoped to it once the delete succeeds', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['p2']);
    durableProjectIds.set('session-2', ['p3']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 3; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const victim = connectChatPort();
    const other = connectChatPort();
    const ephemeral = connectChatPort();
    victim.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-victim', text: 'victim' });
    other.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-other', text: 'other' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(3);

    // Pre-delete cannot prove the project change persisted: no revocation
    // may happen while the repository delete is still running.
    let abortedDuringDelete = true;
    deleteProject.mockImplementationOnce(async () => {
      abortedDuringDelete = turns.get('victim')!.signal.aborted;
    });

    const reply = await handleMessage({ type: 'DELETE_PROJECT', projectId: 'p2' }, sender);
    expect(reply).toEqual({ ok: true });
    expect(deleteProject).toHaveBeenCalledWith('p2');
    expect(abortedDuringDelete).toBe(false);

    expect(turns.get('victim')!.signal.aborted).toBe(true);
    // A turn durably authorized under other projects survives.
    expect(turns.get('other')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectRevokedTerminal(emittedEvents(victim.port), {
      sessionId: 'session-1',
      turnId: 'turn-victim',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
    expect(writeRoles('session-2')).toEqual(['user', 'assistant']);
    expect(emittedEvents(other.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
  });

  it('a rejected DELETE_PROJECT propagates and never revokes', async () => {
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    runTurn.mockImplementationOnce(hangingRunTurn(turns, release));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-guarded', text: 'guarded' });
    await waitForRunTurnCount(1);

    deleteProject.mockRejectedValueOnce(new Error('delete failed'));
    await expect(handleMessage({ type: 'DELETE_PROJECT', projectId: 'p1' }, sender)).rejects.toThrow(
      'delete failed',
    );
    expect(turns.get('guarded')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'done')).toBe(true);
    });
    expect(saveMessage).toHaveBeenCalledTimes(2);
  });

  it('project deletion revocation denies a pending tool confirmation without re-prompting and ends the turn', async () => {
    durableProjectIds.set('session-1', ['p1']);
    const chat = connectChatPort();
    const hang = deferred<void>();
    let confirmed: boolean | undefined;
    let turnSignal: AbortSignal | undefined;
    runTurn.mockImplementationOnce(
      async (_history: ChatMessage[], _text: string, deps: { emit: (event: ChatPortEvent) => void }) => {
        const { confirm, signal } = deps as unknown as {
          confirm: (call: {
            id: string;
            name: string;
            display: string;
            args: string;
            write: boolean;
          }) => Promise<boolean>;
          signal: AbortSignal;
        };
        turnSignal = signal;
        void confirm({ id: 'call-1', name: 'demo.write', display: '写入', args: '{}', write: true }).then(
          (ok) => {
            confirmed = ok;
          },
        );
        await hang.promise;
        return { status: 'complete' as const };
      },
    );

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-confirm', text: '需要确认' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'tool-confirm')).toBe(true);
    });
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(1));

    await handleMessage({ type: 'DELETE_PROJECT', projectId: 'p1' }, sender);

    await vi.waitFor(() => expect(confirmed).toBe(false));
    expect(turnSignal?.aborted).toBe(true);

    hang.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const events = emittedEvents(chat.port);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'tool-confirm' });
    expectRevokedTerminal(events, { sessionId: 'session-1', turnId: 'turn-confirm' });
    expect(saveMessage).toHaveBeenCalledTimes(1);
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  it('clearing conversations revokes every durable turn before the stores clear and spares ephemeral turns', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['p1']);
    durableProjectIds.set('session-2', ['p2']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 3; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const first = connectChatPort();
    const second = connectChatPort();
    const ephemeral = connectChatPort();
    first.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-first', text: 'first' });
    second.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-second', text: 'second' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(3);

    const dbClearMock = vi.mocked(dbClear);
    let revokedBeforeClear = false;
    dbClearMock.mockImplementationOnce(async () => {
      revokedBeforeClear =
        turns.get('first')!.signal.aborted &&
        turns.get('second')!.signal.aborted &&
        !turns.get('ephemeral')!.signal.aborted;
    });

    const reply = await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'conversations' }, sender);
    expect(reply).toEqual({ ok: true });
    // Every durable turn — not just the ones with a tracked non-empty scope —
    // is already revoked by the time the first clear operation runs.
    expect(revokedBeforeClear).toBe(true);
    expect(dbClearMock).toHaveBeenCalledWith(STORES.conversations);
    expect(dbClearMock).toHaveBeenCalledWith(STORES.messages);
    expect(turns.get('first')!.signal.aborted).toBe(true);
    expect(turns.get('second')!.signal.aborted).toBe(true);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // `all` clears conversations too, and still never touches the ephemeral
    // turn that was authorized under no durable conversation.
    const allReply = await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'all' }, sender);
    expect(allReply).toEqual({ ok: true });
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectRevokedTerminal(emittedEvents(first.port), {
      sessionId: 'session-1',
      turnId: 'turn-first',
    });
    expectRevokedTerminal(emittedEvents(second.port), {
      sessionId: 'session-2',
      turnId: 'turn-second',
    });
    expect(saveMessage).toHaveBeenCalledTimes(2);
  });

  it('clearing transcripts never cancels a durable turn', async () => {
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    runTurn.mockImplementationOnce(hangingRunTurn(turns, release));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-guarded', text: 'guarded' });
    await waitForRunTurnCount(1);

    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'transcripts' }, sender)).toEqual({
      ok: true,
    });
    expect(turns.get('guarded')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'done')).toBe(true);
    });
    expect(saveMessage).toHaveBeenCalledTimes(2);
  });

  it('clearing knowledge revokes project-scoped durable turns only after the clear succeeds, sparing video-only and ephemeral turns', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['p1']);
    durableProjectIds.set('session-2', []); // a durable but video-only grant
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 3; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const scoped = connectChatPort();
    const videoOnly = connectChatPort();
    const ephemeral = connectChatPort();
    scoped.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-scoped', text: 'scoped' });
    videoOnly.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-video', text: 'video-only' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(3);

    // A failed clear removed nothing: every tracked turn keeps its grant and
    // keeps running.
    clearKnowledgeBase.mockRejectedValueOnce(new Error('clear failed'));
    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' }, sender)).toEqual({
      ok: false,
      error: 'clear failed',
    });
    expect(turns.get('scoped')!.signal.aborted).toBe(false);
    expect(turns.get('video-only')!.signal.aborted).toBe(false);

    // Post-success only: while the knowledge base is still being cleared the
    // scoped turn is live.
    let revokedDuringClear = true;
    clearKnowledgeBase.mockImplementationOnce(async () => {
      revokedDuringClear = turns.get('scoped')!.signal.aborted;
    });
    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' }, sender)).toEqual({
      ok: true,
    });
    expect(revokedDuringClear).toBe(false);

    // The cleared base backs every project scope: exactly the durable turns
    // with a non-empty authorized scope are revoked. The video-only durable
    // turn never reads knowledge, and the ephemeral turn holds no durable
    // grant — both keep running.
    expect(turns.get('scoped')!.signal.aborted).toBe(true);
    expect(turns.get('video-only')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emittedEvents(scoped.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(scoped.port), {
      sessionId: 'session-1',
      turnId: 'turn-scoped',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
    expect(emittedEvents(videoOnly.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(videoOnly.port).some((event) => event.type === 'error')).toBe(false);
    expect(writeRoles('session-2')).toEqual(['user', 'assistant']);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
  });

  it('never revokes ephemeral or history-disabled turns for removed scope, conversation deletes or clears', async () => {
    getSettings.mockResolvedValue(settings(false));
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 2; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const historyOff = connectChatPort();
    const ephemeral = connectChatPort();
    // A history-off turn carries the id of an existing durable, project-
    // scoped conversation but is never durable-authorized: it received no
    // scope and grants nothing. An ephemeral turn has no id at all.
    historyOff.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-off', text: 'history-off' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(2);

    await handleMessage({ type: 'DELETE_PROJECT', projectId: 'p1' }, sender);
    expect(turns.get('history-off')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // A successful narrowing to an empty scope likewise cancels neither:
    // their model runs were never durable-authorized.
    setConversationProjects.mockResolvedValueOnce({ id: 'session-1', projectIds: [] });
    await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { projectIds: [] } },
      sender,
    );
    expect(turns.get('history-off')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // Deleting the very conversation the history-off command merely named
    // cannot cancel it either — deletion revocation matches durable
    // authorization, not command ids.
    await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);
    expect(turns.get('history-off')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // And neither clear reaches them: `conversations` revokes only durable
    // turns, and the post-success `knowledge` revocation only matches a
    // non-empty durable scope these turns never had.
    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'conversations' }, sender)).toEqual({
      ok: true,
    });
    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' }, sender)).toEqual({
      ok: true,
    });
    expect(turns.get('history-off')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    // None of this ever consulted the durable record — a history-off turn
    // receives no scope no matter what the conversation it names holds.
    expect(getConversation).not.toHaveBeenCalled();

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(historyOff.port).some((event) => event.type === 'done')).toBe(true);
      expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
    });
    // No revocation terminal reached either port: the stop notice belongs to
    // durably authorized turns only, so a never-authorized turn finishes with
    // its own done and no error from any scope, delete or clear route.
    expect(emittedEvents(historyOff.port).some((event) => event.type === 'error')).toBe(false);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'error')).toBe(false);
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('gives a history-off turn on an existing durable scoped conversation an empty scope and no durable identity', async () => {
    getSettings.mockResolvedValue(settings(false));
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    runTurn.mockImplementationOnce(hangingRunTurn(turns, release));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-isolated', text: 'hello' });
    await waitForRunTurnCount(1);

    // The scoped record is never consulted once settings establish
    // saveHistory === false, and the model receives no project scope or
    // conversation id to advertise or execute Knowledge tools from.
    expect(getConversation).not.toHaveBeenCalled();
    const deps = lastRunTurnDeps();
    expect(deps.tools.projectIds).toEqual([]);
    expect('conversationId' in deps.tools).toBe(false);
    expect('activeVideo' in deps.tools).toBe(true);
    expect(deps.prompt).toMatchObject({ kind: 'video', hasKnowledgeScope: false });

    // With no durable authorization, deleting the named conversation leaves
    // the in-flight turn — and its in-memory port history — alone.
    await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);
    expect(turns.get('hello')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => {
      expect(emittedEvents(chat.port).some((event) => event.type === 'done')).toBe(true);
    });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('REMOVE_SOURCE_FROM_PROJECT revokes durable turns scoped to that project only after the removal succeeds', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['p2']);
    durableProjectIds.set('session-2', ['p3']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 3; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const victim = connectChatPort();
    const bystander = connectChatPort();
    const ephemeral = connectChatPort();
    victim.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-victim', text: 'victim' });
    bystander.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-bystander', text: 'bystander' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(3);

    // A rejected removal changed nothing in the project: the content is
    // still retrievable, so no turn may be revoked.
    removeSourceFromProject.mockRejectedValueOnce(new Error('remove failed'));
    await expect(
      handleMessage({ type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: 'p2', sourceId: 'src-1' }, sender),
    ).rejects.toThrow('remove failed');
    expect(turns.get('victim')!.signal.aborted).toBe(false);

    // Post-success only: inside the repository call the victim is still live.
    let abortedDuringRemove = true;
    removeSourceFromProject.mockImplementationOnce(async () => {
      abortedDuringRemove = turns.get('victim')!.signal.aborted;
    });
    const reply = await handleMessage(
      { type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: 'p2', sourceId: 'src-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });
    expect(removeSourceFromProject).toHaveBeenCalledWith('p2', 'src-1');
    expect(abortedDuringRemove).toBe(false);

    // The removed project's knowledge content must not survive in the
    // victim's response; the bystander's untouched ['p3'] grant and the
    // never-durable ephemeral turn keep running.
    expect(turns.get('victim')!.signal.aborted).toBe(true);
    expect(turns.get('bystander')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emittedEvents(victim.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(victim.port), {
      sessionId: 'session-1',
      turnId: 'turn-victim',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
    expect(emittedEvents(bystander.port).some((event) => event.type === 'done')).toBe(true);
    expect(writeRoles('session-2')).toEqual(['user', 'assistant']);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
  });

  it('a revocation landing while the assistant terminal write is open still wins before commit', async () => {
    durableProjectIds.set('session-1', ['p1']);

    const writeEntered = deferred<void>();
    const releaseWrite = deferred<void>();
    let modelSignal: AbortSignal | undefined;
    let guardSignal: AbortSignal | undefined;
    let attemptedAssistant: Record<string, unknown> | undefined;

    // A model turn that completes normally and hands an assistant terminal
    // carrying a trusted reference to persistence.
    runTurn.mockImplementationOnce(
      async (_history: ChatMessage[], _text: string, deps: { emit: (event: ChatPortEvent) => void }) => {
        const { emit, signal, onTrustedReferences } = deps as unknown as {
          emit: (event: ChatPortEvent) => void;
          signal: AbortSignal;
          onTrustedReferences?: (references: MessageReference[]) => void;
        };
        modelSignal = signal;
        onTrustedReferences?.([trustedRef({ id: 'knowledge:guarded', title: 'Revoked citation' })]);
        emit({ type: 'delta', text: 'answer' });
        emit({ type: 'done' });
        return { status: 'complete' as const };
      },
    );

    // Emulates the durable transaction boundary: the assistant write parks
    // with its (emulated) IndexedDB transaction open until released, and a
    // guard aborted while parked makes the commit refuse — exactly the
    // contract the repository unit tests prove against real IndexedDB.
    const gatedSave = async (
      message: unknown,
      options?: { signal?: AbortSignal },
    ): Promise<boolean> => {
      const candidate = message as {
        conversationId?: string;
        role?: string;
        content?: string;
        status?: string;
      };
      if (candidate.role === 'assistant') {
        attemptedAssistant = message as Record<string, unknown>;
        guardSignal = options?.signal;
        writeEntered.resolve();
        await releaseWrite.promise;
        if (options?.signal?.aborted) return false;
      }
      if (!candidate.conversationId || !durableSessionIds.has(candidate.conversationId)) return false;
      persistedMessageStore.push({
        conversationId: candidate.conversationId,
        role: candidate.role ?? '',
        content: candidate.content ?? '',
        status: candidate.status ?? '',
      });
      return true;
    };
    saveMessage.mockImplementationOnce(gatedSave).mockImplementationOnce(gatedSave);

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-midflight', text: 'hello' });

    await waitForRunTurnCount(1);
    // The user message persisted normally, and the assistant terminal is now
    // open inside its write, past every synchronous revocation preflight.
    await writeEntered.promise;
    expect(persistedMessageStore.map((entry) => entry.role)).toEqual(['user']);

    await handleMessage(
      { type: 'REMOVE_SOURCE_FROM_PROJECT', projectId: 'p1', sourceId: 'src-1' },
      sender,
    );

    // The terminal carries the revocation's own guard — never the model/user
    // abort signal — and that guard latched while the write was open.
    expect(guardSignal).toBeDefined();
    expect(guardSignal).not.toBe(modelSignal);
    expect(guardSignal!.aborted).toBe(true);

    releaseWrite.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The attempt really was a references-carrying terminal ...
    expect((attemptedAssistant?.references as MessageReference[] | undefined)?.map((r) => r.id)).toEqual([
      'knowledge:guarded',
    ]);
    // ... and none of it, message or reference, survived the lost race: only
    // the prior user message remains durable.
    expect(persistedMessageStore.filter((entry) => entry.conversationId === 'session-1').map((entry) => entry.role)).toEqual(['user']);

    // The panel's revocation notice is the turn's single error terminal.
    const errors = emittedEvents(chat.port).filter((event) => event.type === 'error');
    expect(errors).toEqual([
      { ...REVOKED_TERMINAL, sessionId: 'session-1', turnId: 'turn-midflight' },
    ]);
  });

  it('DELETE_KNOWLEDGE_DOCUMENT conservatively revokes every project-scoped durable turn after success', async () => {
    durableSessionIds.add('session-2');
    durableSessionIds.add('session-3');
    durableProjectIds.set('session-1', ['p1']);
    durableProjectIds.set('session-2', ['p2']); // unrelated project
    durableProjectIds.set('session-3', []); // durable but video-only
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    for (let index = 0; index < 4; index++) {
      runTurn.mockImplementationOnce(hangingRunTurn(turns, release));
    }

    const first = connectChatPort();
    const second = connectChatPort();
    const videoOnly = connectChatPort();
    const ephemeral = connectChatPort();
    first.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-first', text: 'first' });
    second.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-second', text: 'second' });
    videoOnly.send({ type: 'send', tabId: 1, sessionId: 'session-3', turnId: 'turn-video', text: 'video-only' });
    ephemeral.send({ type: 'send', tabId: 1, text: 'ephemeral' });
    await waitForRunTurnCount(4);

    // A rejected delete revoked nothing: no content left the base.
    deleteKnowledgeDocument.mockRejectedValueOnce(new Error('delete failed'));
    await expect(
      handleMessage({ type: 'DELETE_KNOWLEDGE_DOCUMENT', documentId: 'document-1' }, sender),
    ).rejects.toThrow('delete failed');
    expect(turns.get('first')!.signal.aborted).toBe(false);
    expect(turns.get('second')!.signal.aborted).toBe(false);

    deleteKnowledgeDocument.mockImplementationOnce(async () => {});
    const reply = await handleMessage(
      { type: 'DELETE_KNOWLEDGE_DOCUMENT', documentId: 'document-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });
    expect(deleteKnowledgeDocument).toHaveBeenCalledWith('document-1');

    // The document-to-project mapping is not readable from the background,
    // so the conservative policy is all-or-nothing across project scopes:
    // every durable turn with a non-empty authorized scope is revoked, no
    // matter which project it was granted. Video-only durable turns and the
    // never-durable ephemeral turn keep running.
    expect(turns.get('first')!.signal.aborted).toBe(true);
    expect(turns.get('second')!.signal.aborted).toBe(true);
    expect(turns.get('video-only')!.signal.aborted).toBe(false);
    expect(turns.get('ephemeral')!.signal.aborted).toBe(false);

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(4));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(emittedEvents(first.port)).toHaveLength(1);
    expect(emittedEvents(second.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(first.port), {
      sessionId: 'session-1',
      turnId: 'turn-first',
    });
    expectRevokedTerminal(emittedEvents(second.port), {
      sessionId: 'session-2',
      turnId: 'turn-second',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
    expect(writeRoles('session-2')).toEqual(['user']);
    expect(emittedEvents(videoOnly.port).some((event) => event.type === 'done')).toBe(true);
    expect(emittedEvents(videoOnly.port).some((event) => event.type === 'error')).toBe(false);
    expect(writeRoles('session-3')).toEqual(['user', 'assistant']);
    expect(emittedEvents(ephemeral.port).some((event) => event.type === 'done')).toBe(true);
  });

  it('overlapping revocations hand a turn exactly one terminal stop notice', async () => {
    durableProjectIds.set('session-1', ['p1']);
    const turns = new Map<string, HangingTurn>();
    const release = deferred<void>();
    runTurn.mockImplementationOnce(hangingRunTurn(turns, release));

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-overlap', text: 'overlapping' });
    await waitForRunTurnCount(1);

    // Two independent lanes match the same live turn: the document delete's
    // conservative project-wide revocation and the project delete that names
    // the tracked project itself.
    await handleMessage({ type: 'DELETE_KNOWLEDGE_DOCUMENT', documentId: 'document-1' }, sender);
    await handleMessage({ type: 'DELETE_PROJECT', projectId: 'p1' }, sender);
    expect(turns.get('overlapping')!.signal.aborted).toBe(true);

    release.resolve();
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    // One terminal for the turn, not one per lane, and nothing else.
    expect(emittedEvents(chat.port)).toHaveLength(1);
    expectRevokedTerminal(emittedEvents(chat.port), {
      sessionId: 'session-1',
      turnId: 'turn-overlap',
    });
    expect(writeRoles('session-1')).toEqual(['user']);
  });

  it('an ordinary user abort stays silent and still persists the interrupted turn', async () => {
    // A real model call rejects with an AbortError when its signal aborts; the
    // turn must end through that path — not through a revocation.
    let turnSignal: AbortSignal | undefined;
    runTurn.mockImplementationOnce(
      async (
        _history: ChatMessage[],
        _text: string,
        deps: { emit: (event: ChatPortEvent) => void },
      ): Promise<RunTurnResult> => {
        turnSignal = (deps as unknown as { signal: AbortSignal }).signal;
        await new Promise<void>((_resolve, reject) => {
          const onAbort = () => reject(turnSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
          if (turnSignal!.aborted) onAbort();
          else turnSignal!.addEventListener('abort', onAbort, { once: true });
        });
        return { status: 'complete' };
      },
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-user-abort', text: 'aborted' });
    await waitForRunTurnCount(1);

    chat.send({ type: 'abort', sessionId: 'session-1', turnId: 'turn-user-abort' });
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The 'interrupted' terminal still went through this turn's live
    // revocation guard — and an ordinary user stop never aborts that signal,
    // so plain-interruption persistence behavior is unchanged.
    const terminalCall = saveMessage.mock.calls[1] as unknown as [
      unknown,
      { signal?: AbortSignal } | undefined,
    ];
    expect(terminalCall[1]?.signal).toBeInstanceOf(AbortSignal);
    expect(terminalCall[1]?.signal?.aborted).toBe(false);

    // The revocation terminal belongs to authorization changes only: the user
    // pressed stop, so the turn ends with its persisted 'interrupted' write and
    // no error event at all.
    const events = emittedEvents(chat.port);
    expect(turnSignal?.aborted).toBe(true);
    expect(events.some((event) => event.type === 'error')).toBe(false);
    expect(events.some((event) => event.type === 'delta' || event.type === 'done')).toBe(false);
    expect(persistedMessages().map((message) => message.status)).toEqual(['complete', 'interrupted']);
  });

  /* --------------------------------------- P4-2B trusted message references */

  it('clones trusted references on append so a later-mutating producer cannot alter persistence', async () => {
    const first = trustedRef({ id: 'knowledge:c1', title: 'First' });
    const second = trustedRef({ id: 'knowledge:c2', title: 'Second' });
    // Snapshot the values as they are at report time, before the producer
    // mutates them, to prove the accumulator stored independent copies.
    const expected = [{ ...first }, { ...second }];
    const injectedLater = trustedRef({ id: 'knowledge:c3', title: 'Injected-after-call' });

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const collector = (
        deps as unknown as { onTrustedReferences?: (r: MessageReference[]) => void }
      ).onTrustedReferences;
      expect(collector).toBeTypeOf('function');
      const batch = [first, second];
      collector!(batch);
      // Mutate the very array and objects after the callback has returned.
      batch.push(injectedLater);
      first.title = 'MUTATED-first-title';
      second.url = 'https://mutated.example/c2';
      (deps as unknown as { emit: (e: ChatPortEvent) => void }).emit({ type: 'delta', text: 'answer' });
      (deps as unknown as { emit: (e: ChatPortEvent) => void }).emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-clone', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const assistant = lastAssistantMessage();
    const refs = assistant.references as MessageReference[];
    expect(refs).toEqual(expected);
    expect(refs.map((r) => r.id)).toEqual(['knowledge:c1', 'knowledge:c2']);
  });

  it('dedupes trusted references by id and keeps the first reported value and order', async () => {
    const a = trustedRef({ id: 'knowledge:a', title: 'A-first' });
    const aDup = { ...a, title: 'A-second-must-drop' };
    const b = trustedRef({ id: 'knowledge:b', title: 'B-first' });
    const c = trustedRef({ id: 'knowledge:c', title: 'C' });

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit, onTrustedReferences } = deps as unknown as {
        emit: (e: ChatPortEvent) => void;
        onTrustedReferences?: (r: MessageReference[]) => void;
      };
      // First report [a, b]; a second report re-reports a (retitled) and b
      // plus a fresh c. Dedupe keeps the first a/b and appends c once.
      onTrustedReferences!([a, b]);
      onTrustedReferences!([aDup, c, b]);
      emit({ type: 'delta', text: 'answer' });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-dedupe', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const refs = lastAssistantMessage().references as MessageReference[];
    expect(refs.map((r) => r.id)).toEqual(['knowledge:a', 'knowledge:b', 'knowledge:c']);
    expect(refs[0]!.title).toBe('A-first');
    expect(refs.some((r) => r.title === 'A-second-must-drop')).toBe(false);
  });

  it('stores no references field at all when a turn collects none', async () => {
    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit } = deps as unknown as { emit: (e: ChatPortEvent) => void };
      // A video / non-knowledge turn: onTrustedReferences is never invoked.
      emit({ type: 'delta', text: 'plain answer' });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-noref', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const assistant = lastAssistantMessage();
    expect('references' in assistant).toBe(false);
    expect(assistant.references).toBeUndefined();
  });

  /* --------------------------------------- P4-2C live trusted references */

  it('emits live references event for unique newly-accepted references before terminal done', async () => {
    const refA = trustedRef({ id: 'knowledge:a', title: 'A' });
    const refB = trustedRef({ id: 'knowledge:b', title: 'B' });

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit, onTrustedReferences } = deps as unknown as {
        emit: (e: ChatPortEvent) => void;
        onTrustedReferences?: (r: MessageReference[]) => void;
      };
      onTrustedReferences!([refA, refB]);
      emit({ type: 'delta', text: 'answer' });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-live-ref', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const events = emittedEvents(chat.port);
    const refEvents = events.filter((e) => e.type === 'references');
    expect(refEvents).toHaveLength(1);
    expect(refEvents[0]).toEqual({
      type: 'references',
      references: [refA, refB],
      sessionId: 'session-1',
      turnId: 'turn-live-ref',
    });
    const refIdx = events.findIndex((e) => e.type === 'references');
    const doneIdx = events.findIndex((e) => e.type === 'done');
    expect(refIdx).toBeGreaterThanOrEqual(0);
    expect(refIdx).toBeLessThan(doneIdx);
  });

  it('duplicate callback and repeated ref event sends only first once and empty reports emit nothing', async () => {
    const a = trustedRef({ id: 'knowledge:a', title: 'A-first' });
    const aDup = { ...a, title: 'A-second-must-drop' };
    const b = trustedRef({ id: 'knowledge:b', title: 'B-first' });
    const c = trustedRef({ id: 'knowledge:c', title: 'C' });

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit, onTrustedReferences } = deps as unknown as {
        emit: (e: ChatPortEvent) => void;
        onTrustedReferences?: (r: MessageReference[]) => void;
      };
      // 1. Initial report [a, b] -> emits [a, b]
      onTrustedReferences!([a, b]);
      // 2. Empty report -> produces no event
      onTrustedReferences!([]);
      // 3. Exact duplicate callback -> produces no event
      onTrustedReferences!([a, b]);
      // 4. Batch with duplicate [aDup, c, b, c] -> emits only unique newly-accepted [c]
      onTrustedReferences!([aDup, c, b, c]);
      // 5. Subsequent repeated callback -> produces no event
      onTrustedReferences!([a, b, c]);

      emit({ type: 'delta', text: 'answer' });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-dup-ref', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const events = emittedEvents(chat.port);
    const refEvents = events.filter((e) => e.type === 'references');
    expect(refEvents).toHaveLength(2);
    expect(refEvents[0]).toEqual({
      type: 'references',
      references: [a, b],
      sessionId: 'session-1',
      turnId: 'turn-dup-ref',
    });
    expect(refEvents[1]).toEqual({
      type: 'references',
      references: [c],
      sessionId: 'session-1',
      turnId: 'turn-dup-ref',
    });
  });

  it('never emits references event from model text or tool args', async () => {
    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit } = deps as unknown as { emit: (e: ChatPortEvent) => void };
      emit({
        type: 'tool-start',
        id: 'call_1',
        name: 'custom_tool',
        args: JSON.stringify({
          references: [{ id: 'fake:arg-ref', title: 'Fake in args' }],
        }),
      });
      emit({
        type: 'tool-end',
        id: 'call_1',
        ok: true,
        preview: '{"references":[{"id":"fake:preview-ref"}]}',
      });
      emit({
        type: 'delta',
        text: 'Model output citing {"references":[{"id":"fake:prose-ref"}]}',
      });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-no-fake-ref', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const events = emittedEvents(chat.port);
    expect(events.some((e) => e.type === 'references')).toBe(false);
  });

  it('revoked delayed lookup emits no refs after revoke', async () => {
    const ref = trustedRef({ id: 'knowledge:delayed', title: 'Delayed' });
    let triggerDelayedRef!: () => void;
    let turnRelease!: () => void;

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { onTrustedReferences } = deps as unknown as {
        onTrustedReferences?: (r: MessageReference[]) => void;
      };
      triggerDelayedRef = () => {
        onTrustedReferences!([ref]);
      };
      await new Promise<void>((resolve) => {
        turnRelease = resolve;
      });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-delayed-revoked', text: 'hi' });
    await waitForRunTurnCount(1);

    // Revoke the turn via DELETE_CONVERSATION
    const reply = await handleMessage(
      { type: 'DELETE_CONVERSATION', conversationId: 'session-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });

    // Late delayed lookup fires after revocation
    expect(triggerDelayedRef).toBeDefined();
    triggerDelayedRef();
    turnRelease();

    await vi.waitFor(() => {
      const events = emittedEvents(chat.port);
      expectRevokedTerminal(events, { sessionId: 'session-1', turnId: 'turn-delayed-revoked' });
    });

    const events = emittedEvents(chat.port);
    expect(events.some((e) => e.type === 'references')).toBe(false);
  });

  it('revocation error terminal contains stable code turn-revoked', async () => {
    let turnRelease!: () => void;
    runTurn.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        turnRelease = resolve;
      });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-revoked-code', text: 'hi' });
    await waitForRunTurnCount(1);

    await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);
    turnRelease();

    await vi.waitFor(() => {
      const events = emittedEvents(chat.port);
      expect(events.some((e) => e.type === 'error')).toBe(true);
    });

    const events = emittedEvents(chat.port);
    const errorEvents = events.filter((e) => e.type === 'error');
    expect(errorEvents).toEqual([
      {
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        code: 'turn-revoked',
        sessionId: 'session-1',
        turnId: 'turn-revoked-code',
      },
    ]);
  });

  it('mutating emitted event payload array or objects cannot affect persisted assistant references', async () => {
    const first = trustedRef({ id: 'knowledge:c1', title: 'First', url: 'https://example.com/1' });
    const second = trustedRef({ id: 'knowledge:c2', title: 'Second', url: 'https://example.com/2' });
    const tampered = trustedRef({ id: 'knowledge:tampered', title: 'Tampered' });

    runTurn.mockImplementationOnce(async (_history, _text, deps) => {
      const { emit, onTrustedReferences } = deps as unknown as {
        emit: (e: ChatPortEvent) => void;
        onTrustedReferences?: (r: MessageReference[]) => void;
      };
      onTrustedReferences!([first, second]);
      emit({ type: 'delta', text: 'answer' });
      emit({ type: 'done' });
      return { status: 'complete' as const };
    });

    const chat = connectChatPort();
    // Intercept postMessage to mutate the event payload as an external consumer might
    (chat.port.postMessage as ReturnType<typeof vi.fn>).mockImplementation((event: ChatPortEvent) => {
      if (event.type === 'references') {
        event.references.push(tampered);
        event.references[0]!.title = 'MUTATED-EVENT-TITLE';
        event.references[1]!.url = 'https://mutated-event.com';
      }
    });

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-payload-mutation', text: 'hi' });
    await waitForRunTurnCount(1);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const assistant = lastAssistantMessage();
    const refs = assistant.references as MessageReference[];
    expect(refs).toEqual([
      expect.objectContaining({ id: 'knowledge:c1', title: 'First', url: 'https://example.com/1' }),
      expect.objectContaining({ id: 'knowledge:c2', title: 'Second', url: 'https://example.com/2' }),
    ]);
    expect(refs.some((r) => r.title === 'MUTATED-EVENT-TITLE')).toBe(false);
    expect(refs.some((r) => r.url === 'https://mutated-event.com')).toBe(false);
    expect(refs.some((r) => r.id === 'knowledge:tampered')).toBe(false);
  });
});
