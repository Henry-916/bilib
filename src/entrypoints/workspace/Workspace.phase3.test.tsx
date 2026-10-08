import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { create, act, type ReactTestRenderer, type ReactTestInstance } from 'react-test-renderer';
import { Workspace, pickLatestAssistantReferences } from './Workspace';
import type { Conversation, Project } from '@/core/messaging';
import type { Source } from '@/core/domain';
import { loadTranscriptFromDB } from '@/core/repositories/transcripts';
import type { ChatEntry } from '@/entrypoints/sidepanel/useChat';
import type { MessageReference } from '@/core/references';
import { computeTranscriptFingerprint } from '@/core/transcript';
import { ChatMessageBubble } from '@/entrypoints/shared/ChatMessageBubble';
import { WorkspaceConversationChat } from './WorkspaceConversationChat';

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
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      // Conversation c-shared is associated with p-1 and p-2
      const p1Item = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      const p2Item = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-2' });

      expect(p1Item.length).toBe(1);
      expect(p2Item.length).toBe(1);

      // Both show the same title
      expect(p1Item[0]?.findByType('span').children).toContain('跨项目会话');
      expect(p2Item[0]?.findByType('span').children).toContain('跨项目会话');

      // Both projected items are inside their expanded project's conversation section
      const convSections = allByTestId(renderer.root, 'nav-conversations-section');
      expect(convSections.length).toBeGreaterThanOrEqual(2);
      expect(convSections.filter((s) => s.findAllByProps({ 'data-testid': 'conversation-nav-item-c-shared' }).length > 0).length).toBe(2);

      // Single-project conversation c-yesterday is under p-1
      const p1Yesterday = renderer.root.findAllByProps({ 'data-testid': 'conversation-nav-item-c-yesterday', 'data-project-id': 'p-1' });
      expect(p1Yesterday.length).toBe(1);
    });

    it('marks project selected on source routes (#/p/{projectId}/s/{sourceId})', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const p1Item = byTestId(renderer.root, 'project-nav-item-p-1');
      expect(p1Item.props['data-selected'] || p1Item.props['aria-current']).toBeTruthy();
    });

    it('clicking projected conversation item in either project navigates to the same #/c/{id}', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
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
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      // Open conversation
      const p1Conv = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' });
      await act(async () => {
        p1Conv.props.onClick();
      });

      // Open rename from the row's ⋯ menu in the left nav
      await act(async () => {
        renderer.root.findAllByProps({ 'data-testid': 'conversation-menu-btn-c-shared' })[0]!.props.onClick();
      });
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

      expect(p1Updated.findByType('span').children).toContain('重命名后的会话');
      expect(p2Updated.findByType('span').children).toContain('重命名后的会话');
    });

    it('project expand/collapse toggle toggles visibility of projected rows', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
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

  /* ------------------------------------------------ 3. F2 Source Route & Detail Rail */

  describe('F2 Source Route & Detail Rail (Phase 3)', () => {
    it('clicking a ContextRail Source navigates to #/p/{projectId}/s/{sourceId} and keeps middle chat while rendering source detail in right rail', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const srcItem = renderer.root.findByProps({ 'data-testid': 'source-item-src-1' });
      await act(async () => {
        srcItem.props.onClick();
      });

      expect(window.location.hash).toBe('#/p/p-1/s/src-1');
      // Middle pane is chat pane
      expect(allByTestId(renderer.root, 'reading-chat-pane').length).toBe(1);
      // Detail view in right rail with detail-open-in-site
      expect(allByTestId(renderer.root, 'detail-open-in-site').length).toBe(1);
    });

    it('source detail in ContextRail renders transcript cues loaded from loadTranscriptFromDB', async () => {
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
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      expect(allByTestId(renderer.root, 'reading-transcript-cues').length).toBe(1);
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      expect(cue0.props.children).toBeDefined();
      expect(cue0.props.href).toBeDefined();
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
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const errorAlert = renderer.root.findByProps({ 'data-testid': 'reading-transcript-error' });
      expect(errorAlert.findByProps({ className: 'mt-1 break-words' }).children).toContain('字幕数据与当前视频来源不匹配');
      expect(allByTestId(renderer.root, 'reading-transcript-cues').length).toBe(0);
    });

    it('shows clear empty state when source has no video ref', async () => {
      window.location.hash = '#/p/p-1/s/src-novideo';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const empty = renderer.root.findByProps({ 'data-testid': 'reading-transcript-empty' });
      expect(empty.children).toContain('没有逐字稿。');
    });

    it('shows error state when loadTranscriptFromDB fails', async () => {
      vi.mocked(loadTranscriptFromDB).mockRejectedValueOnce(new Error('IndexedDB 读取异常'));

      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const errorAlert = renderer.root.findByProps({ 'data-testid': 'reading-transcript-error' });
      expect(errorAlert.findByProps({ className: 'mt-1 break-words' }).children).toContain('IndexedDB 读取异常');
    });

    it('stale source route falls back safely to project draft', async () => {
      window.location.hash = '#/p/p-1/s/src-nonexistent';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      // Project exists, but source does not -> falls back to #/p/p-1
      expect(window.location.hash).toBe('#/p/p-1');
      expect(allByTestId(renderer.root, 'project-detail').length).toBe(1);
    });

    it('stale project route in source path falls back safely to home', async () => {
      window.location.hash = '#/p/nonexistent-proj/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      expect(window.location.hash).toBe('#/');
      expect(allByTestId(renderer.root, 'workspace-home').length).toBe(1);
    });

    it('reading route: renaming the read conversation from the nav updates the reading pane title', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      // Reading chat pane should be rendered with activeChatConversation (c-shared)
      expect(allByTestId(renderer.root, 'reading-chat-pane').length).toBe(1);
      expect(renderer.root.findByProps({ 'data-testid': 'conversation-title' })).toBeDefined();

      // The reading header has no rename of its own; the nav row's ⋯ menu does it
      expect(renderer.root.findAllByProps({ 'data-testid': 'rename-conversation-btn' })).toHaveLength(0);
      await act(async () => {
        renderer.root.findAllByProps({ 'data-testid': 'conversation-menu-btn-c-shared' })[0]!.props.onClick();
      });
      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'rename-conversation-btn' }).props.onClick();
      });

      // Modify conversation title draft
      const input = renderer.root.findByProps({ 'data-testid': 'rename-conversation-input' });
      await act(async () => {
        input.props.onChange({ target: { value: '重命名阅读页会话' } });
      });

      // Submit rename form
      const form = renderer.root.findByProps({ 'data-testid': 'rename-conversation-form' });
      await act(async () => {
        form.props.onSubmit({ preventDefault: vi.fn() });
      });

      // Assert UPDATE_CONVERSATION was sent targeting activeChatConversation (c-shared), not failing on null selectedConversation
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'UPDATE_CONVERSATION',
          conversationId: 'c-shared',
          patch: { title: '重命名阅读页会话' },
        }),
      );

      // Rename form should now be closed
      expect(renderer.root.findAllByProps({ 'data-testid': 'rename-conversation-form' })).toHaveLength(0);
    });

    it('reading route passes transcript sourceLang to WorkspaceConversationChat and ChatMessageBubble for non-empty cache fingerprint', async () => {
      vi.mocked(loadTranscriptFromDB).mockResolvedValueOnce({
        tid: 'youtube',
        vid: 'v1',
        source: 'native',
        lang: 'en-US',
        fetchedAt: NOW,
        cues: [
          { idx: 0, fromMs: 12000, toMs: 15000, content: 'First subtitle line' },
        ],
      });

      // Provide message history so ChatMessageBubble renders
      sendMock.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
        if (message.type === 'GET_CONVERSATION_MESSAGES') {
          return [
            {
              id: 'msg-1',
              conversationId: 'c-shared',
              role: 'assistant',
              text: 'Assistant response with quote',
              createdAt: NOW,
              references: [
                {
                  id: 'ref-1',
                  type: 'quote',
                  title: '视频 Alpha',
                  sourceId: 'src-1',
                  fromMs: 12000,
                  toMs: 15000,
                  video: { tid: 'youtube', vid: 'v1' },
                },
              ],
            },
          ];
        }
        if (message.type === 'GET_SETTINGS') return { theme: 'light' };
        if (message.type === 'GET_PROJECTS') return [...mockProjects];
        if (message.type === 'GET_CONVERSATIONS') return [...mockConversations];
        if (message.type === 'GET_PROJECT_SOURCES') return [...(mockSources[String(message.projectId)] ?? [])];
        if (message.type === 'GET_PROJECT_KNOWLEDGE_STATUS') return { ok: true, projectId: message.projectId, sources: [], summary: { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 } };
        if (message.type === 'GET_PROJECT_SOURCE_IMPORT_JOBS') return { ok: true, jobs: [] };
        return null;
      });

      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      // WorkspaceConversationChat should receive sourceLang='en-US'
      const chatComp = renderer.root.findByType(WorkspaceConversationChat);
      expect(chatComp.props.sourceLang).toBe('en-US');

      // ChatMessageBubble should receive sourceLang='en-US'
      const bubbles = renderer.root.findAllByType(ChatMessageBubble);
      expect(bubbles.length).toBeGreaterThan(0);
      expect(bubbles[0]!.props.sourceLang).toBe('en-US');

      // Non-empty language fingerprint strictly differs from default empty fingerprint
      const cues = [{ idx: 0, fromMs: 12000, toMs: 15000, content: 'First subtitle line' }];
      const fpWithLang = computeTranscriptFingerprint(cues, 'en-US');
      const fpWithoutLang = computeTranscriptFingerprint(cues, '');
      expect(fpWithLang).not.toBe(fpWithoutLang);
    });
  });

  /* ------------------------------------------------ 4. F3 Responsive Collapse & Manual Storage Override */

  describe('F3 Responsive Collapse & Manual Override (Phase 3)', () => {
    it('right rail does NOT auto-collapse in source route or under viewport < 1280px', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 1200;
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const pane = renderer.root.findByProps({ 'data-testid': 'context-rail-pane' });
      expect(pane.props['data-collapsed']).toBeUndefined();
      expect(pane.props.style.width).toBe(360);
      expect(allByTestId(renderer.root, 'context-rail').length).toBe(1);
    });

    it('reading pane header carries no project pill or retrieval-scope line', async () => {
      window.location.hash = '#/p/p-1/s/src-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-context-pills' })).toHaveLength(0);
      expect(renderer.root.findByProps({ 'data-testid': 'conversation-title' })).toBeDefined();
    });

    it('the right rail opens on project and source pages, and starts folded on conversation pages', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      const pane = () => renderer.root.findByProps({ 'data-testid': 'context-rail-pane' });
      // A project shows what videos it holds.
      expect(pane().props['data-collapsed']).toBeUndefined();
      expect(pane().props.style.width).toBe(360);

      // Moving into a conversation folds it, so the stage has the room.
      await act(async () => {
        renderer.root
          .findByProps({ 'data-testid': 'conversation-nav-item-c-shared', 'data-project-id': 'p-1' })
          .props.onClick();
      });
      expect(pane().props['data-collapsed']).toBe('true');
      expect(pane().props.style.width).toBe(48);

      window.location.hash = '#/c/c-shared';
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(pane().props['data-collapsed']).toBe('true');

      window.location.hash = '#/p/p-1/s/src-1';
      await act(async () => {
        renderer = create(<Workspace />);
      });
      expect(pane().props['data-collapsed']).toBeUndefined();
      expect(pane().props.style.width).toBe(360);
    });

    it('keeps the middle column centred on the window: the root publishes the left rail width it offsets', async () => {
      window.location.hash = '#/c/c-shared';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace />);
      });
      const navWidth = () =>
        renderer.root.find((n) => n.type === 'div' && typeof n.props.style?.['--nav-w'] === 'string').props.style['--nav-w'];
      expect(navWidth()).toBe('248px');
      // The conversation's header, messages and composer all sit in the stage column.
      const detail = renderer.root.findByProps({ 'data-testid': 'conversation-detail' });
      expect(detail.findAll((n) => typeof n.props.className === 'string' && n.props.className.includes('stage-column')).length).toBeGreaterThanOrEqual(3);

      await act(async () => {
        renderer.root.findByProps({ 'data-testid': 'toggle-nav-btn' }).props.onClick();
      });
      expect(allByTestId(renderer.root, 'nav-rail-collapsed')).toHaveLength(1);
      expect(navWidth()).toBe('48px');
    });

    it('manual right rail collapse and expand remains in memory and does not write storage', async () => {
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
      });

      const collapseBtn = renderer.root.findByProps({ 'data-testid': 'collapse-context-rail-btn' });
      const expandedToggleClass = collapseBtn.props.className;
      await act(async () => {
        collapseBtn.props.onClick();
      });
      // Same box in both states, so the toggle does not jump when the rail folds.
      expect(renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' }).props.className).toBe(expandedToggleClass);

      // Now folding — the pane narrows to its toggle, then drops the panel
      const collapsedPane = renderer.root.findByProps({ 'data-testid': 'context-rail-pane' });
      expect(collapsedPane.props['data-collapsed']).toBe('true');
      expect(collapsedPane.props.style.width).toBe(48);
      // Let the fold animation finish so the panel unmounts.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 320));
      });
      expect(allByTestId(renderer.root, 'context-rail')).toHaveLength(0);
      expect(renderer.root.findByProps({ 'data-testid': 'context-rail-pane' }).findAllByType('button')).toHaveLength(1);
      // Must NOT write storage
      expect(chrome.storage.local.set).not.toHaveBeenCalled();

      // Click expand button on collapsed rail
      const expandBtn = renderer.root.findByProps({ 'data-testid': 'expand-context-rail-btn' });
      await act(async () => {
        expandBtn.props.onClick();
      });

      const expandedPane = renderer.root.findByProps({ 'data-testid': 'context-rail-pane' });
      expect(expandedPane.props['data-collapsed']).toBeUndefined();
      expect(expandedPane.props.style.width).toBe(360);
      expect(allByTestId(renderer.root, 'context-rail')).toHaveLength(1);
    });

    it('auto-collapses left navigation under < 1024px with toggle-nav-btn available', async () => {
      (window as unknown as { innerWidth: number }).innerWidth = 900;
      window.location.hash = '#/p/p-1';
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(<Workspace initialRightRailCollapsed={false} />);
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

  });
});

