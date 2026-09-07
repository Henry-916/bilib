import { useEffect, useMemo, useRef, useState } from 'react';
import { activeCueIndex, formatTimestamp, parseTimestamp } from '@/core/transcript';
import { send, type FetchFailure, type Theme } from '@/core/messaging';
import { useTheme } from '@/ui/useTheme';
import { useVideoState } from './useVideoState';
import { useChat, type ChatEntry, type ToolRun } from './useChat';
import { useAsr } from './useAsr';
import {
  AlertCircleIcon,
  AudioWaveIcon,
  CheckIcon,
  ChevronRightIcon,
  InfoIcon,
  MoonIcon,
  PlaySmallIcon,
  RefreshIcon,
  SendIcon,
  SettingsIcon,
  StopIcon,
  SunIcon,
  SystemIcon,
  XIcon,
} from './icons';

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
      <header className="border-b border-neutral-200/80 px-3 py-2 dark:border-neutral-800">
        <div className="flex items-center justify-between gap-2">
          <div
            className="truncate text-xs font-medium text-neutral-800 dark:text-neutral-200"
            title={state.video?.title ?? '此标签页没有视频'}
          >
            {state.video?.title ?? '此标签页没有视频'}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <ThemeToggle theme={theme} onChange={setTheme} />
            <button
              className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
              title="打开设置"
              aria-label="打开设置"
              onClick={() => void chrome.runtime.openOptionsPage()}
            >
              <SettingsIcon className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-neutral-500 dark:text-neutral-400">
          <span className="truncate">
            {state.transcript
              ? `${state.transcript.cues.length} 行 · ${state.transcript.lang}`
              : '暂无字幕'}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <button
              className="inline-flex items-center gap-1 rounded-md bg-neutral-100 px-2 py-1 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-200 disabled:opacity-40 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
              onClick={() => void fetchTranscript(state.transcript != null)}
              disabled={!hasVideo || loading}
              title={state.transcript ? '重新从当前视频抓取字幕' : '抓取当前视频字幕'}
            >
              <RefreshIcon
                className={`w-3 h-3 ${loading ? 'animate-spin motion-reduce:animate-none' : ''}`}
              />
              <span>{loading ? '加载中…' : state.transcript ? '重新抓取' : '抓取字幕'}</span>
            </button>
            {asrEnabled && (
              <button
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors disabled:opacity-40 ${
                  asr.running
                    ? 'bg-red-50 text-red-700 hover:bg-red-100 dark:bg-red-950/60 dark:text-red-300'
                    : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700'
                }`}
                onClick={() => (asr.running ? asr.stop() : tabId != null && asr.start(tabId))}
                disabled={!hasVideo || tabId == null}
                title="没有字幕的视频，用语音识别转一份出来"
              >
                <AudioWaveIcon
                  className={`w-3 h-3 ${
                    asr.running ? 'animate-pulse text-red-500 motion-reduce:animate-none' : ''
                  }`}
                />
                <span>{asr.running ? '停止识别' : '语音识别'}</span>
              </button>
            )}
          </div>
        </div>

        {asr.error && <Note kind="error">{asr.error}</Note>}
        {asr.stage && <Note kind="info">{asr.stage}</Note>}

        {failure ? (
          <Note kind="error">{FAILURE_MESSAGE[failure]}</Note>
        ) : (
          state.video?.needLoginSubtitle &&
          !state.transcript && (
            <Note kind="warning">上次抓这个视频的字幕时需要登录 B 站。</Note>
          )
        )}
      </header>

      <nav className="p-2">
        <div className="flex rounded-lg bg-neutral-100 p-0.5 dark:bg-neutral-800/80" role="tablist">
          {(['chat', 'transcript'] as const).map((name) => {
            const active = tab === name;
            return (
              <button
                key={name}
                role="tab"
                aria-selected={active}
                className={`flex-1 rounded-md py-1 text-xs font-medium transition-all ${
                  active
                    ? 'bg-white text-neutral-900 shadow-sm dark:bg-neutral-700 dark:text-neutral-100'
                    : 'text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200'
                }`}
                onClick={() => setTab(name)}
              >
                {TAB_LABEL[name]}
              </button>
            );
          })}
        </div>
      </nav>

      {tab === 'chat' ? (
        <ChatPane chat={chat} tabId={tabId} onSeek={seek} hasTranscript={state.transcript != null} />
      ) : (
        <TranscriptPane
          cues={state.transcript?.cues ?? asr.cues}
          currentMs={state.currentMs}
          onSeek={seek}
        />
      )}
    </div>
  );
}

const THEME_CYCLE: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_LABEL: Record<Theme, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function ThemeToggle({ theme, onChange }: { theme: Theme; onChange: (next: Theme) => void }) {
  return (
    <button
      className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-800 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
      title={`主题：${THEME_LABEL[theme]}，点击切换`}
      aria-label={`主题：${THEME_LABEL[theme]}`}
      onClick={() => onChange(THEME_CYCLE[theme])}
    >
      {theme === 'light' ? (
        <SunIcon className="w-4 h-4" />
      ) : theme === 'dark' ? (
        <MoonIcon className="w-4 h-4" />
      ) : (
        <SystemIcon className="w-4 h-4" />
      )}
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

type NoteKind = 'error' | 'warning' | 'info';

function Note({ children, kind = 'info' }: { children: React.ReactNode; kind?: NoteKind }) {
  const styles: Record<NoteKind, { container: string; icon: JSX.Element }> = {
    error: {
      container:
        'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300',
      icon: <AlertCircleIcon className="w-3.5 h-3.5 shrink-0 text-red-500 dark:text-red-400" />,
    },
    warning: {
      container:
        'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-300',
      icon: <InfoIcon className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />,
    },
    info: {
      container:
        'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300',
      icon: <InfoIcon className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />,
    },
  };

  const style = styles[kind];
  return (
    <div className={`mt-1.5 flex items-start gap-1.5 rounded-md border px-2 py-1 text-xs ${style.container}`}>
      {style.icon}
      <span className="flex-1 break-words leading-tight">{children}</span>
    </div>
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
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat.entries]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-3">
        {chat.entries.length === 0 && (
          <div className="space-y-3 p-2 text-neutral-500 dark:text-neutral-400">
            <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/70 p-3 text-center dark:border-neutral-800 dark:bg-neutral-800/40">
              <p className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                关于这个视频，问点什么。
              </p>
              <p className="mt-1 text-[11px] text-neutral-400 dark:text-neutral-500">
                支持精确定位、内容答疑、提取要点与章节总结
              </p>
              <button
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-xs font-medium text-neutral-700 shadow-sm transition-colors hover:bg-neutral-50 disabled:opacity-40 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700"
                onClick={() => tabId != null && chat.summarize(tabId)}
                disabled={!hasTranscript || tabId == null}
              >
                <span>总结成章节</span>
              </button>
            </div>
          </div>
        )}

        {chat.entries.map((entry, i) => (
          <Bubble key={i} entry={entry} onSeek={onSeek} onConfirm={chat.answerConfirm} />
        ))}

        {chat.error && (
          <div className="flex items-start gap-1.5 rounded-lg border border-red-200 bg-red-50 p-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
            <AlertCircleIcon className="w-3.5 h-3.5 shrink-0 text-red-500" />
            <span className="break-words">{chat.error}</span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <ChatInput chat={chat} tabId={tabId} />
    </div>
  );
}

function ChatInput({
  chat,
  tabId,
}: {
  chat: ReturnType<typeof useChat>;
  tabId: number | null;
}) {
  const [draft, setDraft] = useState('');

  const submit = () => {
    if (!draft.trim() || tabId == null || chat.streaming) return;
    chat.send(tabId, draft.trim());
    setDraft('');
  };

  const canSubmit = draft.trim().length > 0 && tabId != null && !chat.streaming;

  return (
    <div className="border-t border-neutral-200/80 p-2 dark:border-neutral-800">
      <div className="relative rounded-2xl border border-neutral-200 bg-neutral-50/90 p-2 transition-all focus-within:border-blue-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/20 dark:border-neutral-700/60 dark:bg-neutral-800/60 dark:focus-within:border-blue-500 dark:focus-within:bg-neutral-800">
        <textarea
          className="w-full resize-none bg-transparent pr-8 text-xs leading-relaxed text-neutral-800 placeholder:text-neutral-400 outline-none dark:text-neutral-100 dark:placeholder:text-neutral-500"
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
        <div className="flex items-center justify-between pt-1">
          <span className="text-[10px] text-neutral-400 dark:text-neutral-500">
            Enter 发送 · Shift+Enter 换行
          </span>
          {chat.streaming ? (
            <button
              className="flex h-6 w-6 items-center justify-center rounded-full bg-neutral-800 text-white transition-transform hover:bg-neutral-900 motion-safe:active:scale-95 motion-reduce:transform-none dark:bg-neutral-200 dark:text-neutral-900 dark:hover:bg-white"
              onClick={chat.abort}
              aria-label="停止"
              title="停止"
            >
              <StopIcon className="w-2.5 h-2.5" />
            </button>
          ) : (
            <button
              className={`flex h-6 w-6 items-center justify-center rounded-full transition-all ${
                canSubmit
                  ? 'bg-blue-600 text-white shadow-sm hover:bg-blue-500 motion-safe:active:scale-95 motion-reduce:transform-none'
                  : 'bg-neutral-200 text-neutral-400 dark:bg-neutral-700 dark:text-neutral-500 cursor-not-allowed'
              }`}
              onClick={submit}
              disabled={!canSubmit}
              aria-label="发送"
              title="发送"
            >
              <SendIcon className="w-3 h-3" />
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
        <div className="inline-block max-w-[85%] break-words rounded-2xl rounded-br-sm bg-blue-600 px-3 py-2 text-left text-xs leading-relaxed text-white shadow-sm">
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
        <div className="inline-block max-w-[85%] break-words rounded-2xl rounded-tl-sm border border-neutral-200/70 bg-neutral-100 px-3 py-2 text-left text-xs leading-relaxed text-neutral-800 shadow-sm dark:border-neutral-700/50 dark:bg-neutral-800 dark:text-neutral-100">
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
    <span className="ml-0.5 inline-block h-3.5 w-[2px] translate-y-[2px] bg-blue-600 animate-pulse motion-reduce:animate-none dark:bg-blue-400" />
  );
}

function Waiting() {
  return (
    <div className="flex items-center gap-2 py-1 text-xs text-neutral-400 dark:text-neutral-500">
      <div className="flex items-center gap-1">
        <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-dot-1" />
        <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-dot-2" />
        <span className="h-1.5 w-1.5 rounded-full bg-blue-500 animate-dot-3" />
      </div>
      <span>正在思考…</span>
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
    <div className="rounded-xl border border-neutral-200/80 bg-neutral-50/80 text-xs dark:border-neutral-800 dark:bg-neutral-800/60">
      <button
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-neutral-500 hover:text-neutral-800 dark:text-neutral-400 dark:hover:text-neutral-200"
        onClick={() => setOverride(!open)}
      >
        <ChevronRightIcon
          className={`w-3.5 h-3.5 text-neutral-400 motion-safe:transition-transform motion-reduce:transition-none ${
            open ? 'rotate-90' : ''
          }`}
        />
        <span className="font-medium">{answering ? '思考过程' : '正在思考…'}</span>
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-neutral-200/60 px-2.5 py-2 font-mono text-xs leading-normal break-all text-neutral-600 dark:border-neutral-800 dark:text-neutral-400"
        >
          {text}
        </div>
      )}
    </div>
  );
}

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

  const statusIcon =
    tool.status === 'error' ? (
      <XIcon className="w-3.5 h-3.5 text-red-500" />
    ) : tool.status === 'running' ? (
      <span className="h-2 w-2 rounded-full bg-blue-500 animate-pulse motion-reduce:animate-none" />
    ) : waiting ? (
      <AlertCircleIcon className="w-3.5 h-3.5 text-amber-500" />
    ) : (
      <CheckIcon className="w-3.5 h-3.5 text-emerald-500" />
    );

  return (
    <div
      className={`rounded-xl border text-xs transition-colors ${
        waiting
          ? 'border-amber-300 bg-amber-50/70 dark:border-amber-700/80 dark:bg-amber-950/40'
          : 'border-neutral-200/80 bg-neutral-50/80 dark:border-neutral-800 dark:bg-neutral-800/60'
      }`}
    >
      <button
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-neutral-100/70 dark:hover:bg-neutral-800/60"
        onClick={() => setOpen(!open)}
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{statusIcon}</span>
        <span className="truncate font-mono text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
          {tool.display ?? tool.name}
        </span>
        <span className="truncate text-[11px] text-neutral-400 dark:text-neutral-500">
          {summarizeArgs(tool.args)}
        </span>
        <span className="ml-auto shrink-0 text-neutral-400 dark:text-neutral-500">
          <ChevronRightIcon
            className={`w-3 h-3 motion-safe:transition-transform motion-reduce:transition-none ${
              open ? 'rotate-90' : ''
            }`}
          />
        </span>
      </button>

      {open && (
        <div className="space-y-1.5 border-t border-neutral-200/60 px-2.5 py-2 font-mono text-xs leading-normal break-all dark:border-neutral-800">
          <Snippet label="参数" body={prettyJson(tool.args)} />
          {tool.preview != null && <Snippet label="结果" body={tool.preview} />}
        </div>
      )}

      {waiting && (
        <div className="border-t border-amber-200/80 p-2 dark:border-amber-800/80">
          <p className="text-xs text-amber-900 leading-snug dark:text-amber-200">
            {tool.write ? '这个调用会改动对方的数据，确定执行？' : '确定执行这个调用？'}
          </p>
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              className="shrink-0 rounded-md border border-neutral-300 px-2.5 py-1 text-xs text-neutral-700 hover:bg-neutral-100 active:bg-neutral-200 dark:border-neutral-600 dark:text-neutral-300 dark:hover:bg-neutral-800"
              onClick={() => onConfirm(tool.id, false)}
            >
              拒绝
            </button>
            <button
              className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-500 active:bg-amber-700"
              onClick={() => onConfirm(tool.id, true)}
            >
              允许
            </button>
          </div>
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
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-neutral-600 dark:text-neutral-300">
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
      <div className="h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
        <div
          className="h-full rounded-full bg-blue-500 transition-all motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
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
            className="mx-0.5 inline-flex items-center gap-0.5 rounded-full border border-blue-200/80 bg-blue-50/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100 hover:text-blue-900 motion-safe:hover:scale-[1.03] motion-safe:active:scale-95 motion-reduce:transform-none dark:border-blue-800/80 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-900/80"
            onClick={() => onSeek(ms)}
            title={`点击跳转至 ${stamp![1]}`}
          >
            <PlaySmallIcon className="w-2 h-2 shrink-0 fill-current opacity-80" />
            <span>{stamp![1]}</span>
          </button>
        );
      })}
    </>
  );
}

/* ----------------------------------------------------------- transcript */

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <label className="inline-flex cursor-pointer select-none items-center gap-2">
      <span className="relative inline-flex items-center">
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span className="h-4 w-7 rounded-full bg-neutral-300 transition-colors peer-checked:bg-blue-600 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500/40 dark:bg-neutral-700 dark:peer-checked:bg-blue-500" />
        <span className="absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-white motion-safe:transition-transform motion-reduce:transition-none peer-checked:translate-x-3 dark:bg-neutral-100" />
      </span>
      <span className="text-xs text-neutral-600 dark:text-neutral-400">{label}</span>
    </label>
  );
}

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
    return <p className="p-3 text-xs text-neutral-500 dark:text-neutral-400">还没有加载字幕。</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between border-b border-neutral-200/80 px-3 py-1.5 dark:border-neutral-800">
        <Switch checked={follow} onChange={setFollow} label="跟随播放" />
        <span className="text-[11px] text-neutral-400 dark:text-neutral-500">
          共 {cues.length} 句
        </span>
      </div>
      <div className="flex-1 overflow-y-auto">
        {cues.map((cue) => {
          const isActive = cue.idx === activeIdx;
          return (
            <button
              key={cue.idx}
              ref={isActive ? activeRef : undefined}
              className={`flex w-full items-start gap-2.5 px-3 py-1.5 text-left transition-colors hover:bg-neutral-100/80 dark:hover:bg-neutral-800/70 ${
                isActive
                  ? 'border-l-[3px] border-blue-600 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/40'
                  : 'border-l-[3px] border-transparent'
              }`}
              onClick={() => onSeek(cue.fromMs)}
            >
              <span
                className={`shrink-0 font-mono text-xs ${
                  isActive
                    ? 'font-semibold text-blue-600 dark:text-blue-400'
                    : 'text-neutral-400 dark:text-neutral-500'
                }`}
              >
                {formatTimestamp(cue.fromMs)}
              </span>
              <span
                className={`text-xs leading-relaxed ${
                  isActive
                    ? 'font-medium text-neutral-900 dark:text-neutral-100'
                    : 'text-neutral-700 dark:text-neutral-300'
                }`}
              >
                {cue.content}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
