import React from 'react';

export interface PlateCardProps {
  label?: string;          // 居中小标签，如 CITED PASSAGE
  children: React.ReactNode;
  footer?: React.ReactNode; // 分隔线下方，如跳转按钮
  testId?: string;
  'data-testid'?: string;
}

export function PlateCard({
  label = 'Cited Passage',
  children,
  footer,
  testId,
  'data-testid': dataTestId,
}: PlateCardProps) {
  const containerTestId = dataTestId || testId || 'plate-card';

  return (
    <div
      data-testid={containerTestId}
      className="relative rounded-lg border border-[var(--vsub-border-strong)] bg-[var(--vsub-raised)] p-[16px_15px_14px] shadow-plate"
    >
      {/* 四角 8x8 装饰线 */}
      <span
        aria-hidden="true"
        style={{ borderTop: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)', borderLeft: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)' }}
        className="pointer-events-none absolute left-[6px] top-[6px] h-2 w-2"
      />
      <span
        aria-hidden="true"
        style={{ borderTop: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)', borderRight: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)' }}
        className="pointer-events-none absolute right-[6px] top-[6px] h-2 w-2"
      />
      <span
        aria-hidden="true"
        style={{ borderBottom: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)', borderLeft: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)' }}
        className="pointer-events-none absolute bottom-[6px] left-[6px] h-2 w-2"
      />
      <span
        aria-hidden="true"
        style={{ borderBottom: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)', borderRight: '1px solid rgb(var(--vsub-accent-rgb) / 0.4)' }}
        className="pointer-events-none absolute bottom-[6px] right-[6px] h-2 w-2"
      />

      {label ? (
        <div
          data-testid={`${containerTestId}-label`}
          className="text-center font-serif text-[10px] uppercase tracking-[0.22em] text-accent-label"
        >
          {label}
        </div>
      ) : null}

      <div data-testid={`${containerTestId}-content`}>
        {children}
      </div>

      {footer ? (
        <>
          <div
            aria-hidden="true"
            className="mx-auto mt-3 h-[1px] w-9 bg-[rgb(var(--vsub-accent-rgb)/0.3)]"
          />
          <div data-testid={`${containerTestId}-footer`} className="mt-2.5 text-center">
            {footer}
          </div>
        </>
      ) : null}
    </div>
  );
}
