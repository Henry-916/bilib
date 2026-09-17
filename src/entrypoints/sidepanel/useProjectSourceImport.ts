import { useCallback, useEffect, useRef, useState } from 'react';
import {
  send,
  type ImportJobMutationResult,
  type ImportProjectSourceFailureReason,
  type ProjectSourceImportJob,
  type Source,
} from '@/core/messaging';
import { importJobProgress, isActiveImportJob } from '@/core/import-jobs';
import type { VideoInfo } from '@/core/transcript';

export const IMPORT_JOB_POLL_MS = 1500;

export interface BatchImportResultItem {
  sourceId: string;
  title: string;
  ok: boolean;
  status: ProjectSourceImportJob['items'][number]['status'];
  reason?: ImportProjectSourceFailureReason | 'interrupted';
  error?: string;
}

export interface BatchImportState {
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'interrupted';
  jobId: string | null;
  projectId: string | null;
  projectName: string | null;
  total: number;
  currentIndex: number;
  currentSourceTitle: string;
  successCount: number;
  failureCount: number;
  /** Items a retry would run: failed, cancelled or never finished. */
  retryableCount: number;
  cancelRequested: boolean;
  results: BatchImportResultItem[];
}

export interface ImportTarget {
  projectId: string;
  projectName: string;
  sources: Source[];
}

export interface UseProjectSourceImportOptions {
  isOpen: boolean;
  videoKey: string | null;
}

export interface UseProjectSourceImportResult {
  importTarget: ImportTarget | null;
  job: ProjectSourceImportJob | null;
  batchState: BatchImportState;
  actionError: string | null;
  prepareImportTarget: (
    projectId: string,
    projectName: string,
    succeededVideos: VideoInfo[],
  ) => Promise<void>;
  startImport: () => Promise<void>;
  cancelImport: () => Promise<void>;
  retryImport: () => Promise<void>;
  clearImport: () => void;
}

/** `bilibili:BV1xx_3` -> `BV1xx`: every part of one multi-P video shares it. */
function bilibiliSeriesId(videoKey: string | null): string | null {
  if (!videoKey || !videoKey.startsWith('bilibili:')) return null;
  const vid = videoKey.slice('bilibili:'.length);
  return vid.split('_')[0] || null;
}

function jobMatchesSeries(job: ProjectSourceImportJob, seriesId: string): boolean {
  return job.items.some(
    (item) => item.video?.tid === 'bilibili' && item.video.vid.split('_')[0] === seriesId,
  );
}

function idleState(): BatchImportState {
  return {
    status: 'idle',
    jobId: null,
    projectId: null,
    projectName: null,
    total: 0,
    currentIndex: 0,
    currentSourceTitle: '',
    successCount: 0,
    failureCount: 0,
    retryableCount: 0,
    cancelRequested: false,
    results: [],
  };
}

export function batchStateFromJob(
  job: ProjectSourceImportJob | null,
  target: ImportTarget | null,
): BatchImportState {
  if (!job) {
    return target
      ? { ...idleState(), projectId: target.projectId, projectName: target.projectName, total: target.sources.length }
      : idleState();
  }
  const progress = importJobProgress(job);
  const runningIndex = job.items.findIndex((item) => item.status === 'running');
  const status: BatchImportState['status'] = isActiveImportJob(job)
    ? 'running'
    : job.status === 'cancelled'
      ? 'cancelled'
      : job.status === 'interrupted'
        ? 'interrupted'
        : 'completed';
  return {
    status,
    jobId: job.id,
    projectId: job.projectId,
    projectName: target?.projectId === job.projectId ? target.projectName : null,
    total: progress.total,
    currentIndex: runningIndex >= 0 ? runningIndex + 1 : progress.done,
    currentSourceTitle: runningIndex >= 0 ? job.items[runningIndex]!.title : '',
    successCount: progress.succeeded,
    failureCount: progress.failed,
    retryableCount: progress.total - progress.succeeded,
    cancelRequested: Boolean(job.cancelRequested),
    results: job.items.map((item) => ({
      sourceId: item.sourceId,
      title: item.title,
      ok: item.status === 'indexed' || item.status === 'skipped',
      status: item.status,
      ...(item.reason ? { reason: item.reason } : {}),
      ...(item.error ? { error: item.error } : {}),
    })),
  };
}

/**
 * Observer and controller for the durable multi-P import job.
 *
 * The job itself lives in the worker. This hook only starts, watches, cancels
 * or retries it: closing the drawer, switching video or unmounting never
 * sends a cancellation. Reopening the drawer on any part of the same Bilibili
 * video reads the most recent job for it back from the worker.
 */
