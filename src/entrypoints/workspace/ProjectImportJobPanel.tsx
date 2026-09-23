import type { ImportJobItemStatus, ImportJobStatus, ProjectSourceImportJob } from '@/core/messaging';
import { importJobProgress, isActiveImportJob } from '@/core/import-jobs';
import { describeImportFailure } from './useProjectKnowledgeStatus';
import { RefreshIcon } from './icons';

const JOB_STATUS_LABEL: Record<ImportJobStatus, string> = {
  queued: '排队中',
  running: '导入中',
  completed: '已完成',
  partial: '部分失败',
  cancelled: '已取消',
  interrupted: '已中断',
};

const ITEM_STATUS_LABEL: Record<ImportJobItemStatus, string> = {
  pending: '等待中',
  running: '导入中',
  indexed: '已建立',
  skipped: '已是最新',
  failed: '失败',
  cancelled: '已取消',
};

const ITEM_STATUS_CLASS: Record<ImportJobItemStatus, string> = {
  pending: 'text-fg-subtle',
  running: 'text-accent-text',
  indexed: 'text-ok',
  skipped: 'text-ok',
  failed: 'text-danger',
  cancelled: 'text-fg-subtle',
};

export function ProjectImportJobPanel({
  job,
  busy,
  actionError,
  onCancel,
  onRetry,
}: {
  job: ProjectSourceImportJob | null;
  busy: boolean;
  actionError: string | null;
  onCancel: () => void;
  onRetry: () => void;
}) {
  if (!job) return null;
  const progress = importJobProgress(job);
  const active = isActiveImportJob(job);
  const retryable = progress.total - progress.succeeded;
  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div
      data-testid="project-import-job-panel"
      data-status={job.status}
      className="space-y-2 rounded bg-[rgb(var(--vsub-accent-rgb)/0.06)] p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-fg-body font-sans">
          {active && <RefreshIcon className="h-3.5 w-3.5 animate-spin text-accent" />}
          <span>字幕与知识导入任务</span>
          <span
            data-testid="project-import-job-status"
            className="rounded-full bg-surface px-2 py-0.5 text-[10px] font-medium text-fg-muted ring-1 ring-[rgb(var(--vsub-accent-rgb)/0.2)]"
          >
            {job.cancelRequested && active ? '正在取消' : JOB_STATUS_LABEL[job.status]}
          </span>
          <span data-testid="project-import-job-progress" className="font-mono text-[11px] text-accent-text">
            {progress.done} / {progress.total}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {active && (
            <button
              type="button"
              data-testid="project-import-job-cancel"
              disabled={busy || job.cancelRequested}
              onClick={onCancel}
              className="text-[11.5px] font-sans text-fg-muted hover:text-fg transition-colors bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50"
            >
              取消
            </button>
          )}
          {!active && retryable > 0 && (
            <button
              type="button"
              data-testid="project-import-job-retry"
              disabled={busy}
              onClick={onRetry}
              className="text-[11.5px] font-sans text-accent-text hover:text-accent-hover transition-colors bg-transparent border-0 p-0 cursor-pointer disabled:opacity-50"
            >
              {job.status === 'interrupted' ? `继续导入剩余 ${retryable} 个` : `重试失败和未完成的 ${retryable} 个`}
            </button>
          )}
        </div>
      </div>

      <div className="h-[2px] overflow-hidden bg-[rgb(var(--vsub-accent-rgb)/0.14)] w-full">
        <div className="h-full bg-accent transition-all duration-300" style={{ width: `${percent}%` }} />
      </div>

      <p className="text-[11px] text-fg-subtle">
        成功 {progress.succeeded} · 失败 {progress.failed}
        {progress.cancelled > 0 ? ` · 取消 ${progress.cancelled}` : ''}
        {progress.pending > 0 ? ` · 未完成 ${progress.pending}` : ''}
        {job.status === 'interrupted' ? ' · 扩展后台曾被重启，任务已停止' : ''}
      </p>

      <ul className="max-h-48 space-y-1 overflow-y-auto">
        {job.items.map((item) => (
          <li
            key={item.sourceId}
            data-testid={`project-import-job-item-${item.sourceId}`}
            data-status={item.status}
            className="flex items-start justify-between gap-3 text-[11px]"
          >
            <span className="min-w-0 flex-1 truncate text-fg-body" title={item.title}>
              {item.title}
            </span>
            <span className={`shrink-0 ${ITEM_STATUS_CLASS[item.status]}`} title={item.error}>
              {ITEM_STATUS_LABEL[item.status]}
              {item.status === 'failed' ? `：${describeImportFailure(item)}` : ''}
            </span>
          </li>
        ))}
      </ul>

      {actionError && (
        <p data-testid="project-import-job-error" role="alert" className="text-[11px] text-danger">
          {actionError}
        </p>
      )}
    </div>
  );
}
