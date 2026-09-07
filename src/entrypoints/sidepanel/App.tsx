import { useEffect, useMemo, useRef, useState } from 'react';
import { activeCueIndex, formatTimestamp, parseTimestamp } from '@/core/transcript';
import { send, type FetchFailure, type Theme } from '@/core/messaging';
import { useTheme } from '@/ui/useTheme';
import { useVideoState } from './useVideoState';
import { useChat, type ChatEntry, type ToolRun } from './useChat';
import { useAsr } from './useAsr';

type Tab = 'chat' | 'transcript';

const TAB_LABEL: Record<Tab, string> = { chat: '对话', transcript: '字幕' };

export function App() {
  const { tabId, state, loading, failure, refresh, fetchTranscript, seek } = useVideoState();
  const chat = useChat();
  const asr = useAsr(refresh);
  const [theme, setTheme] = useTheme();
  const [tab, setTab] = useState<Tab>('chat');
  const [autoFetch, setAutoFetch] = useState(false);
  const [asrEnabled, setAsrEnabled] = useState(false);

  const hasVideo = state.video != null;

  useEffect(() => {
    void send({ type: 'GET_SETTINGS' }).then((s) => {
      setAutoFetch(s.autoFetchOnLoad);
      setAsrEnabled(s.asr.enabled);
    });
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
          {state.video?.title ?? '此标签页没有视频'}
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
          <span>
            {state.transcript
              ? `${state.transcript.cues.length} 行 · ${state.transcript.lang}`
              : '暂无字幕'}
          </span>
          <button
            className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
            onClick={() => void fetchTranscript(state.transcript != null)}
            disabled={!hasVideo || loading}
          >
            {loading ? '加载中…' : state.transcript ? '重新抓取' : '抓取字幕'}
          </button>
          {asrEnabled && (
            <button
              className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={() => (asr.running ? asr.stop() : tabId != null && asr.start(tabId))}
              disabled={!hasVideo || tabId == null}
              title="没有字幕的视频，用语音识别转一份出来"
            >
              {asr.running ? '停止识别' : '语音识别'}
            </button>
          )}
          <div className="ml-auto flex items-center gap-1">
            <ThemeToggle theme={theme} onChange={setTheme} />
            <button
              className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={() => void chrome.runtime.openOptionsPage()}
            >
              设置
            </button>
          </div>
        </div>
        {asr.error && <Note>{asr.error}</Note>}
        {asr.stage && <Note>{asr.stage}</Note>}

        {failure ? (
          <Note>{FAILURE_MESSAGE[failure]}</Note>
        ) : (
          // Remembered from an earlier attempt, so the panel can warn before
          // the user clicks anything.
          state.video?.needLoginSubtitle &&
          !state.transcript && (
            <Note>上次抓这个视频的字幕时需要登录 B 站。</Note>
          )
        )}
      </header>

      <nav className="flex border-b border-neutral-200 dark:border-neutral-800">
        {(['chat', 'transcript'] as const).map((name) => (
          <button
            key={name}
            className={`flex-1 px-3 py-1.5 ${
              tab === name
                ? 'border-b-2 border-blue-500 font-medium text-neutral-900 dark:text-neutral-100'
                : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
            }`}
            onClick={() => setTab(name)}
          >
            {TAB_LABEL[name]}
          </button>
        ))}
      </nav>

      {tab === 'chat' ? (
        <ChatPane chat={chat} tabId={tabId} onSeek={seek} hasTranscript={state.transcript != null} />
      ) : (
        <TranscriptPane
          // Live results while a run is going: the transcript is only saved
          // at the end, and an empty pane for minutes would look broken.
          cues={state.transcript?.cues ?? asr.cues}
          currentMs={state.currentMs}
          onSeek={seek}
        />
      )}
    </div>
  );
}

const THEME_CYCLE: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON: Record<Theme, string> = { system: '◐', light: '☀', dark: '☾' };
const THEME_LABEL: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (next: Theme) => void }) {
  return (
    <button
      className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
      title={`主题：${THEME_LABEL[theme]}，点击切换`}
      aria-label={`主题：${THEME_LABEL[theme]}`}
      onClick={() => onChange(THEME_CYCLE[theme])}
    >
      {THEME_ICON[theme]}
    </button>
  );
}

