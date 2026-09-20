import React from 'react';

export interface TreeNodeProps {
  level: 'parent' | 'child';
  label: string;
  count?: number;              // 仅 parent 渲染角标；child 传入被忽略
  expanded?: boolean;          // parent：渲染 ▾ / ▸
  selected?: boolean;          // 仅 child 有选中底色
  icon?: React.ReactNode;
  onClick?: () => void;
  onToggle?: () => void;
  toggleTestId?: string;
  testId?: string;
  'data-testid'?: string;
  children?: React.ReactNode;  // parent 的子节点容器，自动加 2px 连接线与缩进
  childrenTestId?: string;
  title?: string;
  description?: string;
  action?: React.ReactNode;
  [key: `data-${string}`]: unknown;
}

export function TreeNode({
  level,
  label,
  count,
  expanded,
  selected = false,
  icon,
  onClick,
  onToggle,
  toggleTestId,
  testId,
  'data-testid': dataTestId,
  children,
  childrenTestId,
  title,
  description,
  action,
  ...rest
}: TreeNodeProps) {
  const resolvedTestId = dataTestId || testId;

  // Extract all data-* attributes to preserve semantic testing hooks
  const dataAttrs: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rest)) {
    if (key.startsWith('data-')) {
      dataAttrs[key] = val;
    }
  }

  if (level === 'parent') {
    return (
      <div className="space-y-0.5">
        <div className="flex items-center gap-0.5">
          {expanded !== undefined ? (
            <button
              type="button"
              data-testid={toggleTestId}
              aria-label={expanded ? `折叠「${label}」` : `展开「${label}」`}
              title={expanded ? '折叠' : '展开'}
              onClick={(e) => {
                e?.stopPropagation?.();
                onToggle?.();
              }}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-neutral-400 hover:bg-neutral-200/60 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200 transition-colors"
            >
              <span className="text-[10px] select-none" aria-hidden="true">
                {expanded ? '▾' : '▸'}
              </span>
            </button>
          ) : null}

          <button
            type="button"
            data-testid={resolvedTestId}
            onClick={onClick}
            title={title || label}
            aria-current={selected ? 'page' : undefined}
            data-selected={selected ? 'true' : undefined}
            className="group flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-bold text-neutral-900 dark:text-neutral-100 hover:bg-neutral-200/50 dark:hover:bg-neutral-800/60 transition-colors"
            {...dataAttrs}
          >
            {icon}
            <div className="min-w-0 flex-1">
              <div className="truncate">{label}</div>
              {description && (
                <div className="mt-0.5 truncate text-[11px] font-normal text-neutral-400 dark:text-neutral-500">
                  {description}
                </div>
              )}
            </div>
            {count != null && (
              <span className="shrink-0 rounded-full bg-neutral-200/70 px-1.5 py-0.2 text-[10px] font-medium text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
                {count}
              </span>
            )}
            {action && <span className="shrink-0">{action}</span>}
          </button>
        </div>

        {expanded !== false && children && (
          <div
            data-testid={childrenTestId}
            className="ml-[19px] pl-[11px] border-l-2 border-neutral-200 dark:border-neutral-800 space-y-0.5"
          >
            {children}
          </div>
        )}
      </div>
    );
  }

  // Child node
  const childButtonClasses = selected
    ? 'group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-semibold text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-950/40 transition-all'
    : 'group flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-normal text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200/40 hover:text-neutral-900 dark:hover:bg-neutral-800/40 dark:hover:text-neutral-200 transition-all';

  return (
    <div>
      <button
        type="button"
        data-testid={resolvedTestId}
        onClick={onClick}
        title={title || label}
        aria-current={selected ? 'page' : undefined}
        data-selected={selected ? 'true' : undefined}
        className={childButtonClasses}
        {...dataAttrs}
      >
        {icon}
        <span className="truncate min-w-0 flex-1">{label}</span>
        {action && <span className="shrink-0">{action}</span>}
      </button>
    </div>
  );
}
