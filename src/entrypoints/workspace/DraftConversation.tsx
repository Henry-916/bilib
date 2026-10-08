import React, { useState } from 'react';
import type { Project } from '@/core/domain';

/**
 * A conversation that does not exist yet. Nothing is stored until the first
 * message is sent; the worker then names it from that first exchange.
 */
export function DraftConversation({
  project,
  pending,
  error,
  onSend,
}: {
  project: Project | null;
  pending: boolean;
  error: string | null;
  onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const canSend = draft.trim().length > 0 && !pending;
  const submit = () => {
    if (canSend) onSend(draft.trim());
  };

  return (
    <div className="flex flex-1 min-h-0 flex-col overflow-hidden px-10" data-testid="draft-conversation">
      <div className="stage-column flex flex-1 min-h-0 flex-col">
        <div className="flex flex-1 flex-col items-center justify-center pb-[8%] text-center">
          <p className="font-serif text-[22px] font-normal text-fg">从哪里问起？</p>
        </div>

        <div className="pb-6">
          <div className="rounded-[7px] border border-input bg-surface p-[5px_6px_6px_6px] shadow-[var(--vsub-shadow-dock)]">
            <label htmlFor="draft-conversation-composer" className="sr-only">
              提问
            </label>
            <textarea
              id="draft-conversation-composer"
              data-testid="draft-conversation-composer"
              rows={2}
              autoFocus
              value={draft}
              disabled={pending}
              placeholder={project ? '向这一卷提问…' : '问点什么…'}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="w-full resize-none border-0 bg-transparent p-[8px_9px_6px_9px] font-serif text-[14.5px] leading-[1.6] text-fg placeholder:text-fg-subtle outline-none disabled:cursor-not-allowed disabled:opacity-50"
            />
            <div className="flex items-center justify-end px-0.5">
              <button
                type="button"
                data-testid="draft-conversation-send-btn"
                aria-label="发送"
                title="发送（Enter）· 换行（Shift+Enter）"
                disabled={!canSend}
                onClick={submit}
                className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded border-0 cursor-pointer transition-colors ${
                  canSend
                    ? 'bg-accent text-accent-fg hover:bg-accent-hover'
                    : 'bg-[rgb(var(--vsub-accent-rgb)/0.1)] text-fg-muted disabled:cursor-not-allowed disabled:opacity-60'
                }`}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 5l7 7-7 7M21 12H3" />
                </svg>
              </button>
            </div>
          </div>
          {error && (
            <p role="alert" className="mt-1 text-xs text-danger">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
