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
  skin?: 'default' | 'exlibris';
}

export function ChatMessageBubble({
  entry,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
  skin = 'default',
}: ChatMessageBubbleProps) {
  const effectiveOnReferenceTime =
    onReferenceTime ??
    ((ref: MessageReferenceWithVideo) => {
      handleReferenceTimeAction(ref, { currentVideo, onSeek });
    });

  if (entry.role === 'user') {
    return (
      <div className="flex justify-end text-right" data-testid="user-message-bubble">
        <div className="inline-block max-w-[85%] break-words rounded-2xl rounded-tr-sm bg-accent px-3.5 py-2.5 text-left text-body text-accent-fg shadow-pill">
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
    <div className="space-y-2.5" data-testid="assistant-message-bubble">
      {entry.reasoning ? <Reasoning text={entry.reasoning} answering={Boolean(entry.text)} /> : null}
      {hasTools
        ? tools.map((tool) => (
            <ToolStep key={tool.id} tool={tool} onConfirm={onConfirm} />
          ))
        : null}
      {entry.progress && entry.pending ? <Progress {...entry.progress} /> : null}
      {idle ? <Waiting /> : null}
      {entry.text || hasReferences ? (
        <div className="max-w-full break-words text-left text-body text-fg-body" data-testid="assistant-message-body">
          {entry.text ? (
            <MarkdownMessage
              content={entry.text}
              pending={entry.pending}
              onSeek={onSeek}
              references={references}
              onReferenceClick={effectiveOnReferenceTime}
              skin={skin}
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
  skin?: 'default' | 'exlibris';
}

export function ChatMessageList({
  entries,
  onSeek,
  onConfirm,
  onReferenceTime,
  currentVideo,
  skin = 'default',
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
          skin={skin}
        />
      ))}
    </>
  );
}

export function Waiting() {
  return (
    <div
      className="flex items-center gap-2 py-1 text-meta text-fg-subtle"
      data-testid="waiting-indicator"
    >
      <div className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 animate-dot-1 rounded-full bg-accent" />
        <span className="h-1.5 w-1.5 animate-dot-2 rounded-full bg-accent" />
        <span className="h-1.5 w-1.5 animate-dot-3 rounded-full bg-accent" />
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
      className="overflow-hidden rounded-xl border border-subtle bg-accent-soft text-meta"
      data-testid="reasoning-block"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-control font-medium text-fg-body transition-colors hover:text-fg"
        onClick={() => setOverride(!open)}
        data-testid="reasoning-toggle"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
        <span>{answering ? '思考过程' : '正在思考…'}</span>
        <ChevronRightIcon
          className={`ml-auto h-3.5 w-3.5 shrink-0 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all text-fg-body"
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
      <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
    ) : waiting ? (
      <AlertCircleIcon className="h-3.5 w-3.5 text-amber-500" />
    ) : (
      <CheckIcon className="h-3.5 w-3.5 text-emerald-500" />
    );

  return (
    <div
      className={`overflow-hidden rounded-xl border text-meta transition-colors ${
        waiting
          ? 'border-amber-300 bg-amber-50/70 dark:border-amber-700/80 dark:bg-amber-950/40'
          : 'border-subtle bg-accent-soft'
      }`}
      data-testid="tool-step"
    >
      <button
        type="button"
        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-left transition-colors hover:bg-accent-soft-hover"
        onClick={() => setOpen(!open)}
        data-testid="tool-step-toggle"
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{statusIcon}</span>
        <span className="truncate font-mono text-meta font-medium text-fg-body">
          {tool.display ?? tool.name}
        </span>
        <span className="truncate text-meta text-fg-subtle">
          {summarizeArgs(tool.args)}
        </span>
        <ChevronRightIcon
          className={`ml-auto h-3 w-3 shrink-0 text-fg-subtle transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div
          className="space-y-1.5 border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all"
          data-testid="tool-step-details"
        >
          <Snippet label="参数" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="结果" body={tool.preview} />}
        </div>
      )}
      {waiting && (
        <div className="border-t border-amber-200/80 p-2 dark:border-amber-800/80" data-testid="tool-confirm-section">
          <p className="text-meta leading-snug text-amber-900 dark:text-amber-200">
            {tool.write ? '这个调用会改动对方的数据，确定执行？' : '确定执行这个调用？'}
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              className="shrink-0 rounded-md border border-strong px-2.5 py-1 text-meta text-fg-body transition-colors hover:bg-surface-hover"
              onClick={() => onConfirm?.(tool.id, false)}
              data-testid="tool-confirm-reject"
            >
              拒绝
            </button>
            <button
              type="button"
              className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-meta font-medium text-white transition-colors hover:bg-amber-500"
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
      <div className="text-[10px] uppercase tracking-wide text-fg-subtle">{label}</div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-meta text-fg-muted">
        {body}
      </pre>
    </div>
  );
}

export function Progress({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="space-y-1 text-meta text-fg-muted" data-testid="progress-step">
      <div>正在通读字幕 —— 第 {Math.min(done + 1, total)} 段，共 {total} 段</div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-strong">
        <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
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