const FAILURE_MESSAGE: Record<FetchFailure, string> = {
  'no-video': '这个页面上没找到正在播放的视频。',
  'no-subtitles': '这个视频没有可用的字幕。',
  'login-required': '请在这个浏览器里登录 B 站 —— 字幕只发给已登录的用户。',
  'unsupported-site': '暂不支持这个网站。',
  'network-error': '抓取字幕失败，详情看 service worker 的控制台。',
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
            <p>关于这个视频，问点什么。</p>
            <button
              className="rounded border border-neutral-300 px-2 py-1 text-xs hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
              onClick={() => tabId != null && chat.summarize(tabId)}
              disabled={!hasTranscript || tabId == null}
            >
              总结成章节
            </button>
          </div>
        )}

        {chat.entries.map((entry, i) => (
          <Bubble key={i} entry={entry} onSeek={onSeek} onConfirm={chat.answerConfirm} />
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
          placeholder="问点关于这个视频的…"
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
              停止
            </button>
          ) : (
            <button
              className="rounded bg-blue-600 px-3 py-1 text-xs text-white hover:bg-blue-500 disabled:opacity-40"
              onClick={submit}
              disabled={!draft.trim() || tabId == null}
            >
              发送
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Bubble({
  entry,
  onSeek,
  onConfirm,
}: {
  entry: ChatEntry;
  onSeek: (ms: number) => void;
  onConfirm: (id: string, ok: boolean) => void;
}) {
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
        <ToolStep key={tool.id} tool={tool} onConfirm={onConfirm} />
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
      正在思考…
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
        {answering ? '思考过程' : '正在思考…'}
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

const STATUS_MARK: Record<ToolRun['status'], string> = {
  running: '·',
  confirm: '?',
  ok: '✓',
  error: '✕',
};

/** One tool call: what was asked, and what came back. */
function ToolStep({
  tool,
  onConfirm,
}: {
  tool: ToolRun;
  onConfirm: (id: string, ok: boolean) => void;
}) {
  const waiting = tool.status === 'confirm';
  const [open, setOpen] = useState(false);

  // A call waiting for an answer opens itself: the arguments are the thing
  // being consented to, and consenting to a folded-away blob is not consent.
  // It stays open afterwards — collapsing it the instant the user clicks would
  // hide what they just agreed to.
  useEffect(() => {
    if (waiting) setOpen(true);
  }, [waiting]);

  const tone =
    tool.status === 'error'
      ? 'text-red-600 dark:text-red-400'
      : tool.status === 'running'
        ? 'text-blue-600 dark:text-blue-400'
        : waiting
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-neutral-500 dark:text-neutral-400';

  return (
    <div
      className={`rounded-lg border text-xs ${
        waiting
          ? 'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40'
          : 'border-neutral-200 bg-neutral-50 dark:border-neutral-800 dark:bg-neutral-800/40'
      }`}
    >
      <button
        className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800/70"
        onClick={() => setOpen(!open)}
      >
        <span className={`${tone} ${tool.status === 'running' ? 'animate-pulse' : ''}`}>
          {STATUS_MARK[tool.status]}
        </span>
        <span className="font-mono text-neutral-700 dark:text-neutral-300">
          {tool.display ?? tool.name}
        </span>
        <span className="truncate text-neutral-400 dark:text-neutral-500">{summarizeArgs(tool.args)}</span>
        <span className="ml-auto text-neutral-400 dark:text-neutral-600">{open ? '−' : '+'}</span>
      </button>
      {open && (
        <div className="space-y-1 border-t border-neutral-200 px-2 py-1.5 dark:border-neutral-800">
          <Snippet label="参数" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="结果" body={tool.preview} />}
        </div>
      )}
      {waiting && (
        <div className="flex items-center gap-2 border-t border-amber-300 px-2 py-1.5 dark:border-amber-800">
          <span className="flex-1 text-amber-800 dark:text-amber-200">
            {tool.write ? '这个调用会改动对方的数据，确定执行？' : '确定执行这个调用？'}
          </span>
          <button
            className="rounded border border-neutral-300 px-2 py-0.5 hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
            onClick={() => onConfirm(tool.id, false)}
          >
            拒绝
          </button>
          <button
            className="rounded bg-amber-600 px-2 py-0.5 text-white hover:bg-amber-500"
            onClick={() => onConfirm(tool.id, true)}
          >
            允许
          </button>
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
        正在通读字幕 —— 第 {Math.min(done + 1, total)} 段，共 {total} 段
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
    return <p className="p-3 text-neutral-500 dark:text-neutral-400">还没有加载字幕。</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label className="flex items-center gap-1.5 border-b border-neutral-200 px-3 py-1 text-xs text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
        <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
        跟随播放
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
