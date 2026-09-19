import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { create, act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { Workspace, groupConversationsByTime } from './Workspace';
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

describe('Phase 3 — Workspace Navigation Tree, Reading Mode & Responsive', () => {
  let mockProjects: Project[];
  let mockConversations: Conversation[];
  let mockSources: Record<string, Source[]>;
  let sendMock: ReturnType<typeof vi.fn>;
  let resizeListeners: (() => void)[] = [];
  let storageData: Record<string, unknown> = {};
  let storageChangeListeners: ((changes: Record<string, chrome.storage.StorageChange>, area?: string) => void)[] = [];
  let hashChangeListeners: (() => void)[] = [];

  let NOW = Date.now();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(loadTranscriptFromDB).mockResolvedValue(null);
    resizeListeners = [];
    storageData = {};
    storageChangeListeners = [];
    hashChangeListeners = [];

    NOW = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(12, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const yesterdayMs = todayMs - 86400000;
    const weekMs = todayMs - 3 * 86400000;
    const earlierMs = todayMs - 15 * 86400000;

    mockProjects = [
      { id: 'p-1', name: '项目 Alpha', description: 'Alpha 描述', createdAt: NOW - 100000, updatedAt: NOW - 100000 },
      { id: 'p-2', name: '项目 Beta', description: 'Beta 描述', createdAt: NOW - 90000, updatedAt: NOW - 90000 },
    ];

    mockConversations = [
      {
        id: 'c-shared',
        title: '跨项目会话',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1', 'p-2'], // Multi-project -> appears under p-1, p-2, and root
        status: 'active',
        createdAt: todayMs,
        updatedAt: todayMs,
      },
      {
        id: 'c-yesterday',
        title: '昨天单项目会话',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: ['p-1'], // Single-project -> appears under p-1, and also in root (全部会话)
        status: 'active',
        createdAt: yesterdayMs,
        updatedAt: yesterdayMs,
      },
      {
        id: 'c-week',
        title: '7天内无项目会话',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: [], // Zero-project -> in root fallback
        status: 'active',
        createdAt: weekMs,
        updatedAt: weekMs,
      },
      {
        id: 'c-earlier',
        title: '更早无项目会话',
        scope: 'global',
        video: null,
        videoKey: null,
        projectIds: [], // Zero-project -> in root fallback
        status: 'active',
        createdAt: earlierMs,
        updatedAt: earlierMs,
      },
    ];

    mockSources = {
      'p-1': [
        {
          id: 'src-1',
          type: 'video',
          canonicalKey: 'video:youtube:v1',
          title: '视频 Alpha',
          url: 'https://youtube.com/watch?v=v1',
          video: { tid: 'youtube', vid: 'v1' },
          createdAt: NOW - 50000,
          updatedAt: NOW - 50000,
        },
        {
          id: 'src-novideo',
          type: 'video',
          canonicalKey: 'video:custom:v2',
          title: '无视频来源',
          url: 'https://example.com/novideo',
          createdAt: NOW - 40000,
          updatedAt: NOW - 40000,
        },
      ],
      'p-2': [
        {
          id: 'src-p2',
          type: 'video',
          canonicalKey: 'video:bilibili:bv1',
          title: 'B站视频 Beta',
          url: 'https://bilibili.com/video/bv1',
          video: { tid: 'bilibili', vid: 'bv1' },
          createdAt: NOW - 30000,
          updatedAt: NOW - 30000,
        },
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
          return [];
        case 'GET_PROJECT_SOURCES':
          return [...(mockSources[String(message.projectId)] ?? [])];
        case 'GET_PROJECT_KNOWLEDGE_STATUS':
          return { ok: true, projectId: message.projectId, sources: [], summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 } };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: [] };
        case 'GET_SOURCE_KNOWLEDGE_CHUNKS':
          return { ok: true, projectId: message.projectId, sourceId: message.sourceId, chunks: [
            { chunkId: 'chk-1', chunkIndex: 0, content: '片段内容 1', reference: { type: 'quote', title: '引用', sourceId: 'src-1', fromMs: 1000, toMs: 3000 } }
          ] };
        case 'SEARCH_PROJECT_KNOWLEDGE':
          return { ok: true, projectId: message.projectId, hits: [] };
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

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'uuid') });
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

  /* ------------------------------------------------ 1. D3 Projection & Rename Sync */

  describe('D3 Navigation Tree & Projected Rows', () => {
    it('projects multi-project conversation under all associated project nodes and in root fallback', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Conversation c-shared is associated with p-1 and p-2
      const p1Item = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      const p2Item = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-2' });

      expect(p1Item.length).toBe(1);
      expect(p2Item.length).toBe(1);

      // Both show the same title
      expect(p1Item[0]?.findByType('span').children).toContain('跨项目会话');
      expect(p2Item[0]?.findByType('span').children).toContain('跨项目会话');

      // Also in root section (全部会话)
      const rootSection = byTestId(renderer.root, 'nav-conversations-section');
      const rootShared = rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared' });
      expect(rootShared.length).toBe(1);

      // Single-project conversation c-yesterday is under p-1, AND also appears in root (全部会话)
      const p1Yesterday = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-yesterday', 'data-project-id': 'p-1' });
      expect(p1Yesterday.length).toBe(1);
      const rootYesterday = rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-yesterday' });
      expect(rootYesterday.length).toBe(1);
    });

    it('marks project selected on source routes (#/p/{projectId}/s/{sourceId})', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
      expect(p1Item.props.className).toContain('bg-blue-50');
    });

    it('clicking projected conversation item in either project navigates to the same #/c/{id}', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const p1Conv = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      await act(async () => {
        p1Conv.props.onClick();
      });

      expect(window.location.hash).toBe('#/c/c-shared');
      expect(allByTestId(renderer.root, 'conversation-detail').length).toBe(1);
    });

    it('renaming conversation naturally updates all projections and root conversation list without duplicate copies', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Open conversation
      const p1Conv = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      await act(async () => {
        p1Conv.props.onClick();
      });

      // Open rename form
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'rename-conversation-btn' }).props.onClick();
      });

      // Change title
      const input = renderer.root.findByProps({ 'data-testid': 'rename-conversation-input' });
      await act(async () => {
        input.props.onChange({ target: { value: '重命名后的会话' } });
      });

      // Submit rename
      const form = renderer.root.findByProps({ 'data-testid': 'rename-conversation-form' });
      await act(async () => {
        form.props.onSubmit({ preventDefault: vi.fn() });
      });

      // Both projected items update immediately
      const p1Updated = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      const p2Updated = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-2' });
      const rootSection = byTestId(renderer.root, 'nav-conversations-section');
      const rootUpdated = rootSection.findByProps({ 'data-testid': 'conversation-nav-item-c-shared' });

      expect(p1Updated.findByType('span').children).toContain('重命名后的会话');
      expect(p2Updated.findByType('span').children).toContain('重命名后的会话');
      expect(rootUpdated.findByProps({ className: 'truncate text-xs font-medium leading-snug' }).children).toContain('重命名后的会话');
    });

    it('project expand/collapse toggle toggles visibility of projected rows', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' }).length).toBe(1);

      // Toggle collapse on p-1
      const toggleBtn = renderer.root.findByProps({ 'data-testid': 'project-nav-toggle-p-1' });
      await act(async () => {
        toggleBtn.props.onClick({ stopPropagation: vi.fn() });
      });

      // p-1's projected rows are collapsed
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' }).length).toBe(0);
      // p-2's projected rows remain visible
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-2' }).length).toBe(1);

      // Toggle expand back
      await act(async () => {
        toggleBtn.props.onClick({ stopPropagation: vi.fn() });
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' }).length).toBe(1);
    });
  });

  /* ------------------------------------------------ 2. F1 Time Grouping */

  describe('F1 Time Groups in 全部会话', () => {
    it('groupConversationsByTime correctly categorizes by updatedAt and sorts descending', () => {
      const convs: Conversation[] = [
        { id: '1', title: '更早1', scope: 'global', video: null, videoKey: null, projectIds: [], status: 'active', createdAt: 0, updatedAt: NOW - 10 * 86400000 },
        { id: '2', title: '今天新', scope: 'global', video: null, videoKey: null, projectIds: [], status: 'active', createdAt: 0, updatedAt: NOW - 1000 },
        { id: '3', title: '今天旧', scope: 'global', video: null, videoKey: null, projectIds: [], status: 'active', createdAt: 0, updatedAt: NOW - 5000 },
        { id: '4', title: '昨天', scope: 'global', video: null, videoKey: null, projectIds: [], status: 'active', createdAt: 0, updatedAt: NOW - 86400000 - 1000 },
        { id: '5', title: '7天内', scope: 'global', video: null, videoKey: null, projectIds: [], status: 'active', createdAt: 0, updatedAt: NOW - 3 * 86400000 },
      ];

      const groups = groupConversationsByTime(convs, NOW);
      expect(groups.map((g) => g.label)).toEqual(['今天', '昨天', '7 天内', '更早']);

      // Today group has 2 items sorted descending
      const todayGroup = groups.find((g) => g.key === 'today')!;
      expect(todayGroup.conversations.map((c) => c.title)).toEqual(['今天新', '今天旧']);
    });

    it('renders time group headers with sticky styling in root conversations section', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const todayHeader = renderer.root.findByProps({ 'data-testid': 'conv-group-header-today' });
      expect(todayHeader.props.className).toContain('sticky');
      expect(todayHeader.children).toContain('今天');

      // Root section has all 4 items: c-shared (multi-project), c-yesterday (single-project), c-week, c-earlier
      const rootSection = byTestId(renderer.root, 'nav-conversations-section');
      expect(rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared' }).length).toBe(1);
      expect(rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-yesterday' }).length).toBe(1);
      expect(rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-week' }).length).toBe(1);
      expect(rootSection.findAllByProps({ 'data-testid': 'conversation-nav-item-c-earlier' }).length).toBe(1);
    });
  });

  /* ------------------------------------------------ 3. F2 Reading Mode */

  describe('F2 Reading Mode', () => {
    it('clicking a ContextRail Source navigates to #/p/{projectId}/s/{sourceId} and renders Reading mode split view', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const srcItem = renderer.root.findByProps({ 'data-testid': 'source-item-src-1' });
      await act(async () => {
        srcItem.props.onClick();
      });

      expect(window.location.hash).toBe('#/p/p-1/s/src-1');
      expect(allByTestId(renderer.root, 'reading-mode-root').length).toBe(1);
      expect(allByTestId(renderer.root, 'reading-area').length).toBe(1);
      expect(allByTestId(renderer.root, 'reading-chat-pane').length).toBe(1);
      expect(allByTestId(renderer.root, 'reading-open-source-src-1').length).toBe(1);
    });

    it('renders Reading tabs with exact labels [逐字稿] and [知识切片], switching between them', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const transcriptTab = renderer.root.findByProps({ 'data-testid': 'reading-tab-transcript' });
      const knowledgeTab = renderer.root.findByProps({ 'data-testid': 'reading-tab-knowledge' });

      expect(transcriptTab.children).toContain('逐字稿');
      expect(knowledgeTab.children).toContain('知识切片');

      // Default active tab is transcript
      expect(allByTestId(renderer.root, 'reading-transcript-panel').length).toBe(1);
      expect(allByTestId(renderer.root, 'reading-knowledge-panel').length).toBe(0);

      // Switch to knowledge tab
      await act(async () => {
        knowledgeTab.props.onClick();
      });
      expect(allByTestId(renderer.root, 'reading-transcript-panel').length).toBe(0);
      expect(allByTestId(renderer.root, 'reading-knowledge-panel').length).toBe(1);
      expect(allByTestId(renderer.root, 'project-knowledge-explorer').length).toBe(1);
    });

    it('each active tab panel has exactly one overflow-y-auto scroll container', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // 1. Transcript tab panel has overflow-y-auto
      const transcriptPanel = renderer.root.findByProps({ 'data-testid': 'reading-transcript-panel' });
      expect(transcriptPanel.props.className).toContain('overflow-y-auto');

      // 2. Switch to knowledge tab
      const knowledgeTab = renderer.root.findByProps({ 'data-testid': 'reading-tab-knowledge' });
      await act(async () => {
        knowledgeTab.props.onClick();
      });
      const knowledgePanel = renderer.root.findByProps({ 'data-testid': 'reading-knowledge-panel' });
      expect(knowledgePanel.props.className).toContain('overflow-y-auto');

      // Embedded explorer lists must NOT create nested scroll containers
      const explorerLists = renderer.root.findAll((n) => n.props['data-testid'] === 'source-knowledge-chunks' || n.props['data-testid'] === 'knowledge-search-results');
      for (const el of explorerLists) {
        expect(el.props.className).not.toContain('overflow-y-auto');
      }
    });

    it('loads transcript from loadTranscriptFromDB on valid video source and renders cues', async () => {
      vi.mocked(loadTranscriptFromDB).mockResolvedValueOnce({
        tid: 'youtube',
        vid: 'v1',
        source: 'native',
        lang: 'zh-CN',
        fetchedAt: NOW,
        cues: [
          { idx: 0, fromMs: 12000, toMs: 15000, content: '第一句字幕内容' },
          { idx: 1, fromMs: 16000, toMs: 20000, content: '第二句字幕内容' },
        ],
      });

      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(allByTestId(renderer.root, 'reading-transcript-cues').length).toBe(1);
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      expect(cue0.props.children).toBeDefined();
      const textNode = cue0.findByType('p');
      expect(textNode.children).toContain('第一句字幕内容');
    });

    it('hardens transcript identity: rejects mismatched transcript with error alert and renders no cues', async () => {
      // Return a transcript for an entirely different video
      vi.mocked(loadTranscriptFromDB).mockResolvedValueOnce({
        tid: 'bilibili',
        vid: 'other-vid',
        source: 'native',
        lang: 'zh-CN',
        fetchedAt: NOW,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '错误视频字幕' }],
      });

      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const errorAlert = renderer.root.findByProps({ 'data-testid': 'reading-transcript-error' });
      expect(errorAlert.findByProps({ className: 'mt-1 break-words' }).children).toContain('字幕数据与当前视频来源不匹配');
      expect(allByTestId(renderer.root, 'reading-transcript-cues').length).toBe(0);
    });

    it('shows clear empty state when source has no video ref', async () => {
      window.location.hash = '#/p/p-1/s/src-novideo';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const empty = renderer.root.findByProps({ 'data-testid': 'reading-transcript-empty' });
      expect(empty.children).toContain('该来源未关联视频信息，暂无逐字稿。');
    });

    it('shows error state when loadTranscriptFromDB fails', async () => {
      vi.mocked(loadTranscriptFromDB).mockRejectedValueOnce(new Error('IndexedDB 读取异常'));

      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const errorAlert = renderer.root.findByProps({ 'data-testid': 'reading-transcript-error' });
      expect(errorAlert.findByProps({ className: 'mt-1 break-words' }).children).toContain('IndexedDB 读取异常');
    });

    it('stale source route falls back safely to project draft', async () => {
      window.location.hash = '#/p/p-1/s/src-nonexistent';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Project exists, but source does not -> falls back to #/p/p-1
      expect(window.location.hash).toBe('#/p/p-1');
      expect(allByTestId(renderer.root, 'project-detail').length).toBe(1);
    });

    it('stale project route in source path falls back safely to home', async () => {
      window.location.hash = '#/p/nonexistent-proj/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(window.location.hash).toBe('#/');
      expect(allByTestId(renderer.root, 'workspace-home').length).toBe(1);
    });
  });

  /* ------------------------------------------------ 4. F3 Responsive & Storage Memory */

  describe('F3 Responsive Collapse & Manual Storage Override', () => {
    it('auto-collapses right rail in reading mode', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const rail = renderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(rail.props['data-collapsed']).toBe('true');
      expect(allByTestId(renderer.root, 'context-rail-collapsed').length).toBe(1);
    });

    it('preserves context pills visibility when right rail is collapsed', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const pills = renderer.root.findByProps({ 'data-testid': 'conversation-context-pills' });
      expect(pills).toBeDefined();
    });

    it('auto-collapses right rail under viewport < 1280px without writing chrome.storage.local', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 1200;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      const rail = renderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(rail.props['data-collapsed']).toBe('true');

      // Automatic derivation must NEVER write storage
      expect(chrome.storage.local.set).not.toHaveBeenCalled();
    });

    it('manual expand while narrow sets explicit override to chrome.storage.local and resists subsequent resize events within narrow context', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 1200;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');

      // Click expand button on collapsed rail
      const expandBtn = renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' });
      await act(async () => {
        expandBtn.props.onClick();
      });

      // Writes standalone storage key
      expect(chrome.storage.local.set).toHaveBeenCalledWith({ 'ui.workspace.rightRail': 'expanded' });

      // Rail is now expanded (w-80)
      const expandedRail = renderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(expandedRail.props.className).toContain('w-80');

      // Simulate a window resize event that is still narrow (< 1280px)
      (window as unknown as { innerWidth: number }).innerWidth = 1100;
      await act(async () => {
        for (const listener of resizeListeners) listener();
      });

      // Does NOT re-collapse due to explicit expanded override within the same auto context!
      const railAfterResize = renderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(railAfterResize.props.className).toContain('w-80');
    });

    it('invalidates manual expanded override when auto-context changes (narrow -> wide -> narrow)', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 1200;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Expand while narrow
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props.className).toContain('w-80');

      // Viewport widens to 1440px (narrow -> wide transition)
      (window as unknown as { innerWidth: number }).innerWidth = 1440;
      await act(async () => {
        for (const listener of resizeListeners) listener();
      });

      // Viewport narrows back to 1100px (wide -> narrow transition)
      (window as unknown as { innerWidth: number }).innerWidth = 1100;
      await act(async () => {
        for (const listener of resizeListeners) listener();
      });

      // Since auto-context changed, manual expanded override was invalidated and right rail collapses again!
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');
    });

    it('invalidates manual expanded override when leaving and re-entering reading mode', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // Auto-collapsed in reading mode
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');

      // Manually expand in reading mode
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props.className).toContain('w-80');

      // Leave reading mode to project draft
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' }).props.onClick();
      });

      // Re-enter reading mode
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'source-item-src-1' }).props.onClick();
      });

      // Override was invalidated on auto-context change -> auto-collapses again!
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');
    });

    it('proves after expanding, crossing auto context, and remounting, stale expanded storage cannot defeat auto-collapse', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 1200;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // 1. Initial state: auto-collapsed under narrow viewport
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');

      // 2. Expand while narrow writes standalone key ui.workspace.rightRail
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props.className).toContain('w-80');
      expect(storageData['ui.workspace.rightRail']).toBe('expanded');

      // 3. Cross auto context (narrow -> wide)
      (window as unknown as { innerWidth: number }).innerWidth = 1440;
      await act(async () => {
        for (const listener of resizeListeners) listener();
      });

      // Override invalidated in React state and cleared from storage
      expect(storageData['ui.workspace.rightRail']).toBeUndefined();
      expect(chrome.storage.local.remove).toHaveBeenCalledWith('ui.workspace.rightRail');

      // 4. Return to narrow viewport and remount Workspace (fresh component instance)
      (window as unknown as { innerWidth: number }).innerWidth = 1100;
      act(() => {
        renderer.unmount();
      });

      let remountedRenderer!: ReactTestRenderer;
      await act(async () => {
        remountedRenderer = create(<Workspace />);
      });

      // 5. Stale expanded storage cannot defeat auto-collapse on remount
      const rail = remountedRenderer.root.findByProps({ 'data-testid': 'context-rail' });
      expect(rail.props['data-collapsed']).toBe('true');
      expect(allByTestId(remountedRenderer.root, 'context-rail-collapsed').length).toBe(1);
    });

    it('proves after expanding in reading mode, leaving reading mode, and remounting, stale expanded storage cannot defeat auto-collapse', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      // 1. Auto-collapsed in reading mode
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');

      // 2. Manually expand in reading mode
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail' }).props.className).toContain('w-80');
      expect(storageData['ui.workspace.rightRail']).toBe('expanded');

      // 3. Leave reading mode to project draft (crossing auto context)
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' }).props.onClick();
      });

      // Storage cleared on crossing auto context
      expect(storageData['ui.workspace.rightRail']).toBeUndefined();
      expect(chrome.storage.local.remove).toHaveBeenCalledWith('ui.workspace.rightRail');

      // 4. Remount into reading mode
      window.location.hash = '#/p/p-1/s/src-1';
      act(() => {
        renderer.unmount();
      });

      let remountedRenderer!: ReactTestRenderer;
      await act(async () => {
        remountedRenderer = create(<Workspace />);
      });

      // 5. Right rail remains auto-collapsed on remount
      expect(remountedRenderer.root.findByProps({ 'data-testid': 'context-rail' }).props['data-collapsed']).toBe('true');
    });

    it('auto-collapses left navigation under < 1024px with toggle-nav-btn available', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 900;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(allByTestId(renderer.root, 'nav-rail-collapsed').length).toBe(1);

      // Expand left nav via toggle button
      const navToggle = renderer.root.findByProps({ 'data-testid': 'toggle-nav-btn' });
      await act(async () => {
        navToggle.props.onClick();
      });

      expect(allByTestId(renderer.root, 'nav-rail-collapsed').length).toBe(0);
      expect(allByTestId(renderer.root, 'nav-projects-section').length).toBe(1);
    });

    it('collapsed left icon rail displays rootConversations count and navigates to rootConversations[0] on click', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 900;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });

      expect(allByTestId(renderer.root, 'nav-rail-collapsed').length).toBe(1);

      const convRailBtn = renderer.root.findByProps({ 'data-testid': 'nav-collapsed-conversations-btn' });
      // Total rootConversations count is mockConversations.length (4)
      expect(convRailBtn.props.title).toBe('全部会话 (4)');
      expect(convRailBtn.props['aria-label']).toBe('全部会话 (4)');
      expect(convRailBtn.findByType('span').children).toContain('4');

      // Click collapsed rail button navigates to rootConversations[0]
      await act(async () => {
        convRailBtn.props.onClick();
      });

      expect(window.location.hash).toBe('#/c/c-shared');
      expect(allByTestId(renderer.root, 'conversation-detail').length).toBe(1);
    });
  });
});
