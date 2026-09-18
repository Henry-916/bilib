import { useState } from 'react';
import type { Conversation } from '@/core/messaging';
import type { useConversations } from './useConversations';
import { DownloadIcon, EditIcon, HistoryIcon, PlusIcon, TrashIcon, XIcon } from './icons';

export function ConversationDrawer({
  isOpen,
  onClose,
  convs,
  canExportActive,
  onExportActive,
  onExportConversation,
}: {
  isOpen: boolean;
  onClose: () => void;
  convs: ReturnType<typeof useConversations>;
  canExportActive?: boolean;
  onExportActive?: () => void;
  onExportConversation?: (conv: Conversation) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  if (!isOpen) return null;

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-white/95 backdrop-blur-sm dark:bg-neutral-900/95">
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-3 py-2.5 dark:border-neutral-800">
        <div className="flex items-center gap-1.5 text-xs font-semibold">
          <HistoryIcon className="w-4 h-4 text-neutral-500" />
          <span>历史会话</span>
          <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-normal text-neutral-500 dark:bg-neutral-800">
            {convs.conversations.length}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!canExportActive}
            onClick={onExportActive}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-neutral-600 transition hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-30 dark:text-neutral-300 dark:hover:bg-neutral-800"
            title="导出会话记录 (Markdown)"
            aria-label="导出会话记录 (Markdown)"
          >
            <DownloadIcon className="w-3.5 h-3.5" />
            <span>导出</span>
          </button>
          <button
            type="button"
            onClick={async () => {
              setCreateError(null);
              try {
                await convs.create();
              } catch (error) {
                // `create` rejects on a page with no detected video. Without
                // this the drawer just stays open and says nothing.
                setCreateError(error instanceof Error ? error.message : String(error));
                return;
              }
              onClose();
            }}
            className="inline-flex items-center gap-1 rounded bg-blue-50 px-2 py-1 text-xs font-medium text-blue-600 transition hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
          >
            <PlusIcon className="w-3 h-3" />
            <span>新建会话</span>
          </button>
          <button
            onClick={onClose}
            className="rounded p-1 text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
            title="关闭"
          >
            <XIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {createError && (
        <div
          role="alert"
          className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          {createError}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {convs.conversations.length === 0 ? (
          <div className="py-8 text-center text-xs text-neutral-400">暂无历史会话</div>
        ) : (
          convs.conversations.map((c) => {
            const isActive = c.id === convs.activeId;
            const isEditing = editingId === c.id;

            return (
              <div
                key={c.id}
                className={`group flex items-center justify-between rounded-lg px-2.5 py-2 text-xs transition ${
                  isActive
                    ? 'bg-blue-50 font-medium text-blue-900 dark:bg-blue-950/50 dark:text-blue-200'
                    : 'text-neutral-700 hover:bg-neutral-100/80 dark:text-neutral-300 dark:hover:bg-neutral-800/60'
                }`}
              >
                {isEditing ? (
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
                        onClick={(e) => {
                          e.stopPropagation();
                          if (window.confirm(`确定删除会话 "${c.title}" 吗？`)) {
                            void convs.remove(c.id);
                          }
                        }}
                        className="rounded p-1 text-neutral-400 hover:text-red-600 dark:hover:text-red-400"
                        title="删除会话"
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
  );
}

