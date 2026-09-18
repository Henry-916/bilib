import React from 'react';

export interface EmptyStateActionConfig {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  href?: string;
  target?: string;
  rel?: string;
  icon?: React.ReactNode;
  testId?: string;
  'data-testid'?: string;
}

export type EmptyStateAction = EmptyStateActionConfig;

export interface EmptyStateCardProps {
  icon: React.ReactNode;
  title: string;
  description?: string;
  primaryAction?: EmptyStateActionConfig;
  secondaryAction?: EmptyStateActionConfig;
  testId?: string;
  'data-testid'?: string;
}

function renderAction(
  action: EmptyStateActionConfig,
  variant: 'primary' | 'secondary',
  defaultTestId: string
) {
  const testId = action['data-testid'] || action.testId || defaultTestId;
  const baseClasses =
    variant === 'primary'
      ? 'inline-flex items-center justify-center rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:hover:bg-blue-600'
      : 'inline-flex items-center justify-center rounded-lg border border-neutral-300 bg-white px-3.5 py-1.5 text-xs font-medium text-neutral-700 shadow-sm transition hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700';

  const content = (
    <>
      {action.icon && (
        <span className="mr-1.5 inline-flex items-center shrink-0">{action.icon}</span>
      )}
      {action.label}
    </>
  );

  if (action.href && !action.disabled) {
    const rel = action.target === '_blank' ? (action.rel || 'noopener noreferrer') : action.rel;
    return (
      <a
        key={testId}
        href={action.href}
        target={action.target}
        rel={rel}
        onClick={action.onClick}
        data-testid={testId}
        className={baseClasses}
      >
        {content}
      </a>
    );
  }

  return (
    <button
      key={testId}
      type="button"
      onClick={action.onClick}
      disabled={action.disabled}
      data-testid={testId}
      className={baseClasses}
    >
      {content}
    </button>
  );
}

export function EmptyStateCard({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
  testId,
  'data-testid': dataTestId,
}: EmptyStateCardProps) {
  const containerTestId = dataTestId || testId || 'empty-state-card';

  return (
    <div
      data-testid={containerTestId}
      className="flex flex-col items-center justify-center rounded-xl border border-dashed border-neutral-200 bg-neutral-50/50 p-8 text-center dark:border-neutral-800 dark:bg-neutral-900/30"
    >
      <div
        data-testid={`${containerTestId}-icon`}
        className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-neutral-100 text-neutral-500 dark:bg-neutral-800 dark:text-neutral-400"
      >
        {icon}
      </div>
      <h3
        data-testid={`${containerTestId}-title`}
        className="text-sm font-semibold text-neutral-800 dark:text-neutral-200"
      >
        {title}
      </h3>
      {description && (
        <p
          data-testid={`${containerTestId}-description`}
          className="mt-1.5 max-w-sm text-xs text-neutral-500 dark:text-neutral-400"
        >
          {description}
        </p>
      )}
      {(primaryAction || secondaryAction) && (
        <div
          data-testid={`${containerTestId}-actions`}
          className="mt-4 flex flex-wrap items-center justify-center gap-2.5"
        >
          {primaryAction &&
            renderAction(primaryAction, 'primary', `${containerTestId}-primary-action`)}
          {secondaryAction &&
            renderAction(secondaryAction, 'secondary', `${containerTestId}-secondary-action`)}
        </div>
      )}
    </div>
  );
}
