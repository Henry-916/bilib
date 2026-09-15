import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VideoInfo } from '@/core/transcript';
import { send, type BilibiliPartsInfo, type Source } from '@/core/messaging';
import type { UseProjectsResult } from './useProjects';
import { ProjectSelectDrawer } from './ProjectSelectDrawer';

vi.mock('@/core/messaging', async () => {
  const actual = await vi.importActual<typeof import('@/core/messaging')>('@/core/messaging');
  return {
    ...actual,
    send: vi.fn(async (_req: any) => null),
  };
});
const mockVideo: VideoInfo = {
  tid: 'youtube',
  vid: 'video-test',
  title: 'React 19 核心解析',
  url: 'https://youtube.com/watch?v=video-test',
  durationMs: 360_000,
};

const mockBilibiliVideo: VideoInfo = {
  tid: 'bilibili',
  vid: 'BV1xx',
  title: '深入理解 TypeScript 核心',
  url: 'https://www.bilibili.com/video/BV1xx?p=1',
  durationMs: 600_000,
};

const mockBilibiliPartsInfo: BilibiliPartsInfo = {
  bvid: 'BV1xx',
  title: '深入理解 TypeScript 核心',
  parts: [
    {
      video: { tid: 'bilibili', vid: 'BV1xx' },
      title: '深入理解 TypeScript 核心 - P1',
      url: 'https://www.bilibili.com/video/BV1xx?p=1',
      index: 1,
    },
    {
      video: { tid: 'bilibili', vid: 'BV1xx_2' },
      title: '深入理解 TypeScript 核心 - P2',
      url: 'https://www.bilibili.com/video/BV1xx?p=2',
      index: 2,
    },
    {
      video: { tid: 'bilibili', vid: 'BV1xx_3' },
      title: '深入理解 TypeScript 核心 - P3',
      url: 'https://www.bilibili.com/video/BV1xx?p=3',
      index: 3,
    },
  ],
};

const mockBilibiliSources: Source[] = [
  {
    id: 'source-p1',
    type: 'video',
    canonicalKey: 'video:bilibili:BV1xx',
    title: '深入理解 TypeScript 核心 - P1',
    url: 'https://www.bilibili.com/video/BV1xx?p=1',
    video: { tid: 'bilibili', vid: 'BV1xx' },
    createdAt: 10,
    updatedAt: 10,
  },
  {
    id: 'source-p2',
    type: 'video',
    canonicalKey: 'video:bilibili:BV1xx_2',
    title: '深入理解 TypeScript 核心 - P2',
    url: 'https://www.bilibili.com/video/BV1xx?p=2',
    video: { tid: 'bilibili', vid: 'BV1xx_2' },
    createdAt: 20,
    updatedAt: 20,
  },
  {
    id: 'source-p3',
    type: 'video',
    canonicalKey: 'video:bilibili:BV1xx_3',
    title: '深入理解 TypeScript 核心 - P3',
    url: 'https://www.bilibili.com/video/BV1xx?p=3',
    video: { tid: 'bilibili', vid: 'BV1xx_3' },
    createdAt: 30,
    updatedAt: 30,
  },
];

function findByTestId(root: ReactTestRenderer['root'], testId: string) {
  return root.find((node) => node.props['data-testid'] === testId);
}

