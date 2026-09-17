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
          'inline-flex items-center gap-1 rounded-lg border border-neutral-200 px-2.5 py-1.5 text-xs font-medium text-neutral-600 transition hover:border-red-300 hover:bg-red-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300 dark:hover:border-red-900 dark:hover:bg-red-950/40 dark:hover:text-red-300'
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
      className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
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
        className="rounded bg-red-600 px-2 py-0.5 font-medium text-white transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {pending ? pendingLabel : confirmLabel}
      </button>
      <button
        type="button"
        data-testid={`${testId}-cancel-btn`}
        disabled={pending}
        onClick={() => setConfirming(false)}
        className="rounded px-2 py-0.5 text-red-700 transition hover:bg-red-100 disabled:opacity-60 dark:text-red-300 dark:hover:bg-red-900/40"
      >
        取消
      </button>
    </div>
  );
}
