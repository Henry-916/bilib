import {
  KNOWLEDGE_READINESS_LABEL,
  type KnowledgeReadiness,
  type ProjectKnowledgeSummary,
  type SourceKnowledgeStatus,
} from '@/core/knowledge-readiness';
import { RefreshIcon } from './icons';

const BADGE_CLASS: Record<KnowledgeReadiness, string> = {
  ready: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950/50 dark:text-emerald-300',
  pending: 'bg-neutral-100 text-neutral-600 ring-neutral-500/20 dark:bg-neutral-800 dark:text-neutral-300',
  indexing: 'bg-blue-50 text-blue-700 ring-blue-600/20 dark:bg-blue-950/50 dark:text-blue-300',
  failed: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950/50 dark:text-red-300',
  'needs-source-content': 'bg-amber-50 text-amber-700 ring-amber-600/20 dark:bg-amber-950/50 dark:text-amber-300',
};

export function ProjectKnowledgeSummaryLine({
  summary,
  error,
}: {
  summary: ProjectKnowledgeSummary | null;
  error: string | null;
}) {
  if (!summary) {
    return error ? (
      <p data-testid="project-knowledge-summary-error" className="text-[11px] text-red-600 dark:text-red-400">
        知识状态读取失败：{error}
      </p>
    ) : null;
  }
  const parts = [
    `${summary.total} 个来源`,
    `${summary.ready} 个可检索`,
    ...(summary.indexing > 0 ? [`${summary.indexing} 个建立中`] : []),
    `${summary.pending} 个待处理`,
    `${summary.failed} 个失败`,
  ];
  return (
    <p
      data-testid="project-knowledge-summary"
      className="text-xs font-medium text-neutral-600 dark:text-neutral-300"
    >
      {parts.join(' · ')}
    </p>
  );
}

/** Readiness badge, detail and the matching recovery action for one Source row. */
export function SourceKnowledgeStatusView({
  sourceId,
  status,
  retryPending,
  retryError,
  onRetry,
}: {
  sourceId: string;
  status: SourceKnowledgeStatus | undefined;
  retryPending: boolean;
  retryError: string | undefined;
  onRetry: () => void;
}) {
  if (!status) return null;
  const { readiness } = status;

  let actionLabel: string | null = null;
  if (readiness === 'failed') actionLabel = '重试建立知识';
  else if (readiness === 'pending') {
    actionLabel = status.hasOriginalTranscript ? '建立知识' : '获取字幕并建立知识';
  } else if (readiness === 'ready' && status.error) actionLabel = '重新建立';

  return (
    <div className="mt-1.5 space-y-1" data-testid={`knowledge-status-${sourceId}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          data-testid={`knowledge-badge-${sourceId}`}
          data-readiness={readiness}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${BADGE_CLASS[readiness]}`}
        >
          {readiness === 'indexing' && <RefreshIcon className="h-2.5 w-2.5 animate-spin" />}
          {KNOWLEDGE_READINESS_LABEL[readiness]}
        </span>
        {readiness === 'ready' && (
          <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
            {status.chunksCount} 个片段
          </span>
        )}
        {status.projectCount > 1 && (
          <span
            data-testid={`knowledge-shared-${sourceId}`}
            className="text-[10px] text-neutral-400 dark:text-neutral-500"
          >
            同时属于 {status.projectCount} 个项目
          </span>
        )}
        {actionLabel && (
          <button
            type="button"
            data-testid={`knowledge-action-${sourceId}`}
            disabled={retryPending}
            onClick={onRetry}
            className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-blue-600 transition hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
          >
            {retryPending ? '处理中…' : actionLabel}
          </button>
        )}
      </div>
      {readiness === 'needs-source-content' && (
        <p className="text-[10px] text-amber-700 dark:text-amber-300">
          尚无可用于建库的字幕；请打开原视频获取字幕或使用语音识别，完成后刷新。
        </p>
      )}
      {status.error && (
        <p
          data-testid={`knowledge-error-${sourceId}`}
          className="break-words text-[10px] text-red-600 dark:text-red-400"
          title={status.error}
        >
          {readiness === 'ready' ? `最近一次更新失败（仍可检索旧索引）：${status.error}` : status.error}
        </p>
      )}
      {retryError && (
        <p
          data-testid={`knowledge-retry-error-${sourceId}`}
          className="break-words text-[10px] text-red-600 dark:text-red-400"
        >
          {retryError}
        </p>
      )}
    </div>
  );
}
