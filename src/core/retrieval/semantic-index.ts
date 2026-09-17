import {
  deleteKnowledgeVectors,
  putKnowledgeVectors,
  readSemanticIndexInventory,
  type SemanticIndexInventory,
} from '../repositories/knowledge';
import type { EmbeddingClient } from '@/llm/embeddings';
import { embeddingTextForChunk } from './embedding-profile';

/**
 * The semantic index is derived data: every vector can be recomputed from its
 * chunk. Building it is therefore idempotent and resumable by construction —
 * each run reads which retrievable chunks lack a fresh vector for the current
 * profile, embeds only those, and commits every batch as soon as it returns.
 * An interrupted run (worker restart, network failure, cancel) keeps what it
 * committed; the next run continues from there.
 *
 * None of this affects Knowledge readiness: lexical retrieval never reads
 * vectors, and a failed build only leaves Hybrid falling back to lexical.
 */

export interface SemanticIndexCounts {
  /** Retrievable chunks of Sources that belong to at least one Project. */
  totalChunks: number;
  fresh: number;
  stale: number;
  missing: number;
  /** Stored vectors that no longer belong to a retrievable chunk. */
  orphaned: number;
}

export type SemanticIndexReadiness =
  /** Hybrid is off; no vectors are built or used. */
  | 'disabled'
  /** Hybrid is on but the embedding endpoint is incomplete. */
  | 'not-configured'
  /** There is no retrievable Knowledge to embed. */
  | 'empty'
  /** Some retrievable chunks have no fresh vector; Hybrid uses what exists. */
  | 'partial'
  | 'ready'
  | 'building';

export function countSemanticIndex(inventory: SemanticIndexInventory): SemanticIndexCounts {
  const counts: SemanticIndexCounts = {
    totalChunks: inventory.items.length,
    fresh: 0,
    stale: 0,
    missing: 0,
    orphaned: inventory.orphanVectorIds.length,
  };
  for (const item of inventory.items) counts[item.state] += 1;
  return counts;
}

export function resolveSemanticIndexReadiness(input: {
  hybridEnabled: boolean;
  configured: boolean;
  building: boolean;
  counts: SemanticIndexCounts | null;
}): SemanticIndexReadiness {
  if (!input.hybridEnabled) return 'disabled';
  if (!input.configured) return 'not-configured';
  if (input.building) return 'building';
  if (!input.counts || input.counts.totalChunks === 0) return 'empty';
  return input.counts.fresh === input.counts.totalChunks ? 'ready' : 'partial';
}

export interface SemanticIndexProgress {
  /** Chunks that needed an embedding when the run started. */
  total: number;
  /** Of those, vectors written so far. */
  embedded: number;
  /** Chunks skipped because they changed or disappeared mid-run. */
  skipped: number;
  /** Chunks that already had a fresh vector and were reused. */
  reused: number;
}

export interface SemanticIndexRunResult extends SemanticIndexProgress {
  profileKey: string;
  removedOrphans: number;
}

export interface SemanticIndexRunOptions {
  signal?: AbortSignal;
  /** Texts per commit; the client may split further into request batches. */
  commitSize?: number;
  onProgress?: (progress: SemanticIndexProgress) => void;
  /**
   * Checked before every remote embedding request. Returning false stops the
   * run like a cancel, so a settings change (Hybrid turned off, endpoint
   * changed) takes effect before any further Knowledge text leaves.
   */
  shouldContinue?: () => boolean | Promise<boolean>;
}

export const SEMANTIC_INDEX_COMMIT_SIZE = 32;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Semantic index build cancelled', 'AbortError');
}

/** Thrown when `shouldContinue` vetoes the next embedding request. */
export class SemanticIndexStoppedError extends Error {
  constructor() {
    super('Semantic index build stopped: retrieval settings no longer allow it');
    this.name = 'SemanticIndexStoppedError';
  }
}

/**
 * Brings the semantic index up to date for `client.profileKey`: removes
 * orphaned vectors, reuses fresh ones, and embeds missing or stale chunks in
 * committed batches. Throws on embedding failure or abort after keeping
 * everything committed so far.
 */
