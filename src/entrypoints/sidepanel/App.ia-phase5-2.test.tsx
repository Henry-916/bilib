import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation, Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo, type Transcript } from '@/core/transcript';
import { App } from './App';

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
  vid: 'video-5-2',
  title: 'Phase 5.2 视觉重构视频',
  url: 'https://example.com/watch?v=video-5-2',
  durationMs: 180_000,
};

const mockTranscript: Transcript = {
  tid: 'generic',
  vid: 'video-5-2',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: Date.now(),
  cues: [
    { idx: 0, fromMs: 0, toMs: 2000, content: '第一行字幕' },
    { idx: 1, fromMs: 2000, toMs: 5000, content: '第二行字幕' },
  ],
};

describe('Phase 5.2 Sidebar Visual Refinements', () => {
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let currentTranscript: Transcript | null = mockTranscript;
  let settings: Settings;
  let conversationsList: Conversation[];
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  let isNarrowMatches = false;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(() => {
    vi.resetModules();
    currentVideo = mockVideo;
    currentTranscript = mockTranscript;
    isNarrowMatches = false;

    projectsList = [
      { id: 'p1', name: '项目Alpha', createdAt: 100, updatedAt: 100 },
      { id: 'p2', name: '项目Beta', createdAt: 200, updatedAt: 200 },
      { id: 'p3', name: '项目Gamma', createdAt: 300, updatedAt: 300 },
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
        projectIds: ['p1', 'p2'],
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
      if (message.type === 'GET_SOURCE_PROJECTS') return [];
      return null;
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'test-uuid') });
    vi.stubGlobal('window', {
      matchMedia: (query: string) => ({
        matches: query.includes('380px') ? isNarrowMatches : false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
      setTimeout,
      clearTimeout,
      innerHeight: 800,
      innerWidth: 500,
      getSelection: () => null,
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
          name: 'chat',
          onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
          onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() },
          postMessage: vi.fn(),
          disconnect: vi.fn(),
        })),
        getURL: (p: string) => `chrome-extension://mock/${p}`,
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1, url: 'https://example.com/watch?v=video-5-2' }]),
        sendMessage: vi.fn(),
        create: vi.fn(),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
      },
      storage: {
        local: {
          get: vi.fn((_keys, cb) => cb({})),
          set: vi.fn((_items, cb) => cb?.()),
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
    });
  });

  afterEach(() => {
    act(() => {
      for (const r of renderers) {
        try {
          r.unmount();
        } catch {
          // ignore unmount errors in test teardown
        }
      }
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('Refinement 1: video title uses the 14px title step and is the sole font-bold element in sidepanel', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const titleElement = renderer.root.findByProps({ 'data-testid': 'sidepanel-video-title' });
    expect(titleElement).toBeDefined();
    expect(titleElement.props.title).toBe('Phase 5.2 视觉重构视频');
    expect(titleElement.props.className).toContain('text-title');
    expect(titleElement.props.className).toContain('font-bold');

    // Sole font-bold element in sidepanel: no other element uses font-bold
    const allBoldElements = renderer.root.findAll(
      (node) => typeof node.props?.className === 'string' && node.props.className.includes('font-bold'),
    );
    expect(allBoldElements.length).toBe(1);
    expect(allBoldElements[0]!.props['data-testid']).toBe('sidepanel-video-title');
  });

  it('Refinement 2: scope chips are text-[11px] font-normal pure display, and fold on narrow width <= 380px', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // In desktop width (isNarrow = false): all 3 chips (1 video + 2 projects) visible
    const videoChip = renderer.root.findByProps({ 'data-testid': 'chat-context-video' });
    expect(videoChip.props.className).toContain('text-[11px]');
    expect(videoChip.props.className).toContain('font-normal');
    expect(videoChip.props.className).toContain('bg-accent-soft-hover');

    const projectChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(projectChips.length).toBe(2);
    for (const chip of projectChips) {
      expect(chip.props.className).toContain('text-[11px]');
      expect(chip.props.className).toContain('font-normal');
      expect(chip.findAllByProps({ 'data-testid': 'chat-context-project-chip-remove' })).toHaveLength(0);
    }

    // Now test narrow width folding
    isNarrowMatches = true;
    let narrowRenderer!: ReactTestRenderer;
    await act(async () => {
      narrowRenderer = create(<App />);
      renderers.push(narrowRenderer);
    });

    // With 3 chips (video + 2 projects), narrow mode displays first 2 chips and folds 3rd into +1
    const overflowTrigger = narrowRenderer.root.findByProps({ 'data-testid': 'chat-context-overflow-trigger' });
    expect(overflowTrigger).toBeDefined();
    expect(overflowTrigger.children.join('')).toBe('+1');

    // Popover is initially closed
    expect(narrowRenderer.root.findAllByProps({ 'data-testid': 'chat-context-overflow-popover' })).toHaveLength(0);

    // Clicking trigger opens the popover revealing the folded chip
    await act(async () => {
      overflowTrigger.props.onClick();
    });

    const popover = narrowRenderer.root.findByProps({ 'data-testid': 'chat-context-overflow-popover' });
    expect(popover).toBeDefined();
    const popoverChips = popover.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(popoverChips.length).toBe(1);
    expect(popoverChips[0]!.props.title).toBe('项目Beta');
  });

  it('Refinement 3: single accent action emphasis (only 加入项目 carries the accent, others recede)', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // 1. 加入项目 is the one accented action
    const addProjectBtn = renderer.root.findByProps({ 'aria-label': '加入项目' });
    expect(addProjectBtn).toBeDefined();
    const folderPlusIcon = addProjectBtn.findByType('svg');
    expect(folderPlusIcon.props.className).toContain('text-accent');

    // 2. 打开 Workspace recedes
    const workspaceBtn = renderer.root.findByProps({ 'data-testid': 'open-workspace-btn' });
    const workspaceIcon = workspaceBtn.findByType('svg');
    expect(workspaceIcon.props.className).toContain('text-fg-subtle');

    // 3. 更多操作 (OverflowMenu) trigger recedes
    const overflowMenu = renderer.root.findByProps({ 'data-testid': 'sidepanel-overflow-menu' });
    const overflowIcon = overflowMenu.findByType('svg');
    expect(overflowIcon.props.className).toContain('text-fg-subtle');

    // 4. 新建会话 recedes — it inherits the button's muted colour, and never
    //    reaches for the accent, not even on hover.
    await ensureChatTab(renderer);
    const newConvBtn = renderer.root.findByProps({ 'aria-label': '新建会话' });
    expect(newConvBtn.props.className).toContain('text-fg-subtle');
    expect(newConvBtn.props.className).not.toContain('text-accent');
    const plusIcon = newConvBtn.findByType('svg');
    expect(plusIcon.props.className).not.toContain('text-accent');

    // 5. 历史会话 recedes
    await ensureChatTab(renderer);
    const historyBtn = renderer.root.findByProps({ 'aria-label': '历史会话' });
    expect(historyBtn.props.className).toContain('text-fg-subtle');
    expect(historyBtn.props.className).not.toContain('text-accent');
    const historyIcon = historyBtn.findByType('svg');
    expect(historyIcon.props.className).not.toContain('text-accent');
  });

  it('Refinement 4: video row and scope row are one band — scope hangs under the title, not in a strip of its own', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const contextArea = renderer.root.findByProps({ 'data-testid': 'chat-context-area' });
    expect(contextArea.props.className).not.toContain('border-t');
    expect(contextArea.props.className).not.toContain('border-neutral-100');
    // No bed and no rule of its own: the scope reads as a second line of the
    // title block, which is why it carries a top margin rather than padding.
    expect(contextArea.props.className).not.toContain('bg-accent-soft');
    expect(contextArea.props.className).toContain('mt-1');

    // The header keeps only the actions that apply to both tabs; the two
    // conversation actions moved into the chat pane's own bar. Asserted by
    // lookup inside the row rather than by comparing instances: a failed
    // identity check on two ReactTestInstances serialises the whole circular
    // tree and takes the worker down with it.
    const iconRow = renderer.root.findByProps({ 'data-testid': 'sidepanel-header-actions' });
    for (const label of ['加入项目', '打开 Workspace', '更多操作']) {
      expect(iconRow.findAllByProps({ 'aria-label': label }).length).toBeGreaterThan(0);
    }
    for (const label of ['新建会话', '历史会话']) {
      expect(iconRow.findAllByProps({ 'aria-label': label })).toHaveLength(0);
    }

    // They live in the conversation bar, which exists only on the chat tab.
    const conversationBar = renderer.root.findByProps({ 'data-testid': 'conversation-bar' });
    for (const label of ['新建会话', '历史会话']) {
      expect(conversationBar.findAllByProps({ 'aria-label': label }).length).toBeGreaterThan(0);
    }
  });

  it('Refinement 5: segmented-control tabs — active rides a raised slider & font-semibold; inactive font-normal and subdued', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const tabButtons = renderer.root.findAllByProps({ role: 'tab' });
    expect(tabButtons.length).toBe(2);

    const [chatTab, transcriptTab] = tabButtons;
    expect(chatTab!.props['aria-selected']).toBe(true);
    expect(transcriptTab!.props['aria-selected']).toBe(false);

    // Active tab (chat) rides the slider
    expect(chatTab!.props.className).toContain('bg-surface-raised');
    expect(chatTab!.props.className).toContain('shadow-pill');
    expect(chatTab!.props.className).toContain('font-semibold');
    expect(chatTab!.props.className).toContain('text-fg');

    // Inactive tab (transcript) sits flat on the track
    expect(transcriptTab!.props.className).toContain('bg-transparent');
    expect(transcriptTab!.props.className).toContain('font-normal');
    expect(transcriptTab!.props.className).toContain('text-fg-muted');

    // Switching tabs moves the slider
    await act(async () => {
      transcriptTab!.props.onClick();
    });

    expect(chatTab!.props['aria-selected']).toBe(false);
    expect(transcriptTab!.props['aria-selected']).toBe(true);
    expect(transcriptTab!.props.className).toContain('bg-surface-raised');
    expect(transcriptTab!.props.className).toContain('font-semibold');
    expect(chatTab!.props.className).toContain('bg-transparent');
    expect(chatTab!.props.className).toContain('font-normal');
  });

  it('Refinement 7: padding and message spacing +2px (p-3.5 space-y-3.5) and the composer is a rounded-2xl dock', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Chat pane message list container has p-3.5 and space-y-3.5
    const messageContainer = renderer.root.find(
      (node) =>
        typeof node.props?.className === 'string' &&
        node.props.className.includes('overflow-y-auto') &&
        node.props.className.includes('space-y-3.5'),
    );
    expect(messageContainer).toBeDefined();
    expect(messageContainer.props.className).toContain('p-3.5');

    // The composer floats: rounded-2xl and lifted by a shadow rather than
    // fenced off by a top divider.
    const inputContainer = renderer.root.find(
      (node) =>
        typeof node.props?.className === 'string' &&
        node.props.className.includes('focus-within:border-accent') &&
        node.props.className.includes('rounded-2xl'),
    );
    expect(inputContainer).toBeDefined();
    expect(inputContainer.props.className).toContain('rounded-2xl');
    expect(inputContainer.props.className).toContain('p-2.5');
    expect(inputContainer.props.className).toContain('shadow-dock');
  });
});
