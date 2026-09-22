import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, FetchFailure, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type Transcript, type VideoInfo } from '@/core/transcript';

/**
 * The conversation actions live in the chat pane now, not the global header, so
 * a test that parks on 字幕 has to come back before it can reach them.
 */
async function ensureChatTab(renderer: ReactTestRenderer) {
  const chatTab = renderer.root
    .findAllByProps({ role: 'tab' })
    .find((b) => b.props['aria-label'] === '对话');
  if (chatTab && chatTab.props['aria-selected'] !== true) {
    await act(async () => {
      chatTab.props.onClick();
    });
  }
}


const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-ia-1',
  title: 'IA 重构测试视频',
  url: 'https://example.com/watch?v=video-ia-1',
  durationMs: 300_000,
};

const mockTranscript: Transcript = {
  tid: 'generic',
  vid: 'video-ia-1',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: Date.now(),
  cues: [
    { idx: 0, fromMs: 0, toMs: 2000, content: '第一行字幕' },
    { idx: 1, fromMs: 2000, toMs: 5000, content: '第二行字幕' },
  ],
};

function getNodeText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(getNodeText).join('');
  if (typeof node === 'object' && 'children' in (node as Record<string, unknown>)) {
    return getNodeText((node as { children: unknown }).children);
  }
  return '';
}

