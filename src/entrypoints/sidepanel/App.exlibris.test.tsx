import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, FetchFailure, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type Transcript, type VideoInfo } from '@/core/transcript';
import { MarkdownMessage } from './MarkdownMessage';
import { ProjectSelectDrawer } from './ProjectSelectDrawer';

const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-exlibris-1',
  title: 'Ex Libris 架构测试视频',
  url: 'https://example.com/watch?v=video-exlibris-1',
  durationMs: 300_000,
};

const mockTranscript: Transcript = {
  tid: 'generic',
  vid: 'video-exlibris-1',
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

/**
 * 遍历真实 ReactTestRenderer 渲染树，统计侧边栏外壳 DOM 中 border-b class 出现次数。
 * 按 docs/exlibris-tech-plan.md §2.6 验收口径：
 * 仅统计 App 外壳（header / tabs / 视频行 / 降级提示 / 输入坞），
 * 明确排除 MarkdownMessage 与 ProjectSelectDrawer 两棵子树（剪除整棵组件子树）。
 */
function countBorderBClasses(target: any): number {
  if (!target) return 0;
  const root = target.root ?? target;
  return traverseInstance(root);
}

function traverseInstance(instance: any): number {
  if (!instance || typeof instance !== 'object') return 0;

  // 剪枝规则：遇到 MarkdownMessage 或 ProjectSelectDrawer 组件节点就整棵剪掉
  if (typeof instance.type === 'function') {
    const name = instance.type.displayName || instance.type.name;
    if (
      instance.type === MarkdownMessage ||
      instance.type === ProjectSelectDrawer ||
      name === 'MarkdownMessage' ||
      name === 'ProjectSelectDrawer'
    ) {
      return 0;
    }
  }

  let count = 0;
  // 统计 host 节点上 className 是否包含独立 'border-b'
  if (typeof instance.type === 'string' && instance.props?.className && typeof instance.props.className === 'string') {
    const tokens = instance.props.className.trim().split(/\s+/);
    if (tokens.includes('border-b')) {
      count++;
    }
  }

  if (Array.isArray(instance.children)) {
    for (const child of instance.children) {
      if (typeof child === 'object' && child !== null) {
        count += traverseInstance(child);
      }
    }
  }
  return count;
}

describe('Ex Libris 组 2 · 外壳（header / tabs / 上下文 / 无视频态）验收测试', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let currentTranscript: Transcript | null = null;
  let currentMsValue: number = 0;
  let currentLoading = false;
  let currentFailure: FetchFailure | null = null;
  let settings: Settings;
  let conversationsList: Conversation[];
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  let memberships: Set<string>;
  let customChatHook: (() => unknown) | null = null;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    currentVideo = mockVideo;
    currentTranscript = null;
    currentMsValue = 0;
    currentLoading = false;
    currentFailure = null;
    memberships = new Set<string>();
    customChatHook = null;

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
      quickPrompts: [
        {
          id: 'quick-view',
          name: '核心观点',
          prompt: '提炼核心观点',
          scope: 'video',
          enabled: true,
          order: 0,
        },
      ],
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
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn(), dataset: {} },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });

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
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => {}),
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

    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 1,
        state: {
          video: currentVideo,
          transcript: currentTranscript,
          currentMs: currentMsValue,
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

  it('验收 1: 核心硬指标 — 整个 sidepanel 外壳 React DOM 中 border-b class 出现次数为 0', async () => {
    // 1.1 在有视频、无字幕态下测试
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(countBorderBClasses(renderer.root)).toBe(0);

    // 1.2 打开更多 ⋯ 菜单时测试
    const trigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      trigger.props.onClick();
    });
    expect(countBorderBClasses(renderer.root)).toBe(0);

    // 1.3 打开历史会话 ConversationDrawer 时测试
    const visibleMenu = renderer.root.findByProps({ role: 'menu' });
    const historyItem = visibleMenu.findByProps({ 'aria-label': '历史会话' });
    await act(async () => {
      historyItem.props.onClick();
    });
    expect(countBorderBClasses(renderer.root)).toBe(0);

    // 1.4 打开加入项目 ProjectSelectDrawer 时测试（抽屉子树被排除，外壳保持 0 border-b）
    let projectDrawerRenderer!: ReactTestRenderer;
    await act(async () => {
      projectDrawerRenderer = create(<App />);
      renderers.push(projectDrawerRenderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    const pTrigger = projectDrawerRenderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      pTrigger.props.onClick();
    });
    const pMenu = projectDrawerRenderer.root.findByProps({ role: 'menu' });
    const joinItem = pMenu.findByProps({ 'aria-label': '加入项目' });
    await act(async () => {
      joinItem.props.onClick();
    });
    expect(countBorderBClasses(projectDrawerRenderer.root)).toBe(0);

    // 1.5 在字幕 tab 且有字幕状态下测试
    currentTranscript = mockTranscript;
    let transcriptRenderer!: ReactTestRenderer;
    await act(async () => {
      transcriptRenderer = create(<App />);
      renderers.push(transcriptRenderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    const transcriptTab = transcriptRenderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTab?.props.onClick();
    });
    expect(countBorderBClasses(transcriptRenderer.root)).toBe(0);

    // 1.6 在无视频态下测试
    currentVideo = null;
    currentTranscript = null;
    let noVideoRenderer!: ReactTestRenderer;
    await act(async () => {
      noVideoRenderer = create(<App />);
      renderers.push(noVideoRenderer);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(countBorderBClasses(noVideoRenderer.root)).toBe(0);
  });

  it('验收 2: conversation-bar 整块废弃，DOM 中出现次数为 0', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const conversationBar = renderer.root.findAllByProps({ 'data-testid': 'conversation-bar' });
    expect(conversationBar).toHaveLength(0);
  });

  it('验收 3: ⋯ 菜单打开后能找到 aria-label="历史会话"、aria-label="加入项目"、data-testid="open-workspace-btn"', async () => {
    memberships.add('p1');
    memberships.add('p2');

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 菜单关闭时：role="menu" 不存在，这些菜单项均不在 DOM 中
    expect(renderer.root.findAllByProps({ role: 'menu' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'aria-label': '历史会话' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'aria-label': '加入项目' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'open-workspace-btn' })).toHaveLength(0);

    const trigger = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    await act(async () => {
      trigger.props.onClick();
    });

    // 菜单打开后：限定从当前可见 role="menu" 内查询菜单项
    const visibleMenu = renderer.root.findByProps({ role: 'menu' });
    expect(visibleMenu).toBeDefined();

    const historyItem = visibleMenu.findByProps({ 'aria-label': '历史会话' });
    expect(historyItem).toBeDefined();

    const joinProjectItem = visibleMenu.findByProps({ 'aria-label': '加入项目' });
    expect(joinProjectItem).toBeDefined();
    // 徽标数字改为菜单项右侧计数文字
    const badge = joinProjectItem.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(getNodeText(badge)).toBe('2');

    const openWorkspaceBtn = visibleMenu.findByProps({ 'data-testid': 'open-workspace-btn' });
    expect(openWorkspaceBtn).toBeDefined();
  });

  it('验收 4: 无视频时：字幕 tab、textarea、截图按钮三者 disabled === true；有视频时非 disabled', async () => {
    // 4.1 无视频状态
    currentVideo = null;
    conversationsList = [];
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // 字幕 tab disabled
    const transcriptTab = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '字幕');
    expect(transcriptTab).toBeDefined();
    expect(transcriptTab?.props.disabled).toBe(true);

    // textarea disabled
    const textarea = renderer.root.findByType('textarea');
    expect(textarea.props.disabled).toBe(true);

    // 截图按钮 disabled
    const captureBtn = renderer.root.findByProps({ 'aria-label': '截图提问' });
    expect(captureBtn.props.disabled).toBe(true);

    // 4.2 有视频状态对比
    currentVideo = mockVideo;
    let videoRenderer!: ReactTestRenderer;
    await act(async () => {
      videoRenderer = create(<App />);
      renderers.push(videoRenderer);
      await Promise.resolve();
    });

    const chatTab = videoRenderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    const activeTextarea = videoRenderer.root.findByType('textarea');
    expect(activeTextarea.props.disabled).toBe(false);

    const activeCaptureBtn = videoRenderer.root.findByProps({ 'aria-label': '截图提问' });
    expect(activeCaptureBtn.props.disabled).toBe(false);
  });

  it('验收 5: 无字幕时 role="alert" 完整文案与抓取字幕按钮保留在输入坞上方柔色块中', async () => {
    currentVideo = mockVideo;
    currentTranscript = null;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const chatTab = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    const alertBar = renderer.root.findByProps({ role: 'alert' });
    expect(alertBar).toBeDefined();
    expect(alertBar.props.className).toContain('rounded-[6px]');
    expect(alertBar.props.className).toContain('bg-[rgb(var(--vsub-warn-rgb)/0.08)]');
    expect(alertBar.props.className).toContain('text-warn');
    expect(alertBar.props.className).not.toContain('border-b');

    const alertText = getNodeText(alertBar);
    expect(alertText).toContain('当前视频暂无字幕，对话将基于无字幕模式降级运行。');
    expect(alertText).toContain('抓取字幕');
  });

  it('验收 6: 外壳结构 — 菱形 7x7、EX LIBRIS 恒定字样、右上新会话与更多、视频行及非 button 会话标题', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    // 菱形 7x7，rotate-45，aria-hidden="true"
    const diamond = renderer.root
      .findAllByType('span')
      .find((s) => s.props['aria-hidden'] === 'true' && s.props.className?.includes('rotate-45'));
    expect(diamond).toBeDefined();
    expect(diamond?.props.className).toContain('h-[7px]');
    expect(diamond?.props.className).toContain('w-[7px]');

    // EX LIBRIS 恒定字样
    const wordmark = renderer.root
      .findAllByType('span')
      .find((s) => s.props.children === 'EX LIBRIS');
    expect(wordmark).toBeDefined();
    expect(wordmark?.props.className).toContain('font-serif');

    // 右上只显示新建会话（＋）与更多（⋯）
    const headerActions = renderer.root.findByProps({ 'data-testid': 'sidepanel-header-actions' });
    const newConvBtn = headerActions.findByProps({ 'aria-label': '新建会话' });
    expect(newConvBtn).toBeDefined();
    const triggerBtn = headerActions.findByProps({ 'data-testid': 'sidepanel-overflow-menu-trigger' });
    expect(triggerBtn).toBeDefined();
    expect(triggerBtn.props['aria-label']).toBe('更多操作');

    // 视频行：title 为全名
    const videoTitle = renderer.root.findByProps({ 'data-testid': 'sidepanel-video-title' });
    expect(videoTitle.props.title).toBe('Ex Libris 架构测试视频');

    // 切换到对话 tab
    const chatTab = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    // 会话标题：在对话 tab 显示且 parent 不是 button
    const titleSpan = renderer.root
      .findAllByType('span')
      .find((s) => s.props.title === '活跃会话' && s.props.className?.includes('truncate') && s.parent?.type !== 'button');
    expect(titleSpan).toBeDefined();
  });

  it('验收 7 (组 3): 侧边栏对话中可信引用按层级渲染 PlateCard 与脚注胶囊，透传 cues 且无 border-b', async () => {
    currentTranscript = mockTranscript;
    customChatHook = () => ({
      entries: [
        { role: 'user', text: '请给出前两条字幕' },
        {
          role: 'assistant',
          text: '这是前两条字幕的内容',
          references: [
            {
              id: 'ref-1',
              sourceId: 'source-exlibris',
              kind: 'video',
              title: 'Ex Libris 架构测试视频',
              url: 'https://example.com/watch?v=video-exlibris-1',
              video: { tid: 'generic', vid: 'video-exlibris-1' },
              fromMs: 0,
              toMs: 2000,
            },
            {
              id: 'ref-2',
              sourceId: 'source-exlibris',
              kind: 'video',
              title: 'Ex Libris 架构测试视频',
              url: 'https://example.com/watch?v=video-exlibris-1',
              video: { tid: 'generic', vid: 'video-exlibris-1' },
              fromMs: 2000,
              toMs: 5000,
            },
          ],
        },
      ],
      streaming: false,
      ready: true,
      restoring: false,
      error: null,
      restorationError: null,
      send: vi.fn(),
      summarize: vi.fn(),
      abort: vi.fn(),
      reload: vi.fn(),
      answerConfirm: vi.fn(),
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const chatTab = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    // 1. PlateCard rendered for ref-1
    const plate = renderer.root.findByProps({ 'data-testid': 'plate-card' });
    expect(plate).toBeDefined();
    expect(plate.findByType('blockquote').props.children.join('')).toBe('“第一行字幕”');

    // 2. Footnote pill for ref-2 in Also row
    const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
    const chip = alsoRow.findByProps({ 'data-testid': 'reference-time-chip' });
    expect(chip).toBeDefined();

    // 3. User bubble uses Ex Libris style without bg-accent
    const userBubble = renderer.root.findByProps({ 'data-testid': 'user-message-bubble' });
    const userInner = userBubble.children[0] as any;
    expect(userInner.props.className).toContain('rounded-[4px]');
    expect(userInner.props.className).toContain('bg-surface-hover');
    expect(userInner.props.className).not.toContain('bg-accent');

    // 4. Annotation cue count
    const annotation = renderer.root.findByProps({ 'data-testid': 'assistant-annotation-count' });
    expect(annotation.props.children.join('')).toBe('ANNOTATION · 2 CUES READ');

    // 5. Total border-b class count in DOM remains strictly 0
    expect(countBorderBClasses(renderer.toJSON())).toBe(0);

    // 6. Real visible semantic hosts: reference-section, reference-item, reference-title-link, reference-time-chip
    const refSection = renderer.root.findByProps({ 'data-testid': 'reference-section' });
    expect(refSection).toBeDefined();

    const items = renderer.root.findAllByProps({ 'data-testid': 'reference-item' });
    expect(items.length).toBeGreaterThanOrEqual(2);

    const titleLinks = renderer.root.findAllByProps({ 'data-testid': 'reference-title-link' });
    expect(titleLinks.length).toBeGreaterThanOrEqual(2);
    expect(titleLinks[0]!.type).toBe('a');
    expect(titleLinks[0]!.props.href).toBe('https://example.com/watch?v=video-exlibris-1');

    const jumpBtn = renderer.root.findByProps({ 'data-testid': 'plate-jump-button' });
    expect(jumpBtn).toBeDefined();

    const timeChips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
    expect(timeChips.length).toBeGreaterThanOrEqual(1);
    expect(timeChips[0]!.props.className).toContain('focus-visible:ring-1');
  });

  it('验收 8 (组 4): 时间锚点状态机、切换占位符、无边框输入坞及 atMs 透传', async () => {
    let entriesList: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    currentTranscript = mockTranscript;
    const sendSpy = vi.fn((_tabId, text) => {
      entriesList.push({ role: 'user', text });
    });
    customChatHook = () => ({
      entries: entriesList,
      streaming: false,
      ready: true,
      restoring: false,
      error: null,
      restorationError: null,
      send: sendSpy,
      summarize: vi.fn(),
      abort: vi.fn(),
      reload: vi.fn(),
      answerConfirm: vi.fn(),
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const chatTab = renderer.root
      .findAllByProps({ role: 'tab' })
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTab?.props.onClick();
    });

    // 1. Visual dock classes: no border-t inside dock, 2-column grid quick prompts, 28x28 send button
    const textarea = renderer.root.findByType('textarea');
    expect(textarea.props.className).toContain('font-serif');
    expect(textarea.props.className).toContain('text-[14.5px]');

    const dock = renderer.root.findAllByType('div').find(
      (d) => typeof d.props.className === 'string' && d.props.className.includes('bg-surface') && d.props.className.includes('border-input'),
    );
    expect(dock).toBeDefined();
    expect(dock!.props.className).toContain('rounded-[7px]');
    expect(dock!.props.className).not.toContain('border-t');

    // 2. Default anchor exists with formatTimestamp(0) = '00:00'
    const anchorChip = renderer.root.findByProps({ 'data-testid': 'chat-time-anchor' });
    expect(anchorChip).toBeDefined();
    expect(getNodeText(anchorChip)).toContain('✦ 00:00');
    expect(textarea.props.placeholder).toBe('就此印记展开探讨…');

    // Send button starts disabled/empty with bg-accent-soft-hover text-fg-muted
    const sendBtn = renderer.root.findByProps({ 'aria-label': '发送' });
    expect(sendBtn.props.disabled).toBe(true);
    expect(sendBtn.props.className).toContain('bg-accent-soft-hover');
    expect(sendBtn.props.className).toContain('text-fg-muted');

    // Type text: send button turns ready (bg-accent text-accent-fg)
    act(() => {
      textarea.props.onChange({ target: { value: '带锚点提问' } });
    });
    const readySendBtn = renderer.root.findByProps({ 'aria-label': '发送' });
    expect(readySendBtn.props.disabled).toBe(false);
    expect(readySendBtn.props.className).toContain('bg-accent');
    expect(readySendBtn.props.className).toContain('text-accent-fg');

    // Click clear button: anchor toggles off, placeholder changes, restore button appears
    const clearBtn = renderer.root.findByProps({ 'data-testid': 'chat-time-anchor-clear' });
    expect(clearBtn.props['aria-label']).toBe('移除时间点，改为提问整片');
    act(() => {
      clearBtn.props.onClick();
    });

    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-time-anchor' })).toHaveLength(0);
    const restoreBtn = renderer.root.findByProps({ 'data-testid': 'chat-time-anchor-restore' });
    expect(restoreBtn).toBeDefined();
    expect(restoreBtn.props.title).toBe('把当前播放时间点带上');
    expect(getNodeText(restoreBtn)).toContain('＋ 00:00');

    const updatedTextarea = renderer.root.findByType('textarea');
    expect(updatedTextarea.props.placeholder).toBe('就整片展开探讨…');

    // Submit with anchor off: onSend called without atMs
    await act(async () => {
      readySendBtn.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(sendSpy).toHaveBeenCalledWith(1, '带锚点提问', undefined, undefined);

    // Restore anchor
    act(() => {
      restoreBtn.props.onClick();
    });
    expect(renderer.root.findByProps({ 'data-testid': 'chat-time-anchor' })).toBeDefined();

    // Type and submit with anchor on: onSend called with atMs = 0
    act(() => {
      renderer.root.findByType('textarea').props.onChange({ target: { value: '第二次提问' } });
    });
    const readySendBtn2 = renderer.root.findByProps({ 'aria-label': '发送' });
    await act(async () => {
      readySendBtn2.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(sendSpy).toHaveBeenLastCalledWith(1, '第二次提问', undefined, 0);

    // 3. Quick prompts pass atMs when anchor is on, and undefined when anchor is off
    const quickPrompt = renderer.root.findAllByType('button').find((b) => b.props.children === '核心观点');
    expect(quickPrompt).toBeDefined();

    // With anchor on (currentMs = 0):
    await act(async () => {
      quickPrompt!.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(sendSpy).toHaveBeenLastCalledWith(1, '提炼核心观点', undefined, 0);

    // Toggle anchor off:
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'chat-time-anchor-clear' }).props.onClick();
    });
    await act(async () => {
      quickPrompt!.props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(sendSpy).toHaveBeenLastCalledWith(1, '提炼核心观点', undefined, undefined);

    // 4. Invalid/unavailable time hides anchor chip and falls back to whole-video placeholder
    currentMsValue = -1;
    let invalidTimeRenderer!: ReactTestRenderer;
    await act(async () => {
      invalidTimeRenderer = create(<App />);
      renderers.push(invalidTimeRenderer);
      await Promise.resolve();
    });
    expect(invalidTimeRenderer.root.findAllByProps({ 'data-testid': 'chat-time-anchor' })).toHaveLength(0);
    expect(invalidTimeRenderer.root.findAllByProps({ 'data-testid': 'chat-time-anchor-restore' })).toHaveLength(0);
    const invalidTimeTextarea = invalidTimeRenderer.root.findByType('textarea');
    expect(invalidTimeTextarea.props.placeholder).toBe('就整片展开探讨…');

    // 5. No video hides anchor chip entirely and shows no-video placeholder
    currentVideo = null;
    currentMsValue = 0;
    conversationsList = [];
    let noVideoRenderer!: ReactTestRenderer;
    await act(async () => {
      noVideoRenderer = create(<App />);
      renderers.push(noVideoRenderer);
      await Promise.resolve();
    });
    expect(noVideoRenderer.root.findAllByProps({ 'data-testid': 'chat-time-anchor' })).toHaveLength(0);
    expect(noVideoRenderer.root.findAllByProps({ 'data-testid': 'chat-time-anchor-restore' })).toHaveLength(0);
    const noVideoTextarea = noVideoRenderer.root.findByType('textarea');
    expect(noVideoTextarea.props.placeholder).toBe('先打开一个视频，再回来问我');
  });

  it('验收 9: 侧边栏 App 挂载时调用 useTheme 接入主题', async () => {
    const themeModule = await import('@/ui/useTheme');
    const spy = vi.spyOn(themeModule, 'useTheme');
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    expect(spy).toHaveBeenCalled();
    expect(document.documentElement.setAttribute).toHaveBeenCalledWith('data-theme-ready', '');
    spy.mockRestore();
  });
});
