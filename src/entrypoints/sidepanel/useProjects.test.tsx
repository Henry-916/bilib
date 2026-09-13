import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorReply, type Project, type Source } from '@/core/messaging';
import type { VideoInfo, VideoRef } from '@/core/transcript';
import { useProjects, type UseProjectsOptions } from './useProjects';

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

  it('does not send any message when enabled is false', async () => {
    const hook = renderHook(mockVideoA, { enabled: false });
    await act(async () => {
      await Promise.resolve();
    });

    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(hook.current.projects).toEqual([]);
    expect(hook.current.memberProjectIds.size).toBe(0);
  });

  it('fetches existing projects and video memberships when enabled is true', async () => {
    const hook = renderHook(mockVideoA, { enabled: true });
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
    const hook = renderHook(mockVideoA, { enabled: true });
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

    const hook = renderHook(mockVideoA, { enabled: true });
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

    const hook = renderHook(mockVideoA, { enabled: true });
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

  it('handles tagged background error on GET_PROJECTS and presents error', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') {
        return errorReply('读取项目列表失败');
      }
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.error).toBe('读取项目列表失败');
    expect(hook.current.projects).toEqual([]);
    expect(hook.current.loadingProjects).toBe(false);
  });

  it('handles tagged background error on GET_SOURCE_PROJECTS and presents error', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        return errorReply('读取视频关联项目失败');
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hook.current.error).toBe('读取视频关联项目失败');
    expect(hook.current.memberProjectIds.size).toBe(0);
    expect(hook.current.loadingMemberships).toBe(false);
  });

  it('creates project with video via single atomic CREATE_PROJECT_WITH_VIDEO request with full VideoInfo', async () => {
    const hook = renderHook(mockVideoA, { enabled: true });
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

    // Exactly one atomic CREATE_PROJECT_WITH_VIDEO request was sent
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'CREATE_PROJECT_WITH_VIDEO',
      name: '新项目',
      description: '新描述',
      video: mockVideoA,
    });

    // Neither sequential CREATE_PROJECT nor ADD_VIDEO_TO_PROJECT was sent
    const calledTypes = sendMessageMock.mock.calls.map(([arg]) => (arg as { type: string }).type);
    expect(calledTypes).not.toContain('CREATE_PROJECT');
    expect(calledTypes.filter((t) => t === 'ADD_VIDEO_TO_PROJECT')).toHaveLength(0);

    expect(hook.current.projects.some((p) => p.id === 'p3')).toBe(true);
    expect(hook.current.memberProjectIds.has('p3')).toBe(true);
    expect(hook.current.error).toBeNull();
  });

  it('surfaces a clear error and prevents request when input is VideoRef-only', async () => {
    const videoRefOnly: VideoRef = { tid: 'generic', vid: 'video-ref-only' };
    const hook = renderHook(videoRefOnly, { enabled: true });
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
    expect(hook.current.projects.some((p) => p.name === '新项目')).toBe(false);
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

    const hook = renderHook(mockVideoA, { enabled: true });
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

  it('handles direct rejection on CREATE_PROJECT_WITH_VIDEO without updating projects or memberships', async () => {
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') return [];
      if (msg.type === 'CREATE_PROJECT_WITH_VIDEO') {
        throw new Error('网络请求异常');
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let created: Project | null = null;
    await act(async () => {
      created = await hook.current.createProjectAndAddCurrentVideo('新项目');
    });

    expect(created).toBeNull();
    expect(hook.current.error).toBe('网络请求异常');
    expect(hook.current.projects.some((p) => p.name === '新项目')).toBe(false);
    expect(hook.current.memberProjectIds.size).toBe(0);
    expect(hook.current.isCreating).toBe(false);
  });

  it('validates empty name when creating project', async () => {
    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
    });

    let created: Project | null = null;
    await act(async () => {
      created = await hook.current.createProjectAndAddCurrentVideo('   ');
    });

    expect(created).toBeNull();
    expect(hook.current.error).toBe('项目名称不能为空');
    expect(sendMessageMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CREATE_PROJECT_WITH_VIDEO' }),
    );
  });

  it('fails gracefully when video is null', async () => {
    const hook = renderHook(null, { enabled: true });
    await act(async () => {
      await Promise.resolve();
    });

    expect(hook.current.memberProjectIds.size).toBe(0);

    let addResult = true;
    await act(async () => {
      addResult = await hook.current.addCurrentVideoToProject('p1');
    });
    expect(addResult).toBe(false);
    expect(hook.current.error).toBe('当前没有检测到视频，无法加入项目');

    let createResult: Project | null = null;
    await act(async () => {
      createResult = await hook.current.createProjectAndAddCurrentVideo('项目');
    });
    expect(createResult).toBeNull();
    expect(hook.current.error).toBe('当前没有检测到视频，无法加入项目');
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

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Start creating project for video A
    let createPromiseResult: Promise<Project | null>;
    act(() => {
      createPromiseResult = hook.current.createProjectAndAddCurrentVideo('异步新项目');
    });

    // User switches to video B while creation is in-flight
    hook.rerender(mockVideoB, { enabled: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Now resolve creation for video A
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

    // The project should be added to the overall projects list
    expect(hook.current.projects.some((p) => p.id === 'p-async')).toBe(true);
    // But p-async should NOT be added to video B's active memberProjectIds!
    expect(hook.current.memberProjectIds.has('p-async')).toBe(false);
  });

  it('protects against stale switches when video changes during fetch', async () => {
    let resolveFirstMemberships!: (val: Project[]) => void;
    const firstPromise = new Promise<Project[]>((resolve) => {
      resolveFirstMemberships = resolve;
    });

    sendMessageMock.mockImplementation(async (msg: { type: string; video?: { vid: string } }) => {
      if (msg.type === 'GET_PROJECTS') return projectsList;
      if (msg.type === 'GET_SOURCE_PROJECTS') {
        if (msg.video?.vid === 'video-a') {
          return firstPromise;
        }
        if (msg.video?.vid === 'video-b') {
          return [{ id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 }];
        }
      }
      return null;
    });

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Switch video to mockVideoB before mockVideoA finishes
    hook.rerender(mockVideoB, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Video B finishes
    expect(hook.current.memberProjectIds.has('p2')).toBe(true);

    // Now resolve the late video A response
    await act(async () => {
      resolveFirstMemberships([{ id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 }]);
      await Promise.resolve();
    });

    // video A's response MUST NOT override video B's memberships
    expect(hook.current.memberProjectIds.has('p1')).toBe(false);
    expect(hook.current.memberProjectIds.has('p2')).toBe(true);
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

    const hook = renderHook(mockVideoA, { enabled: true });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Start adding video A to p2
    let addPromiseResult: Promise<boolean>;
    act(() => {
      addPromiseResult = hook.current.addCurrentVideoToProject('p2');
    });

    // User switches to video B while request is in-flight
    hook.rerender(mockVideoB, { enabled: true });
    await act(async () => {
      await Promise.resolve();
    });

    // Now complete the add request for video A
    await act(async () => {
      resolveAdd(mockSourceA);
      await addPromiseResult;
    });

    // The membership for p2 should NOT be added to video B's active memberProjectIds!
    expect(hook.current.memberProjectIds.has('p2')).toBe(false);
  });
});
