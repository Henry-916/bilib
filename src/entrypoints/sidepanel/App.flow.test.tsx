import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type Cue, type VideoInfo } from '@/core/transcript';

function getNodeText(node: any): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(getNodeText).join('');
  if (node.props?.children) return getNodeText(node.props.children);
  if (Array.isArray(node.children)) return node.children.map(getNodeText).join('');
  return '';
}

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
  let currentTabId: number | null = 7;
  let asrMockState: {
    running: boolean;
    armed: boolean;
    stage: string | null;
    error: string | null;
    cues: Cue[];
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    storageListeners = new Set();
    currentVideo = video;
    currentTabId = 7;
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
      {
        id: 'quick-global',
        name: '全局知识',
        prompt: '基于已关联项目回答问题',
        scope: 'global',
        enabled: true,
        order: 2,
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
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });
    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: currentTabId,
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
    asrMockState = {
      running: false,
      armed: false,
      stage: null,
      error: null,
      cues: [],
      start: vi.fn(),
      stop: vi.fn(),
    };
    vi.doMock('./useAsr', () => ({
      useAsr: () => asrMockState,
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

    const tabButton = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((button) => button.props['aria-label'] === '字幕');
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

  it('handles history drawer opening, new session creation, and noninteractive title display', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
      releaseMessages();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // History item in overflow menu
    const overflowTrigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      overflowTrigger.props.onClick();
    });
    const menu = renderer.root.findByProps({ role: 'menu' });
    const historyBtn = menu.findAllByType('button').find(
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

    // The drawer header carries no export of its own: with no conversations
    // there is nothing listed, and so nothing to export.
    expect(
      renderer.root.findAllByProps({ 'aria-label': '导出会话记录 (Markdown)' }),
    ).toHaveLength(0);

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

    // History button in overflow menu
    const overflowTrigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      overflowTrigger.props.onClick();
    });
    const menu = renderer.root.findByProps({ role: 'menu' });
    const historyBtn = menu.findAllByType('button').find(
      (b) => b.props.title === '历史会话',
    );
    expect(historyBtn).toBeDefined();

    // No separate conversation title span should be rendered
    const titleSpans = renderer.root.findAllByType('span').filter(
      (s) => s.props.title && s.props.className?.includes('truncate') && s.parent?.type !== 'button',
    );
    expect(titleSpans).toHaveLength(0);

    // Empty state without video prompts to open video
    const emptyCard = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video' });
    expect(emptyCard).toBeDefined();
    const emptyNotice = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video-title' });
    expect(getNodeText(emptyNotice)).toBe('这一页还没有视频。');
    const emptyGuidance = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video-description' });
    expect(getNodeText(emptyGuidance)).toContain('在这个标签页打开 YouTube 或哔哩哔哩的视频');
  });

  it('enables and emits tabless chat.send without tabId when durable active conversation has project scope on no-video page', async () => {
    currentVideo = null;
    currentTabId = null;
    const scopedConv: Conversation = {
      id: 'conv-project-1',
      title: '项目知识库会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['proj-1'],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [scopedConv];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [{ id: 'proj-1', name: '项目一' }];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Active conversation title is displayed
    const titleSpan = renderer.root.findAllByType('span').find(
      (s) => s.props.title === '项目知识库会话' && s.props.className?.includes('truncate'),
    );
    expect(titleSpan).toBeDefined();

    // Empty state guidance recognizes project scope
    const emptyNotice = renderer.root.findAllByType('p').find((p) => p.props.children === '关于已关联项目，问点什么。');
    expect(emptyNotice).toBeDefined();

    // Type a message
    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '关于项目知识库的提问' } });
    });

    // Send button should be enabled
    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(false);

    // Send message
    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    expect(port).toBeDefined();
    const sendCalls = port.postMessage.mock.calls
      .map(([msg]: [{ type?: string; tabId?: number; text?: string; sessionId?: string }]) => msg)
      .filter((msg: { type?: string }) => msg.type === 'send');
    expect(sendCalls.length).toBeGreaterThan(0);
    const sent = sendCalls[0];
    expect(sent.tabId).toBeUndefined();
    expect(sent.text).toBe('关于项目知识库的提问');
    expect(sent.sessionId).toBe('conv-project-1');
  });

  it('disables tabless chat submit when active conversation has empty projectIds on no-video page', async () => {
    currentVideo = null;
    currentTabId = null;
    const emptyConv: Conversation = {
      id: 'conv-empty-1',
      title: '未关联项目会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: [],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [emptyConv];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '提问内容' } });
    });

    // Send button must remain disabled because projectIds is empty and tabId is null
    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(true);

    // Attempting to submit must not emit send
    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    if (port) {
      expect(port.postMessage.mock.calls.some(([m]: [{ type?: string }]) => m.type === 'send')).toBe(false);
    }
  });

  it('disables tabless chat submit when history saving is off (temporary session) on no-video page', async () => {
    currentVideo = null;
    currentTabId = null;
    settings.chat.saveHistory = false;

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '临时提问' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(true);
  });

  it('keeps summarize, capture-frame, selection explanation, and video presets tab-gated, while global preset is usable tabless when project-scoped', async () => {
    currentVideo = null;
    currentTabId = null;
    const scopedConv: Conversation = {
      id: 'conv-project-1',
      title: '项目会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['proj-1'],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [scopedConv];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [{ id: 'proj-1', name: '项目一' }];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Summarize preset button is disabled without tab
    const summaryBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '章节总结');
    expect(summaryBtn).toBeDefined();
    expect(summaryBtn?.props.disabled).toBe(true);

    // Video-scoped preset button is disabled without tab
    const videoPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '核心观点');
    expect(videoPromptBtn).toBeDefined();
    expect(videoPromptBtn?.props.disabled).toBe(true);

    // Global preset button is enabled because active durable conversation has project scope
    const globalPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '全局知识');
    expect(globalPromptBtn).toBeDefined();
    expect(globalPromptBtn?.props.disabled).toBe(false);

    // Click global preset button -> emits tabless chat.send
    await act(async () => {
      globalPromptBtn?.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    expect(port).toBeDefined();
    const sendCalls = port.postMessage.mock.calls
      .map(([msg]: [{ type?: string; tabId?: number; text?: string }]) => msg)
      .filter((msg: { type?: string }) => msg.type === 'send');
    expect(sendCalls.length).toBeGreaterThan(0);
    const sentPrompt = sendCalls.find((c: { text?: string }) => c.text === '基于已关联项目回答问题');
    expect(sentPrompt).toBeDefined();
    expect(sentPrompt.tabId).toBeUndefined();

    // Capture-frame button is disabled without tab
    const captureBtn = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '截图提问');
    expect(captureBtn).toBeDefined();
    expect(captureBtn?.props.disabled).toBe(true);
  });

  it('proves tabless send and disabled video-only controls when active tab exists (tabId is non-null) but video is null and session is project-scoped', async () => {
    currentVideo = null;
    currentTabId = 7;
    const scopedConv: Conversation = {
      id: 'conv-project-scoped-tab',
      title: '有Tab无视频项目会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['proj-1'],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [scopedConv];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [{ id: 'proj-1', name: '项目一' }];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Empty state guidance and composer placeholder recognize project scope despite non-null tabId
    const emptyNotice = renderer.root.findAllByType('p').find((p) => p.props.children === '关于已关联项目，问点什么。');
    expect(emptyNotice).toBeDefined();

    const input = renderer.root.findByType('textarea');
    expect(input.props.placeholder).toBe('向项目知识提问…');

    // Video-only controls are disabled despite non-null tabId
    const summaryBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '章节总结');
    expect(summaryBtn).toBeDefined();
    expect(summaryBtn?.props.disabled).toBe(true);

    const videoPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '核心观点');
    expect(videoPromptBtn).toBeDefined();
    expect(videoPromptBtn?.props.disabled).toBe(true);

    const captureBtn = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '截图提问');
    expect(captureBtn).toBeDefined();
    expect(captureBtn?.props.disabled).toBe(true);

    // Global preset is enabled for project-scoped session
    const globalPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '全局知识');
    expect(globalPromptBtn).toBeDefined();
    expect(globalPromptBtn?.props.disabled).toBe(false);

    // Plain text input enables submit
    await act(async () => {
      input.props.onChange({ target: { value: '向项目知识库发起提问' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(false);

    // Submit plain message -> emits tabless chat.send (tabId is omitted/undefined)
    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    expect(port).toBeDefined();
    const sendCalls = port.postMessage.mock.calls
      .map(([msg]: [{ type?: string; tabId?: number; text?: string; sessionId?: string }]) => msg)
      .filter((msg: { type?: string }) => msg.type === 'send');
    expect(sendCalls.length).toBeGreaterThan(0);
    const sent = sendCalls[0];
    expect(sent.tabId).toBeUndefined();
    expect(sent.text).toBe('向项目知识库发起提问');
    expect(sent.sessionId).toBe('conv-project-scoped-tab');

    // Finish streaming for the first turn so quick prompts remount
    await act(async () => {
      portMessageHandler?.({ type: 'done', sessionId: 'conv-project-scoped-tab', turnId: 'turn-1' });
      await Promise.resolve();
    });

    // Global preset also sends tabless without tabId
    const remountedGlobalBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '全局知识');
    expect(remountedGlobalBtn).toBeDefined();
    expect(remountedGlobalBtn?.props.disabled).toBe(false);

    await act(async () => {
      remountedGlobalBtn?.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const updatedSendCalls = port.postMessage.mock.calls
      .map(([msg]: [{ type?: string; tabId?: number; text?: string }]) => msg)
      .filter((msg: { type?: string }) => msg.type === 'send');
    const sentPreset = updatedSendCalls.find((c: { text?: string }) => c.text === '基于已关联项目回答问题');
    expect(sentPreset).toBeDefined();
    expect(sentPreset.tabId).toBeUndefined();
  });

  it('keeps submit and video-only controls disabled when active tab exists (tabId is non-null) but video is null and session is unscoped', async () => {
    currentVideo = null;
    currentTabId = 7;
    const unscopedConv: Conversation = {
      id: 'conv-unscoped-tab',
      title: '有Tab无视频无项目会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: [],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [unscopedConv];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Empty state guidance indicates no video detected
    const emptyNotice = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video-title' });
    expect(getNodeText(emptyNotice)).toBe('这一页还没有视频。');

    // All presets and capture are disabled: tab presence must not fake video context
    const summaryBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '章节总结');
    expect(summaryBtn?.props.disabled).toBe(true);

    const videoPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '核心观点');
    expect(videoPromptBtn?.props.disabled).toBe(true);

    const captureBtn = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '截图提问');
    expect(captureBtn?.props.disabled).toBe(true);

    const globalPromptBtn = renderer.root.findAllByType('button').find((b) => b.props.children === '全局知识');
    expect(globalPromptBtn?.props.disabled).toBe(true);

    // Typing text does not enable submit because there is neither video nor project scope
    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '尝试提问' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(true);

    // Clicking send does nothing
    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    if (port) {
      expect(port.postMessage.mock.calls.some(([m]: [{ type?: string }]) => m.type === 'send')).toBe(false);
    }
  });

  it('keeps submit disabled when active tab exists (tabId is non-null) but video is null and saveHistory is false', async () => {
    currentVideo = null;
    currentTabId = 7;
    settings.chat.saveHistory = false;

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '临时会话提问' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(true);

    const captureBtn = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '截图提问');
    expect(captureBtn?.props.disabled).toBe(true);
  });

  it('disables or omits selection ask control and prevents chat send when tab exists but video is null', async () => {
    currentVideo = null;
    currentTabId = 7;

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      throw new Error(`unexpected message ${message.type}`);
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch to transcript tab
    const tabButton = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((button) => button.props['aria-label'] === '字幕');
    await act(async () => tabButton?.props.onClick());

    // Simulate text selection in transcript pane
    const selection = {
      toString: () => '无视频选中文本',
      rangeCount: 1,
      getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 20, bottom: 20 }) }),
    };
    (globalThis.window as unknown as { getSelection: () => typeof selection }).getSelection = () => selection;
    const transcript = renderer.root.findAll((node) => typeof node.props.onMouseUp === 'function').at(-1);
    await act(async () => transcript?.props.onMouseUp());

    // Selection ask control must be absent or disabled
    const ask = renderer.root.findAllByType('button').find((button) => button.props.children === '提问');
    expect(ask == null || ask.props.disabled).toBe(true);

    if (ask) {
      expect(ask.props.disabled).toBe(true);
      await act(async () => {
        ask.props.onClick?.();
        await Promise.resolve();
      });
    }

    // Must not call chat send
    const port = connect.mock.results[0]?.value;
    if (port) {
      expect(port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'send')).toBe(false);
    }
  });

  it('recovers from history restoration failure via retry affordance and permits subsequent send', async () => {
    let failMessages = true;
    send.mockImplementation(async (message: { type: string; conversationId?: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: currentVideo, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [durable('durable-1', currentVideo ?? video)];
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        if (failMessages) throw new Error('Database history read failed');
        return [];
      }
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'FETCH_TRANSCRIPT') return { ok: false, reason: 'no-subtitles' };
      throw new Error(`unexpected message ${message.type}`);
    });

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

    // 1. Initial restoration failed: assert retry button is present in error display
    const retryBtn = renderer.root.findAllByType('button').find(
      (b) => b.props['aria-label'] === '重试加载历史' || (Array.isArray(b.props.children) && b.props.children.includes('重试')),
    );
    expect(retryBtn).toBeDefined();

    const alertElements = renderer.root.findAllByProps({ role: 'alert' });
    expect(alertElements.length).toBeGreaterThan(0);
    expect(
      alertElements.some((el) =>
        el.findAll((n) => typeof n.children?.[0] === 'string' && n.children[0].includes('加载会话历史失败')).length > 0,
      ),
    ).toBe(true);

    // 2. Blocked send: typing and attempting to send does NOT post to port
    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: 'test blocked message' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    await act(async () => {
      sendButton?.props.onClick();
      await Promise.resolve();
    });

    const port = connect.mock.results[0]?.value;
    expect(port).toBeDefined();
    expect(
      port.postMessage.mock.calls.some(([message]: [{ type?: string }]) => message.type === 'send'),
    ).toBe(false);

    // 3. Mock history succeeds
    failMessages = false;

    // 4. Click retry button
    await act(async () => {
      retryBtn!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
      for (let index = 0; index < 5; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    // 5. Error and retry affordance are cleared
    expect(renderer.root.findAllByProps({ 'aria-label': '重试加载历史' })).toHaveLength(0);

    // 6. Normal send is enabled and succeeds
    await act(async () => {
      sendButton?.props.onClick();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(
      port.postMessage.mock.calls.some(
        ([message]: [{ type?: string; sessionId?: string }]) =>
          message.type === 'send' && message.sessionId === 'durable-1',
      ),
    ).toBe(true);
  });

  it('renders "取消等待" label when armed, displays instruction note, and stop click cancels run', async () => {
    settings.asr.enabled = true;
    asrMockState.running = true;
    asrMockState.armed = true;
    asrMockState.stage = '请在视频标签页点击扩展工具栏图标以开始录制';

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

    // 1. Button label should be "取消等待" in overflow menu
    const overflowTrigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      overflowTrigger.props.onClick();
    });
    const asrButton = renderer.root.findAllByType('button').find((b) => getNodeText(b).includes('取消等待'));
    expect(asrButton).toBeDefined();

    // 2. Stage text conveying toolbar icon instruction should be displayed in Note
    const note = renderer.root.findAllByType('div').find((d) => getNodeText(d).includes('请在视频标签页点击扩展工具栏图标以开始录制'));
    expect(note).toBeDefined();

    // 3. Existing stop action stays cancellation: clicking "取消等待" calls asr.stop()
    await act(async () => {
      asrButton?.props.onClick();
    });
    expect(asrMockState.stop).toHaveBeenCalledTimes(1);
    expect(asrMockState.start).not.toHaveBeenCalled();
  });

  it('renders "停止识别" when running and not armed, and "语音识别" when idle', async () => {
    settings.asr.enabled = true;
    asrMockState.running = true;
    asrMockState.armed = false;
    asrMockState.stage = '正在录制音频…';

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

    const overflowTrigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      overflowTrigger.props.onClick();
    });
    const stopButton = renderer.root.findAllByType('button').find((b) => getNodeText(b).includes('停止识别'));
    expect(stopButton).toBeDefined();
    await act(async () => {
      stopButton?.props.onClick();
    });
    expect(asrMockState.stop).toHaveBeenCalledTimes(1);

    // Now switch to idle
    asrMockState.running = false;
    asrMockState.armed = false;
    asrMockState.stage = null;

    let idleRenderer!: ReactTestRenderer;
    await act(async () => {
      idleRenderer = create(<App />);
      renderers.push(idleRenderer);
      await Promise.resolve();
      await Promise.resolve();
      for (let index = 0; index < 5; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    const idleOverflowTrigger = idleRenderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      idleOverflowTrigger.props.onClick();
    });
    const idleButton = idleRenderer.root.findAllByType('button').find((b) => getNodeText(b).includes('语音识别'));
    expect(idleButton).toBeDefined();
    await act(async () => {
      idleButton?.props.onClick();
    });
    expect(asrMockState.start).toHaveBeenCalledWith(7);
  });
});
