import React from 'react';

/**
 * The Bilib TV, animated for "the model is working": its two subtitle lines
 * type out, a copper cursor blinks, the screen clears, the antenna twitches.
 * Same drawing as BrandMark; the motion lives in tailwind.css (tv-*), and a
 * reduced-motion preference shows it still with both lines on screen.
 */
export function ThinkingTV({ className = 'h-[18px] w-[18px]' }: { className?: string }) {
  return (
    <svg
      viewBox="16 18 96 88"
      className={`shrink-0 text-accent ${className}`}
      aria-hidden="true"
      data-testid="thinking-tv"
    >
      <path
        className="tv-antenna"
        d="M44 22 L56 36 M84 22 L72 36"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinecap="round"
      />
      <rect x="20" y="36" width="88" height="66" rx="14" fill="none" stroke="currentColor" strokeWidth="8" />
      <rect className="tv-line-1" x="36" y="59" width="56" height="10" rx="5" fill="var(--vsub-fg)" />
      <rect className="tv-line-2" x="36" y="75" width="36" height="10" rx="5" fill="var(--vsub-fg)" />
      <rect className="tv-cursor" x="78" y="75" width="14" height="10" rx="5" fill="currentColor" />
    </svg>
  );
}
