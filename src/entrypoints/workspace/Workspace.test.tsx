import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { MessageReference } from '@/core/references';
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

    mockProjects.length = 0;
    mockProjects.push(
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
    );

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
          return [...mockProjects];
        case 'CREATE_PROJECT': {
          const id = `p-created-${++deterministicUuidCounter}`;
          const newProj: Project = {
            id,
            name: typeof message.name === 'string' ? message.name : '新项目',
            description: typeof message.description === 'string' ? message.description : '',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          mockProjects.push(newProj);
          return newProj;
        }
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
        case 'DELETE_PROJECT':
          return { ok: true };
        case 'DELETE_CONVERSATION':
          mockConversations = mockConversations.filter((c) => c.id !== message.conversationId);
          return { ok: true };
        default:
          return null;
      }
    });

    let currentHash = '#/';
    let hashChangeListeners: (() => void)[] = [];
    let popStateListeners: (() => void)[] = [];
    const fakeLocation = {
      get hash() {
        return currentHash;
      },
      set hash(val: string) {
        currentHash = val.startsWith('#') ? val : '#' + val;
        for (const l of [...hashChangeListeners]) l();
      },
      get href() {
        return `http://localhost/workspace.html${currentHash}`;
      },
      set href(val: string) {
        try {
          const u = new URL(val);
          currentHash = u.hash;
        } catch {
          currentHash = val;
        }
        for (const l of [...hashChangeListeners]) l();
      },
      replace: vi.fn((val: string) => {
        currentHash = val.startsWith('#') ? val : '#' + val;
      }),
    };

    vi.stubGlobal('crypto', {
      randomUUID: vi.fn(() => `test-uuid-${++deterministicUuidCounter}`),
    });
    vi.stubGlobal('window', {
      location: fakeLocation,
      history: {
        replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
          try {
            const u = new URL(url);
            currentHash = u.hash;
          } catch {
            currentHash = url;
          }
        }),
        pushState: vi.fn((_state: unknown, _title: string, url: string) => {
          try {
            const u = new URL(url);
            currentHash = u.hash;
          } catch {
            currentHash = url;
          }
        }),
      },
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'hashchange') {
          hashChangeListeners.push(listener);
        } else if (event === 'popstate') {
          popStateListeners.push(listener);
        }
      }),
      removeEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'hashchange') {
          hashChangeListeners = hashChangeListeners.filter((l) => l !== listener);
        } else if (event === 'popstate') {
          popStateListeners = popStateListeners.filter((l) => l !== listener);
        }
      }),
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
      innerHeight: 900,
      innerWidth: 1440,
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
      tabs: {
        create: vi.fn(),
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

    const convSections = renderer.root.findAllByProps({ 'data-testid': 'nav-conversations-section' });
    expect(convSections.length).toBeGreaterThan(0);

    // Verify project items in nav
    const p1Item = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    expect(p1Item).toBeDefined();

    // Verify conversation items in nav under project
    expect(projectsSection.findByProps({ 'data-testid': 'conversation-nav-item-c-1' })).toBeDefined();
    expect(convSections.some((sec) => sec.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' }).length > 0)).toBe(true);

    // Initially nothing selected -> home dashboard
    const home = renderer.root.findByProps({ 'data-testid': 'workspace-home' });
    expect(home).toBeDefined();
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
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

  it('multi project scope update: rail updates scope to multiple projects and UI reflects them', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select C1
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
    await act(async () => {
      c1Btn.props.onClick();
    });

    // In ContextRail, find checkbox to join '大语言模型实战' (p-2)
    const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
    expect(p2Checkbox).toBeDefined();
    expect(p2Checkbox.props.checked).toBe(false);

    // Click to add p-2 to scope
    await act(async () => {
      p2Checkbox.props.onChange({ target: { checked: true } });
    });

    // Verify UPDATE_CONVERSATION was called with exact patch projectIds: ['p-1', 'p-2']
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'UPDATE_CONVERSATION',
        conversationId: 'c-1',
        patch: { projectIds: ['p-1', 'p-2'] },
      }),
    );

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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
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

    // Select c-empty (projectIds is []) from the unassociated conversation group.
    const emptyConvBtn = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-empty' });
    await act(async () => {
      emptyConvBtn.props.onClick();
    });

    // Assert prompt is rendered
    const prompt = renderer.root.findByProps({ 'data-testid': 'chat-scope-prompt' });
    expect(prompt.children).toContain(
      '当前会话尚未关联知识库项目，请在右侧勾选至少一个项目以开始对话。',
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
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

    // While streaming, verify scope checkbox constraints in ContextRail
    const p1Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-1' });
    expect(p1Checkbox).toBeDefined();
    expect(p1Checkbox.props.checked).toBe(true);
    // Already-checked project is disabled during streaming
    expect(p1Checkbox.props.disabled).toBe(true);
    // Exact Chinese tooltip requirement
    expect(p1Checkbox.props.title).toBe('回答生成中，无法移除知识范围');

    // Attempting to uncheck is blocked
    sendMock.mockClear();
    await act(async () => {
      p1Checkbox.props.onChange({ target: { checked: false }, preventDefault: vi.fn() });
    });
    expect(sendMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'UPDATE_CONVERSATION',
      }),
    );

    // Unchecked project p-2 can still be checked during streaming to expand scope
    const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
    expect(p2Checkbox).toBeDefined();
    expect(p2Checkbox.props.checked).toBe(false);
    expect(p2Checkbox.props.disabled).toBe(false);

    // Invoke unchecked project checkbox
    await act(async () => {
      p2Checkbox.props.onChange({ target: { checked: true } });
    });

    // Assert exact additive UPDATE_CONVERSATION payload (scope enlargement)
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'UPDATE_CONVERSATION',
        conversationId: 'c-1',
        patch: { projectIds: ['p-1', 'p-2'] },
      }),
    );

    // Assert stream remains active and unrevoked
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-stop-btn' }).length).toBe(1);

    // Stream can continue receiving deltas
    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '第二段继续流式。',
        sessionId: 'c-1',
        turnId: sendCmd.turnId,
      });
    });
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })
        .some((b) => b.findAll((n) => n.children.some((c: any) => typeof c === 'string' && c.includes('第二段继续流式。'))).length > 0),
    ).toBe(true);

    // Now test external turn-revoked server termination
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
        .some((b) => b.findAll((n) => n.children.some((c: any) => typeof c === 'string' && c.includes('首段回答内容。'))).length > 0),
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

  it('scope update failure: UPDATE_CONVERSATION returning null/rejecting leaves scope unchanged and shows rail error', async () => {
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
    await act(async () => {
      c1Btn.props.onClick();
    });

    // In ContextRail, find checkbox for p-2
    const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
    expect(p2Checkbox).toBeDefined();

    // Click to add p-2
    await act(async () => {
      p2Checkbox.props.onChange({ target: { checked: true } });
    });

    // Rail displays error
    expect(renderer.root.findAll((n) => n.children?.includes('网络更新失败')).length).toBeGreaterThan(0);

    // Detail scope remains unchanged: only p-1 is associated
    const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
    expect(detail.findAll((n) => n.children.includes('全栈架构演进')).length).toBeGreaterThan(0);
    expect(detail.findAll((n) => n.children.includes('大语言模型实战')).length).toBe(0);
  });

  it('pending scope update then conversation switch: stale completion does not alter C2 rail or detail', async () => {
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
    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
    await act(async () => {
      c1Btn.props.onClick();
    });

    // Start scope mutation on C1 (now pending on updateDeferred)
    const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
    await act(async () => {
      p2Checkbox.props.onChange({ target: { checked: true } });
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

    const allConvSections = renderer.root.findAllByProps({ 'data-testid': 'nav-conversations-section' });
    const p1ConvSection = allConvSections.find((sec) =>
      sec.findAllByType('button').some((btn) => btn.props['data-testid'] === 'conversation-nav-item-c-1'),
    )!;
    expect(p1ConvSection).toBeDefined();

    const getConvCount = () =>
      p1ConvSection
        .findAllByType('button')
        .filter((btn) => btn.props['data-testid']?.startsWith('conversation-nav-item-')).length;

    const initialConvCount = getConvCount();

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

    const finalConvCount = getConvCount();
    expect(finalConvCount).toBe(initialConvCount);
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

  it('source loader: unmount during pending source request ensures resolved stale completion cannot update or render guarded state paths', async () => {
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

    // Unmount while source request is pending
    act(() => {
      renderer.unmount();
    });

    // Verify unmount succeeded and tree is detached
    expect(renderer.toJSON()).toBeNull();
    expect(() => renderer.root).toThrow();

    // Settle promise post-unmount with resolved sources
    await act(async () => {
      pendingSources.resolve(mockSourcesP1);
    });

    // Assert stale completion cannot update or render
    expect(renderer.toJSON()).toBeNull();
    expect(() => renderer.root).toThrow();

    // Assert no unhandled React state update warnings or errors were emitted
    const reactWarnings = consoleErrorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((msg) => msg.includes('unmounted') || msg.includes('React state update'));
    expect(reactWarnings).toHaveLength(0);
    expect(consoleErrorSpy).not.toHaveBeenCalled();

    consoleErrorSpy.mockRestore();
  });

  it('source loader: unmount during pending source request ensures rejected stale completion cannot update or render guarded state paths', async () => {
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

    // Unmount while source request is pending
    act(() => {
      renderer.unmount();
    });

    // Verify unmount succeeded and tree is detached
    expect(renderer.toJSON()).toBeNull();
    expect(() => renderer.root).toThrow();

    // Settle promise post-unmount with rejection
    await act(async () => {
      pendingSources.reject(new Error('Network failure loading sources'));
    });

    // Assert stale completion cannot update or render guarded state paths
    expect(renderer.toJSON()).toBeNull();
    expect(() => renderer.root).toThrow();

    const reactWarnings = consoleErrorSpy.mock.calls
      .map((c) => String(c[0]))
      .filter((msg) => msg.includes('unmounted') || msg.includes('React state update'));
    expect(reactWarnings).toHaveLength(0);
    expect(consoleErrorSpy).not.toHaveBeenCalled();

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

  /* ------------------------------------------------ P5C: Shared Message Rendering & Interaction */

  it('P5C: workspace renders markdown, toggles reasoning, shows pending/waiting, and confirm tool calls answerConfirm', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const c1Btn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
    await act(async () => {
      c1Btn.props.onClick();
    });

    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    act(() => {
      textarea.props.onChange({ target: { value: '详细解释微服务架构设计' } });
    });

    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    await act(async () => {
      sendBtn.props.onClick();
    });

    const port = ports[ports.length - 1]!;
    expect(port).toBeDefined();

    const sendCommands = port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .filter((c) => c?.type === 'send');
    expect(sendCommands).toHaveLength(1);
    const cmd = sendCommands[0]!;

    // 1. Pending / waiting state: when assistant message is pending with no text/reasoning/tools
    const assistantBubbles = renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' });
    const lastAssistant = assistantBubbles[assistantBubbles.length - 1]!;
    const waitingIndicator = lastAssistant.findAllByProps({ 'data-testid': 'waiting-indicator' });
    expect(waitingIndicator).toHaveLength(1);
    expect(waitingIndicator[0]!.findAll((n) => n.children?.includes('正在思考…')).length).toBeGreaterThan(0);

    // 2. Reasoning delta
    await act(async () => {
      port.emitMessage({
        type: 'reasoning',
        text: '第一步：分析分布式拆分原则；第二步：定义服务契约。',
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
    });

    // Reasoning is visible; answering is false because text is still empty, so reasoning block is open
    expect(lastAssistant.findAllByProps({ 'data-testid': 'reasoning-block' })).toHaveLength(1);
    expect(lastAssistant.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(1);
    expect(
      lastAssistant.findByProps({ 'data-testid': 'reasoning-body' }).children,
    ).toContain('第一步：分析分布式拆分原则；第二步：定义服务契约。');

    // 3. Text delta with Markdown formatting
    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '### 核心设计原则\n\n- **高内聚低耦合**：每个服务独立自治\n- *容错机制*：降级与熔断',
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
    });

    // Markdown elements should be rendered (not plain string)
    const strongNodes = lastAssistant.findAll((n) => n.type === 'strong');
    expect(strongNodes.length).toBeGreaterThan(0);
    expect(strongNodes.some((n) => n.children?.includes('高内聚低耦合'))).toBe(true);

    const h3Nodes = lastAssistant.findAll((n) => n.type === 'h3');
    expect(h3Nodes.length).toBeGreaterThan(0);
    expect(h3Nodes.some((n) => n.children?.includes('核心设计原则'))).toBe(true);

    // Reasoning toggle: now that text is answering, by default reasoning is collapsed
    expect(lastAssistant.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(0);
    const reasoningToggle = lastAssistant.findByProps({ 'data-testid': 'reasoning-toggle' });

    // Click toggle to expand
    act(() => {
      reasoningToggle.props.onClick();
    });
    expect(lastAssistant.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(1);

    // Click toggle to collapse
    act(() => {
      reasoningToggle.props.onClick();
    });
    expect(lastAssistant.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(0);

    // 4. Tool call with confirm
    await act(async () => {
      port.emitMessage({
        type: 'tool-start',
        id: 'tool-confirm-123',
        name: 'save_architecture_spec',
        args: JSON.stringify({ specName: 'microservices.v1' }),
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
      port.emitMessage({
        type: 'tool-confirm',
        id: 'tool-confirm-123',
        name: 'save_architecture_spec',
        args: JSON.stringify({ specName: 'microservices.v1' }),
        display: '保存架构规范',
        write: true,
        sessionId: 'c-1',
        turnId: cmd.turnId,
      });
    });

    const toolStep = lastAssistant.findByProps({ 'data-testid': 'tool-step' });
    expect(toolStep).toBeDefined();
    expect(toolStep.findAll((n) => n.children?.includes('保存架构规范')).length).toBeGreaterThan(0);
    const allowBtn = lastAssistant.findByProps({ 'data-testid': 'tool-confirm-allow' });

    // Click confirm "允许" button
    await act(async () => {
      allowBtn.props.onClick();
    });

    // Verify answerConfirm dispatched confirm message to port
    const confirmCommands = port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .filter((c) => c?.type === 'confirm');
    expect(confirmCommands).toHaveLength(1);
    expect(confirmCommands[0]).toMatchObject({
      type: 'confirm',
      id: 'tool-confirm-123',
      ok: true,
      sessionId: 'c-1',
    });
  });

  it('P5C: workspace renders trusted references loaded from history AND real-time reference events', async () => {
    const historicalRef: MessageReference = {
      id: 'ref-hist-1',
      sourceId: 'source:video:youtube:vid-1',
      kind: 'video',
      title: '分布式系统核心论述',
      url: 'https://www.youtube.com/watch?v=vid-1',
      fromMs: 40000,
      toMs: 85000,
    };

    mockConversations.unshift({
      id: 'c-with-refs',
      title: '架构引用专项会话',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: ['p-1'],
      status: 'active',
      createdAt: 60000,
      updatedAt: 60000,
    });

    mockConversationMessages['c-with-refs'] = [
      {
        id: 'm-ref-u',
        conversationId: 'c-with-refs',
        turnId: 't-ref-1',
        role: 'user',
        content: '查阅历史参考资料',
        createdAt: 60100,
        status: 'complete',
      },
      {
        id: 'm-ref-a',
        conversationId: 'c-with-refs',
        turnId: 't-ref-1',
        role: 'assistant',
        content: '根据先前的讨论，架构方案如下：',
        references: [historicalRef],
        createdAt: 60200,
        status: 'complete',
      },
    ];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select c-with-refs
    const convBtn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-with-refs' })[0]!;
    await act(async () => {
      convBtn.props.onClick();
    });

    // 1. Verify trusted reference from history is rendered
    const refSections = renderer.root.findAllByProps({ 'data-testid': 'reference-section' });
    expect(refSections).toHaveLength(1);
    const histRefLink = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
    expect(histRefLink.props.title).toBe('分布式系统核心论述');
    expect(histRefLink.props.href).toBe('https://www.youtube.com/watch?v=vid-1');

    // 2. Real-time reference event during live conversation
    const textarea = renderer.root.findByProps({ 'data-testid': 'workspace-chat-textarea' });
    act(() => {
      textarea.props.onChange({ target: { value: '继续查找实时参考' } });
    });
    const sendBtn = renderer.root.findByProps({ 'data-testid': 'chat-send-btn' });
    await act(async () => {
      sendBtn.props.onClick();
    });

    const port = ports[ports.length - 1]!;
    const sendCmd = (port.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .filter((c) => c?.type === 'send')).pop()!;

    const liveRef: MessageReference = {
      id: 'ref-live-99',
      sourceId: 'source:video:bilibili:BV1xx',
      kind: 'video',
      title: '实战视频解析教程',
      url: 'https://www.bilibili.com/video/BV1xx',
      fromMs: 100000,
      toMs: 145000,
    };

    // Emit live references event
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [liveRef],
        sessionId: 'c-with-refs',
        turnId: sendCmd.turnId,
      });
    });

    // Now two reference sections exist (historical assistant + live assistant)
    const updatedRefSections = renderer.root.findAllByProps({ 'data-testid': 'reference-section' });
    expect(updatedRefSections).toHaveLength(2);

    const liveAssistantBubble = renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })[1]!;
    const liveLink = liveAssistantBubble.findByProps({ 'data-testid': 'reference-title-link' });
    expect(liveLink.props.title).toBe('实战视频解析教程');
    expect(liveLink.props.href).toBe('https://www.bilibili.com/video/BV1xx');
  });

  it('P5C: workspace citation title and timestamp click open source URL, no seek behavior', async () => {
    const tabsCreate = vi.fn();
    (chrome.tabs as any).create = tabsCreate;

    const testRef: MessageReference = {
      id: 'ref-click-test',
      sourceId: 'source:video:youtube:vid-1',
      kind: 'video',
      title: '高可用系统演进全解',
      url: 'https://www.youtube.com/watch?v=vid-1',
      fromMs: 30000,
      toMs: 60000,
    };

    mockConversations.unshift({
      id: 'c-click-test',
      title: '链接点击测试会话',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: ['p-1'],
      status: 'active',
      createdAt: 70000,
      updatedAt: 70000,
    });

    mockConversationMessages['c-click-test'] = [
      {
        id: 'm-click-u',
        conversationId: 'c-click-test',
        turnId: 't-c-1',
        role: 'user',
        content: '点击测试问题',
        createdAt: 70100,
        status: 'complete',
      },
      {
        id: 'm-click-a',
        conversationId: 'c-click-test',
        turnId: 't-c-1',
        role: 'assistant',
        content: '参考资料已列出',
        references: [testRef],
        createdAt: 70200,
        status: 'complete',
      },
    ];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const convBtn = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-click-test' })[0]!;
    await act(async () => {
      convBtn.props.onClick();
    });

    // 1. Click title link opens source URL
    const titleLink = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
    expect(titleLink.props.href).toBe('https://www.youtube.com/watch?v=vid-1');

    act(() => {
      titleLink.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(tabsCreate).toHaveBeenCalledTimes(1);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.youtube.com/watch?v=vid-1' });

    tabsCreate.mockClear();

    // 2. Click timestamp chip also opens source URL (no seek)
    const timeChip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
    expect(timeChip).toBeDefined();

    act(() => {
      timeChip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(tabsCreate).toHaveBeenCalledTimes(1);
    expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://www.youtube.com/watch?v=vid-1' });

    // Workspace has no video or seek mechanism; port commands contain no seek commands
    const port = ports[ports.length - 1]!;
    const postCalls = port.postMessage.mock.calls.map(([c]) => (c as any)?.type);
    expect(postCalls.includes('seek')).toBe(false);
  });

  describe('useHashRoute integration in Workspace', () => {
    it('parses initial location.hash into project or conversation route and sets detail view', async () => {
      // 1. Project initial hash
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      // Allow async initial effects / fetch to settle
      await act(async () => {
        await Promise.resolve();
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);
      const p1Item = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
      expect(p1Item.props['data-selected'] || p1Item.props['aria-current']).toBeTruthy();

      // 2. Conversation initial hash
      window.location.hash = '#/c/c-1';
      await act(async () => {
        renderer = create(<Workspace />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);
      const c1Items = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' });
      expect(c1Items.length).toBeGreaterThanOrEqual(1);
      for (const item of c1Items) {
        expect(item.props.className).toContain('bg-blue-50');
      }
    });

    it('renders home view for home route, and falls back safely for source and search routes without crashing', async () => {
      // Home route
      window.location.hash = '#/';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);

      // Source route (Phase 3 renders Reading mode when valid, or project draft when stale)
      window.location.hash = `#/p/p-1/s/${encodeURIComponent('source:video:youtube:vid-1')}`;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'reading-mode-root' }).length).toBe(1);

      // Stale source route falls back safely to project draft #/p/p-1
      window.location.hash = '#/p/p-1/s/s-nonexistent';
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);

      // Search route
      window.location.hash = '#/search?q=test';
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'empty-detail-placeholder' }).length).toBe(1);
    });

    it('clicking nav items updates location.hash to #/p/{id} and #/c/{id}', async () => {
      window.location.hash = '#/';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Click project p-2
      const p2Item = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-2' });
      await act(async () => {
        p2Item.props.onClick();
      });
      expect(window.location.hash).toBe('#/p/p-2');
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);

      // Click conversation c-1
      const c1Item = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!;
      await act(async () => {
        c1Item.props.onClick();
      });
      expect(window.location.hash).toBe('#/c/c-1');
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);
    });

    it('responds to external hashchange (e.g. browser back/forward) by restoring view', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);

      // Simulate browser back: hash changes to #/c/c-1
      await act(async () => {
        window.location.hash = '#/c/c-1';
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);

      // Simulate browser back to root #/
      await act(async () => {
        window.location.hash = '#/';
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
    });

    it('replaces hash with #/ when active project is deleted or stale', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);

      // Delete project p-1
      const deleteBtn = renderer.root.findByProps({ 'data-testid': 'delete-project-btn' });
      await act(async () => {
        deleteBtn.props.onClick();
      });
      const confirmBtn = renderer.root.findByProps({ 'data-testid': 'delete-project-btn-confirm-btn' });
      await act(async () => {
        await confirmBtn.props.onClick();
      });

      expect(window.location.hash).toBe('#/');
      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
    });

    it('replaces hash with #/ when active conversation is deleted or stale', async () => {
      window.location.hash = '#/c/c-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);

      // Delete conversation c-1
      const deleteBtn = renderer.root.findByProps({ 'data-testid': 'delete-conversation-btn' });
      await act(async () => {
        deleteBtn.props.onClick();
      });
      const confirmBtn = renderer.root.findByProps({ 'data-testid': 'delete-conversation-btn-confirm-btn' });
      await act(async () => {
        await confirmBtn.props.onClick();
      });

      expect(window.location.hash).toBe('#/');
      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
    });

    it('navigating to conversation automatically invokes conversations.select to keep activeId in sync', async () => {
      window.location.hash = '#/c/c-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Switch hash to c-2 via hashchange
      await act(async () => {
        window.location.hash = '#/c/c-2';
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);
      const c2Detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
      expect(c2Detail.findByType('h2').children).toContain('视频字幕分析');
    });

    it('creating project updates location.hash to #/p/{id}', async () => {
      window.location.hash = '#/';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const openCreateBtn = renderer.root.findByProps({ 'data-testid': 'open-create-project-btn' });
      await act(async () => {
        openCreateBtn.props.onClick();
      });

      const nameInput = renderer.root.findByProps({ 'data-testid': 'create-project-form-name' });
      const form = renderer.root.findByProps({ 'data-testid': 'create-project-form' });
      await act(async () => {
        nameInput.props.onChange({ target: { value: '新建路由项目' } });
      });
      await act(async () => {
        await form.props.onSubmit({ preventDefault: () => {} });
      });

      expect(window.location.hash).toMatch(/^#\/p\/p-created-/);
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);
    });

    it('preserves project and conversation hash when initial GET_* rejects, and avoids premature fallback while pending', async () => {
      let rejectProjects!: (err: unknown) => void;
      const projectsPromise = new Promise<Project[]>((_, rej) => {
        rejectProjects = rej;
      });

      let rejectConversations!: (err: unknown) => void;
      const convsPromise = new Promise<Conversation[]>((_, rej) => {
        rejectConversations = rej;
      });

      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        switch (message.type) {
          case 'GET_SETTINGS':
            return { theme: 'light' };
          case 'GET_PROJECTS':
            return projectsPromise;
          case 'GET_CONVERSATIONS':
            return convsPromise;
          default:
            return null;
        }
      });

      // 1. Initial project hash
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Pending state: hash unchanged
      expect(window.location.hash).toBe('#/p/p-1');

      // Rejection: hash MUST still be preserved (NOT replaced to #/)
      await act(async () => {
        rejectProjects(new Error('Network error loading projects'));
      });
      expect(window.location.hash).toBe('#/p/p-1');

      // 2. Initial conversation hash
      window.location.hash = '#/c/c-1';
      let convRenderer!: ReactTestRenderer;
      await act(async () => {
        convRenderer = create(<Workspace />);
      });

      expect(window.location.hash).toBe('#/c/c-1');

      await act(async () => {
        rejectConversations(new Error('Network error loading conversations'));
      });
      expect(window.location.hash).toBe('#/c/c-1');
    });

    it('recovers project/conversation detail when subsequent retry succeeds with target in same mount cycle', async () => {
      let failProjects = true;
      let failConversations = true;

      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        switch (message.type) {
          case 'GET_SETTINGS':
            return { theme: 'light' };
          case 'GET_PROJECTS':
            if (failProjects) throw new Error('Initial project fetch failed');
            return [{ id: 'p-1', name: '恢复的项目', createdAt: 1, updatedAt: 1 }];
          case 'GET_CONVERSATIONS':
            if (failConversations) throw new Error('Initial conv fetch failed');
            return [{
              id: 'c-1',
              title: '恢复的会话',
              scope: 'global',
              video: null,
              videoKey: null,
              projectIds: [],
              status: 'active',
              createdAt: 1,
              updatedAt: 1,
            }];
          case 'GET_PROJECT_SOURCES':
            return [];
          case 'GET_CONVERSATION_MESSAGES':
            return [];
          default:
            return null;
        }
      });

      // Project flow: initial failure retains hash
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(window.location.hash).toBe('#/p/p-1');
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(0);

      // Subsequent successful refresh in same mount restores detail
      failProjects = false;
      const refreshProjectBtn = renderer.root.findByProps({ 'aria-label': '刷新项目列表' });
      await act(async () => {
        refreshProjectBtn.props.onClick();
      });
      expect(window.location.hash).toBe('#/p/p-1');
      expect(renderer.root.findAllByProps({ 'data-testid': 'project-detail' }).length).toBe(1);

      // Conversation flow: initial failure retains hash
      window.location.hash = '#/c/c-1';
      let convRenderer!: ReactTestRenderer;
      await act(async () => {
        convRenderer = create(<Workspace />);
      });
      expect(window.location.hash).toBe('#/c/c-1');
      expect(convRenderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(0);

      // Subsequent successful refresh in same mount restores detail
      failConversations = false;
      const refreshConvBtn = convRenderer.root.findByProps({ 'aria-label': '刷新会话列表' });
      await act(async () => {
        refreshConvBtn.props.onClick();
      });
      expect(window.location.hash).toBe('#/c/c-1');
      expect(convRenderer.root.findAllByProps({ 'data-testid': 'conversation-detail' }).length).toBe(1);
    });

    it('falls back to #/ when initial or subsequent successful load returns an empty list or missing target', async () => {
      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        switch (message.type) {
          case 'GET_SETTINGS':
            return { theme: 'light' };
          case 'GET_PROJECTS':
            return [];
          case 'GET_CONVERSATIONS':
            return [];
          default:
            return null;
        }
      });

      // Project: successful empty list falls back to #/
      window.location.hash = '#/p/non-existent-p';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(window.location.hash).toBe('#/');
      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);

      // Conversation: successful empty list falls back to #/
      window.location.hash = '#/c/non-existent-c';
      let convRenderer!: ReactTestRenderer;
      await act(async () => {
        convRenderer = create(<Workspace />);
      });
      expect(window.location.hash).toBe('#/');
      expect(convRenderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
    });

    it('verifies no duplicate initial GET_PROJECTS or GET_CONVERSATIONS IPC on Workspace mount', async () => {
      window.location.hash = '#/';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const getProjectsCalls = sendMock.mock.calls.filter(([msg]) => msg.type === 'GET_PROJECTS');
      const getConvsCalls = sendMock.mock.calls.filter(([msg]) => msg.type === 'GET_CONVERSATIONS');

      // Exactly one initial fetch for projects and conversations on mount
      expect(getProjectsCalls.length).toBe(1);
      expect(getConvsCalls.length).toBe(1);
    });

    it('Phase 2 persistent 3-column shell classes: nav is w-[240px] min-w-[240px] shrink-0, main has flex-1 min-w-0 min-h-0 flex-col overflow-hidden, and rail is w-80', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const navAside = renderer.root.findAllByType('aside').find((a) => a.props['data-testid'] !== 'context-rail');
      expect(navAside).toBeDefined();
      expect(navAside!.props.className).toContain('w-[240px]');
      expect(navAside!.props.className).toContain('min-w-[240px]');
      expect(navAside!.props.className).toContain('shrink-0');

      const mainCenter = renderer.root.findByProps({ 'data-testid': 'workspace-detail-pane' });
      expect(mainCenter.props.className).toContain('flex-1');
      expect(mainCenter.props.className).toContain('min-w-0');
      expect(mainCenter.props.className).toContain('min-h-0');
      expect(mainCenter.props.className).toContain('flex-col');
      expect(mainCenter.props.className).toContain('overflow-hidden');

      const rail = renderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(rail.props.className).toContain('w-80');
    });

    it('Project draft does not create an independent scroll container', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const draftRoot = renderer.root.findByProps({ 'data-testid': 'project-detail' });
      expect(draftRoot.props.className).toContain('overflow-hidden');
      expect(draftRoot.props.className).not.toContain('overflow-y-auto');

      const innerCard = draftRoot.props.children;
      expect(innerCard.props.className).not.toContain('overflow-y-auto');
    });

    it('prevent source/project mismatch: out-of-order source requests never overwrite newer project focus', async () => {
      const p1Gate = deferred<Source[]>();
      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        if (message.type === 'GET_SETTINGS') return { theme: 'light' };
        if (message.type === 'GET_PROJECTS') return mockProjects;
        if (message.type === 'GET_CONVERSATIONS') return mockConversations;
        if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
        if (message.type === 'GET_PROJECT_SOURCES') {
          if (message.projectId === 'p-1') {
            return p1Gate.promise;
          }
          if (message.projectId === 'p-2') {
            return [
              {
                id: 'src-p2',
                type: 'video',
                canonicalKey: 'video:bilibili:BV2',
                title: 'P2 Source',
                url: 'https://bilibili.com/video/BV2',
                createdAt: 2000,
                updatedAt: 3000,
              },
            ];
          }
        }
        return null;
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Select P1 (its source request is held by p1Gate)
      const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
      await act(async () => {
        p1Btn.props.onClick();
      });

      // While P1 is in-flight, switch to P2
      const p2Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-2' });
      await act(async () => {
        p2Btn.props.onClick();
      });

      // P2 should show its own source
      expect(renderer.root.findAllByProps({ 'data-testid': 'source-item-src-p2' })).toHaveLength(1);

      // Now resolve P1's delayed response
      await act(async () => {
        p1Gate.resolve([
          {
            id: 'src-stale-p1',
            type: 'video',
            canonicalKey: 'video:bilibili:BV1stale',
            title: 'Stale P1 Source',
            url: 'https://bilibili.com/video/BV1stale',
            createdAt: 1000,
            updatedAt: 2000,
          },
        ]);
      });

      // P1's stale source must NOT appear or overwrite P2's sources!
      expect(renderer.root.findAllByProps({ 'data-testid': 'source-item-src-stale-p1' })).toHaveLength(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'source-item-src-p2' })).toHaveLength(1);
    });

    it('selected source identity resets when switching project focus so shared ID cannot falsely highlight', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Select P1
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' }).props.onClick();
      });

      // Click on source in P1 to enter reading mode
      const s1 = renderer.root.findByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' });
      await act(async () => {
        s1.props.onClick();
      });
      // In reading mode, right rail auto-collapses; manually expand to inspect the source list in rail
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.onClick();
      });
      const s1Expanded = renderer.root.findByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' });
      expect(s1Expanded.props.className).toContain('border-blue-400');

      // Switch to P2
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-2' }).props.onClick();
      });

      // Under P2, no source row is highlighted with border-blue-400
      const p2Sources = renderer.root.findAll((n) => n.props['data-testid']?.startsWith('source-item-'));
      for (const s of p2Sources) {
        expect(s.props.className).not.toContain('border-blue-400');
      }
    });

    it('duplicate same-conversation scope click while in-flight is blocked and does not bump operation token or trigger second update', async () => {
      const updateDeferred = deferred<Conversation>();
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

      await act(async () => {
        renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!.props.onClick();
      });

      const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });

      // First click dispatches
      await act(async () => {
        p2Checkbox.props.onChange({ target: { checked: true } });
      });

      const updateCallsBefore = sendMock.mock.calls.filter(([m]) => m.type === 'UPDATE_CONVERSATION');
      expect(updateCallsBefore.length).toBe(1);

      // Second duplicate click while still in-flight is ignored
      await act(async () => {
        p2Checkbox.props.onChange({ target: { checked: true } });
      });

      const updateCallsAfter = sendMock.mock.calls.filter(([m]) => m.type === 'UPDATE_CONVERSATION');
      expect(updateCallsAfter.length).toBe(1);

      // Resolve update successfully
      await act(async () => {
        updateDeferred.resolve({
          ...mockConversations[0]!,
          projectIds: ['p-1', 'p-2'],
        });
      });

      const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
      expect(detail.findAll((n) => n.children.includes('大语言模型实战')).length).toBeGreaterThan(0);
    });

    it('switch conversation from A to B allows B to mutate immediately while A is pending; late A completion is safely inert', async () => {
      const aDeferred = deferred<Conversation | null>();
      const bDeferred = deferred<Conversation | null>();

      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        if (message.type === 'GET_SETTINGS') return { theme: 'light' };
        if (message.type === 'GET_PROJECTS') return mockProjects;
        if (message.type === 'GET_CONVERSATIONS') return mockConversations;
        if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
        if (message.type === 'UPDATE_CONVERSATION') {
          if (message.conversationId === 'c-1') return aDeferred.promise;
          if (message.conversationId === 'c-2') return bDeferred.promise;
        }
        return null;
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // 1. Select C1 and start mutation (held by aDeferred)
      await act(async () => {
        renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!.props.onClick();
      });

      await act(async () => {
        renderer.root
          .findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' })
          .props.onChange({ target: { checked: true } });
      });

      // 2. Switch to C2 immediately
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-2' }).props.onClick();
      });

      // 3. C2 can mutate immediately despite A being unresolved!
      await act(async () => {
        renderer.root
          .findByProps({ 'data-testid': 'context-rail-project-checkbox-p-1' })
          .props.onChange({ target: { checked: true } });
      });

      const updateCalls = sendMock.mock.calls.filter(([m]) => m.type === 'UPDATE_CONVERSATION');
      expect(updateCalls.some(([m]) => m.conversationId === 'c-2')).toBe(true);

      // 4. Resolve A with failure or late result
      await act(async () => {
        aDeferred.reject(new Error('A failed late'));
      });

      // Late A rejection must be safely inert and NOT show on C2!
      expect(renderer.root.findAllByProps({ 'data-testid': 'scope-action-error' })).toHaveLength(0);

      // 5. Resolve B successfully
      await act(async () => {
        bDeferred.resolve({
          ...mockConversations[1]!,
          projectIds: ['p-2', 'p-1'],
        });
      });

      const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
      expect(detail.findAll((n) => n.children.includes('全栈架构演进')).length).toBeGreaterThan(0);
    });

    it('scope update returns null: displays scopeActionError alert rather than silently succeeding', async () => {
      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        if (message.type === 'GET_SETTINGS') return { theme: 'light' };
        if (message.type === 'GET_PROJECTS') return mockProjects;
        if (message.type === 'GET_CONVERSATIONS') return mockConversations;
        if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
        if (message.type === 'UPDATE_CONVERSATION') {
          // Backend returns null/failure without throwing
          return null;
        }
        return null;
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      await act(async () => {
        renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-1' })[0]!.props.onClick();
      });

      const p2Checkbox = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
      await act(async () => {
        p2Checkbox.props.onChange({ target: { checked: true } });
      });

      // Must display scopeActionError alert rather than silently succeeding!
      const alert = renderer.root.findByProps({ 'data-testid': 'scope-action-error' });
      expect(alert).toBeDefined();
      expect(alert.findByType('span').children).toContain('更新知识范围失败，未返回有效会话记录');
    });
  });
});
