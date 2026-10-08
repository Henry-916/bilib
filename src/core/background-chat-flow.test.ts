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
import type { MessageReference } from '@/core/references';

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
  references?: MessageReference[];
}> = [];

const saveMessage = vi.fn(async (message: unknown) => {
  const candidate = message as {
    conversationId?: string;
    role?: string;
    kind?: string;
    content?: string;
    status?: string;
    turnId?: string;
    references?: MessageReference[];
  };
  if (!candidate.conversationId || !durableSessionIds.has(candidate.conversationId)) return false;
  persistedMessageStore.push({
    conversationId: candidate.conversationId,
    role: candidate.role ?? '',
    kind: candidate.kind,
    content: candidate.content ?? '',
    status: candidate.status ?? '',
    turnId: candidate.turnId,
    ...(candidate.references ? { references: candidate.references } : {}),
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
const setConversationProjects = vi.fn();
const deleteProject = vi.fn(async () => {});
const updateConversationTitleIfDefault = vi.fn(async (_id: string, _title: string) => null);
const deleteConversation = vi.fn(async () => {});

// Durable conversation registry for the background's single per-turn scope
// read. An entry in `durableSessionIds` exists; `durableProjectIds` overrides
// its projectIds (absent override -> a legacy record without the field).
const durableProjectIds = new Map<string, string[]>();
const getConversation = vi.fn(async (id: string) => {
  if (!durableSessionIds.has(id)) return null;
  const scoped = durableProjectIds.get(id);
  return scoped === undefined ? { id } : { id, projectIds: [...scoped] };
});

// Scoped knowledge entry points imported (through the real agent -> tools
// chain) and executed by knowledge tools. `getKnowledgeChunkWithReferenceInScope`
// is the one `get_knowledge_chunk` actually calls and the only place a trusted
// chunk reference can enter the turn.
const searchKnowledgeMock = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const getKnowledgeChunkInScopeMock = vi.fn(async (..._args: unknown[]): Promise<unknown> => null);
const getKnowledgeChunkWithReferenceInScopeMock = vi.fn(
  async (..._args: unknown[]): Promise<unknown> => null,
);
// Knowledge-removal lanes the revocation tests drive directly.
const clearKnowledgeBaseMock = vi.fn(async () => {});
const deleteKnowledgeDocumentMock = vi.fn(async () => {});
const removeSourceFromProjectMock = vi.fn(async () => {});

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
  saveSummaryTurn,
  setConversationProjects,
  updateConversation,
  updateConversationTitleIfDefault,
}));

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
  saveTranscriptToDB: vi.fn(async () => true),
}));

vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase: clearKnowledgeBaseMock,
  deleteKnowledgeDocument: deleteKnowledgeDocumentMock,
  getKnowledgeChunkInScope: getKnowledgeChunkInScopeMock,
  getKnowledgeChunkWithReferenceInScope: getKnowledgeChunkWithReferenceInScopeMock,
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledge: searchKnowledgeMock,
  searchKnowledgeChunks: vi.fn(),
}));

