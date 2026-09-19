import React from 'react';

export interface SectionHeaderProps {
  title: string | React.ReactNode;
  count?: number | string;
  action?: React.ReactNode;
  description?: string | React.ReactNode;
  level?: 2 | 3 | 4 | 5 | 6;
  testId?: string;
  'data-testid'?: string;
}

export function SectionHeader({
  title,
  count,
  action,
  description,
  level = 3,
  testId,
  'data-testid': dataTestId,
}: SectionHeaderProps) {
  const containerTestId = dataTestId || testId || 'section-header';
  const HeadingTag = `h${level}` as keyof JSX.IntrinsicElements;

  return (
    <div data-testid={containerTestId} className="flex flex-col gap-1 w-full">
      <div className="flex items-center justify-between gap-2">
        <HeadingTag
          data-testid={`${containerTestId}-title`}
          className="flex items-center gap-2 text-xs font-semibold text-neutral-700 dark:text-neutral-300"
        >
          <span>{title}</span>
          {count !== undefined && (
            <span
              data-testid={`${containerTestId}-count`}
              className="inline-flex items-center justify-center rounded-full bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400"
            >
              {count}
            </span>
          )}
        </HeadingTag>
        {action && (
          <div data-testid={`${containerTestId}-action`} className="flex items-center gap-1 shrink-0">
            {action}
          </div>
        )}
      </div>
      {description && (
        <div
          data-testid={`${containerTestId}-description`}
          className="text-xs text-neutral-500 dark:text-neutral-400"
        >
          {description}
        </div>
      )}
    </div>
  );
}
