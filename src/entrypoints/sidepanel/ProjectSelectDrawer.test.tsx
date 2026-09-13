import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoInfo } from '@/core/transcript';
import type { UseProjectsResult } from './useProjects';
import { ProjectSelectDrawer } from './ProjectSelectDrawer';

const mockVideo: VideoInfo = {
  tid: 'youtube',
  vid: 'video-test',
  title: 'React 19 核心解析',
  url: 'https://youtube.com/watch?v=video-test',
  durationMs: 360_000,
};

function createMockProjectState(overrides: Partial<UseProjectsResult> = {}): UseProjectsResult {
  return {
    projects: [
      { id: 'p1', name: '前端前沿技术', description: 'React, Vue 等', createdAt: 10, updatedAt: 10 },
      { id: 'p2', name: '系统设计', description: '高并发与架构', createdAt: 20, updatedAt: 20 },
      { id: 'p3', name: '算法笔记', description: 'LeetCode 题解', createdAt: 30, updatedAt: 30 },
    ],
    memberProjectIds: new Set(['p1']),
    loadingProjects: false,
    loadingMemberships: false,
    loading: false,
    actionLoadingProjectId: null,
    isCreating: false,
    error: null,
    clearError: vi.fn(),
    refresh: vi.fn(async () => {}),
    addCurrentVideoToProject: vi.fn(async () => true),
    createProjectAndAddCurrentVideo: vi.fn(async (name: string) => ({
      id: 'p-new',
      name,
      createdAt: 40,
      updatedAt: 40,
    })),
    ...overrides,
  };
}

describe('ProjectSelectDrawer component', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders nothing when isOpen is false', () => {
    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={false}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    expect(renderer.toJSON()).toBeNull();
  });

  it('renders header, video title, and project list when isOpen is true', () => {
    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    const root = renderer.root;
    // Check header title
    const headerTitle = root.findAllByProps({ children: '加入项目' });
    expect(headerTitle.length).toBeGreaterThan(0);

    // Check video title displayed
    const videoElem = root.findAllByProps({ title: 'React 19 核心解析' });
    expect(videoElem.length).toBeGreaterThan(0);

    // Check projects displayed
    expect(root.findAllByProps({ children: '前端前沿技术' }).length).toBeGreaterThan(0);
    expect(root.findAllByProps({ children: '系统设计' }).length).toBeGreaterThan(0);

    // p1 is member, so should show "已加入"
    expect(root.findAllByProps({ children: '已加入' }).length).toBeGreaterThan(0);
  });

  it('calls onClose when close button is clicked', () => {
    const onClose = vi.fn();
    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={onClose}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    act(() => {
      closeBtn.props.onClick();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls addCurrentVideoToProject when clicking join button on unjoined project', async () => {
    const addCurrentVideoToProject = vi.fn(async () => true);
    const projectState = createMockProjectState({ addCurrentVideoToProject });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Find the button with title "加入到 系统设计"
    const joinBtn = renderer.root.findByProps({ title: '加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addCurrentVideoToProject).toHaveBeenCalledWith('p2');
  });

  it('allows opening inline creation form, filling details and submitting', async () => {
    const createProjectAndAddCurrentVideo = vi.fn(async (name: string) => ({
      id: 'p-new',
      name,
      createdAt: 50,
      updatedAt: 50,
    }));
    const projectState = createMockProjectState({ createProjectAndAddCurrentVideo });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Click "新建项目" button in header
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });

    // Input fields should now appear
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: 'WebGPU 开发' } });
    });

    // Submit the form
    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(createProjectAndAddCurrentVideo).toHaveBeenCalledWith('WebGPU 开发', '');
  });

  it('displays empty state when projects list is empty', () => {
    const projectState = createMockProjectState({ projects: [], memberProjectIds: new Set() });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    expect(renderer.root.findAllByProps({ children: '暂无项目' }).length).toBeGreaterThan(0);
    expect(renderer.root.findAllByProps({ children: '新建第一个项目' }).length).toBeGreaterThan(0);
  });

  it('filters project list by search query', () => {
    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Search bar is visible because projects.length > 2
    const searchInput = renderer.root.findByProps({ placeholder: '搜索项目…' });
    act(() => {
      searchInput.props.onChange({ target: { value: '算法' } });
    });

    expect(renderer.root.findAllByProps({ children: '算法笔记' }).length).toBeGreaterThan(0);
    expect(renderer.root.findAllByProps({ children: '系统设计' }).length).toBe(0);
  });

  it('displays error banner and clears error on dismiss', () => {
    const clearError = vi.fn();
    const projectState = createMockProjectState({ error: '保存项目失败', clearError });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    expect(renderer.root.findAllByProps({ children: '保存项目失败' }).length).toBeGreaterThan(0);
    const dismissBtn = renderer.root.findByProps({ title: '关闭提示' });
    act(() => {
      dismissBtn.props.onClick();
    });
    expect(clearError).toHaveBeenCalled();
  });

  it('shows warning when video is null', () => {
    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={null}
          projectState={projectState}
        />,
      );
    });

    expect(
      renderer.root.findAllByProps({ children: '当前标签页未检测到视频，无法将视频加入项目' }).length,
    ).toBeGreaterThan(0);
  });

  it('resets drawer transient states when isOpen closes and reopens', async () => {
    const clearError = vi.fn();
    const projectState = createMockProjectState({ clearError });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // 1. Open create form and enter text
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '草稿项目' } });
    });
    const searchInput = renderer.root.findByProps({ placeholder: '搜索项目…' });
    act(() => {
      searchInput.props.onChange({ target: { value: '前端' } });
    });

    expect(renderer.root.findAllByProps({ value: '草稿项目' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ value: '前端' }).length).toBe(1);

    // 2. Close the drawer
    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={false}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // 3. Reopen the drawer
    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Create form should be closed (no name input)
    expect(renderer.root.findAllByProps({ placeholder: '项目名称（例如：机器学习核心实战）' }).length).toBe(0);
    // Search input should be reset to empty
    const reopenedSearch = renderer.root.findByProps({ placeholder: '搜索项目…' });
    expect(reopenedSearch.props.value).toBe('');
    expect(clearError).toHaveBeenCalled();
  });

  it('resets drawer transient states when video identity changes while drawer is open', async () => {
    const clearError = vi.fn();
    const projectState = createMockProjectState({ clearError });
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Open create form and enter text
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '准备切视频的草稿' } });
    });

    // Switch video to mockVideoB while drawer remains open
    const mockVideoB: VideoInfo = {
      tid: 'bilibili',
      vid: 'video-b',
      title: 'B站新视频',
      url: 'https://bilibili.com/video/BV123',
      durationMs: 180_000,
    };

    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideoB}
          projectState={projectState}
        />,
      );
    });

    // Create form should be reset and closed
    expect(renderer.root.findAllByProps({ placeholder: '项目名称（例如：机器学习核心实战）' }).length).toBe(0);
    expect(clearError).toHaveBeenCalled();
  });
});
