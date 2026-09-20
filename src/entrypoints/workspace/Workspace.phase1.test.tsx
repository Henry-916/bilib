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

  it('1. Recent section is default collapsed on initial load without storage', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    const recentSection = byTestId(renderer.root, 'nav-recent-section');
    expect(recentSection).toBeDefined();

    const recentToggle = byTestId(renderer.root, 'nav-recent-toggle');
    expect(recentToggle.findByProps({ children: '▸' })).toBeDefined();

    // No recent conversation items rendered when collapsed
    expect(renderer.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('nav-recent-conversation-'))).toHaveLength(0);
  });

  it('2. Recent section renders top-8 descending by updatedAt, un-grouped when expanded', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Expand recent section
    const recentToggle = byTestId(renderer.root, 'nav-recent-toggle');
    await act(async () => {
      recentToggle.props.onClick();
    });

    expect(recentToggle.findByProps({ children: '▾' })).toBeDefined();

    // Exactly 8 items are rendered
    const recentItems = renderer.root.findAll((n) =>
      typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('nav-recent-conversation-')
    );
    expect(recentItems).toHaveLength(8);

    // Sorted descending: c-10 (newest), c-9, c-8, ..., c-3
    const expectedIds = ['c-10', 'c-9', 'c-8', 'c-7', 'c-6', 'c-5', 'c-4', 'c-3'];
    const renderedIds = recentItems.map((item) => item.props['data-testid'].replace('nav-recent-conversation-', ''));
    expect(renderedIds).toEqual(expectedIds);

    // Oldest conversations c-2, c-1 must not appear in recent section
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-conversation-c-1' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'nav-recent-conversation-c-2' })).toHaveLength(0);
  });

  it('3. Recent section persistence: writes to storage on toggle, restores on mount, and responds to storage change', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Toggle open -> writes ui.workspace.recentOpen: true to storage
    const recentToggle = byTestId(renderer.root, 'nav-recent-toggle');
    await act(async () => {
      recentToggle.props.onClick();
    });

    expect(chrome.storage.local.set).toHaveBeenCalledWith({ 'ui.workspace.recentOpen': true });
    expect(storageData['ui.workspace.recentOpen']).toBe(true);

    // Storage change listener: simulate external collapse
    await act(async () => {
      for (const listener of storageChangeListeners) {
        listener({ 'ui.workspace.recentOpen': { newValue: false, oldValue: true } }, 'local');
      }
    });

    // Collapsed via listener
    expect(renderer.root.findAll((n) => typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('nav-recent-conversation-'))).toHaveLength(0);

    // Initial read restoration: mount new component with stored recentOpen = true
    storageData['ui.workspace.recentOpen'] = true;
    let restoredRenderer!: ReactTestRenderer;
    await act(async () => {
      restoredRenderer = create(<Workspace />);
    });

    const restoredItems = restoredRenderer.root.findAll((n) =>
      typeof n.props['data-testid'] === 'string' && n.props['data-testid'].startsWith('nav-recent-conversation-')
    );
    expect(restoredItems).toHaveLength(8);
  });

  it('4. Project counts represent conversation counts, not source counts', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // p-1 has 3 sources in mockSources, but 5 conversations in mockConversations (even indices: c-1, c-3, c-5, c-7, c-9)
    const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
    const p1CountBadge = p1Item.findByProps({ children: 5 });
    expect(p1CountBadge).toBeDefined();

    // p-2 has 0 sources, and 5 conversations (odd indices: c-2, c-4, c-6, c-8, c-10)
    const p2Item = byTestId(renderer.root, 'project-nav-item-p-2');
    const p2CountBadge = p2Item.findByProps({ children: 5 });
    expect(p2CountBadge).toBeDefined();
  });

  it('5. New conversation action under expanded project is project-scoped, and new project row exists', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Fixed '＋ 新会话' row exists under p-1
    const p1NewConvBtn = byTestId(renderer.root, 'project-new-conversation-p-1');
    expect(p1NewConvBtn).toBeDefined();

    // Click '＋ 新会话' under p-1
    await act(async () => {
      p1NewConvBtn.props.onClick();
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CREATE_CONVERSATION',
        projectIds: ['p-1'],
      })
    );

    // Fixed '＋ 新建项目' row exists at the end of the project list
    const createProjectRow = byTestId(renderer.root, 'nav-create-project-row');
    expect(createProjectRow).toBeDefined();

    await act(async () => {
      createProjectRow.props.onClick();
    });

    // Project form opens
    expect(byTestId(renderer.root, 'create-project-form')).toBeDefined();
  });

  it('6. Collapsed nav rail behavior is preserved with project and conversation counts and navigation', async () => {
    (window as unknown as { innerWidth: number }).innerWidth = 900;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Collapsed rail renders
    expect(allByTestId(renderer.root, 'nav-rail-collapsed')).toHaveLength(1);

    const railProjectsBtn = byTestId(renderer.root, 'nav-collapsed-projects-btn');
    expect(railProjectsBtn.findByType('span').children).toContain('2'); // 2 projects

    const railConvsBtn = byTestId(renderer.root, 'nav-collapsed-conversations-btn');
    expect(railConvsBtn.findByType('span').children).toContain('10'); // 10 total conversations

    // Clicking conversation button in collapsed rail navigates to first conversation
    await act(async () => {
      railConvsBtn.props.onClick();
    });

    expect(window.location.hash).toBe('#/c/c-1');
    expect(allByTestId(renderer.root, 'conversation-detail')).toHaveLength(1);
  });

  it('7. TreeNode hierarchy visual tokens: parent text-sm/font-bold neutral, child text-xs/font-normal, selected blue-700/bg-blue-50 with no purple', async () => {
    window.location.hash = '#/c/c-1';
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<Workspace />);
    });

    // Parent item tokens
    const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
    expect(p1Item.props.className).toContain('text-sm');
    expect(p1Item.props.className).toContain('font-bold');
    expect(p1Item.props.className).toContain('text-neutral-900');
    expect(p1Item.props.className).toContain('dark:text-neutral-100');

    // Child item: selected c-1
    const selectedConv = byTestId(renderer.root, 'conversation-nav-item-c-1');
    expect(selectedConv.props.className).toContain('text-xs');
    expect(selectedConv.props.className).toContain('font-semibold');
    expect(selectedConv.props.className).toContain('text-blue-700');
    expect(selectedConv.props.className).toContain('bg-blue-50');
    expect(selectedConv.props.className).toContain('dark:text-blue-300');
    expect(selectedConv.props.className).toContain('dark:bg-blue-950/40');
    expect(selectedConv.props.className).not.toContain('purple');

    // Child item: unselected c-3
    const unselectedConv = byTestId(renderer.root, 'conversation-nav-item-c-3');
    expect(unselectedConv.props.className).toContain('text-xs');
    expect(unselectedConv.props.className).toContain('font-normal');
    expect(unselectedConv.props.className).toContain('text-neutral-500');
    expect(unselectedConv.props.className).toContain('dark:text-neutral-400');
    expect(unselectedConv.props.className).not.toContain('bg-blue-50');

    // Nested children container has exact border and indentation classes
    const convSections = allByTestId(renderer.root, 'nav-conversations-section');
    expect(convSections.length).toBe(2);
    for (const section of convSections) {
      expect(section.props.className).toContain('ml-[19px]');
      expect(section.props.className).toContain('pl-[11px]');
      expect(section.props.className).toContain('border-l-2');
      expect(section.props.className).toContain('border-neutral-200');
      expect(section.props.className).toContain('dark:border-neutral-800');
    }
  });

  it('8. Unassociated conversation has a semantic left-nav entry, is reachable from Recent when opened, and preserves 2-level depth', async () => {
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
      renderer = create(<Workspace />);
    });

    // 1. Semantic left-nav entry exists under unassociated group
    const unassociatedNavBtn = byTestId(renderer.root, 'conversation-nav-item-c-unassociated');
    expect(unassociatedNavBtn).toBeDefined();

    // The unassociated group toggle exists and is component-owned
    const unassociatedToggle = byTestId(renderer.root, 'project-nav-toggle-unassociated');
    expect(unassociatedToggle).toBeDefined();

    // 2. Click navigates to conversation
    await act(async () => {
      unassociatedNavBtn.props.onClick();
    });
    expect(window.location.hash).toBe('#/c/c-unassociated');
    expect(allByTestId(renderer.root, 'conversation-detail')).toHaveLength(1);

    // 3. Reachable from Recent when Recent is opened
    const recentToggle = byTestId(renderer.root, 'nav-recent-toggle');
    await act(async () => {
      recentToggle.props.onClick();
    });

    const recentItem = byTestId(renderer.root, 'nav-recent-conversation-c-unassociated');
    expect(recentItem).toBeDefined();

    // 4. Hierarchy depth verification:
    // Left nav projects section only has parent TreeNodes and child TreeNodes (strictly <= 2 levels)
    const projectsSection = byTestId(renderer.root, 'nav-projects-section');
    const childContainers = projectsSection.findAllByProps({ 'data-testid': 'nav-conversations-section' });
    expect(childContainers.length).toBeGreaterThan(0);
    for (const container of childContainers) {
      // Inside child conversation containers, no further nested conversation containers exist
      const nested = container.findAllByProps({ 'data-testid': 'nav-conversations-section' }).filter((n) => n !== container);
      expect(nested).toHaveLength(0);
    }
  });
});
