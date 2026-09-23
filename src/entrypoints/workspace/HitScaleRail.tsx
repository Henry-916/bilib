import React, { useState } from 'react';
import { formatTimestamp } from '@/core/transcript';

export interface HitScaleRailProps {
  citedRanges: Array<{ fromMs: number; toMs: number }>;
  totalDurationMs: number;
  activeHitIndex: number;
  onHitNav: (index: number) => void;
}

export function HitScaleRail({
  citedRanges,
  totalDurationMs,
  activeHitIndex,
  onHitNav,
}: HitScaleRailProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const positions = citedRanges.map((r) =>
    totalDurationMs > 0 ? Math.min(100, Math.max(0, (r.fromMs / totalDurationMs) * 100)) : 0,
  );

  return (
    <div
      data-testid="hit-scale-rail"
      className="absolute top-2.5 bottom-2.5 right-0 w-6 select-none"
    >
      <style>{`
        @keyframes tip-slide {
          from { opacity: 0; transform: translateX(8px); }
          to { opacity: 1; transform: none; }
        }
        .tip-slide {
          animation: tip-slide .2s cubic-bezier(.2,.8,.2,1) both;
        }
        @media (prefers-reduced-motion: reduce) {
          .tip-slide {
            animation: none !important;
          }
        }
      `}</style>

      {/* Track */}
      <span
        aria-hidden="true"
        className="absolute top-0 bottom-0 right-2 w-2 rounded-[4px] bg-[rgb(var(--vsub-accent-rgb)/0.07)] pointer-events-none"
      />

      {/* Markers */}
      {citedRanges.map((range, i) => {
        const posPct = positions[i] ?? 0;
        // Hit zone: 24px wide, reaching up to ±2% of rail height but never past
        // the midpoint to a neighbouring marker, ensuring zones never overlap.
        const top =
          i > 0
            ? Math.max(((positions[i - 1] ?? 0) + posPct) / 2, posPct - 2)
            : Math.max(0, posPct - 2);
        const bottom =
          i < positions.length - 1
            ? Math.min((posPct + (positions[i + 1] ?? 100)) / 2, posPct + 2)
            : Math.min(100, posPct + 2);
        const height = Math.max(0.001, bottom - top);
        const center = Math.min(100, Math.max(0, ((posPct - top) / height) * 100));

        const on = i === activeHitIndex;
        const hov = hoverIndex === i;
        const fill = on || hov ? 'var(--vsub-accent)' : 'rgb(var(--vsub-accent-rgb) / 0.4)';

        const ease = 'cubic-bezier(.34,1.56,.64,1)';
        const markerStyle: React.CSSProperties = {
          position: 'absolute',
          right: '8px',
          width: hov ? '26px' : '8px',
          height: hov ? '10px' : '8px',
          top: hov ? `calc(${center}% - 5px)` : `calc(${center}% - 4px)`,
          borderRadius: '1px',
          clipPath: `polygon(${hov ? '6px 50%' : '0 50%'}, 0 0, 100% 0, 100% 100%, 0 100%)`,
          backgroundColor: fill,
          transition: `width .24s ${ease}, height .24s ${ease}, top .24s ${ease}, clip-path .24s ${ease}, background-color .15s ease`,
        };

        const timeText = formatTimestamp(range.fromMs);

        return (
          <button
            key={i}
            type="button"
            data-testid={`hit-scale-marker-${i}`}
            aria-label={`第 ${i + 1} 处引用 · ${timeText}`}
            onClick={() => onHitNav(i)}
            onMouseEnter={() => setHoverIndex(i)}
            onMouseLeave={() => setHoverIndex(null)}
            onFocus={() => setHoverIndex(i)}
            onBlur={() => setHoverIndex(null)}
            className="absolute right-0 w-6 p-0 border-0 bg-transparent cursor-pointer"
            style={{
              top: `${top}%`,
              height: `${height}%`,
            }}
          >
            <span style={markerStyle} aria-hidden="true" />
          </button>
        );
      })}

      {/* Tooltip on hover */}
      {hoverIndex !== null && citedRanges[hoverIndex] && (
        <span
          data-testid="hit-scale-tooltip"
          className="tip-slide font-mono"
          style={{
            position: 'absolute',
            right: '38px',
            top: `calc(${positions[hoverIndex]}% - 9px)`,
            whiteSpace: 'nowrap',
            padding: '3px 8px',
            borderRadius: '3px',
            background: 'var(--vsub-popover)',
            border: '1px solid rgb(var(--vsub-accent-rgb) / 0.22)',
            fontSize: '10px',
            color: 'var(--vsub-accent-text)',
            boxShadow: 'var(--vsub-shadow-pop)',
            pointerEvents: 'none',
            zIndex: 10,
          }}
        >
          ✦ {formatTimestamp(citedRanges[hoverIndex]!.fromMs)}
          {hoverIndex === activeHitIndex ? ' · 当前' : ' · 点击跳转'}
        </span>
      )}
    </div>
  );
}
