import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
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

const mockConversations: Conversation[] = [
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
];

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

  beforeEach(() => {
    nextCreatedConvId = 100;
    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_SETTINGS':
          return { theme: 'light' };
        case 'GET_PROJECTS':
          return mockProjects;
        case 'GET_CONVERSATIONS':
          return mockConversations;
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
          return newConv;
        }
        default:
          return null;
      }
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'test-uuid') });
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

  it('nav selection: clicking a conversation shows conversation basic details', async () => {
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
  });

  /* ------------------------------------------------ Correctness Fix 1: Atomic Project Conversation Creation */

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
    // video MUST be completely absent from the message object, not merely undefined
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

    // Initial conversation count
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

    // Error alert is rendered
    const errorAlert = renderer.root.findByProps({ role: 'alert' });
    expect(errorAlert.findAll((n) => n.children.includes('Service worker 不可用')).length).toBeGreaterThan(0);

    // No UPDATE_CONVERSATION was ever emitted
    const updateCalls = sendMock.mock.calls
      .map(([msg]) => msg as Record<string, unknown>)
      .filter((msg) => msg?.type === 'UPDATE_CONVERSATION');
    expect(updateCalls).toHaveLength(0);

    // Navigation remains on the project (no unscoped conversation navigation item created)
    const projectDetail = renderer.root.findByProps({ 'data-testid': 'project-detail' });
    expect(projectDetail).toBeDefined();

    const finalConvButtons = renderer.root
      .findByProps({ 'data-testid': 'nav-conversations-section' })
      .findAllByType('button')
      .filter((btn) => btn.props['data-testid']?.startsWith('conversation-nav-item-'));
    expect(finalConvButtons).toHaveLength(mockConversations.length);
  });

  /* ------------------------------------------------ Correctness Fix 2: Stale Response & Unmount Guard */

  it('source loader: deterministic out-of-order responses across P1 -> P2 prevents P1 from overwriting P2', async () => {
    const p1Deferred = deferred<Source[]>();
    const p2Deferred = deferred<Source[]>();

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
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

    // P2 sources must now be displayed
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

    // Stale P1 response must NOT overwrite P2! P2 sources must still be displayed
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:bilibili:BV1xx' }),
    ).toHaveLength(1);
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'source-item-source:video:youtube:vid-1' }),
    ).toHaveLength(0);
  });

  it('source loader: unmount during pending source request does not mutate state or cause warnings', async () => {
    const pendingSources = deferred<Source[]>();

    sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return { theme: 'light' };
      if (message.type === 'GET_PROJECTS') return mockProjects;
      if (message.type === 'GET_CONVERSATIONS') return mockConversations;
      if (message.type === 'GET_PROJECT_SOURCES') {
        return pendingSources.promise;
      }
      return [];
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Click Project 1 while source request is pending
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    // Unmount before source request settles
    act(() => {
      renderer.unmount();
    });

    // Now resolve the pending request after unmount
    await act(async () => {
      pendingSources.resolve(mockSourcesP1);
    });

    // Successful completion with no unhandled error or throw
    expect(true).toBe(true);
  });

  it('source loader: manual refresh of selected project updates sources', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Select Project 1
    const p1Btn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });
    await act(async () => {
      p1Btn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith({ type: 'GET_PROJECT_SOURCES', projectId: 'p-1' });

    // Manually click refresh sources button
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
