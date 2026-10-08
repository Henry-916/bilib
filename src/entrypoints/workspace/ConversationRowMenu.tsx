import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ConfirmAction } from './ConfirmAction';
import { EditIcon, TrashIcon } from '@/entrypoints/sidepanel/icons';

/** Room the menu needs below the trigger before it opens upward instead. */
const MENU_ROOM = 96;

/** Rough width of the menu, used only to keep it on screen at the window's right edge. */
const MENU_WIDTH_GUESS = 112;

/** Where the menu's corner goes: off the ⋯'s lower-right corner, or its upper-right near the window's foot. */
type MenuPosition = { top?: number; bottom?: number; left: number };

/**
 * The ⋯ on a conversation row in the left nav: 重命名 / 删除. It sits over the
 * row's right end, showing on hover, on keyboard focus, for the open
 * conversation, and while its menu is open.
 *
 * The menu is portaled to <body> and placed from the trigger's screen rect.
 * Rendered inside the nav it would be clipped by the project list's scroll box
 * (and, under any transformed ancestor, `position: fixed` stops meaning the
 * viewport) — it vanished and pushed scrollbars out of the list instead.
 */
export function ConversationRowMenu({
  conversationId,
  title,
  alwaysVisible,
  onRename,
  onDelete,
}: {
  conversationId: string;
  title: string;
  alwaysVisible: boolean;
  onRename: () => void;
  onDelete: () => Promise<void> | void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isOpen) {
      setPosition(null);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect?.();
    if (!rect) return;
    const viewHeight = typeof window !== 'undefined' ? window.innerHeight : Infinity;
    const viewWidth = typeof window !== 'undefined' ? window.innerWidth : 0;
    // Hangs off the ⋯'s lower-right corner and opens rightward, past the row
    // instead of over its title; pulled back only if the window is too narrow.
    const left = Math.max(8, Math.min(rect.right - 4, viewWidth - MENU_WIDTH_GUESS - 8));
    setPosition(
      viewHeight - rect.bottom < MENU_ROOM
        ? { bottom: viewHeight - rect.top + 4, left }
        : { top: rect.bottom + 4, left },
    );
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const close = () => setIsOpen(false);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      close();
    };
    // The menu is pinned to where the trigger was; if the nav scrolls or the
    // window resizes, close it rather than leave it floating off its row.
    const handleScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      close();
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener?.('scroll', handleScroll, true);
    window.addEventListener?.('resize', close);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener?.('scroll', handleScroll, true);
      window.removeEventListener?.('resize', close);
    };
  }, [isOpen]);

  const shown = alwaysVisible || isOpen;

  return (
    <div
      ref={rootRef}
      className={`absolute inset-y-0 right-1 flex items-center transition-opacity ${
        shown ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
      }`}
    >
      <button
        ref={triggerRef}
        type="button"
        data-testid={`conversation-menu-btn-${conversationId}`}
        aria-label={`「${title}」的更多操作`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title="更多操作"
        onClick={(e) => {
          e?.stopPropagation?.();
          setIsOpen((prev) => !prev);
        }}
        className="flex h-6 w-6 items-center justify-center rounded border-0 bg-transparent text-fg-subtle hover:bg-[rgb(var(--vsub-accent-rgb)/0.12)] hover:text-fg transition-colors cursor-pointer"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <circle cx="3" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="13" cy="8" r="1.3" />
        </svg>
      </button>

      {isOpen && renderMenu(
        <div
          ref={menuRef}
          role="menu"
          className={`${position ? 'fixed' : 'absolute left-full top-full -ml-1 mt-1'} z-50 w-max min-w-[96px] p-[3px] bg-popover border border-[rgb(var(--vsub-accent-rgb)/0.2)] rounded-[5px] shadow-pop`}
          style={position ?? undefined}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="rename-conversation-btn"
            onClick={() => {
              setIsOpen(false);
              onRename();
            }}
            className="flex items-center gap-1.5 w-full h-7 px-2 rounded-[3px] border-0 bg-transparent text-fg-body text-[12px] hover:bg-[rgb(var(--vsub-accent-rgb)/0.08)] hover:text-fg transition-colors cursor-pointer text-left font-sans"
          >
            <EditIcon className="h-3 w-3 shrink-0" />
            <span>重命名</span>
          </button>
          <div className="h-[1px] my-[3px] mx-1 bg-[rgb(var(--vsub-accent-rgb)/0.12)]" />
          <ConfirmAction
            testId="delete-conversation-btn"
            label="删除"
            confirmLabel="确认删除"
            message="连同消息一起删除？"
            onConfirm={async () => {
              setIsOpen(false);
              await onDelete();
            }}
            className="flex items-center gap-1.5 w-full h-7 px-2 rounded-[3px] border-0 bg-transparent text-danger text-[12px] hover:bg-[rgb(var(--vsub-danger-rgb)/0.08)] transition-colors cursor-pointer text-left font-sans"
            icon={<TrashIcon className="h-3 w-3 shrink-0" />}
          />
        </div>,
        position,
      )}
    </div>
  );
}

/**
 * Once the trigger has been measured, the menu goes to <body>, out of every
 * nav container. Before that (and wherever there is no real DOM, as in tests)
 * it stays inline under the trigger.
 */
function renderMenu(menu: React.ReactElement, position: MenuPosition | null) {
  if (position && typeof document !== 'undefined' && document.body) {
    return createPortal(menu, document.body);
  }
  return menu;
}

/**
 * In-place rename for a nav row: Enter or leaving the field saves, Escape
 * cancels, an unchanged or empty name just closes it.
 */
export function ConversationRenameField({
  initialTitle,
  onSubmit,
  onCancel,
  className = '',
}: {
  initialTitle: string;
  onSubmit: (title: string) => Promise<boolean>;
  onCancel: () => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const doneRef = useRef(false);

  const commit = async () => {
    if (doneRef.current || saving) return;
    const next = draft.trim();
    if (!next || next === initialTitle) {
      doneRef.current = true;
      onCancel();
      return;
    }
    setSaving(true);
    const ok = await onSubmit(next);
    setSaving(false);
    if (ok) doneRef.current = true;
  };

  return (
    <form
      data-testid="rename-conversation-form"
      className={`flex items-center ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        void commit();
      }}
    >
      <input
        type="text"
        name="conversation-title"
        data-testid="rename-conversation-input"
        aria-label="会话名称"
        value={draft}
        disabled={saving}
        autoFocus
        onFocus={(e) => e.currentTarget.select?.()}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            doneRef.current = true;
            onCancel();
          }
        }}
        onBlur={() => void commit()}
        className="h-7 min-w-0 flex-1 rounded border border-[rgb(var(--vsub-accent-rgb)/0.4)] bg-surface px-2 font-serif text-[13px] text-fg outline-none focus:border-accent"
      />
    </form>
  );
}
