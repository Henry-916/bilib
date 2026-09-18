import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorReply, type Project, type Source } from '@/core/messaging';
import type { VideoInfo, VideoRef } from '@/core/transcript';
import { useProjects, type ProjectBatchResult, type UseProjectsOptions } from './useProjects';

const mockVideoA: VideoInfo = {
  tid: 'generic',
  vid: 'video-a',
  title: '测试视频 A',
  url: 'https://example.com/video-a',
  durationMs: 120_000,
};

const mockVideoB: VideoInfo = {
  tid: 'bilibili',
  vid: 'video-b',
  title: '测试视频 B',
  url: 'https://example.com/video-b',
  durationMs: 300_000,
};

const mockVideoC: VideoInfo = {
  tid: 'youtube',
  vid: 'video-c',
  title: '测试视频 C',
  url: 'https://example.com/video-c',
  durationMs: 180_000,
};

const mockSourceA: Source = {
  id: 'src-a',
  type: 'video',
  canonicalKey: 'video:generic:video-a',
  title: '测试视频 A',
  url: 'https://example.com/video-a',
  createdAt: 100,
  updatedAt: 100,
};

function Harness({
  video,
  options,
  onReady,
}: {
  video: VideoInfo | VideoRef | null;
  options?: UseProjectsOptions;
  onReady: (value: ReturnType<typeof useProjects>) => void;
}) {
  const value = useProjects(video, options);
  onReady(value);
  return null;
}

function renderHook(video: VideoInfo | VideoRef | null, options?: UseProjectsOptions) {
  let current!: ReturnType<typeof useProjects>;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Harness video={video} options={options} onReady={(val) => (current = val)} />);
  });
  return {
    get current() {
      return current;
    },
    renderer,
    rerender(newVideo: VideoInfo | VideoRef | null, newOptions?: UseProjectsOptions) {
      act(() => {
        renderer.update(<Harness video={newVideo} options={newOptions ?? options} onReady={(val) => (current = val)} />);
      });
    },
  };
}

