import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAT_PORT, type ChatPortCommand, type ChatPortEvent } from '@/core/messaging';

export interface ToolRun {
  id: string;
  name: string;
  /** Raw JSON as the model produced it; the UI pretty-prints on expand. */
  args: string;
  status: 'running' | 'ok' | 'error';
  preview?: string;
}

export interface ChatEntry {
  role: 'user' | 'assistant';
  text: string;
  /** Reasoning tokens, if the model emits any. Rendered folded away. */
  reasoning: string;
  tools: ToolRun[];
  /** Set only by the summarize command, which reports map-reduce progress. */
  progress: { done: number; total: number } | null;
  /** True while the worker is still writing into this entry. */
  pending: boolean;
}

/**
 * Chat over a long-lived Port.
 *
 * Beyond streaming, the open port is what keeps the MV3 service worker alive
 * while a reply is in flight — a one-shot sendMessage would let the worker be
 * evicted mid-response.
 */
export function useChat() {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The disconnect handler needs to know whether a reply was in flight, and it
  // must not re-subscribe the port every time `streaming` flips.
  const streamingRef = useRef(false);
  const setStreamingBoth = useCallback((value: boolean) => {
    streamingRef.current = value;
    setStreaming(value);
  }, []);

  useEffect(() => {
    const port = chrome.runtime.connect({ name: CHAT_PORT });
    portRef.current = port;

    port.onMessage.addListener((event: ChatPortEvent) => {
      switch (event.type) {
        case 'delta':
          setEntries((prev) => patchLast(prev, (e) => ({ ...e, text: e.text + event.text })));
          break;
        case 'reasoning':
          setEntries((prev) =>
            patchLast(prev, (e) => ({ ...e, reasoning: e.reasoning + event.text })),
          );
          break;
        case 'tool-start':
          setEntries((prev) =>
            patchLast(prev, (e) => ({
              ...e,
              tools: [
                ...e.tools,
                { id: event.id, name: event.name, args: event.args, status: 'running' as const },
              ],
            })),
          );
          break;
        case 'tool-end':
          setEntries((prev) =>
            patchLast(prev, (e) => ({
              ...e,
              tools: e.tools.map((t) =>
                t.id === event.id
                  ? { ...t, status: event.ok ? ('ok' as const) : ('error' as const), preview: event.preview }
                  : t,
              ),
            })),
          );
          break;
        case 'progress':
          setEntries((prev) =>
            patchLast(prev, (e) => ({ ...e, progress: { done: event.done, total: event.total } })),
          );
          break;
        case 'done':
          setEntries((prev) => patchLast(prev, (e) => ({ ...e, pending: false })));
          setStreamingBoth(false);
          break;
        case 'error':
          setError(event.message);
          setEntries((prev) => patchLast(prev, (e) => ({ ...e, pending: false })));
          setStreamingBoth(false);
          break;
        default:
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      portRef.current = null;
      // A disconnect mid-reply means the worker died or was reloaded. Say so
      // rather than leaving a half-written bubble with no explanation.
      if (streamingRef.current) {
        setError('The connection to the extension dropped. Reopen the panel and try again.');
      }
      setEntries((prev) => patchLast(prev, (e) => ({ ...e, pending: false })));
      setStreamingBoth(false);
    });

    return () => port.disconnect();
  }, [setStreamingBoth]);

  const post = useCallback((command: ChatPortCommand) => {
    portRef.current?.postMessage(command);
  }, []);

  const start = useCallback(
    (userText: string, command: ChatPortCommand) => {
      setError(null);
      setStreamingBoth(true);
      setEntries((prev) => [
        ...prev,
        { role: 'user', text: userText, reasoning: '', tools: [], progress: null, pending: false },
        { role: 'assistant', text: '', reasoning: '', tools: [], progress: null, pending: true },
      ]);
      post(command);
    },
    [post, setStreamingBoth],
  );

  const send = useCallback(
    (tabId: number, text: string) => start(text, { type: 'send', tabId, text }),
    [start],
  );

  const summarize = useCallback(
    (tabId: number) => start('Summarize this video into chapters.', { type: 'summarize', tabId }),
    [start],
  );

  const abort = useCallback(() => {
    post({ type: 'abort' });
    setEntries((prev) => patchLast(prev, (e) => ({ ...e, pending: false })));
    setStreamingBoth(false);
  }, [post, setStreamingBoth]);

  return { entries, streaming, error, send, summarize, abort };
}

/** Every stream event lands on the entry currently being written. */
function patchLast(entries: ChatEntry[], patch: (entry: ChatEntry) => ChatEntry): ChatEntry[] {
  if (entries.length === 0) return entries;
  const last = entries[entries.length - 1]!;
  return [...entries.slice(0, -1), patch(last)];
}
