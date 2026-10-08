import React from 'react';

/**
 * The Bilib mark — the Bilibili TV with two subtitle lines — drawn from
 * scripts/icon.svg without its dark tile, so it sits on any surface. The frame
 * follows `currentColor` (the accent by default); the subtitle bars use the
 * body text colour so the mark reads in both themes.
 */
export function BrandMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="16 18 96 88"
      className={`shrink-0 text-accent ${className}`}
      aria-hidden="true"
      data-testid="brand-mark"
    >
      <path d="M44 22 L56 36 M84 22 L72 36" stroke="currentColor" strokeWidth="8" strokeLinecap="round" />
      <rect x="20" y="36" width="88" height="66" rx="14" fill="none" stroke="currentColor" strokeWidth="8" />
      <rect x="36" y="59" width="56" height="10" rx="5" fill="var(--vsub-fg)" />
      <rect x="36" y="75" width="36" height="10" rx="5" fill="var(--vsub-fg)" />
      <rect x="78" y="75" width="14" height="10" rx="5" fill="currentColor" />
    </svg>
  );
}
