import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { Source } from '@/core/domain';
import type { Conversation, Project } from '@/core/messaging';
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
    onToggleProjectScope: vi.fn(),
  };

  it('renders rail shell with 320px width class and header title', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    const aside = renderer.root.findByProps({ 'data-testid': 'context-rail' });
    expect(aside).toBeDefined();
    expect(aside.props.className).toContain('w-80');

    const header = renderer.root.findByProps({ 'data-testid': 'context-rail-header' });
    expect(header).toBeDefined();
  });

  it('renders Project-level checkboxes with correct initial checked state', () => {
    const renderer = create(<ContextRail {...defaultProps} />);
    const cbP1 = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-1' });
    const cbP2 = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });

    expect(cbP1.props.type).toBe('checkbox');
    expect(cbP1.props.checked).toBe(true);
    expect(cbP2.props.checked).toBe(false);
  });

  it('during chat.streaming: already checked project cannot be unchecked (disabled + exact tooltip)', async () => {
    const onToggleMock = vi.fn();
    const renderer = create(
      <ContextRail
        {...defaultProps}
        isStreaming={true}
        onToggleProjectScope={onToggleMock}
      />,
    );

    const cbP1 = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-1' });
    // Checked project must be disabled
    expect(cbP1.props.disabled).toBe(true);
    // Exact Chinese copy requirement
    expect(cbP1.props.title).toBe('回答生成中，无法移除知识范围');

    // Handler guard prevents invocation
    await act(async () => {
      cbP1.props.onChange({ target: { checked: false }, preventDefault: vi.fn() });
    });
    expect(onToggleMock).not.toHaveBeenCalled();
  });

  it('during chat.streaming: unchecked project can still be checked to expand scope', async () => {
    const onToggleMock = vi.fn();
    const renderer = create(
      <ContextRail
        {...defaultProps}
        isStreaming={true}
        onToggleProjectScope={onToggleMock}
      />,
    );

    const cbP2 = renderer.root.findByProps({ 'data-testid': 'context-rail-project-checkbox-p-2' });
    // Unchecked project is NOT disabled
    expect(cbP2.props.disabled).toBe(false);
    expect(cbP2.props.title).toBe('加入知识范围「大语言模型实战」');

    // Clicking it triggers toggle
    await act(async () => {
      cbP2.props.onChange({ target: { checked: true } });
    });
    expect(onToggleMock).toHaveBeenCalledWith('p-2', true);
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
    expect(src1Item.props.className).toContain('border-blue-400');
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

  it('renders scopeActionError alert when provided', () => {
    const renderer = create(
      <ContextRail
        {...defaultProps}
        scopeActionError="更新知识范围失败，未返回有效会话记录"
      />,
    );
    const alert = renderer.root.findByProps({ 'data-testid': 'scope-action-error' });
    expect(alert).toBeDefined();
    expect(alert.findByType('span').children).toContain('更新知识范围失败，未返回有效会话记录');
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

  it('supports project editing and deletion in rail settings', async () => {
    const onUpdateProjectMock = vi.fn().mockResolvedValue(true);
    const onDeleteProjectMock = vi.fn().mockResolvedValue(undefined);

    const renderer = create(
      <ContextRail
        {...defaultProps}
        onUpdateProject={onUpdateProjectMock}
        onDeleteProject={onDeleteProjectMock}
      />,
    );

    const editBtn = renderer.root.findByProps({ 'data-testid': 'edit-project-btn' });
    expect(editBtn).toBeDefined();

    await act(async () => {
      editBtn.props.onClick();
    });

    const form = renderer.root.findByProps({ 'data-testid': 'edit-project-form' });
    expect(form).toBeDefined();

    const nameInput = renderer.root.findByProps({ 'data-testid': 'edit-project-form-name' });
    act(() => {
      nameInput.props.onChange({ target: { value: '新架构' } });
    });

    await act(async () => {
      form.props.onSubmit({ preventDefault: vi.fn() });
    });
    expect(onUpdateProjectMock).toHaveBeenCalledWith('p-1', '新架构', '架构设计与实践');
  });
});
