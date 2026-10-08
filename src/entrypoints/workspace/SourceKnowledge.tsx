import {
  KNOWLEDGE_READINESS_LABEL,
  type KnowledgeReadiness,
  type ProjectKnowledgeSummary,
  type SourceKnowledgeStatus,
} from '@/core/knowledge-readiness';
import { RefreshIcon } from './icons';

export const BADGE_CLASS: Record<KnowledgeReadiness, string> = {
  ready: 'bg-accent-soft text-ok ring-[rgb(var(--vsub-accent-rgb)/0.2)]',
  pending: 'bg-surface-hover text-fg-muted ring-[rgb(var(--vsub-accent-rgb)/0.2)]',
  indexing: 'bg-accent-soft text-accent-text ring-[rgb(var(--vsub-accent-rgb)/0.2)]',
  failed: 'bg-[rgb(var(--vsub-danger-rgb)/0.08)] text-danger ring-[rgb(var(--vsub-danger-rgb)/0.2)]',
  'needs-source-content': 'bg-surface-hover text-warn ring-[rgb(var(--vsub-warn-rgb)/0.2)]',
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
      <p data-testid="project-knowledge-summary-error" className="text-[11px] text-danger">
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
      className="text-xs font-medium text-fg-muted"
    >
      {parts.join(' · ')}
    </p>
  );
}

/**
 * Readiness badge, detail and the matching recovery action for one Source row.
 * `compact` drops the badge and chunk count for rows that already show the
 * readiness beside the title, keeping only what adds something: the recovery
 * action, sharing, and errors.
 */
export function SourceKnowledgeStatusView({
  compact = false,
  sourceId,
  status,
  retryPending,
  retryError,
  onRetry,
}: {
  compact?: boolean;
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
        {!compact && (
        <span
          data-testid={`knowledge-badge-${sourceId}`}
          data-readiness={readiness}
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ring-1 ring-inset ${BADGE_CLASS[readiness]}`}
        >
          {readiness === 'indexing' && <RefreshIcon className="h-2.5 w-2.5 animate-spin" />}
          {KNOWLEDGE_READINESS_LABEL[readiness]}
        </span>
        )}
        {!compact && readiness === 'ready' && (
          <span className="text-[10px] text-fg-subtle">
            {status.chunksCount} 个片段
          </span>
        )}
        {status.projectCount > 1 && (
          <span
            data-testid={`knowledge-shared-${sourceId}`}
            className="text-[10px] text-fg-subtle"
          >
            同时属于 {status.projectCount} 个项目
          </span>
        )}
        {actionLabel && (
          <button
            type="button"
            data-testid={`knowledge-action-${sourceId}`}
            disabled={retryPending}
            onClick={(e) => {
              e?.stopPropagation?.();
              onRetry();
            }}
            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-accent-text hover:text-accent-hover transition-colors disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer bg-transparent border-0"
          >
            {retryPending ? '处理中…' : actionLabel}
          </button>
        )}
      </div>
      {readiness === 'needs-source-content' && (
        <p className="text-[10px] text-warn">
          尚无可用于建库的字幕；请打开原视频获取字幕或使用语音识别，完成后刷新。
        </p>
      )}
      {status.error && (
        <p
          data-testid={`knowledge-error-${sourceId}`}
          className="break-words text-[10px] text-danger"
          title={status.error}
        >
          {readiness === 'ready' ? `最近一次更新失败（仍可检索旧索引）：${status.error}` : status.error}
        </p>
      )}
      {retryError && (
        <p
          data-testid={`knowledge-retry-error-${sourceId}`}
          className="break-words text-[10px] text-danger"
        >
          {retryError}
        </p>
      )}
    </div>
  );
}
