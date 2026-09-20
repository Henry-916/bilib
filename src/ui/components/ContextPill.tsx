import React from 'react';

export type ContextPillTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
export type ContextPillSize = 'sm' | 'md';

export interface ContextPillProps {
  label: string;
  tone?: ContextPillTone;
  size?: ContextPillSize;
  onRemove?: () => void;
  icon?: React.ReactNode;
  testId?: string;
  'data-testid'?: string;
  className?: string;
}

const TONE_CLASSES: Record<ContextPillTone, string> = {
  neutral: 'bg-neutral-100 text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300',
  primary: 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300',
  success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  warning: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  danger: 'bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-300',
};

const SIZE_CLASSES: Record<ContextPillSize, string> = {
  sm: 'px-1.5 py-0.5 text-[11px] font-normal',
  md: 'px-2 py-0.5 text-xs font-medium',
};

export function ContextPill({
  label,
  tone = 'neutral',
  size = 'md',
  onRemove,
  icon,
  testId,
  'data-testid': dataTestId,
  className = '',
}: ContextPillProps) {
  const containerTestId = dataTestId || testId || 'context-pill';

  return (
    <span
      data-testid={containerTestId}
      title={label}
      className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-md ${SIZE_CLASSES[size]} ${TONE_CLASSES[tone]} ${className}`.trim()}
    >
      {icon && (
        <span data-testid={`${containerTestId}-icon`} className="inline-flex shrink-0 items-center">
          {icon}
        </span>
      )}
      <span className="truncate min-w-0 max-w-full">{label}</span>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          aria-label={`移除 ${label}`}
          data-testid={`${containerTestId}-remove`}
          className="ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-current opacity-60 hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10 transition-opacity"
        >
          <svg
            className="h-2.5 w-2.5"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      )}
    </span>
  );
}
