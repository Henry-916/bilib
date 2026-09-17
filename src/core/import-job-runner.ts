import {
  applyImportResultToItem,
  isActiveImportJob,
  isSuccessfulImportItem,
  mutateImportJobs,
  reconcileImportJobs,
  retryableImportItems,
  terminalImportJobStatus,
  updateImportJob,
  type ProjectSourceImportJob,
  type ProjectSourceImportJobItem,
} from './import-jobs';
import type {
  ImportJobMutationResult,
  ImportProjectSourceResult,
} from './messaging';
import type { VideoRef } from './transcript';

export interface ImportJobSourceInfo {
  id: string;
  title: string;
  video?: VideoRef;
}

export interface ImportJobRunnerDeps {
  /** The existing single-Source import path (IMPORT_PROJECT_SOURCE). */
  importSource(request: {
    operationId: string;
    projectId: string;
    sourceId: string;
    /** Bypass the already-indexed version dedupe (set for retries only). */
    force?: boolean;
  }): Promise<ImportProjectSourceResult>;
  /** Best-effort abort of a running single-Source operation. */
  cancelOperation(operationId: string): void;
  /** The Project's current effective Sources, or null when it does not exist. */
  listProjectSources(projectId: string): Promise<ImportJobSourceInfo[] | null>;
  now?: () => number;
  createJobId?: () => string;
}

interface RunnerState {
  cancelRequested: boolean;
  /**
   * A retry must really rebuild each retryable item. A plain start keeps the
   * version dedupe so already-current Sources are skipped cheaply.
   */
  forceReindex: boolean;
  operationId: string | null;
  done: Promise<void>;
}

