import { useEffect, useRef, useState } from 'react';
import type { ChatAttachment } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import type { VideoInfo } from '@/core/transcript';
import { MarkdownMessage } from '@/entrypoints/sidepanel/MarkdownMessage';
import {
  ReferenceList,
  handleReferenceTimeAction,
  openExternalUrl,
  type MessageReferenceWithVideo,
} from '@/entrypoints/sidepanel/ReferenceList';
import {
  AlertCircleIcon,
  CheckIcon,
  ChevronRightIcon,
  XIcon,
} from '@/entrypoints/sidepanel/icons';

export interface ToolRunDisplay {
  id: string;
  name: string;
  args: string;
  status: 'running' | 'confirm' | 'ok' | 'error';
  preview?: string;
  display?: string;
  write?: boolean;
}

export interface ChatEntryDisplay {
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachment[];
  reasoning?: string;
  tools?: ToolRunDisplay[];
  progress?: { done: number; total: number } | null;
  pending?: boolean;
  references?: MessageReferenceWithVideo[];
}

export interface ChatMessageBubbleProps {
  entry: ChatEntryDisplay;
  onSeek?: (ms: number) => void;
  onConfirm?: (id: string, ok: boolean) => void;
  onReferenceTime?: (reference: MessageReferenceWithVideo) => void;
  currentVideo?: VideoInfo | null;
}

