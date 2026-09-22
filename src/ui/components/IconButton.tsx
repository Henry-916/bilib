import React from 'react';

export type IconButtonSize = 'sm' | 'md' | 'lg';

export interface IconButtonProps {
  icon: React.ReactNode;
  label: string;
  'aria-label'?: string;
  badge?: number | string | boolean;
  size?: IconButtonSize;
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  active?: boolean;
  title?: string;
  type?: 'button' | 'submit' | 'reset';
  'aria-expanded'?: boolean;
  'aria-haspopup'?: boolean | 'menu' | 'dialog' | 'listbox' | 'tree' | 'grid';
  testId?: string;
  'data-testid'?: string;
}

const SIZE_CLASSES: Record<IconButtonSize, string> = {
  sm: 'h-7 w-7 p-1 text-xs',
  md: 'h-8 w-8 p-1.5 text-sm',
  lg: 'h-9 w-9 p-2 text-base',
};

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  function IconButton(
    {
      icon,
      label,
      'aria-label': ariaLabel,
      badge,
      size = 'md',
      onClick,
      disabled = false,
      active = false,
      title,
      type = 'button',
      'aria-expanded': ariaExpanded,
      'aria-haspopup': ariaHaspopup,
      testId,
      'data-testid': dataTestId,
    },
    ref
  ) {
    const containerTestId = dataTestId || testId || 'icon-button';
    const displayTitle = title || label;
    const resolvedAriaLabel = ariaLabel || label;

    const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (disabled) {
        e.preventDefault();
        return;
      }
      onClick?.(e);
    };

    return (
      <button
        ref={ref}
        type={type}
        onClick={handleClick}
        disabled={disabled}
        title={displayTitle}
        aria-label={resolvedAriaLabel}
        aria-expanded={ariaExpanded}
        aria-haspopup={ariaHaspopup}
        data-testid={containerTestId}
        className={`relative inline-flex items-center justify-center rounded-md transition-colors ${
          SIZE_CLASSES[size]
        } ${
          active
            ? 'bg-accent-soft text-fg'
            : 'text-fg-muted hover:bg-accent-soft hover:text-fg'
        } disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <span className="inline-flex items-center justify-center shrink-0">{icon}</span>
        {typeof badge === 'number' || typeof badge === 'string' ? (
          <span
            data-testid={`${containerTestId}-badge`}
            className="absolute -top-1 -right-1 inline-flex min-w-[16px] h-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold leading-none text-accent-fg"
          >
            {badge}
          </span>
        ) : badge === true ? (
          <span
            data-testid={`${containerTestId}-badge`}
            className="absolute top-0 right-0 h-2 w-2 rounded-full bg-accent"
          />
        ) : null}
      </button>
    );
  }
);