export function createImportJobRunner(deps: ImportJobRunnerDeps) {
  const now = deps.now ?? (() => Date.now());
  const createJobId =
    deps.createJobId ?? (() => `import-job-${now()}-${Math.random().toString(36).slice(2, 10)}`);
  const runners = new Map<string, RunnerState>();

  const isRunnerAlive = (jobId: string) => runners.has(jobId);

  /** Reads all jobs, persisting `interrupted` for active jobs without a runner. */
  function readReconciledJobs(): Promise<ProjectSourceImportJob[]> {
    return mutateImportJobs((jobs) => {
      const { jobs: next, changed } = reconcileImportJobs(jobs, isRunnerAlive, now());
      return { jobs: changed ? next : jobs, result: next };
    });
  }

  async function listJobs(filter: { projectId?: string; jobId?: string } = {}) {
    const jobs = await readReconciledJobs();
    return jobs
      .filter((job) => (filter.projectId === undefined || job.projectId === filter.projectId))
      .filter((job) => (filter.jobId === undefined || job.id === filter.jobId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function launch(jobId: string, state: RunnerState, release: () => void): void {
    void run(jobId, state).finally(() => {
      if (runners.get(jobId) === state) runners.delete(jobId);
      release();
    });
  }

  function registerRunner(jobId: string, forceReindex: boolean): { state: RunnerState; release: () => void } {
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state: RunnerState = { cancelRequested: false, forceReindex, operationId: null, done };
    runners.set(jobId, state);
    return { state, release };
  }

  async function run(jobId: string, runner: RunnerState): Promise<void> {
    try {
      let job = await updateImportJob(jobId, (current) => ({
        ...current,
        status: 'running',
        updatedAt: now(),
      }));
      if (!job) return;

      for (let index = 0; index < job.items.length; index += 1) {
        if (runner.cancelRequested) break;
        const item = job.items[index]!;
        if (isSuccessfulImportItem(item)) continue;

        job = await updateImportJob(jobId, (current) => ({
          ...current,
          currentIndex: index,
          items: current.items.map((candidate, i) =>
            i === index
              ? { ...candidate, status: 'running' as const, reason: undefined, error: undefined, updatedAt: now() }
              : candidate,
          ),
          updatedAt: now(),
        }));
        if (!job) return;
        if (runner.cancelRequested) break;

        const operationId = `${jobId}:${index}:${now()}`;
        runner.operationId = operationId;
        let result: ImportProjectSourceResult;
        try {
          result = await deps.importSource({
            operationId,
            projectId: job.projectId,
            sourceId: item.sourceId,
            ...(runner.forceReindex ? { force: true } : {}),
          });
        } catch (error) {
          result = {
            ok: false,
            reason: 'network-error',
            error: error instanceof Error ? error.message : String(error),
            operationId,
            projectId: job.projectId,
            sourceId: item.sourceId,
          };
        } finally {
          runner.operationId = null;
        }

        job = await updateImportJob(jobId, (current) => ({
          ...current,
          items: current.items.map((candidate, i) =>
            i === index ? applyImportResultToItem(candidate, result, runner.cancelRequested, now()) : candidate,
          ),
          updatedAt: now(),
        }));
        if (!job) return;
      }

      await updateImportJob(jobId, (current) => {
        const cancelled = runner.cancelRequested;
        const items = current.items.map((candidate): ProjectSourceImportJobItem => {
          if (candidate.status !== 'pending' && candidate.status !== 'running') return candidate;
          return cancelled
            ? { ...candidate, status: 'cancelled', reason: 'cancelled', error: undefined, updatedAt: now() }
            : { ...candidate, status: 'pending' };
        });
        const next = { ...current, items, cancelRequested: cancelled };
        const timestamp = now();
        return { ...next, status: terminalImportJobStatus(next), updatedAt: timestamp, finishedAt: timestamp };
      });
    } catch (error) {
      console.error('[vsub] import job runner failed', jobId, error);
      // Storage failed mid-run; leave nothing that claims to still be running.
      runners.delete(jobId);
      try {
        await mutateImportJobs((jobs) => {
          const { jobs: next, changed } = reconcileImportJobs(jobs, isRunnerAlive, now());
          return { jobs: changed ? next : jobs, result: undefined };
        });
      } catch {
        // The next read reconciles it instead.
      }
    }
  }

  async function startJob(projectId: unknown, sourceIds: unknown): Promise<ImportJobMutationResult> {
    if (typeof projectId !== 'string' || !projectId.trim() || !Array.isArray(sourceIds)) {
      return { ok: false, reason: 'invalid-request', error: 'Invalid projectId or sourceIds' };
    }
    const requested = [...new Set(sourceIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))];
    if (requested.length === 0) {
      return { ok: false, reason: 'invalid-request', error: 'No sources to import' };
    }
    const sources = await deps.listProjectSources(projectId);
    if (!sources) return { ok: false, reason: 'project-not-found', error: `Project ${projectId} not found` };
    const byId = new Map(sources.map((source) => [source.id, source]));
    const members = requested.map((id) => byId.get(id)).filter((s): s is ImportJobSourceInfo => Boolean(s));
    if (members.length === 0) {
      return { ok: false, reason: 'invalid-request', error: 'None of the sources belong to this project' };
    }

    const jobId = createJobId();
    const { state, release } = registerRunner(jobId, false);
    let outcome: ImportJobMutationResult;
    try {
      outcome = await mutateImportJobs<ImportJobMutationResult>((jobs) => {
        const { jobs: reconciled, changed } = reconcileImportJobs(jobs, (id) => id === jobId || isRunnerAlive(id), now());
        const base = changed ? reconciled : jobs;
        const active = base.find((job) => job.projectId === projectId && isActiveImportJob(job));
        if (active) {
          return {
            jobs: base,
            result: {
              ok: false,
              reason: 'job-already-running',
              error: '该项目已有正在进行的导入任务',
              job: active,
            } satisfies ImportJobMutationResult,
          };
        }
        const timestamp = now();
        const job: ProjectSourceImportJob = {
          id: jobId,
          projectId,
          status: 'queued',
          currentIndex: 0,
          items: members.map((source) => ({
            sourceId: source.id,
            title: source.title,
            ...(source.video ? { video: { tid: source.video.tid, vid: source.video.vid } } : {}),
            status: 'pending' as const,
          })),
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        return { jobs: [job, ...base], result: { ok: true, job } satisfies ImportJobMutationResult };
      });
    } catch (error) {
      runners.delete(jobId);
      release();
      throw error;
    }
    if (!outcome.ok) {
      runners.delete(jobId);
      release();
      return outcome;
    }
    launch(jobId, state, release);
    return outcome;
  }

  async function cancelJob(jobId: unknown): Promise<ImportJobMutationResult> {
    if (typeof jobId !== 'string' || !jobId) {
      return { ok: false, reason: 'invalid-request', error: 'Invalid jobId' };
    }
    const runner = runners.get(jobId);
    if (runner) {
      runner.cancelRequested = true;
      if (runner.operationId) deps.cancelOperation(runner.operationId);
      const job = await updateImportJob(jobId, (current) => ({ ...current, cancelRequested: true, updatedAt: now() }));
      return job ? { ok: true, job } : { ok: false, reason: 'job-not-found', error: 'Job not found' };
    }
    const job = await mutateImportJobs((jobs) => {
      const { jobs: reconciled } = reconcileImportJobs(jobs, isRunnerAlive, now());
      const index = reconciled.findIndex((candidate) => candidate.id === jobId);
      if (index < 0) return { jobs: reconciled, result: null };
      const current = reconciled[index]!;
      if (current.status !== 'interrupted') return { jobs: reconciled, result: current };
      const timestamp = now();
      const cancelled: ProjectSourceImportJob = {
        ...current,
        status: 'cancelled',
        cancelRequested: true,
        items: current.items.map((item) =>
          isSuccessfulImportItem(item) || item.status === 'failed'
            ? item
            : { ...item, status: 'cancelled', reason: 'cancelled', error: undefined, updatedAt: timestamp },
        ),
        updatedAt: timestamp,
        finishedAt: timestamp,
      };
      const next = [...reconciled];
      next[index] = cancelled;
      return { jobs: next, result: cancelled };
    });
    return job ? { ok: true, job } : { ok: false, reason: 'job-not-found', error: 'Job not found' };
  }

  async function retryJob(jobId: unknown): Promise<ImportJobMutationResult> {
    if (typeof jobId !== 'string' || !jobId) {
      return { ok: false, reason: 'invalid-request', error: 'Invalid jobId' };
    }
    if (runners.has(jobId)) {
      const [job] = await listJobs({ jobId });
      return { ok: false, reason: 'job-already-running', error: '任务仍在进行中', ...(job ? { job } : {}) };
    }
    const { state, release } = registerRunner(jobId, true);
    let outcome: ImportJobMutationResult;
    try {
      outcome = await mutateImportJobs<ImportJobMutationResult>((jobs) => {
        const { jobs: reconciled } = reconcileImportJobs(jobs, (id) => id !== jobId && isRunnerAlive(id), now());
        const index = reconciled.findIndex((candidate) => candidate.id === jobId);
        if (index < 0) {
          return { jobs: reconciled, result: { ok: false, reason: 'job-not-found', error: 'Job not found' } };
        }
        const current = reconciled[index]!;
        const otherActive = reconciled.find(
          (job) => job.id !== jobId && job.projectId === current.projectId && isActiveImportJob(job),
        );
        if (otherActive) {
          return {
            jobs: reconciled,
            result: { ok: false, reason: 'job-already-running', error: '该项目已有正在进行的导入任务', job: otherActive },
          };
        }
        if (retryableImportItems(current).length === 0) {
          return { jobs: reconciled, result: { ok: true, job: current } };
        }
        const timestamp = now();
        const retried: ProjectSourceImportJob = {
          ...current,
          status: 'queued',
          cancelRequested: false,
          currentIndex: 0,
          finishedAt: undefined,
          updatedAt: timestamp,
          items: current.items.map((item) =>
            isSuccessfulImportItem(item)
              ? item
              : { ...item, status: 'pending', reason: undefined, error: undefined, updatedAt: timestamp },
          ),
        };
        const next = [...reconciled];
        next[index] = retried;
        return { jobs: next, result: { ok: true, job: retried } };
      });
    } catch (error) {
      runners.delete(jobId);
      release();
      throw error;
    }
    if (!outcome.ok || outcome.job?.status !== 'queued') {
      runners.delete(jobId);
      release();
      return outcome;
    }
    launch(jobId, state, release);
    return outcome;
  }

  /** Resolves when the job's current runner (if any) has finished. */
  async function waitForJob(jobId: string): Promise<void> {
    await runners.get(jobId)?.done;
  }

  function resetForTesting(): void {
    runners.clear();
  }

  return { listJobs, startJob, cancelJob, retryJob, waitForJob, isRunnerAlive, resetForTesting };
}