function findAllByTestId(root: ReactTestRenderer['root'], testId: string) {
  return root.findAll((node) => node.props['data-testid'] === testId);
}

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
    addVideosToProject: vi.fn(async () => ({
      succeeded: [],
      failed: [],
      stale: false,
    })),
    createProjectAndAddVideos: vi.fn(async (name: string) => ({
      project: { id: 'p-new', name, createdAt: 40, updatedAt: 40 },
      result: { succeeded: [], failed: [], stale: false },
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

  it('selects exactly current P by default when multi-P Bilibili metadata is returned', async () => {
    vi.mocked(send).mockImplementation(async (req: any) => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Check selector is rendered
    const selector = findByTestId(renderer.root, 'bilibili-part-selector');
    expect(selector).toBeDefined();

    // Selection count testid: '已选 1/3'
    const countEl = findByTestId(renderer.root, 'bilibili-parts-selection-count');
    expect(countEl.props.children).toEqual(['已选 ', 1, '/', 3]);

    // Checkbox 1 is checked (current vid = BV1xx)
    const cb1 = findByTestId(renderer.root, 'bilibili-part-checkbox-1');
    expect(cb1.props.checked).toBe(true);

    // Checkbox 2 and 3 are unchecked
    const cb2 = findByTestId(renderer.root, 'bilibili-part-checkbox-2');
    expect(cb2.props.checked).toBe(false);

    const cb3 = findByTestId(renderer.root, 'bilibili-part-checkbox-3');
    expect(cb3.props.checked).toBe(false);
  });

  it('toggle/select all affects intended video list on existing project add', async () => {
    vi.mocked(send).mockImplementation(async (req: any) => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const addVideosToProject = vi.fn(async () => ({
      succeeded: [
        {
          tid: 'bilibili' as const,
          vid: 'BV1xx',
          title: '深入理解 TypeScript 核心 - P1',
          url: 'https://www.bilibili.com/video/BV1xx?p=1',
          durationMs: 600_000,
        },
      ],
      failed: [],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Click select all button
    const selectAllBtn = findByTestId(renderer.root, 'bilibili-select-all-parts');
    act(() => {
      selectAllBtn.props.onClick();
    });

    // Now all 3 are checked
    expect(findByTestId(renderer.root, 'bilibili-part-checkbox-1').props.checked).toBe(true);
    expect(findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.checked).toBe(true);
    expect(findByTestId(renderer.root, 'bilibili-part-checkbox-3').props.checked).toBe(true);

    // Uncheck P3 individually
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-3').props.onChange();
    });
    expect(findByTestId(renderer.root, 'bilibili-part-checkbox-3').props.checked).toBe(false);

    // Now P1 and P2 are selected. Join p2 (which is unjoined)
    const joinBtn = renderer.root.findByProps({ title: '将所选 2 个分P加入到 系统设计' });
    expect(joinBtn).toBeDefined();

    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addVideosToProject).toHaveBeenCalledWith('p2', [
      {
        tid: 'bilibili',
        vid: 'BV1xx',
        title: '深入理解 TypeScript 核心 - P1',
        url: 'https://www.bilibili.com/video/BV1xx?p=1',
        durationMs: 600_000,
      },
      {
        tid: 'bilibili',
        vid: 'BV1xx_2',
        title: '深入理解 TypeScript 核心 - P2',
        url: 'https://www.bilibili.com/video/BV1xx?p=2',
        durationMs: 0,
      },
    ]);
  });

  it('partial result yields non-success-only feedback and preserves calls', async () => {
    vi.mocked(send).mockImplementation(async (req: any) => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const v1: VideoInfo = {
      tid: 'bilibili',
      vid: 'BV1xx',
      title: '深入理解 TypeScript 核心 - P1',
      url: 'https://www.bilibili.com/video/BV1xx?p=1',
      durationMs: 600_000,
    };
    const v2: VideoInfo = {
      tid: 'bilibili',
      vid: 'BV1xx_2',
      title: '深入理解 TypeScript 核心 - P2',
      url: 'https://www.bilibili.com/video/BV1xx?p=2',
      durationMs: 0,
    };

    const addVideosToProject = vi.fn(async () => ({
      succeeded: [v1],
      failed: [v2],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Toggle P2 on so both P1 and P2 are selected
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });

    // Click "加入所选 P" on p2
    const joinBtn = renderer.root.findByProps({ title: '将所选 2 个分P加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addVideosToProject).toHaveBeenCalledTimes(1);

    // Check feedback: surfaces failure info rather than pure success-only message
    const alertEl = renderer.root.findByProps({ role: 'alert' });
    expect(alertEl).toBeDefined();
    const errorMatches = alertEl.findAll(
      (node) => typeof node.props?.children === 'string' && node.props.children.includes('失败'),
    );
    expect(errorMatches.length).toBeGreaterThan(0);
  });

  it('created Project batch path forwards selected parts when multi-P is chosen', async () => {
    vi.mocked(send).mockImplementation(async (req: any) => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const createProjectAndAddVideos = vi.fn(async (name: string, desc?: string) => ({
      project: { id: 'p-multi', name, description: desc, createdAt: 100, updatedAt: 100 },
      result: { succeeded: [], failed: [], stale: false },
    }));
    const projectState = createMockProjectState({ createProjectAndAddVideos });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Toggle P2 so P1 and P2 are selected
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });

    // Open inline create form
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });

    // Check form title for multi-P selection
    expect(renderer.root.findAllByProps({ children: '新建项目并加入所选 P' }).length).toBeGreaterThan(0);

    // Fill in project name
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: 'TS进阶实战' } });
    });

    // Submit form
    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(createProjectAndAddVideos).toHaveBeenCalledWith('TS进阶实战', undefined, [
      {
        tid: 'bilibili',
        vid: 'BV1xx',
        title: '深入理解 TypeScript 核心 - P1',
        url: 'https://www.bilibili.com/video/BV1xx?p=1',
        durationMs: 600_000,
      },
      {
        tid: 'bilibili',
        vid: 'BV1xx_2',
        title: '深入理解 TypeScript 核心 - P2',
        url: 'https://www.bilibili.com/video/BV1xx?p=2',
        durationMs: 0,
      },
    ]);
  });

  it('current member + P2 selected exposes actionable batch add instead of static 已加入', async () => {
    vi.mocked(send).mockImplementation(async (req: any) => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const addVideosToProject = vi.fn(
      async (_projectId: string, _videos: VideoInfo[]) => ({
        succeeded: [],
        failed: [],
        stale: false,
      }),
    );
    // p1 is in memberProjectIds
    const projectState = createMockProjectState({
      memberProjectIds: new Set(['p1']),
      addVideosToProject,
    });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Initially only P1 is selected -> p1 shows static '已加入'
    expect(renderer.root.findAllByProps({ children: '已加入' }).length).toBeGreaterThan(0);

    // Check P2 checkbox
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });

    // Now p1 must NOT show static '已加入' anymore, but an actionable '加入所选 P' button!
    expect(renderer.root.findAllByProps({ children: '已加入' }).length).toBe(0);
    const actionBtns = renderer.root.findAllByProps({ children: '加入所选 P' });
    expect(actionBtns.length).toBeGreaterThan(0);

    // Click the action button for p1
    await act(async () => {
      await actionBtns[0]?.parent?.props.onClick();
    });

    expect(addVideosToProject).toHaveBeenCalledWith('p1', expect.any(Array));
    expect(addVideosToProject.mock.calls[0]?.[1]).toHaveLength(2);
  });

  it('video switch before deferred GET_BILIBILI_PARTS settles does not show stale parts', async () => {
    let resolveDeferredVideoA: ((val: any) => void) | null = null;
    const deferredPromise = new Promise((resolve) => {
      resolveDeferredVideoA = resolve;
    });

    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        if (req.pageUrl.includes('BV1xx')) {
          return deferredPromise;
        }
        return null;
      }
      return null;
    });

    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;

    // 1. Mount with Video A (BV1xx)
    act(() => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Selector is not rendered yet because fetch is pending
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);

    // 2. Switch to Video B (YouTube video)
    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo} // youtube
          projectState={projectState}
        />,
      );
    });

    // 3. Video A's deferred parts response finally resolves
    await act(async () => {
      resolveDeferredVideoA!(mockBilibiliPartsInfo);
      await Promise.resolve();
    });

    // 4. Stale parts must NOT be shown for Video B!
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);
  });

  it('ordinary YouTube flow sends no GET_BILIBILI_PARTS and still calls existing single add/create', async () => {
    const addCurrentVideoToProject = vi.fn(async () => true);
    const createProjectAndAddCurrentVideo = vi.fn(async (name: string) => ({
      id: 'p-new',
      name,
      createdAt: 60,
      updatedAt: 60,
    }));
    const addVideosToProject = vi.fn();
    const createProjectAndAddVideos = vi.fn();

    const projectState = createMockProjectState({
      addCurrentVideoToProject,
      createProjectAndAddCurrentVideo,
      addVideosToProject,
      createProjectAndAddVideos,
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo} // YouTube video
          projectState={projectState}
        />,
      );
    });

    // No GET_BILIBILI_PARTS should be called
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'GET_BILIBILI_PARTS' }));
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);

    // Click join on p2
    const joinBtn = renderer.root.findByProps({ title: '加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    // Calls single addCurrentVideoToProject, NOT batch
    expect(addCurrentVideoToProject).toHaveBeenCalledWith('p2');
    expect(addVideosToProject).not.toHaveBeenCalled();

    // Create project flow
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });

    // Label is standard single video label
    expect(renderer.root.findAllByProps({ children: '新建项目并加入当前视频' }).length).toBeGreaterThan(0);
    expect(renderer.root.findAllByProps({ children: '创建并加入' }).length).toBeGreaterThan(0);

    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: 'YouTube 学习' } });
    });

    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    // Calls single createProjectAndAddCurrentVideo, NOT batch
    expect(createProjectAndAddCurrentVideo).toHaveBeenCalledWith('YouTube 学习', '');
    expect(createProjectAndAddVideos).not.toHaveBeenCalled();
  });

  it('synchronously clears selector and actions immediately upon switching from resolved multi-P video A to video B before B settle', async () => {
    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS' && req.pageUrl.includes('BV1xx')) {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const addCurrentVideoToProject = vi.fn(async () => true);
    const addVideosToProject = vi.fn(
      async (_projectId: string, _videos: VideoInfo[]) => ({
        succeeded: [],
        failed: [],
        stale: false,
      }),
    );
    const projectState = createMockProjectState({
      addCurrentVideoToProject,
      addVideosToProject,
    });
    let renderer!: ReactTestRenderer;

    // 1. Mount with Video A and resolve parts
    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Verify Video A selector is visible
    expect(findByTestId(renderer.root, 'bilibili-part-selector')).toBeDefined();

    // Select P2 so multi-P action is active
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });
    expect(renderer.root.findAllByProps({ children: '加入所选 P' }).length).toBeGreaterThan(0);

    // 2. Switch immediately to Video B (generic video)
    const mockGenericVideo: VideoInfo = {
      tid: 'generic',
      vid: 'gen-video-1',
      title: '通用本地视频',
      url: 'https://example.com/video.mp4',
      durationMs: 120_000,
    };

    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockGenericVideo}
          projectState={projectState}
        />,
      );
    });

    // 3. In the immediate render before any B fetch/effects settle:
    // Verify NO stale selector is rendered
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);
    // Verify NO buttons with "加入所选 P"
    expect(renderer.root.findAllByProps({ children: '加入所选 P' }).length).toBe(0);

    // 4. Joining project invokes single addCurrentVideoToProject with Video B, NOT Video A's batch parts
    const joinBtn = renderer.root.findByProps({ title: '加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addCurrentVideoToProject).toHaveBeenCalledWith('p2');
    expect(addVideosToProject).not.toHaveBeenCalled();
  });

  it('disables header 新建项目 button and create form submission while actionLoadingProjectId is non-null', async () => {
    const projectState = createMockProjectState({
      actionLoadingProjectId: 'p2',
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={projectState}
        />,
      );
    });

    // Header "新建项目" button must be disabled
    const headerNewBtn = renderer.root.findByProps({ children: '新建项目' }).parent;
    expect(headerNewBtn?.props.disabled).toBe(true);

    // If form is opened (e.g. was open before action started), verify submit button is disabled
    const clearError = vi.fn();
    const initialState = createMockProjectState({ clearError, actionLoadingProjectId: null });
    const loadingState = createMockProjectState({ clearError, actionLoadingProjectId: 'p2' });

    let openRenderer!: ReactTestRenderer;
    await act(async () => {
      openRenderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={initialState}
        />,
      );
    });

    // Open form
    const newBtn = openRenderer.root.findByProps({ children: '新建项目' }).parent;
    act(() => {
      newBtn?.props.onClick();
    });
    const nameInput = openRenderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '并发测试项目' } });
    });

    // Now update projectState with actionLoadingProjectId = 'p2'
    act(() => {
      openRenderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo}
          projectState={loadingState}
        />,
      );
    });

    // Submit button must be disabled while actionLoadingProjectId is non-null
    const submitBtn = openRenderer.root.findByProps({ type: 'submit' });
    expect(submitBtn.props.disabled).toBe(true);
  });

  it('single-P Bilibili response has no selector and invokes existing single add/create', async () => {
    const singleBilibiliParts: BilibiliPartsInfo = {
      bvid: 'BV-single',
      title: 'B站单P视频',
      parts: [
        {
          video: { tid: 'bilibili', vid: 'BV-single' },
          title: 'B站单P视频 - P1',
          url: 'https://www.bilibili.com/video/BV-single?p=1',
          index: 1,
        },
      ],
    };

    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return singleBilibiliParts;
      }
      return null;
    });

    const addCurrentVideoToProject = vi.fn(async () => true);
    const createProjectAndAddCurrentVideo = vi.fn(async (name: string) => ({
      id: 'p-single',
      name,
      createdAt: 70,
      updatedAt: 70,
    }));
    const addVideosToProject = vi.fn();
    const createProjectAndAddVideos = vi.fn();

    const singleVideo: VideoInfo = {
      tid: 'bilibili',
      vid: 'BV-single',
      title: 'B站单P视频',
      url: 'https://www.bilibili.com/video/BV-single',
      durationMs: 300_000,
    };

    const projectState = createMockProjectState({
      addCurrentVideoToProject,
      createProjectAndAddCurrentVideo,
      addVideosToProject,
      createProjectAndAddVideos,
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={singleVideo}
          projectState={projectState}
        />,
      );
    });

    // Selector must NOT render when parts.length <= 1
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);

    // Clicking join on unjoined project p2 invokes single addCurrentVideoToProject
    const joinBtn = renderer.root.findByProps({ title: '加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addCurrentVideoToProject).toHaveBeenCalledWith('p2');
    expect(addVideosToProject).not.toHaveBeenCalled();

    // Create project invokes single createProjectAndAddCurrentVideo
    const newProjectBtn = renderer.root.findByProps({ children: '新建项目' }).parent;
    act(() => {
      newProjectBtn?.props.onClick();
    });

    expect(renderer.root.findAllByProps({ children: '新建项目并加入当前视频' }).length).toBeGreaterThan(0);
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '单P新项目' } });
    });

    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(createProjectAndAddCurrentVideo).toHaveBeenCalledWith('单P新项目', '');
    expect(createProjectAndAddVideos).not.toHaveBeenCalled();
  });

  it('generic video makes no GET_BILIBILI_PARTS and still invokes existing single action', async () => {
    const addCurrentVideoToProject = vi.fn(async () => true);
    const createProjectAndAddCurrentVideo = vi.fn(async (name: string) => ({
      id: 'p-gen',
      name,
      createdAt: 80,
      updatedAt: 80,
    }));
    const addVideosToProject = vi.fn();
    const createProjectAndAddVideos = vi.fn();

    const genericVideo: VideoInfo = {
      tid: 'generic',
      vid: 'generic-local-1',
      title: '本地通用媒体',
      url: 'https://example.com/stream.m3u8',
      durationMs: 180_000,
    };

    const projectState = createMockProjectState({
      addCurrentVideoToProject,
      createProjectAndAddCurrentVideo,
      addVideosToProject,
      createProjectAndAddVideos,
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={genericVideo}
          projectState={projectState}
        />,
      );
    });

    // Never sends GET_BILIBILI_PARTS
    expect(send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'GET_BILIBILI_PARTS' }));
    expect(findAllByTestId(renderer.root, 'bilibili-part-selector').length).toBe(0);

    // Join action
    const joinBtn = renderer.root.findByProps({ title: '加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    expect(addCurrentVideoToProject).toHaveBeenCalledWith('p2');
    expect(addVideosToProject).not.toHaveBeenCalled();

    // Create action
    const newProjectBtn = renderer.root.findByProps({ children: '新建项目' }).parent;
    act(() => {
      newProjectBtn?.props.onClick();
    });
    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '通用项目' } });
    });
    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    expect(createProjectAndAddCurrentVideo).toHaveBeenCalledWith('通用项目', '');
    expect(createProjectAndAddVideos).not.toHaveBeenCalled();
  });

  it('current multi-P BVID P2 selects exactly P2 by default', async () => {
    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      return null;
    });

    const videoP2: VideoInfo = {
      tid: 'bilibili',
      vid: 'BV1xx_2',
      title: '深入理解 TypeScript 核心 - P2',
      url: 'https://www.bilibili.com/video/BV1xx?p=2',
      durationMs: 600_000,
    };

    const projectState = createMockProjectState();
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={videoP2}
          projectState={projectState}
        />,
      );
    });

    // Check selector is rendered
    expect(findByTestId(renderer.root, 'bilibili-part-selector')).toBeDefined();

    // P1 is unchecked
    const cb1 = findByTestId(renderer.root, 'bilibili-part-checkbox-1');
    expect(cb1.props.checked).toBe(false);

    // P2 is checked by default
    const cb2 = findByTestId(renderer.root, 'bilibili-part-checkbox-2');
    expect(cb2.props.checked).toBe(true);

    // P3 is unchecked
    const cb3 = findByTestId(renderer.root, 'bilibili-part-checkbox-3');
    expect(cb3.props.checked).toBe(false);

    // Selection count is 1/3
    const countEl = findByTestId(renderer.root, 'bilibili-parts-selection-count');
    expect(countEl.props.children).toEqual(['已选 ', 1, '/', 3]);
  });

  it('multiple Bilibili durable sources: one import returns failure and later source still starts/succeeds; correct sequential call/order and running/success/failure progress outcome', async () => {
    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') {
        return mockBilibiliPartsInfo;
      }
      if (req?.type === 'GET_PROJECT_SOURCES') {
        return mockBilibiliSources;
      }
      if (req?.type === 'IMPORT_PROJECT_SOURCE') {
        if (req.sourceId === 'source-p1') {
          return {
            ok: false,
            reason: 'no-subtitles',
            operationId: req.operationId,
            projectId: req.projectId,
            sourceId: req.sourceId,
          };
        }
        if (req.sourceId === 'source-p2') {
          return {
            ok: true,
            status: 'indexed',
            operationId: req.operationId,
            projectId: req.projectId,
            sourceId: req.sourceId,
          };
        }
      }
      return null;
    });

    const addVideosToProject = vi.fn(async () => ({
      succeeded: [
        {
          tid: 'bilibili' as const,
          vid: 'BV1xx',
          title: '深入理解 TypeScript 核心 - P1',
          url: 'https://www.bilibili.com/video/BV1xx?p=1',
          durationMs: 600_000,
        },
        {
          tid: 'bilibili' as const,
          vid: 'BV1xx_2',
          title: '深入理解 TypeScript 核心 - P2',
          url: 'https://www.bilibili.com/video/BV1xx?p=2',
          durationMs: 0,
        },
      ],
      failed: [],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Toggle P2 so P1 and P2 are selected
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });

    // Join p2
    const joinBtn = renderer.root.findByProps({ title: '将所选 2 个分P加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    // Succeeded adding -> import panel appears
    expect(findByTestId(renderer.root, 'bilibili-batch-import-panel')).toBeDefined();
    const startBtn = findByTestId(renderer.root, 'start-batch-import-btn');
    expect(startBtn).toBeDefined();

    // Click start import
    await act(async () => {
      await startBtn.props.onClick();
    });

    // Sequential calls verification
    const importCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(2);
    expect(importCalls[0]?.[0]).toMatchObject({ sourceId: 'source-p1', projectId: 'p2' });
    expect(importCalls[1]?.[0]).toMatchObject({ sourceId: 'source-p2', projectId: 'p2' });

    // Outcome summary: 1 succeeded, 1 failed
    const summary = findByTestId(renderer.root, 'batch-import-result-summary');
    expect(summary.props.children).toBe('导入完成：成功 1 个，失败 1 个');
  });

  it('cancellation after first success during a pending second: only current operation gets cancellation message, later sources are never imported, first success remains rendered', async () => {
    let resolveP2!: (val: any) => void;
    const p2Promise = new Promise((resolve) => {
      resolveP2 = resolve;
    });

    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') return mockBilibiliPartsInfo;
      if (req?.type === 'GET_PROJECT_SOURCES') return mockBilibiliSources;
      if (req?.type === 'IMPORT_PROJECT_SOURCE') {
        if (req.sourceId === 'source-p1') {
          return { ok: true, status: 'indexed', operationId: req.operationId, projectId: req.projectId, sourceId: req.sourceId };
        }
        if (req.sourceId === 'source-p2') {
          return p2Promise;
        }
      }
      if (req?.type === 'CANCEL_PROJECT_SOURCE_IMPORT') {
        return { ok: true };
      }
      return null;
    });

    const addVideosToProject = vi.fn(async () => ({
      succeeded: [
        { tid: 'bilibili' as const, vid: 'BV1xx', title: 'Course P1', url: 'https://bilibili.com/video/BV1xx?p=1', durationMs: 600_000 },
        { tid: 'bilibili' as const, vid: 'BV1xx_2', title: 'Course P2', url: 'https://bilibili.com/video/BV1xx?p=2', durationMs: 0 },
        { tid: 'bilibili' as const, vid: 'BV1xx_3', title: 'Course P3', url: 'https://bilibili.com/video/BV1xx?p=3', durationMs: 0 },
      ],
      failed: [],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Select all
    act(() => {
      findByTestId(renderer.root, 'bilibili-select-all-parts').props.onClick();
    });

    // Join p2
    const joinBtn = renderer.root.findByProps({ title: '将所选 3 个分P加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    const startBtn = findByTestId(renderer.root, 'start-batch-import-btn');

    // Click start import
    act(() => {
      void startBtn.props.onClick();
    });

    // Wait for P1 to resolve and P2 to be in flight
    await act(async () => {
      await Promise.resolve();
    });

    // P2 is running
    const statusText = findByTestId(renderer.root, 'batch-import-status-text');
    expect(statusText.props.children).toEqual(['正在导入 (', 2, '/', 3, ')：', '深入理解 TypeScript 核心 - P2']);

    // Cancel while P2 is pending
    const cancelBtn = findByTestId(renderer.root, 'cancel-batch-import-btn');
    act(() => {
      cancelBtn.props.onClick();
    });

    // Terminal display cancelled immediately without waiting for cancellation response
    const cancelledSummary = findByTestId(renderer.root, 'batch-import-cancelled-summary');
    expect(cancelledSummary.props.children).toBe('已取消导入（已完成 1 个）');

    // Verify cancellation was sent for active P2 operationId only
    const cancelCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'CANCEL_PROJECT_SOURCE_IMPORT');
    expect(cancelCalls).toHaveLength(1);

    // Resolve P2 late
    await act(async () => {
      resolveP2({ ok: true, status: 'indexed' });
      await Promise.resolve();
    });

    // P3 was never imported
    const importCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(2);
    expect(importCalls.some(([m]: any) => m.sourceId === 'source-p3')).toBe(false);

    // Cancelled summary still shows preserved first success
    expect(findByTestId(renderer.root, 'batch-import-cancelled-summary').props.children).toBe('已取消导入（已完成 1 个）');
  });

  it('close drawer or video switch during pending import: no later stale result/progress reaches new/reopened drawer; operation cancellation is requested', async () => {
    let resolveP1!: (val: any) => void;
    const p1Promise = new Promise((resolve) => {
      resolveP1 = resolve;
    });

    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') return mockBilibiliPartsInfo;
      if (req?.type === 'GET_PROJECT_SOURCES') return mockBilibiliSources;
      if (req?.type === 'IMPORT_PROJECT_SOURCE') return p1Promise;
      if (req?.type === 'CANCEL_PROJECT_SOURCE_IMPORT') return { ok: true };
      return null;
    });

    const addVideosToProject = vi.fn(async () => ({
      succeeded: [
        { tid: 'bilibili' as const, vid: 'BV1xx', title: 'Course P1', url: 'https://bilibili.com/video/BV1xx?p=1', durationMs: 600_000 },
      ],
      failed: [],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Select P2 and join
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });
    const joinBtn = renderer.root.findByProps({ title: '将所选 2 个分P加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    const startBtn = findByTestId(renderer.root, 'start-batch-import-btn');
    act(() => {
      void startBtn.props.onClick();
    });

    expect(findByTestId(renderer.root, 'batch-import-status-text')).toBeDefined();

    // 1. Close drawer during pending import
    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={false}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Active operation cancellation was requested
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CANCEL_PROJECT_SOURCE_IMPORT' }),
    );

    // Resolve late P1
    await act(async () => {
      resolveP1({ ok: true, status: 'indexed' });
      await Promise.resolve();
    });

    // 2. Reopen drawer
    act(() => {
      renderer.update(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Stale import progress / summary must NOT reach reopened drawer
    expect(findAllByTestId(renderer.root, 'bilibili-batch-import-panel')).toHaveLength(0);
    expect(findAllByTestId(renderer.root, 'batch-import-status-text')).toHaveLength(0);
    expect(findAllByTestId(renderer.root, 'batch-import-result-summary')).toHaveLength(0);
  });

  it('ensures only actual Project sources are queued (not an unjoined selected part) and no controls for regular one-video/Youtube path', async () => {
    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') return mockBilibiliPartsInfo;
      if (req?.type === 'GET_PROJECT_SOURCES') {
        // Project only contains source-p1 and source-p2 (P3 failed to join)
        return [mockBilibiliSources[0], mockBilibiliSources[1]];
      }
      if (req?.type === 'IMPORT_PROJECT_SOURCE') {
        return { ok: true, status: 'indexed', operationId: req.operationId, projectId: req.projectId, sourceId: req.sourceId };
      }
      return null;
    });

    // P1 and P2 succeeded, P3 failed
    const addVideosToProject = vi.fn(async () => ({
      succeeded: [
        { tid: 'bilibili' as const, vid: 'BV1xx', title: 'Course P1', url: 'https://bilibili.com/video/BV1xx?p=1', durationMs: 600_000 },
        { tid: 'bilibili' as const, vid: 'BV1xx_2', title: 'Course P2', url: 'https://bilibili.com/video/BV1xx?p=2', durationMs: 0 },
      ],
      failed: [
        { tid: 'bilibili' as const, vid: 'BV1xx_3', title: 'Course P3', url: 'https://bilibili.com/video/BV1xx?p=3', durationMs: 0 },
      ],
      stale: false,
    }));
    const projectState = createMockProjectState({ addVideosToProject });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Select all 3 parts
    act(() => {
      findByTestId(renderer.root, 'bilibili-select-all-parts').props.onClick();
    });

    // Join p2
    const joinBtn = renderer.root.findByProps({ title: '将所选 3 个分P加入到 系统设计' });
    await act(async () => {
      await joinBtn.props.onClick();
    });

    // Panel states 2 parts succeeded (NOT claiming 3 parts)
    const panel = findByTestId(renderer.root, 'bilibili-batch-import-panel');
    const countMatches = panel.findAll(
      (n) => Array.isArray(n.props?.children) && n.props.children.includes(2),
    );
    expect(countMatches.length).toBeGreaterThan(0);

    // Start import
    const startBtn = findByTestId(renderer.root, 'start-batch-import-btn');
    await act(async () => {
      await startBtn.props.onClick();
    });

    // Only source-p1 and source-p2 were called
    const importCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(2);
    expect(importCalls.map(([m]: any) => m.sourceId)).toEqual(['source-p1', 'source-p2']);

    // Youtube path: mount with YouTube video and verify no import panel
    let ytRenderer!: ReactTestRenderer;
    await act(async () => {
      ytRenderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockVideo} // youtube
          projectState={projectState}
        />,
      );
    });
    expect(findAllByTestId(ytRenderer.root, 'bilibili-batch-import-panel')).toHaveLength(0);
  });

  it('created Project batch path enables import for created project sources', async () => {
    vi.mocked(send).mockImplementation(async (req: any): Promise<any> => {
      if (req?.type === 'GET_BILIBILI_PARTS') return mockBilibiliPartsInfo;
      if (req?.type === 'GET_PROJECT_SOURCES' && req.projectId === 'p-new-created') {
        return [mockBilibiliSources[0], mockBilibiliSources[1]];
      }
      if (req?.type === 'IMPORT_PROJECT_SOURCE') {
        return { ok: true, status: 'indexed', operationId: req.operationId, projectId: req.projectId, sourceId: req.sourceId };
      }
      return null;
    });

    const createProjectAndAddVideos = vi.fn(async (name: string, desc?: string) => ({
      project: { id: 'p-new-created', name, description: desc, createdAt: 100, updatedAt: 100 },
      result: {
        succeeded: [
          { tid: 'bilibili' as const, vid: 'BV1xx', title: 'Course P1', url: 'https://bilibili.com/video/BV1xx?p=1', durationMs: 600_000 },
          { tid: 'bilibili' as const, vid: 'BV1xx_2', title: 'Course P2', url: 'https://bilibili.com/video/BV1xx?p=2', durationMs: 0 },
        ],
        failed: [],
        stale: false,
      },
    }));

    const projectState = createMockProjectState({ createProjectAndAddVideos });
    let renderer!: ReactTestRenderer;

    await act(async () => {
      renderer = create(
        <ProjectSelectDrawer
          isOpen={true}
          onClose={vi.fn()}
          video={mockBilibiliVideo}
          projectState={projectState}
        />,
      );
    });

    // Toggle P2
    act(() => {
      findByTestId(renderer.root, 'bilibili-part-checkbox-2').props.onChange();
    });

    // Open create form
    const newProjectBtn = renderer.root.findAllByProps({ children: '新建项目' })[0];
    act(() => {
      newProjectBtn?.parent?.props.onClick();
    });

    const nameInput = renderer.root.findByProps({ placeholder: '项目名称（例如：机器学习核心实战）' });
    act(() => {
      nameInput.props.onChange({ target: { value: '新建的分P项目' } });
    });

    const form = renderer.root.findByType('form');
    await act(async () => {
      await form.props.onSubmit({ preventDefault: vi.fn() });
    });

    // Import panel appears for created project
    expect(findByTestId(renderer.root, 'bilibili-batch-import-panel')).toBeDefined();
    const startBtn = findByTestId(renderer.root, 'start-batch-import-btn');
    expect(startBtn).toBeDefined();

    // Start import
    await act(async () => {
      await startBtn.props.onClick();
    });

    const importCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(2);
    expect(importCalls[0]?.[0]).toMatchObject({ projectId: 'p-new-created', sourceId: 'source-p1' });
    expect(importCalls[1]?.[0]).toMatchObject({ projectId: 'p-new-created', sourceId: 'source-p2' });
  });
});
