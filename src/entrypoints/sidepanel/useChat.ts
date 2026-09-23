import { useCallback, useEffect, useRef, useState } from 'react';
import type { MessageReference } from '@/core/references';
import {
  CHAT_PORT,
  send as sendMessage,
  type ChatAttachment,
  type ChatPortCommand,
  type ChatPortEvent,
  type ConversationMessage,
} from '@/core/messaging';
import { buildAnchoredText } from '@/core/transcript';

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
  references: MessageReference[];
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
  // Read by the reconnect path, which has to re-attach without re-running the
  // effect that owns the port every time the active tab changes.
  const tabIdRef = useRef<number | null>(tabId ?? null);
  tabIdRef.current = tabId ?? null;
  const streamingRef = useRef(false);
  const activeSessionRef = useRef<string | null>(sessionId ?? null);
  const restorationGenerationRef = useRef(0);
  const restoredGenerationRef = useRef(0);
  const restorationPendingRef = useRef(Boolean(sessionId));
  const activeTurnRef = useRef<{ sessionId: string | null; turnId: string } | null>(null);
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restorationErrorState, setRestorationErrorState] = useState<{ sessionId: string; message: string } | null>(null);
  const [readySessionId, setReadySessionId] = useState<string | null>(sessionId ?? null);

  // Keep the event and command guards current during the render in which a
  // session changes. This closes the small window before the effects below
  // run where an old turn could otherwise be sent or applied.
  const currentSessionId = sessionId ?? null;
  const restorationError =
    restorationErrorState && restorationErrorState.sessionId === currentSessionId
      ? restorationErrorState.message
      : null;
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
          pending: false,
          references:
            message.role === 'assistant'
              ? appendAndDedupeReferences([], message.references)
              : [],
        })),
      );

      setRestorationErrorState(null);
      setError((prev) => (prev === '加载会话历史失败，请稍后重试。' ? null : prev));
      restoredGenerationRef.current = generation;
      restorationPendingRef.current = false;
      setReadySessionId(id);
    } catch (loadError) {
      console.error('[vsub] failed to load session messages', loadError);
      if (activeSessionRef.current === id && restorationGenerationRef.current === generation) {
        const message = '加载会话历史失败，请稍后重试。';
        setRestorationErrorState({ sessionId: id, message });
        setError(message);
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

  // Installed by the port effect below; reconnects on demand.
  const reconnectRef = useRef<() => chrome.runtime.Port | null>(() => null);

  /**
   * Returns false when the command could not be delivered.
   *
   * Reconnects on demand rather than reporting a dead port. Optional chaining
   * used to swallow the failure entirely, so after a single service-worker
   * eviction every send, abort and confirm vanished and the panel sat on
   * "正在思考…" forever with nothing in the console.
   *
   * On demand, and not on a timer: Chrome terminates a worker holding an open
   * port after about five minutes, and an eager retry loop would immediately
   * wake it again — keeping the worker alive for as long as the panel is open,
   * which is the very thing the direct content-script poll avoids.
   */
  const post = useCallback((command: ChatPortCommand) => {
    let port = portRef.current;
    if (!port) port = reconnectRef.current();
    if (!port) return false;
    try {
      port.postMessage(command);
      return true;
    } catch {
      // Torn down between the null check and the send. One more try on a
      // freshly opened port, then give up and let the caller report it.
      portRef.current = null;
      const retry = reconnectRef.current();
      if (!retry) return false;
      try {
        retry.postMessage(command);
        return true;
      } catch {
        portRef.current = null;
        return false;
      }
    }
  }, []);

  useEffect(() => {
    // The worker can be evicted at any time, taking the port with it. Without
    // a way back the panel is dead for the rest of its life: `post` has
    // nothing to send on and every later message is dropped in silence.
    let disposed = false;
    let current: chrome.runtime.Port | null = null;
    let currentCleanup: (() => void) | null = null;

    const handleMessage = (event: ChatPortEvent) => {
      if (disposed) return;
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
        case 'references':
          setEntries((prev) =>
            patchLast(prev, (entry) => {
              if (entry.role !== 'assistant' || !entry.pending) return entry;
              return {
                ...entry,
                references: appendAndDedupeReferences(entry.references, event.references),
              };
            }),
          );
          break;
        case 'done':
          setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
          activeTurnRef.current = null;
          setStreamingBoth(false);
          break;
        case 'error':
          setError(event.message);
          setEntries((prev) =>
            patchLast(prev, (entry) => ({
              ...entry,
              pending: false,
              ...(event.code === 'turn-revoked' ? { references: [] } : {}),
            })),
          );
          activeTurnRef.current = null;
          setStreamingBoth(false);
          break;
      }
    };

    function connect(): chrome.runtime.Port | null {
      if (disposed) return null;

      let port: chrome.runtime.Port;
      try {
        // Throws synchronously with "Extension context invalidated" after the
        // extension reloads. Callers treat null as "could not send".
        port = chrome.runtime.connect({ name: CHAT_PORT });
      } catch {
        return null;
      }

      current = port;
      portRef.current = port;

      const handleDisconnect = () => {
        if (disposed || portRef.current !== port) return;

        portRef.current = null;
        if (current === port) {
          current = null;
          currentCleanup = null;
        }

        // A turn that was in flight cannot be resumed — the worker's half is
        // gone — so surface it. An idle disconnect is routine MV3 behaviour and
        // the user never needs to hear about it.
        if (streamingRef.current) {
          setError('与扩展的连接断开了，刚才那次回答没有完成，请重新发送。');
        }
        setEntries((prev) => patchLast(prev, (entry) => ({ ...entry, pending: false })));
        activeTurnRef.current = null;
        setStreamingBoth(false);

        // Deliberately no reconnect here. An idle disconnect is ordinary MV3
        // behaviour, and `post` opens a new port the moment there is something
        // to say.
      };

      const handlePortMessage = (event: ChatPortEvent) => {
        if (disposed || portRef.current !== port) return;
        handleMessage(event);
      };

      port.onMessage.addListener(handlePortMessage);
      port.onDisconnect.addListener(handleDisconnect);

      currentCleanup = () => {
        try {
          port.onMessage.removeListener?.(handlePortMessage);
          port.onDisconnect.removeListener?.(handleDisconnect);
        } catch {
          // ignore
        }
      };

      // Re-bind the session on the new port, or the worker has no idea which
      // conversation this panel is looking at and cannot restore its history.
      const sessionToAttach = activeSessionRef.current;
      if (sessionToAttach) {
        const tab = tabIdRef.current;
        const command: ChatPortCommand =
          tab != null ? { type: 'attach', sessionId: sessionToAttach, tabId: tab } : { type: 'attach', sessionId: sessionToAttach };
        try {
          port.postMessage(command);
        } catch {
          // The command that follows will report the failure.
        }
      }
      return port;
    }

    reconnectRef.current = connect;
    connect();

    return () => {
      disposed = true;
      const port = current;
      current = null;
      currentCleanup?.();
      currentCleanup = null;
      if (port) {
        if (portRef.current === port) portRef.current = null;
        try {
          port.disconnect();
        } catch {
          // ignore
        }
      }
      activeTurnRef.current = null;
    };
  }, [isCurrentEvent, setStreamingBoth]);

  // Resetting the visible conversation belongs to the *session* changing, and
  // nothing else. `tabId` used to be a dependency here, and since the panel
  // tracks the active tab, switching browser tabs mid-answer wiped the
  // entries, cleared `activeTurnRef` — so every later delta was discarded as
  // stale — and lost the reply for good when history was off.
  useEffect(() => {
    if (!sessionId) {
      setEntries([]);
      activeTurnRef.current = null;
      restorationPendingRef.current = false;
      restoredGenerationRef.current = restorationGenerationRef.current;
      setReadySessionId(null);
      setStreamingBoth(false);
      setRestorationErrorState(null);
      setError(null);
      return;
    }

    const generation = beginRestoration(sessionId);
    setReadySessionId(null);
    setEntries([]);
    activeTurnRef.current = null;
    setStreamingBoth(false);
    setRestorationErrorState(null);
    setError(null);
    void loadMessages(sessionId, generation);
  }, [sessionId, beginRestoration, loadMessages, setStreamingBoth]);

  // Telling the worker which session to work against is cheap and idempotent,
  // so it can track `sessionId`/`tabId` on its own without touching state. The
  // tab is a hint, not a requirement: a session with no live video tab still
  // needs binding, so we attach either way and simply omit `tabId` when absent.
  useEffect(() => {
    if (!sessionId) return;
    const command: ChatPortCommand =
      tabId != null ? { type: 'attach', sessionId, tabId } : { type: 'attach', sessionId };
    post(command);
  }, [sessionId, tabId, post]);

  const start = useCallback(
    (text: string, command: ChatPortCommand, attachments?: ChatAttachment[]) => {
      if (!isRestored()) {
        setError((prev) => prev || '会话还在加载，请稍后再试。');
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
      const userEntry: ChatEntry = {
        role: 'user',
        text,
        attachments,
        reasoning: '',
        tools: [],
        progress: null,
        pending: false,
        references: [],
      };

      if (!post(command)) {
        // No live port. Keep the user's message in the transcript anyway: the
        // composer has already cleared the draft and the screenshot, so
        // dropping it here would lose both with nothing to recover them from.
        activeTurnRef.current = null;
        setEntries((prev) => [...prev, userEntry]);
        setError('没能连上扩展后台，这条消息没有发出去，请稍后重新发送。');
        return;
      }

      setStreamingBoth(true);
      setEntries((prev) => [
        ...prev,
        userEntry,
        { role: 'assistant', text: '', reasoning: '', tools: [], progress: null, pending: true, references: [] },
      ]);
    },
    [isRestored, post, setStreamingBoth],
  );

  const send = useCallback(
    (
      targetTabId: number | null | undefined,
      text: string,
      attachments?: ChatAttachment[],
      atMs?: number,
    ) => {
      const commandText =
        typeof atMs === 'number' && Number.isFinite(atMs) && atMs >= 0
          ? buildAnchoredText(text, atMs)
          : text;
      const command: ChatPortCommand = {
        type: 'send',
        ...(targetTabId != null ? { tabId: targetTabId } : {}),
        text: commandText,
        sessionId: activeSessionRef.current ?? undefined,
        turnId: crypto.randomUUID(),
        attachments,
      };
      start(text, command, attachments);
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
    setRestorationErrorState(null);
    setError(null);
    setReadySessionId(null);
    const generation = beginRestoration(sessionId);
    void loadMessages(sessionId, generation);
  }, [beginRestoration, loadMessages, sessionId]);

  return {
    entries,
    streaming,
    ready,
    restoring: !ready,
    error,
    restorationError,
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

function appendAndDedupeReferences(
  existing: MessageReference[],
  incoming?: MessageReference[] | null,
): MessageReference[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return existing;
  const seen = new Set<string>();
  for (const ref of existing) {
    if (ref && typeof ref === 'object' && typeof ref.id === 'string') {
      seen.add(ref.id);
    }
  }
  const appended: MessageReference[] = [];
  for (const ref of incoming) {
    if (!ref || typeof ref !== 'object' || typeof ref.id !== 'string') continue;
    if (seen.has(ref.id)) continue;
    seen.add(ref.id);
    appended.push({ ...ref });
  }
  return appended.length === 0 ? existing : [...existing, ...appended];
}
