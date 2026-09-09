import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHAT_PORT,
  send as sendMessage,
  type ChatAttachment,
  type ChatPortCommand,
  type ChatPortEvent,
  type ConversationMessage,
} from '@/core/messaging';

export interface ToolRun {
  id: string;
  name: string;
  /** Raw JSON as the model produced it; the UI pretty-prints on expand. */
  args: string;
  /** `confirm` means an MCP call is blocked waiting for the user. */
  status: 'running' | 'confirm' | 'ok' | 'error';
  preview?: string;
  /** Set on a `confirm` step: "server · tool", and whether it writes. */
  display?: string;
  write?: boolean;
}

export interface ChatEntry {
  role: 'user' | 'assistant';
  text: string;
  /** Reasoning tokens, if the model emits any. Rendered folded away. */
  attachments?: ChatAttachment[];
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
export function useChat(sessionId?: string | null, tabId?: number | null) {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const streamingRef = useRef(false);
  const activeSessionRef = useRef<string | null>(sessionId ?? null);
  const restorationGenerationRef = useRef(0);
  const restoredGenerationRef = useRef(0);
  const restorationPendingRef = useRef(Boolean(sessionId));
  const activeTurnRef = useRef<{ sessionId: string | null; turnId: string } | null>(null);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readySessionId, setReadySessionId] = useState<string | null>(sessionId ?? null);

  // Keep the event and command guards current during the render in which a
  // session changes. This closes the small window before the effects below
  // run where an old turn could otherwise be sent or applied.
  const currentSessionId = sessionId ?? null;
  if (activeSessionRef.current !== currentSessionId) {
    activeSessionRef.current = currentSessionId;
    restorationGenerationRef.current += 1;
    restoredGenerationRef.current = 0;
    restorationPendingRef.current = Boolean(currentSessionId);
    activeTurnRef.current = null;
  }

  const setStreamingBoth = useCallback((value: boolean) => {
    streamingRef.current = value;
    setStreaming(value);
  }, []);

  const loadMessages = useCallback(async (id: string, generation: number) => {
    try {
      const messages: ConversationMessage[] = await sendMessage({
        type: 'GET_CONVERSATION_MESSAGES',
        conversationId: id,
      });

      if (activeSessionRef.current !== id || restorationGenerationRef.current !== generation) return;

      setEntries(
        messages.map((message) => ({
          role: message.role === 'user' ? 'user' : 'assistant',
          text: message.content,
          reasoning: message.reasoning || '',
          tools: message.toolName
            ? [{ id: message.id, name: message.toolName, args: '', status: 'ok' as const, preview: message.toolPreview }]
            : [],
          progress: null,
          pending: message.status === 'interrupted',
        })),
      );
    } catch (loadError) {
      console.error('[vsub] failed to load session messages', loadError);
    } finally {
      if (activeSessionRef.current === id && restorationGenerationRef.current === generation) {
        restoredGenerationRef.current = generation;
        restorationPendingRef.current = false;
        setReadySessionId(id);
      }
    }
  }, []);

  const beginRestoration = useCallback((id: string) => {
    const generation = restorationGenerationRef.current + 1;
    activeSessionRef.current = id;
    restorationGenerationRef.current = generation;
    restoredGenerationRef.current = 0;
    restorationPendingRef.current = true;
    return generation;
  }, []);

  const isRestored = useCallback(() => {
    return (
      !restorationPendingRef.current &&
      restoredGenerationRef.current === restorationGenerationRef.current &&
      activeSessionRef.current === currentSessionId
    );
  }, [currentSessionId]);

  // This is derived from both the current render's session id and the
  // restoration refs. Deriving it here (rather than waiting for the effect
  // that starts restoration) makes a newly-selected session unready during
  // the render in which its id changes.
  const ready =
    currentSessionId == null
      ? readySessionId == null && !restorationPendingRef.current
      : readySessionId === currentSessionId && isRestored();

  const isCurrentEvent = useCallback((event: ChatPortEvent) => {
    if (event.sessionId !== undefined && event.sessionId !== activeSessionRef.current) return false;
    const activeTurn = activeTurnRef.current;
    if (event.turnId !== undefined && (!activeTurn || event.turnId !== activeTurn.turnId)) return false;
    return true;
  }, []);

  const post = useCallback((command: ChatPortCommand) => {
    portRef.current?.postMessage(command);
  }, []);

