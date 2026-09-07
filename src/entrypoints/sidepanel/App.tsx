import { useEffect, useMemo, useRef, useState } from 'react';
import { activeCueIndex, formatTimestamp, parseTimestamp } from '@/core/transcript';
import { send, type FetchFailure, type Theme } from '@/core/messaging';
import { useTheme } from '@/ui/useTheme';
import { useVideoState } from './useVideoState';
import { useChat, type ChatEntry, type ToolRun } from './useChat';

type Tab = 'chat' | 'transcript';

export function App() {
  const { tabId, state, loading, failure, fetchTranscript, seek } = useVideoState();
  const chat = useChat();
  const [theme, setTheme] = useTheme();
  const [tab, setTab] = useState<Tab>('chat');
  const [autoFetch, setAutoFetch] = useState(false);

  const hasVideo = state.video != null;

  useEffect(() => {
    void send({ type: 'GET_SETTINGS' }).then((s) => setAutoFetch(s.autoFetchOnLoad));
  }, []);

  // Honour the "fetch automatically" setting: once per video, and only when
  // nothing is cached and the last attempt did not already fail.
  const attempted = useRef<string | null>(null);
  useEffect(() => {
    const vid = state.video?.vid;
    // tabId matters: fetchTranscript early-returns without it, and marking the
    // video attempted before that would burn its one automatic try.
    if (!autoFetch || !vid || tabId == null || state.transcript || loading || failure) return;
    if (attempted.current === vid) return;
    attempted.current = vid;
    void fetchTranscript();
  }, [autoFetch, tabId, state.video?.vid, state.transcript, loading, failure, fetchTranscript]);

  return (
    <div className="flex h-screen flex-col bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <header className="border-b border-neutral-200 px-3 py-2 dark:border-neutral-800">
        <div className="truncate font-medium" title={state.video?.title}>
          {state.video?.title ?? 'No video on this tab'}
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
          <span>
            {state.transcript
              ? `${state.transcript.cues.length} lines · ${state.transcript.lang}`
              : 'No transcript'}
          </span>
          <button
            className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
            onClick={() => void fetchTranscript(state.transcript != null)}
            disabled={!hasVideo || loading}
          >
            {loading ? 'Loading…' : state.transcript ? 'Reload' : 'Get subtitles'}
          </button>
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle theme={theme} onChange={setTheme} />
            <button
              className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={() => void chrome.runtime.openOptionsPage()}
            >
              Settings
            </button>
          </div>
        </div>
        {failure ? (
          <Note>{FAILURE_MESSAGE[failure]}</Note>
        ) : (
          // Remembered from an earlier attempt, so the panel can warn before
          // the user clicks anything.
          state.video?.needLoginSubtitle &&
          !state.transcript && (
            <Note>Last time, subtitles for this video needed a Bilibili login.</Note>
          )
        )}
      </header>

      <nav className="flex border-b border-neutral-200 dark:border-neutral-800">
        {(['chat', 'transcript'] as const).map((name) => (
          <button
            key={name}
            className={`flex-1 px-3 py-1.5 capitalize ${
              tab === name
                ? 'border-b-2 border-blue-500 font-medium text-neutral-900 dark:text-neutral-100'
                : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
            }`}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </nav>

      {tab === 'chat' ? (
        <ChatPane chat={chat} tabId={tabId} onSeek={seek} hasTranscript={state.transcript != null} />
      ) : (
        <TranscriptPane
          cues={state.transcript?.cues ?? []}
          currentMs={state.currentMs}
          onSeek={seek}
        />
      )}
    </div>
  );
}

const THEME_CYCLE: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON: Record<Theme, string> = { system: '◐', light: '☀', dark: '☾' };

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (next: Theme) => void }) {
  return (
    <button
      className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
      title={`Theme: ${theme} — click to switch`}
      aria-label={`Theme: ${theme}`}
      onClick={() => onChange(THEME_CYCLE[theme])}
    >
      {THEME_ICON[theme]}
    </button>
  );
}

const FAILURE_MESSAGE: Record<FetchFailure, string> = {
  'no-video': 'No playing video found on this page.',
  'no-subtitles': 'This video has no subtitles available.',
  'login-required': 'Sign in to Bilibili in this browser — subtitles are only served to logged-in users.',
  'unsupported-site': 'This page is not supported yet.',
  'network-error': 'Could not fetch subtitles. Check the service worker console for details.',
};

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
      {children}
    </p>
  );
}

