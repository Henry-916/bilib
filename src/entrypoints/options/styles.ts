/** Shared Tailwind class strings for the options page controls. */
export const inputClass =
  'w-full rounded-[4px] border border-input bg-surface px-2.5 py-[7px] text-[13px] text-fg placeholder:text-fg-faint transition focus:outline-none focus:border-[rgb(var(--vsub-accent-rgb)/0.6)] focus:ring-[3px] focus:ring-[rgb(var(--vsub-accent-rgb)/0.12)]';

export const monoInputClass = `${inputClass} font-mono text-[12.5px]`;

export const buttonClass =
  'rounded-[4px] border border-accent-soft bg-transparent px-3 py-[6px] text-[12.5px] text-fg-body hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-40 transition';

export const primaryButtonClass =
  'h-8 rounded-[4px] bg-accent px-4 text-[13px] font-medium text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40 transition';

export const dangerButtonClass =
  'rounded-[4px] border border-[rgb(var(--vsub-danger-rgb)/0.4)] bg-transparent px-3 py-[6px] text-[12.5px] text-danger hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] disabled:cursor-not-allowed disabled:opacity-40 transition';

export const dangerLinkClass = 'text-[12.5px] text-danger hover:underline';

export const linkButtonClass = 'text-[12px] text-accent-text hover:underline';

export const cardClass = 'rounded-[6px] border border-subtle p-4 sm:px-[18px]';

/**
 * @deprecated Replaced by cardClass; preserved during Phase 1 transition so
 * untouched Options.tsx continues compiling until Phase 2 rewrite.
 */
export const panelCardClass = cardClass;
