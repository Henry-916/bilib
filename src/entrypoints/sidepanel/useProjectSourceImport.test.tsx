import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { send, type Source } from '@/core/messaging';
import type { VideoInfo } from '@/core/transcript';
import {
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

  it('executes sequential queue in exact order, continuing after failure without rollback', async () => {
    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') {
        if (msg.sourceId === 'src-p1') {
          return { ok: false, reason: 'no-subtitles', operationId: msg.operationId, projectId: msg.projectId, sourceId: msg.sourceId };
        }
        if (msg.sourceId === 'src-p2') {
          return { ok: true, status: 'indexed', operationId: msg.operationId, projectId: msg.projectId, sourceId: msg.sourceId };
        }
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

    await act(async () => {
      await hookResult.startImport();
    });

    expect(hookResult.batchState.status).toBe('completed');
    expect(hookResult.batchState.total).toBe(2);
    expect(hookResult.batchState.successCount).toBe(1);
    expect(hookResult.batchState.failureCount).toBe(1);
    expect(hookResult.batchState.results).toHaveLength(2);
    expect(hookResult.batchState.results[0]?.ok).toBe(false);
    expect(hookResult.batchState.results[0]?.reason).toBe('no-subtitles');
    expect(hookResult.batchState.results[1]?.ok).toBe(true);
    expect(hookResult.batchState.results[1]?.status).toBe('indexed');

    // Verify calls were sequential
    const importCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCalls).toHaveLength(2);
    expect(importCalls[0]?.[0]).toMatchObject({ sourceId: 'src-p1', projectId: 'p-1' });
    expect(importCalls[1]?.[0]).toMatchObject({ sourceId: 'src-p2', projectId: 'p-1' });
    // Unique operation IDs
    expect((importCalls[0]?.[0] as any).operationId).not.toEqual((importCalls[1]?.[0] as any).operationId);
    renderer.unmount();
  });

  it('cancels pending operation mid-queue, preserves already received successes, and stops remaining', async () => {
    let resolveP2!: (val: any) => void;
    const p2Promise = new Promise((resolve) => {
      resolveP2 = resolve;
    });

    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') {
        if (msg.sourceId === 'src-p1') {
          return { ok: true, status: 'indexed', operationId: msg.operationId, projectId: msg.projectId, sourceId: msg.sourceId };
        }
        if (msg.sourceId === 'src-p2') {
          return p2Promise;
        }
      }
      if (msg.type === 'CANCEL_PROJECT_SOURCE_IMPORT') {
        return { ok: true };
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

    // Start import
    let importPromise!: Promise<void>;
    act(() => {
      importPromise = hookResult.startImport();
    });

    // Allow P1 to complete and P2 to start
    await act(async () => {
      await Promise.resolve();
    });

    expect(hookResult.batchState.status).toBe('running');
    expect(hookResult.batchState.currentIndex).toBe(2);
    expect(hookResult.batchState.successCount).toBe(1);

    // Cancel while P2 is pending
    act(() => {
      hookResult.cancelImport();
    });

    expect(hookResult.batchState.status).toBe('cancelled');
    expect(hookResult.batchState.successCount).toBe(1);

    // Cancellation message sent targeting P2's operationId
    const cancelCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'CANCEL_PROJECT_SOURCE_IMPORT');
    expect(cancelCalls).toHaveLength(1);

    // Now resolve P2 late
    await act(async () => {
      resolveP2({ ok: true, status: 'indexed' });
      await importPromise;
    });

    // P2 late result is ignored, status remains cancelled and successCount remains 1
    expect(hookResult.batchState.status).toBe('cancelled');
    expect(hookResult.batchState.successCount).toBe(1);
    renderer.unmount();
  });

  it('synchronously invalidates batch and requests cancellation when videoKey changes', async () => {
    let resolveP1!: (val: any) => void;
    const p1Promise = new Promise((resolve) => {
      resolveP1 = resolve;
    });

    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') return p1Promise;
      if (msg.type === 'CANCEL_PROJECT_SOURCE_IMPORT') return { ok: true };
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

    act(() => {
      void hookResult.startImport();
    });

    expect(hookResult.batchState.status).toBe('running');

    // Switch video to video B
    act(() => {
      renderer.update(
        <Harness
          options={{ isOpen: true, videoKey: 'bilibili:BV2yy' }}
          onReady={(val) => {
            hookResult = val;
          }}
        />,
      );
    });

    // Active operation cancellation was requested
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CANCEL_PROJECT_SOURCE_IMPORT' }),
    );

    // State is synchronously reset to initial
    expect(hookResult.importTarget).toBeNull();
    expect(hookResult.batchState.status).toBe('idle');

    // Resolving P1 late does nothing
    await act(async () => {
      resolveP1({ ok: true, status: 'indexed' });
      await Promise.resolve();
    });

    expect(hookResult.batchState.status).toBe('idle');
    renderer.unmount();
  });

  it('synchronously invalidates batch and requests cancellation when isOpen becomes false', async () => {
    let resolveP1!: (val: any) => void;
    const p1Promise = new Promise((resolve) => {
      resolveP1 = resolve;
    });

    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') return p1Promise;
      if (msg.type === 'CANCEL_PROJECT_SOURCE_IMPORT') return { ok: true };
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

    act(() => {
      void hookResult.startImport();
    });

    expect(hookResult.batchState.status).toBe('running');

    // Close drawer
    act(() => {
      renderer.update(
        <Harness
          options={{ isOpen: false, videoKey: 'bilibili:BV1xx_1' }}
          onReady={(val) => {
            hookResult = val;
          }}
        />,
      );
    });

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CANCEL_PROJECT_SOURCE_IMPORT' }),
    );

    expect(hookResult.importTarget).toBeNull();
    expect(hookResult.batchState.status).toBe('idle');
    renderer.unmount();
  });

  it('handles send rejection defensively without throwing or breaking queue', async () => {
    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') {
        if (msg.sourceId === 'src-p1') {
          throw new Error('Connection reset');
        }
        return { ok: true, status: 'indexed', operationId: msg.operationId, projectId: msg.projectId, sourceId: msg.sourceId };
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

    await act(async () => {
      await hookResult.startImport();
    });

    expect(hookResult.batchState.status).toBe('completed');
    expect(hookResult.batchState.failureCount).toBe(1);
    expect(hookResult.batchState.successCount).toBe(1);
    expect(hookResult.batchState.results[0]?.ok).toBe(false);
    expect(hookResult.batchState.results[0]?.reason).toBe('network-error');
    expect(hookResult.batchState.results[0]?.error).toBe('Connection reset');
    renderer.unmount();
  });

  it('guards against double-invocation in same render window: ignores second startImport, preserves active op cancellation, and prevents duplicate sends', async () => {
    let resolveP1!: (val: any) => void;
    const p1Promise = new Promise((resolve) => {
      resolveP1 = resolve;
    });

    vi.mocked(send).mockImplementation(async (msg: any): Promise<any> => {
      if (msg.type === 'GET_PROJECT_SOURCES') return mockProjectSources;
      if (msg.type === 'IMPORT_PROJECT_SOURCE') {
        if (msg.sourceId === 'src-p1') {
          return p1Promise;
        }
        return { ok: true, status: 'indexed', operationId: msg.operationId, projectId: msg.projectId, sourceId: msg.sourceId };
      }
      if (msg.type === 'CANCEL_PROJECT_SOURCE_IMPORT') {
        return { ok: true };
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

    // Call startImport twice synchronously without awaiting or re-rendering between them
    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = hookResult.startImport();
      p2 = hookResult.startImport();
    });

    // Assert exactly one IMPORT request was sent for the first source (one queue)
    const importCallsBeforeCancel = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(importCallsBeforeCancel).toHaveLength(1);
    const activeOpId = (importCallsBeforeCancel[0]?.[0] as any).operationId;
    expect((importCallsBeforeCancel[0]?.[0] as any).sourceId).toBe('src-p1');

    // Cancel import while first source is pending
    act(() => {
      hookResult.cancelImport();
    });

    // Assert CANCEL targets that queue's active operation
    const cancelCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'CANCEL_PROJECT_SOURCE_IMPORT');
    expect(cancelCalls).toHaveLength(1);
    expect((cancelCalls[0]?.[0] as any).operationId).toBe(activeOpId);

    // Complete/settle the pending request
    await act(async () => {
      resolveP1({ ok: true, status: 'indexed', operationId: activeOpId, projectId: 'p-1', sourceId: 'src-p1' });
      await p1;
      await p2;
    });

    // Prove no second/later duplicate sends occurred
    const allImportCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(allImportCalls).toHaveLength(1);
    expect(hookResult.batchState.status).toBe('cancelled');

    // Prove later legitimate start works after cancellation and settlement
    await act(async () => {
      await hookResult.startImport();
    });
    const finalImportCalls = vi.mocked(send).mock.calls.filter(([m]: any) => m.type === 'IMPORT_PROJECT_SOURCE');
    expect(finalImportCalls).toHaveLength(3); // 1 cancelled + 2 completed
    expect(hookResult.batchState.status).toBe('completed');

    renderer.unmount();
  });
});
