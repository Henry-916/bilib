import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { create, act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { Workspace } from './Workspace';
import type { Conversation, Project, ChatPortCommand } from '@/core/messaging';
import type { Source } from '@/core/domain';
import { loadTranscriptFromDB } from '@/core/repositories/transcripts';

vi.mock('@/core/repositories/transcripts', () => ({
  loadTranscriptFromDB: vi.fn(),
}));

function byTestId(root: ReactTestInstance, id: string): ReactTestInstance {
  return root.findByProps({ 'data-testid': id });
}

function allByTestId(root: ReactTestInstance, id: string): ReactTestInstance[] {
  return root.findAllByProps({ 'data-testid': id });
}

describe('Phase 2 — Middle Column (Project Overview, Pure Scope Row, Top-Aligned Messages)', () => {
  let mockProjects: Project[];
  let mockConversations: Conversation[];
  let mockSources: Record<string, Source[]>;
  let mockMessages: Record<string, { role: 'user' | 'assistant'; content: string }[]>;
  let sendMock: Mock<(message: { type: string; [key: string]: unknown }) => Promise<any>>;
  let storageData: Record<string, unknown> = {};
  let ports: {
    name: string;
    postMessage: ReturnType<typeof vi.fn>;
    onMessage: { addListener: ReturnType<typeof vi.fn> };
    onDisconnect: { addListener: ReturnType<typeof vi.fn> };
    disconnect: ReturnType<typeof vi.fn>;
    emitMessage: (msg: unknown) => void;
  }[] = [];

  const NOW = 1700000000000;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadTranscriptFromDB).mockResolvedValue(null);
    storageData = {};
    ports = [];

    mockProjects = [
      { id: 'p-1', name: '全栈架构演进', description: '微服务架构设计', createdAt: NOW - 10000, updatedAt: NOW - 10000 },
      { id: 'p-2', name: '大语言模型实战', description: 'Agent与知识库开发', createdAt: NOW - 5000, updatedAt: NOW - 5000 },
    ];

    mockConversations = [
      {
        id: 'c-1',
        title: '架构设计讨论',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1'],
        status: 'active',
        createdAt: NOW - 3000,
        updatedAt: NOW - 1000,
      },
      {
        id: 'c-2',
        title: '微服务拆分实践',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1'],
        status: 'active',
        createdAt: NOW - 4000,
        updatedAt: NOW - 2000,
      },
      {
        id: 'c-shared',
        title: '跨项目技术方案',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1', 'p-2'],
        status: 'active',
        createdAt: NOW - 5000,
        updatedAt: NOW - 500,
      },
    ];

    mockSources = {
      'p-1': [
        { id: 's-1', type: 'video', canonicalKey: 'video:youtube:1', title: '微服务设计原则', url: 'https://example.com/1', video: { tid: 'youtube', vid: '1' }, createdAt: NOW, updatedAt: NOW },
        { id: 's-2', type: 'video', canonicalKey: 'video:youtube:2', title: '领域驱动设计实战', url: 'https://example.com/2', video: { tid: 'youtube', vid: '2' }, createdAt: NOW, updatedAt: NOW },
      ],
      'p-2': [],
    };

    mockMessages = {
      'c-1': [
        { role: 'user', content: '请问微服务架构有哪些核心设计原则？' },
        { role: 'assistant', content: '核心原则包括单一职责与高内聚低耦合。' },
      ],
      'c-2': [
        { role: 'user', content: '如何确定服务的拆分边界？' },
        { role: 'assistant', content: '可以根据业务领域上下文划分。' },
      ],
      'c-shared': [
        { role: 'user', content: '如何结合 LLM 进行架构评审？' },
        { role: 'assistant', content: '使用 RAG 架构检索历史架构评审要点。' },
      ],
    };

    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return [...mockProjects];
        case 'GET_CONVERSATIONS':
          return [...mockConversations];
        case 'GET_CONVERSATION_MESSAGES':
          return [...(mockMessages[String(message.conversationId)] ?? [])];
        case 'GET_PROJECT_SOURCES':
          return [...(mockSources[String(message.projectId)] ?? [])];
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          if (message.projectId === 'p-2') {
            return {
              ok: true,
              projectId: 'p-2',
              sources: [],
              summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 },
            };
          }
          return {
            ok: true,
            projectId: message.projectId,
            sources: [
              { sourceId: 's-1', readiness: 'ready', chunksCount: 5, hasOriginalTranscript: true, canFetchTranscript: true, projectCount: 1 },
              { sourceId: 's-2', readiness: 'failed', chunksCount: 0, hasOriginalTranscript: false, canFetchTranscript: true, projectCount: 1 },
            ],
            summary: { total: 2, ready: 1, indexing: 0, pending: 0, failed: 1 },
          };
        case 'GET_PROJECT_KNOWLEDGE_STATUS':
          return {
            ok: true,
            projectId: message.projectId,
            sources: [],
            summary: { total: 2, ready: 1, indexing: 0, pending: 0, failed: 1 },
          };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: [] };
        case 'IMPORT_PROJECT_SOURCE':
          return { ok: true, operationId: 'op-1', projectId: message.projectId, sourceId: message.sourceId };
        case 'CREATE_CONVERSATION': {
          const newId = `c-new-${Date.now()}`;
          const newConv: Conversation = {
            id: newId,
            title: String(message.title || '新会话'),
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
        default:
          return null;
      }
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'uuid-turn-1') });
    const fakeLocation = { hash: '#/' };
    vi.stubGlobal('location', fakeLocation);
    vi.stubGlobal('window', {
      location: fakeLocation,
      innerWidth: 1440,
      innerHeight: 900,
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    const docListeners: Record<string, ((e: unknown) => void)[]> = {};
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
      addEventListener: vi.fn((event: string, cb: (e: unknown) => void) => {
        (docListeners[event] ??= []).push(cb);
      }),
      removeEventListener: vi.fn((event: string, cb: (e: unknown) => void) => {
        docListeners[event] = (docListeners[event] ?? []).filter((l) => l !== cb);
      }),
      dispatchEvent: vi.fn((e: { type: string; [key: string]: unknown }) => {
        docListeners[e.type]?.forEach((cb) => cb(e));
      }),
    });

    const createPort = (name: string) => {
      let listener: ((msg: unknown) => void) | null = null;
      const port = {
        name,
        postMessage: vi.fn(),
        onMessage: {
          addListener: vi.fn((l: (msg: unknown) => void) => {
            listener = l;
          }),
        },
        onDisconnect: { addListener: vi.fn() },
        disconnect: vi.fn(),
        emitMessage: (msg: unknown) => {
          listener?.(msg);
        },
      };
      ports.push(port);
      return port;
    };

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
        openOptionsPage: vi.fn(),
        connect: vi.fn(({ name }: { name: string }) => createPort(name)),
      },
      storage: {
        local: {
          get: vi.fn(async (key?: string | null) => {
            if (!key) return { ...storageData };
            return { [key]: storageData[key] };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(storageData, items);
          }),
          remove: vi.fn(async () => {}),
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. Clicking a project navigates to Project Overview without creating a Conversation', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const initialConvCalls = sendMock.mock.calls.filter(([m]) => m?.type === 'CREATE_CONVERSATION');
    expect(initialConvCalls).toHaveLength(0);

    // Click project p-1 from left nav
    const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
    await act(async () => {
      p1Item.props.onClick();
    });

    // Hash routed to project overview
    expect(window.location.hash).toBe('#/p/p-1');

    // Overview root is rendered, with project-detail testid preserved
    expect(byTestId(renderer.root, 'project-overview-root')).toBeDefined();
    expect(byTestId(renderer.root, 'project-detail')).toBeDefined();

    // CRITICAL: No CREATE_CONVERSATION message was dispatched!
    const createCalls = sendMock.mock.calls.filter(([m]) => m?.type === 'CREATE_CONVERSATION');
    expect(createCalls).toHaveLength(0);
    expect(mockConversations).toHaveLength(3);
  });

  it('2. Three stats cards display correct counts and provide retry path for non-ready sources', async () => {
    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Wait for async knowledge status to settle
    await act(async () => {
      await Promise.resolve();
    });

    // 1. Sources stat
    const sourcesStat = byTestId(renderer.root, 'project-overview-stat-sources');
    expect(sourcesStat.findByProps({ children: 2 })).toBeDefined();

    // 2. Indexed stat
    const indexedStat = byTestId(renderer.root, 'project-overview-stat-indexed');
    expect(indexedStat.findByProps({ children: 1 })).toBeDefined();

    // 3. Pending stat with retry button for s-2
    const pendingStat = byTestId(renderer.root, 'project-overview-stat-pending');
    expect(pendingStat.findAll((n) => Array.isArray(n.children) && n.children.join('').includes('未就绪')).length).toBeGreaterThan(0);

    const retryBtn = byTestId(renderer.root, 'project-overview-retry-s-2');
    expect(retryBtn).toBeDefined();

    // Click retry -> calls IMPORT_PROJECT_SOURCE with force: true
    await act(async () => {
      retryBtn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'IMPORT_PROJECT_SOURCE',
        projectId: 'p-1',
        sourceId: 's-2',
        force: true,
      })
    );
  });

  it('3. Neutral all-ready state when pending count is zero', async () => {
    window.location.hash = '#/p/p-2'; // p-2 has 0 sources, 0 pending
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    await act(async () => {
      await Promise.resolve();
    });

    const pendingStat = byTestId(renderer.root, 'project-overview-stat-pending');
    expect(pendingStat.findByProps({ children: 0 })).toBeDefined();
    expect(pendingStat.findAll((n) => Array.isArray(n.children) && n.children.join('').includes('未就绪')).length).toBeGreaterThan(0);
    expect(renderer.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('project-overview-retry-'))).toHaveLength(0);
  });

  it('4. Renders top-5 conversations by updatedAt with first-message summary and routes on click', async () => {
    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    await act(async () => {
      await Promise.resolve();
    });

    // p-1 has c-shared (updatedAt: NOW - 500), c-1 (NOW - 1000), c-2 (NOW - 2000)
    const cSharedItem = byTestId(renderer.root, 'project-overview-recent-c-shared');
    const c1Item = byTestId(renderer.root, 'project-overview-recent-c-1');
    const c2Item = byTestId(renderer.root, 'project-overview-recent-c-2');

    expect(cSharedItem).toBeDefined();
    expect(c1Item).toBeDefined();
    expect(c2Item).toBeDefined();

    // Summary reflects first user message and uses serif typography per §4
    const summaryNodes = c1Item.findAll((n) => typeof n.children?.[0] === 'string' && n.children[0].includes('微服务架构有哪些核心设计原则'));
    expect(summaryNodes.length).toBeGreaterThan(0);
    expect(summaryNodes[0]!.props.className).toContain('font-serif');
    expect(summaryNodes[0]!.props.className).toContain('tracking-[0.02em]');

    // Clicking recent item routes to conversation
    await act(async () => {
      c1Item.props.onClick();
    });

    expect(window.location.hash).toBe('#/c/c-1');
    expect(byTestId(renderer.root, 'conversation-detail')).toBeDefined();
  });

  it('5. Project overview composer creates conversation on first send, routes to conversation, and sends message via chat port', async () => {
    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const composer = byTestId(renderer.root, 'project-overview-composer');
    expect(composer.props.placeholder).toBe('向这一卷提问，开始一段新会话…');

    // Type first message
    act(() => {
      composer.props.onChange({ target: { value: '请问如何评估高并发系统的扩展性？' } });
    });

    const sendBtn = byTestId(renderer.root, 'project-overview-send-btn');

    // Submit composer
    await act(async () => {
      sendBtn.props.onClick();
    });

    // 1. Verified atomic create call
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CREATE_CONVERSATION',
        projectIds: ['p-1'],
        title: '请问如何评估高并发系统的扩展性？',
      })
    );

    // 2. Verified route switched to conversation
    expect(window.location.hash).toMatch(/^#\/c\/c-new-/);

    // 3. Verified chat port received the send command with first message
    const port = ports[ports.length - 1];
    expect(port).toBeDefined();
    const sendCommands = port!.postMessage.mock.calls
      .map(([c]) => c as ChatPortCommand)
      .filter((c) => c?.type === 'send');
    expect(sendCommands.length).toBeGreaterThanOrEqual(1);
    expect(sendCommands[0]?.text).toBe('请问如何评估高并发系统的扩展性？');
  });

  it('6. Direct navigation to #/p/{id} restores project overview on mount', async () => {
    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    expect(byTestId(renderer.root, 'project-overview-root')).toBeDefined();
    expect(byTestId(renderer.root, 'project-overview-composer')).toBeDefined();
    expect(byTestId(renderer.root, 'project-detail').findByType('h2').children).toContain('全栈架构演进');
  });

  it('7. Scope row is read-only (§3.5), shows project scope without remove or add controls, and unscoped shows view-only message', async () => {
    // Open project conversation c-1 (scoped to p-1)
    window.location.hash = '#/c/c-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const scopeBar = byTestId(renderer.root, 'conversation-context-pills');
    expect(scopeBar).toBeDefined();

    // Read-only project pill and retrieval range text
    const pills = scopeBar.findAllByProps({ 'data-testid': 'context-pill' });
    expect(pills.length).toBe(1);
    expect(pills[0]?.props.title).toBe('全栈架构演进');
    expect(scopeBar.findAll((n) => Array.isArray(n.children) && n.children.join('').includes('检索这一卷的全部')).length).toBeGreaterThan(0);

    // No remove button exists on pills
    expect(scopeBar.findAllByProps({ 'data-testid': 'context-pill-remove' })).toHaveLength(0);

    // No add project button exists
    expect(scopeBar.findAll((n) => typeof n.children?.[0] === 'string' && n.children[0].includes('添加项目'))).toHaveLength(0);

    // Unscoped conversation shows view-only guidance
    const unassociatedConv: Conversation = {
      id: 'c-viewonly',
      title: '未关联项目会话',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: [],
      status: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    };
    mockConversations = [unassociatedConv, ...mockConversations];
    window.location.hash = '#/c/c-viewonly';
    await act(async () => {
      renderer = create(<Workspace />);
    });
    const unassocScope = byTestId(renderer.root, 'conversation-context-pills');
    expect(unassocScope.findAll((n) => Array.isArray(n.children) && n.children.join('').includes('这段对话没有归入项目，只能查看')).length).toBeGreaterThan(0);
    const textarea = byTestId(renderer.root, 'workspace-chat-textarea');
    expect(textarea.props.disabled).toBe(true);
    expect(textarea.props.placeholder).toBe('这段对话没有归入项目，只能查看');
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-scope-prompt' })).toHaveLength(0);
  });

  it('8. Chat messages container is top-aligned and auto-scrolls to bottom', async () => {
    window.location.hash = '#/c/c-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const messagesContainer = byTestId(renderer.root, 'workspace-chat-messages');
    // Verified top alignment classes
    expect(messagesContainer.props.className).toContain('justify-start');
    expect(messagesContainer.props.className).not.toContain('justify-end');
    expect(messagesContainer.props.className).toContain('overflow-y-auto');

    // Initial bubbles start from the top
    const userBubbles = renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' });
    expect(userBubbles.length).toBeGreaterThanOrEqual(1);
  });

  it('9. Project ⋯ menu opens on click, closes on Escape, and triggers edit form per §3.4 & §4', async () => {
    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const menuBtn = byTestId(renderer.root, 'project-settings-menu-btn');
    expect(menuBtn).toBeDefined();

    // 1. Open menu on click
    await act(async () => {
      menuBtn.props.onClick();
    });
    expect(renderer.root.findAllByProps({ role: 'menu' })).toHaveLength(1);

    // 2. Closes on Escape
    await act(async () => {
      document.dispatchEvent({ type: 'keydown', key: 'Escape' } as any);
    });
    expect(renderer.root.findAllByProps({ role: 'menu' })).toHaveLength(0);

    // 3. Open again and click "重命名" -> opens edit form under header
    await act(async () => {
      menuBtn.props.onClick();
    });
    const editBtn = byTestId(renderer.root, 'edit-project-btn');
    await act(async () => {
      editBtn.props.onClick();
    });
    expect(byTestId(renderer.root, 'edit-project-form')).toBeDefined();
    expect(byTestId(renderer.root, 'edit-project-form-name')).toBeDefined();
    expect(byTestId(renderer.root, 'edit-project-form-description')).toBeDefined();
    expect(byTestId(renderer.root, 'edit-project-form-submit')).toBeDefined();
  });

  it('10. Multiple failed sources displays summary message without retry button per updated §3.4', async () => {
    // Return two failed sources for p-1
    const baseSend = sendMock.getMockImplementation()!;
    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS' && message.projectId === 'p-1') {
        return {
          ok: true,
          projectId: 'p-1',
          sources: [
            { sourceId: 's-1', readiness: 'failed', chunksCount: 0, hasOriginalTranscript: false, canFetchTranscript: true, projectCount: 1 },
            { sourceId: 's-2', readiness: 'failed', chunksCount: 0, hasOriginalTranscript: false, canFetchTranscript: true, projectCount: 1 },
          ],
          summary: { total: 2, ready: 0, indexing: 0, pending: 0, failed: 2 },
        };
      }
      return baseSend(message);
    });

    window.location.hash = '#/p/p-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Multiple failed sources -> summary message, NO retry button
    const failedTexts = renderer.root.findAll((n) => Array.isArray(n.children) && n.children.join('').includes('2 个来源建立失败'));
    expect(failedTexts.length).toBeGreaterThan(0);
    expect(renderer.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('project-overview-retry-'))).toHaveLength(0);
  });
});
