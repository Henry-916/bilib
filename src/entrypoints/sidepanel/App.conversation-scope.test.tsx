import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo } from '@/core/transcript';

const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-test-scope',
  title: '视频：项目知识范围测试',
  url: 'https://example.com/watch?v=video-test-scope',
  durationMs: 300_000,
};

describe('App conversation-scope integration in sidepanel', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let settings: Settings;
  let conversationsList: Conversation[];
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    currentVideo = mockVideo;
    projectsList = [
      { id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 },
      { id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 },
    ];
    conversationsList = [
      {
        id: 'conv-main',
        title: '主会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 10,
        updatedAt: 10,
        status: 'active',
        projectIds: ['p1'],
      },
    ];

    settings = {
      providers: [],
      activeProviderId: null,
      asr: { enabled: false, baseURL: '', apiKey: '', model: '', language: 'auto' },
      language: 'zh-CN',
      autoFetchOnLoad: false,
      theme: 'system',
      mcpServers: [],
      extraSites: [],
      chat: { saveHistory: true, autoTitle: true },
      subtitle: { bilingual: false, targetLang: 'zh-CN', fontSize: 'sm' },
      export: { defaultFormat: 'markdown', includeTimestamps: true },
      knowledgeBase: { autoIndex: false },
      quickPrompts: [],
    };

    send = vi.fn(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'test-uuid') });
    vi.stubGlobal('window', {
      matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
      setTimeout,
      clearTimeout,
      innerHeight: 800,
      innerWidth: 500,
      getSelection: () => null,
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn() } });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: send,
        connect: vi.fn(() => ({
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
          onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
          postMessage: vi.fn(),
          disconnect: vi.fn(),
        })),
        openOptionsPage: vi.fn(),
      },
      storage: {
        local: {
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1 }]),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        sendMessage: vi.fn(),
      },
    });

    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 1,
        state: {
          video: currentVideo,
          transcript: null,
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
    act(() => {
      for (const r of renderers) r.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders neutral "知识范围" affordance in chat header without claiming raw effective count', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const scopeBtn = renderer.root.findByProps({ 'aria-label': '知识范围' });
    expect(scopeBtn).toBeDefined();
    expect(scopeBtn.props.disabled).toBe(false);
    expect(scopeBtn.props.title).toBe('知识范围');

    // No raw count chip making false claims about effective count
    expect(renderer.root.findAllByProps({ 'data-testid': 'scope-chip' }).length).toBe(0);
  });

  it('disables "知识范围" affordance when conversations are loading with clear title', async () => {
    let resolveConvs!: (convs: Conversation[]) => void;
    const pendingConvs = new Promise<Conversation[]>((resolve) => {
      resolveConvs = resolve;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return pendingConvs;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const scopeBtn = renderer.root.findByProps({ 'aria-label': '知识范围' });
    expect(scopeBtn.props.disabled).toBe(true);
    expect(scopeBtn.props.title).toBe('会话加载中…');

    // Resolve conversations
    await act(async () => {
      resolveConvs(conversationsList);
    });

    // Enabled after load
    expect(scopeBtn.props.disabled).toBe(false);
    expect(scopeBtn.props.title).toBe('知识范围');
  });

  it('disables "知识范围" affordance when saveHistory is false (temporary session)', async () => {
    settings.chat.saveHistory = false;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const scopeBtn = renderer.root.findByProps({ 'aria-label': '知识范围' });
    expect(scopeBtn).toBeDefined();
    expect(scopeBtn.props.disabled).toBe(true);
    expect(scopeBtn.props.title).toContain('临时会话不保存知识范围');
  });

  it('opens ConversationProjectScopeDrawer when "知识范围" button is clicked and closes on close', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Drawer should not be rendered initially
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' }).length,
    ).toBe(0);

    // Click "知识范围" button
    const scopeBtn = renderer.root.findByProps({ 'aria-label': '知识范围' });
    await act(async () => {
      scopeBtn.props.onClick();
    });

    // Drawer is now open
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' }).length,
    ).toBe(1);

    // Close button clicked
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Drawer is closed
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' }).length,
    ).toBe(0);
  });
});
