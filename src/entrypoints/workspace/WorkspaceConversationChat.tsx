import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Conversation } from '@/core/messaging';
import { useChat } from '@/entrypoints/sidepanel/useChat';
import { ChatMessageBubble } from '@/entrypoints/shared/ChatMessageBubble';
import type { Cue, VideoInfo } from '@/core/transcript';
import { AlertCircleIcon, RefreshIcon } from './icons';

export interface WorkspaceConversationChatProps {
  conversation: Conversation;
  chat: ReturnType<typeof useChat>;
  currentVideo?: VideoInfo | null;
  currentCues?: Cue[];
  sourceLang?: string;
}

export function WorkspaceConversationChat({
  conversation,
  chat,
  currentVideo,
  currentCues,
  sourceLang,
}: WorkspaceConversationChatProps) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);

  const isScoped = Array.isArray(conversation.projectIds) && conversation.projectIds.length > 0;
  const isRestorationActive = chat.restoring || Boolean(chat.restorationError);
  const isInputDisabled = !isScoped || chat.streaming || isRestorationActive;
  const isSendDisabled = !isScoped || !draft.trim() || isRestorationActive;

  const handleScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceToBottom <= 80;
  };

  // Auto-scroll to bottom on new entries when user is near bottom
  useEffect(() => {
    if (isNearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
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
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      data-testid="workspace-chat-container"
    >
      {/* Chat Messages List */}
      <div
        ref={messagesContainerRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-y-auto px-10 pt-6 pb-2 justify-start"
        data-testid="workspace-chat-messages"
      >
        <div className="max-w-[760px] mx-auto w-full flex flex-col gap-5">
          {/* Recovery state on history restoration failure */}
          {chat.restorationError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] p-3 text-xs text-danger"
              data-testid="chat-restoration-error"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertCircleIcon className="h-4 w-4 shrink-0 text-danger" />
                <span className="truncate">{chat.restorationError}</span>
              </div>
              {chat.reload && (
                <button
                  type="button"
                  data-testid="chat-reload-btn"
                  onClick={() => chat.reload?.()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-[rgb(var(--vsub-danger-rgb)/0.4)] bg-[rgb(var(--vsub-danger-rgb)/0.1)] px-2.5 py-1 text-xs font-medium text-danger transition hover:bg-[rgb(var(--vsub-danger-rgb)/0.2)] cursor-pointer"
                  aria-label="重试加载历史"
                  title="重新加载会话历史"
                >
                  <RefreshIcon className="h-3 w-3" />
                  <span>重试</span>
                </button>
              )}
            </div>
          ) : chat.restoring ? (
            <div className="py-6 text-center text-xs text-fg-subtle">
              正在加载会话记录…
            </div>
          ) : null}

          {!chat.restoring && !chat.restorationError && chat.entries.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <p className="text-xs font-medium text-fg-muted font-sans">
                {isScoped
                  ? '可以向关联的项目知识库提问，开始对话。'
                  : '这段对话没有归入项目，只能查看。'}
              </p>
            </div>
          )}

          {chat.entries.map((entry, index) => (
            <ChatMessageBubble
              key={`${entry.role}-${index}`}
              entry={entry}
              onConfirm={chat.answerConfirm}
              currentVideo={currentVideo ?? null}
              currentCues={currentCues}
              sourceLang={sourceLang}
              skin="exlibris"
            />
          ))}

          {/* Regular stream/model errors */}
          {chat.error && !chat.restorationError && (
            <div
              role="alert"
              className="flex items-start gap-1.5 rounded bg-[rgb(var(--vsub-danger-rgb)/0.08)] p-2.5 text-xs text-danger"
              data-testid="chat-error-alert"
            >
              <AlertCircleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
              <span className="break-words">{chat.error}</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      {/* Input Area (Composer Dock) */}
      <div className="px-10 pb-6 pt-3 shrink-0">
        <div className="max-w-[760px] mx-auto w-full">
          <div className="bg-surface border border-input rounded-[7px] p-[5px_6px_6px_6px] shadow-[var(--vsub-shadow-dock)]">
            <label htmlFor="workspace-chat-textarea" className="sr-only">
              提问
            </label>
            <textarea
              id="workspace-chat-textarea"
              name="workspace-chat-draft"
              data-testid="workspace-chat-textarea"
              rows={2}
              value={draft}
              placeholder={
                !isScoped
                  ? '这段对话没有归入项目，只能查看'
                  : isRestorationActive
                    ? '会话历史加载中或加载失败，请稍后…'
                    : '继续追问…'
              }
              disabled={isInputDisabled}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              className="w-full resize-none border-0 bg-transparent p-[8px_9px_6px_9px] font-serif text-[14.5px] leading-[1.6] text-fg placeholder:text-fg-subtle outline-none disabled:cursor-not-allowed disabled:opacity-50"
            />
            <div className="flex items-center justify-between gap-2 px-0.5">
              <div className="flex items-center gap-2 min-w-0" />
              <div className="flex items-center gap-1.5">
                {chat.streaming ? (
                  <button
                    type="button"
                    data-testid="chat-stop-btn"
                    onClick={chat.abort}
                    className="w-[30px] h-[30px] shrink-0 flex items-center justify-center rounded border-0 bg-accent text-accent-fg hover:bg-accent-hover transition-colors cursor-pointer"
                    title="停止生成"
                    aria-label="停止"
                  >
                    <span className="h-2 w-2 rounded-xs bg-accent-fg" />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="chat-send-btn"
                    disabled={isSendDisabled}
                    onClick={handleSend}
                    className={`w-[30px] h-[30px] shrink-0 flex items-center justify-center rounded border-0 cursor-pointer transition-colors ${
                      draft.trim() && !isSendDisabled
                        ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                        : 'bg-[rgb(var(--vsub-accent-rgb)/0.1)] text-fg-muted disabled:cursor-not-allowed disabled:opacity-50'
                    }`}
                    title="发送（Enter）· 换行（Shift+Enter）"
                    aria-label="发送"
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M14 5l7 7-7 7M21 12H3" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