export async function buildSemanticIndex(
  client: EmbeddingClient,
  options: SemanticIndexRunOptions = {},
): Promise<SemanticIndexRunResult> {
  const commitSize = Math.max(1, options.commitSize ?? SEMANTIC_INDEX_COMMIT_SIZE);
  const inventory = await readSemanticIndexInventory(client.profileKey);
  throwIfAborted(options.signal);
  await deleteKnowledgeVectors(inventory.orphanVectorIds);

  const pending = inventory.items.filter((item) => item.state !== 'fresh');
  const progress: SemanticIndexProgress = {
    total: pending.length,
    embedded: 0,
    skipped: 0,
    reused: inventory.items.length - pending.length,
  };
  options.onProgress?.({ ...progress });

  for (let start = 0; start < pending.length; start += commitSize) {
    throwIfAborted(options.signal);
    if (options.shouldContinue && !(await options.shouldContinue())) throw new SemanticIndexStoppedError();
    throwIfAborted(options.signal);
    const batch = pending.slice(start, start + commitSize);
    const vectors = await client.embed(
      batch.map((item) => embeddingTextForChunk(item.chunk)),
      options.signal,
    );
    if (vectors.length !== batch.length) {
      throw new Error(`Embedding client returned ${vectors.length} vectors for ${batch.length} chunks`);
    }
    throwIfAborted(options.signal);
    const written = await putKnowledgeVectors(
      batch.map((item, index) => ({
        chunkId: item.chunk.id,
        contentHash: item.contentHash,
        profileKey: client.profileKey,
        vector: vectors[index]!,
      })),
    );
    progress.embedded += written;
    progress.skipped += batch.length - written;
    options.onProgress?.({ ...progress });
  }

  return { ...progress, profileKey: client.profileKey, removedOrphans: inventory.orphanVectorIds.length };
}

export async function readSemanticIndexCounts(profileKey: string): Promise<SemanticIndexCounts> {
  return countSemanticIndex(await readSemanticIndexInventory(profileKey));
}

/* ----------------------------------------------------------- job control */

export interface SemanticIndexJobState {
  running: boolean;
  profileKey?: string;
  progress?: SemanticIndexProgress;
  startedAt?: number;
  finishedAt?: number;
  /** Outcome of the last finished run in this worker. */
  lastResult?: SemanticIndexRunResult;
  lastError?: string;
  cancelled?: boolean;
}

/**
 * At most one build runs at a time. Starting while one runs returns the
 * running job; a request for a different profile cancels the old run first
 * because its vectors would be stale anyway. Job state is worker memory only;
 * durable progress is the vectors themselves.
 */
type SemanticIndexStartOptions = Pick<SemanticIndexRunOptions, 'commitSize' | 'shouldContinue'>;
type PendingRerun = { client: EmbeddingClient; options: SemanticIndexStartOptions };

export function createSemanticIndexJobController() {
  let state: SemanticIndexJobState = { running: false };
  let controller: AbortController | null = null;
  let current: Promise<void> | null = null;
  /** Knowledge changed while a same-profile run was already reading it. */
  let rerun = null as PendingRerun | null;

  const snapshot = (): SemanticIndexJobState => ({
    ...state,
    ...(state.progress ? { progress: { ...state.progress } } : {}),
  });

  const cancel = (): boolean => {
    rerun = null;
    if (!controller) return false;
    controller.abort(new DOMException('Semantic index build cancelled', 'AbortError'));
    return true;
  };

  const start = (
    client: EmbeddingClient,
    options: SemanticIndexStartOptions & { rerunIfRunning?: boolean } = {},
  ): SemanticIndexJobState => {
    if (state.running && state.profileKey === client.profileKey) {
      if (options.rerunIfRunning) {
        rerun = { client, options: { commitSize: options.commitSize, shouldContinue: options.shouldContinue } };
      }
      return snapshot();
    }
    rerun = null;
    if (state.running) cancel();
    const previous = current;
    const ownController = new AbortController();
    controller = ownController;
    state = { running: true, profileKey: client.profileKey, startedAt: Date.now() };
    const run = (async () => {
      if (previous) await previous.catch(() => undefined);
      try {
        const result = await buildSemanticIndex(client, {
          signal: ownController.signal,
          commitSize: options.commitSize,
          shouldContinue: options.shouldContinue,
          onProgress: (progress) => {
            if (controller === ownController) state = { ...state, progress };
          },
        });
        if (controller === ownController) {
          state = { ...state, running: false, finishedAt: Date.now(), lastResult: result, progress: result };
          const next = rerun as PendingRerun | null;
          rerun = null;
          if (next) {
            controller = null;
            start(next.client, next.options);
            return;
          }
        }
      } catch (error: unknown) {
        if (controller === ownController) {
          const cancelled = ownController.signal.aborted || error instanceof SemanticIndexStoppedError;
          state = {
            ...state,
            running: false,
            finishedAt: Date.now(),
            cancelled,
            lastError: cancelled ? undefined : error instanceof Error ? error.message : String(error),
          };
        }
      } finally {
        if (controller === ownController) controller = null;
      }
    })();
    current = run;
    return snapshot();
  };

  return {
    start,
    cancel,
    getState: snapshot,
    /** Resolves when the current run (if any) settles; for tests and callers that must wait. */
    whenIdle: async () => {
      while (current) {
        const settling = current;
        await settling.catch(() => undefined);
        if (current === settling) current = null;
      }
    },
    resetForTesting: () => {
      cancel();
      rerun = null;
      state = { running: false };
      controller = null;
      current = null;
    },
  };
}

export type SemanticIndexJobController = ReturnType<typeof createSemanticIndexJobController>;