describe('Sidepanel IA Phase 1 Architecture & UI Regressions', () => {
  let App: typeof import('./App').App;
  let ConversationDrawer: typeof import('./ConversationDrawer').ConversationDrawer;
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let currentTranscript: Transcript | null = null;
  let currentLoading = false;
  let currentFailure: FetchFailure | null = null;
  let settings: Settings;
  let conversationsList: Conversation[];
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  let memberships: Set<string>;
  let localStorageData: Record<string, unknown>;
  let customChatHook: (() => unknown) | null = null;
  const renderers: ReactTestRenderer[] = [];
  const downloadedFiles: Array<{ filename: string; content: string }> = [];

  beforeEach(async () => {
    vi.resetModules();
    currentVideo = mockVideo;
    currentTranscript = null;
    currentLoading = false;
    currentFailure = null;
    memberships = new Set<string>();
    localStorageData = {};
    customChatHook = null;
    downloadedFiles.length = 0;

    projectsList = [
      { id: 'p1', name: '项目一', createdAt: 100, updatedAt: 100 },
      { id: 'p2', name: '项目二', createdAt: 200, updatedAt: 200 },
    ];

    conversationsList = [
      {
        id: 'conv-1',
        title: '活跃会话',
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
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        return projectsList.filter((p) => memberships.has(p.id));
      }
      if (message.type === 'CREATE_CONVERSATION') {
        const newConv: Conversation = {
          id: 'conv-new',
          title: '新会话',
          scope: 'video',
          video: currentVideo,
          videoKey: currentVideo ? makeVideoKey(currentVideo) : null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          status: 'active',
          projectIds: [],
        };
        conversationsList.unshift(newConv);
        return newConv;
      }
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
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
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
        getURL: vi.fn((path: string) => `chrome-extension://mock-id/${path}`),
      },
      storage: {
        local: {
          get: vi.fn(async (key: string | null) => {
            if (typeof key === 'string') return { [key]: localStorageData[key] };
            return { ...localStorageData };
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStorageData, items);
          }),
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1, windowId: 10 }] as chrome.tabs.Tab[]),
        create: vi.fn(async () => ({ id: 100 }) as chrome.tabs.Tab),
        update: vi.fn(async () => ({ id: 1 }) as chrome.tabs.Tab),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        sendMessage: vi.fn(),
      },
      windows: {
        update: vi.fn(async () => ({ id: 10 })),
      },
    });

    vi.doMock('@/core/export', async (importOriginal) => {
      const original = (await importOriginal()) as Record<string, unknown>;
      return {
        ...original,
        downloadFile: vi.fn((content: string, filename: string) => {
          downloadedFiles.push({ filename, content });
        }),
      };
    });

    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 1,
        state: {
          video: currentVideo,
          transcript: currentTranscript,
          currentMs: 0,
        },
        loading: currentLoading,
        failure: currentFailure,
        refresh: vi.fn(),
        fetchTranscript: vi.fn(),
        seek: vi.fn(),
      }),
    }));

    vi.doMock('./useAsr', () => ({
      useAsr: () => ({
        running: false,
        armed: false,
        error: null,
        stage: null,
        cues: [],
        start: vi.fn(),
        stop: vi.fn(),
      }),
    }));

    vi.doMock('./useChat', async (importOriginal) => {
      const original = (await importOriginal()) as { useChat: (sessionId?: string | null, tabId?: number | null) => unknown };
      return {
        ...original,
        useChat: (sessionId?: string | null, tabId?: number | null) => {
          if (customChatHook) {
            return customChatHook();
          }
          return original.useChat(sessionId, tabId);
        },
      };
    });

    vi.doMock('@/ui/useTheme', () => ({ useTheme: () => ['light', vi.fn()] }));

    ({ App } = await import('./App'));
    ({ ConversationDrawer } = await import('./ConversationDrawer'));
  });

  afterEach(() => {
    act(() => {
      for (const r of renderers) r.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function openOverflowMenu(renderer: ReactTestRenderer) {
    if (renderer.root.findAllByProps({ role: 'menu' }).length === 0) {
      const trigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
      await act(async () => {
        trigger.props.onClick();
      });
    }
    return renderer.root.findByProps({ role: 'menu' });
  }

  async function getMenuItem(renderer: ReactTestRenderer, props: Record<string, unknown>) {
    const menu = await openOverflowMenu(renderer);
    return menu.findByProps(props);
  }

  it('1. converges header bands to exactly three horizontal bands and migrates testids', async () => {
    memberships.add('p1');
    memberships.add('p2');

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Band 1: 视频行 (Title, OverflowMenu 包含加入项目 with badge=2, Workspace button)
    const videoTitle = renderer.root
      .findAllByType('div')
      .find((d) => d.props.title === 'IA 重构测试视频' && d.props.className?.includes('truncate'));
    expect(videoTitle).toBeDefined();

    const joinProjectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(joinProjectBtn).toBeDefined();
    // Badge reflects joined count = 2
    const badge = joinProjectBtn.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(getNodeText(badge)).toBe('2');

    // Contract testid: open-workspace-btn inside overflow menu
    const openWorkspaceBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    expect(openWorkspaceBtn).toBeDefined();

    // While drawer is closed, no hidden compatibility container exists
    expect(renderer.root.findAllByProps({ 'data-testid': 'current-video-projects' }).length).toBe(0);

    // Open "加入项目" panel to inspect truthful, visible semantic project-ownership hosts
    await act(async () => {
      joinProjectBtn.props.onClick();
    });

    // Contract testids for current-video-projects in ProjectSelectDrawer
    expect(renderer.root.findAllByProps({ 'data-testid': 'current-video-projects' }).length).toBe(1);
    const videoChips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(videoChips.length).toBe(2);
    expect(videoChips[0]!.props.title).toBe('项目一');
    expect(videoChips[1]!.props.title).toBe('项目二');

    // OverflowMenu exists
    const overflowTrigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    expect(overflowTrigger).toBeDefined();

    // Band 2: 范围行 (chat-context-area, scope chips, 新会话, 历史会话; 知识范围 drawer removed in Phase 2)
    const contextArea = renderer.root.findByProps({ 'data-testid': 'chat-context-area' });
    expect(contextArea).toBeDefined();

    // Context video pill
    const contextVideo = renderer.root.findByProps({ 'data-testid': 'chat-context-video' });
    expect(contextVideo).toBeDefined();

    // Context project scope chips (only p1 from active conversation)
    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('项目一');

    // Phase 2 scope contract: No legacy Drawer opener button or Drawer residue
    expect(renderer.root.findAllByProps({ 'aria-label': '知识范围' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' })).toHaveLength(0);
    const scopeOpenerButtons = renderer.root.findAllByType('button').filter(
      (b) =>
        b.props['aria-label'] === '知识范围' ||
        b.props.title === '知识范围' ||
        b.findAll((n) => typeof n.children?.[0] === 'string' && n.children[0] === '知识范围').length > 0,
    );
    expect(scopeOpenerButtons).toHaveLength(0);

    // 新会话 & 历史会话 buttons
    await ensureChatTab(renderer);
    const newConvBtn = renderer.root.findByProps({ 'aria-label': '新建会话' });
    expect(newConvBtn).toBeDefined();
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    expect(historyBtn).toBeDefined();

    // Band 3: Tabs ([对话], [字幕])
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    expect(tabButtons.length).toBe(2);
    expect(getNodeText(tabButtons[0])).toBe('对话');
    expect(getNodeText(tabButtons[1])).toBe('字幕');

    // Verify independent old bands are gone: no redundant toolbar or standalone chips bar outside the header
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-toolbar' }).length).toBe(0);
  });

  it('2. State Matrix: renders no-video EmptyStateCard in main area with "打开工作区" and "支持的站点"', async () => {
    currentVideo = null;
    conversationsList = [];
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Main content renders empty-state-no-video
    const emptyCard = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video' });
    expect(emptyCard).toBeDefined();

    // Primary Action: "打开工作区"
    const openWsBtn = emptyCard.findByProps({ 'data-testid': 'empty-state-open-workspace' });
    expect(openWsBtn).toBeDefined();
    expect(getNodeText(openWsBtn)).toContain('打开工作区');
    await act(async () => {
      openWsBtn.props.onClick();
    });
    expect(chrome.tabs.query).toHaveBeenCalled();

    // Secondary Action: "支持的站点"
    const sitesBtn = emptyCard.findByProps({ 'data-testid': 'empty-state-supported-sites' });
    expect(sitesBtn).toBeDefined();
    expect(getNodeText(sitesBtn)).toContain('支持的站点');
    await act(async () => {
      sitesBtn.props.onClick();
    });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/options.html#sites',
    });
  });

  it('3. State Matrix: renders unfetched video EmptyStateCard with "抓取字幕"', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentLoading = false;
    currentFailure = null;
    conversationsList = [];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    // Should default to transcript tab since no subtitles and unfetched
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    expect(transcriptTab?.props['aria-selected']).toBe(true);

    const unfetchedCard = renderer.root.findByProps({ 'data-testid': 'empty-state-unfetched' });
    expect(unfetchedCard).toBeDefined();
    const fetchBtn = unfetchedCard.findByProps({ 'data-testid': 'empty-state-fetch-transcript' });
    expect(fetchBtn).toBeDefined();
    expect(getNodeText(fetchBtn)).toContain('抓取字幕');
  });

  it('4. State Matrix: renders loading EmptyStateCard without fake cancel action', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentLoading = true;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch to transcript tab
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    const loadingCard = renderer.root.findByProps({ 'data-testid': 'empty-state-loading' });
    expect(loadingCard).toBeDefined();
    expect(getNodeText(loadingCard)).toContain('正在抓取字幕…');
    // Does NOT render fake cancel capability
    expect(loadingCard.findAllByType('button').length).toBe(0);
  });

  it('5. State Matrix: renders login-required EmptyStateCard with B站登录 and 重试', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentFailure = 'login-required';

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Switch to transcript tab
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    const loginCard = renderer.root.findByProps({ 'data-testid': 'empty-state-login-required' });
    expect(loginCard).toBeDefined();

    const loginBtn = loginCard.findByProps({ 'data-testid': 'empty-state-bilibili-login' });
    expect(loginBtn).toBeDefined();
    expect(getNodeText(loginBtn)).toContain('去登录 B 站');
    await act(async () => {
      loginBtn.props.onClick();
    });
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'https://passport.bilibili.com/login' });

    const retryBtn = loginCard.findByProps({ 'data-testid': 'empty-state-retry-fetch' });
    expect(retryBtn).toBeDefined();
    expect(getNodeText(retryBtn)).toContain('重试抓取');
  });

  it('6. State Matrix: renders unsupported-site EmptyStateCard with "添加此站点" deep link', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentFailure = 'unsupported-site';

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    const unsuppCard = renderer.root.findByProps({ 'data-testid': 'empty-state-unsupported-site' });
    expect(unsuppCard).toBeDefined();
    const addSiteBtn = unsuppCard.findByProps({ 'data-testid': 'empty-state-add-site' });
    expect(addSiteBtn).toBeDefined();
    expect(getNodeText(addSiteBtn)).toContain('添加此站点');
    await act(async () => {
      addSiteBtn.props.onClick();
    });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/options.html#sites',
    });
  });

  it('7. State Matrix: renders network-error EmptyStateCard with "重试抓取"', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentFailure = 'network-error';

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    const netCard = renderer.root.findByProps({ 'data-testid': 'empty-state-network-error' });
    expect(netCard).toBeDefined();
    const retryBtn = netCard.findByProps({ 'data-testid': 'empty-state-retry-fetch' });
    expect(retryBtn).toBeDefined();
    expect(getNodeText(retryBtn)).toContain('重试抓取');
  });

  it('8. State Matrix: renders no-subtitles EmptyStateCard with ASR options', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;
    currentFailure = 'no-subtitles';

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    const noSubCard = renderer.root.findByProps({ 'data-testid': 'empty-state-no-subtitles' });
    expect(noSubCard).toBeDefined();
    const optAsrBtn = noSubCard.findByProps({ 'data-testid': 'empty-state-open-options-asr' });
    expect(optAsrBtn).toBeDefined();
    expect(getNodeText(optAsrBtn)).toContain('去设置开启语音识别');
    await act(async () => {
      optAsrBtn.props.onClick();
    });
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalled();
  });

  it('9. Tab Sticky Memory: persists user tab switch to chrome.storage.local key ui.sidepanel.lastTab', async () => {
    currentTranscript = mockTranscript; // has transcript -> defaults to chat

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');

    // Click '字幕'
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    expect(chrome.storage.local.set).toHaveBeenCalledWith({
      'ui.sidepanel.lastTab': 'transcript',
    });
    expect(localStorageData['ui.sidepanel.lastTab']).toBe('transcript');
  });

  it('10. Chat tab degradation: displays Alert Bar when transcript is missing, but input is NOT disabled', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // User switches to 'chat' tab
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const chatTab = tabButtons.find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    // Alert Bar is visible with warning text and inline "抓取字幕" button
    const alertBar = renderer.root.findByProps({ role: 'alert' });
    expect(alertBar).toBeDefined();
    expect(getNodeText(alertBar)).toContain('当前视频暂无字幕，对话将基于无字幕模式降级运行。');
    expect(getNodeText(alertBar)).toContain('抓取字幕');

    // Textarea input is present and functional (NOT disabled)
    const textarea = renderer.root.findByType('textarea');
    expect(textarea).toBeDefined();
    expect(textarea.props.disabled).toBeFalsy();
  });

  it('11. OverflowMenu: opens on click, closes on Escape, contains refetch, theme, and settings', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const trigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    expect(trigger).toBeDefined();

    // Click trigger to open menu
    await act(async () => {
      trigger.props.onClick();
    });

    // Items rendered
    const refetchItem = renderer.root.findByProps({ 'data-testid': 'overflow-menu-refetch' });
    expect(refetchItem).toBeDefined();
    expect(getNodeText(refetchItem)).toContain('抓取字幕');

    const settingsItem = renderer.root.findByProps({ 'data-testid': 'overflow-menu-settings' });
    expect(settingsItem).toBeDefined();
    expect(getNodeText(settingsItem)).toContain('设置');

    // Click settings -> opens options page
    await act(async () => {
      settingsItem.props.onClick();
    });
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalled();

    // Escape closes menu
    const menuContainer = renderer.root
      .findAllByProps({ 'data-testid': 'sidepanel-overflow-menu' })
      .find((n) => typeof n.props.onKeyDown === 'function');
    expect(menuContainer).toBeDefined();
    await act(async () => {
      menuContainer?.props.onKeyDown({ key: 'Escape', stopPropagation: vi.fn(), preventDefault: vi.fn() });
    });
    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-settings' }).length).toBe(0);
  });

  it('13. Workspace activation (Phase 0 bug fix): tab with hash only activates and focuses, no url passed', async () => {
    const existingTab: Partial<chrome.tabs.Tab> = {
      id: 77,
      url: 'chrome-extension://mock-id/workspace.html#/p/proj-abc',
      windowId: 22,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([existingTab as chrome.tabs.Tab]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const openWsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      openWsBtn.props.onClick();
    });

    // tabs.update called with { active: true } ONLY, completely without `url`
    expect(chrome.tabs.update).toHaveBeenCalledWith(77, { active: true });
    expect(chrome.windows.update).toHaveBeenCalledWith(22, { focused: true });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('14. Workspace activation: rapid double click de-duplicates and only executes one tab operation', async () => {
    let resolveQuery!: (tabs: chrome.tabs.Tab[]) => void;
    const pendingQuery = new Promise<chrome.tabs.Tab[]>((resolve) => {
      resolveQuery = resolve;
    });
    vi.mocked(chrome.tabs.query).mockReturnValueOnce(pendingQuery as unknown as Promise<chrome.tabs.Tab[]>);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const openWsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });

    // Double click in rapid succession
    act(() => {
      openWsBtn.props.onClick();
      openWsBtn.props.onClick();
    });

    // Resolve query
    await act(async () => {
      resolveQuery([{ id: 88, windowId: 10 } as chrome.tabs.Tab]);
      await Promise.resolve();
    });

    expect(chrome.tabs.query).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledTimes(1);
  });

  it('15. Workspace activation: stale tab recovery queries again and creates tab if disappeared', async () => {
    // First query returns stale tab 999
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([{ id: 999, windowId: 1 } as chrome.tabs.Tab]);
    // tabs.update fails because tab 999 closed
    vi.mocked(chrome.tabs.update).mockRejectedValueOnce(new Error('Tab 999 closed'));
    // Retry query returns no tabs
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    const openWsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      openWsBtn.props.onClick();
      await Promise.resolve();
    });

    expect(chrome.tabs.update).toHaveBeenCalledWith(999, { active: true });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html',
    });
  });

  it('16. Sticky Tab race-safety: slow chrome.storage.local.get does not overwrite earlier user tab choice', async () => {
    currentTranscript = mockTranscript; // Has transcript -> defaults to 'chat'
    let resolveSlowGet!: (val: Record<string, unknown>) => void;
    const slowGetPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveSlowGet = resolve;
    });

    vi.mocked(chrome.storage.local.get).mockImplementationOnce(
      () => slowGetPromise as unknown as Promise<{ [key: string]: unknown }>,
    );

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // While slow GET is in-flight, user explicitly switches to 'transcript' tab
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    expect(transcriptTab?.props['aria-selected']).toBe(true);
    expect(chrome.storage.local.set).toHaveBeenCalledWith({
      'ui.sidepanel.lastTab': 'transcript',
    });

    // Now slow GET resolves with stale 'chat' value
    await act(async () => {
      resolveSlowGet({ 'ui.sidepanel.lastTab': 'chat' });
      await Promise.resolve();
    });

    // User choice 'transcript' MUST be preserved and NOT overwritten by stale GET!
    const updatedTabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const updatedTranscriptTab = updatedTabButtons.find((b) => b.props['aria-label'] === '字幕');
    expect(updatedTranscriptTab?.props['aria-selected']).toBe(true);
  });

  it('17. Sticky Tab race-safety: out-of-order GET/SET preserves the later SET', async () => {
    currentTranscript = mockTranscript;
    let resolveGet!: (val: Record<string, unknown>) => void;
    const pendingGet = new Promise<Record<string, unknown>>((resolve) => {
      resolveGet = resolve;
    });

    vi.mocked(chrome.storage.local.get).mockImplementationOnce(
      () => pendingGet as unknown as Promise<{ [key: string]: unknown }>,
    );

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // User switches to 'transcript'
    const transcriptTab = renderer.root.findAllByProps({ role: 'tab' }).find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    // Stale initial GET resolves afterwards with 'chat'
    await act(async () => {
      resolveGet({ 'ui.sidepanel.lastTab': 'chat' });
      await Promise.resolve();
    });

    // Stored and active state remains 'transcript'
    expect(localStorageData['ui.sidepanel.lastTab']).toBe('transcript');
    const finalTabs = renderer.root.findAllByProps({ role: 'tab' });
    const finalTranscriptTab = finalTabs.find((b) => b.props['aria-label'] === '字幕');
    expect(finalTranscriptTab?.props['aria-selected']).toBe(true);
  });

  it('18. Sticky Tab: capture-success restoration restores remembered tab when autoFetch succeeds', async () => {
    settings.autoFetchOnLoad = true;
    localStorageData['ui.sidepanel.lastTab'] = 'chat';
    currentVideo = mockVideo;
    currentTranscript = null; // initially null

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Auto-fetch in flight, transcript now arrives (fetch succeeds)
    currentTranscript = mockTranscript;
    await act(async () => {
      renderer.update(<App />);
      await Promise.resolve();
    });

    // Restores remembered 'chat' tab
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const chatTab = tabButtons.find((b) => b.props['aria-label'] === '对话');
    expect(chatTab?.props['aria-selected']).toBe(true);
  });

  it('19. Sticky Tab: video-switch restoration re-evaluates tab for new video and resets interaction lock', async () => {
    currentTranscript = mockTranscript; // initially has transcript
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // User interacts with tab
    const transcriptTab = renderer.root.findAllByProps({ role: 'tab' }).find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });

    // Now user switches to new video-2 without transcript and autoFetch is false
    currentVideo = {
      tid: 'generic',
      vid: 'video-2-notranscript',
      title: '第二个无字幕视频',
      url: 'https://example.com/watch?v=video-2',
      durationMs: 120_000,
    };
    currentTranscript = null;

    await act(async () => {
      renderer.update(<App />);
      await Promise.resolve();
    });

    // Must re-evaluate: forces 'transcript' tab for unfetched video
    const newTabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const newTranscriptTab = newTabButtons.find((b) => b.props['aria-label'] === '字幕');
    expect(newTranscriptTab?.props['aria-selected']).toBe(true);
  });

  it('20. Sticky Tab: avoids unnecessary repeated reads, chrome.storage.local.get is called once on mount', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial read
    const initialGetCalls = vi
      .mocked(chrome.storage.local.get)
      .mock.calls.filter(([key]) => key === 'ui.sidepanel.lastTab').length;
    expect(initialGetCalls).toBe(1);

    // Re-render App with video state change
    currentTranscript = mockTranscript;
    await act(async () => {
      renderer.update(<App />);
      await Promise.resolve();
    });

    // Storage GET was NOT called repeatedly
    const postChangeGetCalls = vi
      .mocked(chrome.storage.local.get)
      .mock.calls.filter(([key]) => key === 'ui.sidepanel.lastTab').length;
    expect(postChangeGetCalls).toBe(1);
  });

  it('21. Single intelligible no-video presentation: renders exactly one empty state card in chat view', async () => {
    currentVideo = null;
    conversationsList = []; // Unscoped session

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Exactly one EmptyStateCard for no-video in the entire view
    const emptyCards = renderer.root.findAllByProps({ 'data-testid': 'empty-state-no-video' });
    expect(emptyCards).toHaveLength(1);

    // No duplicate plain border boxes with identical duplicate titles
    const allTitles = renderer.root.findAllByProps({ children: '这一页还没有视频。' });
    expect(allTitles).toHaveLength(1);
  });

  it('22. ConversationDrawer export lifecycle: switching conversations cannot export a stale/previous conversation', async () => {
    conversationsList = [
      {
        id: 'conv-alpha',
        title: '会话 Alpha',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
      {
        id: 'conv-beta',
        title: '会话 Beta',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 200,
        updatedAt: 200,
        status: 'active',
        projectIds: [],
      },
    ];

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        const cid = message.conversationId;
        if (cid === 'conv-alpha') {
          return [{ role: 'assistant', content: 'Alpha 的独特回答' }];
        }
        if (cid === 'conv-beta') {
          return [{ role: 'assistant', content: 'Beta 的专属回答' }];
        }
        return [];
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Open history drawer
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Export conv-beta directly from its row action
    const exportBetaBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-beta' });
    expect(exportBetaBtn).toBeDefined();

    await act(async () => {
      exportBetaBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('会话 Beta.md');
    expect(downloadedFiles[0]?.content).toContain('Beta 的专属回答');
    expect(downloadedFiles[0]?.content).not.toContain('Alpha 的独特回答');
  });

  it('23. ProjectSelectDrawer: renders true visible loading and unjoined states when drawer is opened', async () => {
    let resolveSourceProjects!: (val: unknown[]) => void;
    const deferredProjects = new Promise<unknown[]>((resolve) => {
      resolveSourceProjects = resolve;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return deferredProjects;
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Open ProjectSelectDrawer
    const joinBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      joinBtn.props.onClick();
    });

    // While pending: true visible loading indicator
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(0);

    // Resolve empty
    await act(async () => {
      resolveSourceProjects([]);
      await Promise.resolve();
    });

    // After resolution: true visible unjoined indicator
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(0);
    const unjoined = renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' });
    expect(unjoined.length).toBe(1);
    expect(getNodeText(unjoined[0])).toContain('未加入项目');
  });

  it('24. Export race safety: switching conversations mid-flight cannot redirect an export — the row you clicked is the file you get', async () => {
    conversationsList = [
      {
        id: 'conv-1',
        title: '会话 1',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
      {
        id: 'conv-2',
        title: '会话 2',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 200,
        updatedAt: 200,
        status: 'active',
        projectIds: [],
      },
    ];

    let resolveConv1Messages!: (val: unknown[]) => void;
    const pendingConv1Messages = new Promise<unknown[]>((resolve) => {
      resolveConv1Messages = resolve;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        if (message.conversationId === 'conv-1') return pendingConv1Messages;
        if (message.conversationId === 'conv-2') return [{ role: 'assistant', content: '会话2的内容' }];
        return [];
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Open history drawer
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Export 会话 1 from its own row
    const exportConv1Btn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-1' });
    act(() => {
      exportConv1Btn.props.onClick();
    });

    // While GET_CONVERSATION_MESSAGES for conv-1 is pending, user switches to conv-2
    const conv2Button = renderer.root.findAllByType('button').find((b) => b.props.title === '会话 2');
    expect(conv2Button).toBeDefined();
    await act(async () => {
      conv2Button?.props.onClick();
      await Promise.resolve();
    });

    // Now resolve conv-1 messages
    await act(async () => {
      resolveConv1Messages([{ role: 'assistant', content: '会话1的旧内容' }]);
      await Promise.resolve();
      await Promise.resolve();
    });

    // The export names its own target, so switching away cannot point it at the
    // wrong conversation. It finishes, and what lands is 会话 1 — never 会话 2.
    //
    // The drawer header used to hold an "export whatever is active" button, and
    // that one had to abort here because the switch made its target ambiguous.
    // Exporting per row removes the ambiguity rather than guarding against it.
    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('会话 1.md');
    expect(downloadedFiles[0]?.content).toContain('会话1的旧内容');
  });

  it('25. Sticky Tab: slow GET combined with video change and no-video -> unfetched video maintains forced recovery/transcript semantics', async () => {
    // Start with no video
    currentVideo = null;
    currentTranscript = null;

    let resolveSlowGet!: (val: Record<string, unknown>) => void;
    const slowGetPromise = new Promise<Record<string, unknown>>((resolve) => {
      resolveSlowGet = resolve;
    });

    vi.mocked(chrome.storage.local.get).mockImplementationOnce(
      () => slowGetPromise as unknown as Promise<{ [key: string]: unknown }>,
    );

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Transition from null -> supported unfetched video
    currentVideo = mockVideo;
    currentTranscript = null;
    await act(async () => {
      renderer.update(<App />);
      await Promise.resolve();
    });

    // Now slow GET resolves with 'chat'
    await act(async () => {
      resolveSlowGet({ 'ui.sidepanel.lastTab': 'chat' });
      await Promise.resolve();
    });

    // Tab must remain 'transcript' for the unfetched video, slow GET must not override!
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = tabButtons.find((b) => b.props['aria-label'] === '字幕');
    expect(transcriptTab?.props['aria-selected']).toBe(true);
  });

  it('26. Video transition lifecycle: every transition including null -> videoKey forces subtitle tab for unfetched video even if Chat was selected on no-video state', async () => {
    currentVideo = null;
    currentTranscript = null;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // User explicitly selects '对话' tab while on no-video page
    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const chatTab = tabButtons.find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });
    expect(chatTab?.props['aria-selected']).toBe(true);

    // Now video arrives (null -> videoKey transition) with unfetched subtitles and autoFetch=false
    currentVideo = mockVideo;
    currentTranscript = null;
    settings.autoFetchOnLoad = false;

    await act(async () => {
      renderer.update(<App />);
      await Promise.resolve();
    });

    // A new video lifecycle MUST force 'transcript' tab regardless of user's prior choice on no-video!
    const newTabButtons = renderer.root.findAllByProps({ role: 'tab' });
    const transcriptTab = newTabButtons.find((b) => b.props['aria-label'] === '字幕');
    expect(transcriptTab?.props['aria-selected']).toBe(true);
  });

  it('33. Deleting a conversation asks inside the row, never through window.confirm', async () => {
    conversationsList = [
      {
        id: 'conv-doomed',
        title: '要删掉的会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    // A native confirm would block the whole extension page, so the component
    // must never reach for one — calling this fails the test outright.
    const nativeConfirm = vi.fn(() => {
      throw new Error('window.confirm must not be used inside the panel');
    });
    (window as unknown as Record<string, unknown>)['confirm'] = nativeConfirm;

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    const deletions = () =>
      send.mock.calls.filter(([m]) => m.type === 'DELETE_CONVERSATION').length;

    // First click only arms it: the prompt appears in the row and nothing is sent.
    const deleteBtn = renderer.root.findByProps({ 'data-testid': 'delete-conversation-conv-doomed' });
    await act(async () => {
      deleteBtn.props.onClick({ stopPropagation: () => {} });
    });
    expect(nativeConfirm).not.toHaveBeenCalled();
    expect(deletions()).toBe(0);

    const prompt = renderer.root.findByProps({ 'data-testid': 'delete-confirm-conv-doomed' });
    expect(prompt.props.role).toBe('alertdialog');

    // Cancelling puts the row back and still sends nothing.
    await act(async () => {
      renderer.root
        .findByProps({ 'data-testid': 'delete-confirm-conv-doomed-cancel' })
        .props.onClick({ stopPropagation: () => {} });
    });
    expect(
      renderer.root.findAllByProps({ 'data-testid': 'delete-confirm-conv-doomed' }),
    ).toHaveLength(0);
    expect(deletions()).toBe(0);

    // Only the second, explicit click deletes.
    await act(async () => {
      renderer.root
        .findByProps({ 'data-testid': 'delete-conversation-conv-doomed' })
        .props.onClick({ stopPropagation: () => {} });
    });
    await act(async () => {
      renderer.root
        .findByProps({ 'data-testid': 'delete-confirm-conv-doomed-accept' })
        .props.onClick({ stopPropagation: () => {} });
      await Promise.resolve();
    });
    expect(deletions()).toBe(1);
    expect(nativeConfirm).not.toHaveBeenCalled();
  });

  it('27. ConversationDrawer per-row export action is revealed and accessible on keyboard focus before clicking', async () => {
    conversationsList = [
      {
        id: 'conv-focus-test',
        title: '键盘可达性会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        return [{ role: 'assistant', content: '可达性导出的正文' }];
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Open history drawer
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    const exportBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-focus-test' });
    expect(exportBtn).toBeDefined();

    // Verify button has focus accessibility styling
    expect(exportBtn.props.className).toContain('focus:opacity-100');
    expect(exportBtn.props.className).toContain('focus-visible:ring-1');

    // Verify container has focus-within reveal affordance
    const actionsContainer = exportBtn.parent;
    expect(actionsContainer?.props.className).toContain('focus-within:opacity-100');

    // Exercise visible focus interaction before click
    await act(async () => {
      exportBtn.props.onClick({ stopPropagation: vi.fn() });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('键盘可达性会话.md');
    expect(downloadedFiles[0]?.content).toContain('可达性导出的正文');
  });

  it('28. Export fallback (a): populated verified live entries plus [] durable response downloads correct current entries', async () => {
    currentTranscript = mockTranscript; // ensure chat tab is active
    conversationsList = [
      {
        id: 'conv-temp-1',
        title: '临时会话未落库',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      // Durable response returns empty []
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Populate verified live entries on the current active session
    const textarea = renderer.root.findByType('textarea');
    await act(async () => {
      textarea.props.onChange({ target: { value: '用户提问内容' } });
    });
    const sendButton = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '发送');
    await act(async () => {
      sendButton?.props.onClick();
      await Promise.resolve();
    });

    // Open drawer and export active conversation
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Exported from its own row; the drawer header no longer carries an export.
    const exportBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-temp-1' });
    await act(async () => {
      exportBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('临时会话未落库.md');
    expect(downloadedFiles[0]?.content).toContain('用户提问内容');
  });

  it('29. Export fallback (b): missing/non-array durable response falls back to verified live entries', async () => {
    currentTranscript = mockTranscript;
    conversationsList = [
      {
        id: 'conv-temp-2',
        title: '非数组响应会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    let hasInitialRestored = false;
    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      // First call is initial chat session restoration (returns [] to stay ready/clean)
      // Export call is second call which returns null/non-array
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        if (!hasInitialRestored) {
          hasInitialRestored = true;
          return [];
        }
        return null;
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Populate live entries
    const textarea = renderer.root.findByType('textarea');
    await act(async () => {
      textarea.props.onChange({ target: { value: '非数组响应降级内容' } });
    });
    const sendButton = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '发送');
    await act(async () => {
      sendButton?.props.onClick();
      await Promise.resolve();
    });

    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Exported from its own row; the drawer header no longer carries an export.
    const exportBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-temp-2' });
    await act(async () => {
      exportBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('非数组响应会话.md');
    expect(downloadedFiles[0]?.content).toContain('非数组响应降级内容');
  });

  it('30. Export (c): durable messages download even where local live entries are empty', async () => {
    currentTranscript = mockTranscript;
    conversationsList = [
      {
        id: 'conv-durable-only',
        title: '仅数据库有消息',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    let isInitialUseChatLoad = true;
    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        // Initial useChat restoration explicitly returns []
        if (isInitialUseChatLoad) {
          isInitialUseChatLoad = false;
          return [];
        }
        // Export request returns the durable message
        return [{ role: 'assistant', content: '来自持久化数据库的发言' }];
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Verify visible chat has NO message entries (local chat entries are empty)
    expect(renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' }).length).toBe(0);
    expect(renderer.root.findAllByType('p').some((p) => getNodeText(p).includes('来自持久化数据库的发言'))).toBe(false);

    // Open history drawer and click export
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Exported from its own row; the drawer header no longer carries an export.
    const exportBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-durable-only' });

    await act(async () => {
      exportBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Proves durable message was exported despite empty local chat entries
    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('仅数据库有消息.md');
    expect(downloadedFiles[0]?.content).toContain('来自持久化数据库的发言');
  });

  it('31. Export (d): once you switch away mid-export the live-entry fallback is refused, so nothing downloads', async () => {
    currentTranscript = mockTranscript;
    conversationsList = [
      {
        id: 'conv-pending-fallback',
        title: '等待降级会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
      {
        id: 'conv-other',
        title: '其他会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 200,
        updatedAt: 200,
        status: 'active',
        projectIds: [],
      },
    ];

    let resolvePendingGet!: (val: unknown) => void;
    const pendingGetPromise = new Promise((resolve) => {
      resolvePendingGet = resolve;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') {
        if (message.conversationId === 'conv-pending-fallback') return pendingGetPromise;
        return [];
      }
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Populate live entries on conv-pending-fallback
    const textarea = renderer.root.findByType('textarea');
    await act(async () => {
      textarea.props.onChange({ target: { value: '可能会泄露的发言' } });
    });
    const sendButton = renderer.root.findAllByType('button').find((b) => b.props['aria-label'] === '发送');
    await act(async () => {
      sendButton?.props.onClick();
      await Promise.resolve();
    });

    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Trigger export from the conversation's own row
    const exportBtn = renderer.root.findByProps({
      'data-testid': 'export-conversation-conv-pending-fallback',
    });
    act(() => {
      exportBtn.props.onClick();
    });

    // Switch active conversation to conv-other while GET is in flight
    const otherConvBtn = renderer.root.findAllByType('button').find((b) => b.props.title === '其他会话');
    await act(async () => {
      otherConvBtn?.props.onClick();
      await Promise.resolve();
    });

    // Resolve GET with empty array (fallback case)
    await act(async () => {
      resolvePendingGet([]);
      await Promise.resolve();
      await Promise.resolve();
    });

    // The durable response was empty and the live entries now belong to another
    // conversation, so there is nothing safe to write and nothing is written.
    expect(downloadedFiles).toHaveLength(0);
  });

  it('32. Export readiness/race invariant: target session still restoring blocks live-entry fallback until readiness is satisfied', async () => {
    currentTranscript = mockTranscript;
    conversationsList = [
      {
        id: 'conv-restoring-target',
        title: '正在恢复中的会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 100,
        updatedAt: 100,
        status: 'active',
        projectIds: [],
      },
    ];

    // Controlled fixture: target session is actively restoring with non-empty sentinel live entries
    const sentinelEntry = {
      role: 'assistant' as const,
      text: '未就绪的哨兵陈旧消息',
      reasoning: '',
      tools: [],
      progress: null,
      pending: false,
    };

    customChatHook = () => ({
      entries: [sentinelEntry],
      streaming: false,
      ready: false,
      restoring: true, // chat is marked restoring/not ready
      error: null,
      restorationError: null,
      send: vi.fn(),
      summarize: vi.fn(),
      abort: vi.fn(),
      answerConfirm: vi.fn(),
      reload: vi.fn(),
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: currentTranscript, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      // Export GET_CONVERSATION_MESSAGES resolves to empty []
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // Assert before export that the sentinel is visibly and in-memory present in the chat view
    const visibleBubbles = renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' });
    expect(visibleBubbles.length).toBeGreaterThan(0);
    expect(renderer.root.findAllByType('p').some((p) => getNodeText(p).includes('未就绪的哨兵陈旧消息'))).toBe(true);

    // Open history drawer and click export while session is restoring/not ready
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Exported from its own row; the drawer header no longer carries an export.
    const exportBtn = renderer.root.findByProps({ 'data-testid': 'export-conversation-conv-restoring-target' });
    await act(async () => {
      exportBtn.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Readiness invariant: while session is still restoring and export returns empty [],
    // it MUST NOT fall back to live entries, resulting in NO file download and no stale title/message pairing!
    expect(downloadedFiles).toHaveLength(0);
  });
});
