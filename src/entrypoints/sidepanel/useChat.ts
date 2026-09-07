import { useCallback, useEffect, useRef, useState } from 'react';
import { CHAT_PORT, type ChatPortCommand, type ChatPortEvent } from '@/core/messaging';

export interface ChatEntry {
  role: 'user' | 'assistant';
  text: string;
  tools: string[];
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

  useEffect(() => {
    const port = chrome.runtime.connect({ name: CHAT_PORT });
    portRef.current = port;

    port.onMessage.addListener((event: ChatPortEvent) => {
      switch (event.type) {
        case 'delta':
          setEntries((prev) => appendToLast(prev, event.text));
          break;
        case 'tool-start':
          setEntries((prev) => withTool(prev, event.name));
          break;
        case 'done':
          setStreaming(false);
          break;
        case 'error':
          setError(event.message);
          setStreaming(false);
          break;
        default:
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      portRef.current = null;
      setStreaming(false);
    });

    return () => port.disconnect();
  }, []);

  const post = useCallback((command: ChatPortCommand) => {
    portRef.current?.postMessage(command);
  }, []);

  const send = useCallback(
    (tabId: number, text: string) => {
      setError(null);
      setStreaming(true);
      setEntries((prev) => [
        ...prev,
        { role: 'user', text, tools: [] },
        { role: 'assistant', text: '', tools: [] },
      ]);
      post({ type: 'send', tabId, text });
    },
    [post],
  );

  const summarize = useCallback(
    (tabId: number) => {
      setError(null);
      setStreaming(true);
      setEntries((prev) => [
        ...prev,
        { role: 'user', text: 'Summarize this video into chapters.', tools: [] },
        { role: 'assistant', text: '', tools: [] },
      ]);
      post({ type: 'summarize', tabId });
    },
    [post],
  );

  const abort = useCallback(() => {
    post({ type: 'abort' });
    setStreaming(false);
  }, [post]);

  return { entries, streaming, error, send, summarize, abort };
}

function appendToLast(entries: ChatEntry[], text: string): ChatEntry[] {
  if (entries.length === 0) return entries;
  const last = entries[entries.length - 1]!;
  return [...entries.slice(0, -1), { ...last, text: last.text + text }];
}

function withTool(entries: ChatEntry[], name: string): ChatEntry[] {
  if (entries.length === 0) return entries;
  const last = entries[entries.length - 1]!;
  return [...entries.slice(0, -1), { ...last, tools: [...last.tools, name] }];
}
