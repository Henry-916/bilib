import type {
  ImportProjectSourceFailureReason,
  ImportProjectSourceResult,
} from './messaging';
import type { VideoRef } from './transcript';

/**
 * Durable batch import of several Project Sources (Bilibili multi-P).
 *
 * The worker owns the job: UI pages only start, observe, cancel or retry it.
 * The record is persisted after every transition, so a closed Drawer, a
 * closed side panel or a reopened Workspace all read the same progress. A
 * worker that dies mid-run cannot leave a false `running` behind: any
 * `queued`/`running` job not owned by a live runner in the current worker is
 * reconciled to `interrupted` on the next read.
 */

export type ImportJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'partial'
  | 'cancelled'
  | 'interrupted';

export type ImportJobItemStatus = 'pending' | 'running' | 'indexed' | 'skipped' | 'failed' | 'cancelled';

export interface ProjectSourceImportJobItem {
  sourceId: string;
  title: string;
  video?: VideoRef;
  status: ImportJobItemStatus;
  reason?: ImportProjectSourceFailureReason | 'interrupted';
  error?: string;
  updatedAt?: number;
}

export interface ProjectSourceImportJob {
  id: string;
  projectId: string;
  status: ImportJobStatus;
  items: ProjectSourceImportJobItem[];
  /** Index of the item being (or last) processed. */
  currentIndex: number;
  cancelRequested?: boolean;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
}

export const IMPORT_JOBS_STORAGE_KEY = 'projectSourceImportJobs';
export const MAX_STORED_IMPORT_JOBS = 20;

const ACTIVE_JOB_STATUSES: ReadonlySet<ImportJobStatus> = new Set(['queued', 'running']);
const SUCCESS_ITEM_STATUSES: ReadonlySet<ImportJobItemStatus> = new Set(['indexed', 'skipped']);

export function isActiveImportJob(job: Pick<ProjectSourceImportJob, 'status'>): boolean {
  return ACTIVE_JOB_STATUSES.has(job.status);
}

export function isSuccessfulImportItem(item: Pick<ProjectSourceImportJobItem, 'status'>): boolean {
  return SUCCESS_ITEM_STATUSES.has(item.status);
}

/** Items a retry would run again: everything that has not succeeded. */
export function retryableImportItems(job: ProjectSourceImportJob): ProjectSourceImportJobItem[] {
  return job.items.filter((item) => !isSuccessfulImportItem(item));
}

export function importJobProgress(job: ProjectSourceImportJob): {
  total: number;
  done: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  pending: number;
} {
  let succeeded = 0;
  let failed = 0;
  let cancelled = 0;
  let pending = 0;
  for (const item of job.items) {
    if (isSuccessfulImportItem(item)) succeeded += 1;
    else if (item.status === 'failed') failed += 1;
    else if (item.status === 'cancelled') cancelled += 1;
    else pending += 1;
  }
  return { total: job.items.length, done: succeeded + failed + cancelled, succeeded, failed, cancelled, pending };
}

/** The terminal status once the runner stopped processing items. */
export function terminalImportJobStatus(job: ProjectSourceImportJob): ImportJobStatus {
  if (job.cancelRequested) return 'cancelled';
  return job.items.every(isSuccessfulImportItem) ? 'completed' : 'partial';
}

export function applyImportResultToItem(
  item: ProjectSourceImportJobItem,
  result: ImportProjectSourceResult,
  cancelRequested: boolean,
  now: number,
): ProjectSourceImportJobItem {
  if (result.ok) {
    return {
      sourceId: item.sourceId,
      title: item.title,
      ...(item.video ? { video: item.video } : {}),
      status: result.status === 'already-indexed' ? 'skipped' : 'indexed',
      updatedAt: now,
    };
  }
  if (result.reason === 'cancelled' && cancelRequested) {
    return { ...item, status: 'cancelled', reason: 'cancelled', error: undefined, updatedAt: now };
  }
  return { ...item, status: 'failed', reason: result.reason, error: result.error, updatedAt: now };
}

/**
 * Turns every active job that has no live runner into `interrupted`. A
 * running item goes back to `pending` (its result never landed), so a later
 * retry picks it up while already-successful items stay untouched.
 */
export function reconcileImportJobs(
  jobs: ProjectSourceImportJob[],
  isRunnerAlive: (jobId: string) => boolean,
  now: number,
): { jobs: ProjectSourceImportJob[]; changed: boolean } {
  let changed = false;
  const next = jobs.map((job) => {
    if (!isActiveImportJob(job) || isRunnerAlive(job.id)) return job;
    changed = true;
    return {
      ...job,
      status: 'interrupted' as const,
      items: job.items.map((item) =>
        item.status === 'running'
          ? { ...item, status: 'pending' as const, reason: 'interrupted' as const, error: '任务在执行中被中断', updatedAt: now }
          : item,
      ),
      updatedAt: now,
      finishedAt: now,
    };
  });
  return { jobs: next, changed };
}

/** Keeps every active job plus the most recent terminal ones. */
export function pruneImportJobs(jobs: ProjectSourceImportJob[]): ProjectSourceImportJob[] {
  const sorted = [...jobs].sort((a, b) => b.updatedAt - a.updatedAt);
  const kept: ProjectSourceImportJob[] = [];
  let terminal = 0;
  for (const job of sorted) {
    if (isActiveImportJob(job)) kept.push(job);
    else if (terminal < MAX_STORED_IMPORT_JOBS) {
      kept.push(job);
      terminal += 1;
    }
  }
  return kept;
}

function isStoredJob(value: unknown): value is ProjectSourceImportJob {
  if (!value || typeof value !== 'object') return false;
  const job = value as Partial<ProjectSourceImportJob>;
  return (
    typeof job.id === 'string' &&
    typeof job.projectId === 'string' &&
    typeof job.status === 'string' &&
    Array.isArray(job.items) &&
    typeof job.updatedAt === 'number'
  );
}

/* --------------------------------------------------------------- storage */

let mutationTail: Promise<unknown> = Promise.resolve();

async function readStoredJobs(): Promise<ProjectSourceImportJob[]> {
  const raw = await chrome.storage.local.get(IMPORT_JOBS_STORAGE_KEY);
  const value = raw?.[IMPORT_JOBS_STORAGE_KEY];
  return Array.isArray(value) ? value.filter(isStoredJob) : [];
}

/**
 * Serialized read-modify-write of the job list. Every mutation of any job
 * goes through here, so two runners (or a runner and a cancel request) can
 * never overwrite each other's update.
 */
export function mutateImportJobs<T>(
  mutation: (jobs: ProjectSourceImportJob[]) => { jobs: ProjectSourceImportJob[]; result: T },
): Promise<T> {
  const run = mutationTail.then(async () => {
    const jobs = await readStoredJobs();
    const { jobs: next, result } = mutation(jobs);
    if (next !== jobs) {
      await chrome.storage.local.set({ [IMPORT_JOBS_STORAGE_KEY]: pruneImportJobs(next) });
    }
    return result;
  });
  mutationTail = run.catch(() => undefined);
  return run;
}

export function updateImportJob(
  jobId: string,
  update: (job: ProjectSourceImportJob) => ProjectSourceImportJob,
): Promise<ProjectSourceImportJob | null> {
  return mutateImportJobs((jobs) => {
    const index = jobs.findIndex((job) => job.id === jobId);
    if (index < 0) return { jobs, result: null };
    const updated = update(jobs[index]!);
    const next = [...jobs];
    next[index] = updated;
    return { jobs: next, result: updated };
  });
}

export function resetImportJobStorageQueueForTesting(): void {
  mutationTail = Promise.resolve();
}
