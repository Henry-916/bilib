import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Conversation } from '@/core/messaging';
import { useChat } from '@/entrypoints/sidepanel/useChat';
import { AlertCircleIcon, RefreshIcon } from './icons';

export interface WorkspaceConversationChatProps {
  conversation: Conversation;
}

export function WorkspaceConversationChat({ conversation }: WorkspaceConversationChatProps) {
  // Never pass a tabId - pure no-video workspace chat
  const chat = useChat(conversation.id, null);
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  const isScoped = Array.isArray(conversation.projectIds) && conversation.projectIds.length > 0;
  const isRestorationActive = chat.restoring || Boolean(chat.restorationError);
  const isInputDisabled = !isScoped || chat.streaming || isRestorationActive;
  const isSendDisabled = !isScoped || !draft.trim() || isRestorationActive;

  // Auto-scroll to bottom on new entries
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.entries]);

  const handleSend = () => {
    const text = draft.trim();
    if (!text || isInputDisabled || isSendDisabled) return;
    chat.send(null, text);
    setDraft('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div
      className="flex h-[520px] flex-col overflow-hidden rounded-xl border border-neutral-200/80 bg-neutral-50/30 dark:border-neutral-800 dark:bg-neutral-900/40"
      data-testid="workspace-chat-container"
    >
      {/* Chat Messages List */}
      <div
        className="flex-1 space-y-3 overflow-y-auto p-4"
        data-testid="workspace-chat-messages"
      >
        {/* Distinct recovery state on history restoration failure */}
        {chat.restorationError ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
            data-testid="chat-restoration-error"
          >
            <div className="flex min-w-0 items-center gap-2">
              <AlertCircleIcon className="h-4 w-4 shrink-0 text-red-500" />
              <span className="truncate">{chat.restorationError}</span>
            </div>
            {chat.reload && (
              <button
                type="button"
                data-testid="chat-reload-btn"
                onClick={() => chat.reload?.()}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 shadow-xs transition hover:bg-red-100 hover:text-red-900 dark:border-red-800 dark:bg-red-900/40 dark:text-red-200 dark:hover:bg-red-900/60"
                aria-label="重试加载历史"
                title="重新加载会话历史"
              >
                <RefreshIcon className="h-3 w-3" />
                <span>重试</span>
              </button>
            )}
          </div>
        ) : chat.restoring ? (
          <div className="py-6 text-center text-xs text-neutral-400 dark:text-neutral-500">
            正在加载会话记录…
          </div>
        ) : null}

        {!chat.restoring && !chat.restorationError && chat.entries.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center py-10 text-center">
            <p className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
              {isScoped
                ? '可以向关联的项目知识库提问，开始对话。'
                : '请先为当前会话指定知识库项目。'}
            </p>
            <p className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
              {isScoped ? '输入问题并按回车发送' : '点击上方「编辑知识范围」添加项目'}
            </p>
          </div>
        )}

        {chat.entries.map((entry, index) => {
          if (entry.role === 'user') {
            return (
              <div
                key={index}
                className="flex justify-end"
                data-testid="user-message-bubble"
              >
                <div className="max-w-[85%] rounded-2xl rounded-br-xs bg-blue-600 px-3.5 py-2 text-left text-xs leading-relaxed text-white shadow-xs break-words">
                  {entry.text}
                </div>
              </div>
            );
          }

          // Assistant entry
          const isPending = entry.pending && !entry.text;
          return (
            <div
              key={index}
              className="flex justify-start"
              data-testid="assistant-message-bubble"
            >
              <div className="max-w-[90%] rounded-2xl rounded-bl-xs border border-neutral-200/80 bg-white px-3.5 py-2 text-left text-xs leading-relaxed text-neutral-800 shadow-xs break-words dark:border-neutral-700/60 dark:bg-neutral-800 dark:text-neutral-100">
                {isPending ? (
                  <span className="inline-flex items-center gap-1.5 text-neutral-400 dark:text-neutral-500">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-blue-500" />
                    <span>正在思考…</span>
                  </span>
                ) : (
                  <div className="whitespace-pre-wrap">{entry.text}</div>
                )}
              </div>
            </div>
          );
        })}

        {/* Regular stream/model errors (suppressed when restorationError is active) */}
        {chat.error && !chat.restorationError && (
          <div
            role="alert"
            className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
            data-testid="chat-error-alert"
          >
            <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-500" />
            <span className="break-words">{chat.error}</span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Scope Validation Notice if not scoped */}
      {!isScoped && (
        <div
          data-testid="chat-scope-prompt"
          className="border-t border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          当前会话尚未关联知识库项目，请先在上方点击「编辑知识范围」选择至少一个项目以开始对话。
        </div>
      )}

      {/* Input Area */}
      <div className="border-t border-neutral-200/80 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900">
        <div className="rounded-xl border border-neutral-200 bg-neutral-50/90 p-2 transition focus-within:border-blue-500 focus-within:bg-white focus-within:ring-1 focus-within:ring-blue-500/20 dark:border-neutral-700/60 dark:bg-neutral-800/60 dark:focus-within:border-blue-400 dark:focus-within:bg-neutral-800">
          <textarea
            data-testid="workspace-chat-textarea"
            className="w-full resize-none bg-transparent text-xs leading-relaxed text-neutral-900 placeholder:text-neutral-400 outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:text-neutral-100 dark:placeholder:text-neutral-500"
            rows={2}
            value={draft}
            placeholder={
              !isScoped
                ? '请先关联知识库项目以开启对话…'
                : isRestorationActive
                  ? '会话历史加载中或加载失败，请稍后…'
                  : '向项目知识库提问… (Enter 发送，Shift+Enter 换行)'
            }
            disabled={isInputDisabled}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="flex items-center justify-between pt-1">
            <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
              Enter 发送 · Shift+Enter 换行
            </span>
            <div className="flex items-center gap-1.5">
              {chat.streaming ? (
                <button
                  type="button"
                  data-testid="chat-stop-btn"
                  onClick={chat.abort}
                  className="inline-flex items-center gap-1 rounded-md bg-neutral-700 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-neutral-800 dark:bg-neutral-600 dark:hover:bg-neutral-500"
                  title="停止生成"
                  aria-label="停止"
                >
                  <span className="h-2 w-2 rounded-xs bg-white" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="chat-send-btn"
                  onClick={handleSend}
                  disabled={isSendDisabled}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-3 py-1 text-xs font-medium text-white shadow-xs transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-blue-600 dark:hover:bg-blue-500"
                  title="发送消息"
                  aria-label="发送"
                >
                  <span>发送</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