describe('pickLatestAssistantReferences — citation highlight source of truth', () => {
  function assistant(refs: MessageReference[]): ChatEntry {
    return { role: 'assistant', text: 'a', reasoning: '', tools: [], progress: null, pending: false, references: refs };
  }
  function user(): ChatEntry {
    return { role: 'user', text: 'q', reasoning: '', tools: [], progress: null, pending: false, references: [] };
  }
  const refA: MessageReference = {
    id: 'knowledge:chk-a',
    kind: 'video',
    sourceId: 'src-1',
    chunkId: 'chk-a',
    title: 'P3 ref / reactive',
    url: 'https://www.bilibili.com/video/BV1x?p=3',
    fromMs: 252000,
    toMs: 303000,
  };

  it('returns the references of the last assistant entry', () => {
    expect(pickLatestAssistantReferences([user(), assistant([refA])])).toEqual([refA]);
  });

  it('keeps the latest answer references while a new user question is pending', () => {
    // Regression: reading only entries[last] blanked every highlight the moment
    // the user sent a follow-up, before the next answer arrived.
    expect(pickLatestAssistantReferences([user(), assistant([refA]), user()])).toEqual([refA]);
  });

  it('prefers the newest assistant entry when several carry references', () => {
    const refB: MessageReference = { ...refA, id: 'knowledge:chk-b', chunkId: 'chk-b' };
    expect(pickLatestAssistantReferences([assistant([refA]), user(), assistant([refB])])).toEqual([refB]);
  });

  it('returns an empty array for no entries and for user-only entries', () => {
    expect(pickLatestAssistantReferences([])).toEqual([]);
    expect(pickLatestAssistantReferences([user(), user()])).toEqual([]);
  });

  it('returns an empty array when the latest assistant entry cites nothing', () => {
    expect(pickLatestAssistantReferences([assistant([refA]), user(), assistant([])])).toEqual([]);
  });
});
