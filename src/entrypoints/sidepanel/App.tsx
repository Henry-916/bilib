import { useEffect, useMemo, useRef, useState } from 'react';
import { activeCueIndex, formatTimestamp, parseTimestamp } from '@/core/transcript';
import { send, type FetchFailure } from '@/core/messaging';
import { useVideoState } from './useVideoState';
import { useChat, type ChatEntry } from './useChat';

type Tab = 'chat' | 'transcript';

export function App() {
  const { tabId, state, loading, failure, fetchTranscript, seek } = useVideoState();
  const chat = useChat();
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
    if (!autoFetch || !vid || state.transcript || loading || failure) return;
    if (attempted.current === vid) return;
    attempted.current = vid;
    void fetchTranscript();
  }, [autoFetch, state.video?.vid, state.transcript, loading, failure, fetchTranscript]);

  return (
    <div className="flex h-screen flex-col bg-white text-sm text-neutral-900 dark:bg-neutral-900 dark:text-neutral-100">
      <header className="border-b border-neutral-200 px-3 py-2 dark:border-neutral-700">
        <div className="truncate font-medium" title={state.video?.title}>
          {state.video?.title ?? 'No video on this tab'}
        </div>
        <div className="mt-1 flex items-center gap-2 text-xs text-neutral-500">
          <span>
            {state.transcript
              ? `${state.transcript.cues.length} lines · ${state.transcript.lang}`
              : 'No transcript'}
          </span>
          <button
            className="rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-40 dark:border-neutral-600 dark:hover:bg-neutral-800"
            onClick={() => void fetchTranscript(state.transcript != null)}
            disabled={!hasVideo || loading}
          >
            {loading ? 'Loading…' : state.transcript ? 'Reload' : 'Get subtitles'}
          </button>
          <button
            className="ml-auto rounded border border-neutral-300 px-1.5 py-0.5 hover:bg-neutral-100 dark:border-neutral-600 dark:hover:bg-neutral-800"
            onClick={() => void chrome.runtime.openOptionsPage()}
          >
            Settings
          </button>
        </div>
        {failure && <FailureNote reason={failure} />}
      </header>

      <nav className="flex border-b border-neutral-200 dark:border-neutral-700">
        {(['chat', 'transcript'] as const).map((name) => (
          <button
            key={name}
            className={`flex-1 px-3 py-1.5 capitalize ${
              tab === name
                ? 'border-b-2 border-blue-500 font-medium'
                : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200'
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

function FailureNote({ reason }: { reason: FetchFailure }) {
  const message: Record<FetchFailure, string> = {
    'no-video': 'No playing video found on this page.',
    'no-subtitles': 'This video has no subtitles available.',
    'login-required': 'Sign in to Bilibili in this browser — subtitles are only served to logged-in users.',
    'unsupported-site': 'This page is not supported yet.',
    'network-error': 'Could not fetch subtitles. Check the service worker console for details.',
  };
  return (
    <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200">
      {message[reason]}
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
          <div className="space-y-2 text-neutral-500">
            <p>Ask anything about this video.</p>
            <button
              className="rounded border border-neutral-300 px-2 py-1 text-xs disabled:opacity-40 dark:border-neutral-600"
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
          <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950 dark:text-red-200">
            {chat.error}
          </p>
        )}
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-neutral-200 p-2 dark:border-neutral-700">
        <textarea
          className="w-full resize-none rounded border border-neutral-300 bg-transparent p-2 outline-none focus:border-blue-500 dark:border-neutral-600"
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
            <button className="rounded border border-neutral-300 px-2 py-1 text-xs dark:border-neutral-600" onClick={chat.abort}>
              Stop
            </button>
          ) : (
            <button
              className="rounded bg-blue-600 px-3 py-1 text-xs text-white disabled:opacity-40"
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
  const isUser = entry.role === 'user';
  return (
    <div className={isUser ? 'text-right' : ''}>
      {entry.tools.length > 0 && (
        <div className="mb-1 text-xs text-neutral-400">{entry.tools.join(' · ')}</div>
      )}
      <div
        className={`inline-block max-w-[92%] whitespace-pre-wrap rounded-lg px-2.5 py-1.5 text-left ${
          isUser ? 'bg-blue-600 text-white' : 'bg-neutral-100 dark:bg-neutral-800'
        }`}
      >
        {isUser ? entry.text : <Timestamped text={entry.text} onSeek={onSeek} />}
      </div>
    </div>
  );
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
            className="mx-0.5 rounded bg-blue-100 px-1 font-mono text-xs text-blue-800 hover:bg-blue-200 dark:bg-blue-900 dark:text-blue-100"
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
    return <p className="p-3 text-neutral-500">No transcript loaded.</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <label className="flex items-center gap-1.5 border-b border-neutral-200 px-3 py-1 text-xs text-neutral-500 dark:border-neutral-700">
        <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
        Follow playback
      </label>
      <div className="flex-1 overflow-y-auto">
        {cues.map((cue) => (
          <button
            key={cue.idx}
            ref={cue.idx === activeIdx ? activeRef : undefined}
            className={`flex w-full gap-2 px-3 py-1 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800 ${
              cue.idx === activeIdx ? 'bg-blue-50 dark:bg-blue-950' : ''
            }`}
            onClick={() => onSeek(cue.fromMs)}
          >
            <span className="shrink-0 font-mono text-xs text-neutral-400">
              {formatTimestamp(cue.fromMs)}
            </span>
            <span>{cue.content}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
