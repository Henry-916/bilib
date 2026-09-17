import type {
  EmbeddingSettings,
  EmbeddingTestResult,
  SemanticIndexRebuildResult,
  SemanticIndexStatus,
  Settings,
} from '../messaging';
import { createOpenAiEmbeddingClient, type EmbeddingClient } from '@/llm/embeddings';
import {
  embeddingProfileKey,
  isEmbeddingConfigured,
  normalizeEmbeddingSettings,
  resolveKnowledgeRetrievalSettings,
} from './embedding-profile';
import {
  createSemanticIndexJobController,
  readSemanticIndexCounts,
  resolveSemanticIndexReadiness,
} from './semantic-index';

export const EMBEDDING_TEST_TEXT = 'vSub Agent embedding connection test';
/** Coalesces bursts of Knowledge writes (batch imports) into one incremental build. */
export const SEMANTIC_REFRESH_DELAY_MS = 3_000;

export interface SemanticIndexServiceDeps {
  getSettings: () => Promise<Pick<Settings, 'knowledgeBase'>>;
  createClient?: (embedding: EmbeddingSettings) => EmbeddingClient;
  refreshDelayMs?: number;
}

/**
 * Worker-side owner of the semantic index: status, explicit rebuilds,
 * connection tests, and incremental refresh after Knowledge changes.
 *
 * Remote embedding only ever happens with Hybrid enabled in the *saved*
 * settings — the one exception is the connection test, which sends a fixed
 * probe sentence and no Knowledge.
 */
export function createSemanticIndexService(deps: SemanticIndexServiceDeps) {
  const jobs = createSemanticIndexJobController();
  const createClient = deps.createClient ?? ((embedding: EmbeddingSettings) => createOpenAiEmbeddingClient(embedding));
  const refreshDelayMs = deps.refreshDelayMs ?? SEMANTIC_REFRESH_DELAY_MS;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  const readSettings = async () => resolveKnowledgeRetrievalSettings((await deps.getSettings()).knowledgeBase);

  /** True while the saved settings still allow embedding with `profileKey`. */
  const allowsProfile = async (profileKey: string): Promise<boolean> => {
    try {
      const settings = await readSettings();
      return (
        settings.mode === 'hybrid' &&
        isEmbeddingConfigured(settings.embedding) &&
        embeddingProfileKey(settings.embedding) === profileKey
      );
    } catch {
      return false;
    }
  };

  const startJob = (embedding: EmbeddingSettings, rerunIfRunning = false): void => {
    const client = createClient(embedding);
    // Settings are re-read before every batch, including a queued rerun's
    // first one, so no Knowledge text is sent under settings since changed.
    jobs.start(client, { rerunIfRunning, shouldContinue: () => allowsProfile(client.profileKey) });
  };

  const status = async (): Promise<SemanticIndexStatus> => {
    const settings = await readSettings();
    const configured = isEmbeddingConfigured(settings.embedding);
    const job = jobs.getState();
    const counts = configured ? await readSemanticIndexCounts(embeddingProfileKey(settings.embedding)) : null;
    const profileKey = configured ? embeddingProfileKey(settings.embedding) : null;
    return {
      mode: settings.mode,
      configured,
      readiness: resolveSemanticIndexReadiness({
        hybridEnabled: settings.mode === 'hybrid',
        configured,
        building: job.running && job.profileKey === profileKey,
        counts,
      }),
      counts,
      job,
    };
  };

  const rebuild = async (): Promise<SemanticIndexRebuildResult> => {
    const settings = await readSettings();
    if (settings.mode !== 'hybrid') {
      return { ok: false, reason: 'hybrid-disabled', error: '请先启用 Hybrid 检索并保存设置' };
    }
    if (!isEmbeddingConfigured(settings.embedding)) {
      return { ok: false, reason: 'not-configured', error: '请先填写 Embedding 服务地址和模型并保存设置' };
    }
    startJob(settings.embedding);
    return { ok: true, status: await status() };
  };

  const cancel = async (): Promise<SemanticIndexStatus> => {
    jobs.cancel();
    await jobs.whenIdle();
    return status();
  };

  const test = async (embedding: EmbeddingSettings): Promise<EmbeddingTestResult> => {
    const normalized = normalizeEmbeddingSettings(embedding);
    if (!isEmbeddingConfigured(normalized)) {
      return { ok: false, error: '请填写有效的服务地址（http/https）和模型名称' };
    }
    try {
      const [vector] = await createClient(normalized).embed([EMBEDDING_TEST_TEXT]);
      if (!vector) return { ok: false, error: 'Embedding 服务没有返回向量' };
      return { ok: true, dimensions: vector.length };
    } catch (error: unknown) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  /** Called after Knowledge was indexed; a no-op unless Hybrid is enabled and configured. */
  const scheduleRefresh = (): void => {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void readSettings()
        .then((settings) => {
          if (settings.mode !== 'hybrid' || !isEmbeddingConfigured(settings.embedding)) return;
          startJob(settings.embedding, true);
        })
        .catch((error: unknown) => console.warn('[vsub/knowledge] semantic refresh skipped', error));
    }, refreshDelayMs);
  };

  /** Stops pending and running work, e.g. before Knowledge is cleared. */
  const stop = (): void => {
    if (refreshTimer !== null) clearTimeout(refreshTimer);
    refreshTimer = null;
    jobs.cancel();
  };

  /**
   * Called when saved settings change: stops pending and running work the new
   * settings no longer allow (Hybrid off, endpoint incomplete, or a different
   * endpoint/model than the running job embeds with).
   */
  const reconcileWithSettings = async (): Promise<void> => {
    const job = jobs.getState();
    if (refreshTimer === null && !job.running) return;
    const settings = await readSettings();
    if (settings.mode !== 'hybrid' || !isEmbeddingConfigured(settings.embedding)) {
      stop();
      return;
    }
    if (job.running && job.profileKey !== embeddingProfileKey(settings.embedding)) jobs.cancel();
  };

  return {
    status,
    reconcileWithSettings,
    rebuild,
    cancel,
    test,
    scheduleRefresh,
    stop,
    whenIdle: jobs.whenIdle,
    resetForTesting: () => {
      stop();
      jobs.resetForTesting();
    },
  };
}

export type SemanticIndexService = ReturnType<typeof createSemanticIndexService>;
