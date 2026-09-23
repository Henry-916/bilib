import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_PORT, type ChatPortCommand, type ChatPortEvent, type ConversationMessage } from '@/core/messaging';
import { buildAnchoredText, formatTimestamp, stripAnchorPrefix } from '@/core/transcript';
import type { MessageReference } from '@/core/references';
import { useChat } from './useChat';

interface FakePort {
  name: string;
  onMessage: {
    addListener(listener: (event: ChatPortEvent) => void): void;
    removeListener?(listener: (event: ChatPortEvent) => void): void;
  };
  onDisconnect: {
    addListener(listener: () => void): void;
    removeListener?(listener: () => void): void;
  };
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emitMessage(event: ChatPortEvent): void;
  emitDisconnect(): void;
}

function makeFakePort(name = CHAT_PORT): FakePort {
  const messageListeners = new Set<(event: ChatPortEvent) => void>();
  const disconnectListeners = new Set<() => void>();

  return {
    name,
    onMessage: {
      addListener: vi.fn((listener) => {
        messageListeners.add(listener);
      }),
      removeListener: vi.fn((listener) => {
        messageListeners.delete(listener);
      }),
    },
    onDisconnect: {
      addListener: vi.fn((listener) => {
        disconnectListeners.add(listener);
      }),
      removeListener: vi.fn((listener) => {
        disconnectListeners.delete(listener);
      }),
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    emitMessage(event: ChatPortEvent) {
      for (const listener of [...messageListeners]) {
        listener(event);
      }
    },
    emitDisconnect() {
      for (const listener of [...disconnectListeners]) {
        listener();
      }
    },
  };
}

function HookHarness({
  sessionId,
  tabId,
  onValue,
}: {
  sessionId?: string | null;
  tabId?: number | null;
  onValue: (value: ReturnType<typeof useChat>) => void;
}) {
  const value = useChat(sessionId, tabId);
  onValue(value);
  return null;
}

describe('useChat Port reconnect and disconnect lifecycle', () => {
  let root: Root;
  let container: HTMLElement;
  let current: ReturnType<typeof useChat> | undefined;
  let ports: FakePort[];

  beforeEach(() => {
    const { document, window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', window.navigator);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    ports = [];
    vi.stubGlobal('chrome', {
      runtime: {
        connect: vi.fn((opts?: { name?: string }) => {
          const port = makeFakePort(opts?.name);
          ports.push(port);
          return port;
        }),
        sendMessage: vi.fn(async () => []),
      },
    });

    container = document.getElementById('root') as HTMLElement;
    root = createRoot(container);
    current = undefined;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.unstubAllGlobals();
  });

  async function render(sessionId: string | null = null, tabId: number | null = null) {
    await act(async () => {
      root.render(
        createElement(HookHarness, {
          sessionId,
          tabId,
          onValue: (value) => {
            current = value;
          },
        }) as ReactNode,
      );
    });
  }

  it('reconnects when Port A throws on send, and Port A delayed onDisconnect does not corrupt Port B streaming', async () => {
    await render();
    expect(ports).toHaveLength(1);
    const portA = ports[0]!;

    // Simulate Port A postMessage failure when sending a message
    portA.postMessage.mockImplementation((cmd: ChatPortCommand) => {
      if (cmd.type === 'send') {
        throw new Error('Extension context invalidated');
      }
    });

    // Send a message: post() fails on Port A, automatically reconnects to Port B and resends
    await act(async () => {
      current!.send(1, '你好');
    });

    // Port B should have been created and received the command
    expect(ports).toHaveLength(2);
    const portB = ports[1]!;
    expect(portA.postMessage).toHaveBeenCalled();
    expect(portB.postMessage).toHaveBeenCalled();

    const sentCommand = portB.postMessage.mock.calls.find(([cmd]) => cmd.type === 'send')?.[0] as ChatPortCommand;
    expect(sentCommand).toBeDefined();
    expect(sentCommand.type).toBe('send');
    const turnId = (sentCommand as { turnId: string }).turnId;

    // Check UI is now in streaming state with pending assistant entry
    expect(current!.streaming).toBe(true);
    expect(current!.error).toBeNull();
    expect(current!.entries).toHaveLength(2);
    expect(current!.entries[0]).toMatchObject({ role: 'user', text: '你好' });
    expect(current!.entries[1]).toMatchObject({ role: 'assistant', text: '', pending: true });

    // Now trigger Port A's delayed onDisconnect
    await act(async () => {
      portA.emitDisconnect();
    });

    // Port A's disconnect MUST NOT corrupt Port B's state: no error, still streaming, pending intact
    expect(current!.error).toBeNull();
    expect(current!.streaming).toBe(true);
    expect(current!.entries[1]!.pending).toBe(true);

    // Port B emits delta
    await act(async () => {
      portB.emitMessage({ type: 'delta', text: '世界', turnId });
    });

    expect(current!.entries[1]!.text).toBe('世界');
    expect(current!.entries[1]!.pending).toBe(true);
    expect(current!.streaming).toBe(true);
    expect(current!.error).toBeNull();

    // Port B emits done
    await act(async () => {
      portB.emitMessage({ type: 'done', turnId });
    });

    // Streaming ends normally with final text and no error
    expect(current!.entries[1]!.text).toBe('世界');
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.streaming).toBe(false);
    expect(current!.error).toBeNull();
  });

  it('displays the existing interruption prompt when current port disconnects during streaming', async () => {
    await render();
    expect(ports).toHaveLength(1);
    const portA = ports[0]!;

    await act(async () => {
      current!.send(1, '问题');
    });

    expect(current!.streaming).toBe(true);
    expect(current!.entries).toHaveLength(2);
    expect(current!.entries[1]!.pending).toBe(true);
    expect(current!.error).toBeNull();

    // Port A disconnects while streaming is active
    await act(async () => {
      portA.emitDisconnect();
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('与扩展的连接断开了，刚才那次回答没有完成，请重新发送。');
  });

  it('cleanup only disconnects the currently held port and does not update state after unmount', async () => {
    await render();
    const portA = ports[0]!;

    portA.postMessage.mockImplementation((cmd: ChatPortCommand) => {
      if (cmd.type === 'send') throw new Error('Worker evicted');
    });

    await act(async () => {
      current!.send(1, '测试卸载');
    });

    expect(ports).toHaveLength(2);
    const portB = ports[1]!;

    // Unmount the component
    await act(async () => {
      root.unmount();
    });

    // Only currently held Port B was disconnected by cleanup; Port A was not touched
    expect(portB.disconnect).toHaveBeenCalled();
    expect(portA.disconnect).not.toHaveBeenCalled();

    // Delayed events from either old Port A or unmounted Port B must not cause state errors
    await act(async () => {
      portA.emitDisconnect();
      portA.emitMessage({ type: 'delta', text: 'stale A' });
      portB.emitDisconnect();
      portB.emitMessage({ type: 'delta', text: 'stale B' });
    });
  });

  it('does not display error on idle disconnect, and next send reconnects successfully', async () => {
    await render();
    expect(ports).toHaveLength(1);
    const portA = ports[0]!;

    // Idle disconnect
    await act(async () => {
      portA.emitDisconnect();
    });

    expect(current!.error).toBeNull();
    expect(current!.streaming).toBe(false);

    // Sending next message should reconnect and succeed
    await act(async () => {
      current!.send(1, '新消息');
    });

    expect(ports).toHaveLength(2);
    const portB = ports[1]!;
    expect(portB.postMessage).toHaveBeenCalled();
    expect(current!.streaming).toBe(true);
    expect(current!.error).toBeNull();
  });

  function commandsOn<T extends ChatPortCommand['type']>(port: FakePort, type: T): Extract<ChatPortCommand, { type: T }>[] {
    return port.postMessage.mock.calls
      .map(([cmd]) => cmd as ChatPortCommand)
      .filter((cmd): cmd is Extract<ChatPortCommand, { type: T }> => cmd.type === type);
  }

  it('attaches a selected session without a tab, omitting the tabId property', async () => {
    await render('session-1', null);
    const port = ports[0]!;
    const attaches = commandsOn(port, 'attach');
    expect(attaches.length).toBeGreaterThan(0);
    for (const attach of attaches) {
      expect(attach).toEqual({ type: 'attach', sessionId: 'session-1' });
      expect('tabId' in attach).toBe(false);
    }
  });

  it('still includes tabId on attach and send when a tab exists', async () => {
    await render('session-1', 5);
    const port = ports[0]!;
    for (const attach of commandsOn(port, 'attach')) {
      expect(attach).toEqual({ type: 'attach', sessionId: 'session-1', tabId: 5 });
    }

    await act(async () => {
      current!.send(5, '有标签页');
    });
    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(1);
    expect(sends[0]!.tabId).toBe(5);
  });

  it('omits tabId on send for a nullish target tab', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '无标签页');
    });
    const nullSends = commandsOn(port, 'send');
    expect(nullSends).toHaveLength(1);
    expect('tabId' in nullSends[0]!).toBe(false);
    expect(nullSends[0]!.text).toBe('无标签页');

    await act(async () => {
      current!.send(undefined, '也不带');
    });
    const allSends = commandsOn(port, 'send');
    expect(allSends).toHaveLength(2);
    expect('tabId' in allSends[1]!).toBe(false);
  });

  it('prefixes command.text with playback anchor when atMs is a valid nonnegative number, but keeps user entry text unprefixed', async () => {
    await render();
    const port = ports[0]!;

    const rawText = '这里的公式怎么推导？';
    const atMs = 65_000;
    const expectedCommandText = buildAnchoredText(rawText, atMs);
    const expectedPrefix = buildAnchoredText('', atMs);

    await act(async () => {
      current!.send(1, rawText, undefined, atMs);
    });

    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(1);
    const sent = sends[0]!;

    // Posted command.text asserts:
    expect(sent.text).toBe(expectedCommandText);
    expect(sent.text.startsWith(expectedPrefix)).toBe(true);
    expect(sent.text).toContain(rawText);
    expect(stripAnchorPrefix(sent.text)).toBe(rawText);

    // current.entries user entry asserts:
    const userEntry = current!.entries[0]!;
    expect(userEntry.role).toBe('user');
    expect(userEntry.text).toBe(rawText);
    expect(stripAnchorPrefix(userEntry.text)).toBe(userEntry.text);
    expect(userEntry.text).not.toContain(expectedPrefix);
  });

  it('formats anchor correctly at 0ms playback position', async () => {
    await render();
    const port = ports[0]!;

    const rawText = '开篇讲了什么？';
    const atMs = 0;
    expect(formatTimestamp(0)).toBe('00:00');
    const expectedCommandText = buildAnchoredText(rawText, atMs);

    await act(async () => {
      current!.send(1, rawText, undefined, atMs);
    });

    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(1);
    expect(sends[0]!.text).toBe(expectedCommandText);
    expect(stripAnchorPrefix(sends[0]!.text)).toBe(rawText);
    expect(current!.entries[0]!.text).toBe(rawText);
    expect(stripAnchorPrefix(current!.entries[0]!.text)).toBe(rawText);
  });

  it('leaves command.text unprefixed when unanchored (no atMs or undefined)', async () => {
    await render();
    const port = ports[0]!;

    const rawText1 = '普通提问无锚点';
    await act(async () => {
      current!.send(1, rawText1);
    });

    const rawText2 = '明确传入 undefined 锚点';
    await act(async () => {
      current!.send(1, rawText2, undefined, undefined);
    });

    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(2);
    expect(sends[0]!.text).toBe(rawText1);
    expect(stripAnchorPrefix(sends[0]!.text)).toBe(rawText1);
    expect(sends[1]!.text).toBe(rawText2);
    expect(stripAnchorPrefix(sends[1]!.text)).toBe(rawText2);

    expect(current!.entries[0]!.text).toBe(rawText1);
    expect(current!.entries[2]!.text).toBe(rawText2);
  });

  it('leaves command.text unprefixed when atMs is invalid (negative, NaN, Infinity)', async () => {
    await render();
    const port = ports[0]!;

    const invalidValues = [-1, -5000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

    for (let i = 0; i < invalidValues.length; i++) {
      const invalidAtMs = invalidValues[i]!;
      const text = `无效锚点测试 ${i}`;
      await act(async () => {
        current!.send(1, text, undefined, invalidAtMs);
      });

      const sends = commandsOn(port, 'send');
      const sent = sends[i]!;
      expect(sent.text).toBe(text);
      expect(stripAnchorPrefix(sent.text)).toBe(text);

      // User entry text in entries should also match raw text exactly
      const userEntryIndex = i * 2;
      expect(current!.entries[userEntryIndex]!.text).toBe(text);
      expect(stripAnchorPrefix(current!.entries[userEntryIndex]!.text)).toBe(text);
    }
  });

  it('preserves attachments and tabId when sending an anchored prompt', async () => {
    await render('session-1', 42);
    const port = ports[0]!;

    const attachments = [{ type: 'image' as const, dataUrl: 'data:image/png;base64,...' }];
    const rawText = '看这张图和当前时间点';
    const atMs = 125_000; // 02:05

    await act(async () => {
      current!.send(42, rawText, attachments, atMs);
    });

    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(1);
    const sent = sends[0]!;
    expect(sent.tabId).toBe(42);
    expect(sent.sessionId).toBe('session-1');
    expect(sent.attachments).toEqual(attachments);
    expect(sent.text).toBe(buildAnchoredText(rawText, atMs));
    expect(stripAnchorPrefix(sent.text)).toBe(rawText);

    expect(current!.entries[0]!.text).toBe(rawText);
    expect(current!.entries[0]!.attachments).toEqual(attachments);
  });

  it('reconnects a tab-less session and attaches before send on the new port', async () => {
    await render('session-1', null);
    const portA = ports[0]!;

    await act(async () => {
      portA.emitDisconnect();
    });

    await act(async () => {
      current!.send(null, '重连后发送');
    });

    expect(ports).toHaveLength(2);
    const portB = ports[1]!;
    const posted = portB.postMessage.mock.calls.map(([cmd]) => cmd as ChatPortCommand);
    const attachIndex = posted.findIndex((cmd) => cmd.type === 'attach');
    const sendIndex = posted.findIndex((cmd) => cmd.type === 'send');
    expect(attachIndex).toBeGreaterThanOrEqual(0);
    expect(sendIndex).toBeGreaterThan(attachIndex);
    expect(posted[attachIndex]).toEqual({ type: 'attach', sessionId: 'session-1' });
    expect('tabId' in posted[attachIndex]!).toBe(false);
    expect('tabId' in posted[sendIndex]!).toBe(false);
  });

  it('ends streaming and un-pends the assistant entry on the turn\'s own revocation terminal', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '跨知识库提问');
    });
    const turnId = commandsOn(port, 'send')[0]!.turnId!;
    expect(current!.streaming).toBe(true);
    expect(current!.entries[1]!.pending).toBe(true);

    await act(async () => {
      port.emitMessage({ type: 'delta', text: '前半段', sessionId: 'session-1', turnId });
    });
    expect(current!.entries[1]!.text).toBe('前半段');

    // The worker revoked this turn's authorization and closed it with the
    // turn's real ids, so the stale guards accept the terminal.
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('知识范围已变更，本次回答已停止，请重新发送。');

    // Everything the aborted model call emits afterwards is stale: no extra
    // text, no tool step, and the entry stays closed.
    await act(async () => {
      port.emitMessage({ type: 'delta', text: '迟到的内容', sessionId: 'session-1', turnId });
      port.emitMessage({
        type: 'tool-start',
        id: 'late-call',
        name: 'search_knowledge',
        args: '{}',
        sessionId: 'session-1',
        turnId,
      });
      port.emitMessage({ type: 'done', sessionId: 'session-1', turnId });
    });

    expect(current!.entries[1]!.text).toBe('前半段');
    expect(current!.entries[1]!.tools).toHaveLength(0);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.streaming).toBe(false);
    expect(current!.error).toBe('知识范围已变更，本次回答已停止，请重新发送。');
  });

  it('keeps streaming when the terminal belongs to another turn or session', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '当前提问');
    });

    // A revocation notice for some other turn of some other conversation must
    // not end this one.
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        sessionId: 'session-1',
        turnId: 'some-other-turn',
      });
      port.emitMessage({
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        sessionId: 'session-2',
        turnId: commandsOn(port, 'send')[0]!.turnId,
      });
    });

    expect(current!.streaming).toBe(true);
    expect(current!.entries[1]!.pending).toBe(true);
    expect(current!.error).toBeNull();
  });

  it('restores assistant refs, dedupes them preserving order, and gives user entries empty refs even if corrupted', async () => {
    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      documentId: 'doc-1',
      chunkId: 'chunk-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };
    const ref2: MessageReference = {
      id: 'knowledge:chunk-2',
      kind: 'video',
      sourceId: 'source-2',
      title: 'Video 2',
      url: 'https://example.com/2',
      fromMs: 1000,
      toMs: 2000,
    };
    const ref1Duplicate: MessageReference = {
      ...ref1,
      title: 'Modified Video 1',
    };

    const mockMessages: ConversationMessage[] = [
      {
        id: 'msg-user',
        conversationId: 'session-1',
        turnId: 'turn-0',
        role: 'user',
        content: '问题',
        status: 'complete',
        createdAt: 1000,
        // Corrupted or malicious persisted user message carrying references
        references: [ref1, ref2],
      },
      {
        id: 'msg-assistant-1',
        conversationId: 'session-1',
        turnId: 'turn-1',
        role: 'assistant',
        content: '回答1',
        status: 'complete',
        createdAt: 2000,
        // Duplicated ref1 (first should be preserved)
        references: [ref1, ref2, ref1Duplicate],
      },
      {
        id: 'msg-assistant-2',
        conversationId: 'session-1',
        turnId: 'turn-2',
        role: 'assistant',
        content: '回答2',
        status: 'complete',
        createdAt: 3000,
      },
    ];

    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        return mockMessages;
      }
      return [];
    });

    await render('session-1', null);

    expect(current!.entries).toHaveLength(3);

    // User entry must have empty references even if persisted message had them
    expect(current!.entries[0]!.role).toBe('user');
    expect(current!.entries[0]!.references).toEqual([]);

    // Assistant 1 must dedupe by id preserving stored first order
    expect(current!.entries[1]!.role).toBe('assistant');
    expect(current!.entries[1]!.references).toHaveLength(2);
    expect(current!.entries[1]!.references[0]).toEqual(ref1);
    expect(current!.entries[1]!.references[1]).toEqual(ref2);
    expect(current!.entries[1]!.references[0]!.title).toBe('Video 1'); // first one preserved

    // Assistant 1 refs should be clones, not the exact object references
    expect(current!.entries[1]!.references[0]).not.toBe(ref1);

    // Assistant 2 without references must default to empty array
    expect(current!.entries[2]!.role).toBe('assistant');
    expect(current!.entries[2]!.references).toEqual([]);
  });

  it('appends, orders, and dedupes live references during stream and preserves them across done without re-fetching history', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };
    const ref2: MessageReference = {
      id: 'knowledge:chunk-2',
      kind: 'video',
      sourceId: 'source-2',
      title: 'Video 2',
      url: 'https://example.com/2',
      fromMs: 1000,
      toMs: 2000,
    };
    const ref3: MessageReference = {
      id: 'knowledge:chunk-3',
      kind: 'video',
      sourceId: 'source-3',
      title: 'Video 3',
      url: 'https://example.com/3',
      fromMs: 2000,
      toMs: 3000,
    };

    await act(async () => {
      current!.send(null, '提问');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    expect(current!.entries[1]!.pending).toBe(true);
    expect(current!.entries[1]!.references).toEqual([]);

    // First live references event
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [ref1, ref2],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toHaveLength(2);
    expect(current!.entries[1]!.references[0]).toEqual(ref1);
    expect(current!.entries[1]!.references[1]).toEqual(ref2);
    expect(current!.entries[1]!.references[0]).not.toBe(ref1); // cloned

    // Second live references event with duplicate ref2, new ref3, and duplicate ref1
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [
          { ...ref2, title: 'Changed Title 2' },
          ref3,
          { ...ref1, title: 'Changed Title 1' },
        ],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toHaveLength(3);
    expect(current!.entries[1]!.references[0]!.id).toBe('knowledge:chunk-1');
    expect(current!.entries[1]!.references[0]!.title).toBe('Video 1');
    expect(current!.entries[1]!.references[1]!.id).toBe('knowledge:chunk-2');
    expect(current!.entries[1]!.references[1]!.title).toBe('Video 2');
    expect(current!.entries[1]!.references[2]!.id).toBe('knowledge:chunk-3');

    const sendCallsBeforeDone = (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mock.calls.length;

    // Stream completes with done
    await act(async () => {
      port.emitMessage({
        type: 'done',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    // References survive done
    expect(current!.entries[1]!.references).toHaveLength(3);
    expect(current!.entries[1]!.references[0]!.id).toBe('knowledge:chunk-1');
    expect(current!.entries[1]!.references[1]!.id).toBe('knowledge:chunk-2');
    expect(current!.entries[1]!.references[2]!.id).toBe('knowledge:chunk-3');

    // Done event MUST NOT trigger GET_CONVERSATION_MESSAGES re-fetch
    const sendCallsAfterDone = (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(sendCallsAfterDone).toBe(sendCallsBeforeDone);
  });

  it('does not derive references from non-reference events carrying fake citation text', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '测试伪造引用');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    await act(async () => {
      port.emitMessage({
        type: 'delta',
        text: '根据 [knowledge:chunk-1](https://example.com) 和 [1] 的说明：',
        sessionId: 'session-1',
        turnId,
      });
      port.emitMessage({
        type: 'reasoning',
        text: 'Thinking: citation [knowledge:chunk-1] could be useful',
        sessionId: 'session-1',
        turnId,
      });
      port.emitMessage({
        type: 'tool-start',
        id: 'tool-1',
        name: 'search_knowledge',
        args: JSON.stringify({ references: [{ id: 'knowledge:chunk-1' }] }),
        sessionId: 'session-1',
        turnId,
      });
      port.emitMessage({
        type: 'tool-end',
        id: 'tool-1',
        ok: true,
        preview: 'Matched chunk: knowledge:chunk-1',
        sessionId: 'session-1',
        turnId,
      });
    });

    // None of the non-reference events should create references
    expect(current!.entries[1]!.references).toEqual([]);

    const realRef: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Real Video',
      url: 'https://example.com/real',
      fromMs: 0,
      toMs: 1000,
    };

    // Protocol trusted references event
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [realRef],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([realRef]);
  });

  it('preserves accumulated references on ordinary error terminal', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '普通提问');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };

    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [ref1],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([ref1]);

    // Ordinary error
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '模型调用超出配额，请稍后再试。',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('模型调用超出配额，请稍后再试。');
    expect(current!.entries[1]!.references).toHaveLength(1);
    expect(current!.entries[1]!.references[0]).toEqual(ref1);
  });

  it('clears references on revocation terminal and ignores delayed references arriving after terminal', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '权限变更提问');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };
    const delayedRef: MessageReference = {
      id: 'knowledge:chunk-delayed',
      kind: 'video',
      sourceId: 'source-delayed',
      title: 'Delayed Video',
      url: 'https://example.com/delayed',
      fromMs: 1000,
      toMs: 2000,
    };

    // References received before revocation terminal
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [ref1],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([ref1]);

    // Revocation terminal error with stable code
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        code: 'turn-revoked',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('知识范围已变更，本次回答已停止，请重新发送。');
    // Must clear references on revocation terminal
    expect(current!.entries[1]!.references).toEqual([]);

    // Delayed references arriving post-terminal must be ignored
    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [delayedRef],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([]);
  });

  it('clears references when error event carries code turn-revoked even if message text varies', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '权限变更提问');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };

    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [ref1],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([ref1]);

    // Revocation terminal with custom/varied message text
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: 'Custom revocation error notice.',
        code: 'turn-revoked',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('Custom revocation error notice.');
    expect(current!.entries[1]!.references).toEqual([]);
  });

  it('preserves references when an ordinary error contains the same Chinese revocation text but no code', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '普通提问');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };

    await act(async () => {
      port.emitMessage({
        type: 'references',
        references: [ref1],
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.entries[1]!.references).toEqual([ref1]);

    // Ordinary error containing the Chinese revocation text but missing code
    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '知识范围已变更，本次回答已停止，请重新发送。',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.streaming).toBe(false);
    expect(current!.entries[1]!.pending).toBe(false);
    expect(current!.error).toBe('知识范围已变更，本次回答已停止，请重新发送。');
    // Must preserve references because event.code !== 'turn-revoked'
    expect(current!.entries[1]!.references).toEqual([ref1]);
  });

  it('restores persisted messages with pending: false even for status interrupted', async () => {
    const ref1: MessageReference = {
      id: 'knowledge:chunk-1',
      kind: 'video',
      sourceId: 'source-1',
      title: 'Video 1',
      url: 'https://example.com/1',
      fromMs: 0,
      toMs: 1000,
    };

    const mockMessages: ConversationMessage[] = [
      {
        id: 'msg-interrupted',
        conversationId: 'session-1',
        turnId: 'turn-interrupted',
        role: 'assistant',
        content: '未完成的回答',
        status: 'interrupted',
        createdAt: 1000,
        references: [ref1],
      },
      {
        id: 'msg-complete',
        conversationId: 'session-1',
        turnId: 'turn-complete',
        role: 'assistant',
        content: '完整的回答',
        status: 'complete',
        createdAt: 2000,
        references: [],
      },
    ];

    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        return mockMessages;
      }
      return [];
    });

    await render('session-1', null);

    expect(current!.entries).toHaveLength(2);
    expect(current!.entries[0]!.role).toBe('assistant');
    expect(current!.entries[0]!.text).toBe('未完成的回答');
    expect(current!.entries[0]!.pending).toBe(false);
    expect(current!.entries[0]!.references).toEqual([ref1]);

    expect(current!.entries[1]!.role).toBe('assistant');
    expect(current!.entries[1]!.text).toBe('完整的回答');
    expect(current!.entries[1]!.pending).toBe(false);
  });

  it('marks ready false, restoring true, sets restorationError and error on history load failure, and blocks send', async () => {
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        throw new Error('Database read failed');
      }
      return [];
    });

    await render('session-1', null);
    const port = ports[0]!;

    expect(current!.ready).toBe(false);
    expect(current!.restoring).toBe(true);
    expect(current!.restorationError).toBe('加载会话历史失败，请稍后重试。');
    expect(current!.error).toBe('加载会话历史失败，请稍后重试。');
    expect(current!.entries).toEqual([]);

    // Attempting send while restoration failed must not send any port command
    await act(async () => {
      current!.send(null, '失败时尝试发送');
    });

    expect(commandsOn(port, 'send')).toHaveLength(0);
    expect(current!.ready).toBe(false);
    expect(current!.restoring).toBe(true);
    expect(current!.restorationError).toBe('加载会话历史失败，请稍后重试。');
    expect(current!.error).toBe('加载会话历史失败，请稍后重试。');
    expect(current!.entries).toEqual([]);
  });

  it('clears failure state on reload retry, makes ready true, and restores messages when data becomes available', async () => {
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        throw new Error('Initial load failure');
      }
      return [];
    });

    await render('session-1', null);
    const port = ports[0]!;

    expect(current!.ready).toBe(false);
    expect(current!.restoring).toBe(true);
    expect(current!.restorationError).toBe('加载会话历史失败，请稍后重试。');

    // Data now becomes available
    const restoredMsg: ConversationMessage = {
      id: 'msg-1',
      conversationId: 'session-1',
      turnId: 'turn-1',
      role: 'assistant',
      content: '恢复成功的历史消息',
      status: 'complete',
      createdAt: 1000,
    };
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        return [restoredMsg];
      }
      return [];
    });

    // Call reload retry
    await act(async () => {
      current!.reload!();
    });

    expect(current!.ready).toBe(true);
    expect(current!.restoring).toBe(false);
    expect(current!.restorationError).toBeNull();
    expect(current!.error).toBeNull();
    expect(current!.entries).toHaveLength(1);
    expect(current!.entries[0]!.text).toBe('恢复成功的历史消息');

    // Send now succeeds
    await act(async () => {
      current!.send(null, '重试成功后发送');
    });

    const sends = commandsOn(port, 'send');
    expect(sends).toHaveLength(1);
    expect(sends[0]!.text).toBe('重试成功后发送');
  });

  it('ignores late failed history request after session switch and does not poison current session', async () => {
    let rejectSession1: ((err: any) => void) | undefined;
    let resolveSession2: ((val: any) => void) | undefined;

    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        if (msg.conversationId === 'session-1') {
          return new Promise((_, reject) => {
            rejectSession1 = reject;
          });
        }
        if (msg.conversationId === 'session-2') {
          return new Promise((resolve) => {
            resolveSession2 = resolve;
          });
        }
      }
      return [];
    });

    // Mount session-1 (request in flight)
    await render('session-1', null);
    expect(current!.ready).toBe(false);
    expect(current!.restoring).toBe(true);

    // Switch to session-2 before session-1 completes
    await render('session-2', null);

    // Session-2 loads successfully
    const session2Msg: ConversationMessage = {
      id: 'msg-s2',
      conversationId: 'session-2',
      turnId: 'turn-s2',
      role: 'assistant',
      content: '会话2的历史消息',
      status: 'complete',
      createdAt: 2000,
    };

    await act(async () => {
      resolveSession2!([session2Msg]);
    });

    expect(current!.ready).toBe(true);
    expect(current!.restoring).toBe(false);
    expect(current!.restorationError).toBeNull();
    expect(current!.entries).toHaveLength(1);
    expect(current!.entries[0]!.text).toBe('会话2的历史消息');

    // Now session-1's old request fails late
    await act(async () => {
      rejectSession1!(new Error('Delayed failure from old session-1'));
    });

    // Session-2 state must remain completely unpoisoned
    expect(current!.ready).toBe(true);
    expect(current!.restoring).toBe(false);
    expect(current!.restorationError).toBeNull();
    expect(current!.error).toBeNull();
    expect(current!.entries).toHaveLength(1);
    expect(current!.entries[0]!.text).toBe('会话2的历史消息');
  });

  it('clearing session clears obsolete restoration error', async () => {
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(async (msg: any) => {
      if (msg.type === 'GET_CONVERSATION_MESSAGES') {
        throw new Error('Database read failed');
      }
      return [];
    });

    await render('session-1', null);
    expect(current!.restorationError).toBe('加载会话历史失败，请稍后重试。');

    // Switch to null (clearing session)
    await render(null, null);

    expect(current!.ready).toBe(true);
    expect(current!.restoring).toBe(false);
    expect(current!.restorationError).toBeNull();
    expect(current!.error).toBeNull();
  });

  it('does not turn ordinary stream/model errors into restoration errors', async () => {
    await render('session-1', null);
    const port = ports[0]!;

    await act(async () => {
      current!.send(null, '正常发送');
    });

    const turnId = commandsOn(port, 'send')[0]!.turnId!;

    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '模型过载',
        sessionId: 'session-1',
        turnId,
      });
    });

    expect(current!.error).toBe('模型过载');
    expect(current!.restorationError).toBeNull();
  });
});
