import { useEffect, useState } from 'react';
import type { Conversation } from '@/core/messaging';
import type { useConversations } from './useConversations';
import { DownloadIcon, EditIcon, TrashIcon, XIcon } from './icons';

/**
 * The list of past conversations, and nothing else.
 *
 * It used to carry 导出 and 新建会话 in its header. Both were second copies:
 * every row already exports itself on hover, and the conversation bar that
 * opens this panel has 新建会话 right next to the button you pressed to get
 * here.
 *
 * Positioned by its caller — it renders as a card hanging under the
 * conversation bar rather than as a full-panel takeover, so the conversation
 * stays on screen behind it and a short list draws a short card. The backdrop
 * is transparent and covers the panel, which is what makes a click anywhere
 * else dismiss it; it also sits over the trigger, so clicking 历史会话 again
 * reads as a close.
 */
export function ConversationDrawer({
  isOpen,
  onClose,
  convs,
  onExportConversation,
}: {
  isOpen: boolean;
  onClose: () => void;
  convs: ReturnType<typeof useConversations>;
  onExportConversation?: (conv: Conversation) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  // A half-finished delete should not be waiting when the panel comes back.
  useEffect(() => {
    if (!isOpen) setConfirmingId(null);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <>
      <div className="fixed inset-0 z-30" onClick={onClose} aria-hidden="true" />
      <div
        className="absolute left-3 right-3 top-full z-40 mt-1 flex max-h-[55vh] flex-col overflow-hidden rounded-[6px] border border-subtle bg-popover shadow-pop"
        role="dialog"
        aria-label="历史会话"
        data-testid="conversation-history-panel"
      >
      <div className="flex items-center justify-between py-2 pl-3.5 pr-2">
        <div className="flex items-baseline gap-2">
          <span className="font-serif text-[14px] tracking-[0.02em] text-fg">历史会话</span>
          <span className="font-mono text-[11px] tabular-nums text-fg-subtle">
            {convs.conversations.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-[4px] p-1.5 text-fg-subtle transition hover:bg-accent-soft hover:text-fg"
          title="关闭"
          aria-label="关闭"
        >
          <XIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 pb-2 pt-0.5">
        {convs.conversations.length === 0 ? (
          <div className="py-6 text-center text-meta text-fg-subtle">暂无历史会话</div>
        ) : (
          convs.conversations.map((c) => {
            const isActive = c.id === convs.activeId;
            const isEditing = editingId === c.id;
            const isConfirmingDelete = confirmingId === c.id;

            return (
              <div
                key={c.id}
                /*
                 * A row is the same height whatever it is showing. Its resting
                 * content is two lines — a 16px title over a 14px timestamp —
                 * inside py-2, so 46px is what a row measures; pinning it here
                 * stops the list from twitching when a row flips to renaming or
                 * to the delete prompt, both of which are one line shorter.
                 */
                className={`group flex min-h-[46px] items-center justify-between gap-1.5 rounded-[4px] py-[7px] pl-2.5 pr-2 transition ${
                  isConfirmingDelete
                    ? 'bg-[rgb(var(--vsub-danger-rgb)/0.06)]'
                    : isActive
                      ? 'bg-accent-soft text-fg shadow-[inset_1px_0_0_0_var(--vsub-accent)] [html:not(.dark)_&]:bg-accent-soft-hover [html:not(.dark)_&]:shadow-[inset_2px_0_0_0_var(--vsub-accent)]'
                      : 'text-fg-body hover:bg-[rgb(var(--vsub-accent-rgb)/0.05)]'
                }`}
              >
                {isConfirmingDelete ? (
                  /*
                   * Asking in the row rather than through `window.confirm`,
                   * which is a browser-chrome dialog: it looks nothing like the
                   * panel and it blocks the whole extension page while it is up.
                   */
                  <div
                    role="alertdialog"
                    aria-label={`删除会话「${c.title}」`}
                    data-testid={`delete-confirm-${c.id}`}
                    className="flex min-w-0 flex-1 items-center gap-2 text-[12.5px]"
                  >
                    <span className="min-w-0 flex-1 truncate text-danger">
                      删除「{c.title}」？
                    </span>
                    <button
                      type="button"
                      data-testid={`delete-confirm-${c.id}-accept`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmingId(null);
                        void convs.remove(c.id);
                      }}
                      className="h-6 shrink-0 rounded-[4px] border border-[rgb(var(--vsub-danger-rgb)/0.4)] bg-[rgb(var(--vsub-danger-rgb)/0.1)] px-2 text-[11.5px] text-danger transition hover:bg-[rgb(var(--vsub-danger-rgb)/0.16)]"
                    >
                      删除
                    </button>
                    <button
                      type="button"
                      data-testid={`delete-confirm-${c.id}-cancel`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmingId(null);
                      }}
                      className="h-6 shrink-0 px-1.5 text-[11.5px] text-fg-muted transition hover:text-fg"
                    >
                      取消
                    </button>
                  </div>
                ) : isEditing ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <input
                      autoFocus
                      aria-label="会话标题"
                      className="min-w-0 flex-1 rounded-[4px] border border-[rgb(var(--vsub-accent-rgb)/0.6)] bg-surface px-2 py-1 text-[12.5px] text-fg outline-none ring-[3px] ring-[rgb(var(--vsub-accent-rgb)/0.12)]"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void convs.rename(c.id, titleDraft);
                          setEditingId(null);
                        } else if (e.key === 'Escape') {
                          setEditingId(null);
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="shrink-0 px-1 text-[12px] text-accent-text hover:underline"
                      onClick={() => {
                        void convs.rename(c.id, titleDraft);
                        setEditingId(null);
                      }}
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      className="shrink-0 text-[12px] text-fg-muted hover:underline"
                      onClick={() => setEditingId(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left"
                      onClick={() => {
                        convs.select(c.id);
                        onClose();
                      }}
                      title={c.title}
                    >
                      <div className="truncate font-serif text-[13px] tracking-[0.02em]">{c.title}</div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-fg-faint">
                        {formatConversationTime(c.updatedAt)}
                      </div>
                    </button>
                    <div className="flex items-center gap-px opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={(e) => {
                          e?.stopPropagation?.();
                          void onExportConversation?.(c);
                        }}
                        className="rounded-[4px] p-1.5 text-fg-subtle hover:text-fg focus:text-fg focus:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        title={`导出会话「${c.title}」`}
                        aria-label={`导出会话「${c.title}」`}
                        data-testid={`export-conversation-${c.id}`}
                      >
                        <DownloadIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingId(c.id);
                          setTitleDraft(c.title);
                        }}
                        className="rounded-[4px] p-1.5 text-fg-subtle hover:text-fg focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        title="重命名"
                        aria-label={`重命名会话「${c.title}」`}
                      >
                        <EditIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmingId(c.id);
                        }}
                        className="rounded-[4px] p-1.5 text-fg-subtle hover:text-danger focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        title="删除会话"
                        aria-label={`删除会话「${c.title}」`}
                        data-testid={`delete-conversation-${c.id}`}
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
      </div>
    </>
  );
}


/**
 * 今天 14:32 / 昨天 22:18 / 9月20日 09:12 / 2025年12月3日.
 */
export function formatConversationTime(at: number, now: Date = new Date()): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  if (at >= startOfToday && at < startOfToday + dayMs) return `今天 ${time}`;
  if (at >= startOfToday - dayMs && at < startOfToday) return `昨天 ${time}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}
