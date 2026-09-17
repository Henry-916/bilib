import { useCallback, useEffect, useRef, useState } from 'react';
import { send, type ImportJobMutationResult, type ProjectSourceImportJob } from '@/core/messaging';
import { isActiveImportJob } from '@/core/import-jobs';

export const WORKSPACE_IMPORT_JOB_POLL_MS = 1500;

/**
 * The most recent durable import job of a Project, as reported by the worker.
 * Polls while that job is active and calls `onSettled` once it leaves the
 * active states, so the Source list and readiness can be re-read.
 */
export function useProjectImportJob(projectId: string | null, onSettled?: () => void) {
  const [job, setJob] = useState<ProjectSourceImportJob | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const projectIdRef = useRef(projectId);
  const generationRef = useRef(0);
  const mountedRef = useRef(true);
  const wasActiveRef = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  if (projectIdRef.current !== projectId) {
    projectIdRef.current = projectId;
    generationRef.current += 1;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
    };
  }, []);

  const accept = useCallback((next: ProjectSourceImportJob | null) => {
    const active = Boolean(next && isActiveImportJob(next));
    if (wasActiveRef.current && !active) onSettledRef.current?.();
    wasActiveRef.current = active;
    setJob(next);
  }, []);

  const refresh = useCallback(async () => {
    const target = projectIdRef.current;
    if (!target) return;
    const generation = generationRef.current;
    try {
      const reply = await send({ type: 'GET_PROJECT_SOURCE_IMPORT_JOBS', projectId: target });
      if (!mountedRef.current || generation !== generationRef.current) return;
      if (reply?.ok !== true || !Array.isArray(reply.jobs)) return;
      accept(reply.jobs.find((candidate) => candidate.projectId === target) ?? null);
    } catch {
      // Keep the last known job; the next refresh retries.
    }
  }, [accept]);

  useEffect(() => {
    wasActiveRef.current = false;
    setJob(null);
    setActionError(null);
    if (projectId) void refresh();
  }, [projectId, refresh]);

  const active = Boolean(job && isActiveImportJob(job));
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void refresh(), WORKSPACE_IMPORT_JOB_POLL_MS);
    return () => clearInterval(timer);
  }, [active, refresh]);

  // A job started from the side panel while this page was in the background.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const onVisible = () => {
      if (document.visibilityState !== 'hidden') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const mutate = useCallback(
    async (request: () => Promise<ImportJobMutationResult>) => {
      if (busy) return;
      const generation = generationRef.current;
      setBusy(true);
      setActionError(null);
      try {
        const reply = await request();
        if (!mountedRef.current || generation !== generationRef.current) return;
        if (reply?.job) accept(reply.job);
        if (reply && !reply.ok) setActionError(reply.error);
      } catch (err) {
        if (mountedRef.current && generation === generationRef.current) {
          setActionError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [busy, accept],
  );

  const cancel = useCallback(() => {
    const jobId = job?.id;
    if (!jobId) return Promise.resolve();
    return mutate(() => send({ type: 'CANCEL_PROJECT_SOURCE_IMPORT_JOB', jobId }));
  }, [job?.id, mutate]);

  const retry = useCallback(() => {
    const jobId = job?.id;
    if (!jobId) return Promise.resolve();
    return mutate(() => send({ type: 'RETRY_PROJECT_SOURCE_IMPORT_JOB', jobId }));
  }, [job?.id, mutate]);

  const visibleJob = job && job.projectId === projectId ? job : null;
  return { job: visibleJob, active: Boolean(visibleJob && isActiveImportJob(visibleJob)), busy, actionError, refresh, cancel, retry };
}
