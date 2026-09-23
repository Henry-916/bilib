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
  icon?: React.ReactNode;
  kicker?: string;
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
      ? 'inline-flex items-center justify-center rounded-[4px] border border-accent-border bg-accent-soft px-4 py-2 font-serif text-[13.5px] text-fg-strong shadow-sm transition hover:bg-accent-soft-hover disabled:cursor-not-allowed disabled:opacity-50'
      : 'inline-flex items-center justify-center rounded-[4px] border border-border bg-transparent px-4 py-2 font-serif text-[13.5px] text-fg-muted shadow-sm transition hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50';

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
  kicker,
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
      className="flex flex-col items-center justify-center p-6 text-center"
    >
      {kicker && (
        <div
          data-testid={`${containerTestId}-kicker`}
          className="mb-2 font-mono text-[9.5px] uppercase tracking-[0.18em] text-fg-subtle"
        >
          {kicker}
        </div>
      )}
      {icon && (
        <div
          data-testid={`${containerTestId}-icon`}
          className="mb-3 flex items-center justify-center text-fg-subtle"
        >
          {icon}
        </div>
      )}
      <h3
        data-testid={`${containerTestId}-title`}
        className="font-serif text-[20px] font-normal leading-[1.55] text-fg"
      >
        {title}
      </h3>
      {description && (
        <p
          data-testid={`${containerTestId}-description`}
          className="mt-2.5 max-w-sm font-serif text-[14px] leading-[1.8] text-fg-muted"
        >
          {description}
        </p>
      )}
      {(primaryAction || secondaryAction) && (
        <div
          data-testid={`${containerTestId}-actions`}
          className="mt-5 flex flex-wrap items-center justify-center gap-2"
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
