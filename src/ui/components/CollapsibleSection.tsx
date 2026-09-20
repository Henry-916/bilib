import React from 'react';

export interface CollapsibleSectionProps {
  title: string;
  open: boolean;
  onToggle: () => void;
  children?: React.ReactNode;
  testId?: string;
  toggleTestId?: string;
  'data-testid'?: string;
  count?: number;
  action?: React.ReactNode;
  className?: string;
}

export function CollapsibleSection({
  title,
  open,
  onToggle,
  children,
  testId,
  toggleTestId,
  'data-testid': dataTestId,
  count,
  action,
  className = '',
}: CollapsibleSectionProps) {
  const containerTestId = dataTestId || testId;

  return (
    <section data-testid={containerTestId} className={`flex flex-col ${className}`}>
      <div className="flex items-center justify-between px-2 py-1">
        <button
          type="button"
          data-testid={toggleTestId}
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-bold tracking-wider text-neutral-400 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300 transition-colors"
        >
          <span className="shrink-0 text-[10px] select-none" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          <span className="truncate">{title}</span>
          {count !== undefined && (
            <span className="rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
              {count}
            </span>
          )}
        </button>
        {action && <div className="flex items-center gap-1 shrink-0">{action}</div>}
      </div>
      {open && <div className="mt-1 space-y-0.5">{children}</div>}
    </section>
  );
}