export function ChatMessageBubble({
  entry,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
}: ChatMessageBubbleProps) {
  const effectiveOnReferenceTime =
    onReferenceTime ??
    ((ref: MessageReferenceWithVideo) => {
      handleReferenceTimeAction(ref, { currentVideo, onSeek });
    });

  if (entry.role === 'user') {
    return (
      <div className="flex justify-end text-right" data-testid="user-message-bubble">
        <div className="inline-block max-w-[85%] break-words rounded-2xl rounded-br-sm bg-blue-600 px-3.5 py-2 text-left text-xs leading-relaxed text-white shadow-sm">
          {entry.attachments && entry.attachments.length > 0 ? (
            <>
              {entry.attachments.map((attachment, index) => (
                <img
                  key={index}
                  src={attachment.dataUrl}
                  alt="截图"
                  className="mb-1.5 max-h-32 rounded-lg border border-white/20 object-cover"
                />
              ))}
              {entry.text}
            </>
          ) : (
            entry.text
          )}
        </div>
      </div>
    );
  }

  const tools = entry.tools ?? [];
  const hasTools = tools.length > 0;
  const references = entry.references ?? [];
  const hasReferences = references.length > 0;
  const hasCitationMarkers = /\[\[cite:[^\]]+\]\]/.test(entry.text || '');
  const shouldShowLegacyReferenceList = hasReferences && !hasCitationMarkers;
  const idle =
    Boolean(entry.pending) &&
    !entry.text &&
    !entry.reasoning &&
    !hasTools &&
    !hasReferences;

  return (
    <div className="space-y-1.5" data-testid="assistant-message-bubble">
      {entry.reasoning ? <Reasoning text={entry.reasoning} answering={Boolean(entry.text)} /> : null}
      {hasTools
        ? tools.map((tool) => (
            <ToolStep key={tool.id} tool={tool} onConfirm={onConfirm} />
          ))
        : null}
      {entry.progress && entry.pending ? <Progress {...entry.progress} /> : null}
      {idle ? <Waiting /> : null}
      {entry.text || hasReferences ? (
        <div className="inline-block max-w-[92%] break-words rounded-2xl rounded-tl-sm border border-neutral-200/70 bg-neutral-100 px-3 py-2 text-left text-xs leading-relaxed text-neutral-800 shadow-sm dark:border-neutral-700/50 dark:bg-neutral-800 dark:text-neutral-100">
          {entry.text ? (
            <MarkdownMessage
              content={entry.text}
              pending={entry.pending}
              onSeek={onSeek}
              references={references}
              onReferenceClick={effectiveOnReferenceTime}
            />
          ) : null}
          {shouldShowLegacyReferenceList ? (
            <ReferenceList
              references={references}
              onReferenceTime={effectiveOnReferenceTime}
              currentVideo={currentVideo}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface ChatMessageListProps {
  entries: ChatEntryDisplay[];
  onSeek?: (ms: number) => void;
  onConfirm?: (id: string, ok: boolean) => void;
  onReferenceTime?: (reference: MessageReferenceWithVideo) => void;
  currentVideo?: VideoInfo | null;
}

export function ChatMessageList({
  entries,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
}: ChatMessageListProps) {
  return (
    <>
      {entries.map((entry, index) => (
        <ChatMessageBubble
          key={`${entry.role}-${index}`}
          entry={entry}
          onSeek={onSeek}
          onConfirm={onConfirm}
          onReferenceTime={onReferenceTime}
          currentVideo={currentVideo}
        />
      ))}
    </>
  );
}

export function Waiting() {
  return (
    <div
      className="flex items-center gap-2 py-1 text-xs text-neutral-400 dark:text-neutral-500"
      data-testid="waiting-indicator"
    >
      <div className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 animate-dot-1 rounded-full bg-blue-500" />
        <span className="h-1.5 w-1.5 animate-dot-2 rounded-full bg-blue-500" />
        <span className="h-1.5 w-1.5 animate-dot-3 rounded-full bg-blue-500" />
      </div>
      <span>正在思考…</span>
    </div>
  );
}

export function Reasoning({ text, answering }: { text: string; answering: boolean }) {
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? !answering;
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [open, text]);

  return (
    <div
      className="rounded-xl border border-neutral-200/80 bg-neutral-50/80 text-xs dark:border-neutral-800 dark:bg-neutral-800/60"
      data-testid="reasoning-block"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
        onClick={() => setOverride(!open)}
        data-testid="reasoning-toggle"
      >
        <ChevronRightIcon className={`h-3.5 w-3.5 text-neutral-400 ${open ? 'rotate-90' : ''}`} />
        <span className="font-medium">{answering ? '思考过程' : '正在思考…'}</span>
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-neutral-200/60 px-2.5 py-2 font-mono text-xs leading-normal break-all text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
          data-testid="reasoning-body"
        >
          {text}
        </div>
      )}
    </div>
  );
}

export function ToolStep({
  tool,
  onConfirm,
}: {
  tool: ToolRunDisplay;
  onConfirm?: (id: string, ok: boolean) => void;
}) {
  const waiting = tool.status === 'confirm';
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (waiting) setOpen(true);
  }, [waiting]);

  const statusIcon =
    tool.status === 'error' ? (
      <XIcon className="h-3.5 w-3.5 text-red-500" />
    ) : tool.status === 'running' ? (
      <span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" />
    ) : waiting ? (
      <AlertCircleIcon className="h-3.5 w-3.5 text-amber-500" />
    ) : (
      <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />
    );

  return (
    <div
      className={`rounded-xl border text-xs transition-colors ${
        waiting
          ? 'border-amber-300 bg-amber-50/70 dark:border-amber-700/80 dark:bg-amber-950/40'
          : 'border-neutral-200/80 bg-neutral-50/80 dark:border-neutral-800 dark:bg-neutral-800/60'
      }`}
      data-testid="tool-step"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-neutral-100/70 dark:hover:bg-neutral-800/60"
        onClick={() => setOpen(!open)}
        data-testid="tool-step-toggle"
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{statusIcon}</span>
        <span className="truncate font-mono text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
          {tool.display ?? tool.name}
        </span>
        <span className="truncate text-[11px] text-neutral-400 dark:text-neutral-500">
          {summarizeArgs(tool.args)}
        </span>
        <ChevronRightIcon className={`ml-auto h-3 w-3 ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div
          className="space-y-1.5 border-t border-neutral-200/60 px-2.5 py-2 font-mono text-xs leading-normal break-all dark:border-neutral-800"
          data-testid="tool-step-details"
        >
          <Snippet label="参数" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="结果" body={tool.preview} />}
        </div>
      )}
      {waiting && (
        <div className="border-t border-amber-200/80 p-2 dark:border-amber-800/80" data-testid="tool-confirm-section">
          <p className="text-xs leading-snug text-amber-900 dark:text-amber-200">
            {tool.write ? '这个调用会改动对方的数据，确定执行？' : '确定执行这个调用？'}
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              className="shrink-0 rounded-md border border-neutral-300 px-2.5 py-1 text-xs text-neutral-700 hover:bg-neutral-100 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-800"
              onClick={() => onConfirm?.(tool.id, false)}
              data-testid="tool-confirm-reject"
            >
              拒绝
            </button>
            <button
              type="button"
              className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-500"
              onClick={() => onConfirm?.(tool.id, true)}
              data-testid="tool-confirm-allow"
            >
              允许
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Snippet({ label, body }: { label: string; body: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-neutral-400 dark:text-neutral-500">{label}</div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-neutral-600 dark:text-neutral-300">
        {body}
      </pre>
    </div>
  );
}

export function Progress({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="space-y-1 text-xs text-neutral-500 dark:text-neutral-400" data-testid="progress-step">
      <div>正在通读字幕 —— 第 {Math.min(done + 1, total)} 段，共 {total} 段</div>
      <div className="h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
        <div className="h-full rounded-full bg-blue-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function summarizeArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const values = Object.values(parsed).filter((value) => value !== '' && value != null);
    return values.length === 0 ? '' : values.map(String).join(' → ');
  } catch {
    return raw.slice(0, 40);
  }
}

export function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
