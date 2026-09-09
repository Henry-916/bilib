import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import type { VideoInfo } from '@/core/transcript';

const video: VideoInfo = {
  tid: 'generic',
  vid: 'video-1',
  url: 'https://example.test/video-1',
  title: '测试视频',
  durationMs: 60_000,
  needLoginSubtitle: false,
};

function durable(id: string, sourceVideo: VideoInfo = video): Conversation {
  return {
    id,
    title: '新会话',
    scope: 'video',
    video: sourceVideo,
    videoKey: `generic\u0000${sourceVideo.vid}`,
    createdAt: 1,
    updatedAt: 1,
    status: 'active',
  };
}

describe('App executable chat message flow', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let storageListeners: Set<(changes: Record<string, chrome.storage.StorageChange>) => void>;
  let connect: ReturnType<typeof vi.fn>;
  let releaseMessages!: () => void;
  let portMessageHandler: ((message: { type: string; message?: string; sessionId?: string; turnId?: string }) => void) | undefined;
  let settings!: Settings;
  let currentVideo = video;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    storageListeners = new Set();
    currentVideo = video;
    settings = {
      providers: [], activeProviderId: null,
      asr: { enabled: false, baseURL: '', apiKey: '', model: '' }, language: 'zh-CN',
      autoFetchOnLoad: false, theme: 'system', mcpServers: [], extraSites: [],
      chat: { saveHistory: true, autoTitle: true }, subtitle: { bilingual: false, targetLang: 'zh-CN', fontSize: 'sm' },
      export: { defaultFormat: 'markdown', includeTimestamps: true }, knowledgeBase: { autoIndex: false }, quickPrompts: [],
    };
    settings.quickPrompts = [{
      id: 'quick-test', name: '核心观点', prompt: '提炼核心观点', scope: 'video', enabled: true, order: 0,
    }];
    const messagesReady = new Promise<void>((resolve) => {
      releaseMessages = resolve;
    });
    send = vi.fn(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: currentVideo, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'CREATE_CONVERSATION') {
        return durable(currentVideo.vid === 'video-b' ? 'durable-b' : 'durable-1', currentVideo);
      }
      if (message.type === 'GET_CONVERSATION_MESSAGES') return messagesReady.then(() => []);
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'FETCH_TRANSCRIPT') return { ok: false, reason: 'no-subtitles' };
      throw new Error(`unexpected message ${message.type}`);
    });
    connect = vi.fn(() => ({
      onMessage: {
        addListener: (handler: (message: { type: string; message?: string; sessionId?: string; turnId?: string }) => void) => {
          portMessageHandler = handler;
        },
        removeListener: vi.fn(),
      },
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
      postMessage: vi.fn(), disconnect: vi.fn(),
    }));
    vi.stubGlobal('chrome', {
      runtime: { sendMessage: send, connect, openOptionsPage: vi.fn() },
      storage: { local: { onChanged: { addListener: (listener: any) => storageListeners.add(listener), removeListener: (listener: any) => storageListeners.delete(listener) } } },
      tabs: { query: vi.fn(async () => [{ id: 7 }]), onActivated: { addListener: vi.fn(), removeListener: vi.fn() }, onUpdated: { addListener: vi.fn(), removeListener: vi.fn() }, sendMessage: vi.fn() },
    });
    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'turn-1') });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout, clearTimeout, innerHeight: 800, innerWidth: 500,
      getSelection: () => null,
    });
    vi.stubGlobal('document', { documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() } });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 7,
        state: {
          video: currentVideo,
          transcript: {
            tid: currentVideo.tid, vid: currentVideo.vid, source: 'native', lang: 'zh', fetchedAt: 1,
            cues: [{ idx: 0, fromMs: 0, toMs: 1_000, content: '字幕内容' }],
          },
          currentMs: 0,
        },
        loading: false,
        failure: null,
        refresh: vi.fn(),
        fetchTranscript: vi.fn(),
        seek: vi.fn(),
      }),
    }));
    vi.doMock('./useAsr', () => ({
      useAsr: () => ({ running: false, error: null, stage: null, cues: [], start: vi.fn(), stop: vi.fn() }),
    }));
    vi.doMock('@/ui/useTheme', () => ({ useTheme: () => ['light', vi.fn()] }));
    ({ App } = await import('./App'));
  });

  afterEach(() => {
    releaseMessages?.();
    act(() => {
      for (const renderer of renderers) renderer.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not emit the first send until the durable session has been created', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
      for (let index = 0; index < 5; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: 'hello' } });
    });
    await act(async () => {
      const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
      sendButton?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(send.mock.calls.map(([message]) => message.type)).toContain('CREATE_CONVERSATION');
    expect(connect).toHaveBeenCalled();
    const port = connect.mock.results[0]?.value;
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'send')).toBe(false);
    await act(async () => {
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string; sessionId?: string }]) =>
      message.type === 'send' && message.sessionId === 'durable-1')).toBe(true);
  });

  it('routes summary, quick prompt, and selected-caption actions through the FIFO readiness queue', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const summary = renderer.root.findAllByType('button').find((button) => button.props.children === '总结成章节');
    await act(async () => {
      summary?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const port = connect.mock.results[0]?.value;
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'summarize')).toBe(false);

    await act(async () => {
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'summarize')).toBe(true);
    await act(async () => {
      portMessageHandler?.({ type: 'done', sessionId: 'durable-1', turnId: 'turn-1' });
      await Promise.resolve();
    });

    const quick = renderer.root.findAllByType('button').find((button) => button.props.children === '核心观点');
    await act(async () => {
      quick?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'summarize')).toBe(true);

    const tabButton = renderer.root.findAllByType('button').find((button) => button.props.children === '字幕');
    await act(async () => tabButton?.props.onClick());
    const selection = {
      toString: () => '字幕内容',
      rangeCount: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 20, bottom: 20 }) }),
    };
    (globalThis.window as unknown as { getSelection: () => typeof selection }).getSelection = () => selection;
    const transcript = renderer.root.findAll((node) => typeof node.props.onMouseUp === 'function').at(-1);
    await act(async () => transcript?.props.onMouseUp());
    const ask = renderer.root.findAllByType('button').find((button) => button.props.children === '提问');
    await act(async () => {
      ask?.props.onClick();
      portMessageHandler?.({ type: 'done', sessionId: 'durable-1', turnId: 'turn-1' });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string; text?: string }]) =>
      message.type === 'send' && message.text?.includes('字幕内容'))).toBe(true);
  });

  it('applies a storage toggle while mounted and does not create after disabling', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const before = send.mock.calls.length;
    for (const listener of storageListeners) {
      listener({ settings: { newValue: { chat: { saveHistory: false } } } });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const input = renderer.root.findByType('textarea');
      input.props.onChange({ target: { value: 'temporary' } });
      input.props.onKeyDown({ key: 'Enter', shiftKey: false, preventDefault: vi.fn() });
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(send.mock.calls.slice(before).some(([message]) => message.type === 'CREATE_CONVERSATION')).toBe(false);
    const port = connect.mock.results[0]?.value;
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string; sessionId?: string }]) =>
      message.type === 'send' && message.sessionId !== 'durable-1')).toBe(true);
  });

  it('switches from temporary to durable mode while mounted before sending', async () => {
    settings.chat.saveHistory = false;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    for (const listener of storageListeners) {
      listener({ settings: { newValue: { chat: { saveHistory: true } } } });
    }
    await act(async () => {
      const input = renderer.root.findByType('textarea');
      input.props.onChange({ target: { value: 'persist this' } });
    });
    await act(async () => {
      const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
      sendButton?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const port = connect.mock.results[0]?.value;
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'send')).toBe(false);
    releaseMessages();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(send.mock.calls.map(([message]) => message.type)).toContain('CREATE_CONVERSATION');
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string; sessionId?: string }]) =>
      message.type === 'send' && message.sessionId === 'durable-1')).toBe(true);
  });

  it('dispatches queued summaries strictly one at a time and waits for the first terminal event', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '总结成章节');
    await act(async () => {
      summary()?.props.onClick();
      summary()?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    releaseMessages();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const port = connect.mock.results[0]?.value;
    const summarizeCount = () => port.postMessage.mock.calls.filter(([message]: [{ type?: string }]) => message.type === 'summarize').length;
    expect(summarizeCount()).toBe(1);

    await act(async () => {
      portMessageHandler?.({ type: 'done', sessionId: 'durable-1', turnId: 'turn-1' });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(summarizeCount()).toBe(2);
  });

  it('releases the next queued action after failure and cancellation', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '总结成章节');
    await act(async () => {
      summary()?.props.onClick();
      summary()?.props.onClick();
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const port = connect.mock.results[0]?.value;
    const summarizeCount = () => port.postMessage.mock.calls.filter(([message]: [{ type?: string }]) => message.type === 'summarize').length;
    expect(summarizeCount()).toBe(1);

    await act(async () => {
      portMessageHandler?.({ type: 'error', message: 'failed', sessionId: 'durable-1', turnId: 'turn-1' });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(summarizeCount()).toBe(2);

    await act(async () => {
      renderer.root.findAllByProps({ 'aria-label': '停止' })[0]?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'abort')).toBe(true);
  });

  it('releases the next queued action after the first action is cancelled', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '总结成章节');
    await act(async () => {
      summary()?.props.onClick();
      summary()?.props.onClick();
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const port = connect.mock.results[0]?.value;
    const summarizeCount = () => port.postMessage.mock.calls.filter(([message]: [{ type?: string }]) => message.type === 'summarize').length;
    expect(summarizeCount()).toBe(1);

    await act(async () => {
      renderer.root.findAllByProps({ 'aria-label': '停止' })[0]?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'abort')).toBe(true);
    expect(summarizeCount()).toBe(2);
  });

  it('drops an action enqueued for video A when the panel switches to video B before readiness', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    const summary = renderer.root.findAllByType('button').find((button) => button.props.children === '总结成章节');
    await act(async () => {
      summary?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    currentVideo = { ...video, vid: 'video-b', title: '视频 B' };
    await act(async () => {
      renderer.update(<App />);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    releaseMessages();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    const port = connect.mock.results[0]?.value;
    expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'summarize')).toBe(false);
  });
});