/* ----------------------------------------------------------------- chat */

function ChatPane({
  chat,
  tabId,
  onSeek,
  hasTranscript,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
  onSeek: (ms: number) => void;
  hasTranscript: boolean;
}) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.entries]);

  const submit = () => {
    if (!draft.trim() || tabId == null || chat.streaming) return;
    chat.send(tabId, draft.trim());
    setDraft('');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {chat.entries.length === 0 && (
          <div className="space-y-2 text-neutral-500 dark:text-neutral-400">
            <p>Ask anything about this video.</p>
            <button
              className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={() => tabId != null && chat.summarize(tabId)}
              disabled={!hasTranscript || tabId == null}
            >
              Summarize into chapters
            </button>
          </div>
        )}

        {chat.entries.map((entry, i) => (
          <Bubble key={i} entry={entry} onSeek={onSeek} />
        ))}

        {chat.error && (
          <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950/60 dark:text-red-200">
            {chat.error}
          </p>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-neutral-200 p-2 dark:border-neutral-800">
        <textarea
          className="w-full resize-none rounded border border-neutral-300 bg-transparent p-2 outline-none placeholder:text-neutral-400 focus:border-blue-500 dark:border-neutral-700 dark:placeholder:text-neutral-500"
          rows={2}
          value={draft}
          placeholder="Ask about this video…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="mt-1 flex justify-end gap-2">
          {chat.streaming ? (
            <button
              className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={chat.abort}
            >
              Stop
            </button>
          ) : (
            <button
              className="rounded bg-blue-600 px-3 py-1 text-xs text-white hover:bg-blue-500 disabled:opacity-40"
              onClick={submit}
              disabled={!draft.trim() || tabId == null}
            >
              Send
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Bubble({ entry, onSeek }: { entry: ChatEntry; onSeek: (ms: number) => void }) {
  if (entry.role === 'user') {
    return (
      <div className="text-right">
        <div className="inline-block max-w-[92%] whitespace-pre-wrap rounded-lg bg-blue-600 px-2.5 py-1.5 text-left text-white">
          {entry.text}
        </div>
      </div>
    );
  }

  // Nothing has come back yet: the request is in flight.
  const idle = entry.pending && !entry.text && !entry.reasoning && entry.tools.length === 0;

  return (
    <div className="space-y-1.5">
      {entry.reasoning && <Reasoning text={entry.reasoning} answering={entry.text !== ''} />}

      {entry.tools.map((tool) => (
        <ToolStep key={tool.id} tool={tool} />
      ))}

      {entry.progress && entry.pending && <Progress {...entry.progress} />}

      {idle && <Waiting />}

      {entry.text && (
        <div className="inline-block max-w-[92%] whitespace-pre-wrap rounded-lg bg-neutral-100 px-2.5 py-1.5 text-left dark:bg-neutral-800">
          <Timestamped text={entry.text} onSeek={onSeek} />
          {entry.pending && <Caret />}
        </div>
      )}
    </div>
  );
}

/** The blinking block that marks where the model is still writing. */
function Caret() {
  return (
    <span className="ml-0.5 inline-block h-3.5 w-[3px] translate-y-[2px] animate-pulse bg-neutral-500 dark:bg-neutral-400" />
  );
}

function Waiting() {
  return (
    <div className="flex items-center gap-1.5 text-xs text-neutral-400 dark:text-neutral-500">
      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      Thinking…
    </div>
  );
}

/**
 * Reasoning tokens.
 *
 * Open while they are the only thing happening, folded once the real answer
 * starts — the thought process is worth watching live but not worth scrolling
 * past afterwards. A manual toggle wins over both.
 */
function Reasoning({ text, answering }: { text: string; answering: boolean }) {
  const [override, setOverride] = useState<boolean | null>(null);
  const open = override ?? !answering;

  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight });
  }, [text, open]);

  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 text-xs dark:border-neutral-800 dark:bg-neutral-800/40">
      <button
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
        onClick={() => setOverride(!open)}
      >
        <span className={`transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
        {answering ? 'Thought process' : 'Thinking…'}
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap px-2 pb-1.5 font-mono leading-relaxed text-neutral-500 dark:text-neutral-400"
        >
          {text}
        </div>
      )}
    </div>
  );
}

const STATUS_MARK: Record<ToolRun['status'], string> = { running: '·', ok: '✓', error: '✕' };

/** One tool call: what was asked, and what came back. */
function ToolStep({ tool }: { tool: ToolRun }) {
  const [open, setOpen] = useState(false);

  const tone =
    tool.status === 'error'
      ? 'text-red-600 dark:text-red-400'
      : tool.status === 'running'
        ? 'text-blue-600 dark:text-blue-400'
        : 'text-neutral-500 dark:text-neutral-400';

  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 text-xs dark:border-neutral-800 dark:bg-neutral-800/40">
      <button
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800/70"
        onClick={() => setOpen(!open)}
      >
        <span className={`${tone} ${tool.status === 'running' ? 'animate-pulse' : ''}`}>
          {STATUS_MARK[tool.status]}
        </span>
        <span className="font-mono text-neutral-700 dark:text-neutral-300">{tool.name}</span>
        <span className="truncate text-neutral-400 dark:text-neutral-500">{summarizeArgs(tool.args)}</span>
        <span className="ml-auto text-neutral-400 dark:text-neutral-600">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="space-y-1 border-t border-neutral-200 px-2 py-1.5 dark:border-neutral-800">
          <Snippet label="Arguments" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="Result" body={tool.preview} />}
        </div>
      )}
    </div>
  );
}

function Snippet({ label, body }: { label: string; body: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
        {label}
      </div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-neutral-600 dark:text-neutral-300">
        {body}
      </pre>
    </div>
  );
}

/** Map-reduce progress for the summarize command. */
function Progress({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="space-y-1 text-xs text-neutral-500 dark:text-neutral-400">
      <div>
        Reading the transcript — section {Math.min(done + 1, total)} of {total}
      </div>
      <div className="h-1 overflow-hidden rounded bg-neutral-200 dark:bg-neutral-800">
        <div className="h-full bg-blue-500 transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** A one-line hint of what the model asked for, without expanding. */
function summarizeArgs(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const values = Object.values(parsed).filter((v) => v !== '' && v != null);
    return values.length === 0 ? '' : values.map(String).join(' → ');
  } catch {
    // Arguments only ever arrive complete, but a truncated stream would land here.
    return raw.slice(0, 40);
  }
}

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/** Turns `[12:34]` into a button that jumps the player. */
function Timestamped({ text, onSeek }: { text: string; onSeek: (ms: number) => void }) {
  const parts = useMemo(() => text.split(/(\[(?:\d+:)?\d{1,2}:\d{2}\])/g), [text]);

  return (
    <>
      {parts.map((part, i) => {
        const stamp = /^\[((?:\d+:)?\d{1,2}:\d{2})\]$/.exec(part);
        const ms = stamp ? parseTimestamp(stamp[1]!) : null;
        if (ms == null) return <span key={i}>{part}</span>;
        return (
          <button
            key={i}
            className="mx-0.5 rounded bg-blue-100 px-1 font-mono text-xs text-blue-800 hover:bg-blue-200 dark:bg-blue-900/70 dark:text-blue-100 dark:hover:bg-blue-900"
            onClick={() => onSeek(ms)}
          >
            {stamp![1]}
          </button>
        );
      })}
    </>
  );
}

/* ----------------------------------------------------------- transcript */

function TranscriptPane({
  cues,
  currentMs,
  onSeek,
}: {
  cues: Array<{ idx: number; fromMs: number; content: string }>;
  currentMs: number;
  onSeek: (ms: number) => void;
}) {
  const activeIdx = useMemo(
    () => activeCueIndex(cues as never, currentMs),
    [cues, currentMs],
  );
  const [follow, setFollow] = useState(true);
  const activeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (follow) activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeIdx, follow]);

  if (cues.length === 0) {
    return <p className="p-3 text-neutral-500 dark:text-neutral-400">No transcript loaded.</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label className="flex items-center gap-1.5 border-b border-neutral-200 px-3 py-1 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
        <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
        Follow playback
      </label>
      <div className="flex-1 overflow-y-auto">
        {cues.map((cue) => (
          <button
            key={cue.idx}
            ref={cue.idx === activeIdx ? activeRef : undefined}
            className={`flex w-full gap-2 px-3 py-1 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
              cue.idx === activeIdx ? 'bg-blue-50 dark:bg-blue-950/60' : ''
            }`}
            onClick={() => onSeek(cue.fromMs)}
          >
            <span className="shrink-0 font-mono text-xs text-neutral-400 dark:text-neutral-500">
              {formatTimestamp(cue.fromMs)}
            </span>
            <span>{cue.content}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
