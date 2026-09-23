import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo } from '@/core/transcript';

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
  vid: 'video-test-scope',
  title: '视频：项目知识范围测试',
  url: 'https://example.com/watch?v=video-test-scope',
  durationMs: 300_000,
};

describe('App conversation-scope integration in sidepanel', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let connectPort: {
    name: string;
    onMessage: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    onDisconnect: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    postMessage: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  };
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
      if (message.type === 'UPDATE_CONVERSATION') {
        const patch = (message.patch ?? {}) as Partial<Conversation>;
        const targetId = String(message.conversationId);
        const existing = conversationsList.find((c) => c.id === targetId);
        if (existing) {
          Object.assign(existing, patch);
          return existing;
        }
        return null;
      }
      return null;
    });

    connectPort = {
      name: 'chat-agent',
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
      onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
      postMessage: vi.fn(),
      disconnect: vi.fn(),
    };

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
        connect: vi.fn(() => connectPort),
        openOptionsPage: vi.fn(),
        getURL: vi.fn((path: string) => `chrome-extension://mock-id/${path}`),
      },
      storage: {
        local: {
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1 }]),
        create: vi.fn(),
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
      useAsr: () => ({ running: false, armed: false, error: null, stage: null, cues: [], start: vi.fn(), stop: vi.fn() }),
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

  // (b) no Drawer / "知识范围" scope editor opener remains
  it('verifies no Drawer or "知识范围" scope editor opener remains in chat header or component tree', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // No button or control has aria-label="知识范围"
    expect(renderer.root.findAllByProps({ 'aria-label': '知识范围' })).toHaveLength(0);

    // No scope drawer is present in the hierarchy
    expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' })).toHaveLength(0);

    // No button with text "知识范围" exists anywhere in the UI
    const buttons = renderer.root.findAllByType('button');
    const legacyScopeButtons = buttons.filter(
      (b) =>
        b.props['aria-label'] === '知识范围' ||
        b.props.title === '知识范围' ||
        b.findAll((n) => typeof n.children?.[0] === 'string' && n.children[0] === '知识范围').length > 0,
    );
    expect(legacyScopeButtons).toHaveLength(0);
  });

  it('verifies no "知识范围" opener exists during conversation loading or disabled history saving', async () => {
    // 1. Loading state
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

    expect(renderer.root.findAllByProps({ 'aria-label': '知识范围' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' })).toHaveLength(0);

    await act(async () => {
      resolveConvs(conversationsList);
    });

    expect(renderer.root.findAllByProps({ 'aria-label': '知识范围' })).toHaveLength(0);

    // 2. Disabled saveHistory (temporary session)
    settings.chat.saveHistory = false;
    let rendererTemp!: ReactTestRenderer;
    await act(async () => {
      rendererTemp = create(<App />);
      renderers.push(rendererTemp);
    });

    expect(rendererTemp.root.findAllByProps({ 'aria-label': '知识范围' })).toHaveLength(0);
    expect(rendererTemp.root.findAllByProps({ 'data-testid': 'conversation-project-scope-drawer' })).toHaveLength(0);
  });

  // (a) Context Pills still truthfully render authoritative active conversation scope
  it('truthfully renders authoritative active conversation scope Context Pills and updates on conversation switch', async () => {
    conversationsList = [
      {
        id: 'conv-single',
        title: '单项目会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 10,
        updatedAt: 10,
        status: 'active',
        projectIds: ['p1'],
      },
      {
        id: 'conv-multi',
        title: '多项目会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 20,
        updatedAt: 20,
        status: 'active',
        projectIds: ['p1', 'p2'],
      },
      {
        id: 'conv-none',
        title: '无项目会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 30,
        updatedAt: 30,
        status: 'active',
        projectIds: [],
      },
    ];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // 1. Initial active conversation is conv-single: exactly '项目一'
    let scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('项目一');

    // 2. Switch to conv-multi via History Drawer
    await ensureChatTab(renderer);
    const historyBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      historyBtn.props.onClick();
    });

    // Find conv-multi button in drawer and click it
    const convMultiBtn = renderer.root.findAllByType('button').find(
      (b) => b.props.className?.includes('truncate') && b.findAll((n) => n.children?.includes('多项目会话')).length > 0,
    );
    expect(convMultiBtn).toBeDefined();
    await act(async () => {
      convMultiBtn!.props.onClick();
    });

    // Verify Context Pills now immediately reflect both ['p1', 'p2']
    scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(2);
    expect(scopeChips.map((c) => c.props.title)).toEqual(['项目一', '项目二']);

    // 3. Switch to conv-none via History Drawer
    const reopenedHistoryBtn = await getMenuItem(renderer, { 'aria-label': '历史会话' });
    await act(async () => {
      reopenedHistoryBtn.props.onClick();
    });
    const convNoneBtn = renderer.root.findAllByType('button').find(
      (b) => b.props.className?.includes('truncate') && b.findAll((n) => n.children?.includes('无项目会话')).length > 0,
    );
    expect(convNoneBtn).toBeDefined();
    await act(async () => {
      convNoneBtn!.props.onClick();
    });

    // Verify Context Pills now reflect empty project scope (0 chips)
    scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(0);
  });

  it('chat context independently shows current video and active conversation projectIds, and video membership does not add to scope', async () => {
    // Video belongs to p2 ('项目二'), while active conversation scope is ['p1'] ('项目一')
    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return conversationsList;
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        return [projectsList[1]]; // p2
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // 1. Video membership in current video area shows p2 ('项目二') when project drawer is opened
    const joinBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      joinBtn.props.onClick();
    });
    const videoChips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(videoChips.length).toBe(1);
    expect(videoChips[0]!.props.title).toBe('项目二');

    // 2. Chat context area shows (a) "当前视频" because video is present
    const contextVideo = renderer.root.findAllByProps({ 'data-testid': 'chat-context-video' });
    expect(contextVideo.length).toBe(1);
    expect(contextVideo[0]!.findAll((n) => n.children?.includes('当前视频')).length).toBeGreaterThan(0);

    // 3. Chat context area shows (b) project scope chips resolved ONLY from activeConversation.projectIds ('p1' -> '项目一')
    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('项目一');

    // 4. Specifically prove video membership ('p2') is NOT added to conversation scope
    expect(scopeChips.some((chip) => chip.props.title === '项目二')).toBe(false);
  });

  it('omits "当前视频" from chat context when no video is present while preserving project scope chips', async () => {
    currentVideo = null;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Category (a) "当前视频" is NOT shown
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-context-video' }).length).toBe(0);

    // Category (b) project scope chips ARE shown
    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('项目一');
  });

  it('displays grounded non-sensitive "已移除项目" label rather than raw ID when a project ID cannot be resolved after load', async () => {
    conversationsList = [
      {
        id: 'conv-deleted',
        title: '已删除项目会话',
        scope: 'video',
        video: mockVideo,
        videoKey: makeVideoKey(mockVideo),
        createdAt: 10,
        updatedAt: 10,
        status: 'active',
        projectIds: ['p-deleted-id'],
      },
    ];

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('已移除项目');
    expect(scopeChips[0]!.findAll((n) => n.children?.includes('p-deleted-id')).length).toBe(0);
  });

  // (c) project scope chat behavior remains intact
  it('project scope chat behavior remains intact: sends chat message with active conversation scope and session ID', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Switch to chat tab
    const chatTab = renderer.root.findAllByProps({ role: 'tab' })[0];
    await act(async () => {
      chatTab!.props.onClick();
    });

    // Type query in textarea
    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '关于项目范围的深度问题' } });
    });

    // Submit message
    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(false);

    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const sendCalls = connectPort.postMessage.mock.calls
      .map((args: unknown[]) => args[0] as { type?: string; sessionId?: string; text?: string; tabId?: number } | undefined)
      .filter((msg) => msg?.type === 'send');
    expect(sendCalls.length).toBeGreaterThan(0);
    expect(sendCalls[0]!.sessionId).toBe('conv-main');
    expect(sendCalls[0]!.text).toContain('关于项目范围的深度问题');
    expect(sendCalls[0]!.tabId).toBe(1);
  });

  it('project scope chat behavior remains intact tabless on no-video page with project-scoped conversation', async () => {
    currentVideo = null;
    const scopedConv: Conversation = {
      id: 'conv-project-only',
      title: '仅项目范围会话',
      scope: 'global',
      video: null,
      videoKey: null,
      createdAt: 1,
      updatedAt: 1,
      status: 'active',
      projectIds: ['p1'],
    };

    send.mockImplementation(async (message: { type: string }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') return { video: null, transcript: null, currentMs: 0 };
      if (message.type === 'GET_CONVERSATIONS') return [scopedConv];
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
      await Promise.resolve();
      await Promise.resolve();
    });

    // Context area truthfully shows project chip without video pill
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-context-video' })).toHaveLength(0);
    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips).toHaveLength(1);
    expect(scopeChips[0]!.props.title).toBe('项目一');

    // Empty state recognizes project scope guidance
    const emptyNotice = renderer.root.findAllByType('p').find((p) => p.props.children === '关于已关联项目，问点什么。');
    expect(emptyNotice).toBeDefined();

    // Type and submit message tabless
    const input = renderer.root.findByType('textarea');
    await act(async () => {
      input.props.onChange({ target: { value: '无视频页面的项目提问' } });
    });

    const sendButton = renderer.root.findAllByProps({ 'aria-label': '发送' })[0];
    expect(sendButton).toBeDefined();
    expect(sendButton!.props.disabled).toBe(false);

    await act(async () => {
      sendButton!.props.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    const sendCalls = connectPort.postMessage.mock.calls
      .map((args: unknown[]) => args[0] as { type?: string; sessionId?: string; text?: string; tabId?: number } | undefined)
      .filter((msg) => msg?.type === 'send');
    expect(sendCalls.length).toBeGreaterThan(0);
    expect(sendCalls[0]!.sessionId).toBe('conv-project-only');
    expect(sendCalls[0]!.text).toBe('无视频页面的项目提问');
    expect(sendCalls[0]!.tabId).toBeUndefined();
  });
});
