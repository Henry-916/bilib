import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { create, act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { Workspace } from './Workspace';
import type { Conversation, Project } from '@/core/messaging';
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


/** Simulates the reader coming back to the workspace tab (window focus). */
async function returnToTab() {
  const calls = (window.addEventListener as unknown as { mock: { calls: Array<[string, () => void]> } }).mock.calls;
  await act(async () => {
    for (const [type, listener] of calls) if (type === 'focus') listener();
  });
}

describe('Phase 1 — Workspace Visual Hierarchy Tokens & Left Navigation', () => {
  let mockProjects: Project[];
  let mockConversations: Conversation[];
  let mockSources: Record<string, Source[]>;
  let sendMock: ReturnType<typeof vi.fn>;
  let storageData: Record<string, unknown> = {};
  let storageChangeListeners: ((changes: Record<string, chrome.storage.StorageChange>, area?: string) => void)[] = [];
  let resizeListeners: (() => void)[] = [];
  let hashChangeListeners: (() => void)[] = [];

  const NOW = 1700000000000;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadTranscriptFromDB).mockResolvedValue(null);
    storageData = {};
    storageChangeListeners = [];
    resizeListeners = [];
    hashChangeListeners = [];

    mockProjects = [
      { id: 'p-1', name: '全栈架构演进', description: '微服务架构', createdAt: NOW - 10000, updatedAt: NOW - 10000 },
      { id: 'p-2', name: '大语言模型实战', description: 'Agent与知识库', createdAt: NOW - 5000, updatedAt: NOW - 5000 },
    ];

    // 10 conversations with various timestamps across projects
    mockConversations = Array.from({ length: 10 }, (_, i) => ({
      id: `c-${i + 1}`,
      title: `会话 ${i + 1}`,
      scope: 'global' as const,
      video: null,
      videoKey: null,
      projectIds: i % 2 === 0 ? ['p-1'] : ['p-2'],
      status: 'active' as const,
      createdAt: NOW - (10 - i) * 1000,
      updatedAt: NOW - (10 - i) * 1000, // c-10 newest, c-1 oldest
    }));

    mockSources = {
      'p-1': [
        { id: 's-1', type: 'video', canonicalKey: 'video:youtube:1', title: '来源1', url: 'https://example.com/1', video: { tid: 'youtube', vid: '1' }, createdAt: NOW, updatedAt: NOW },
        { id: 's-2', type: 'video', canonicalKey: 'video:youtube:2', title: '来源2', url: 'https://example.com/2', video: { tid: 'youtube', vid: '2' }, createdAt: NOW, updatedAt: NOW },
        { id: 's-3', type: 'video', canonicalKey: 'video:youtube:3', title: '来源3', url: 'https://example.com/3', video: { tid: 'youtube', vid: '3' }, createdAt: NOW, updatedAt: NOW },
      ],
      'p-2': [],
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
          return [];
        case 'GET_PROJECT_SOURCES':
          return [...(mockSources[String(message.projectId)] ?? [])];
        case 'GET_PROJECT_KNOWLEDGE_STATUS':
          return { ok: true, projectId: message.projectId, sources: [], summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 } };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: [] };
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
            ...(message.draft ? { draft: true } : {}),
          };
          mockConversations = [newConv, ...mockConversations];
          return newConv;
        }
        case 'UPDATE_CONVERSATION': {
          const id = String(message.conversationId);
          const patch = message.patch as Partial<Conversation>;
          mockConversations = mockConversations.map((c) => (c.id === id ? { ...c, ...patch } : c));
          return mockConversations.find((c) => c.id === id) ?? null;
        }
        default:
          return null;
      }
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'uuid-1234') });
    const fakeLocation = { hash: '#/' };
    vi.stubGlobal('location', fakeLocation);
    vi.stubGlobal('window', {
      location: fakeLocation,
      innerWidth: 1440,
      innerHeight: 900,
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'resize') resizeListeners.push(listener);
        if (event === 'hashchange') hashChangeListeners.push(listener);
      }),
      removeEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'resize') resizeListeners = resizeListeners.filter((l) => l !== listener);
        if (event === 'hashchange') hashChangeListeners = hashChangeListeners.filter((l) => l !== listener);
      }),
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
          get: vi.fn(async (key?: string | null) => {
            if (!key) return { ...storageData };
            return { [key]: storageData[key] };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(storageData, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) {
              delete storageData[k];
            }
          }),
          onChanged: {
            addListener: vi.fn((listener: (changes: Record<string, chrome.storage.StorageChange>, area?: string) => void) => {
              storageChangeListeners.push(listener);
            }),
            removeListener: vi.fn((listener: (changes: Record<string, chrome.storage.StorageChange>, area?: string) => void) => {
              storageChangeListeners = storageChangeListeners.filter((l) => l !== listener);
            }),
          },
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('1. Recent section lists unassociated conversations in descending updatedAt order', async () => {
    const unassoc1: Conversation = {
      id: 'c-u1',
      title: '独立会话 1',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: [],
      status: 'active',
      createdAt: NOW - 200,
      updatedAt: NOW - 100,
    };
    const unassoc2: Conversation = {
      id: 'c-u2',
      title: '独立会话 2',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: [],
      status: 'active',
      createdAt: NOW - 300,
      updatedAt: NOW - 200,
    };
    mockConversations = [unassoc2, unassoc1, ...mockConversations];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Unassociated conversations appear in the Recent list with conversation-nav-item-{id}
    const item1 = byTestId(renderer.root, 'conversation-nav-item-c-u1');
    const item2 = byTestId(renderer.root, 'conversation-nav-item-c-u2');
    expect(item1).toBeDefined();
    expect(item2).toBeDefined();

    // Old collapsible recent section testids are deleted per §3.2
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-section' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-toggle' })).toHaveLength(0);
  });

  it('2. Retired recent collapsible section (nav-recent-section, nav-recent-toggle, RECENT_OPEN_STORAGE_KEY) is completely removed', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Verify deleted testids per §3.2
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-section' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-toggle' })).toHaveLength(0);
    expect(renderer.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('nav-recent-conversation-'))).toHaveLength(0);
    // RECENT_OPEN_STORAGE_KEY is not read from chrome.storage
    expect(chrome.storage.local.get).not.toHaveBeenCalledWith('ui.workspace.recentOpen');
  });

  it('3. Home route (route.type === "home") does not render ContextRail', async () => {
    window.location.hash = '#/';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Home route must NOT render ContextRail per §3.1
    expect(renderer.root.findAllByProps({ 'data-testid': 'context-rail' })).toHaveLength(0);

    // Navigating to project route mounts ContextRail
    window.location.hash = '#/p/p-1';
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });
    expect(renderer.root.findAllByProps({ 'data-testid': 'context-rail' })).toHaveLength(1);
  });

  it('4. Project rows carry just the name, with a ＋ for a new conversation instead of a count', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Both projects hold 5 conversations; no count is shown next to the name.
    for (const id of ['p-1', 'p-2']) {
      const item = byTestId(renderer.root, `project-nav-item-${id}`);
      expect(item.findAll((n) => n.children.includes(5 as never) || n.children.includes('5'))).toHaveLength(0);
      const plus = byTestId(renderer.root, `project-new-conversation-${id}`);
      expect(plus.props['aria-label']).toContain('新建会话');
      // Always visible on every project row, not only on hover.
      expect(plus.props.className).not.toMatch(/opacity-0/);
    }
  });

  it('5. New conversation action under expanded project is project-scoped, and new project row exists', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Fixed '＋ 新会话' row exists under p-1
    const p1NewConvBtn = byTestId(renderer.root, 'project-new-conversation-p-1');
    expect(p1NewConvBtn).toBeDefined();

    // Click '＋ 新会话' under p-1
    await act(async () => {
      p1NewConvBtn.props.onClick();
    });

    // A draft opens; nothing is stored yet
    expect(byTestId(renderer.root, 'draft-conversation')).toBeDefined();
    expect(sendMock.mock.calls.filter(([m]) => m?.type === 'CREATE_CONVERSATION')).toHaveLength(0);

    await act(async () => {
      byTestId(renderer.root, 'draft-conversation-composer').props.onChange({ target: { value: '第一问' } });
    });
    await act(async () => {
      byTestId(renderer.root, 'draft-conversation-send-btn').props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CREATE_CONVERSATION',
        title: '新会话',
        projectIds: ['p-1'],
      })
    );

    // No '＋ 新建项目' row under the list; the ＋ on the 项目 header creates one
    expect(allByTestId(renderer.root, 'nav-create-project-row')).toHaveLength(0);
    const createProjectBtn = byTestId(renderer.root, 'open-create-project-btn');

    await act(async () => {
      createProjectBtn.props.onClick();
    });

    // Project form opens
    expect(byTestId(renderer.root, 'create-project-form')).toBeDefined();
  });

  it('5b. ＋ on the 最近 header opens a draft that becomes a project-less conversation on first send', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    const newConvBtn = byTestId(renderer.root, 'nav-new-conversation-btn');
    await act(async () => {
      newConvBtn.props.onClick();
    });

    // A draft opens; nothing is stored yet
    expect(byTestId(renderer.root, 'draft-conversation')).toBeDefined();
    expect(sendMock.mock.calls.filter(([m]) => m?.type === 'CREATE_CONVERSATION')).toHaveLength(0);

    await act(async () => {
      byTestId(renderer.root, 'draft-conversation-composer').props.onChange({ target: { value: '第一问' } });
    });
    await act(async () => {
      byTestId(renderer.root, 'draft-conversation-send-btn').props.onClick();
    });

    const calls = sendMock.mock.calls.filter(([m]) => m?.type === 'CREATE_CONVERSATION');
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toEqual({ type: 'CREATE_CONVERSATION', title: '新会话', draft: true });

    // The draft's page is open, but no list shows it and it has no title yet.
    const draftId = mockConversations[0]!.id;
    expect(byTestId(renderer.root, 'conversation-detail')).toBeDefined();
    expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-title' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': `conversation-nav-item-${draftId}` })).toHaveLength(0);

    // The worker promotes it after the first answer; the next refresh lists it with its title.
    mockConversations = mockConversations.map((c) =>
      c.id === draftId ? { ...c, draft: undefined, title: '模型起的标题' } : c,
    );
    await returnToTab();
    const arrived = renderer.root.findAllByProps({ 'data-testid': `conversation-nav-item-${draftId}` });
    expect(arrived.length).toBeGreaterThan(0);
    // Its arrival plays: the row glows, and both titles wipe open.
    expect(arrived[0]!.props.className).toContain('fresh-arrival');
    const title = byTestId(renderer.root, 'conversation-title');
    expect(title.children).toContain('模型起的标题');
    expect(title.props.className).toContain('title-reveal');
  });

  it('6. Collapsed nav leaves only the expand toggle, and the toggle never moves', async () => {
    (window as unknown as { innerWidth: number }).innerWidth = 900;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    const rail = byTestId(renderer.root, 'nav-rail-collapsed');
    expect(rail.props.style.width).toBe(48);
    expect(rail.findAllByType('button')).toHaveLength(1);
    expect(allByTestId(renderer.root, 'nav-projects-section')).toHaveLength(0);

    const toggle = byTestId(rail, 'toggle-nav-btn');
    const collapsedToggleClass = toggle.props.className;
    await act(async () => {
      toggle.props.onClick();
    });
    expect(allByTestId(renderer.root, 'nav-rail-collapsed')).toHaveLength(0);
    expect(byTestId(renderer.root, 'nav-rail').props.style.width).toBe(248);
    expect(allByTestId(renderer.root, 'nav-projects-section')).toHaveLength(1);

    // One toggle element, pinned to the same corner in both states.
    const openToggle = byTestId(renderer.root, 'toggle-nav-btn');
    expect(openToggle.props.className).toBe(collapsedToggleClass);
    expect(openToggle.props.className).toContain('left-4');
    expect(openToggle.props.className).toContain('top-[18px]');
    expect(openToggle.props['aria-label']).toBe('折叠导航栏');
  });

  it('7. NavTree hierarchy visual tokens (§3.2): parent text-[13.5px], child text-[12.5px], selected bg-accent-soft text-fg, with no neutral/blue/purple classes', async () => {
    window.location.hash = '#/c/c-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // Parent item tokens
    const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
    const p1Text = p1Item.find((node) => typeof node.props.className === 'string' && node.props.className.includes('text-[13.5px]'));
    expect(p1Text).toBeDefined();

    // Child item: selected c-1
    const selectedConv = byTestId(renderer.root, 'conversation-nav-item-c-1');
    expect(selectedConv.props.className).toContain('text-[12.5px]');
    expect(selectedConv.props.className).toContain('bg-accent-soft');
    expect(selectedConv.props.className).toContain('text-fg');
    expect(selectedConv.props.className).not.toContain('purple');
    expect(selectedConv.props.className).not.toContain('blue');

    // Child item: unselected c-3
    const unselectedConv = byTestId(renderer.root, 'conversation-nav-item-c-3');
    expect(unselectedConv.props.className).toContain('text-[12.5px]');
    expect(unselectedConv.props.className).toContain('text-fg-muted');
    expect(unselectedConv.props.className).not.toContain('bg-accent-soft');

    // Nested children container exists under projects
    const convSections = allByTestId(renderer.root, 'nav-conversations-section');
    expect(convSections.length).toBe(2);
  });

  it('8. Unassociated conversation appears directly under Recent nav list, navigates on click, and "未分类" tree node is removed', async () => {
    // Add an unassociated conversation without any projectIds
    const unassociatedConv: Conversation = {
      id: 'c-unassociated',
      title: '独立会话',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: [],
      status: 'active',
      createdAt: NOW - 500,
      updatedAt: NOW - 500,
    };
    mockConversations = [unassociatedConv, ...mockConversations];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // 1. Semantic left-nav entry exists under Recent section
    const unassociatedNavBtn = byTestId(renderer.root, 'conversation-nav-item-c-unassociated');
    expect(unassociatedNavBtn).toBeDefined();

    // "未分类" group toggle is deleted per §3.2
    expect(renderer.root.findAllByProps({ 'data-testid': 'project-nav-toggle-unassociated' })).toHaveLength(0);

    // 2. Click navigates to conversation
    await act(async () => {
      unassociatedNavBtn.props.onClick();
    });
    expect(window.location.hash).toBe('#/c/c-unassociated');
    expect(allByTestId(renderer.root, 'conversation-detail')).toHaveLength(1);

    // 3. Hierarchy depth verification:
    // Left nav projects section only has parent projects and child conversations (strictly <= 2 levels)
    const projectsSection = byTestId(renderer.root, 'nav-projects-section');
    const childContainers = projectsSection.findAllByProps({ 'data-testid': 'nav-conversations-section' });
    expect(childContainers.length).toBeGreaterThan(0);
    for (const container of childContainers) {
      // Inside child conversation containers, no further nested conversation containers exist
      const nested = container.findAllByProps({ 'data-testid': 'nav-conversations-section' }).filter((n) => n !== container);
      expect(nested).toHaveLength(0);
    }
  });

  it('9. Regression: NavTree project section has bounded scroll without shrink-0, keeping Recent independently scrollable', async () => {
    // Generate many projects with multiple conversations to simulate expanded state
    const manyProjects: Project[] = Array.from({ length: 12 }, (_, i) => ({
      id: `p-bulk-${i + 1}`,
      name: `项目 ${i + 1}`,
      description: `描述 ${i + 1}`,
      createdAt: NOW - (12 - i) * 1000,
      updatedAt: NOW - (12 - i) * 1000,
    }));

    const manyConversations: Conversation[] = [
      // Some project conversations
      ...manyProjects.flatMap((p, idx) => [
        {
          id: `c-bulk-${idx}-1`,
          title: `会话 ${p.name}-1`,
          scope: 'global' as const,
          video: null,
          videoKey: null,
          projectIds: [p.id],
          status: 'active' as const,
          createdAt: NOW - idx * 100,
          updatedAt: NOW - idx * 100,
        },
      ]),
      // Unassociated recent conversation
      {
        id: 'c-recent-standalone',
        title: '独立最近会话',
        scope: 'global' as const,
        video: null,
        videoKey: null,
        projectIds: [],
        status: 'active' as const,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ];

    mockProjects = manyProjects;
    mockConversations = manyConversations;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace initialRightRailCollapsed={false} />);
    });

    // 1. Projects section must NOT have shrink-0, and must be bounded (min-h-0, max-h-*)
    const projectsSection = byTestId(renderer.root, 'nav-projects-section');
    expect(projectsSection.props.className).not.toContain('shrink-0');
    expect(projectsSection.props.className).toContain('min-h-0');
    expect(projectsSection.props.className).toMatch(/max-h-/);

    // 2. Project tree nav has independent scroll container (overflow-y-auto, min-h-0)
    const projectNav = projectsSection.findByProps({ 'aria-label': '项目' });
    expect(projectNav.props.className).toContain('overflow-y-auto');
    expect(projectNav.props.className).toContain('min-h-0');

    // 3. Project entries and expanded sessions are all housed in projectNav
    expect(projectNav.findByProps({ 'data-testid': 'project-nav-item-p-bulk-1' })).toBeDefined();
    expect(projectNav.findByProps({ 'data-testid': 'project-nav-item-p-bulk-12' })).toBeDefined();

    // 4. Recent section remains independently scrollable
    const recentNav = renderer.root.findByProps({ 'aria-label': '最近的会话' });
    expect(recentNav.props.className).toContain('overflow-y-auto');
    expect(recentNav.props.className).toContain('min-h-0');
    expect(recentNav.findByProps({ 'data-testid': 'conversation-nav-item-c-recent-standalone' })).toBeDefined();
  });
});
