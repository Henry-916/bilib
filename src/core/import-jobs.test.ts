import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyImportResultToItem,
  IMPORT_JOBS_STORAGE_KEY,
  MAX_STORED_IMPORT_JOBS,
  mutateImportJobs,
  pruneImportJobs,
  reconcileImportJobs,
  resetImportJobStorageQueueForTesting,
  retryableImportItems,
  terminalImportJobStatus,
  updateImportJob,
  type ProjectSourceImportJob,
} from './import-jobs';

function job(overrides: Partial<ProjectSourceImportJob> = {}): ProjectSourceImportJob {
  return {
    id: 'j',
    projectId: 'p',
    status: 'running',
    currentIndex: 0,
    items: [
      { sourceId: 'a', title: 'A', status: 'indexed' },
      { sourceId: 'b', title: 'B', status: 'running' },
      { sourceId: 'c', title: 'C', status: 'pending' },
    ],
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('import job model', () => {
  it('reconciles an active job without a live runner to interrupted, resetting only the running item', () => {
    const { jobs, changed } = reconcileImportJobs([job()], () => false, 99);
    expect(changed).toBe(true);
    expect(jobs[0]).toMatchObject({ status: 'interrupted', finishedAt: 99 });
    expect(jobs[0]!.items.map((item) => item.status)).toEqual(['indexed', 'pending', 'pending']);
  });

  it('leaves jobs with a live runner and terminal jobs untouched', () => {
    const live = job();
    const done = job({ id: 'done', status: 'completed' });
    const { jobs, changed } = reconcileImportJobs([live, done], (id) => id === 'j', 5);
    expect(changed).toBe(false);
    expect(jobs[0]).toBe(live);
    expect(jobs[1]).toBe(done);
  });

  it('derives terminal status: completed only when every item succeeded, cancelled when requested', () => {
    expect(
      terminalImportJobStatus(job({ items: [{ sourceId: 'a', title: 'A', status: 'indexed' }, { sourceId: 'b', title: 'B', status: 'skipped' }] })),
    ).toBe('completed');
    expect(terminalImportJobStatus(job({ items: [{ sourceId: 'a', title: 'A', status: 'failed' }] }))).toBe('partial');
    expect(terminalImportJobStatus(job({ cancelRequested: true }))).toBe('cancelled');
  });

  it('retryable items exclude indexed and skipped', () => {
    const items = retryableImportItems(
      job({
        items: [
          { sourceId: 'a', title: 'A', status: 'indexed' },
          { sourceId: 'b', title: 'B', status: 'skipped' },
          { sourceId: 'c', title: 'C', status: 'failed' },
          { sourceId: 'd', title: 'D', status: 'cancelled' },
          { sourceId: 'e', title: 'E', status: 'pending' },
        ],
      }),
    );
    expect(items.map((item) => item.sourceId)).toEqual(['c', 'd', 'e']);
  });

  it('maps single-source results onto items; a cancel reply is only "cancelled" when the job asked for it', () => {
    const item = { sourceId: 'a', title: 'A', status: 'running' as const };
    const base = { operationId: 'o', projectId: 'p', sourceId: 'a' };
    expect(applyImportResultToItem(item, { ok: true, status: 'already-indexed', ...base }, false, 1).status).toBe('skipped');
    expect(applyImportResultToItem(item, { ok: true, status: 'indexed', ...base }, false, 1).status).toBe('indexed');
    expect(applyImportResultToItem(item, { ok: false, reason: 'cancelled', ...base }, true, 1).status).toBe('cancelled');
    expect(applyImportResultToItem(item, { ok: false, reason: 'cancelled', ...base }, false, 1).status).toBe('failed');
    expect(
      applyImportResultToItem(item, { ok: false, reason: 'membership-revoked', error: 'gone', ...base }, false, 1),
    ).toMatchObject({ status: 'failed', reason: 'membership-revoked', error: 'gone' });
  });

  it('prunes old terminal jobs but never an active one', () => {
    const terminal = Array.from({ length: MAX_STORED_IMPORT_JOBS + 5 }, (_, i) =>
      job({ id: `t${i}`, status: 'completed', updatedAt: 100 + i }),
    );
    const active = job({ id: 'active', status: 'running', updatedAt: 0 });
    const kept = pruneImportJobs([active, ...terminal]);
    expect(kept).toHaveLength(MAX_STORED_IMPORT_JOBS + 1);
    expect(kept.some((j) => j.id === 'active')).toBe(true);
    expect(kept.some((j) => j.id === 't0')).toBe(false);
  });
});

describe('import job storage', () => {
  let storage: Record<string, unknown>;

  beforeEach(() => {
    resetImportJobStorageQueueForTesting();
    storage = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            await Promise.resolve();
            return key in storage ? { [key]: structuredClone(storage[key]) } : {};
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            await Promise.resolve();
            Object.assign(storage, structuredClone(items));
          }),
        },
      },
    });
  });

  it('serializes concurrent item updates so none is lost', async () => {
    storage[IMPORT_JOBS_STORAGE_KEY] = [job({ items: [
      { sourceId: 'a', title: 'A', status: 'pending' },
      { sourceId: 'b', title: 'B', status: 'pending' },
    ] })];
    await Promise.all([
      updateImportJob('j', (current) => ({
        ...current,
        items: current.items.map((item, i) => (i === 0 ? { ...item, status: 'indexed' as const } : item)),
      })),
      updateImportJob('j', (current) => ({ ...current, cancelRequested: true })),
      updateImportJob('j', (current) => ({
        ...current,
        items: current.items.map((item, i) => (i === 1 ? { ...item, status: 'failed' as const } : item)),
      })),
    ]);
    const [stored] = storage[IMPORT_JOBS_STORAGE_KEY] as ProjectSourceImportJob[];
    expect(stored!.items.map((item) => item.status)).toEqual(['indexed', 'failed']);
    expect(stored!.cancelRequested).toBe(true);
  });

  it('a failing mutation does not block later ones', async () => {
    await expect(
      mutateImportJobs(() => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await expect(updateImportJob('missing', (j) => j)).resolves.toBeNull();
  });
});
