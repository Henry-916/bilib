import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_EMBEDDING_SETTINGS,
  send,
  type EmbeddingSettings,
  type KnowledgeBaseSettings,
  type KnowledgeRetrievalMode,
  type SemanticIndexReadiness,
  type SemanticIndexStatus,
} from '@/core/messaging';
import { buttonClass, inputClass, monoInputClass } from './styles';

export const SEMANTIC_READINESS_LABEL: Record<SemanticIndexReadiness, string> = {
  disabled: '未启用',
  'not-configured': '未配置 Embedding',
  empty: '暂无可索引的知识',
  partial: '部分完成',
  ready: '已就绪',
  building: '建立中',
};

const STATUS_POLL_MS = 1_500;

function numberOr(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Settings for the Agent's Knowledge retrieval. Mode and endpoint are part of
 * the page's unsaved form; status and rebuild always act on saved settings,
 * so nothing is embedded with values the user has not committed.
 */
export function KnowledgeRetrievalPanel({
  knowledgeBase,
  active,
  onChange,
}: {
  knowledgeBase: KnowledgeBaseSettings;
  /** Status is only read while the panel is visible. */
  active: boolean;
  onChange: (next: KnowledgeBaseSettings) => void;
}) {
  const mode: KnowledgeRetrievalMode = knowledgeBase.retrievalMode === 'hybrid' ? 'hybrid' : 'lexical';
  const embedding: EmbeddingSettings = { ...DEFAULT_EMBEDDING_SETTINGS, ...knowledgeBase.embedding };
  const [status, setStatus] = useState<SemanticIndexStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const patchEmbedding = (patch: Partial<EmbeddingSettings>) => {
    setTestResult(null);
    onChange({ ...knowledgeBase, embedding: { ...embedding, ...patch } });
  };

  const refreshStatus = useCallback(async () => {
    try {
      const result = await send({ type: 'GET_SEMANTIC_INDEX_STATUS' });
      if (result.ok) {
        setStatus(result.status);
        setStatusError(null);
      } else {
        setStatusError(result.error);
      }
    } catch (error: unknown) {
      setStatusError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    if (active) void refreshStatus();
  }, [active, refreshStatus]);

  const running = status?.job.running === true;
  useEffect(() => {
    if (!active || !running) return;
    const timer = setTimeout(() => void refreshStatus(), STATUS_POLL_MS);
    return () => clearTimeout(timer);
  }, [active, running, status, refreshStatus]);

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await send({ type: 'TEST_EMBEDDING', embedding });
      setTestResult(
        result.ok
          ? { ok: true, message: `连接成功，向量维度 ${result.dimensions}。` }
          : { ok: false, message: result.error || '连接失败' },
      );
    } catch (error: unknown) {
      setTestResult({ ok: false, message: error instanceof Error ? error.message : String(error) });
    } finally {
      setTesting(false);
    }
  };

  const rebuild = async () => {
    setActionError(null);
    try {
      const result = await send({ type: 'REBUILD_SEMANTIC_INDEX' });
      if (result.ok) setStatus(result.status);
      else setActionError(result.error);
    } catch (error: unknown) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const cancel = async () => {
    setActionError(null);
    try {
      const result = await send({ type: 'CANCEL_SEMANTIC_INDEX_REBUILD' });
      if (result.ok) setStatus(result.status);
      else setActionError(result.error);
    } catch (error: unknown) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const counts = status?.counts ?? null;
  const progress = status?.job.progress;
  const savedHybridReady = status?.mode === 'hybrid' && status.configured;

  return (
    <div className="space-y-6">
      <div className="border-b border-neutral-200 pb-4 dark:border-neutral-800">
        <h2 className="text-base font-semibold tracking-tight text-neutral-900 dark:text-white">知识库检索</h2>
        <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
          决定 Agent 在项目知识库中查找资料的方式。Workspace 中的知识浏览与统一搜索始终使用关键词检索。
        </p>
      </div>

      <div className="space-y-1 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
        <label htmlFor="knowledge-auto-index" className="flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            id="knowledge-auto-index"
            name="knowledge-auto-index"
            checked={knowledgeBase.autoIndex ?? false}
            onChange={(event) => onChange({ ...knowledgeBase, autoIndex: event.target.checked })}
          />
          <span className="font-medium">获取字幕后自动建立个人知识库索引</span>
        </label>
        <p className="pl-5 text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">
          在原始字幕成功获取或 ASR 最终成功落库后自动入库；关闭时保留手动存库。
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs font-medium text-neutral-600 dark:text-neutral-400">检索方式</legend>
        <label htmlFor="knowledge-retrieval-mode-lexical" className="flex cursor-pointer items-start gap-2 text-xs">
          <input
            type="radio"
            id="knowledge-retrieval-mode-lexical"
            name="knowledge-retrieval-mode"
            value="lexical"
            checked={mode === 'lexical'}
            onChange={() => onChange({ ...knowledgeBase, retrievalMode: 'lexical' })}
          />
          <span>
            <span className="font-medium">关键词检索（默认）</span>
            <span className="block text-[11px] text-neutral-400 dark:text-neutral-500">完全在本地运行，不会发送任何内容。</span>
          </span>
        </label>
        <label htmlFor="knowledge-retrieval-mode-hybrid" className="flex cursor-pointer items-start gap-2 text-xs">
          <input
            type="radio"
            id="knowledge-retrieval-mode-hybrid"
            name="knowledge-retrieval-mode"
            value="hybrid"
            checked={mode === 'hybrid'}
            onChange={() => onChange({ ...knowledgeBase, retrievalMode: 'hybrid' })}
          />
          <span>
            <span className="font-medium">混合检索（关键词 + 语义向量）</span>
            <span className="block text-[11px] text-neutral-400 dark:text-neutral-500">
              能理解同义词、换一种说法和中英混合的问题；找不到相关内容时返回空结果。语义索引不可用时自动退回关键词检索。
            </span>
          </span>
        </label>
      </fieldset>

      <div
        role="note"
        data-testid="hybrid-privacy-notice"
        className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-relaxed text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
      >
        启用混合检索后，知识库中的视频标题和字幕片段会发送到下方配置的 Embedding 服务用于生成向量，Agent 检索时的问题文本也会发送给它。
        关键词检索模式不会向 Embedding 服务发送任何内容。
      </div>

      <div className="space-y-4 rounded-lg border border-neutral-200 bg-neutral-50/50 p-4 dark:border-neutral-800 dark:bg-neutral-900/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">Embedding 服务（OpenAI 兼容 /embeddings）</h3>
          <button
            type="button"
            className={buttonClass}
            disabled={testing || !embedding.baseURL || !embedding.model}
            onClick={() => void testConnection()}
          >
            {testing ? '正在测试…' : '测试连接'}
          </button>
        </div>
        {testResult && (
          <div
            role={testResult.ok ? 'status' : 'alert'}
            className={`rounded-lg px-3 py-2 text-xs ${
              testResult.ok
                ? 'bg-green-50 text-green-700 dark:bg-green-950/40 dark:text-green-300'
                : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300'
            }`}
          >
            {testResult.message}
          </div>
        )}
        <p className="text-[11px] text-neutral-400 dark:text-neutral-500">测试连接只发送一句固定的测试文本，不包含知识库内容。</p>
        <LabeledField label="Base URL" htmlFor="embedding-base-url">
          <input
            id="embedding-base-url"
            name="embedding-base-url"
            aria-label="Embedding Base URL"
            className={monoInputClass}
            value={embedding.baseURL}
            placeholder="https://api.openai.com/v1"
            onChange={(event) => patchEmbedding({ baseURL: event.target.value })}
          />
        </LabeledField>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <LabeledField label="模型 ID" htmlFor="embedding-model">
            <input
              id="embedding-model"
              name="embedding-model"
              aria-label="Embedding 模型"
              className={monoInputClass}
              value={embedding.model}
              placeholder="text-embedding-3-small"
              onChange={(event) => patchEmbedding({ model: event.target.value })}
            />
          </LabeledField>
          <LabeledField label="API 密钥" htmlFor="embedding-api-key">
            <input
              id="embedding-api-key"
              name="embedding-api-key"
              aria-label="Embedding API 密钥"
              type="password"
              className={monoInputClass}
              value={embedding.apiKey}
              placeholder="sk-…"
              onChange={(event) => patchEmbedding({ apiKey: event.target.value })}
            />
          </LabeledField>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <LabeledField label="向量维度" hint="0 表示使用模型默认维度。" htmlFor="embedding-dimensions">
            <input
              id="embedding-dimensions"
              name="embedding-dimensions"
              aria-label="向量维度"
              type="number"
              min={0}
              className={inputClass}
              value={embedding.dimensions}
              onChange={(event) => patchEmbedding({ dimensions: numberOr(event.target.value, 0) })}
            />
          </LabeledField>
          <LabeledField label="每批文本数" hint="部分服务限制单次请求条数。" htmlFor="embedding-batch-size">
            <input
              id="embedding-batch-size"
              name="embedding-batch-size"
              aria-label="每批文本数"
              type="number"
              min={1}
              className={inputClass}
              value={embedding.batchSize}
              onChange={(event) =>
                patchEmbedding({ batchSize: numberOr(event.target.value, DEFAULT_EMBEDDING_SETTINGS.batchSize) })
              }
            />
          </LabeledField>
          <LabeledField label="相关性阈值" hint="余弦相似度低于此值的片段不算相关，不同模型尺度不同。" htmlFor="embedding-min-similarity">
            <input
              id="embedding-min-similarity"
              name="embedding-min-similarity"
              aria-label="相关性阈值"
              type="number"
              min={-1}
              max={1}
              step={0.01}
              className={inputClass}
              value={embedding.minSimilarity}
              onChange={(event) =>
                patchEmbedding({
                  minSimilarity: numberOr(event.target.value, DEFAULT_EMBEDDING_SETTINGS.minSimilarity),
                })
              }
            />
          </LabeledField>
        </div>
        <p className="text-[11px] text-neutral-400 dark:text-neutral-500">
          更换服务地址、模型或维度后，已有向量会失效，需要重建语义索引；更换 API 密钥不影响已有向量。
        </p>
      </div>

      <div className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800" data-testid="semantic-index-status">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
            语义索引：
            <span data-testid="semantic-index-readiness">
              {status ? SEMANTIC_READINESS_LABEL[status.readiness] : '读取中…'}
            </span>
          </h3>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} onClick={() => void refreshStatus()}>
              刷新状态
            </button>
            {running ? (
              <button type="button" className={buttonClass} onClick={() => void cancel()}>
                停止建立
              </button>
            ) : (
              <button
                type="button"
                className={buttonClass}
                disabled={!savedHybridReady}
                onClick={() => void rebuild()}
              >
                重建语义索引
              </button>
            )}
          </div>
        </div>
        {counts && (
          <p className="text-xs text-neutral-600 dark:text-neutral-400" data-testid="semantic-index-counts">
            {counts.fresh} / {counts.totalChunks} 个知识片段已有可用向量
            {counts.stale > 0 && `，${counts.stale} 个已过期`}
            {counts.missing > 0 && `，${counts.missing} 个尚未建立`}
          </p>
        )}
        {running && progress && (
          <p role="status" className="text-xs text-blue-600 dark:text-blue-400">
            正在建立：{progress.embedded + progress.skipped} / {progress.total}
          </p>
        )}
        {status?.job.lastError && !running && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            上次建立未完成：{status.job.lastError}（已完成的部分会保留，可重试继续）
          </p>
        )}
        {statusError && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            读取状态失败：{statusError}
          </p>
        )}
        {actionError && (
          <p role="alert" className="text-xs text-red-600 dark:text-red-400">
            {actionError}
          </p>
        )}
        <p className="text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">
          重建使用已保存的设置，修改后请先保存；已有且未过期的向量会复用，只为缺失或过期的片段生成向量。
          语义索引与 Workspace 中的“可检索”状态相互独立：索引未完成时知识依然可用，混合检索会退回关键词检索。
        </p>
      </div>
    </div>
  );
}

function LabeledField({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className="block">
      <span className="mb-1 block text-xs font-medium text-neutral-600 dark:text-neutral-400">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-relaxed text-neutral-400 dark:text-neutral-500">{hint}</span>}
    </label>
  );
}
