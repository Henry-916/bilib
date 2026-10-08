import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Source } from '@/core/domain';
import type { Conversation } from '@/core/messaging';
import { Home } from './Home';

describe('Home Component (Phase 5.1 / D6 / §0 P5.1)', () => {
  let sendMock: ReturnType<typeof vi.fn>;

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
    sendMock = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      switch (message.type) {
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
        default:
          return null;
      }
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMock,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /* ------------------------------------------------ 1. Section Visibility */

  describe('Home Route and Layout Visibility', () => {
    it('renders no top create button, only the projects grid without continue-learning or import-active-tab', async () => {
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
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-create-project-btn' }).length).toBe(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-my-projects-section' }).length).toBe(1);

      // Verify retired continue-learning section & import active tab button are not rendered
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-continue-learning-section' }).length).toBe(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-import-active-tab-btn' }).length).toBe(0);
    });

    it('renders empty projects state with create project actions', async () => {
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
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-create-project-btn' }).length).toBe(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-create-project-card' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-my-projects-section' }).length).toBe(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-continue-learning-section' }).length).toBe(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-import-active-tab-btn' }).length).toBe(0);
    });
  });

  /* ------------------------------------------------ 2. Navigation */

  describe('Project Navigation & Actions', () => {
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

    it('trailing create card triggers onCreateProject', async () => {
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

      // Trailing dashed create card in grid
      const trailingCard = renderer.root.findByProps({
        'data-testid': 'home-create-project-card',
      });
      await act(async () => {
        trailingCard.props.onClick();
      });
      expect(onCreateProject).toHaveBeenCalledTimes(1);
    });
  });

  /* ------------------------------------------------ 3. Card Specs (P5.1) */

  describe('Project Card Specs (§3.3: 18px serif, N sources + M conversations, readiness progress, recent activity)', () => {
    it('renders project title with 18px and font-serif', async () => {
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

      const titleEl = renderer.root.findByProps({
        'data-testid': 'home-project-title-p-1',
      });
      expect(titleEl.children).toContain('全栈架构演进');
      expect(titleEl.props.className).toContain('text-[18px]');
      expect(titleEl.props.className).toContain('font-serif');
    });

    it('displays {N} 个来源 · {M} 段会话', async () => {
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

      const sourcesCountP1 = renderer.root.findByProps({
        'data-testid': 'home-project-sources-count-p-1',
      });
      expect(sourcesCountP1.children).toContain('2 个来源');

      const conversationsCountP1 = renderer.root.findByProps({
        'data-testid': 'home-project-conversations-count-p-1',
      });
      expect(conversationsCountP1.children).toContain('1 段会话');

      const statsP1 = renderer.root.findByProps({
        'data-testid': 'home-project-stats-p-1',
      });
      expect(statsP1).toBeDefined();
    });

    it('keeps cards compact: no readiness bar or recent-activity row', async () => {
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
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-project-readiness-progress-p-1' })).toHaveLength(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'home-project-recent-activity-p-1' })).toHaveLength(0);
    });
  });
});