vi.mock('@/core/repositories/sources', () => ({
  addSourceToProject: vi.fn(),
  addVideoToProject: vi.fn(),
  createProjectWithVideo: vi.fn(),
  listProjectSources: vi.fn(),
  listSourceProjects: vi.fn(),
  listSourceProjectsByVideo: vi.fn(),
  removeSourceFromProject: removeSourceFromProjectMock,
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

const { default: startBackground, handleMessage } = await import('@/entrypoints/background');
(startBackground as unknown as () => void)();
const sender = {} as chrome.runtime.MessageSender;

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

function requestBody(fetchMock: ReturnType<typeof stubFetch>, callIndex: number) {
  const init = fetchMock.mock.calls[callIndex]?.[1] as RequestInit;
  return JSON.parse(init.body as string) as {
    messages?: Array<{ role: string; content: string }>;
    tools?: Array<{ function?: { name?: string } }>;
  };
}

function advertisedTools(fetchMock: ReturnType<typeof stubFetch>, callIndex = 0): string[] {
  return (requestBody(fetchMock, callIndex).tools ?? []).map((t) => t.function?.name ?? '');
}

function systemPromptOf(fetchMock: ReturnType<typeof stubFetch>, callIndex = 0): string {
  return requestBody(fetchMock, callIndex).messages?.find((m) => m.role === 'system')?.content ?? '';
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

/**
 * Asserts the only terminals on a revoked turn's port are a single stop
 * notice stamped with that turn's own ids: the panel closes its pending
 * assistant entry with it, and everything the aborted model call emits later
 * stays suppressed.
 */
function expectRevokedTerminal(
  events: ChatPortEvent[],
  expected: { sessionId: string; turnId: string },
): void {
  const terminals = events.filter((event) => event.type === 'done' || event.type === 'error');
  expect(terminals).toEqual([
    {
      type: 'error',
      message: '知识范围已变更，本次回答已停止，请重新发送。',
      code: 'turn-revoked',
      sessionId: expected.sessionId,
      turnId: expected.turnId,
    },
  ]);
}

/** A complete, trusted knowledge citation for the reference tests. */
function trustedRef(overrides: Partial<MessageReference> & { id: string }): MessageReference {
  return {
    kind: 'video',
    sourceId: 'src-trusted',
    documentId: 'doc-trusted',
    chunkId: overrides.id.replace(/^knowledge:/, ''),
    title: 'Trusted persisted title',
    url: 'https://example.test/trusted',
    fromMs: 1000,
    toMs: 2000,
    ...overrides,
  };
}

/** A scoped `searchKnowledge` hit: chunk fields the model sees + trusted ref. */
function searchHit(chunkId: string, reference: MessageReference): Record<string, unknown> {
  return {
    chunk: {
      id: chunkId,
      documentId: reference.documentId ?? 'doc-trusted',
      sourceId: reference.sourceId,
      videoTitle: reference.title,
      fromMs: reference.fromMs,
      toMs: reference.toMs,
      content: `知识内容 ${chunkId}`,
    },
    score: 1,
    source: {},
    projectIds: ['project-a'],
    reference,
  };
}

/** The persisted assistant terminal for a turn, if any. */
function assistantEntry(turnId: string): {
  content: string;
  status: string;
  references?: MessageReference[];
} {
  const found = persistedMessageStore.find((m) => m.turnId === turnId && m.role === 'assistant');
  if (!found) throw new Error(`no persisted assistant message for ${turnId}`);
  return { content: found.content, status: found.status, references: found.references };
}

describe('background chat Port flow with real Agent and ReadableStream', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chromeMock.tabs.sendMessage.mockResolvedValue(page);
    durableSessionIds.clear();
    durableSessionIds.add('session-1');
    durableProjectIds.clear();
    searchKnowledgeMock.mockResolvedValue([]);
    getKnowledgeChunkInScopeMock.mockResolvedValue(null);
    getKnowledgeChunkWithReferenceInScopeMock.mockReset();
    getKnowledgeChunkWithReferenceInScopeMock.mockResolvedValue(null);
    clearKnowledgeBaseMock.mockResolvedValue(undefined);
    deleteKnowledgeDocumentMock.mockResolvedValue(undefined);
    removeSourceFromProjectMock.mockResolvedValue(undefined);
    persistedMessageStore.length = 0;
    getSettings.mockResolvedValue(settings(true, true));
    listMessages.mockResolvedValue([]);
    updateConversationTitleIfDefault.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // Since Vitest 3, restoreAllMocks only touches spies; plain vi.fn() mocks keep
    // their mockResolvedValue across tests unless reset (e.g. a stored transcript).
    vi.resetAllMocks();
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
    // A user stop is not a revocation: the panel gets no error at all.
    expect(chat.events.some((e) => e.type === 'error')).toBe(false);
  });

  it('durable project-only send runs without a tab, probes nothing, and advertises only knowledge tools', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['project-a']);
    const fetchMock = stubFetch(async () =>
      sseResponse([
        data({ choices: [{ delta: { content: '项目答案。' }, finish_reason: 'stop' }] }),
      ]),
    );

    const chat = connectChatPort();
    chat.send({
      type: 'send',
      sessionId: 'project-session',
      turnId: 'turn-proj-only',
      text: '跨视频问题',
    });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Absent tab => the probe is never attempted.
    expect(chromeMock.tabs.sendMessage).not.toHaveBeenCalled();
    expect(getConversation).toHaveBeenCalledWith('project-session');
    expect(advertisedTools(fetchMock)).toEqual(['search_knowledge', 'get_knowledge_chunk']);
    const system = systemPromptOf(fetchMock);
    expect(system).toContain('project knowledge conversation');
    expect(system).not.toContain('Video title');

    // Durable turn still persists both messages.
    const saved = persistedMessageStore.filter((m) => m.conversationId === 'project-session');
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('no-tab send outside any project is a general chat: the model answers, with no knowledge tools', async () => {
    durableProjectIds.set('session-1', []);
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '你好！' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', sessionId: 'session-1', turnId: 'turn-general', text: '你好' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(chat.events.some((e) => e.type === 'error')).toBe(false);
    expect(advertisedTools(fetchMock)).toEqual([]);
    const system = systemPromptOf(fetchMock);
    expect(system).toContain('free-standing conversation');
    expect(system).toContain('general assistant');
    expect(system).not.toContain('Video:');
    expect(chromeMock.tabs.sendMessage).not.toHaveBeenCalled();
    // Both sides of the exchange are kept.
    const saved = persistedMessageStore.filter((m) => m.conversationId === 'session-1');
    expect(saved.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('missing durable conversation with history on fails closed before persistence and the model', async () => {
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '不应发生' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'ghost-session', turnId: 'turn-ghost', text: '你好' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    // Exactly one repository read decides existence and scope; nothing is
    // persisted or executed afterwards — there is no global fallback.
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getConversation).toHaveBeenCalledWith('ghost-session');
    expect(saveMessage).not.toHaveBeenCalled();
    expect(saveSummaryTurn).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('legacy conversation without projectIds keeps video-only scope, never a global knowledge scope', async () => {
    // 'legacy-session' is durable but its record has no `projectIds` field.
    durableSessionIds.add('legacy-session');
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '视频回答。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'legacy-session', turnId: 'turn-legacy', text: '视频问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(advertisedTools(fetchMock)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
    ]);
    // A missing `projectIds` field is no scope at all, so the video prompt
    // stays exactly the plain video-only text — no knowledge tool guidance.
    const system = systemPromptOf(fetchMock);
    expect(system).toContain('Video title');
    expect(system).not.toContain('search_knowledge');
    expect(system).not.toContain('get_knowledge_chunk');
    expect(system).not.toContain('knowledge projects');
  });

  it('runs project-only when the supplied tab has no page but the durable scope is valid', async () => {
    durableSessionIds.add('project-session');
    durableProjectIds.set('project-session', ['project-a']);
    chromeMock.tabs.sendMessage.mockResolvedValueOnce(null as never);
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '项目回答。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'project-session', turnId: 'turn-nopage', text: '问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(advertisedTools(fetchMock)).toEqual(['search_knowledge', 'get_knowledge_chunk']);
  });

  it('active video and durable project scope coexist in the tool surface and the video prompt', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '两者兼备。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-both', text: '问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(advertisedTools(fetchMock)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
      'search_knowledge',
      'get_knowledge_chunk',
    ]);
    // Video turns keep the video prompt even when projects are authorized.
    const system = systemPromptOf(fetchMock);
    expect(system).toContain('Video title');
    expect(system).toContain('Answer from the transcript');
    // The authorized durable scope shows up as knowledge-tool guidance in the
    // same video prompt — the turn is not silently downgraded to video-only.
    expect(system).toContain('search_knowledge');
    expect(system).toContain('get_knowledge_chunk');
    expect(system).toContain('Besides this video, you may use the advertised project knowledge tools');
    expect(system).toContain('never pass, guess, or ask for project ids in tool arguments');
    // Scope is a bare authorization: the identifiers themselves never cross
    // into the prompt where the model could echo or widen them.
    expect(system).not.toContain('project-a');
  });

  it('unscoped video turn keeps the existing video-only prompt with knowledge tools absent', async () => {
    // Same turn shape as the coexistence case, minus any durable scope.
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '视频回答。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-video-only', text: '问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    expect(advertisedTools(fetchMock)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
    ]);
    const system = systemPromptOf(fetchMock);
    expect(system).toContain('Video title');
    // Pre-existing prompt text for a transcript-less video, unchanged.
    expect(system).toContain(
      'answer only what you can from the title and their own messages',
    );
    expect(system).not.toContain('search_knowledge');
    expect(system).not.toContain('get_knowledge_chunk');
    expect(system).not.toContain('authorized project knowledge tools');
    expect(system).not.toContain('knowledge projects');
  });

  it('grants the video prompt its knowledge guidance only from durable scope, not the tab', async () => {
    // A tab id alone is not a scope: the flag tracks the durable record read
    // for this turn, so the second turn of the same tab changes with it.
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '回答。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-prompt-1', text: '第一问' });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(systemPromptOf(fetchMock, 0)).not.toContain('search_knowledge');

    durableProjectIds.set('session-1', ['later-project']);
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-prompt-2', text: '第二问' });
    await vi.waitFor(() => {
      expect(chat.events.filter((e) => e.type === 'done')).toHaveLength(2);
    });
    const second = systemPromptOf(fetchMock, 1);
    expect(second).toContain('search_knowledge');
    expect(second).not.toContain('later-project');
  });

  it('video tools read the live transcript, never the durable conversation', async () => {
    loadTranscript.mockResolvedValueOnce({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '实时字幕内容' }],
      fetchedAt: Date.now(),
    });
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '来自实时字幕。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-live', text: '字幕里说了什么' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // The live probe result and freshly loaded transcript drive the prompt;
    // the durable record carries no video at all and nothing is invented.
    expect(systemPromptOf(fetchMock)).toContain('实时字幕内容');
    expect(advertisedTools(fetchMock)).toContain('search_transcript');
  });

  it('resolves durable scope once per turn, never during attach', async () => {
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '回答。' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'attach', tabId: 1, sessionId: 'session-1' });
    await Promise.resolve();
    expect(getConversation).not.toHaveBeenCalled();

    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-scope-1', text: '第一问' });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(advertisedTools(fetchMock, 0)).not.toContain('search_knowledge');

    // Scope granted between turns must be visible on the next turn without
    // re-attaching — the read is fresh, not an attach-time cache.
    durableProjectIds.set('session-1', ['fresh-project']);
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-scope-2', text: '第二问' });
    await vi.waitFor(() => {
      expect(chat.events.filter((e) => e.type === 'done')).toHaveLength(2);
    });
    expect(getConversation).toHaveBeenCalledTimes(2);
    expect(advertisedTools(fetchMock, 1)).toContain('search_knowledge');
  });

  it('Hybrid retrieval serves search_knowledge in the chat turn and falls back to lexical when embedding fails', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    getSettings.mockResolvedValue({
      ...settings(true, true),
      knowledgeBase: {
        autoIndex: false,
        retrievalMode: 'hybrid',
        embedding: { baseURL: 'https://embed.example.test/v1', apiKey: 'ek', model: 'embed-model', dimensions: 0, batchSize: 8, minSimilarity: 0.4 },
      },
    });
    searchKnowledgeMock.mockResolvedValueOnce([
      {
        chunk: { id: 'chunk-h', documentId: 'doc-h', sourceId: 'src-h', videoTitle: '视频', fromMs: 0, toMs: 1000, content: '回退的关键词结果' },
        score: 3,
        source: {},
        projectIds: ['project-a'],
        reference: trustedRef({ id: 'knowledge:chunk-h', chunkId: 'chunk-h' }),
      },
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    let chatCalls = 0;
    const embeddingRequests: Array<{ input: string[] }> = [];
    const fetchMock = stubFetch(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/embeddings')) {
        embeddingRequests.push(JSON.parse(String(init?.body)) as { input: string[] });
        return new Response('down', { status: 500 });
      }
      chatCalls++;
      if (chatCalls === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: 'call_h', function: { name: 'search_knowledge', arguments: '{"query":"同义词问题"}' } }] },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([data({ choices: [{ delta: { content: '回答' }, finish_reason: 'stop' }] })]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-hybrid', text: '问题' });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // The query (and only the query) went to the embedding service …
    expect(embeddingRequests).toEqual([expect.objectContaining({ input: ['同义词问题'] })]);
    // … which failed, so the lexical candidates became the result.
    expect(searchKnowledgeMock).toHaveBeenCalledOnce();
    expect(searchKnowledgeMock.mock.calls[0]).toEqual(['同义词问题', { projectIds: ['project-a'] }, 50]);
    const toolMessage = requestBody(fetchMock, fetchMock.mock.calls.length - 1).messages?.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('回退的关键词结果');
    expect(warn).toHaveBeenCalled();
  });

  it('model-driven knowledge search executes against the durable project scope only', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    searchKnowledgeMock.mockResolvedValueOnce([
      {
        chunk: {
          id: 'chunk-1',
          documentId: 'doc-1',
          sourceId: 'src-1',
          videoTitle: '其他视频',
          fromMs: 1000,
          toMs: 2000,
          content: '知识库命中内容',
        },
        score: 1,
        source: {},
        projectIds: ['project-a'],
      },
    ]);

    let callCount = 0;
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_k',
                      function: { name: 'search_knowledge', arguments: '{"query":"关键词","projectIds":["evil-global"]}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '根据知识库回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-knowledge', text: '跨视频问题' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });

    // Model-supplied scope in arguments is ignored; the durable conversation
    // scope is the only thing that reaches the repository.
    expect(searchKnowledgeMock).toHaveBeenCalledOnce();
    expect(searchKnowledgeMock.mock.calls[0]).toEqual([
      '关键词',
      { projectIds: ['project-a'] },
      5,
    ]);
    expect(
      chat.events.some((e) => e.type === 'tool-start' && (e as { name?: string }).name === 'search_knowledge'),
    ).toBe(true);
    const toolEnd = chat.events.find((e) => e.type === 'tool-end') as { ok: boolean };
    expect(toolEnd?.ok).toBe(true);
    const toolMessage = requestBody(fetchMock, 1).messages?.find((m) => m.role === 'tool');
    expect(toolMessage?.content).toContain('知识库命中内容');
  });

  /* ------------------------------------------- P4-2B trusted message references */

  it('persists only the trusted search_knowledge reference, never reference-like model args or text', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const refA = trustedRef({ id: 'knowledge:chunk-a', chunkId: 'chunk-a', title: 'Trusted A', url: 'https://example.test/a' });
    searchKnowledgeMock.mockResolvedValueOnce([searchHit('chunk-a', refA)]);

    // The model smuggles a fake `references` array into the tool arguments and
    // a fake reference object into its final prose. Neither is a trusted
    // reference, so neither may reach the persisted assistant message.
    const evilArgs = JSON.stringify({
      query: '关键词',
      references: [{ id: 'evil:args', kind: 'video', sourceId: 'x', title: 'Evil', url: 'https://evil.test/args', fromMs: 0, toMs: 1 }],
    });
    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: 'call_s', function: { name: 'search_knowledge', arguments: evilArgs } }] },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({
          choices: [
            {
              delta: {
                content:
                  '综合回答 {"references":[{"id":"evil:prose","url":"https://evil.test/prose"}]} 结束',
              },
              finish_reason: 'stop',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-search', text: '跨视频问题' });

    await vi.waitFor(() => expect(chat.events.some((e) => e.type === 'done')).toBe(true));
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const assistant = assistantEntry('turn-ref-search');
    expect(assistant.status).toBe('complete');
    expect(assistant.references).toEqual([refA]);
    const serialized = JSON.stringify(assistant.references);
    expect(serialized).not.toContain('evil:args');
    expect(serialized).not.toContain('evil:prose');
    expect(serialized).not.toContain('evil.test');

    const refEvents = chat.events.filter((e) => e.type === 'references');
    expect(refEvents).toHaveLength(1);
    expect(refEvents[0]).toEqual({
      type: 'references',
      references: [refA],
      sessionId: 'session-1',
      turnId: 'turn-ref-search',
    });
    const doneIdx = chat.events.findIndex((e) => e.type === 'done');
    const refIdx = chat.events.findIndex((e) => e.type === 'references');
    expect(refIdx).toBeGreaterThanOrEqual(0);
    expect(refIdx).toBeLessThan(doneIdx);

    const refEventsJson = JSON.stringify(refEvents);
    expect(refEventsJson).not.toContain('evil:args');
    expect(refEventsJson).not.toContain('evil:prose');
    expect(refEventsJson).not.toContain('evil.test');
  });

  it('persists the trusted get_knowledge_chunk reference from the scoped repository read', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const refC = trustedRef({ id: 'knowledge:chunk-c', chunkId: 'chunk-c', title: 'Trusted C', url: 'https://example.test/c' });
    getKnowledgeChunkWithReferenceInScopeMock.mockResolvedValueOnce({
      chunk: {
        id: 'chunk-c',
        documentId: 'doc-trusted',
        sourceId: 'src-trusted',
        videoTitle: 'Trusted C',
        fromMs: 1000,
        toMs: 2000,
        content: '片段内容',
      },
      reference: refC,
    });

    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_g', function: { name: 'get_knowledge_chunk', arguments: JSON.stringify({ chunk_id: 'chunk-c' }) } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '基于该片段回答。' }, finish_reason: 'stop' }] }),
        'data: [DONE]\n\n',
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-chunk', text: '看这个片段' });

    await vi.waitFor(() => expect(chat.events.some((e) => e.type === 'done')).toBe(true));
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    expect(getKnowledgeChunkWithReferenceInScopeMock).toHaveBeenCalledWith('chunk-c', { projectIds: ['project-a'] });
    expect(assistantEntry('turn-ref-chunk').references).toEqual([refC]);
  });

  it('dedupes repeated references by id and preserves first-appearance order across parallel calls', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const refA = trustedRef({ id: 'knowledge:chunk-a', chunkId: 'chunk-a', title: 'A-first' });
    const refB = trustedRef({ id: 'knowledge:chunk-b', chunkId: 'chunk-b', title: 'B-first' });
    const refBsecond = { ...refB, title: 'B-second-must-be-dropped' };
    const refC = trustedRef({ id: 'knowledge:chunk-c', chunkId: 'chunk-c', title: 'C' });

    // Two knowledge calls, keyed deterministically by query: the first returns
    // [A, B], the second returns [B(retitled), C] so B must dedupe to its first
    // appearance while C appends last.
    searchKnowledgeMock.mockImplementation(async (query: unknown) => {
      if (String(query).includes('first')) return [searchHit('chunk-a', refA), searchHit('chunk-b', refB)];
      return [searchHit('chunk-b', refBsecond), searchHit('chunk-c', refC)];
    });

    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_1', function: { name: 'search_knowledge', arguments: JSON.stringify({ query: 'first' }) } },
                    { index: 1, id: 'call_2', function: { name: 'search_knowledge', arguments: JSON.stringify({ query: 'second' }) } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      // Final text echoes the same ids; it may never add to the trusted set.
      return sseResponse([
        data({
          choices: [
            { delta: { content: '综合 {"id":"knowledge:chunk-a"} {"id":"knowledge:chunk-c"}' }, finish_reason: 'stop' },
          ],
        }),
        'data: [DONE]\n\n',
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-dedupe', text: '两次检索' });

    await vi.waitFor(() => expect(chat.events.some((e) => e.type === 'done')).toBe(true));
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const refs = assistantEntry('turn-ref-dedupe').references;
    expect(refs?.map((r) => r.id)).toEqual(['knowledge:chunk-a', 'knowledge:chunk-b', 'knowledge:chunk-c']);
    // First appearance wins: the second call's retitled chunk-b is dropped.
    expect(refs?.[1]?.title).toBe('B-first');

    const liveRefEvents = chat.events.filter((e) => e.type === 'references');
    expect(liveRefEvents).toHaveLength(2);
    expect(liveRefEvents[0]).toEqual({
      type: 'references',
      references: [refA, refB],
      sessionId: 'session-1',
      turnId: 'turn-ref-dedupe',
    });
    expect(liveRefEvents[1]).toEqual({
      type: 'references',
      references: [refC],
      sessionId: 'session-1',
      turnId: 'turn-ref-dedupe',
    });
  });

  it('persists no references for a turn whose only tool is a non-knowledge video tool', async () => {
    loadTranscript.mockResolvedValueOnce({
      tid: 'youtube',
      vid: 'video-1',
      source: 'native',
      lang: 'zh',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '实时字幕内容' }],
      fetchedAt: Date.now(),
    });

    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_v', function: { name: 'search_transcript', arguments: JSON.stringify({ query: '字幕' }) } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '根据字幕回答。' }, finish_reason: 'stop' }] }),
        'data: [DONE]\n\n',
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-none', text: '字幕里有什么' });

    await vi.waitFor(() => expect(chat.events.some((e) => e.type === 'done')).toBe(true));
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    expect(
      chat.events.some((e) => e.type === 'tool-start' && (e as { name?: string }).name === 'search_transcript'),
    ).toBe(true);
    // The video tool ran and the answer persisted, but there were no knowledge
    // references to collect, so the terminal carries no references field. Inspect
    // the raw persisted store entry (not the helper, which always projects the
    // key) to prove the field is genuinely absent.
    const stored = persistedMessageStore.find(
      (m) => m.turnId === 'turn-ref-none' && m.role === 'assistant',
    );
    expect(stored).toBeDefined();
    expect('references' in (stored as object)).toBe(false);
    expect(stored!.references).toBeUndefined();
  });

  it('persists the collected reference on a failed terminal after a successful knowledge lookup', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const refA = trustedRef({ id: 'knowledge:chunk-a', chunkId: 'chunk-a', title: 'Trusted A' });
    searchKnowledgeMock.mockResolvedValueOnce([searchHit('chunk-a', refA)]);

    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_s', function: { name: 'search_knowledge', arguments: JSON.stringify({ query: '关键词' }) } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      // Round two truncates with a bare EOF (no finish_reason): an ordinary
      // failed terminal — still product behavior — which must keep the ref.
      return sseResponse([data({ choices: [{ delta: { content: '回答被截断' } }] })]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-failed', text: '跨视频问题' });

    await vi.waitFor(() => expect(chat.events.some((e) => e.type === 'error')).toBe(true));
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));

    const assistant = assistantEntry('turn-ref-failed');
    expect(assistant.status).toBe('failed');
    expect(assistant.references).toEqual([refA]);
  });

  it('revoked turn after a delayed knowledge lookup persists no assistant message or references', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    const refA = trustedRef({ id: 'knowledge:chunk-a', chunkId: 'chunk-a', title: 'Trusted A' });

    // The scoped search has no abort signal of its own, so it hangs until
    // released — the window a delete must make harmless.
    let resolveSearch!: (value: unknown[]) => void;
    searchKnowledgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );

    let callCount = 0;
    stubFetch(async (_input?: any, init?: any) => {
      const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_s', function: { name: 'search_knowledge', arguments: JSON.stringify({ query: '关键词' }) } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '删除后不应发生的回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-ref-revoked', text: '跨视频问题' });

    await vi.waitFor(() => {
      expect(searchKnowledgeMock).toHaveBeenCalled();
      expect(persistedMessageStore.some((m) => m.turnId === 'turn-ref-revoked' && m.role === 'user')).toBe(true);
    });

    // Delete revokes the turn while its search is still in flight.
    expect(await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender)).toEqual({
      ok: true,
    });

    // Let the unstoppable search land WITH a trusted reference; the revoked
    // turn must swallow it — the accumulator may grow, but the revoked
    // persistence gate blocks the assistant terminal entirely.
    resolveSearch([searchHit('chunk-a', refA)]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(persistedMessageStore.filter((m) => m.turnId === 'turn-ref-revoked').map((m) => m.role)).toEqual(['user']);
    expect(persistedMessageStore.some((m) => m.references && m.references.length > 0)).toBe(false);
    expect(JSON.stringify(persistedMessageStore)).not.toContain('knowledge:chunk-a');
    expect(chat.events.some((e) => e.type === 'references')).toBe(false);
    expectRevokedTerminal(chat.events, { sessionId: 'session-1', turnId: 'turn-ref-revoked' });
  });

  it('summarize with a durable project scope but no page still fails closed on video', async () => {
    durableProjectIds.set('session-1', ['project-a']);
    chromeMock.tabs.sendMessage.mockResolvedValueOnce(null as never);
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '不应发生' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'summarize', tabId: 1, sessionId: 'session-1', turnId: 'turn-sum-nopage' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });
    const errorEvent = chat.events.find((e) => e.type === 'error') as { message: string };
    expect(errorEvent.message).toContain('没找到视频');
    // Project scope never substitutes for the required video and transcript.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('delete race after the scope read: refused user persistence gates the model', async () => {
    // The scope lookup sees the conversation, then it is deleted before the
    // persistence write is refused (`racing-session` is not durable).
    getConversation.mockResolvedValueOnce({ id: 'racing-session', projectIds: ['project-a'] });
    const fetchMock = stubFetch(async () =>
      sseResponse([data({ choices: [{ delta: { content: '不应发生' }, finish_reason: 'stop' }] })]),
    );

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'racing-session', turnId: 'turn-race', text: '你好' });

    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });

    expect(saveMessage).toHaveBeenCalledTimes(1); // the refused user message only
    expect(fetchMock).not.toHaveBeenCalled();
    expect(chat.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('DELETE_CONVERSATION revokes an in-flight turn after user persistence and before the model response', async () => {
    durableSessionIds.add('session-2');

    // Behave like a real network: hold the response open until the linked
    // request signal aborts, then reject with the signal's abort reason.
    let modelSignal: AbortSignal | undefined;
    const fetchMock = stubFetch((_input?: any, init?: any) => {
      modelSignal = init?.signal as AbortSignal | undefined;
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () =>
          reject(modelSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        if (!modelSignal) return;
        if (modelSignal.aborted) onAbort();
        else modelSignal.addEventListener('abort', onAbort, { once: true });
      });
    });

    // The revocation must already have aborted the model request by the time
    // the repository delete runs.
    let abortedDuringDelete = false;
    deleteConversation.mockImplementationOnce(async () => {
      abortedDuringDelete = modelSignal?.aborted === true;
    });

    const chat = connectChatPort();
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-1', turnId: 'turn-del', text: '你好' });

    // The turn is committed: user message persisted, model request in flight
    // with no response bytes yet, and nothing emitted to the port.
    await vi.waitFor(() => {
      expect(
        persistedMessageStore.some((m) => m.turnId === 'turn-del' && m.role === 'user'),
      ).toBe(true);
      expect(modelSignal).toBeDefined();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(persistedMessageStore.find((m) => m.turnId === 'turn-del')).toMatchObject({
      conversationId: 'session-1',
      role: 'user',
      content: '你好',
      status: 'complete',
    });
    expect(chat.events).toEqual([]);

    const reply = await handleMessage(
      { type: 'DELETE_CONVERSATION', conversationId: 'session-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });
    expect(deleteConversation).toHaveBeenCalledWith('session-1');
    expect(abortedDuringDelete).toBe(true);
    expect(modelSignal?.aborted).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 20));

    // The aborted model call failed closed with zero persistence of its own:
    // no interrupted/failed terminal write for the deleted conversation, no
    // second model round, and no stale events on the port beyond the single
    // terminal stop notice the revocation sent with this turn's ids.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(persistedMessageStore.filter((m) => m.turnId === 'turn-del')).toHaveLength(1);
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
    expect(chat.events).toHaveLength(1);
    expectRevokedTerminal(chat.events, { sessionId: 'session-1', turnId: 'turn-del' });

    // The same port stays usable for another conversation, including the
    // normal attach switch with a null (revoked) controller.
    fetchMock.mockImplementation(async () =>
      sseResponse([
        data({ choices: [{ delta: { content: '另一个会话仍可用。' }, finish_reason: 'stop' }] }),
      ]),
    );
    chat.send({ type: 'attach', sessionId: 'session-2' });
    chat.send({ type: 'send', tabId: 1, sessionId: 'session-2', turnId: 'turn-after', text: '还在吗' });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
      expect(
        persistedMessageStore.filter((m) => m.turnId === 'turn-after').map((m) => m.role),
      ).toEqual(['user', 'assistant']);
    });
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-after')[0],
    ).toMatchObject({ conversationId: 'session-2' });
  });

  it('DELETE_CONVERSATION during tool execution starts no later call and emits no stale events', async () => {
    durableProjectIds.set('session-1', ['project-a']);

    // The scoped knowledge search has no abort signal of its own, so it hangs
    // until released — exactly the window a delete must make harmless.
    let resolveSearch!: (value: unknown[]) => void;
    searchKnowledgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );

    let callCount = 0;
    const fetchMock = stubFetch(async (_input?: any, init?: any) => {
      const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
      // A real fetch never hits the network for an already-aborted signal.
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_k',
                      function: { name: 'search_knowledge', arguments: '{"query":"关键词"}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: '删除后不应发生的第二轮。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const chat = connectChatPort();
    chat.send({
      type: 'send',
      sessionId: 'session-1',
      turnId: 'turn-del-tool',
      text: '跨视频问题',
    });

    // Round one: the user message persisted and the in-scope search started.
    await vi.waitFor(() => {
      expect(searchKnowledgeMock).toHaveBeenCalled();
      expect(
        persistedMessageStore.some((m) => m.turnId === 'turn-del-tool' && m.role === 'user'),
      ).toBe(true);
    });
    expect(
      chat.events.some(
        (e) => e.type === 'tool-start' && (e as { name?: string }).name === 'search_knowledge',
      ),
    ).toBe(true);

    const reply = await handleMessage(
      { type: 'DELETE_CONVERSATION', conversationId: 'session-1' },
      sender,
    );
    expect(reply).toEqual({ ok: true });

    // Let the unstoppable knowledge query land; the turn must swallow it.
    resolveSearch([]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // No scoped tool invocation starts after the delete, and the next model
    // round can only present a new call — which never reaches the network.
    expect(searchKnowledgeMock).toHaveBeenCalledTimes(1);
    expect(getKnowledgeChunkInScopeMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondInit = fetchMock.mock.calls[1]![1] as RequestInit;
    expect(secondInit.signal?.aborted).toBe(true);

    // The tool result and any later content never surface: no tool-end, no
    // delta and no done — only the pre-delete tool-start plus the turn's
    // single terminal stop notice.
    expect(chat.events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(chat.events.some((e) => e.type === 'delta' || e.type === 'done')).toBe(false);
    expectRevokedTerminal(chat.events, { sessionId: 'session-1', turnId: 'turn-del-tool' });
    expect(
      chat.events.filter((e) => e.type === 'error'),
    ).toHaveLength(1);

    // Nothing further persists for the deleted conversation, and it is never
    // auto-titled.
    expect(saveMessage).toHaveBeenCalledTimes(1);
    expect(
      persistedMessageStore.some((m) => m.conversationId === 'session-1' && m.role === 'assistant'),
    ).toBe(false);
    expect(updateConversationTitleIfDefault).not.toHaveBeenCalled();
  });

  it('DELETE_CONVERSATION never cancels an ephemeral turn attached to the deleted conversation', async () => {
    getSettings.mockResolvedValue(settings(false));

    let modelSignal: AbortSignal | undefined;
    const fetchMock = stubFetch((_input?: any, init?: any) => {
      modelSignal = init?.signal as AbortSignal | undefined;
      return new Promise<Response>((_resolve, reject) => {
        const onAbort = () =>
          reject(modelSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
        if (!modelSignal) return;
        if (modelSignal.aborted) onAbort();
        else modelSignal.addEventListener('abort', onAbort, { once: true });
      });
    });

    const chat = connectChatPort();
    chat.send({ type: 'attach', sessionId: 'session-1' });
    // History off and no durable session id on the command: the turn is
    // authorized under nothing, so the attach binding alone must not revoke.
    chat.send({ type: 'send', tabId: 1, text: '临时提问' });

    await vi.waitFor(() => {
      expect(modelSignal).toBeDefined();
    });

    await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(modelSignal?.aborted).toBe(false);

    fetchMock.mockImplementation(async () =>
      sseResponse([data({ choices: [{ delta: { content: '临时回答。' }, finish_reason: 'stop' }] })]),
    );
    chat.send({ type: 'send', tabId: 1, text: '第二次临时提问' });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(saveMessage).not.toHaveBeenCalled();
  });

  it('UPDATE_CONVERSATION narrowing revokes the in-flight model call only for that conversation, after the update persists', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['project-b']);
    durableProjectIds.set('session-2', ['project-c']);

    // Behave like a real network per conversation: the victim's request hangs
    // until its signal aborts; the bystander's request is held open on a
    // gate so it is verifiably in flight across the update.
    let victimSignal: AbortSignal | undefined;
    let aliveSignal: AbortSignal | undefined;
    let releaseAlive!: () => void;
    const alivePending = new Promise<void>((resolve) => {
      releaseAlive = resolve;
    });
    const fetchMock = stubFetch(async (_input?: any, init?: any) => {
      const body = String(init?.body ?? '');
      if (body.includes('缩小范围提问')) {
        victimSignal = init?.signal as AbortSignal | undefined;
        return new Promise<Response>((_resolve, reject) => {
          const onAbort = () =>
            reject(victimSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
          if (!victimSignal) return;
          if (victimSignal.aborted) onAbort();
          else victimSignal.addEventListener('abort', onAbort, { once: true });
        });
      }
      aliveSignal = init?.signal as AbortSignal | undefined;
      await alivePending;
      return sseResponse([
        data({ choices: [{ delta: { content: '旁观回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const victim = connectChatPort();
    const bystander = connectChatPort();
    victim.send({ type: 'send', sessionId: 'session-1', turnId: 'turn-narrow', text: '缩小范围提问' });
    bystander.send({ type: 'send', sessionId: 'session-2', turnId: 'turn-alive', text: '旁观提问' });

    await vi.waitFor(() => {
      expect(victimSignal).toBeDefined();
      expect(aliveSignal).toBeDefined();
    });

    // Post-success only: inside the repository update the victim is still live.
    const updated = { id: 'session-1', projectIds: ['project-a'] };
    let abortedDuringUpdate = true;
    setConversationProjects.mockImplementationOnce(async () => {
      abortedDuringUpdate = victimSignal?.aborted === true;
      return updated;
    });

    const reply = await handleMessage(
      { type: 'UPDATE_CONVERSATION', conversationId: 'session-1', patch: { projectIds: ['project-a'] } },
      sender,
    );
    expect(reply).toBe(updated);
    expect(abortedDuringUpdate).toBe(false);
    expect(victimSignal?.aborted).toBe(true);
    expect(aliveSignal?.aborted).toBe(false);

    releaseAlive();
    await vi.waitFor(() => {
      expect(bystander.events.some((e) => e.type === 'done')).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    // The revoked turn's request failed closed with zero persistence of its
    // own: no retry, no assistant/interrupted write, no title. The panel's
    // only notice is the terminal stop event with this turn's ids.
    const victimCallCount = fetchMock.mock.calls.filter((call: unknown[]) =>
      String((call[1] as RequestInit | undefined)?.body ?? '').includes('缩小范围提问'),
    ).length;
    expect(victimCallCount).toBe(1);
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-narrow').map((m) => m.role),
    ).toEqual(['user']);
    expect(
      persistedMessageStore.filter((m) => m.conversationId === 'session-1' && m.role === 'assistant'),
    ).toHaveLength(0);
    expect(
      updateConversationTitleIfDefault.mock.calls.every((call) => call[0] !== 'session-1'),
    ).toBe(true);
    expect(victim.events).toHaveLength(1);
    expectRevokedTerminal(victim.events, { sessionId: 'session-1', turnId: 'turn-narrow' });

    // The other conversation's in-flight turn was untouched and persisted fully.
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-alive').map((m) => m.role),
    ).toEqual(['user', 'assistant']);
  });

  it('DELETE_PROJECT during tool execution revokes only the turn scoped to that project', async () => {
    durableSessionIds.add('session-2');
    durableProjectIds.set('session-1', ['project-a']);
    durableProjectIds.set('session-2', ['project-b']);

    // The scoped knowledge search has no abort signal of its own, so it hangs
    // until released — exactly the window a project deletion must make
    // harmless for the turn that was authorized under that project.
    let resolveSearch!: (value: unknown[]) => void;
    searchKnowledgeMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );

    let victimSignal: AbortSignal | undefined;
    let aliveSignal: AbortSignal | undefined;
    let releaseAlive!: () => void;
    const alivePending = new Promise<void>((resolve) => {
      releaseAlive = resolve;
    });
    let victimCalls = 0;
    stubFetch(async (_input?: any, init?: any) => {
      const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
      const body = String(init?.body ?? '');
      if (body.includes('跨项目提问')) {
        victimCalls++;
        victimSignal = signal;
        // A real fetch never hits the network for an already-aborted signal.
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        if (victimCalls === 1) {
          return sseResponse([
            data({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_k',
                        function: { name: 'search_knowledge', arguments: '{"query":"关键词"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
            'data: [DONE]\n\n',
          ]);
        }
        return sseResponse([
          data({ choices: [{ delta: { content: '删除后不应发生的第二轮。' }, finish_reason: 'stop' }] }),
        ]);
      }
      aliveSignal = signal;
      await alivePending;
      return sseResponse([
        data({ choices: [{ delta: { content: '旁观回答。' }, finish_reason: 'stop' }] }),
      ]);
    });

    const victim = connectChatPort();
    const bystander = connectChatPort();
    victim.send({ type: 'send', sessionId: 'session-1', turnId: 'turn-proj', text: '跨项目提问' });
    bystander.send({ type: 'send', sessionId: 'session-2', turnId: 'turn-alive2', text: '旁观提问二' });

    await vi.waitFor(() => {
      expect(searchKnowledgeMock).toHaveBeenCalled();
      expect(victimSignal).toBeDefined();
      expect(aliveSignal).toBeDefined();
    });
    expect(
      victim.events.some(
        (e) => e.type === 'tool-start' && (e as { name?: string }).name === 'search_knowledge',
      ),
    ).toBe(true);

    const reply = await handleMessage({ type: 'DELETE_PROJECT', projectId: 'project-a' }, sender);
    expect(reply).toEqual({ ok: true });
    expect(deleteProject).toHaveBeenCalledWith('project-a');
    // Post-success matching: the bystander's tracked project-b keeps its live
    // request; the victim's next model round can only present an already
    // aborted signal (the same proof shape as the delete-conversation case).
    expect(aliveSignal?.aborted).toBe(false);

    // Let the unstoppable knowledge query land; the turn must swallow it.
    resolveSearch([]);
    releaseAlive();
    await new Promise((resolve) => setTimeout(resolve, 50));

    // No scoped tool invocation starts after the revocation, and the agent
    // gets exactly one more round — gated on the aborted signal.
    expect(searchKnowledgeMock).toHaveBeenCalledTimes(1);
    expect(getKnowledgeChunkInScopeMock).not.toHaveBeenCalled();
    expect(victimCalls).toBe(2);
    expect(victimSignal?.aborted).toBe(true);

    // The victim emits no tool-end, delta or done after the revocation; its
    // only error is the single terminal stop notice stamped with its own ids.
    // It persists nothing beyond its pre-delete user message and is never
    // auto-titled.
    expect(victim.events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(victim.events.some((e) => e.type === 'delta' || e.type === 'done')).toBe(false);
    expectRevokedTerminal(victim.events, { sessionId: 'session-1', turnId: 'turn-proj' });
    expect(victim.events.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-proj').map((m) => m.role),
    ).toEqual(['user']);
    expect(
      updateConversationTitleIfDefault.mock.calls.every((call) => call[0] !== 'session-1'),
    ).toBe(true);

    // The turn scoped to the surviving project completes normally.
    expect(bystander.events.some((e) => e.type === 'done')).toBe(true);
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-alive2').map((m) => m.role),
    ).toEqual(['user', 'assistant']);
  });

  it('history-off turn on an existing durable scoped conversation advertises no knowledge tools and survives a delete', async () => {
    getSettings.mockResolvedValue(settings(false, false));
    durableProjectIds.set('session-1', ['project-a']);

    let modelSignal: AbortSignal | undefined;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callCount = 0;
    const fetchMock = stubFetch(async (_input?: any, init?: any) => {
      callCount++;
      modelSignal = init?.signal as AbortSignal | undefined;
      if (callCount === 1) {
        await firstGate;
        return sseResponse([
          data({ choices: [{ delta: { content: 'History-off answer.' }, finish_reason: 'stop' }] }),
        ]);
      }
      // Second turn: the model fabricates a `search_knowledge` call that was
      // never advertised for this turn's empty scope.
      return sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_k',
                    function: { name: 'search_knowledge', arguments: '{"query":"秘密内容"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]);
    });

    const chat = connectChatPort();
    chat.send({
      type: 'send',
      tabId: 1,
      sessionId: 'session-1',
      turnId: 'turn-off-scope',
      text: '历史关闭提问',
    });

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(modelSignal).toBeDefined();
    });

    // The durable record is never consulted: with saveHistory off the turn
    // holds no durable authorization, so `session-1`'s existing projects can
    // not reach it — video tools only, no Knowledge advertisement at all.
    expect(getConversation).not.toHaveBeenCalled();
    expect(advertisedTools(fetchMock, 0)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
    ]);
    const system = systemPromptOf(fetchMock, 0);
    expect(system).toContain('Video title');
    expect(system).not.toContain('search_knowledge');
    expect(system).not.toContain('knowledge projects');

    // Deleting the very conversation the command named must not cancel a
    // turn that was never durable-authorized under it.
    const reply = await handleMessage({ type: 'DELETE_CONVERSATION', conversationId: 'session-1' }, sender);
    expect(reply).toEqual({ ok: true });
    expect(modelSignal?.aborted).toBe(false);

    releaseFirst();
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'done')).toBe(true);
    });
    expect(persistedMessageStore).toHaveLength(0);

    // Even an in-scope-looking tool call the model invents never executes:
    // the agent refuses undeclared tools, and the knowledge repository is
    // never queried from a history-off turn.
    chat.send({
      type: 'send',
      tabId: 1,
      sessionId: 'session-1',
      turnId: 'turn-off-adversarial',
      text: '搜索知识库',
    });
    await vi.waitFor(() => {
      expect(chat.events.some((e) => e.type === 'error')).toBe(true);
    });
    expect(searchKnowledgeMock).not.toHaveBeenCalled();
    expect(getKnowledgeChunkInScopeMock).not.toHaveBeenCalled();
    expect(chat.events.some((e) => e.type === 'tool-start')).toBe(false);
    const errorEvent = chat.events.find((e) => e.type === 'error') as { message: string };
    expect(errorEvent.message).toContain('未声明的工具');
    expect(persistedMessageStore).toHaveLength(0);
  });

  it('CLEAR_STORAGE_DATA(knowledge) leaves a live scoped turn alone when it fails and revokes it after it succeeds', async () => {
    durableProjectIds.set('session-1', ['project-a']);

    // The scoped knowledge search has no abort signal of its own, so it
    // hangs until released — the window where a knowledge clear must prove
    // itself: a failed one changes nothing, a successful one revokes the
    // turn so the removed content can never be released. (The synchronous
    // post-success timing is asserted directly on the raw turn signal in
    // background-chat.test.ts; here the proof is the turn's end-to-end
    // behavior: a live round-two request versus an aborted one.)
    let resolveSearchAlive!: (value: unknown[]) => void;
    let resolveSearchVictim!: (value: unknown[]) => void;
    searchKnowledgeMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSearchAlive = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSearchVictim = resolve;
          }),
      );

    const toolCallsSse = (id: string) =>
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    function: { name: 'search_knowledge', arguments: '{"query":"关键词"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]);

    const counts = { alive: 0, victim: 0 };
    const fetchMock = stubFetch(async (_input?: any, init?: any) => {
      const signal = (init as RequestInit | undefined)?.signal as AbortSignal | undefined;
      // A real fetch never hits the network for an already-aborted signal.
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const body = String(init?.body ?? '');
      if (body.includes('清除后问题')) {
        counts.victim++;
        return counts.victim === 1
          ? toolCallsSse('call_v')
          : sseResponse([
              data({ choices: [{ delta: { content: '清除后不应发生的回答。' }, finish_reason: 'stop' }] }),
            ]);
      }
      counts.alive++;
      return counts.alive === 1
        ? toolCallsSse('call_a')
        : sseResponse([
            data({ choices: [{ delta: { content: '失败清除后的正常回答。' }, finish_reason: 'stop' }] }),
          ]);
    });

    const chat = connectChatPort();

    // Turn one: the failed clear must leave this live scoped turn untouched.
    chat.send({ type: 'send', sessionId: 'session-1', turnId: 'turn-k-alive', text: '清除前问题' });
    await vi.waitFor(() => {
      expect(searchKnowledgeMock).toHaveBeenCalledTimes(1);
      expect(
        persistedMessageStore.some((m) => m.turnId === 'turn-k-alive' && m.role === 'user'),
      ).toBe(true);
    });

    clearKnowledgeBaseMock.mockRejectedValueOnce(new Error('clear failed'));
    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' }, sender)).toEqual({
      ok: false,
      error: 'clear failed',
    });

    // Still authorized: the search lands, round two runs live, the turn
    // completes and persists exactly as if no clear had been attempted.
    resolveSearchAlive([]);
    await vi.waitFor(() => {
      expect(
        chat.events.some((e) => e.type === 'done' && e.turnId === 'turn-k-alive'),
      ).toBe(true);
    });
    await vi.waitFor(() => expect(saveMessage).toHaveBeenCalledTimes(2));
    // Turn one auto-titled as any completed durable turn (history is on).
    await vi.waitFor(() => expect(updateConversationTitleIfDefault).toHaveBeenCalledTimes(1));
    expect(updateConversationTitleIfDefault).toHaveBeenCalledWith('session-1', '清除前问题');

    // Turn two: same live scoped shape, but the clear now succeeds.
    chat.send({ type: 'send', sessionId: 'session-1', turnId: 'turn-k-victim', text: '清除后问题' });
    await vi.waitFor(() => {
      expect(searchKnowledgeMock).toHaveBeenCalledTimes(2);
      expect(
        persistedMessageStore.some((m) => m.turnId === 'turn-k-victim' && m.role === 'user'),
      ).toBe(true);
    });
    expect(
      chat.events.some(
        (e) => e.type === 'tool-start' && (e as { name?: string }).name === 'search_knowledge' && e.turnId === 'turn-k-victim',
      ),
    ).toBe(true);

    expect(await handleMessage({ type: 'CLEAR_STORAGE_DATA', target: 'knowledge' }, sender)).toEqual({
      ok: true,
    });

    // Let the unstoppable query land with the freshly removed content; the
    // revoked turn must swallow it — no release to model or user.
    resolveSearchVictim([
      {
        chunk: {
          id: 'chunk-1',
          documentId: 'doc-1',
          sourceId: 'src-1',
          videoTitle: '其他视频',
          fromMs: 1000,
          toMs: 2000,
          content: '已清除的内容',
        },
        score: 1,
        source: {},
        projectIds: ['project-a'],
      },
    ]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // No further scoped execution; the next model round can only present an
    // already-aborted signal (the delete-during-tool proof shape).
    expect(searchKnowledgeMock).toHaveBeenCalledTimes(2);
    expect(getKnowledgeChunkInScopeMock).not.toHaveBeenCalled();
    const victimRoundTwo = fetchMock.mock.calls.filter((call: unknown[]) =>
      String((call[1] as RequestInit | undefined)?.body ?? '').includes('清除后问题'),
    );
    expect(victimRoundTwo).toHaveLength(2);
    const secondVictimInit = victimRoundTwo[1]![1] as RequestInit;
    expect(secondVictimInit.signal?.aborted).toBe(true);

    // After its pre-clear tool-start the revoked turn emits no tool-end,
    // delta or done; its one remaining event is the terminal stop notice with
    // its own ids. It persists nothing beyond its user message.
    const victimEvents = chat.events.filter((e) => e.turnId === 'turn-k-victim');
    expect(victimEvents.some((e) => e.type === 'tool-end')).toBe(false);
    expect(victimEvents.some((e) => e.type === 'delta' || e.type === 'done')).toBe(false);
    expectRevokedTerminal(victimEvents, { sessionId: 'session-1', turnId: 'turn-k-victim' });
    expect(saveMessage).toHaveBeenCalledTimes(3);
    expect(
      persistedMessageStore.filter((m) => m.turnId === 'turn-k-victim').map((m) => m.role),
    ).toEqual(['user']);
    expect(JSON.stringify(persistedMessageStore)).not.toContain('已清除的内容');
    // The revoked turn is never auto-titled: the count is still turn one's.
    expect(updateConversationTitleIfDefault).toHaveBeenCalledTimes(1);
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