describe('useProjects hook', () => {
  let sendMessageMock: ReturnType<typeof vi.fn>;
  let memberships: Set<string>;
  let projectsList: Project[];

  beforeEach(() => {
    memberships = new Set(['p1']);
    projectsList = [
      { id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 },
      { id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 },
    ];

    sendMessageMock = vi.fn(async (msg: { type: string; [key: string]: unknown }) => {
      if (msg.type === 'GET_PROJECTS') {
        return projectsList;
      }
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        return projectsList.filter((p) => memberships.has(p.id));
      }
      if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
        memberships.add(msg.projectId as string);
        return mockSourceA;
      }
      if (msg.type === 'CREATE_PROJECT') {
        const newProj: Project = {
          id: 'p3',
          name: msg.name as string,
          description: msg.description as string | undefined,
          createdAt: 300,
          updatedAt: 300,
        };
        projectsList.push(newProj);
        return newProj;
      }
      if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') {
        const newProj: Project = {
          id: 'p3',
          name: msg.name as string,
          description: msg.description as string | undefined,
          createdAt: 300,
          updatedAt: 300,
        };
        projectsList.push(newProj);
        memberships.add(newProj.id);
        return newProj;
      }
      throw new Error(`Unexpected message type: ${msg.type}`);
    });

    vi.stubGlobal('chrome', {
      runtime: { sendMessage: sendMessageMock },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not send any message when enabled/isOpen is false', async () => {
    const hook = renderHook(mockVideoA, { enabled: false, isOpen: false });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(hook.current.projects).toEqual([]);
    expect(hook.current.memberProjectIds.size).toBe(0);
  });

  it('fetches existing projects and video memberships when enabled and isOpen are true', async () => {
    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'GET_PROJECTS' });
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'GET_SOURCE_PROJECTS',
      video: { tid: 'generic', vid: 'video-a' },
    });

    // Project list is sorted by updatedAt desc
    expect(hook.current.projects.map((p) => p.id)).toEqual(['p2', 'p1']);
    expect(hook.current.memberProjectIds.has('p1')).toBe(true);
    expect(hook.current.memberProjectIds.has('p2')).toBe(false);
  });

  it('adds current video to an existing project and updates membership state only after durable response succeeds', async () => {
    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.memberProjectIds.has('p2')).toBe(false);

    let result = false;
    await act(async () => {
      result = await hook.current.addCurrentVideoToProject('p2');
    });

    expect(result).toBe(true);
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'ADD_VIDEO_TO_PROJECT',
      projectId: 'p2',
      video: mockVideoA,
    });
    expect(hook.current.memberProjectIds.has('p2')).toBe(true);
    expect(hook.current.error).toBeNull();
  });

  it('handles tagged background error on ADD_VIDEO_TO_PROJECT and does not claim membership success', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
        return errorReply('数据库锁定，写入失败');
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let result = true;
    await act(async () => {
      result = await hook.current.addCurrentVideoToProject('p2');
    });

    expect(result).toBe(false);
    expect(hook.current.error).toBe('数据库锁定，写入失败');
    expect(hook.current.memberProjectIds.has('p2')).toBe(false);
  });

  it('handles direct rejection on ADD_VIDEO_TO_PROJECT and does not claim membership success', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
        throw new Error('网络通信中断');
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let result = true;
    await act(async () => {
      result = await hook.current.addCurrentVideoToProject('p2');
    });

    expect(result).toBe(false);
    expect(hook.current.error).toBe('网络通信中断');
    expect(hook.current.memberProjectIds.has('p2')).toBe(false);
  });

  it('creates project with video via single atomic CREATE_PROJECT_WITH_VIDEO request with full VideoInfo', async () => {
    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let created: Project | null = null;
    await act(async () => {
      created = await hook.current.createProjectAndAddCurrentVideo('新项目', '新描述');
    });

    expect(created).not.toBeNull();
    const nonNullCreated = created as unknown as Project;
    expect(nonNullCreated.id).toBe('p3');
    expect(nonNullCreated.name).toBe('新项目');

    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'CREATE_PROJECT_WITH_VIDEO',
      name: '新项目',
      description: '新描述',
      video: mockVideoA,
    });

    expect(hook.current.projects.some((p) => p.id === 'p3')).toBe(true);
    expect(hook.current.memberProjectIds.has('p3')).toBe(true);
    expect(hook.current.error).toBeNull();
  });

  it('surfaces a clear error and prevents request when input is VideoRef-only', async () => {
    const videoRefOnly: VideoRef = { tid: 'generic', vid: 'video-ref-only' };
    const hook = renderHook(videoRefOnly, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    sendMessageMock.mockClear();

    let created: Project | null = null;
    await act(async () => {
      created = await hook.current.createProjectAndAddCurrentVideo('新项目');
    });

    expect(created).toBeNull();
    expect(hook.current.error).toBe('视频信息不完整（缺少标题或链接），无法创建项目');
    expect(sendMessageMock).not.toHaveBeenCalled();

    let added = true;
    await act(async () => {
      added = await hook.current.addCurrentVideoToProject('p1');
    });
    expect(added).toBe(false);
    expect(hook.current.error).toBe('视频信息不完整（缺少标题或链接），无法加入项目');
  });

  it('handles tagged background error on CREATE_PROJECT_WITH_VIDEO without updating projects or memberships', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') {
        return errorReply('项目名称已存在或创建失败');
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let created: Project | null = null;
    await act(async () => {
      created = await hook.current.createProjectAndAddCurrentVideo('重名项目');
    });

    expect(created).toBeNull();
    expect(hook.current.error).toBe('项目名称已存在或创建失败');
    expect(hook.current.projects.some((p) => p.name === '重名项目')).toBe(false);
    expect(hook.current.memberProjectIds.size).toBe(0);
    expect(hook.current.isCreating).toBe(false);
  });

  it('protects against stale video switch during in-flight ADD_VIDEO_TO_PROJECT', async () => {
    let resolveAdd!: (val: Source) => void;
    const addPromise = new Promise<Source>((resolve) => {
      resolveAdd = resolve;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'ADD_VIDEO_TO_PROJECT') return addPromise;
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Start adding video A to p2
    let addPromiseResult: Promise<boolean>;
    act(() => {
      addPromiseResult = hook.current.addCurrentVideoToProject('p2');
    });

    expect(hook.current.actionLoadingProjectId).toBe('p2');

    // User switches to video B while request is in-flight
    hook.rerender(mockVideoB, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // actionLoadingProjectId should immediately clear for video B
    expect(hook.current.actionLoadingProjectId).toBeNull();

    // Complete the add request for video A
    await act(async () => {
      resolveAdd(mockSourceA);
      await addPromiseResult;
    });

    // Video B's active memberProjectIds must NOT receive p2
    expect(hook.current.memberProjectIds.has('p2')).toBe(false);
    expect(hook.current.actionLoadingProjectId).toBeNull();
  });

  it('protects against stale video switch during in-flight CREATE_PROJECT_WITH_VIDEO', async () => {
    let resolveCreate!: (val: Project) => void;
    const createPromise = new Promise<Project>((resolve) => {
      resolveCreate = resolve;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') return createPromise;
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let createPromiseResult: Promise<Project | null>;
    act(() => {
      createPromiseResult = hook.current.createProjectAndAddCurrentVideo('异步新项目');
    });

    expect(hook.current.isCreating).toBe(true);

    // Switch to video B while creation is in-flight
    hook.rerender(mockVideoB, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // isCreating should immediately reset for video B
    expect(hook.current.isCreating).toBe(false);

    // Resolve creation for video A
    const createdProject: Project = {
      id: 'p-async',
      name: '异步新项目',
      createdAt: 500,
      updatedAt: 500,
    };
    await act(async () => {
      resolveCreate(createdProject);
      await createPromiseResult;
    });

    // Project should not be attached to video B's memberships
    expect(hook.current.memberProjectIds.has('p-async')).toBe(false);
    expect(hook.current.isCreating).toBe(false);
  });

  it('clears loading and error state when drawer closes during in-flight ADD_VIDEO_TO_PROJECT', async () => {
    let rejectAdd!: (err: Error) => void;
    const addPromise = new Promise<Source>((_resolve, reject) => {
      rejectAdd = reject;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'ADD_VIDEO_TO_PROJECT') return addPromise;
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    let addPromiseResult: Promise<boolean>;
    act(() => {
      addPromiseResult = hook.current.addCurrentVideoToProject('p2');
    });

    expect(hook.current.actionLoadingProjectId).toBe('p2');

    // Close the drawer
    hook.rerender(mockVideoA, { enabled: false, isOpen: false });
    await act(async () => {
      await Promise.resolve();
    });

    // Loading should be cleared immediately upon close
    expect(hook.current.actionLoadingProjectId).toBeNull();

    // Reopen the drawer
    hook.rerender(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Reject the old in-flight request
    await act(async () => {
      rejectAdd(new Error('Old request failed'));
      await addPromiseResult;
    });

    // Reopened drawer must NOT display error from old closed drawer session!
    expect(hook.current.error).toBeNull();
    expect(hook.current.actionLoadingProjectId).toBeNull();
  });

  it('clears isCreating and error state when drawer closes during in-flight CREATE_PROJECT_WITH_VIDEO', async () => {
    let rejectCreate!: (err: Error) => void;
    const createPromise = new Promise<Project>((_resolve, reject) => {
      rejectCreate = reject;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') return createPromise;
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    let createPromiseResult: Promise<Project | null>;
    act(() => {
      createPromiseResult = hook.current.createProjectAndAddCurrentVideo('新项目');
    });

    expect(hook.current.isCreating).toBe(true);

    // Close the drawer
    hook.rerender(mockVideoA, { enabled: false, isOpen: false });
    await act(async () => {
      await Promise.resolve();
    });

    expect(hook.current.isCreating).toBe(false);

    // Reopen the drawer
    hook.rerender(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Reject the old in-flight request
    await act(async () => {
      rejectCreate(new Error('Old create failed'));
      await createPromiseResult;
    });

    // Reopened drawer must not have error or isCreating from old session
    expect(hook.current.error).toBeNull();
    expect(hook.current.isCreating).toBe(false);
  });

  it('clears loadingProjects and loadingMemberships when drawer closes, and prevents stale fetch from mutating reopened session', async () => {
    let resolveFirstProjects!: (val: Project[]) => void;
    const firstProjectsPromise = new Promise<Project[]>((resolve) => {
      resolveFirstProjects = resolve;
    });

    let resolveFirstMemberships!: (val: Project[]) => void;
    const firstMembershipsPromise = new Promise<Project[]>((resolve) => {
      resolveFirstMemberships = resolve;
    });

    let fetchCount = 0;
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') {
        fetchCount += 1;
        if (fetchCount === 1) return firstProjectsPromise;
        return projectsList;
      }
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        return firstMembershipsPromise;
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // In-flight read operations are loading
    expect(hook.current.loadingProjects).toBe(true);
    expect(hook.current.loadingMemberships).toBe(true);

    // Close the drawer while fetches are pending
    hook.rerender(mockVideoA, { enabled: false, isOpen: false });
    await act(async () => {
      await Promise.resolve();
    });

    // Both loading states must be cleared immediately when session closes
    expect(hook.current.loadingProjects).toBe(false);
    expect(hook.current.loadingMemberships).toBe(false);
    expect(hook.current.error).toBeNull();

    // Reopen the drawer with fresh fetch
    let resolveSecondProjects!: (val: Project[]) => void;
    const secondProjectsPromise = new Promise<Project[]>((resolve) => {
      resolveSecondProjects = resolve;
    });
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return secondProjectsPromise;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [{ id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 }];
      return null;
    });

    hook.rerender(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // The new session is waiting for its own fetch
    expect(hook.current.loadingProjects).toBe(true);

    // Now resolve the old first projects promise from the previous session
    await act(async () => {
      resolveFirstProjects([{ id: 'p-old', name: '旧项目', createdAt: 1, updatedAt: 1 }]);
      await Promise.resolve();
    });

    // The old fetch must NOT prematurely set loadingProjects to false for the active session!
    expect(hook.current.loadingProjects).toBe(true);
    expect(hook.current.projects.some((p) => p.id === 'p-old')).toBe(false);

    // Now resolve the second projects promise for the active session
    await act(async () => {
      resolveSecondProjects([{ id: 'p-new', name: '新会话项目', createdAt: 2, updatedAt: 2 }]);
      await Promise.resolve();
    });

    expect(hook.current.loadingProjects).toBe(false);
    expect(hook.current.projects.some((p) => p.id === 'p-new')).toBe(true);
  });

  it('clears loadingMemberships and prevents stale fetch error when video identity changes while fetch is pending', async () => {
    let rejectFirstMemberships!: (err: Error) => void;
    const firstMembershipsPromise = new Promise<Project[]>((_resolve, reject) => {
      rejectFirstMemberships = reject;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string; video?: { vid: string } }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        if (msg.video?.vid === 'video-a') {
          return firstMembershipsPromise;
        }
        if (msg.video?.vid === 'video-b') {
          return [{ id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 }];
        }
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(hook.current.loadingMemberships).toBe(true);

    // Switch video to video B while video A fetch is pending
    hook.rerender(mockVideoB, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Now reject video A's old in-flight request
    await act(async () => {
      rejectFirstMemberships(new Error('Video A network error'));
      await Promise.resolve();
    });

    // Video B must NOT inherit video A's error
    expect(hook.current.error).toBeNull();
    // Video B's memberships should settle correctly
    expect(hook.current.memberProjectIds.has('p2')).toBe(true);
    expect(hook.current.loadingMemberships).toBe(false);
  });

  it('(1) A has membership -> switch B -> B GET_SOURCE_PROJECTS remains pending -> membership IDs immediately empty', async () => {
    // 1. Initial state: Video A has membership 'p1'
    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.memberProjectIds.has('p1')).toBe(true);

    // 2. Prepare mock: Video B GET_SOURCE_PROJECTS remains pending
    let resolveB!: (val: Project[]) => void;
    const pendingBPromise = new Promise<Project[]>((resolve) => {
      resolveB = resolve;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string; video?: { vid: string } }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        if (msg.video?.vid === 'video-a') {
          return [{ id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 }];
        }
        if (msg.video?.vid === 'video-b') {
          return pendingBPromise;
        }
      }
      return null;
    });

    // 3. Switch to Video B
    hook.rerender(mockVideoB, { enabled: true, isOpen: true });

    // Assert: membership IDs are immediately empty synchronously with session invalidation, before B settles!
    expect(hook.current.memberProjectIds.size).toBe(0);
    expect(hook.current.memberProjectIds.has('p1')).toBe(false);
    expect(hook.current.loadingMemberships).toBe(true);

    // 4. Later when Video B settles
    await act(async () => {
      resolveB([{ id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 }]);
      await Promise.resolve();
    });

    expect(hook.current.memberProjectIds.has('p2')).toBe(true);
    expect(hook.current.memberProjectIds.has('p1')).toBe(false);
    expect(hook.current.loadingMemberships).toBe(false);
  });

  it('synchronously initializes loadingMemberships to true on mount when video is present and enabled/open', () => {
    let initialLoading: boolean | undefined;
    let initialMemberCount: number | undefined;

    function Probe() {
      const res = useProjects(mockVideoA, { enabled: true, isOpen: true });
      if (initialLoading === undefined) {
        initialLoading = res.loadingMemberships;
        initialMemberCount = res.memberProjectIds.size;
      }
      return null;
    }

    act(() => {
      create(<Probe />);
    });

    expect(initialLoading).toBe(true);
    expect(initialMemberCount).toBe(0);
  });

  it('initializes loadingMemberships to false on mount when video is null or disabled/closed', () => {
    let noVideoLoading: boolean | undefined;
    let disabledLoading: boolean | undefined;

    function ProbeNoVideo() {
      const res = useProjects(null, { enabled: true, isOpen: true });
      noVideoLoading = res.loadingMemberships;
      return null;
    }

    function ProbeDisabled() {
      const res = useProjects(mockVideoA, { enabled: false, isOpen: false });
      disabledLoading = res.loadingMemberships;
      return null;
    }

    act(() => {
      create(<ProbeNoVideo />);
      create(<ProbeDisabled />);
    });

    expect(noVideoLoading).toBe(false);
    expect(disabledLoading).toBe(false);
  });

  it('(2) A has membership -> switch B -> B membership request rejects -> IDs stay empty and A membership never returns', async () => {
    // 1. Initial state: Video A has membership 'p1'
    const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.memberProjectIds.has('p1')).toBe(true);

    // 2. Prepare mock: Video B GET_SOURCE_PROJECTS rejects
    sendMessageMock.mockImplementation(async (msg: { type: string; video?: { vid: string } }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        if (msg.video?.vid === 'video-a') {
          return [{ id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 }];
        }
        if (msg.video?.vid === 'video-b') {
          throw new Error('Video B fetch failed');
        }
      }
      return null;
    });

    // 3. Switch to Video B
    hook.rerender(mockVideoB, { enabled: true, isOpen: true });

    // Await rejection handling in act
    await act(async () => {
      await Promise.resolve();
    });

    // Assert: IDs stay empty and A membership never returns
    expect(hook.current.memberProjectIds.size).toBe(0);
    expect(hook.current.memberProjectIds.has('p1')).toBe(false);
    expect(hook.current.error).toBe('Video B fetch failed');
  });

  describe('P7B batch membership and action state', () => {
    it('selection batch calls each distinct part independently and dedupes input by tid+vid', async () => {
      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      sendMessageMock.mockClear();

      let batchResult!: ProjectBatchResult;
      await act(async () => {
        batchResult = await hook.current.addVideosToProject('p2', [
          mockVideoA,
          mockVideoB,
          mockVideoA, // duplicate ref
          mockVideoC,
        ]);
      });

      // Assert deduped: exactly 3 ADD_VIDEO_TO_PROJECT calls in order
      const addCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT',
      );
      expect(addCalls).toHaveLength(3);
      expect(addCalls[0]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p2',
        video: mockVideoA,
      });
      expect(addCalls[1]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p2',
        video: mockVideoB,
      });
      expect(addCalls[2]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p2',
        video: mockVideoC,
      });

      expect(batchResult).toEqual({
        succeeded: [mockVideoA, mockVideoB, mockVideoC],
        failed: [],
        stale: false,
      });
      expect(hook.current.memberProjectIds.has('p2')).toBe(true);
      expect(hook.current.actionLoadingProjectId).toBeNull();
      expect(hook.current.error).toBeNull();
    });

    it('partial rejection yet later part succeeds and result preserves both without rollback', async () => {
      const membershipsByVideo = new Map<string, Set<string>>([
        ['generic:video-a', new Set(['p1'])],
        ['bilibili:video-b', new Set()],
      ]);

      sendMessageMock.mockImplementation(
        async (msg: { type: string; video?: { tid: string; vid: string }; projectId?: string }) => {
          if (msg.type === 'GET_PROJECTS') return projectsList;
          if (msg.type === 'GET_SOURCE_PROJECTS') {
            const key = `${msg.video?.tid}:${msg.video?.vid}`;
            const set = membershipsByVideo.get(key) ?? new Set();
            return projectsList.filter((p) => set.has(p.id));
          }
          if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
            if (msg.video?.vid === 'video-a') {
              throw new Error('部分视频A添加被拒');
            }
            const key = `${msg.video?.tid}:${msg.video?.vid}`;
            let set = membershipsByVideo.get(key);
            if (!set) {
              set = new Set();
              membershipsByVideo.set(key, set);
            }
            set.add(msg.projectId as string);
            return mockSourceA;
          }
          return null;
        },
      );

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let batchResult!: ProjectBatchResult;
      await act(async () => {
        batchResult = await hook.current.addVideosToProject('p2', [mockVideoA, mockVideoB]);
      });

      // Video A failed, Video B succeeded
      expect(batchResult.failed).toEqual([mockVideoA]);
      expect(batchResult.succeeded).toEqual([mockVideoB]);
      expect(batchResult.stale).toBe(false);

      // Current video (Video A) failed, so its membership does not include p2
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);
      // Hook error communicates the failure without being erased by membership refresh
      expect(hook.current.error).toBe('部分视频A添加被拒');
      expect(hook.current.actionLoadingProjectId).toBeNull();
    });

    it('repeated input/second batch is safe (message calls can repeat; no false new local membership beyond current)', async () => {
      // Memberships partitioned per video
      const membershipsByVideo = new Map<string, Set<string>>([
        ['generic:video-a', new Set(['p1'])],
        ['bilibili:video-b', new Set()],
      ]);

      sendMessageMock.mockImplementation(
        async (msg: { type: string; video?: { tid: string; vid: string }; projectId?: string }) => {
          if (msg.type === 'GET_PROJECTS') return projectsList;
          if (msg.type === 'GET_SOURCE_PROJECTS') {
            const key = `${msg.video?.tid}:${msg.video?.vid}`;
            const set = membershipsByVideo.get(key) ?? new Set();
            return projectsList.filter((p) => set.has(p.id));
          }
          if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
            const key = `${msg.video?.tid}:${msg.video?.vid}`;
            let set = membershipsByVideo.get(key);
            if (!set) {
              set = new Set();
              membershipsByVideo.set(key, set);
            }
            set.add(msg.projectId as string);
            return mockSourceA;
          }
          return null;
        },
      );

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hook.current.memberProjectIds.has('p1')).toBe(true);
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);

      // First batch: add Video B to p2
      let firstBatchResult!: ProjectBatchResult;
      await act(async () => {
        firstBatchResult = await hook.current.addVideosToProject('p2', [mockVideoB]);
      });

      expect(firstBatchResult.succeeded).toEqual([mockVideoB]);
      expect(firstBatchResult.failed).toEqual([]);
      // Current video (Video A) must NOT falsely claim p2 membership!
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);

      // Second batch: repeated call with same input is safe
      let secondBatchResult!: ProjectBatchResult;
      await act(async () => {
        secondBatchResult = await hook.current.addVideosToProject('p2', [mockVideoB]);
      });

      expect(secondBatchResult.succeeded).toEqual([mockVideoB]);
      expect(secondBatchResult.failed).toEqual([]);
      // Still no false local membership for Video A
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);
      expect(hook.current.memberProjectIds.has('p1')).toBe(true);
    });

    it('batch creation makes one CREATE_PROJECT then per-video ADD_VIDEO_TO_PROJECT and preserves success on later part failure', async () => {
      let createdProj: Project | null = null;
      sendMessageMock.mockImplementation(
        async (msg: { type: string; name?: string; description?: string; video?: VideoInfo; projectId?: string }) => {
          if (msg.type === 'GET_PROJECTS') return projectsList;
          if (msg.type === 'GET_SOURCE_PROJECTS') {
            return projectsList.filter((p) => memberships.has(p.id));
          }
          if (msg.type === 'CREATE_PROJECT') {
            createdProj = {
              id: 'p-batch',
              name: msg.name as string,
              description: msg.description as string | undefined,
              createdAt: 400,
              updatedAt: 400,
            };
            projectsList.push(createdProj);
            return createdProj;
          }
          if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
            if (msg.video?.vid === 'video-b') {
              throw new Error('视频 B 添加失败');
            }
            if (msg.video?.vid === 'video-a') {
              memberships.add('p-batch');
            }
            return mockSourceA;
          }
          return null;
        },
      );

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let res!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        res = await hook.current.createProjectAndAddVideos('批量项目', '批量描述', [
          mockVideoA,
          mockVideoB,
          mockVideoC,
        ]);
      });

      // Verifications:
      // 1. Exactly 1 CREATE_PROJECT call
      const createCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT',
      );
      expect(createCalls).toHaveLength(1);
      expect(createCalls[0]?.[0]).toEqual({
        type: 'CREATE_PROJECT',
        name: '批量项目',
        description: '批量描述',
      });

      // 2. Explicitly 0 CREATE_PROJECT_WITH_VIDEO calls for batch creation
      const createWithVideoCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT_WITH_VIDEO',
      );
      expect(createWithVideoCalls).toHaveLength(0);

      // 3. Exactly 3 ADD_VIDEO_TO_PROJECT calls for all videos in order (mockVideoA, mockVideoB, mockVideoC)
      const addCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT',
      );
      expect(addCalls).toHaveLength(3);
      expect(addCalls[0]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-batch',
        video: mockVideoA,
      });
      expect(addCalls[1]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-batch',
        video: mockVideoB,
      });
      expect(addCalls[2]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-batch',
        video: mockVideoC,
      });

      // 4. Project is retained and NOT rolled back
      expect(res.project).not.toBeNull();
      expect(res.project?.id).toBe('p-batch');
      expect(res.result.succeeded).toEqual([mockVideoA, mockVideoC]);
      expect(res.result.failed).toEqual([mockVideoB]);
      expect(res.result.stale).toBe(false);

      // 5. Hook state: project exists in projects, current video is member, error communicates partial failure
      expect(hook.current.projects.some((p) => p.id === 'p-batch')).toBe(true);
      expect(hook.current.memberProjectIds.has('p-batch')).toBe(true);
      expect(hook.current.isCreating).toBe(false);
      expect(hook.current.error).toBe('视频 B 添加失败');
    });

    it('P1 add rejection followed by P2 and P3 attempted/successful; created project remains and batch result accurately reports P1 failed, P2/P3 succeeded', async () => {
      let createdProj: Project | null = null;
      sendMessageMock.mockImplementation(
        async (msg: { type: string; name?: string; description?: string; video?: VideoInfo; projectId?: string }) => {
          if (msg.type === 'GET_PROJECTS') return projectsList;
          if (msg.type === 'GET_SOURCE_PROJECTS') {
            return projectsList.filter((p) => memberships.has(p.id));
          }
          if (msg.type === 'CREATE_PROJECT') {
            createdProj = {
              id: 'p-p1-fail',
              name: msg.name as string,
              description: msg.description as string | undefined,
              createdAt: 450,
              updatedAt: 450,
            };
            projectsList.push(createdProj);
            return createdProj;
          }
          if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
            if (msg.video?.vid === 'video-a') {
              throw new Error('P1 添加被拒');
            }
            return mockSourceA;
          }
          return null;
        },
      );

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let res!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        res = await hook.current.createProjectAndAddVideos('测试项目', undefined, [
          mockVideoA, // P1
          mockVideoB, // P2
          mockVideoC, // P3
        ]);
      });

      // Assert CREATE_PROJECT was called and CREATE_PROJECT_WITH_VIDEO was not
      const createCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT',
      );
      expect(createCalls).toHaveLength(1);
      const createWithVideoCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT_WITH_VIDEO',
      );
      expect(createWithVideoCalls).toHaveLength(0);

      // All 3 videos attempted ADD in order
      const addCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT',
      );
      expect(addCalls).toHaveLength(3);
      expect(addCalls[0]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-p1-fail',
        video: mockVideoA,
      });
      expect(addCalls[1]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-p1-fail',
        video: mockVideoB,
      });
      expect(addCalls[2]?.[0]).toEqual({
        type: 'ADD_VIDEO_TO_PROJECT',
        projectId: 'p-p1-fail',
        video: mockVideoC,
      });

      // Created project remains and batch result accurately reports P1 failed, P2/P3 succeeded
      expect(res.project).not.toBeNull();
      expect(res.project?.id).toBe('p-p1-fail');
      expect(res.result.succeeded).toEqual([mockVideoB, mockVideoC]);
      expect(res.result.failed).toEqual([mockVideoA]);
      expect(res.result.stale).toBe(false);

      // Current video (Video A) was P1 and failed, so it is not a member
      expect(hook.current.memberProjectIds.has('p-p1-fail')).toBe(false);
      expect(hook.current.projects.some((p) => p.id === 'p-p1-fail')).toBe(true);
      expect(hook.current.error).toBe('P1 添加被拒');
      expect(hook.current.isCreating).toBe(false);
    });

    it('all selected P adds reject; CREATE_PROJECT succeeds and resulting project remains (and zero successes / failures reported)', async () => {
      let createdProj: Project | null = null;
      sendMessageMock.mockImplementation(
        async (msg: { type: string; name?: string; description?: string; video?: VideoInfo; projectId?: string }) => {
          if (msg.type === 'GET_PROJECTS') return projectsList;
          if (msg.type === 'GET_SOURCE_PROJECTS') return [];
          if (msg.type === 'CREATE_PROJECT') {
            createdProj = {
              id: 'p-all-fail',
              name: msg.name as string,
              description: msg.description as string | undefined,
              createdAt: 460,
              updatedAt: 460,
            };
            projectsList.push(createdProj);
            return createdProj;
          }
          if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
            throw new Error(`视频 ${msg.video?.vid} 添加失败`);
          }
          return null;
        },
      );

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let res!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        res = await hook.current.createProjectAndAddVideos('全失败项目', undefined, [mockVideoA, mockVideoB]);
      });

      // Assert CREATE_PROJECT was called and CREATE_PROJECT_WITH_VIDEO was not
      const createCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT',
      );
      expect(createCalls).toHaveLength(1);
      const createWithVideoCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT_WITH_VIDEO',
      );
      expect(createWithVideoCalls).toHaveLength(0);

      // Both videos were attempted
      const addCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT',
      );
      expect(addCalls).toHaveLength(2);

      // Project remains created!
      expect(res.project).not.toBeNull();
      expect(res.project?.id).toBe('p-all-fail');
      // Zero successes, all failures reported
      expect(res.result.succeeded).toEqual([]);
      expect(res.result.failed).toEqual([mockVideoA, mockVideoB]);
      expect(res.result.stale).toBe(false);

      // Hook state
      expect(hook.current.projects.some((p) => p.id === 'p-all-fail')).toBe(true);
      expect(hook.current.memberProjectIds.has('p-all-fail')).toBe(false);
      expect(hook.current.error).toBe('视频 video-b 添加失败');
      expect(hook.current.isCreating).toBe(false);
    });

    it('stale video switch halts remaining mutations and does not mutate Video B membership/UI', async () => {
      let resolveAddA!: (val: Source) => void;
      const addAPromise = new Promise<Source>((resolve) => {
        resolveAddA = resolve;
      });

      sendMessageMock.mockImplementation(async (msg: { type: string; video?: VideoInfo }) => {
        if (msg.type === 'GET_PROJECTS') return projectsList;
        if (msg.type === 'GET_SOURCE_PROJECTS') return [];
        if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
          if (msg.video?.vid === 'video-a') return addAPromise;
          return mockSourceA;
        }
        return null;
      });

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let batchPromise!: Promise<ProjectBatchResult>;
      act(() => {
        batchPromise = hook.current.addVideosToProject('p2', [mockVideoA, mockVideoB]);
      });

      expect(hook.current.actionLoadingProjectId).toBe('p2');

      // User switches to Video B while first call (video A) is in-flight
      hook.rerender(mockVideoB, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
      });

      expect(hook.current.actionLoadingProjectId).toBeNull();

      // Resolve video A
      let batchResult!: ProjectBatchResult;
      await act(async () => {
        resolveAddA(mockSourceA);
        batchResult = await batchPromise;
      });

      // Stale batch returns stale: true
      expect(batchResult.stale).toBe(true);
      expect(batchResult.succeeded).toEqual([mockVideoA]);

      // Message for video B must NEVER have been sent because operation halted upon becoming stale!
      const addCallsForB = sendMessageMock.mock.calls.filter(
        (args: unknown[]) =>
          (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT' &&
          (args[0] as { video?: VideoInfo }).video?.vid === 'video-b',
      );
      expect(addCallsForB).toHaveLength(0);

      // Video B's UI/membership is clean and unpolluted
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);
      expect(hook.current.actionLoadingProjectId).toBeNull();
      expect(hook.current.error).toBeNull();
    });

    it('CREATE_PROJECT rejection means zero ADD_VIDEO_TO_PROJECT sends and returns project null with all items failed without fabrication', async () => {
      sendMessageMock.mockImplementation(async (msg: { type: string }) => {
        if (msg.type === 'GET_PROJECTS') return projectsList;
        if (msg.type === 'GET_SOURCE_PROJECTS') return [];
        if (msg.type === 'CREATE_PROJECT') {
          throw new Error('数据库拒绝创建项目');
        }
        return null;
      });

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      let res!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        res = await hook.current.createProjectAndAddVideos('失败项目', undefined, [mockVideoA, mockVideoB]);
      });

      expect(res.project).toBeNull();
      expect(res.result.succeeded).toEqual([]);
      expect(res.result.failed).toEqual([mockVideoA, mockVideoB]);
      expect(res.result.stale).toBe(false);

      // Verify zero CREATE_PROJECT_WITH_VIDEO and zero ADD_VIDEO_TO_PROJECT calls were made
      const createWithVideoCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT_WITH_VIDEO',
      );
      expect(createWithVideoCalls).toHaveLength(0);

      const createCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT',
      );
      expect(createCalls).toHaveLength(1);

      const addCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT',
      );
      expect(addCalls).toHaveLength(0);

      // Hook state
      expect(hook.current.isCreating).toBe(false);
      expect(hook.current.error).toBe('数据库拒绝创建项目');
      expect(hook.current.projects.some((p) => p.name === '失败项目')).toBe(false);
    });

    it('batch creation validates empty name or empty videos before IPC', async () => {
      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      sendMessageMock.mockClear();

      // Empty name
      let emptyNameRes!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        emptyNameRes = await hook.current.createProjectAndAddVideos('   ', undefined, [mockVideoA]);
      });
      expect(emptyNameRes.project).toBeNull();
      expect(emptyNameRes.result.failed).toEqual([mockVideoA]);
      expect(hook.current.error).toBe('项目名称不能为空');
      expect(sendMessageMock).not.toHaveBeenCalled();

      // Empty videos
      let emptyVideosRes!: { project: Project | null; result: ProjectBatchResult };
      await act(async () => {
        emptyVideosRes = await hook.current.createProjectAndAddVideos('有效名称', undefined, []);
      });
      expect(emptyVideosRes.project).toBeNull();
      expect(emptyVideosRes.result.failed).toEqual([]);
      expect(hook.current.error).toBe('请选择至少一个有效视频');
      expect(sendMessageMock).not.toHaveBeenCalled();
    });

    it('production-shaped mutationActive false while in-flight halts mutations and clears flags without erasing reads or membership', async () => {
      let resolveAddA!: (val: Source) => void;
      const addAPromise = new Promise<Source>((resolve) => {
        resolveAddA = resolve;
      });

      sendMessageMock.mockImplementation(async (msg: { type: string; video?: VideoInfo }) => {
        if (msg.type === 'GET_PROJECTS') return projectsList;
        if (msg.type === 'GET_SOURCE_PROJECTS') {
          return projectsList.filter((p) => memberships.has(p.id));
        }
        if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
          if (msg.video?.vid === 'video-a') return addAPromise;
          return mockSourceA;
        }
        return null;
      });

      // Hook starts with reads active (isOpen: true) and mutation active (drawer open: mutationActive: true)
      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true, mutationActive: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Normal read membership is populated
      expect(hook.current.memberProjectIds.has('p1')).toBe(true);

      // Start batch mutation
      let batchPromise!: Promise<ProjectBatchResult>;
      act(() => {
        batchPromise = hook.current.addVideosToProject('p2', [mockVideoA, mockVideoB]);
      });

      expect(hook.current.actionLoadingProjectId).toBe('p2');

      // Drawer closes in App: mutationActive becomes false, BUT reads remain active (isOpen: true)!
      hook.rerender(mockVideoA, { enabled: true, isOpen: true, mutationActive: false });
      await act(async () => {
        await Promise.resolve();
      });

      // Crucial: mutation flags synchronously clear...
      expect(hook.current.actionLoadingProjectId).toBeNull();
      // ...BUT ordinary current-video membership read state is NOT erased or disabled!
      expect(hook.current.memberProjectIds.has('p1')).toBe(true);
      expect(hook.current.loadingMemberships).toBe(false);

      // Now resolve the in-flight write for Video A
      let batchResult!: ProjectBatchResult;
      await act(async () => {
        resolveAddA(mockSourceA);
        batchResult = await batchPromise;
      });

      // Stale batch returns stale: true
      expect(batchResult.stale).toBe(true);
      expect(batchResult.succeeded).toEqual([mockVideoA]);

      // Video B write was never sent!
      const addCallsForB = sendMessageMock.mock.calls.filter(
        (args: unknown[]) =>
          (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT' &&
          (args[0] as { video?: VideoInfo }).video?.vid === 'video-b',
      );
      expect(addCallsForB).toHaveLength(0);

      // Membership read remains clean and intact
      expect(hook.current.memberProjectIds.has('p1')).toBe(true);
      expect(hook.current.memberProjectIds.has('p2')).toBe(false);
      expect(hook.current.actionLoadingProjectId).toBeNull();
      expect(hook.current.error).toBeNull();
    });

    it('in-hook concurrency: deferred batch add rejects direct create call without sending CREATE, batch completes untruncated, both flags clear', async () => {
      let resolveAddA!: (val: Source) => void;
      const addAPromise = new Promise<Source>((resolve) => {
        resolveAddA = resolve;
      });

      sendMessageMock.mockImplementation(async (msg: { type: string; video?: VideoInfo }) => {
        if (msg.type === 'GET_PROJECTS') return projectsList;
        if (msg.type === 'GET_SOURCE_PROJECTS') return [];
        if (msg.type === 'ADD_VIDEO_TO_PROJECT') {
          if (msg.video?.vid === 'video-a') return addAPromise;
          return mockSourceA;
        }
        if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') {
          return { id: 'p-concur', name: '并发项目', createdAt: 500, updatedAt: 500 };
        }
        return null;
      });

      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true, mutationActive: true });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Start batch add of [mockVideoA, mockVideoB]
      let batchPromise!: Promise<ProjectBatchResult>;
      act(() => {
        batchPromise = hook.current.addVideosToProject('p2', [mockVideoA, mockVideoB]);
      });

      expect(hook.current.actionLoadingProjectId).toBe('p2');
      expect(hook.current.isCreating).toBe(false);

      // While batch is in-flight, attempt a concurrent direct create
      let concurrentCreateResult: Project | null = 'not-null' as unknown as Project;
      await act(async () => {
        concurrentCreateResult = await hook.current.createProjectAndAddCurrentVideo('并发项目');
      });

      // Second operation was rejected by synchronous busy guard
      expect(concurrentCreateResult).toBeNull();

      // Verify NO CREATE_PROJECT_WITH_VIDEO message was sent!
      const createCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'CREATE_PROJECT_WITH_VIDEO',
      );
      expect(createCalls).toHaveLength(0);

      // Settle the deferred batch write for Video A
      let batchResult!: ProjectBatchResult;
      await act(async () => {
        resolveAddA(mockSourceA);
        batchResult = await batchPromise;
      });

      // First batch completed untruncated (both Video A and Video B succeeded)
      expect(batchResult.stale).toBe(false);
      expect(batchResult.succeeded).toEqual([mockVideoA, mockVideoB]);
      expect(batchResult.failed).toEqual([]);

      // Verify Video B was indeed sent
      const addCallsForB = sendMessageMock.mock.calls.filter(
        (args: unknown[]) =>
          (args[0] as { type: string }).type === 'ADD_VIDEO_TO_PROJECT' &&
          (args[0] as { video?: VideoInfo }).video?.vid === 'video-b',
      );
      expect(addCallsForB).toHaveLength(1);

      // Both loading/creating flags clear cleanly
      expect(hook.current.actionLoadingProjectId).toBeNull();
      expect(hook.current.isCreating).toBe(false);
    });

    it('single mutations honor mutationActive: false by rejecting without IPC', async () => {
      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true, mutationActive: false });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      sendMessageMock.mockClear();

      let addResult = true;
      await act(async () => {
        addResult = await hook.current.addCurrentVideoToProject('p2');
      });
      expect(addResult).toBe(false);

      let createResult: Project | null = null;
      await act(async () => {
        createResult = await hook.current.createProjectAndAddCurrentVideo('新项目');
      });
      expect(createResult).toBeNull();

      expect(sendMessageMock).not.toHaveBeenCalled();
    });

    it('manages hasLoadedProjects lifecycle flag accurately across states and video changes', async () => {
      let resolveProjects!: (val: Project[]) => void;
      let rejectProjects!: (err: unknown) => void;
      sendMessageMock.mockImplementation(async (msg: unknown) => {
        const type = (msg as { type: string }).type;
        if (type === 'GET_PROJECTS') {
          return new Promise<Project[]>((resolve, reject) => {
            resolveProjects = resolve;
            rejectProjects = reject;
          });
        }
        if (type === 'GET_SOURCE_PROJECTS') {
          return [];
        }
        return null;
      });

      // 1. Initial state: false while pending
      const hook = renderHook(mockVideoA, { enabled: true, isOpen: true });
      expect(hook.current.hasLoadedProjects).toBe(false);

      // 2. Successful response (even empty array): becomes true
      await act(async () => {
        resolveProjects([]);
        await Promise.resolve();
      });
      expect(hook.current.hasLoadedProjects).toBe(true);

      // 3. Disabled / closed: synchronously resets to false
      hook.rerender(mockVideoA, { enabled: false, isOpen: false });
      expect(hook.current.hasLoadedProjects).toBe(false);

      // 4. Re-enabled: pending request is false until new response arrives
      hook.rerender(mockVideoA, { enabled: true, isOpen: true });
      expect(hook.current.hasLoadedProjects).toBe(false);

      // Rejecting request: remains false
      await act(async () => {
        rejectProjects(new Error('Network failure'));
        await Promise.resolve();
      });
      expect(hook.current.hasLoadedProjects).toBe(false);

      // Re-trigger via refresh: becomes true on success
      let refreshPromise!: Promise<void>;
      act(() => {
        refreshPromise = hook.current.refresh();
      });
      expect(hook.current.hasLoadedProjects).toBe(false);
      await act(async () => {
        resolveProjects([{ id: 'p1', name: '项目1', createdAt: 1, updatedAt: 1 }]);
        await refreshPromise;
      });
      expect(hook.current.hasLoadedProjects).toBe(true);

      // 5. Video identity change while enabled/open does NOT reset hasLoadedProjects or trigger unnecessary GET_PROJECTS
      sendMessageMock.mockClear();
      hook.rerender(mockVideoB, { enabled: true, isOpen: true });
      expect(hook.current.hasLoadedProjects).toBe(true);

      const getProjectsCalls = sendMessageMock.mock.calls.filter(
        (args: unknown[]) => (args[0] as { type: string }).type === 'GET_PROJECTS',
      );
      expect(getProjectsCalls).toHaveLength(0);
    });
  });
});
