import React from 'react';

export type StatusDotStatus =
  | 'indexed'
  | 'unready'
  | 'indexing'
  | 'ready'
  | 'pending'
  | 'failed'
  | 'needs-source-content'
  | 'error';

export type StatusDotSize = 'sm' | 'md' | 'lg';

export interface StatusDotProps {
  status: StatusDotStatus;
  size?: StatusDotSize;
  label?: string;
  showLabel?: boolean;
  testId?: string;
  'data-testid'?: string;
}

const DEFAULT_LABELS: Record<StatusDotStatus, string> = {
  indexed: '已索引',
  ready: '已索引',
  indexing: '索引中',
  unready: '未就绪',
  pending: '未就绪',
  'needs-source-content': '未就绪',
  failed: '失败',
  error: '错误',
};

const SIZE_CLASSES: Record<StatusDotSize, { dot: string; text: string }> = {
  sm: { dot: 'h-2 w-2', text: 'text-[10px]' },
  md: { dot: 'h-2.5 w-2.5', text: 'text-xs' },
  lg: { dot: 'h-3.5 w-3.5', text: 'text-sm' },
};

export function StatusDot({
  status,
  size = 'md',
  label,
  showLabel = false,
  testId,
  'data-testid': dataTestId,
}: StatusDotProps) {
  const containerTestId = dataTestId || testId || 'status-dot';
  const resolvedLabel = label || DEFAULT_LABELS[status] || '未就绪';
  const sizeConfig = SIZE_CLASSES[size];

  // Render representations according to ● 已索引 / ◌ 未就绪 / ◐ 索引中
  const renderDotIcon = () => {
    switch (status) {
      case 'indexed':
      case 'ready':
        return (
          <span
            data-testid={`${containerTestId}-icon`}
            data-shape="filled"
            className={`inline-block shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400 ${sizeConfig.dot}`}
            aria-hidden="true"
          />
        );
      case 'indexing':
        return (
          <span
            data-testid={`${containerTestId}-icon`}
            data-shape="half"
            className={`inline-block shrink-0 rounded-full border border-blue-500 bg-transparent border-t-blue-500 border-r-blue-500 border-b-transparent border-l-transparent animate-spin dark:border-blue-400 dark:border-t-blue-400 dark:border-r-blue-400 ${sizeConfig.dot}`}
            aria-hidden="true"
          />
        );
      case 'failed':
      case 'error':
        return (
          <span
            data-testid={`${containerTestId}-icon`}
            data-shape="failed"
            className={`inline-block shrink-0 rounded-full bg-red-500 dark:bg-red-400 ${sizeConfig.dot}`}
            aria-hidden="true"
          />
        );
      case 'unready':
      case 'pending':
      case 'needs-source-content':
      default:
        return (
          <span
            data-testid={`${containerTestId}-icon`}
            data-shape="outline"
            className={`inline-block shrink-0 rounded-full border border-neutral-400 dark:border-neutral-500 ${sizeConfig.dot}`}
            aria-hidden="true"
          />
        );
    }
  };

  return (
    <span
      data-testid={containerTestId}
      data-status={status}
      title={resolvedLabel}
      role={showLabel ? undefined : 'img'}
      aria-label={showLabel ? undefined : resolvedLabel}
      className="inline-flex items-center gap-1.5 select-none"
    >
      {renderDotIcon()}
      {showLabel && (
        <span
          data-testid={`${containerTestId}-label`}
          className={`font-normal text-neutral-600 dark:text-neutral-400 ${sizeConfig.text}`}
        >
          {resolvedLabel}
        </span>
      )}
    </span>
  );
}
