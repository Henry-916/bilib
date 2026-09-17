import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { send, type ProjectSourceImportJob, type Source } from '@/core/messaging';
import type { VideoInfo } from '@/core/transcript';
import {
  IMPORT_JOB_POLL_MS,
  useProjectSourceImport,
  type UseProjectSourceImportOptions,
  type UseProjectSourceImportResult,
} from './useProjectSourceImport';

vi.mock('@/core/messaging', async () => {
  const actual = await vi.importActual<typeof import('@/core/messaging')>('@/core/messaging');
  return {
    ...actual,
    send: vi.fn(async () => null),
  };
});

function Harness({
  options,
  onReady,
}: {
  options: UseProjectSourceImportOptions;
  onReady: (value: UseProjectSourceImportResult) => void;
}) {
  const value = useProjectSourceImport(options);
  useEffect(() => {
    onReady(value);
  });
  return null;
}

describe('useProjectSourceImport hook', () => {
  const mockSucceededVideos: VideoInfo[] = [
    {
      tid: 'bilibili',
      vid: 'BV1xx_1',
      title: 'Course P1',
      url: 'https://bilibili.com/video/BV1xx?p=1',
      durationMs: 600_000,
    },
    {
      tid: 'bilibili',
      vid: 'BV1xx_2',
      title: 'Course P2',
      url: 'https://bilibili.com/video/BV1xx?p=2',
      durationMs: 600_000,
    },
  ];

  const mockProjectSources: Source[] = [
    {
      id: 'src-p1',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1xx_1',
      title: 'Course P1',
      url: 'https://bilibili.com/video/BV1xx?p=1',
      video: { tid: 'bilibili', vid: 'BV1xx_1' },
      createdAt: 10,
      updatedAt: 10,
    },
    {
      id: 'src-p2',
      type: 'video',
      canonicalKey: 'video:bilibili:BV1xx_2',
      title: 'Course P2',
      url: 'https://bilibili.com/video/BV1xx?p=2',
      video: { tid: 'bilibili', vid: 'BV1xx_2' },
      createdAt: 20,
      updatedAt: 20,
    },
    {
      id: 'src-yt',
      type: 'video',
      canonicalKey: 'video:youtube:yt-video',
      title: 'YouTube Video in Project',
      url: 'https://youtube.com/watch?v=yt-video',
      video: { tid: 'youtube', vid: 'yt-video' },
      createdAt: 30,
      updatedAt: 30,
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prepares import target with only actual matching Bilibili project sources', async () => {
    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      return null;
    });

    let hookResult!: UseProjectSourceImportResult;
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        <Harness
          options={{ isOpen: true, videoKey: 'bilibili:BV1xx_1' }}
          onReady={(val) => {
            hookResult = val;
          }}
        />,
      );
    });

    expect(hookResult.importTarget).toBeNull();
    expect(hookResult.batchState.status).toBe('idle');

    await act(async () => {
      await hookResult.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });

    expect(send).toHaveBeenCalledWith({ type: 'GET_PROJECT_SOURCES', projectId: 'p-1' });
    expect(hookResult.importTarget).not.toBeNull();
    expect(hookResult.importTarget?.projectId).toBe('p-1');
    expect(hookResult.importTarget?.sources).toHaveLength(2);
    // YouTube source is filtered out
    expect(hookResult.importTarget?.sources.map((s) => s.id)).toEqual(['src-p1', 'src-p2']);
    expect(hookResult.batchState.total).toBe(2);
    renderer.unmount();
  });

  it('does not prepare target if no durable Bilibili sources match succeeded videos', async () => {
    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') {
        // Project only has YouTube sources
        return [mockProjectSources[2] as Source];
      }
      return null;
    });

    let hookResult!: UseProjectSourceImportResult;
    let renderer!: ReactTestRenderer;

    act(() => {
      renderer = create(
        <Harness
          options={{ isOpen: true, videoKey: 'bilibili:BV1xx_1' }}
          onReady={(val) => {
            hookResult = val;
          }}
        />,
      );
    });

    await act(async () => {
      await hookResult.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });

    expect(hookResult.importTarget).toBeNull();
    expect(hookResult.batchState.total).toBe(0);
    renderer.unmount();
  });

  /* ------------------------------------------------ durable job observer/controller */

  function makeJob(overrides: Partial<ProjectSourceImportJob> = {}): ProjectSourceImportJob {
    return {
      id: 'job-1',
      projectId: 'p-1',
      status: 'running',
      currentIndex: 0,
      items: [
        { sourceId: 'src-p1', title: 'Course P1', video: { tid: 'bilibili', vid: 'BV1xx_1' }, status: 'running' },
        { sourceId: 'src-p2', title: 'Course P2', video: { tid: 'bilibili', vid: 'BV1xx_2' }, status: 'pending' },
      ],
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
  }

  /** A stand-in for the worker: the job lives here, not in the hook. */
  function installWorker(initial: ProjectSourceImportJob | null = null) {
    const worker = { job: initial as ProjectSourceImportJob | null };
    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      switch (msg.type) {
        case 'GET_PROJECT_SOURCES':
          return mockProjectSources;
        case 'START_PROJECT_SOURCE_IMPORT_JOB':
          worker.job = makeJob({
            items: msg.sourceIds.map((sourceId: string, i: number) => ({
              sourceId,
              title: `Course P${i + 1}`,
              video: { tid: 'bilibili', vid: `BV1xx_${i + 1}` },
              status: 'pending',
            })),
            status: 'queued',
          });
          return { ok: true, job: worker.job };
        case 'GET_PROJECT_SOURCE_IMPORT_JOBS':
          return { ok: true, jobs: worker.job ? [worker.job] : [] };
        case 'CANCEL_PROJECT_SOURCE_IMPORT_JOB':
          worker.job = { ...worker.job!, cancelRequested: true };
          return { ok: true, job: worker.job };
        case 'RETRY_PROJECT_SOURCE_IMPORT_JOB':
          worker.job = {
            ...worker.job!,
            status: 'queued',
            items: worker.job!.items.map((item) =>
              item.status === 'indexed' ? item : { ...item, status: 'pending', reason: undefined, error: undefined },
            ),
          };
          return { ok: true, job: worker.job };
        default:
          return null;
      }
    });
    return worker;
  }

  function mount(options: UseProjectSourceImportOptions) {
    const ref: { current: UseProjectSourceImportResult | null } = { current: null };
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<Harness options={options} onReady={(value) => (ref.current = value)} />);
    });
    return {
      get hook() {
        return ref.current!;
      },
      renderer,
      update(next: UseProjectSourceImportOptions) {
        act(() => {
          renderer.update(<Harness options={next} onReady={(value) => (ref.current = value)} />);
        });
      },
    };
  }

  function cancelMessages() {
    return vi
      .mocked(send)
      .mock.calls.map(([m]: any) => m.type)
      .filter((type: string) => type === 'CANCEL_PROJECT_SOURCE_IMPORT' || type === 'CANCEL_PROJECT_SOURCE_IMPORT_JOB');
  }

  it('starts one durable worker job for the prepared sources instead of looping imports in the UI', async () => {
    installWorker();
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await view.hook.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });
    await act(async () => {
      await view.hook.startImport();
    });

    const types = vi.mocked(send).mock.calls.map(([m]: any) => m.type);
    expect(types.filter((t: string) => t === 'START_PROJECT_SOURCE_IMPORT_JOB')).toHaveLength(1);
    expect(types).not.toContain('IMPORT_PROJECT_SOURCE');
    expect(send).toHaveBeenCalledWith({
      type: 'START_PROJECT_SOURCE_IMPORT_JOB',
      projectId: 'p-1',
      sourceIds: ['src-p1', 'src-p2'],
    });
    expect(view.hook.batchState).toMatchObject({ status: 'running', jobId: 'job-1', total: 2 });
    view.renderer.unmount();
  });

  it('follows worker progress by polling while open, including a partial outcome that keeps successes', async () => {
    vi.useFakeTimers();
    try {
      const worker = installWorker(makeJob());
      const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_2' });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(view.hook.batchState).toMatchObject({ status: 'running', currentIndex: 1, currentSourceTitle: 'Course P1' });

      worker.job = makeJob({
        status: 'partial',
        items: [
          { sourceId: 'src-p1', title: 'Course P1', video: { tid: 'bilibili', vid: 'BV1xx_1' }, status: 'indexed' },
          { sourceId: 'src-p2', title: 'Course P2', video: { tid: 'bilibili', vid: 'BV1xx_2' }, status: 'failed', reason: 'no-subtitles', error: 'none' },
        ],
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(IMPORT_JOB_POLL_MS);
      });
      expect(view.hook.batchState).toMatchObject({
        status: 'completed',
        successCount: 1,
        failureCount: 1,
        retryableCount: 1,
      });
      expect(view.hook.batchState.results.map((r) => r.status)).toEqual(['indexed', 'failed']);
      view.renderer.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closing the view or unmounting never cancels, and reopening restores the real job progress', async () => {
    const worker = installWorker();
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await view.hook.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });
    await act(async () => {
      await view.hook.startImport();
    });

    view.update({ isOpen: false, videoKey: 'bilibili:BV1xx_1' });
    expect(view.hook.job).toBeNull();
    expect(cancelMessages()).toEqual([]);

    worker.job = { ...worker.job!, status: 'running', items: [{ ...worker.job!.items[0]!, status: 'indexed' }, { ...worker.job!.items[1]!, status: 'running' }] };
    view.update({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.hook.batchState).toMatchObject({ status: 'running', jobId: 'job-1', successCount: 1, currentIndex: 2 });

    view.renderer.unmount();
    expect(cancelMessages()).toEqual([]);
  });

  it('a video switch hides a job of another series without cancelling it; switching back restores it', async () => {
    installWorker(makeJob());
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.hook.job?.id).toBe('job-1');

    view.update({ isOpen: true, videoKey: 'bilibili:BV9other' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.hook.job).toBeNull();
    expect(view.hook.batchState.status).toBe('idle');

    view.update({ isOpen: true, videoKey: 'bilibili:BV1xx_2' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.hook.job?.id).toBe('job-1');
    expect(cancelMessages()).toEqual([]);
    view.renderer.unmount();
  });

  it('cancel and retry are explicit job commands addressed to the worker', async () => {
    const worker = installWorker(makeJob());
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      await view.hook.cancelImport();
    });
    expect(send).toHaveBeenCalledWith({ type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB', jobId: 'job-1' });
    expect(view.hook.batchState.cancelRequested).toBe(true);

    worker.job = makeJob({
      status: 'cancelled',
      items: [
        { sourceId: 'src-p1', title: 'Course P1', video: { tid: 'bilibili', vid: 'BV1xx_1' }, status: 'indexed' },
        { sourceId: 'src-p2', title: 'Course P2', video: { tid: 'bilibili', vid: 'BV1xx_2' }, status: 'cancelled' },
      ],
    });
    view.update({ isOpen: false, videoKey: 'bilibili:BV1xx_1' });
    view.update({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.hook.batchState).toMatchObject({ status: 'cancelled', successCount: 1, retryableCount: 1 });

    await act(async () => {
      await view.hook.retryImport();
    });
    expect(send).toHaveBeenCalledWith({ type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId: 'job-1' });
    expect(view.hook.job?.items.map((item) => item.status)).toEqual(['indexed', 'pending']);
    expect(view.hook.batchState.status).toBe('running');
    view.renderer.unmount();
  });

  it('surfaces a rejected start as an error without throwing', async () => {
    installWorker();
    const base = vi.mocked(send).getMockImplementation()!;
    vi.mocked(send).mockImplementation(async (msg: any) => {
      if (msg.type === 'START_PROJECT_SOURCE_IMPORT_JOB') throw new Error('worker unavailable');
      return base(msg);
    });
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await view.hook.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });
    await act(async () => {
      await view.hook.startImport();
    });
    expect(view.hook.actionError).toBe('worker unavailable');
    expect(view.hook.batchState.status).toBe('idle');
    view.renderer.unmount();
  });

  it('ignores a second start in the same render window', async () => {
    installWorker();
    const view = mount({ isOpen: true, videoKey: 'bilibili:BV1xx_1' });
    await act(async () => {
      await view.hook.prepareImportTarget('p-1', '测试项目', mockSucceededVideos);
    });
    await act(async () => {
      const first = view.hook.startImport();
      const second = view.hook.startImport();
      await Promise.all([first, second]);
    });
    const starts = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'START_PROJECT_SOURCE_IMPORT_JOB');
    expect(starts).toHaveLength(1);
    view.renderer.unmount();
  });
});
