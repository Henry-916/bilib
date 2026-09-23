import React, { useEffect, useRef, useState } from 'react';
import { ConfirmAction } from './ConfirmAction';
import { EditIcon, TrashIcon } from '@/entrypoints/sidepanel/icons';

export interface ProjectMenuProps {
  onRename: () => void;
  onEditDescription: () => void;
  onDelete: () => Promise<void> | void;
}

export function ProjectMenu({
  onRename,
  onEditDescription,
  onDelete,
}: ProjectMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div ref={menuRef} className="relative inline-block">
      <button
        type="button"
        data-testid="project-settings-menu-btn"
        aria-label="项目设置"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title="项目设置"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex h-[34px] w-[34px] items-center justify-center rounded border border-[rgb(var(--vsub-accent-rgb)/0.12)] bg-transparent text-fg-muted hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="3" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="13" cy="8" r="1.3" />
        </svg>
      </button>

      {isOpen && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-1.5 w-[168px] p-1 bg-popover border border-[rgb(var(--vsub-accent-rgb)/0.2)] rounded-[6px] shadow-pop z-20"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="edit-project-btn"
            onClick={() => {
              setIsOpen(false);
              onRename();
            }}
            className="flex items-center gap-2 w-full h-8 px-2.5 rounded border-0 bg-transparent text-fg-body text-[12.5px] hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer text-left font-sans"
          >
            <EditIcon className="h-3.5 w-3.5 shrink-0" />
            <span>重命名</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="edit-project-desc-btn"
            onClick={() => {
              setIsOpen(false);
              onEditDescription();
            }}
            className="flex items-center gap-2 w-full h-8 px-2.5 rounded border-0 bg-transparent text-fg-body text-[12.5px] hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer text-left font-sans"
          >
            <EditIcon className="h-3.5 w-3.5 shrink-0" />
            <span>编辑描述</span>
          </button>
          <div className="h-[1px] my-1 mx-1.5 bg-[rgb(var(--vsub-accent-rgb)/0.12)]" />
          <ConfirmAction
            testId="delete-project-btn"
            label="删除项目…"
            confirmLabel="确认删除"
            message="确定删除此项目？"
            onConfirm={async () => {
              setIsOpen(false);
              await onDelete();
            }}
            className="flex items-center gap-2 w-full h-8 px-2.5 rounded border-0 bg-transparent text-danger text-[12.5px] hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] transition-colors cursor-pointer text-left font-sans"
            icon={<TrashIcon className="h-3.5 w-3.5 shrink-0" />}
          />
        </div>
      )}
    </div>
  );
}
