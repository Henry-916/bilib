import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Source } from '@/core/domain';
import type { Conversation, ImportProjectSourceResult } from '@/core/messaging';
import { Home } from './Home';

describe('Home Component (Phase 4 Home/D6/F4)', () => {
  let sendMock: ReturnType<typeof vi.fn>;
  let tabsQueryMock: ReturnType<typeof vi.fn>;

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

  const mockSourcesP1: Source[] = [
    {
      id: 'source:video:youtube:vid-1',
      type: 'video',
      canonicalKey: 'video:youtube:vid-1',
      title: '架构设计核心原则',
      url: 'https://www.youtube.com/watch?v=vid-1',
      video: { tid: 'youtube', vid: 'vid-1' },
      createdAt: 50000,
      updatedAt: 50000,
    },
    {
      id: 'source:video:bilibili:shared-1',
      type: 'video',
      canonicalKey: 'video:bilibili:shared-1',
      title: '共享视频讲座',
      url: 'https://www.bilibili.com/video/shared-1',
      video: { tid: 'bilibili', vid: 'shared-1' },
      createdAt: 70000,
      updatedAt: 70000,
    },
  ];

  const mockSourcesP2: Source[] = [
    {
      id: 'source:video:bilibili:shared-1',
      type: 'video',
      canonicalKey: 'video:bilibili:shared-1',
      title: '共享视频讲座',
      url: 'https://www.bilibili.com/video/shared-1',
      video: { tid: 'bilibili', vid: 'shared-1' },
      createdAt: 70000,
      updatedAt: 70000,
    },
    {
      id: 'source:video:bilibili:vid-2',
      type: 'video',
      canonicalKey: 'video:bilibili:vid-2',
      title: '大模型微调入门',
      url: 'https://www.bilibili.com/video/vid-2',
      video: { tid: 'bilibili', vid: 'vid-2' },
      createdAt: 60000,
      updatedAt: 60000,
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
      updatedAt: 80000,
    },
    {
      id: 'c-2',
      title: '大模型微调问答',
      scope: 'global',
      video: null,
      videoKey: null,
      projectIds: ['p-2'],
      status: 'active',
      createdAt: 40000,
      updatedAt: 75000,
    },
  ];

  beforeEach(() => {
    tabsQueryMock = vi.fn(async () => [
      { id: 101, url: 'https://www.youtube.com/watch?v=active-1', title: 'YouTube 活动视频' },
    ]);

    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
        case 'GET_VIDEO_STATE':
          return {
            video: {
              tid: 'youtube',
              vid: 'active-1',
              url: 'https://www.youtube.com/watch?v=active-1',
              title: 'YouTube 活动视频',
              durationMs: 120000,
            },
            transcript: null,
            currentMs: 0,
          };
        case 'GET_PROJECT_SOURCES':
          if (message.projectId === 'p-1') return mockSourcesP1;
          if (message.projectId === 'p-2') return mockSourcesP2;
          return [];
        case 'GET_PROJECT_SOURCE_KNOWLEDGE_STATUS':
          return {
            ok: true,
            projectId: message.projectId,
            sources: [
              {
                sourceId: 'source:video:youtube:vid-1',
                readiness: 'ready',
                counts: { chunks: 10, completedChunks: 10, vectors: 10 },
              },
              {
                sourceId: 'source:video:bilibili:shared-1',
                readiness: 'ready',
                counts: { chunks: 5, completedChunks: 5, vectors: 5 },
              },
              {
                sourceId: 'source:video:bilibili:vid-2',
                readiness: 'indexing',
                counts: { chunks: 8, completedChunks: 4, vectors: 4 },
              },
            ],
            summary: {
              projectId: message.projectId,
              totalSources: 2,
              readySources: 1,
              indexingSources: 0,
              pendingSources: 1,
              failedSources: 0,
              needsSourceContentSources: 0,
              ready: 1,
              pending: 1,
              indexing: 0,
              failed: 0,
              needsSourceContent: 0,
              total: 2,
            },
          };
        case 'ADD_VIDEO_TO_PROJECT':
          return {
            id: `source:video:${(message.video as { tid: string }).tid}:${(message.video as { vid: string }).vid}`,
            type: 'video',
            canonicalKey: `video:${(message.video as { tid: string }).tid}:${(message.video as { vid: string }).vid}`,
            title: (message.video as { title: string }).title,
            url: (message.video as { url: string }).url,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
        case 'IMPORT_PROJECT_SOURCE':
          return {
            ok: true,
            status: 'indexed',
            operationId: message.operationId,
            projectId: message.projectId,
            sourceId: message.sourceId,
          } as ImportProjectSourceResult;
        default:
          return null;
      }
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
      },
      tabs: {
        query: tabsQueryMock,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /* ------------------------------------------------ 1. Section Visibility */

  describe('Home Route and Section Visibility', () => {
    it('renders top quick actions, 继续学习, and 我的项目 grid when items exist', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={mockConversations}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-create-project-btn' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-import-active-tab-btn' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-continue-learning-section' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-my-projects-section' }).length).toBe(1);
    });

    it('completely hides 继续学习 section when there are no conversations and no sources', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={[]}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'workspace-home' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-create-project-btn' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-my-projects-section' }).length).toBe(1);
      // Hidden when empty: never padded
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-continue-learning-section' }).length).toBe(0);
    });
  });

  /* ------------------------------------------------ 2. Four-Item Cap & Order */

  describe('Continue Learning 4-Item Cap, Order & Deduplication', () => {
    it('caps continue items at 4, orders by updatedAt descending, and never pads placeholders', async () => {
      // 2 conversations + 3 unique sources = 5 candidates total
      // C1: 80000 (c-1)
      // C2: 75000 (c-2)
      // S_shared: 70000 (shared-1)
      // S_vid2: 60000 (vid-2)
      // S_vid1: 50000 (vid-1)
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={mockConversations}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const continueSection = renderer.root.findByProps({
        'data-testid': 'home-continue-learning-section',
      });
      const cards = continueSection.findAllByType('button');
      // Exactly 4 items (capped at 4)
      expect(cards.length).toBe(4);

      // Verify order by updatedAt descending:
      // 1st: c-1 (80000)
      expect(cards[0]?.props['data-testid']).toBe('home-continue-conversation-c-1');
      // 2nd: c-2 (75000)
      expect(cards[1]?.props['data-testid']).toBe('home-continue-conversation-c-2');
      // 3rd: source:video:bilibili:shared-1 (70000)
      expect(cards[2]?.props['data-testid']).toBe('home-continue-source-source:video:bilibili:shared-1');
      // 4th: source:video:bilibili:vid-2 (60000)
      expect(cards[3]?.props['data-testid']).toBe('home-continue-source-source:video:bilibili:vid-2');

      // 5th item (vid-1, 50000) is excluded due to cap 4
      expect(
        renderer.root.findAllByProps({
          'data-testid': 'home-continue-source-source:video:youtube:vid-1',
        }).length,
      ).toBe(0);
    });

    it('deduplicates shared sources across projects with combined project names and deterministic route project id', async () => {
      let renderer!: ReactTestRenderer;
      const onNavigate = vi.fn();

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={onNavigate}
            onCreateProject={vi.fn()}
          />,
        );
      });

      // shared-1 is present in both p-1 and p-2, but should only render once
      const sharedCards = renderer.root.findAllByProps({
        'data-testid': 'home-continue-source-source:video:bilibili:shared-1',
      });
      expect(sharedCards.length).toBe(1);

      // Owning project names combined (全栈架构演进、大语言模型实战)
      const card = sharedCards[0]!;
      expect(card.findByProps({ title: '全栈架构演进、大语言模型实战' })).toBeDefined();

      // Click routes deterministically to p-1 (alphabetically first project id)
      await act(async () => {
        card.props.onClick();
      });

      expect(onNavigate).toHaveBeenCalledWith({
        type: 'source',
        projectId: 'p-1',
        sourceId: 'source:video:bilibili:shared-1',
      });
    });

    it('renders exactly 2 cards without padding when only 2 items exist', async () => {
      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={[]}
            conversations={mockConversations}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const continueSection = renderer.root.findByProps({
        'data-testid': 'home-continue-learning-section',
      });
      const cards = continueSection.findAllByType('button');
      // Exactly 2 items, never padded to 4
      expect(cards.length).toBe(2);
    });
  });

  /* ------------------------------------------------ 3. Navigation */

  describe('Conversation and Source Navigation', () => {
    it('clicking conversation card navigates to #/c/{id}', async () => {
      const onNavigate = vi.fn();
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={mockConversations}
            onNavigate={onNavigate}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const convCard = renderer.root.findByProps({
        'data-testid': 'home-continue-conversation-c-1',
      });

      await act(async () => {
        convCard.props.onClick();
      });

      expect(onNavigate).toHaveBeenCalledWith({
        type: 'conversation',
        id: 'c-1',
      });
    });

    it('clicking source card navigates to #/p/{projectId}/s/{sourceId}', async () => {
      const onNavigate = vi.fn();
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={onNavigate}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const sourceCard = renderer.root.findByProps({
        'data-testid': 'home-continue-source-source:video:bilibili:vid-2',
      });

      await act(async () => {
        sourceCard.props.onClick();
      });

      expect(onNavigate).toHaveBeenCalledWith({
        type: 'source',
        projectId: 'p-2',
        sourceId: 'source:video:bilibili:vid-2',
      });
    });
  });

  /* ------------------------------------------------ 4. Project Card & Create CTA */

  describe('Project Card & Create CTA', () => {
    it('clicking project card navigates to #/p/{id}', async () => {
      const onNavigate = vi.fn();
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={onNavigate}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const p1Card = renderer.root.findByProps({
        'data-testid': 'home-project-card-p-1',
      });

      await act(async () => {
        p1Card.props.onClick();
      });

      expect(onNavigate).toHaveBeenCalledWith({
        type: 'project',
        id: 'p-1',
      });
    });

    it('quick action and trailing card trigger onCreateProject', async () => {
      const onCreateProject = vi.fn();
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={onCreateProject}
          />,
        );
      });

      // Quick action [+ 新建项目]
      const quickActionBtn = renderer.root.findByProps({
        'data-testid': 'home-create-project-btn',
      });
      await act(async () => {
        quickActionBtn.props.onClick();
      });
      expect(onCreateProject).toHaveBeenCalledTimes(1);

      // Trailing create card in project grid
      const trailingCard = renderer.root.findByProps({
        'data-testid': 'home-create-project-card',
      });
      await act(async () => {
        trailingCard.props.onClick();
      });
      expect(onCreateProject).toHaveBeenCalledTimes(2);
    });

    it('project card displays project name, source count, and readiness status', async () => {
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const p1Card = renderer.root.findByProps({
        'data-testid': 'home-project-card-p-1',
      });
      expect(p1Card.findByType('h3').children).toContain('全栈架构演进');

      const count = renderer.root.findByProps({
        'data-testid': 'home-project-sources-count-p-1',
      });
      expect(count.children).toContain('2 个来源');

      const readiness = renderer.root.findByProps({
        'data-testid': 'home-project-readiness-p-1',
      });
      expect(readiness.children).toContain('1 个可检索 · 1 个待处理');
    });
  });

  /* ------------------------------------------------ 5. Active Tab Probe & Import Flow */

  describe('Active Tab Probe & Import Flow', () => {
    it('disables import button and shows clear disabled reason when no active video is detected', async () => {
      sendMock.mockImplementation(async (message: { type: string }) => {
        if (message.type === 'GET_VIDEO_STATE') {
          return { video: null, transcript: null, currentMs: 0 };
        }
        return null;
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const importBtn = renderer.root.findByProps({
        'data-testid': 'home-import-active-tab-btn',
      });
      expect(importBtn.props.disabled).toBe(true);

      const disabledReason = renderer.root.findByProps({
        'data-testid': 'home-import-disabled-reason',
      });
      expect(disabledReason.children).toContain('当前页面无可用视频');
    });

    it('disables import button when active video is from unsupported platform', async () => {
      sendMock.mockImplementation(async (message: { type: string }) => {
        if (message.type === 'GET_VIDEO_STATE') {
          return {
            video: {
              tid: 'vimeo' as unknown as 'youtube',
              vid: 'v-1',
              url: 'https://vimeo.com/123',
              title: 'Vimeo Video',
              durationMs: 60000,
            },
            transcript: null,
            currentMs: 0,
          };
        }
        return null;
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const importBtn = renderer.root.findByProps({
        'data-testid': 'home-import-active-tab-btn',
      });
      expect(importBtn.props.disabled).toBe(true);

      const disabledReason = renderer.root.findByProps({
        'data-testid': 'home-import-disabled-reason',
      });
      expect(disabledReason.children).toContain('仅支持 YouTube 与 Bilibili 视频');
    });

    it('handles missing chrome.tabs gracefully without crashing', async () => {
      vi.stubGlobal('chrome', {
        runtime: { sendMessage: sendMock },
      });

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
          />,
        );
      });

      const importBtn = renderer.root.findByProps({
        'data-testid': 'home-import-active-tab-btn',
      });
      expect(importBtn.props.disabled).toBe(true);
      const disabledReason = renderer.root.findByProps({
        'data-testid': 'home-import-disabled-reason',
      });
      expect(disabledReason.children).toContain('当前环境不支持标签页检测');
    });

    it('supported active video enables import, opens chooser, and completes ADD_VIDEO_TO_PROJECT and IMPORT_PROJECT_SOURCE workflow', async () => {
      const onRefresh = vi.fn();
      let renderer!: ReactTestRenderer;

      await act(async () => {
        renderer = create(
          <Home
            projects={mockProjects}
            conversations={[]}
            onNavigate={vi.fn()}
            onCreateProject={vi.fn()}
            onRefresh={onRefresh}
          />,
        );
      });

      const importBtn = renderer.root.findByProps({
        'data-testid': 'home-import-active-tab-btn',
      });
      expect(importBtn.props.disabled).toBe(false);

      // 1. Click [导入当前标签页] opens project chooser modal
      await act(async () => {
        importBtn.props.onClick();
      });

      const modal = renderer.root.findByProps({
        'data-testid': 'home-project-chooser-modal',
      });
      expect(modal).toBeDefined();

      // 2. Select project p-2
      const select = renderer.root.findByProps({
        'data-testid': 'home-project-chooser-select',
      });
      await act(async () => {
        select.props.onChange({ target: { value: 'p-2' } });
      });

      // 3. Confirm import
      const confirmBtn = renderer.root.findByProps({
        'data-testid': 'home-project-chooser-confirm',
      });

      await act(async () => {
        await confirmBtn.props.onClick();
      });

      // Verify ADD_VIDEO_TO_PROJECT was sent with p-2 and active video
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ADD_VIDEO_TO_PROJECT',
          projectId: 'p-2',
          video: expect.objectContaining({ vid: 'active-1', tid: 'youtube' }),
        }),
      );

      // Verify single-source IMPORT_PROJECT_SOURCE workflow was triggered with unique operationId
      expect(sendMock).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'IMPORT_PROJECT_SOURCE',
          projectId: 'p-2',
          sourceId: 'source:video:youtube:active-1',
          operationId: expect.stringMatching(/^home-import-/),
        }),
      );

      // Verify success feedback
      const successNotice = renderer.root.findByProps({
        'data-testid': 'home-import-success',
      });
      expect(successNotice).toBeDefined();
      expect(successNotice.findByType('span').children).toContain(
        '导入成功！已加入项目并建立索引',
      );

      // Verify onRefresh was invoked to update parent state
      expect(onRefresh).toHaveBeenCalled();
    });
  });
});
