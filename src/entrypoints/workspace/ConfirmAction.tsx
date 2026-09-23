import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Two-step destructive action rendered inline. The first click only reveals
 * the confirmation prompt, so a destructive request is never sent without an
 * explicit second click. An in-page prompt is used instead of
 * `window.confirm`, which would block the whole extension page.
 */
export function ConfirmAction({
  testId,
  label,
  icon,
  message,
  confirmLabel = '确认删除',
  pendingLabel = '处理中…',
  disabled = false,
  onConfirm,
  className,
}: {
  testId: string;
  label: string;
  icon?: ReactNode;
  message: string;
  confirmLabel?: string;
  pendingLabel?: string;
  disabled?: boolean;
  onConfirm: () => Promise<void> | void;
  className?: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (!confirming) {
    return (
      <button
        type="button"
        data-testid={testId}
        disabled={disabled}
        onClick={() => setConfirming(true)}
        className={
          className ??
          'inline-flex items-center gap-1 rounded border border-[rgb(var(--vsub-accent-rgb)/0.2)] bg-transparent px-2.5 py-1 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] hover:text-danger hover:border-[rgb(var(--vsub-danger-rgb)/0.3)] transition-colors disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer'
        }
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div
      role="alertdialog"
      data-testid={`${testId}-confirm`}
      className="flex flex-wrap items-center gap-2 rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] px-2.5 py-1 text-xs text-danger"
    >
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        data-testid={`${testId}-confirm-btn`}
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            await onConfirm();
          } finally {
            if (mountedRef.current) {
              setPending(false);
              setConfirming(false);
            }
          }
        }}
        className="rounded border border-[rgb(var(--vsub-danger-rgb)/0.4)] bg-[rgb(var(--vsub-danger-rgb)/0.1)] px-2.5 py-0.5 text-xs font-medium text-danger transition hover:bg-[rgb(var(--vsub-danger-rgb)/0.2)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
      >
        {pending ? pendingLabel : confirmLabel}
      </button>
      <button
        type="button"
        data-testid={`${testId}-cancel-btn`}
        disabled={pending}
        onClick={() => setConfirming(false)}
        className="rounded px-2 py-0.5 text-xs text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors disabled:opacity-50 cursor-pointer bg-transparent border-0"
      >
        取消
      </button>
    </div>
  );
}
