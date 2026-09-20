import { useEffect, useState } from 'react';
import type { Conversation } from '@/core/messaging';
import type { useConversations } from './useConversations';
import { DownloadIcon, EditIcon, HistoryIcon, TrashIcon, XIcon } from './icons';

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
        className="absolute left-0 right-0 top-full z-40 mt-1 flex max-h-[55vh] flex-col overflow-hidden rounded-xl border border-subtle bg-panel shadow-lg"
        role="dialog"
        aria-label="历史会话"
        data-testid="conversation-history-panel"
      >
      <div className="flex items-center justify-between border-b border-subtle px-3 py-2">
        <div className="flex items-center gap-1.5 text-meta font-semibold text-fg">
          <HistoryIcon className="w-3.5 h-3.5 text-fg-subtle" />
          <span>历史会话</span>
          <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-normal tabular-nums text-accent-text">
            {convs.conversations.length}
          </span>
        </div>
        <button
          onClick={onClose}
          className="rounded-md p-1 text-fg-subtle transition hover:bg-surface-hover hover:text-fg"
          title="关闭"
          aria-label="关闭"
        >
          <XIcon className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5 space-y-0.5">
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
                className={`group flex min-h-[46px] items-center justify-between rounded-lg px-2.5 py-2 text-xs transition ${
                  isActive
                    ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-200'
                    : 'text-neutral-700 hover:bg-neutral-100/80 dark:text-neutral-300 dark:hover:bg-neutral-800/60'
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
                    className="flex flex-1 items-center gap-2 text-meta"
                  >
                    <span className="min-w-0 flex-1 truncate text-red-700 dark:text-red-300">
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
                      className="shrink-0 rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white transition hover:bg-red-700"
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
                      className="shrink-0 rounded-md px-2 py-0.5 text-[11px] text-fg-muted transition hover:bg-surface-hover hover:text-fg"
                    >
                      取消
                    </button>
                  </div>
                ) : isEditing ? (
                  <div className="flex flex-1 items-center gap-1.5">
                    <input
                      autoFocus
                      className="flex-1 rounded border border-blue-400 bg-white px-2 py-0.5 text-xs text-neutral-900 outline-none dark:bg-neutral-800 dark:text-neutral-100"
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
                      className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                      onClick={() => {
                        void convs.rename(c.id, titleDraft);
                        setEditingId(null);
                      }}
                    >
                      保存
                    </button>
                    <button
                      className="text-xs text-neutral-400 hover:underline"
                      onClick={() => setEditingId(null)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      className="flex-1 truncate text-left"
                      onClick={() => {
                        convs.select(c.id);
                        onClose();
                      }}
                      title={c.title}
                    >
                      <div className="truncate">{c.title}</div>
                      <div className="text-[10px] text-neutral-400 font-normal">
                        {new Date(c.updatedAt).toLocaleString()}
                      </div>
                    </button>
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity">
                      <button
                        type="button"
                        onClick={(e) => {
                          e?.stopPropagation?.();
                          void onExportConversation?.(c);
                        }}
                        className="rounded p-1 text-neutral-400 hover:text-neutral-700 focus:text-neutral-700 focus:opacity-100 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 dark:hover:text-neutral-200 dark:focus:text-neutral-200"
                        title={`导出会话「${c.title}」`}
                        aria-label={`导出会话「${c.title}」`}
                        data-testid={`export-conversation-${c.id}`}
                      >
                        <DownloadIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingId(c.id);
                          setTitleDraft(c.title);
                        }}
                        className="rounded p-1 text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200"
                        title="重命名"
                      >
                        <EditIcon className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmingId(c.id);
                        }}
                        className="rounded p-1 text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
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

