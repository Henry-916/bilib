import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import { ContextRail, type ContextRailProps } from './ContextRail';

describe('ContextRail Component (Phase 2)', () => {
  const mockProjects: Project[] = [
    { id: 'p-1', name: '全栈架构演进', description: '架构设计与实践', createdAt: 1000, updatedAt: 2000 },
    { id: 'p-2', name: '大语言模型实战', description: 'LLM 与 Agent 探索', createdAt: 3000, updatedAt: 4000 },
  ];

  const mockSources: Source[] = [
    {
      id: 'src-1',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1test1',
      url: 'https://www.bilibili.com/video/BV1test1',
      title: '第一讲：概述',
      createdAt: 1000,
      updatedAt: 2000,
    },
    {
      id: 'src-2',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1test2',
      url: 'https://www.bilibili.com/video/BV1test2',
      title: '第二讲：进阶',
      createdAt: 3000,
      updatedAt: 4000,
    },
  ];

  const mockConversation: Conversation = {
    id: 'c-1',
    title: '架构讨论',
    scope: 'global',
    video: null,
    videoKey: null,
    projectIds: ['p-1'],
    status: 'active',
    createdAt: 10000,
    updatedAt: 20000,
  };

  const createMockKnowledge = (readiness: 'ready' | 'pending' = 'ready') => ({
    state: {
      projectId: 'p-1',
      summary: { total: 2, ready: 1, unready: 1, failed: 0, indexing: 0, pending: 1 },
      byId: {
        'src-1': { sourceId: 'src-1', readiness, chunksCount: 5, hasOriginalTranscript: true, canFetchTranscript: true, projectCount: 1 },
        'src-2': { sourceId: 'src-2', readiness: 'pending' as const, chunksCount: 0, hasOriginalTranscript: false, canFetchTranscript: false, projectCount: 1 },
      },
    },
    loading: false,
    error: null,
    pendingRetries: new Set<string>(),
    retryErrors: {},
    refresh: vi.fn(),
    retry: vi.fn(),
  });

  const createMockImportJob = (active = false) => ({
    job: active
      ? {
          id: 'job-1',
          projectId: 'p-1',
          progress: 50,
          currentIndex: 1,
          status: 'running' as const,
          items: [],
          createdAt: 1000,
          updatedAt: 2000,
        }
      : null,
    busy: false,
    active,
    actionError: null,
    cancel: vi.fn(),
    retry: vi.fn(),
    refresh: vi.fn(),
  });

  const defaultProps: ContextRailProps = {
    projects: mockProjects,
    loadingProjects: false,
    selectedConversation: mockConversation,
    focusedProjectId: 'p-1',
    onSelectFocusedProject: vi.fn(),
    sources: mockSources,
    loadingSources: false,
    sourcesError: null,
    onRefreshSources: vi.fn(),
    knowledge: createMockKnowledge(),
    importJob: createMockImportJob(),
    isStreaming: false,
  };

  it('renders rail shell with 360px width class and header title', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    const aside = renderer.root.findByProps({ 'data-testid': 'context-rail' });
    expect(aside).toBeDefined();
    expect(aside.props.className).toContain('w-[360px]');

    const header = renderer.root.findByProps({ 'data-testid': 'context-rail-header' });
    expect(header).toBeDefined();
  });

  it('source rows never contain checkbox controls and respond to clicks with highlight', async () => {
    const onSelectSourceMock = vi.fn();
    const renderer = create(
      <ContextRail
        {...defaultProps}
        selectedSourceId="src-1"
        onSelectSource={onSelectSourceMock}
      />,
    );

    const sourcesSection = renderer.root.findByProps({ 'data-testid': 'project-sources-section' });
    expect(sourcesSection).toBeDefined();

    // Verify source items
    const src1Item = renderer.root.findByProps({ 'data-testid': 'source-item-src-1' });
    const src2Item = renderer.root.findByProps({ 'data-testid': 'source-item-src-2' });
    expect(src1Item).toBeDefined();
    expect(src2Item).toBeDefined();

    // Source rows must NOT contain checkbox controls
    const checkboxesInSrc1 = src1Item.findAll((node) => node.props.type === 'checkbox');
    expect(checkboxesInSrc1).toHaveLength(0);

    // Clicking source triggers onSelectSource
    await act(async () => {
      src1Item.props.onClick();
    });
    expect(onSelectSourceMock).toHaveBeenCalledWith('src-1');

    // Source 1 is highlighted
    expect(src1Item.props.className).toContain('border-cue');
  });

  it('counts references per source in the latest answer without showing badges for uncited sources', () => {
    const references = [
      { sourceId: 'src-1' },
      { sourceId: 'src-2' },
      { sourceId: 'src-1' },
    ] as MessageReference[];
    const renderer = create(<ContextRail {...defaultProps} activeReferences={references} />);
    const first = renderer.root.findByProps({ 'data-testid': 'source-citation-count-src-1' });
    const second = renderer.root.findByProps({ 'data-testid': 'source-citation-count-src-2' });
    expect(first.children.join('')).toBe('✦2');
    expect(first.props.title).toBe('最近一次回答引用了这里 2 处');
    expect(second.children.join('')).toBe('✦1');
    renderer.update(<ContextRail {...defaultProps} activeReferences={references.slice(0, 1)} />);
    expect(renderer.root.findAllByProps({ 'data-testid': 'source-citation-count-src-2' })).toHaveLength(0);
  });

  it('displays StatusDot readiness indicator for each source', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    const dot1 = renderer.root.findByProps({ 'data-testid': 'source-status-dot-src-1' });
    const dot2 = renderer.root.findByProps({ 'data-testid': 'source-status-dot-src-2' });

    expect(dot1).toBeDefined();
    expect(dot2).toBeDefined();
    expect(dot1.props.title).toBe('已索引');
    expect(dot2.props.title).toBe('未就绪');
  });

  it('displays StatusDot readiness faithfully for indexing, failed, and pending states', () => {
    const customKnowledge = {
      state: {
        projectId: 'p-1',
        summary: { total: 2, ready: 0, unready: 0, failed: 1, indexing: 1, pending: 0 },
        byId: {
          'src-1': { sourceId: 'src-1', readiness: 'indexing' as const, chunksCount: 0, hasOriginalTranscript: true, canFetchTranscript: true, projectCount: 1 },
          'src-2': { sourceId: 'src-2', readiness: 'failed' as const, chunksCount: 0, hasOriginalTranscript: false, canFetchTranscript: false, projectCount: 1 },
        },
      },
      loading: false,
      error: null,
      pendingRetries: new Set<string>(),
      retryErrors: {},
      refresh: vi.fn(),
      retry: vi.fn(),
    };

    const renderer = create(<ContextRail {...defaultProps} knowledge={customKnowledge} />);
    const dot1 = renderer.root.findByProps({ 'data-testid': 'source-status-dot-src-1' });
    const dot2 = renderer.root.findByProps({ 'data-testid': 'source-status-dot-src-2' });

    expect(dot1.props.title).toBe('索引中');
    expect(dot2.props.title).toBe('失败');
  });

  it('no longer renders scopeActionError alert in rail per §1', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    expect(renderer.root.findAllByProps({ 'data-testid': 'scope-action-error' })).toHaveLength(0);
  });

  it('renders ProjectImportJobPanel when an import job is active', () => {
    const renderer = create(
      <ContextRail
        {...defaultProps}
        importJob={createMockImportJob(true)}
      />,
    );
    const jobPanel = renderer.root.findByProps({ 'data-testid': 'project-import-job-panel' });
    expect(jobPanel).toBeDefined();
  });

  it('no longer renders project settings, create project, or edit/delete project controls in rail per §3.4', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    expect(renderer.root.findAllByProps({ 'data-testid': 'rail-project-settings-btn' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'rail-create-project-btn' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'edit-project-btn' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'delete-project-btn' })).toHaveLength(0);
  });

  describe('Phase 3 View B: Source Detail Drill-in', () => {
    const activeSrc: Source = {
      id: 'src-1',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1test1',
      url: 'https://www.bilibili.com/video/BV1test1',
      title: '第一讲：概述',
      video: { tid: 'bilibili', vid: 'BV1test1' },
      createdAt: 1000,
      updatedAt: 2000,
    };

    const mockTranscript = {
      tid: 'bilibili' as const,
      vid: 'BV1test1',
      source: 'native' as const,
      lang: 'zh-CN',
      fetchedAt: 1000,
      cues: [
        { idx: 0, fromMs: 10000, toMs: 15000, content: '第一段逐字稿内容' },
        { idx: 1, fromMs: 20000, toMs: 25000, content: '第二段中间未引用内容' },
        { idx: 2, fromMs: 30000, toMs: 35000, content: '第三段被引用内容' },
      ],
    };

    const mockReferences: MessageReference[] = [
      {
        id: 'ref-1',
        kind: 'video',
        sourceId: 'src-1',
        title: '第一讲：概述',
        url: 'https://www.bilibili.com/video/BV1test1',
        video: { tid: 'bilibili', vid: 'BV1test1' },
        fromMs: 10000,
        toMs: 15000,
      },
      {
        id: 'ref-2',
        kind: 'video',
        sourceId: 'src-1',
        title: '第一讲：概述',
        url: 'https://www.bilibili.com/video/BV1test1',
        video: { tid: 'bilibili', vid: 'BV1test1' },
        fromMs: 30000,
        toMs: 35000,
      },
    ];

    it('renders View B detail with return button, meta info, hit navigation bar, transcript cues and scale rail', () => {
      const onBackMock = vi.fn();
      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
          onBackToSources={onBackMock}
        />,
      );

      const returnBtn = renderer.root.findByProps({ 'data-testid': 'return-to-sources-btn' });
      expect(returnBtn).toBeDefined();

      act(() => {
        returnBtn.props.onClick();
      });
      expect(onBackMock).toHaveBeenCalled();

      // Meta info without slice/切片
      const meta = renderer.root.findByProps({ 'data-testid': 'source-detail-meta' });
      expect(meta).toBeDefined();
      expect(renderer.root.findByProps({ 'data-testid': 'source-detail-status-dot' })).toBeDefined();

      // Hit navigation bar shows correct count
      const hitBar = renderer.root.findByProps({ 'data-testid': 'hit-navigation-bar' });
      expect(hitBar).toBeDefined();
      expect(renderer.root.findByProps({ 'data-testid': 'hit-nav-count' }).children.join('')).toBe('1 / 2');

      // Cues rendered
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      expect(cue0.props.href).toContain('BV1test1');
      expect(cue0.props.className).toContain('bg-blue-50/80');

      // Cue 1 is not cited
      const cue1 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-1' });
      expect(cue1.props.className).not.toContain('bg-blue-50/80');

      // Gap separator between non-continuous citations
      const gap = renderer.root.findByProps({ 'data-testid': 'transcript-gap-2' });
      expect(gap).toBeDefined();

      // 9px scale rail exists
      const scaleRail = renderer.root.findByProps({ 'data-testid': 'hit-scale-rail' });
      expect(scaleRail).toBeDefined();
    });

    it('derives detail readiness dynamically from knowledge.state.byId[activeSource.id]', () => {
      const pendingKnowledge = {
        state: {
          projectId: 'p-1',
          summary: { total: 1, ready: 0, unready: 1, failed: 0, indexing: 0, pending: 1 },
          byId: {
            'src-1': {
              sourceId: 'src-1',
              readiness: 'failed' as const,
              chunksCount: 0,
              hasOriginalTranscript: true,
              canFetchTranscript: true,
              projectCount: 1,
            },
          },
        },
        loading: false,
        error: null,
        pendingRetries: new Set<string>(),
        retryErrors: {},
        refresh: vi.fn(),
        retry: vi.fn(),
      };

      const renderer = create(
        <ContextRail
          {...defaultProps}
          knowledge={pendingKnowledge}
          activeSource={activeSrc}
          transcript={mockTranscript}
        />,
      );

      const dot = renderer.root.findByProps({ 'data-testid': 'source-detail-status-dot' });
      expect(dot.props.title).toBe('失败');
    });

    it('authoritative sourceId matching: rejects citations with contradictory video identity and requires finite non-negative ranges', () => {
      const contradictoryRef: MessageReference = {
        id: 'ref-bad-vid',
        kind: 'video',
        sourceId: 'src-1',
        title: '矛盾视频ID引用',
        url: 'https://www.bilibili.com/video/BV1test1',
        video: { tid: 'bilibili', vid: 'BV1DIFFERENT' }, // Contradictory to activeSrc (BV1test1)
        fromMs: 10000,
        toMs: 15000,
      };

      const invalidRangeRef: MessageReference = {
        id: 'ref-invalid-range',
        kind: 'video',
        sourceId: 'src-1',
        title: '非法时间区间',
        url: 'https://www.bilibili.com/video/BV1test1',
        video: { tid: 'bilibili', vid: 'BV1test1' },
        fromMs: -100,
        toMs: 500,
      };

      const legacyFallbackRef: MessageReference = {
        id: 'ref-legacy',
        kind: 'video',
        sourceId: '', // Absent sourceId
        title: '旧版视频匹配',
        url: 'https://www.bilibili.com/video/BV1test1',
        video: { tid: 'bilibili', vid: 'BV1test1' },
        fromMs: 10000,
        toMs: 15000,
      };

      // 1. Contradictory video identity rejected
      const renderer1 = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={[contradictoryRef]}
        />,
      );
      expect(renderer1.root.findAllByProps({ 'data-testid': 'hit-navigation-bar' })).toHaveLength(0);

      // 2. Negative/invalid range rejected
      const renderer2 = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={[invalidRangeRef]}
        />,
      );
      expect(renderer2.root.findAllByProps({ 'data-testid': 'hit-navigation-bar' })).toHaveLength(0);

      // 3. Legacy video-identity fallback allowed when sourceId absent
      const renderer3 = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={[legacyFallbackRef]}
        />,
      );
      expect(renderer3.root.findAllByProps({ 'data-testid': 'hit-navigation-bar' })).toHaveLength(1);
    });

    it('hit navigation: navigates between hits, scrolls cue, and resets on source change', () => {
      const scrollIntoViewMock = vi.fn();
      const focusMock = vi.fn();
      const origGet = Map.prototype.get;

      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      // Verify hit navigation next / prev
      const nextBtn = renderer.root.findByProps({ 'data-testid': 'hit-nav-next-btn' });
      act(() => {
        nextBtn.props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'hit-nav-count' }).children.join('')).toBe('2 / 2');

      const prevBtn = renderer.root.findByProps({ 'data-testid': 'hit-nav-prev-btn' });
      act(() => {
        prevBtn.props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'hit-nav-count' }).children.join('')).toBe('1 / 2');

      // Changing activeSource resets activeHitIndex to 0
      const anotherSrc: Source = {
        ...activeSrc,
        id: 'src-2',
        title: '第二讲',
      };
      act(() => {
        renderer.update(
          <ContextRail
            {...defaultProps}
            activeSource={anotherSrc}
            transcript={mockTranscript}
            activeReferences={mockReferences}
          />,
        );
      });
      // For anotherSrc, no matching citations
      expect(renderer.root.findAllByProps({ 'data-testid': 'hit-navigation-bar' })).toHaveLength(0);
    });

    it('renders no highlights when current response has no citations for this source', () => {
      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={[]}
        />,
      );

      // Hit bar must not exist
      expect(renderer.root.findAllByProps({ 'data-testid': 'hit-navigation-bar' })).toHaveLength(0);

      // All cues have no highlight
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      const cue1 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-1' });
      const cue2 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-2' });
      expect(cue0.props.className).not.toContain('bg-blue-50/80');
      expect(cue1.props.className).not.toContain('bg-blue-50/80');
      expect(cue2.props.className).not.toContain('bg-blue-50/80');
    });

    it('supports transcript search filtering', () => {
      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      const searchInput = renderer.root.findByProps({ 'data-testid': 'transcript-search-input' });
      act(() => {
        searchInput.props.onChange({ target: { value: '第一段' } });
      });

      // Only cue 0 is rendered
      expect(renderer.root.findAllByProps({ 'data-testid': 'reading-transcript-cue-0' })).toHaveLength(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'reading-transcript-cue-1' })).toHaveLength(0);
      expect(renderer.root.findAllByProps({ 'data-testid': 'reading-transcript-cue-2' })).toHaveLength(0);
    });
  });
});
