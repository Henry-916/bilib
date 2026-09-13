import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo } from '@/core/transcript';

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
    videoKey: makeVideoKey(sourceVideo),
    createdAt: 1,
    updatedAt: 1,
    status: 'active',
    projectIds: [],
  };
}

describe('App executable chat message flow', () => {
  let App: typeof import('./App').App;
  let ConversationDrawer: typeof import('./ConversationDrawer').ConversationDrawer;
  let send: ReturnType<typeof vi.fn>;
  let storageListeners: Set<(changes: Record<string, chrome.storage.StorageChange>) => void>;
  let connect: ReturnType<typeof vi.fn>;
  let releaseMessages!: () => void;
  let portMessageHandler: ((message: { type: string; message?: string; sessionId?: string; turnId?: string }) => void) | undefined;
  let settings!: Settings;
  let currentVideo: VideoInfo | null = video;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    storageListeners = new Set();
    currentVideo = video;
    settings = {
      providers: [], activeProviderId: null,
      asr: { enabled: false, baseURL: '', apiKey: '', model: '', language: 'auto' as const }, language: 'zh-CN',
      autoFetchOnLoad: false, theme: 'system', mcpServers: [], extraSites: [],
      chat: { saveHistory: true, autoTitle: true }, subtitle: { bilingual: false, targetLang: 'zh-CN', fontSize: 'sm' },
      export: { defaultFormat: 'markdown', includeTimestamps: true }, knowledgeBase: { autoIndex: false }, quickPrompts: [],
    };
    settings.quickPrompts = [
      {
        id: 'preset-summary',
        name: '章节总结',
        prompt: '请根据当前视频字幕，将视频总结为结构清晰的章节大纲，并带上时间戳。',
        scope: 'video',
        enabled: true,
        order: 0,
      },
      {
        id: 'quick-test',
        name: '核心观点',
        prompt: '提炼核心观点',
        scope: 'video',
        enabled: true,
        order: 1,
      },
    ];
    const messagesReady = new Promise<void>((resolve) => {
      releaseMessages = resolve;
    });
    send = vi.fn(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: currentVideo, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'CREATE_CONVERSATION') {
        const v = currentVideo ?? video;
        return durable(v.vid === 'video-b' ? 'durable-b' : 'durable-1', v);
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
          transcript: currentVideo
            ? {
                tid: currentVideo.tid,
                vid: currentVideo.vid,
                source: 'native',
                lang: 'zh',
                fetchedAt: 1,
                cues: [{ idx: 0, fromMs: 0, toMs: 1_000, content: '字幕内容' }],
              }
            : null,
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
    ({ ConversationDrawer } = await import('./ConversationDrawer'));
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

    const summary = renderer.root.findAllByType('button').find((button) => button.props.children === '章节总结');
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

    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '章节总结');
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
    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '章节总结');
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
    const summary = () => renderer.root.findAllByType('button').find((button) => button.props.children === '章节总结');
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
    const summary = renderer.root.findAllByType('button').find((button) => button.props.children === '章节总结');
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

  it('renders enabled and sorted quick prompts only above input and not in empty state', async () => {
    settings.quickPrompts = [
      { id: 'p2', name: '提示词二', prompt: '二', scope: 'video', enabled: true, order: 2 },
      { id: 'p1', name: '提示词一', prompt: '一', scope: 'video', enabled: true, order: 1 },
      { id: 'p-disabled', name: '已禁用提示词', prompt: '禁', scope: 'video', enabled: false, order: 0 },
    ];
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Disabled prompt does not appear anywhere
    expect(renderer.root.findAllByType('button').some((b) => b.props.children === '已禁用提示词')).toBe(false);

    // Enabled prompts appear exactly once (above input, not duplicated in empty state)
    const p1Buttons = renderer.root.findAllByType('button').filter((b) => b.props.children === '提示词一');
    const p2Buttons = renderer.root.findAllByType('button').filter((b) => b.props.children === '提示词二');
    expect(p1Buttons).toHaveLength(1);
    expect(p2Buttons).toHaveLength(1);

    // Sorted by order (p1 order 1 appears before p2 order 2)
    const allButtons = renderer.root.findAllByType('button');
    expect(allButtons.indexOf(p1Buttons[0]!)).toBeLessThan(allButtons.indexOf(p2Buttons[0]!));

    // Old standalone button "总结成章节" must not exist
    expect(renderer.root.findAllByType('button').some((b) => b.props.children === '总结成章节')).toBe(false);
  });

  it('handles history drawer opening, new session creation, noninteractive title display, and accessible export state', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // History button fixed reading "历史会话"
    const historyBtn = renderer.root.findAllByType('button').find(
      (b) => b.props.title === '历史会话' && b.props['aria-label'] === '历史会话',
    );
    expect(historyBtn).toBeDefined();

    const findConversationTitle = () => renderer.root.findAllByType('span').find(
      (s) => s.props.title === '新会话' && s.props.className?.includes('truncate') && s.parent?.type !== 'button',
    );
    // Before creating or selecting an active conversation, no fake title is shown.
    expect(findConversationTitle()).toBeUndefined();

    // Clicking history button opens ConversationDrawer
    const getDrawer = () => renderer.root.findByType(ConversationDrawer);
    expect(getDrawer().props.isOpen).toBe(false);
    await act(async () => {
      historyBtn?.props.onClick();
    });
    expect(getDrawer().props.isOpen).toBe(true);

    // Export button has clear tooltip, accessible name, and disabled when empty
    const exportBtn = renderer.root.findAllByType('button').find(
      (b) => b.props['aria-label'] === '导出会话记录 (Markdown)',
    );
    expect(exportBtn).toBeDefined();
    expect(exportBtn?.props.title).toBe('导出会话记录 (Markdown)');
    expect(exportBtn?.props.disabled).toBe(true);

    // New session button creates conversation
    const newSessionBtn = renderer.root.findAllByType('button').find(
      (b) => b.props.title === '新建会话' && b.props['aria-label'] === '新建会话',
    );
    expect(newSessionBtn).toBeDefined();
    const callsBefore = send.mock.calls.filter(([m]) => m.type === 'CREATE_CONVERSATION').length;
    await act(async () => {
      newSessionBtn?.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });
    const callsAfter = send.mock.calls.filter(([m]) => m.type === 'CREATE_CONVERSATION').length;
    expect(callsAfter).toBeGreaterThan(callsBefore);

    // After creating a conversation, its title is rendered as non-interactive text with tooltip
    const titleSpan = findConversationTitle();
    expect(titleSpan).toBeDefined();
    expect(titleSpan?.props.title).toBe('新会话');
    expect(titleSpan?.props.className).toContain('truncate');
    expect(titleSpan?.props.onClick).toBeUndefined();
    expect(titleSpan?.parent?.type).not.toBe('button');
  });

  it('does not render fake title when no active conversation, and displays appropriate empty state guidance', async () => {
    // When no video is present
    currentVideo = null;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // History button still exists
    const historyBtn = renderer.root.findAllByType('button').find(
      (b) => b.props.title === '历史会话',
    );
    expect(historyBtn).toBeDefined();

    // No separate conversation title span should be rendered
    const titleSpans = renderer.root.findAllByType('span').filter(
      (s) => s.props.title && s.props.className?.includes('truncate') && s.parent?.type !== 'button',
    );
    expect(titleSpans).toHaveLength(0);

    // Empty state without video prompts to open video
    const emptyNotice = renderer.root.findAllByType('p').find((p) => p.props.children === '未检测到视频');
    expect(emptyNotice).toBeDefined();
    const emptyGuidance = renderer.root.findAllByType('p').find((p) => p.props.children === '请在当前标签页打开支持的视频');
    expect(emptyGuidance).toBeDefined();
  });
});
