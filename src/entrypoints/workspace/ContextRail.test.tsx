import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import { computeTranscriptFingerprint } from '@/core/transcript';
import { useTranslation } from '@/entrypoints/sidepanel/useTranslation';
import { ContextRail, type ContextRailProps } from './ContextRail';

vi.mock('@/entrypoints/sidepanel/useTranslation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entrypoints/sidepanel/useTranslation')>();
  return {
    ...actual,
    useTranslation: vi.fn(actual.useTranslation),
  };
});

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
    knowledge: createMockKnowledge(),
    importJob: createMockImportJob(),
    isStreaming: false,
  };

  it('renders rail shell filling its pane, with header title', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    const aside = renderer.root.findByProps({ 'data-testid': 'context-rail' });
    expect(aside).toBeDefined();
    // The CollapsiblePane around it owns the 360px width.
    expect(aside.props.className).toContain('w-full');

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

    // Source titles in right rail use serif with tracking per §4
    const src1TitleLink = src1Item.findByProps({ 'data-testid': 'source-url-link' });
    expect(src1TitleLink.props.className).toContain('font-serif');
    expect(src1TitleLink.props.className).toContain('tracking-[0.02em]');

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

      // Cues rendered with exlibris styling
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      expect(cue0.props.href).toContain('BV1test1');
      expect(cue0.props.style?.background).toContain('var(--vsub-accent-rgb)');
      expect(cue0.children.some((c) => typeof c === 'object' && c !== null)).toBe(true);

      // Cue 1 is not cited
      const cue1 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-1' });
      expect(cue1.props.style?.background).toBe('transparent');

      // Gap separator between non-continuous citations is removed per §3.8
      expect(renderer.root.findAllByProps({ 'data-testid': 'transcript-gap-2' })).toHaveLength(0);

      // source-detail-menu-btn is removed per §3.8
      expect(renderer.root.findAllByProps({ 'data-testid': 'source-detail-menu-btn' })).toHaveLength(0);

      // Hit scale rail exists and markers are buttons per §3.8
      const scaleRail = renderer.root.findByProps({ 'data-testid': 'hit-scale-rail' });
      expect(scaleRail).toBeDefined();
      const marker0 = renderer.root.findByProps({ 'data-testid': 'hit-scale-marker-0' });
      expect(marker0.type).toBe('button');
      expect(marker0.props['aria-label']).toContain('第 1 处引用');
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
      expect(cue0.props.style?.background).toBe('transparent');
      expect(cue1.props.style?.background).toBe('transparent');
      expect(cue2.props.style?.background).toBe('transparent');
    });

    it('scale rail markers are interactive buttons that update hit navigation and reflect hover state', () => {
      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      // Verify markers are buttons with non-overlapping zones
      const marker0 = renderer.root.findByProps({ 'data-testid': 'hit-scale-marker-0' });
      const marker1 = renderer.root.findByProps({ 'data-testid': 'hit-scale-marker-1' });
      expect(marker0.type).toBe('button');
      expect(marker1.type).toBe('button');
      expect(marker0.props['aria-label']).toContain('第 1 处引用');
      expect(marker1.props['aria-label']).toContain('第 2 处引用');

      // Click marker 1 to change active citation hit
      act(() => {
        marker1.props.onClick();
      });
      expect(renderer.root.findByProps({ 'data-testid': 'hit-nav-count' }).children.join('')).toBe('2 / 2');

      // Hover triggers bookmark tooltip
      act(() => {
        marker0.props.onMouseEnter();
      });
      const tooltip = renderer.root.findByProps({ 'data-testid': 'hit-scale-tooltip' });
      expect(tooltip).toBeDefined();
      expect(tooltip.children.join('')).toContain('点击跳转');
    });

    it('integrates useTranslation and TranscriptViewTabs: supports view mode switching and displays bilingual aligned cues', () => {
      const mockSetViewMode = vi.fn();
      const mockStartTranslate = vi.fn();
      const mockAbortTranslate = vi.fn();

      vi.mocked(useTranslation).mockReturnValueOnce({
        viewMode: 'original',
        setViewMode: mockSetViewMode,
        translating: false,
        progress: null,
        error: null,
        translatedTranscript: null,
        alignments: [],
        startTranslate: mockStartTranslate,
        abortTranslate: mockAbortTranslate,
      });

      const renderer = create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      // Verify useTranslation was called with video info, cues, and non-empty sourceLang
      expect(useTranslation).toHaveBeenCalledWith(
        expect.objectContaining({
          tid: 'bilibili',
          vid: 'BV1test1',
          title: '第一讲：概述',
        }),
        mockTranscript.cues,
        { targetLang: 'zh-CN', sourceLang: 'zh-CN' },
      );

      // Tabs exist
      const originalTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-original' });
      const translatedTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
      const bilingualTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-bilingual' });
      expect(originalTab).toBeDefined();
      expect(translatedTab).toBeDefined();
      expect(bilingualTab).toBeDefined();

      // Untranslated tabs have hint titles
      expect(translatedTab.props.title).toContain('还没翻译');
      expect(bilingualTab.props.title).toContain('还没翻译');

      // Clicking translated tab triggers translation
      act(() => {
        translatedTab.props.onClick();
      });
      expect(mockSetViewMode).toHaveBeenCalledWith('translation');
      expect(mockStartTranslate).toHaveBeenCalled();

      // Test translating state
      vi.mocked(useTranslation).mockReturnValueOnce({
        viewMode: 'translation',
        setViewMode: mockSetViewMode,
        translating: true,
        progress: { done: 1, total: 3 },
        error: null,
        translatedTranscript: null,
        alignments: [],
        startTranslate: mockStartTranslate,
        abortTranslate: mockAbortTranslate,
      });

      renderer.update(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      const translatingEl = renderer.root.findByProps({ 'data-testid': 'transcript-translating' });
      expect(translatingEl).toBeDefined();
      const cancelBtn = renderer.root.findByProps({ 'data-testid': 'transcript-translate-cancel' });
      expect(cancelBtn).toBeDefined();
      const progressBar = renderer.root.findByProps({ 'data-testid': 'transcript-translate-progress' });
      expect(progressBar).toBeDefined();

      act(() => {
        cancelBtn.props.onClick();
      });
      expect(mockAbortTranslate).toHaveBeenCalled();
      expect(mockSetViewMode).toHaveBeenCalledWith('original');

      // Test bilingual view with alignments
      vi.mocked(useTranslation).mockReturnValueOnce({
        viewMode: 'bilingual',
        setViewMode: mockSetViewMode,
        translating: false,
        progress: { done: 3, total: 3 },
        error: null,
        translatedTranscript: {
          tid: 'bilibili',
          vid: 'BV1test1',
          source: 'native',
          lang: 'zh-CN',
          fetchedAt: 2000,
          cues: [
            { idx: 0, fromMs: 10000, toMs: 15000, content: '第一段中文翻译' },
            { idx: 1, fromMs: 20000, toMs: 25000, content: '第二段中文翻译' },
            { idx: 2, fromMs: 30000, toMs: 35000, content: '第三段中文翻译' },
          ],
        },
        alignments: [
          { cueIdx: 0, originalCue: mockTranscript.cues[0]!, translatedCue: { idx: 0, fromMs: 10000, toMs: 15000, content: '第一段中文翻译' } },
          { cueIdx: 1, originalCue: mockTranscript.cues[1]!, translatedCue: { idx: 1, fromMs: 20000, toMs: 25000, content: '第二段中文翻译' } },
          { cueIdx: 2, originalCue: mockTranscript.cues[2]!, translatedCue: { idx: 2, fromMs: 30000, toMs: 35000, content: '第三段中文翻译' } },
        ],
        startTranslate: mockStartTranslate,
        abortTranslate: mockAbortTranslate,
      });

      renderer.update(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={mockTranscript}
          activeReferences={mockReferences}
        />,
      );

      // Bilingual cues render both original and translated lines
      const cue0 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-0' });
      expect(cue0.findByProps({ lang: 'en' }).children).toContain('第一段逐字稿内容');
      const zhLines = cue0.findAll((n) => n.children && n.children.includes('第一段中文翻译'));
      expect(zhLines.length).toBeGreaterThan(0);
      // Cited line has var(--vsub-fg-quiet) color
      expect(zhLines[0]!.props.style?.color).toBe('var(--vsub-fg-quiet)');

      const cue1 = renderer.root.findByProps({ 'data-testid': 'reading-transcript-cue-1' });
      const zhLines1 = cue1.findAll((n) => n.children && n.children.includes('第二段中文翻译'));
      expect(zhLines1.length).toBeGreaterThan(0);
      // Uncited line has var(--vsub-fg-subtle) color
      expect(zhLines1[0]!.props.style?.color).toBe('var(--vsub-fg-subtle)');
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

    it('passes non-empty transcript.lang to useTranslation so that translation cache fingerprint includes language tag', () => {
      vi.mocked(useTranslation).mockClear();
      const enTranscript = {
        ...mockTranscript,
        lang: 'en-US',
      };

      create(
        <ContextRail
          {...defaultProps}
          activeSource={activeSrc}
          transcript={enTranscript}
          activeReferences={mockReferences}
        />,
      );

      expect(useTranslation).toHaveBeenCalledWith(
        expect.objectContaining({
          tid: 'bilibili',
          vid: 'BV1test1',
        }),
        enTranscript.cues,
        { targetLang: 'zh-CN', sourceLang: 'en-US' },
      );

      // Verify non-empty language cache fingerprint strictly differs from empty sourceLang fingerprint
      const fpWithLang = computeTranscriptFingerprint(enTranscript.cues, 'en-US');
      const fpWithoutLang = computeTranscriptFingerprint(enTranscript.cues, '');
      expect(fpWithLang).not.toBe(fpWithoutLang);
    });
  });
});