export function useProjectSourceImport({
  isOpen,
  videoKey,
}: UseProjectSourceImportOptions): UseProjectSourceImportResult {
  const [importTarget, setImportTarget] = useState<ImportTarget | null>(null);
  const [job, setJob] = useState<ProjectSourceImportJob | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isOpenRef = useRef(isOpen);
  const videoKeyRef = useRef<string | null>(videoKey);
  const sessionGenRef = useRef(0);
  const jobIdRef = useRef<string | null>(null);
  const dismissedJobIdsRef = useRef(new Set<string>());
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  isOpenRef.current = isOpen;
  videoKeyRef.current = videoKey;
  jobIdRef.current = job?.id ?? null;

  // A drawer/video session change only resets what this view shows. The job
  // keeps running in the worker and is read back when the view reopens.
  const sessionKey = `${isOpen ? 'open' : 'closed'}:${videoKey ?? ''}`;
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    sessionGenRef.current += 1;
    busyRef.current = false;
    setImportTarget(null);
    setJob(null);
    setActionError(null);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionGenRef.current += 1;
    };
  }, []);

  const isSessionCurrent = useCallback((generation: number) => {
    return mountedRef.current && generation === sessionGenRef.current;
  }, []);

  const acceptJob = useCallback((next: ProjectSourceImportJob | null | undefined, generation: number) => {
    if (!isSessionCurrent(generation) || !next) return;
    if (dismissedJobIdsRef.current.has(next.id)) return;
    setJob(next);
  }, [isSessionCurrent]);

  // Restore the latest job for this Bilibili video when the view opens.
  useEffect(() => {
    const seriesId = bilibiliSeriesId(videoKey);
    if (!isOpen || !seriesId) return;
    const generation = sessionGenRef.current;
    void (async () => {
      try {
        const reply = await send({ type: 'GET_PROJECT_SOURCE_IMPORT_JOBS' });
        if (!isSessionCurrent(generation) || !reply || reply.ok !== true || !Array.isArray(reply.jobs)) return;
        const latest = reply.jobs.find(
          (candidate) => jobMatchesSeries(candidate, seriesId) && !dismissedJobIdsRef.current.has(candidate.id),
        );
        if (latest && jobIdRef.current === null) setJob(latest);
      } catch {
        // Restoring is best effort; the add/import flow still works.
      }
    })();
  }, [isOpen, videoKey, isSessionCurrent]);

  // Watch an active job while the view is open.
  const activeJobId = job && isActiveImportJob(job) ? job.id : null;
  useEffect(() => {
    if (!isOpen || !activeJobId) return;
    const generation = sessionGenRef.current;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const reply = await send({ type: 'GET_PROJECT_SOURCE_IMPORT_JOBS', jobId: activeJobId });
          if (reply?.ok === true) acceptJob(reply.jobs.find((candidate) => candidate.id === activeJobId), generation);
        } catch {
          // Try again on the next tick.
        }
      })();
    }, IMPORT_JOB_POLL_MS);
    return () => clearInterval(timer);
  }, [isOpen, activeJobId, acceptJob]);

  const prepareImportTarget = useCallback(
    async (projectId: string, projectName: string, succeededVideos: VideoInfo[]) => {
      if (!isOpenRef.current || !videoKeyRef.current) return;
      const generation = sessionGenRef.current;
      try {
        const projectSources = await send({ type: 'GET_PROJECT_SOURCES', projectId });
        if (!isSessionCurrent(generation)) return;
        if (!Array.isArray(projectSources)) {
          setImportTarget(null);
          return;
        }
        // Only durable Bilibili Sources actually in the Project are queued.
        const matched: Source[] = [];
        for (const video of succeededVideos) {
          const found = projectSources.find((s) => s.video?.tid === 'bilibili' && s.video.vid === video.vid);
          if (found && !matched.some((m) => m.id === found.id)) matched.push(found);
        }
        if (matched.length > 0) {
          setImportTarget({ projectId, projectName, sources: matched });
          // A new target replaces the previously shown finished job.
          setJob((current) => (current && isActiveImportJob(current) ? current : null));
        } else {
          setImportTarget(null);
        }
      } catch {
        if (isSessionCurrent(generation)) setImportTarget(null);
      }
    },
    [isSessionCurrent],
  );

  const runMutation = useCallback(
    async (request: () => Promise<ImportJobMutationResult>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      const generation = sessionGenRef.current;
      setActionError(null);
      try {
        const reply = await request();
        if (!isSessionCurrent(generation)) return;
        if (!reply) {
          setActionError('导入任务请求没有返回结果');
          return;
        }
        if (reply.job) {
          dismissedJobIdsRef.current.delete(reply.job.id);
          setJob(reply.job);
        }
        if (!reply.ok) setActionError(reply.error);
      } catch (err) {
        if (isSessionCurrent(generation)) setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        if (generation === sessionGenRef.current) busyRef.current = false;
      }
    },
    [isSessionCurrent],
  );

  const startImport = useCallback(async () => {
    if (!importTarget || importTarget.sources.length === 0) return;
    if (job && isActiveImportJob(job)) return;
    const target = importTarget;
    await runMutation(() =>
      send({
        type: 'START_PROJECT_SOURCE_IMPORT_JOB',
        projectId: target.projectId,
        sourceIds: target.sources.map((source) => source.id),
      }),
    );
  }, [importTarget, job, runMutation]);

  const cancelImport = useCallback(async () => {
    const jobId = jobIdRef.current;
    if (!jobId) return;
    await runMutation(() => send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB', jobId }));
  }, [runMutation]);

  const retryImport = useCallback(async () => {
    const jobId = jobIdRef.current;
    if (!jobId) return;
    await runMutation(() => send({ type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId }));
  }, [runMutation]);

  /** Hides the panel locally. A running job is not affected. */
  const clearImport = useCallback(() => {
    if (jobIdRef.current) dismissedJobIdsRef.current.add(jobIdRef.current);
    setImportTarget(null);
    setJob(null);
    setActionError(null);
  }, []);

  return {
    importTarget,
    job,
    batchState: batchStateFromJob(job, importTarget),
    actionError,
    prepareImportTarget,
    startImport,
    cancelImport,
    retryImport,
    clearImport,
  };
}
