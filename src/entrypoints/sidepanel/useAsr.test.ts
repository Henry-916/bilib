import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ASR_PORT, type AsrPortCommand } from '@/core/messaging';
import type { Transcript } from '@/core/transcript';
import { useAsr, type ExtendedAsrPortEvent, type UseAsrReturn } from './useAsr';

interface FakePort {
  name: string;
  onMessage: {
    addListener: ReturnType<typeof vi.fn>;
  };
  onDisconnect: {
    addListener: ReturnType<typeof vi.fn>;
  };
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emitMessage(event: ExtendedAsrPortEvent): void;
  emitDisconnect(): void;
}

function makeFakePort(name = ASR_PORT): FakePort {
  const messageListeners = new Set<(event: ExtendedAsrPortEvent) => void>();
  const disconnectListeners = new Set<() => void>();

  return {
    name,
    onMessage: {
      addListener: vi.fn((listener) => {
        messageListeners.add(listener);
      }),
    },
    onDisconnect: {
      addListener: vi.fn((listener) => {
        disconnectListeners.add(listener);
      }),
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    emitMessage(event: ExtendedAsrPortEvent) {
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
  onFinished,
  onValue,
}: {
  onFinished: () => void;
  onValue: (value: UseAsrReturn) => void;
}) {
  const value = useAsr(onFinished);
  onValue(value);
  return null;
}

describe('useAsr hook lifecycle and armed state', () => {
  let root: Root;
  let container: HTMLElement;
  let current: UseAsrReturn | undefined;
  let ports: FakePort[];
  let onFinishedSpy: Mock<() => void>;

  const render = async () => {
    await act(async () => {
      root.render(
        createElement(HookHarness, {
          onFinished: onFinishedSpy,
          onValue: (v) => {
            current = v;
          },
        }),
      );
    });
  };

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
      },
    });

    onFinishedSpy = vi.fn();
    container = document.getElementById('root') as HTMLElement;
    root = createRoot(container);
    current = undefined;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('initializes with idle state', async () => {
    await render();
    expect(current).toBeDefined();
    expect(current!.running).toBe(false);
    expect(current!.armed).toBe(false);
    expect(current!.stage).toBeNull();
    expect(current!.error).toBeNull();
    expect(current!.cues).toEqual([]);
    expect(ports).toHaveLength(0);
  });

  it('opens port, posts start command, and sets initial stage on start', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    expect(ports).toHaveLength(1);
    expect(ports[0]!.name).toBe(ASR_PORT);
    expect(ports[0]!.postMessage).toHaveBeenCalledWith({ type: 'start', tabId: 42 });
    expect(current!.running).toBe(true);
    expect(current!.armed).toBe(false);
    expect(current!.stage).toBe('正在准备…');
    expect(current!.error).toBeNull();
  });

  it('transitions to armed state on armed event and preserves port connection', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '请在视频页面点击扩展工具栏图标以开始录制',
      });
    });

    expect(current!.running).toBe(true);
    expect(current!.armed).toBe(true);
    expect(current!.stage).toBe('请在视频页面点击扩展工具栏图标以开始录制');
    // Port must remain connected while armed
    expect(port.disconnect).not.toHaveBeenCalled();
  });

  it('sends stop command while armed and cancels run', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '请点击工具栏图标',
      });
    });

    expect(current!.armed).toBe(true);

    // Call stop while armed
    await act(async () => {
      current!.stop();
    });

    expect(port.postMessage).toHaveBeenCalledWith({ type: 'stop' });
    // Left open for worker response / cancellation terminal
    expect(current!.running).toBe(true);
  });

  it('clears armed state and sets error on error event', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '请点击工具栏图标',
      });
    });

    expect(current!.armed).toBe(true);

    await act(async () => {
      port.emitMessage({
        type: 'error',
        message: '用户已取消。',
      });
    });

    expect(current!.armed).toBe(false);
    expect(current!.running).toBe(false);
    expect(current!.stage).toBeNull();
    expect(current!.error).toBe('用户已取消。');
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('treats port disconnect while armed as cancelled/idle, not completed transcript', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '请点击工具栏图标',
      });
    });

    expect(current!.armed).toBe(true);
    expect(current!.stage).toBe('请点击工具栏图标');

    // Simulate unexpected port disconnect while armed
    await act(async () => {
      port.emitDisconnect();
    });

    expect(current!.armed).toBe(false);
    expect(current!.running).toBe(false);
    // Disconnect while armed resets stage to null (cancelled/idle)
    expect(current!.stage).toBeNull();
    // Must NOT treat as completed transcript
    expect(onFinishedSpy).not.toHaveBeenCalled();
  });

  it('clears armed when start stages arrive and completes ordinary recording/done flow', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    // 1. Armed stage
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '等待点击工具栏图标',
      });
    });
    expect(current!.armed).toBe(true);

    // 2. Worker begins capture and emits a start stage
    await act(async () => {
      port.emitMessage({
        type: 'stage',
        text: '正在录制音频…',
      });
    });
    expect(current!.armed).toBe(false);
    expect(current!.running).toBe(true);
    expect(current!.stage).toBe('正在录制音频…');

    // 3. Live cues arrive
    await act(async () => {
      port.emitMessage({
        type: 'cues',
        cues: [{ idx: 0, fromMs: 0, toMs: 1500, content: '测试识别' }],
      });
    });
    expect(current!.armed).toBe(false);
    expect(current!.cues).toEqual([{ idx: 0, fromMs: 0, toMs: 1500, content: '测试识别' }]);

    // 4. Done event arrives
    const mockTranscript: Transcript = {
      tid: 'youtube',
      vid: 'test-vid',
      source: 'asr',
      lang: 'zh-CN',
      fetchedAt: 1000,
      cues: [{ idx: 0, fromMs: 0, toMs: 1500, content: '测试识别' }],
    };
    await act(async () => {
      port.emitMessage({
        type: 'done',
        transcript: mockTranscript,
      });
    });

    expect(current!.armed).toBe(false);
    expect(current!.running).toBe(false);
    expect(current!.stage).toBe('识别完成，共 1 行。');
    expect(onFinishedSpy).toHaveBeenCalledTimes(1);
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('avoids stale setState after unmount or close', async () => {
    await render();
    await act(async () => {
      current!.start(42);
    });

    const port = ports[0]!;
    await act(async () => {
      port.emitMessage({
        type: 'armed',
        text: '等待点击工具栏图标',
      });
    });

    // Unmount the component while armed
    await act(async () => {
      root.unmount();
    });

    // Port should be disconnected on unmount
    expect(port.disconnect).toHaveBeenCalled();

    // Late events arriving after unmount must be ignored without errors
    await act(async () => {
      port.emitMessage({ type: 'stage', text: 'stale stage' });
      port.emitMessage({ type: 'error', message: 'stale error' });
      port.emitDisconnect();
    });
  });
});