  useEffect(() => {
    const port = chrome.runtime.connect({ name: CHAT_PORT });
    portRef.current = port;

    const handleMessage = (event: ChatPortEvent) => {
      if (!isCurrentEvent(event)) return;

      switch (event.type) {
        case 'delta':
          setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, text: entry.text + event.text })));
          break;
        case 'reasoning':
          setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, reasoning: entry.reasoning + event.text })));
          break;
        case 'tool-start':
          setEntries((prev) =>
            patchLast(prev, (entry) => ({
              ...entry,
              tools: [
                ...entry.tools,
                { id: event.id, name: event.name, args: event.args, status: 'running' as const },
              ],
            })),
          );
          break;
        case 'tool-confirm':
          setEntries((prev) =>
            patchLast(prev, (entry) => ({
              ...entry,
              tools: entry.tools.map((tool) =>
                tool.id === event.id
                  ? { ...tool, status: 'confirm' as const, display: event.display, write: event.write }
                  : tool,
              ),
            })),
          );
          break;
        case 'tool-end':
          setEntries((prev) =>
            patchLast(prev, (entry) => ({
              ...entry,
              tools: entry.tools.map((tool) =>
                tool.id === event.id
                  ? { ...tool, status: event.ok ? ('ok' as const) : ('error' as const), preview: event.preview }
                  : tool,
              ),
            })),
          );
          break;
        case 'progress':
          setEntries((prev) =>
            patchLast(prev, (entry) => ({ ...entry, progress: { done: event.done, total: event.total } })),
          );
          break;
        case 'done':
          setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
          activeTurnRef.current = null;
          setStreamingBoth(false);
          break;
        case 'error':
          setError(event.message);
          setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
          activeTurnRef.current = null;
          setStreamingBoth(false);
          break;
      }
    };

    const handleDisconnect = () => {
      portRef.current = null;
      if (streamingRef.current) {
        setError('与扩展的连接断开了，重新打开侧栏再试一次。');
      }
      setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
      activeTurnRef.current = null;
      setStreamingBoth(false);
    };

    port.onMessage.addListener(handleMessage);
    port.onDisconnect.addListener(handleDisconnect);

    return () => {
      port.onMessage.removeListener(handleMessage);
      port.onDisconnect.removeListener(handleDisconnect);
      if (portRef.current === port) portRef.current = null;
      activeTurnRef.current = null;
      port.disconnect();
    };
  }, [isCurrentEvent, setStreamingBoth]);

  useEffect(() => {
    if (!sessionId) {
      setEntries([]);
      activeTurnRef.current = null;
      restorationPendingRef.current = false;
      restoredGenerationRef.current = restorationGenerationRef.current;
      setReadySessionId(null);
      setStreamingBoth(false);
      return;
    }

    const generation = beginRestoration(sessionId);
    setReadySessionId(null);
    setEntries([]);
    activeTurnRef.current = null;
    setStreamingBoth(false);
    void loadMessages(sessionId, generation);
    if (tabId != null) {
      post({ type: 'attach', sessionId, tabId });
    }
  }, [sessionId, tabId, beginRestoration, loadMessages, post, setStreamingBoth]);

  const start = useCallback(
    (text: string, command: ChatPortCommand, attachments?: ChatAttachment[]) => {
      if (!isRestored()) {
        setError('会话还在加载，请稍后再试。');
        return;
      }

      setError(null);
      if (command.type === 'send' || command.type === 'summarize') {
        if (!command.turnId) {
          setError('无法开始这次请求，请稍后再试。');
          return;
        }
        activeTurnRef.current = { sessionId: activeSessionRef.current, turnId: command.turnId };
      }
      setStreamingBoth(true);
      setEntries((prev) => [
        ...prev,
        { role: 'user', text, attachments, reasoning: '', tools: [], progress: null, pending: false },
        { role: 'assistant', text: '', reasoning: '', tools: [], progress: null, pending: true },
      ]);
      post(command);
    },
    [isRestored, post, setStreamingBoth],
  );

  const send = useCallback(
    (targetTabId: number, text: string, attachments?: ChatAttachment[]) => {
      start(
        text,
        {
          type: 'send',
          tabId: targetTabId,
          text,
          sessionId: activeSessionRef.current ?? undefined,
          turnId: crypto.randomUUID(),
          attachments,
        },
        attachments,
      );
    },
    [start],
  );

  const summarize = useCallback(
    (targetTabId: number) => {
      start('把这个视频总结成章节。', {
        type: 'summarize',
        tabId: targetTabId,
        sessionId: activeSessionRef.current ?? undefined,
        turnId: crypto.randomUUID(),
      });
    },
    [start],
  );

  const answerConfirm = useCallback(
    (id: string, ok: boolean) => {
      post({
        type: 'confirm',
        id,
        ok,
        sessionId: activeSessionRef.current ?? undefined,
        turnId: activeTurnRef.current?.turnId,
      });
      setEntries((prev) =>
        patchLast(prev, (entry) => ({
          ...entry,
          tools: entry.tools.map((tool) => (tool.id === id ? { ...tool, status: 'running' as const } : tool)),
        })),
      );
    },
    [post],
  );

  const abort = useCallback(() => {
    post({
      type: 'abort',
      sessionId: activeSessionRef.current ?? undefined,
      turnId: activeTurnRef.current?.turnId,
    });
    activeTurnRef.current = null;
    setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
    setStreamingBoth(false);
  }, [post, setStreamingBoth]);

  const reload = useCallback(() => {
    if (!sessionId) return;
    const generation = beginRestoration(sessionId);
    void loadMessages(sessionId, generation);
  }, [beginRestoration, loadMessages, sessionId]);

  return {
    entries,
    streaming,
    ready,
    restoring: !ready,
    error,
    send,
    summarize,
    abort,
    answerConfirm,
    reload: sessionId ? reload : undefined,
  };
}

/** Every stream event lands on the entry currently being written. */
function patchLast(entries: ChatEntry[], patch: (entry: ChatEntry) => ChatEntry): ChatEntry[] {
  if (entries.length === 0) return entries;
  const last = entries[entries.length - 1]!;
  return [...entries.slice(0, -1), patch(last)];
}
