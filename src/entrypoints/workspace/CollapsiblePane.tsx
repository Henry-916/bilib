import React, { useEffect, useState } from 'react';
import { SIDEBAR_TOGGLE_CLASS } from './icons';

/** Width of a folded rail: its 16px inset plus the 32px toggle. */
export const COLLAPSED_WIDTH = 48;
/** Keep in step with the `duration-[280ms]` width transition below. */
export const PANE_ANIMATION_MS = 280;

/**
 * A side rail that folds to just its toggle. The width eases between the two
 * states while the panel fades, and the toggle is one element pinned 16px from
 * the window edge, so it never moves. The panel keeps its full width while it
 * folds — the rail clips it like a curtain instead of reflowing its text — and
 * unmounts once the fold has finished.
 */
export function CollapsiblePane({
  side,
  collapsed,
  expandedWidth,
  onToggle,
  icon,
  expandLabel,
  collapseLabel,
  toggleTestId,
  testId,
  collapsedTestId,
  children,
}: {
  side: 'left' | 'right';
  collapsed: boolean;
  expandedWidth: number;
  onToggle: () => void;
  icon: React.ReactNode;
  expandLabel: string;
  collapseLabel: string;
  toggleTestId: string;
  testId: string;
  collapsedTestId?: string;
  children: React.ReactNode;
}) {
  // `mounted` outlives `collapsed` by one animation so the fold is visible;
  // `shown` lags a tick behind a reopen so the panel can fade back in.
  const [mounted, setMounted] = useState(!collapsed);
  const [shown, setShown] = useState(!collapsed);

  useEffect(() => {
    if (collapsed) {
      setShown(false);
      const timer = setTimeout(() => setMounted(false), PANE_ANIMATION_MS);
      return () => clearTimeout(timer);
    }
    setMounted(true);
    const timer = setTimeout(() => setShown(true), 16);
    return () => clearTimeout(timer);
  }, [collapsed]);

  const edge = side === 'left' ? 'left-0' : 'right-0';
  const toggleEdge = side === 'left' ? 'left-4' : 'right-4';
  const label = collapsed ? expandLabel : collapseLabel;

  return (
    <div
      data-testid={collapsed && collapsedTestId ? collapsedTestId : testId}
      data-collapsed={collapsed ? 'true' : undefined}
      className="relative h-full shrink-0 overflow-hidden transition-[width] duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
      style={{ width: collapsed ? COLLAPSED_WIDTH : expandedWidth }}
    >
      {mounted && (
        <div
          aria-hidden={collapsed || undefined}
          className={`absolute inset-y-0 ${edge} transition-opacity duration-200 ease-out motion-reduce:transition-none ${
            shown && !collapsed ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
          style={{ width: expandedWidth }}
        >
          {children}
        </div>
      )}
      <button
        type="button"
        data-testid={toggleTestId}
        aria-label={label}
        title={label}
        aria-expanded={!collapsed}
        onClick={onToggle}
        className={`absolute top-[18px] z-10 ${toggleEdge} ${SIDEBAR_TOGGLE_CLASS}`}
      >
        {icon}
      </button>
    </div>
  );
}
