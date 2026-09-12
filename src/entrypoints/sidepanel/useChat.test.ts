import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_PORT, type ChatPortCommand, type ChatPortEvent } from '@/core/messaging';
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
});
