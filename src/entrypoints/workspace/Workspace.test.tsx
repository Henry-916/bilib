import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import {
  CHAT_PORT,
  type ChatPortCommand,
  type ChatPortEvent,
  type Conversation,
  type ConversationMessage,
  type Project,
} from '@/core/messaging';
import { Workspace } from './Workspace';

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

interface FakePort {
  name: string;
  onMessage: {
    addListener(listener: (event: ChatPortEvent) => void): void;
    removeListener?(listener: (event: ChatPortEvent) => void): void;
  };
  onDisconnect: {
    addListener(listener: () => void): void;
    removeListener?(listener: () => void): void;
  };
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emitMessage(event: ChatPortEvent): void;
  emitDisconnect(): void;
}

function makeFakePort(name = CHAT_PORT): FakePort {
  const messageListeners = new Set<(event: ChatPortEvent) => void>();
  const disconnectListeners = new Set<() => void>();

  return {
    name,
    onMessage: {
      addListener: vi.fn((listener) => {
        messageListeners.add(listener);
      }),
      removeListener: vi.fn((listener) => {
        messageListeners.delete(listener);
      }),
    },
    onDisconnect: {
      addListener: vi.fn((listener) => {
        disconnectListeners.add(listener);
      }),
      removeListener: vi.fn((listener) => {
        disconnectListeners.delete(listener);
      }),
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    emitMessage(event: ChatPortEvent) {
      for (const listener of [...messageListeners]) {
        listener(event);
      }
    },
    emitDisconnect() {
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    },
  };
}

const mockProjects: Project[] = [
  {
    id: 'p-1',
    name: '全栈架构演进',
    description: '微服务与分布式系统设计',
    createdAt: 10000,
    updatedAt: 10000,
  },
  {
    id: 'p-2',
    name: '大语言模型实战',
    description: 'Agent 与知识库开发',
    createdAt: 20000,
    updatedAt: 20000,
  },
];

let mockConversations: Conversation[] = [];

const mockConversationMessages: Record<string, ConversationMessage[]> = {
  'c-1': [
    {
      id: 'm-1',
      conversationId: 'c-1',
      turnId: 't-1',
      role: 'user',
      content: '之前的问题',
      createdAt: 1000,
      status: 'complete',
    },
    {
      id: 'm-2',
      conversationId: 'c-1',
      turnId: 't-1',
      role: 'assistant',
      content: '之前的回答',
      createdAt: 2000,
      status: 'complete',
    },
  ],
  'c-2': [
    {
      id: 'm-3',
      conversationId: 'c-2',
      turnId: 't-2',
      role: 'user',
      content: 'C2 的问题',
      createdAt: 3000,
      status: 'complete',
    },
  ],
  'c-empty': [],
};

const mockSourcesP1: Source[] = [
  {
    id: 'source:video:youtube:vid-1',
    type: 'video',
    canonicalKey: 'video:youtube:vid-1',
    title: '架构设计核心原则 2026',
    url: 'https://www.youtube.com/watch?v=vid-1',
    video: { tid: 'youtube', vid: 'vid-1' },
    createdAt: 50000,
    updatedAt: 50000,
  },
];

const mockSourcesP2: Source[] = [
  {
    id: 'source:video:bilibili:BV1xx',
    type: 'video',
    canonicalKey: 'video:bilibili:BV1xx',
    title: '大模型微调实战视频',
    url: 'https://www.bilibili.com/video/BV1xx',
    video: { tid: 'bilibili', vid: 'BV1xx' },
    createdAt: 60000,
    updatedAt: 60000,
  },
];

describe('Workspace Entrypoint Component', () => {
  let sendMock: ReturnType<typeof vi.fn>;
  let nextCreatedConvId = 100;
  let ports: FakePort[] = [];
  let deterministicUuidCounter = 0;

  beforeEach(() => {
    nextCreatedConvId = 100;
    ports = [];
    deterministicUuidCounter = 0;

    mockConversations = [
      {
        id: 'c-1',
        title: '架构设计讨论',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1'],
        status: 'active',
        createdAt: 30000,
        updatedAt: 35000,
      },
      {
        id: 'c-2',
        title: '视频字幕分析',
        scope: 'video',
        video: { tid: 'youtube', vid: 'abc123xyz' },
        videoKey: 'youtube\0abc123xyz',
        projectIds: [],
        status: 'active',
        createdAt: 40000,
        updatedAt: 40000,
      },
      {
        id: 'c-empty',
        title: '未关联项目会话',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: [],
        status: 'active',
        createdAt: 50000,
        updatedAt: 50000,
      },
    ];

    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return mockProjects;
        case 'GET_CONVERSATIONS':
          return mockConversations;
        case 'GET_CONVERSATION_MESSAGES':
          return mockConversationMessages[String(message.conversationId)] ?? [];
        case 'GET_PROJECT_SOURCES':
          if (message.projectId === 'p-1') {
            return mockSourcesP1;
          }
          if (message.projectId === 'p-2') {
            return mockSourcesP2;
          }
          return [];
        case 'CREATE_CONVERSATION': {
          const id = `c-new-${++nextCreatedConvId}`;
          const newConv: Conversation = {
            id,
            title: typeof message.title === 'string' ? message.title : '新会话',
            scope: 'global',
            video: null,
            videoKey: null,
            projectIds: Array.isArray(message.projectIds) ? (message.projectIds as string[]) : [],
            status: 'active',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          mockConversations = [newConv, ...mockConversations];
          return newConv;
        }
        case 'UPDATE_CONVERSATION': {
          const patch = (message.patch ?? {}) as Partial<Conversation>;
          const targetId = String(message.conversationId);
          const existing = mockConversations.find((c) => c.id === targetId);
          const updated: Conversation = {
            ...(existing ?? {
              id: targetId,
              title: '会话',
              scope: 'global',
              video: null,
              videoKey: null,
              projectIds: [],
              status: 'active',
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }),
            ...patch,
            projectIds: patch.projectIds ?? existing?.projectIds ?? [],
            updatedAt: Date.now(),
          };
          mockConversations = mockConversations.map((c) => (c.id === targetId ? updated : c));
          return updated;
        }
        default:
          return null;
      }
    });

    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `test-uuid-${++deterministicUuidCounter}`),
    });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
      innerHeight: 900,
      innerWidth: 1200,
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
        openOptionsPage: vi.fn(),
        connect: vi.fn((info?: { name?: string }) => {
          const p = makeFakePort(info?.name);
          ports.push(p);
          return p as unknown as chrome.runtime.Port;
        }),
      },
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          onChanged: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders two-column layout with project and conversation nav lists and empty detail placeholder initially', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Header title
    const header = renderer.root.findByType('header');
    expect(header.props.children).toBeDefined();

    // Nav sections
    const projectsSection = renderer.root.findByProps({ 'data-testid': 'nav-projects-section' });
    expect(projectsSection).toBeDefined();

    const convSection = renderer.root.findByProps({ 'data-testid': 'nav-conversations-section' });
    expect(convSection).toBeDefined();

    // Verify project items in nav
    const p1Item = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    expect(p1Item).toBeDefined();

    // Verify conversation items in nav
    const c1Item = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    expect(c1Item).toBeDefined();

    // Initially nothing selected -> empty detail placeholder
    const placeholder = renderer.root.findByProps({ 'data-testid': 'empty-detail-placeholder' });
    expect(placeholder).toBeDefined();
  });

  it('nav selection: clicking a project shows project detail and triggers source loading', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Click on Project 1
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    // Project detail should now be rendered
    const detail = renderer.root.findByProps({ 'data-testid': 'project-detail' });
    expect(detail).toBeDefined();

    // Name displayed
    const heading = detail.findByType('h2');
    expect(heading.children).toContain('全栈架构演进');

    // GET_PROJECT_SOURCES should have been called for 'p-1'
    expect(sendMock).toHaveBeenCalledWith({ type: 'GET_PROJECT_SOURCES', projectId: 'p-1' });

    // Sources list should render the mock sources
    const sourcesSection = renderer.root.findByProps({ 'data-testid': 'project-sources-section' });
    expect(sourcesSection).toBeDefined();

    const s1Item = renderer.root.findByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' });
    expect(s1Item).toBeDefined();

    // Source link attributes
    const link = s1Item.findByProps({ 'data-testid': 'source-url-link' });
    expect(link.props.href).toBe('https://www.youtube.com/watch?v=vid-1');
    expect(link.props.target).toBe('_blank');
    expect(link.props.rel).toBe('noopener noreferrer');
  });

  it('nav selection: clicking a conversation shows conversation basic details and chat', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Click on Conversation 1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Conversation detail should be rendered
    const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(detail).toBeDefined();

    const titleHeading = detail.findByType('h2');
    expect(titleHeading.children).toContain('架构设计讨论');

    // Scoped project name should be resolved from allProjects (p-1 -> 全栈架构演进)
    const textNodes = detail.findAll((node) => node.children.includes('全栈架构演进'));
    expect(textNodes.length).toBeGreaterThan(0);

    // Chat container should be rendered
    const chatContainer = renderer.root.findByProps({ 'data-testid': 'workspace-chat-container' });
    expect(chatContainer).toBeDefined();
  });

  /* ------------------------------------------------ P5B: Single Project Scope Chat */

  it('single project scope chat: selects C1, restores history, sends prompt omitting tabId, and renders stream delta/done bubbles', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select C1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Assert GET_CONVERSATION_MESSAGES was called for c-1
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'GET_CONVERSATION_MESSAGES',
        conversationId: 'c-1',
      }),
    );

    // Verify restored messages are rendered in bubbles
    const userBubbles = renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' });
    expect(userBubbles.length).toBeGreaterThanOrEqual(1);
    expect(userBubbles[0]!.children.some((n: any) => n.props?.children === '之前的问题')).toBe(true);

    const assistantBubbles = renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' });
    expect(assistantBubbles.length).toBeGreaterThanOrEqual(1);

    // Find chat input
    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    expect(textarea.props.disabled).toBe(false);

    // Type input
    act(() => {
      textarea.props.onChange({ target: { value: '请问系统架构有哪些原则？' } });
    });

    // Send
    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    expect(sendBtn.props.disabled).toBe(false);

    await act(async () => {
      sendBtn.props.onClick();
    });

    // Assert chat port received send command
    const port = ports[ports.length - 1]!;
    expect(port).toBeDefined();
    const sendCommands = port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .filter((c) => c?.type === 'send');

    expect(sendCommands).toHaveLength(1);
    const cmd = sendCommands[0]!;
    expect(cmd.sessionId).toBe('c-1');
    expect(cmd.text).toBe('请问系统架构有哪些原则？');
    // tabId must be omitted (never pass a tab ID)
    expect('tabId' in cmd).toBe(false);

    // Simulate streaming delta and done
    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '架构设计原则包括高内聚低耦合。',
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
      port.emitMessage({
        type: 'done',
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
    });

    // Assistant bubble should render streamed content
    const updatedAssistantBubbles = renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' });
    const lastAssistant = updatedAssistantBubbles[updatedAssistantBubbles.length - 1]!;
    expect(
      lastAssistant.findAll((n) => n.children?.includes('架构设计原则包括高内聚低耦合。')).length,
    ).toBeGreaterThan(0);
  });

  /* ------------------------------------------------ P5B: Restoration Error and Recovery */

  it('restoration error and recovery: shows distinct recovery alert with retry button when GET_CONVERSATION_MESSAGES fails, keeps send disabled, and clicking retry after recovery enables chat and restores history', async () => {
    let shouldFail = true;

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return mockProjects;
        case 'GET_CONVERSATIONS':
          return mockConversations;
        case 'GET_CONVERSATION_MESSAGES': {
          if (message.conversationId === 'c-1') {
            if (shouldFail) {
              throw new Error('Database read failure');
            }
            return mockConversationMessages['c-1'];
          }
          return [];
        }
        case 'GET_PROJECT_SOURCES':
          return [];
        default:
          return null;
      }
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // 1. Select C1 (history load fails)
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // 2. Distinct recovery state is shown with retry button
    const recoveryAlert = renderer.root.findByProps({ 'data-testid': 'chat-restoration-error' });
    expect(recoveryAlert).toBeDefined();

    const reloadBtn = renderer.root.findByProps({ 'data-testid': 'chat-reload-btn' });
    expect(reloadBtn).toBeDefined();

    // Generic "正在加载会话记录…" is NOT shown indefinitely
    expect(
      renderer.root.findAll(
        (n) => Array.isArray(n.children) && n.children.includes('正在加载会话记录…'),
      ),
    ).toHaveLength(0);

    // Duplicate generic chat.error alert is NOT shown
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-error-alert' })).toHaveLength(0);

    // Textarea and send button must be disabled
    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    expect(textarea.props.disabled).toBe(true);

    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    expect(sendBtn.props.disabled).toBe(true);

    // Attempting send must not emit any port command
    const port = ports[ports.length - 1]!;
    port.postMessage.mockClear();

    await act(async () => {
      sendBtn.props.onClick();
    });
    expect(port.postMessage).not.toHaveBeenCalled();

    // 3. Switch mock to success and click retry button
    shouldFail = false;
    await act(async () => {
      reloadBtn.props.onClick();
    });

    // 4. Assert history restored, recovery alert gone, and input enabled
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-restoration-error' })).toHaveLength(0);

    const userBubbles = renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' });
    expect(userBubbles.length).toBeGreaterThanOrEqual(1);
    expect(userBubbles[0]!.children.some((n: any) => n.props?.children === '之前的问题')).toBe(true);

    const reloadedTextarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    expect(reloadedTextarea.props.disabled).toBe(false);
  });

  /* ------------------------------------------------ P5B: Multi Project Scope Update */

  it('multi project scope update: drawer updates scope to multiple projects and UI reflects them', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select C1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Open scope drawer via "编辑知识范围" button
    const editScopeBtn = renderer.root.findByProps({ 'data-testid': 'edit-conversation-scope-btn' });
    expect(editScopeBtn).toBeDefined();

    await act(async () => {
      editScopeBtn.props.onClick();
    });

    // In the drawer, find button to join '大语言模型实战' (p-2)
    const joinP2Btn = renderer.root.findByProps({ 'aria-label': '加入 大语言模型实战' });
    expect(joinP2Btn).toBeDefined();

    // Click to add p-2 to scope
    await act(async () => {
      joinP2Btn.props.onClick();
    });

    // Verify UPDATE_CONVERSATION was called with exact patch projectIds: ['p-1', 'p-2']
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'UPDATE_CONVERSATION',
        conversationId: 'c-1',
        patch: { projectIds: ['p-1', 'p-2'] },
      }),
    );

    // Close drawer
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Assert conversation detail reflects both project associations
    const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(detail.findAll((n) => n.children.includes('全栈架构演进')).length).toBeGreaterThan(0);
    expect(detail.findAll((n) => n.children.includes('大语言模型实战')).length).toBeGreaterThan(0);
  });

  /* ------------------------------------------------ Review Requirement 3a: Switch Conversation with Real TurnId */

  it('switch conversation: begins real C1 stream, captures turnId, switches C2, restores C2 history, and late C1 delta cannot affect C2', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // 1. Select C1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    const c1Port = ports[ports.length - 1]!;
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'GET_CONVERSATION_MESSAGES', conversationId: 'c-1' }),
    );

    // Verify C1 history is restored
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('之前的问题')).length > 0),
    ).toBe(true);

    // Begin real C1 stream: type and send
    const c1Textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    act(() => {
      c1Textarea.props.onChange({ target: { value: '发起真实 C1 流式' } });
    });

    const c1SendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    await act(async () => {
      c1SendBtn.props.onClick();
    });

    // Capture the actual real turnId from the port send command
    const c1SendCmd = c1Port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .find((c): c is Extract<ChatPortCommand, { type: 'send' }> => c?.type === 'send' && c?.text === '发起真实 C1 流式')!;
    expect(c1SendCmd).toBeDefined();
    const c1RealTurnId = c1SendCmd.turnId;
    expect(c1RealTurnId).toBeDefined();

    // Emit initial stream delta for C1
    await act(async () => {
      c1Port.emitMessage({
        type: 'delta',
        text: 'C1 第一段回答内容',
        sessionId: 'c-1',
        turnId: c1RealTurnId,
      });
    });

    // 2. Switch to C2
    const c2Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-2' });
    await act(async () => {
      c2Btn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'GET_CONVERSATION_MESSAGES', conversationId: 'c-2' }),
    );

    // Verify C2 history is restored
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('C2 的问题')).length > 0),
    ).toBe(true);

    // 3. Late C1 delta arrives on port carrying the real C1 turnId
    await act(async () => {
      c1Port.emitMessage({
        type: 'delta',
        text: 'C1 迟到的第二段回答内容',
        sessionId: 'c-1',
        turnId: c1RealTurnId,
      });
    });

    // Late C1 delta must NOT appear in C2!
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('C1 迟到的第二段回答内容')).length > 0),
    ).toBe(false);
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('C1 第一段回答内容')).length > 0),
    ).toBe(false);
  });

  /* ------------------------------------------------ P5B: Empty Scope Validation */

  it('empty scope: disabled input and send, prompts user to select a project, emits no port command', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select c-empty (projectIds is [])
    const emptyConvBtn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-empty' });
    await act(async () => {
      emptyConvBtn.props.onClick();
    });

    // Assert prompt is rendered
    const prompt = renderer.root.findByProps({ 'data-testid': 'chat-scope-prompt' });
    expect(prompt.children).toContain(
      '当前会话尚未关联知识库项目，请先在上方点击「编辑知识范围」选择至少一个项目以开始对话。',
    );

    // Assert textarea is disabled
    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    expect(textarea.props.disabled).toBe(true);

    // Assert send button is disabled
    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    expect(sendBtn.props.disabled).toBe(true);

    // Try clicking send
    const port = ports[ports.length - 1]!;
    port.postMessage.mockClear();

    await act(async () => {
      sendBtn.props.onClick();
    });

    // No send command emitted
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  /* ------------------------------------------------ Review Requirement 3b: turn-revoked code-specific error */

  it('scope modification during stream: emits turn-revoked code-specific error, stops streaming, preserves prior bubbles and rejects late delta', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select C1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    const port = ports[ports.length - 1]!;

    // Type and send
    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    act(() => {
      textarea.props.onChange({ target: { value: '提问以开启数据流' } });
    });

    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    await act(async () => {
      sendBtn.props.onClick();
    });

    const sendCmd = port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .find((c): c is Extract<ChatPortCommand, { type: 'send' }> => c?.type === 'send')!;

    // Stream begins
    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '首段回答内容。',
        sessionId: 'c-1',
        turnId: sendCmd.turnId,
      });
    });

    // Open drawer and alter scope (simulating scope revocation)
    const editScopeBtn = renderer.root.findByProps({ 'data-testid': 'edit-conversation-scope-btn' });
    await act(async () => {
      editScopeBtn.props.onClick();
    });

    const removeP1Btn = renderer.root.findByProps({ 'aria-label': '移除 全栈架构演进' });
    await act(async () => {
      removeP1Btn.props.onClick();
    });

    // Close drawer
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Server emits terminal error specifically carrying code: 'turn-revoked'
    await act(async () => {
      port.emitMessage({
        type: 'error',
        code: 'turn-revoked',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        sessionId: 'c-1',
        turnId: sendCmd.turnId,
      });
    });

    // 1. Error alert is shown in UI
    const errorAlert = renderer.root.findByProps({ 'data-testid': 'chat-error-alert' });
    expect(errorAlert.findAll((n) => n.children.includes('知识范围已变更，本次回答已停止，请重新发送。')).length).toBeGreaterThan(0);

    // 2. Streaming is turned off (no stop button present)
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-stop-btn' })).toHaveLength(0);

    // 3. User & assistant basic entries remain
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('首段回答内容。')).length > 0),
    ).toBe(true);

    // 4. A late delta arriving after revocation does not append
    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '后发被拒绝的内容',
        sessionId: 'c-1',
        turnId: sendCmd.turnId,
      });
    });

    expect(
      renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })
        .some((b) => b.findAll((n) => n.children.includes('后发被拒绝的内容')).length > 0),
    ).toBe(false);
  });

  /* ------------------------------------------------ Review Requirement 3c: Scope Update Failures & Switch Race */

  it('scope update failure: UPDATE_CONVERSATION returning null/rejecting leaves scope unchanged and shows drawer error', async () => {
    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'UPDATE_CONVERSATION') {
        throw new Error('网络更新失败');
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select C1 (scope is ['p-1'])
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Open scope drawer
    const editScopeBtn = renderer.root.findByProps({ 'data-testid': 'edit-conversation-scope-btn' });
    await act(async () => {
      editScopeBtn.props.onClick();
    });

    // Click to add p-2
    const joinP2Btn = renderer.root.findByProps({ 'aria-label': '加入 大语言模型实战' });
    await act(async () => {
      joinP2Btn.props.onClick();
    });

    // Drawer displays error
    expect(renderer.root.findAll((n) => n.children?.includes('网络更新失败')).length).toBeGreaterThan(0);

    // Close drawer
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Detail scope remains unchanged: only p-1 is associated
    const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(detail.findAll((n) => n.children.includes('全栈架构演进')).length).toBeGreaterThan(0);
    expect(detail.findAll((n) => n.children.includes('大语言模型实战')).length).toBe(0);
  });

  it('pending scope update then conversation switch: stale completion does not alter C2 drawer or detail', async () => {
    const updateDeferred = deferred<Conversation | null>();

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'UPDATE_CONVERSATION') {
        return updateDeferred.promise;
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // 1. Select C1
    const c1Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Open drawer on C1
    const editScopeBtn = renderer.root.findByProps({ 'data-testid': 'edit-conversation-scope-btn' });
    await act(async () => {
      editScopeBtn.props.onClick();
    });

    // Start scope mutation on C1 (now pending on updateDeferred)
    const joinP2Btn = renderer.root.findByProps({ 'aria-label': '加入 大语言模型实战' });
    await act(async () => {
      joinP2Btn.props.onClick();
    });

    // 2. While update is in-flight, switch conversation to C2
    const c2Btn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-2' });
    await act(async () => {
      c2Btn.props.onClick();
    });

    // 3. Now resolve C1's pending update promise
    await act(async () => {
      updateDeferred.resolve({
        id: 'c-1',
        title: '架构设计讨论',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1', 'p-2'],
        status: 'active',
        createdAt: 30000,
        updatedAt: 40000,
      });
    });

    // Close drawer if still open
    const closeButtons = renderer.root.findAllByProps({ 'aria-label': '关闭' });
    if (closeButtons.length > 0) {
      await act(async () => {
        closeButtons[0]!.props.onClick();
      });
    }

    // Assert C2 detail does NOT have p-2 added to its scope
    const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(detail.findAll((n) => n.children.includes('大语言模型实战')).length).toBe(0);
  });

  /* ------------------------------------------------ Review Requirement 3e: Atomic Create Refresh-Missing Case */

  it('atomic create refresh-missing case: mock successful create but GET_CONVERSATIONS excludes created id; leaves project selected and shows normal UI error', async () => {
    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      // Refresh returns mockConversations which does NOT include the newly created id
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECT_SOURCES') return [];
      if (message.type === 'CREATE_CONVERSATION') {
        return {
          id: 'c-phantom-missing-from-refresh',
          title: '全栈架构演进 会话',
          scope: 'global',
          video: null,
          videoKey: null,
          projectIds: ['p-1'],
          status: 'active',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select Project 1
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    const createBtn = renderer.root.findByProps({ 'data-testid': 'create-project-conversation-btn' });
    await act(async () => {
      createBtn.props.onClick();
    });

    // 1. Project detail remains selected (no conversation-detail or chat selected)
    expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-chat-container' })).toHaveLength(0);

    // 2. Normal UI error alert is shown telling user to refresh
    const errorAlert = renderer.root.findByProps({ role: 'alert' });
    expect(
      errorAlert.findAll(
        (n) =>
          Array.isArray(n.children) &&
          n.children.some((child) => typeof child === 'string' && child.includes('在刷新会话列表时')),
      ).length,
    ).toBeGreaterThan(0);
  });

  /* ------------------------------------------------ P5A Preserved Tests */

  it('project detail: creates a single Project-scoped durable conversation via atomic CREATE_CONVERSATION with no UPDATE_CONVERSATION', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select Project 1
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    // Find the create project conversation button
    const createBtn = renderer.root.findByProps({ 'data-testid': 'create-project-conversation-btn' });
    expect(createBtn).toBeDefined();

    // Click to create
    await act(async () => {
      createBtn.props.onClick();
    });

    // 1. Assert exact atomic create payload
    const createCalls = sendMock.mock.calls
      .map(([msg]) => msg as Record<string, unknown>)
      .filter((msg) => msg?.type === 'CREATE_CONVERSATION');

    expect(createCalls).toHaveLength(1);
    const call = createCalls[0]!;
    expect(call.type).toBe('CREATE_CONVERSATION');
    expect(call.title).toBe('全栈架构演进 会话');
    expect(call.projectIds).toEqual(['p-1']);
    expect(Object.prototype.hasOwnProperty.call(call, 'video')).toBe(false);
    expect('video' in call).toBe(false);

    // 2. Assert NO UPDATE_CONVERSATION was sent
    const updateCalls = sendMock.mock.calls
      .map(([msg]) => msg as Record<string, unknown>)
      .filter((msg) => msg?.type === 'UPDATE_CONVERSATION');
    expect(updateCalls).toHaveLength(0);

    // 3. Confirm automatic selection and detail rendering
    const convDetail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(convDetail).toBeDefined();

    const titleHeading = convDetail.findByType('h2');
    expect(titleHeading.children).toContain('全栈架构演进 会话');

    const projectTag = convDetail.findAll((node) => node.children.includes('全栈架构演进'));
    expect(projectTag.length).toBeGreaterThan(0);
  });

  it('atomic create failure: leaves no additional unscoped local navigation entry and emits no UPDATE_CONVERSATION', async () => {
    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECT_SOURCES') return [];
      if (message.type === 'CREATE_CONVERSATION') {
        throw new Error('Service worker 不可用');
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const initialConvButtons = renderer.root
      .findByProps({ 'data-testid': 'nav-conversations-section' })
      .findAllByType('button')
      .filter((btn) => btn.props['data-testid']?.startsWith('conversation-nav-item-'));
    expect(initialConvButtons).toHaveLength(mockConversations.length);

    // Select Project 1
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    const createBtn = renderer.root.findByProps({ 'data-testid': 'create-project-conversation-btn' });
    await act(async () => {
      createBtn.props.onClick();
    });

    const errorAlert = renderer.root.findByProps({ role: 'alert' });
    expect(errorAlert.findAll((n) => n.children.includes('Service worker 不可用')).length).toBeGreaterThan(0);

    const updateCalls = sendMock.mock.calls
      .map(([msg]) => msg as Record<string, unknown>)
      .filter((msg) => msg?.type === 'UPDATE_CONVERSATION');
    expect(updateCalls).toHaveLength(0);

    const projectDetail = renderer.root.findByProps({ 'data-testid': 'project-detail' });
    expect(projectDetail).toBeDefined();

    const finalConvButtons = renderer.root
      .findByProps({ 'data-testid': 'nav-conversations-section' })
      .findAllByType('button')
      .filter((btn) => btn.props['data-testid']?.startsWith('conversation-nav-item-'));
    expect(finalConvButtons).toHaveLength(mockConversations.length);
  });

  it('source loader: deterministic out-of-order responses across P1 -> P2 prevents P1 from overwriting P2', async () => {
    const p1Deferred = deferred<Source[]>();
    const p2Deferred = deferred<Source[]>();

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECT_SOURCES') {
        if (message.projectId === 'p-1') return p1Deferred.promise;
        if (message.projectId === 'p-2') return p2Deferred.promise;
      }
      return [];
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // 1. User clicks Project 1 (P1 in flight)
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    // 2. User quickly clicks Project 2 (P2 in flight, generation advanced)
    const p2Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-2' });
    await act(async () => {
      p2Btn.props.onClick();
    });

    // 3. P2 resolves FIRST
    await act(async () => {
      p2Deferred.resolve(mockSourcesP2);
    });

    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:bilibili:BV1xx' }),
    ).toHaveLength(1);
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' }),
    ).toHaveLength(0);

    // 4. P1 resolves LATER (out-of-order)
    await act(async () => {
      p1Deferred.resolve(mockSourcesP1);
    });

    // Stale P1 response must NOT overwrite P2!
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:bilibili:BV1xx' }),
    ).toHaveLength(1);
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' }),
    ).toHaveLength(0);
  });

  /* ------------------------------------------------ Review Requirement 3d: Unmount source-load with spy */

  it('source loader: unmount during pending source request does not mutate state or cause warnings', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pendingSources = deferred<Source[]>();

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECT_SOURCES') {
        return pendingSources.promise;
      }
      return [];
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    // Unmount while request is pending
    act(() => {
      renderer.unmount();
    });

    // Settle promise post-unmount
    await act(async () => {
      pendingSources.resolve(mockSourcesP1);
    });

    // Assert no unhandled React state update warnings were emitted
    const reactWarnings = consoleErrorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((msg) => msg.includes('unmounted') || msg.includes('React state update'));
    expect(reactWarnings).toHaveLength(0);

    consoleErrorSpy.mockRestore();
  });

  it('source loader: manual refresh of selected project updates sources', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith({ type: 'GET_PROJECT_SOURCES', projectId: 'p-1' });

    const refreshBtn = renderer.root
      .findByProps({ 'data-testid': 'project-sources-section' })
      .findByProps({ title: '刷新来源列表' });

    sendMock.mockClear();
    await act(async () => {
      refreshBtn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith({ type: 'GET_PROJECT_SOURCES', projectId: 'p-1' });
  });

  it('source loading: handles sources load error gracefully', async () => {
    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECT_SOURCES') {
        throw new Error('数据库读取失败');
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    const sourcesSection = renderer.root.findByProps({ 'data-testid': 'project-sources-section' });
    const errorAlert = sourcesSection.findByProps({ role: 'alert' });
    expect(errorAlert).toBeDefined();
    expect(errorAlert.findAll((n) => n.children.includes('数据库读取失败')).length).toBeGreaterThan(0);
  });

  it('refresh buttons: project and conversation sections trigger refresh calls', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const refreshProjectsBtn = renderer.root.findByProps({ 'aria-label': '刷新项目列表' });
    const refreshConvsBtn = renderer.root.findByProps({ 'aria-label': '刷新会话列表' });

    sendMock.mockClear();

    await act(async () => {
      refreshProjectsBtn.props.onClick();
    });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'GET_PROJECTS' }));

    sendMock.mockClear();

    await act(async () => {
      refreshConvsBtn.props.onClick();
    });
    expect(sendMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'GET_CONVERSATIONS' }));
  });

  it('header: options button calls chrome.runtime.openOptionsPage', async () => {
    const openOptionsPage = vi.fn();
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
        openOptionsPage,
        connect: vi.fn((info?: { name?: string }) => {
          const p = makeFakePort(info?.name);
          ports.push(p);
          return p as unknown as chrome.runtime.Port;
        }),
      },
      storage: {
        local: {
          get: vi.fn(async () => ({})),
          onChanged: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const header = renderer.root.findByType('header');
    const optionsBtn = header.find((node) => node.type === 'button' && node.children.includes('设置'));
    expect(optionsBtn).toBeDefined();

    await act(async () => {
      optionsBtn.props.onClick();
    });

    expect(openOptionsPage).toHaveBeenCalledTimes(1);
  });
});
