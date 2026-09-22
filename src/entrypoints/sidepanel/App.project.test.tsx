import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/core/messaging';
import { videoKey as makeVideoKey, type VideoInfo } from '@/core/transcript';

const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-123',
  title: '测试视频：构建现代 Web 扩展',
  url: 'https://example.com/watch?v=video-123',
  durationMs: 600_000,
};

describe('App project integration in sidepanel', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let settings: Settings;
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  let memberships: Set<string>;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    currentVideo = mockVideo;
    projectsList = [
      { id: 'p1', name: '全栈架构', createdAt: 100, updatedAt: 100 },
    ];
    memberships = new Set();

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
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        return projectsList.filter((p) => memberships.has(p.id));
      }
      if (message.type === 'ADD_VIDEO_TO_PROJECT') {
        memberships.add(message.projectId as string);
        return {
          id: 'src-1',
          type: 'video',
          canonicalKey: 'video:generic:video-123',
          title: '测试视频',
          url: 'https://example.com/watch?v=video-123',
          createdAt: 100,
          updatedAt: 100,
        };
      }
      if (message.type === 'CREATE_PROJECT') {
        const newP = {
          id: 'p-created',
          name: message.name as string,
          createdAt: 200,
          updatedAt: 200,
        };
        projectsList.push(newP);
        return newP;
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
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1 }] as chrome.tabs.Tab[]),
        create: vi.fn(async () => ({ id: 100 }) as chrome.tabs.Tab),
        update: vi.fn(async () => ({ id: 1 }) as chrome.tabs.Tab),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        sendMessage: vi.fn(),
      },
      windows: {
        update: vi.fn(async () => ({ id: 1 })),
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

  it('renders "加入项目" button and enables it when video is present', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(projectBtn).toBeDefined();
    expect(projectBtn.props.disabled).toBe(false);
  });

  it('disables "加入项目" button when no video is present', async () => {
    currentVideo = null;
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(projectBtn).toBeDefined();
    expect(projectBtn.props.disabled).toBe(true);
  });

  it('opens ProjectSelectDrawer when "加入项目" button is clicked and closes on close button', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Click "加入项目" button inside overflow menu
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // Now drawer is open, showing header and project list
    expect(renderer.root.findAllByProps({ children: '全栈架构' }).length).toBeGreaterThan(0);

    // Close the drawer
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Drawer should now be closed
    expect(renderer.root.findAllByProps({ children: '全栈架构' }).length).toBe(0);
  });

  it('loads and displays project membership for current video when Project drawer is opened', async () => {
    memberships.add('p1');
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Verify GET_SOURCE_PROJECTS was called
    expect(send.mock.calls.some(([msg]) => msg.type === 'GET_SOURCE_PROJECTS')).toBe(true);

    // Open Project drawer to inspect visible semantic membership chip
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // Verify chip is rendered with project name '全栈架构'
    const chips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(chips.length).toBe(1);
    expect(chips[0]!.findAll((n) => n.children?.includes('全栈架构')).length).toBeGreaterThan(0);
  });

  it('handles current-video project loading, unjoined, joined chips and avoids stale membership on video switch', async () => {
    // 1. Loading state with deferred GET_SOURCE_PROJECTS
    let resolveSourceProjects!: (val: any[]) => void;
    const pendingSourceProjects = new Promise<any[]>((res) => {
      resolveSourceProjects = res;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        const vid = (message.video as any)?.vid;
        if (vid === 'video-123') return pendingSourceProjects;
        return [];
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Open project drawer to view visible membership section
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // While pending: loading indicator is shown, no chips
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(0);

    // Resolve: video-123 is in p1
    await act(async () => {
      resolveSourceProjects(projectsList);
    });

    // Joined chip is rendered
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(0);
    const chips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(chips.length).toBe(1);
    expect(chips[0]!.props.title).toBe('全栈架构');

    // 2. Switch video to video-456 (not in any project)
    currentVideo = {
      tid: 'generic',
      vid: 'video-456',
      title: '切换后的第二个视频',
      url: 'https://example.com/watch?v=video-456',
      durationMs: 300_000,
    };

    await act(async () => {
      renderer.update(<App />);
    });

    // Old membership is cleared immediately and does not show stale '全栈架构'
    const updatedChips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(updatedChips.length).toBe(0);

    // Video-456 has no memberships -> renders explicit unjoined state
    const unjoined = renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' });
    expect(unjoined.length).toBe(1);
    expect(unjoined[0]!.children).toContain('未加入项目');
  });

  it('synchronously transitions to video-projects-loading without flashing unjoined when switching to video with deferred memberships', async () => {
    // 1. Initial Video A has resolved joined chip
    let resolveB!: (val: any[]) => void;
    const pendingBPromise = new Promise<any[]>((res) => {
      resolveB = res;
    });

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        const vid = (message.video as any)?.vid;
        if (vid === 'video-123') return projectsList; // Video A resolved with p1
        if (vid === 'video-456') return pendingBPromise; // Video B remains deferred
        return [];
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Open project drawer to view visible membership section
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // Assert: Video A has resolved joined chip, not loading, not unjoined
    const chipsA = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(chipsA.length).toBe(1);
    expect(chipsA[0]!.props.title).toBe('全栈架构');
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(0);

    // 2. Switch to video B whose GET_SOURCE_PROJECTS remains deferred
    currentVideo = {
      tid: 'generic',
      vid: 'video-456',
      title: '切换后的第二个视频',
      url: 'https://example.com/watch?v=video-456',
      durationMs: 300_000,
    };

    await act(async () => {
      renderer.update(<App />);
    });

    // Immediately after switch: assert no A chip and video-projects-loading visible, with no video-projects-unjoined
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(0);

    // 3. Resolve B empty
    await act(async () => {
      resolveB([]);
    });

    // Assert: unjoined then appears, loading disappears
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(0);
    const unjoined = renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' });
    expect(unjoined.length).toBe(1);
    expect(unjoined[0]!.children).toContain('未加入项目');
  });

  it('creates workspace tab when no existing tab matches on Workspace button click', async () => {
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    expect(wsBtn).toBeDefined();
    expect(wsBtn.props.title).toBe('打开 Workspace');
    expect(wsBtn.props['aria-label']).toBe('打开 Workspace');

    await act(async () => {
      wsBtn.props.onClick();
    });

    expect(chrome.runtime.getURL).toHaveBeenCalledWith('workspace.html');
    expect(chrome.tabs.query).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html*',
    });
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html',
    });
    expect(chrome.tabs.update).not.toHaveBeenCalled();
    expect(chrome.windows.update).not.toHaveBeenCalled();
  });

  it('activates and focuses existing workspace tab without url when tab already has identical target URL', async () => {
    const existingTab: Partial<chrome.tabs.Tab> = {
      id: 42,
      url: 'chrome-extension://mock-id/workspace.html',
      windowId: 99,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([existingTab as chrome.tabs.Tab]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      wsBtn.props.onClick();
    });

    expect(chrome.tabs.query).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html*',
    });
    expect(chrome.tabs.update).toHaveBeenCalledWith(42, {
      active: true,
    });
    expect(chrome.windows.update).toHaveBeenCalledWith(99, {
      focused: true,
    });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('activates and focuses tab across windows without passing url when tab has hash', async () => {
    const existingTab: Partial<chrome.tabs.Tab> = {
      id: 42,
      url: 'chrome-extension://mock-id/workspace.html#/p/some-project',
      windowId: 88,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([existingTab as chrome.tabs.Tab]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      wsBtn.props.onClick();
    });

    expect(chrome.tabs.update).toHaveBeenCalledWith(42, {
      active: true,
    });
    expect(chrome.windows.update).toHaveBeenCalledWith(88, {
      focused: true,
    });
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('only targets the first matching tab when multiple workspace tabs match', async () => {
    const tab1: Partial<chrome.tabs.Tab> = {
      id: 101,
      url: 'chrome-extension://mock-id/workspace.html',
      windowId: 5,
    };
    const tab2: Partial<chrome.tabs.Tab> = {
      id: 102,
      url: 'chrome-extension://mock-id/workspace.html#/p/other',
      windowId: 6,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([tab1 as chrome.tabs.Tab, tab2 as chrome.tabs.Tab]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      wsBtn.props.onClick();
    });

    expect(chrome.tabs.update).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(101, { active: true });
    expect(chrome.windows.update).toHaveBeenCalledTimes(1);
    expect(chrome.windows.update).toHaveBeenCalledWith(5, { focused: true });
  });

  it('swallows promise rejections defensively during tab operations without throwing unhandled error', async () => {
    vi.mocked(chrome.tabs.query).mockRejectedValueOnce(new Error('Extension context invalidated'));

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await expect(
      act(async () => {
        wsBtn.props.onClick();
      }),
    ).resolves.not.toThrow();

    // Also test tabs.update / windows.update rejection swallow
    const existingTab: Partial<chrome.tabs.Tab> = {
      id: 42,
      url: 'chrome-extension://mock-id/workspace.html',
      windowId: 99,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([existingTab as chrome.tabs.Tab]);
    vi.mocked(chrome.tabs.update).mockRejectedValueOnce(new Error('Tab closed'));
    vi.mocked(chrome.windows.update).mockRejectedValueOnce(new Error('Window closed'));

    await expect(
      act(async () => {
        wsBtn.props.onClick();
      }),
    ).resolves.not.toThrow();

    // Also test tabs.create rejection swallow
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([]);
    vi.mocked(chrome.tabs.create).mockRejectedValueOnce(new Error('Create tab blocked'));

    await expect(
      act(async () => {
        wsBtn.props.onClick();
      }),
    ).resolves.not.toThrow();
  });

  it('reuses in-flight promise and only creates one workspace tab on rapid consecutive clicks', async () => {
    let resolveQuery!: (tabs: chrome.tabs.Tab[]) => void;
    const pendingQuery = new Promise<chrome.tabs.Tab[]>((res) => {
      resolveQuery = res;
    });
    vi.mocked(chrome.tabs.query).mockImplementationOnce(() => pendingQuery);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });

    // Trigger two immediate clicks in parallel
    await act(async () => {
      wsBtn.props.onClick();
      wsBtn.props.onClick();
    });

    // Query should only be called once while in-flight
    expect(chrome.tabs.query).toHaveBeenCalledTimes(1);

    // Resolve deferred query with no matching tabs
    await act(async () => {
      resolveQuery([]);
    });

    // Should create tab exactly once
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html',
    });
  });

  it('recovers boundedly when stale matching tab update rejects, querying again and creating tab', async () => {
    const staleTab: Partial<chrome.tabs.Tab> = {
      id: 999,
      url: 'chrome-extension://mock-id/workspace.html',
      windowId: 10,
    };
    // First query returns stale tab
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([staleTab as chrome.tabs.Tab]);
    // update rejects because tab disappeared
    vi.mocked(chrome.tabs.update).mockRejectedValueOnce(new Error('No tab with id: 999'));
    // Retry query returns empty
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([]);

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      wsBtn.props.onClick();
    });

    // Both queries occurred
    expect(chrome.tabs.query).toHaveBeenCalledTimes(2);
    // Update was attempted on stale tab
    expect(chrome.tabs.update).toHaveBeenCalledWith(999, { active: true });
    // Tab was recreated via create
    expect(chrome.tabs.create).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://mock-id/workspace.html',
    });
  });

  it('does not recreate tab when windows.update focus rejects after successful tabs.update', async () => {
    const existingTab: Partial<chrome.tabs.Tab> = {
      id: 42,
      url: 'chrome-extension://mock-id/workspace.html',
      windowId: 123,
    };
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([existingTab as chrome.tabs.Tab]);
    vi.mocked<(...args: [number, chrome.tabs.UpdateProperties]) => Promise<chrome.tabs.Tab>>(
      chrome.tabs.update,
    ).mockResolvedValueOnce({ id: 42 } as chrome.tabs.Tab);
    vi.mocked(chrome.windows.update).mockRejectedValueOnce(new Error('Window minimized or unfocusable'));

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const wsBtn = await getMenuItem(renderer, { 'data-testid': 'open-workspace-btn' });
    await act(async () => {
      wsBtn.props.onClick();
    });

    expect(chrome.tabs.update).toHaveBeenCalledTimes(1);
    expect(chrome.tabs.update).toHaveBeenCalledWith(42, { active: true });
    expect(chrome.windows.update).toHaveBeenCalledTimes(1);
    // Create should NOT be called because activate was successful
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it('does not display raw project IDs when membership arrives before delayed GET_PROJECTS, shows loading/pending, then renders named chips upon resolution', async () => {
    let resolveProjects!: (val: typeof projectsList) => void;
    const pendingProjects = new Promise<typeof projectsList>((res) => {
      resolveProjects = res;
    });

    memberships.add('p1');

    send.mockImplementation(async (message: { type: string; [key: string]: unknown }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: currentVideo, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') {
        return [
          {
            id: 'conv-1',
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
      }
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return pendingProjects;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        return [{ id: 'p1' }];
      }
      return null;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Open project drawer to view visible membership section
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // While GET_PROJECTS is pending:
    // 1. Current video area in drawer: no raw 'p1' chip, loading indicator is shown
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(0);
    const videoLoading = renderer.root.findAllByProps({ 'data-testid': 'video-projects-loading' });
    expect(videoLoading.length).toBe(1);
    expect(videoLoading[0]!.children).toContain('项目加载中…');

    // 2. Chat context area: no raw 'p1' scope chip, scope loading is shown
    expect(renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' }).length).toBe(0);
    const scopeLoading = renderer.root.findAllByProps({ 'data-testid': 'chat-context-scope-loading' });
    expect(scopeLoading.length).toBe(1);
    expect(scopeLoading[0]!.children).toContain('项目加载中…');

    // 3. Confirm raw ID 'p1' is not displayed anywhere as a chip
    expect(renderer.root.findAll((n) => n.props?.children === 'p1').length).toBe(0);

    // Now resolve GET_PROJECTS
    await act(async () => {
      resolveProjects(projectsList);
    });

    // Resolving project list yields named current-video and scope chips
    const videoChips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(videoChips.length).toBe(1);
    expect(videoChips[0]!.props.title).toBe('全栈架构');

    const scopeChips = renderer.root.findAllByProps({ 'data-testid': 'chat-context-project-chip' });
    expect(scopeChips.length).toBe(1);
    expect(scopeChips[0]!.props.title).toBe('全栈架构');
  });

  it('invokes shared refresh on drawer open transition and immediately updates header through same projectState on add', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Clear initial mount calls
    send.mockClear();

    // Drawer closed -> open transition
    const projectBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      projectBtn.props.onClick();
    });

    // Observable fresh calls on drawer open transition
    expect(send.mock.calls.some(([msg]) => msg.type === 'GET_PROJECTS')).toBe(true);
    expect(send.mock.calls.some(([msg]) => msg.type === 'GET_SOURCE_PROJECTS')).toBe(true);

    // Header initially has unjoined state before add
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(1);

    // Click "加入" on project p1 inside ProjectSelectDrawer
    const addBtn = renderer.root.findByProps({ title: '加入到 全栈架构' });
    await act(async () => {
      addBtn.props.onClick();
    });

    // Immediately updates header through the exact same projectState
    const videoChips = renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' });
    expect(videoChips.length).toBe(1);
    expect(videoChips[0]!.props.title).toBe('全栈架构');
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(0);
  });

  it('passes showProjects as mutation activity to useProjects, keeping P6B reads active while drawer is closed', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Open drawer (showProjects: true -> mutationActive: true)
    const openBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    await act(async () => {
      openBtn.props.onClick();
    });

    // Inside drawer, video is initially unjoined
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-projects-unjoined' }).length).toBe(1);

    // Drawer is open -> mutation is active -> join project p1
    const addBtn = renderer.root.findByProps({ title: '加入到 全栈架构' });
    await act(async () => {
      addBtn.props.onClick();
    });

    // Verify chip is joined inside drawer
    expect(renderer.root.findAllByProps({ 'data-testid': 'video-project-chip' }).length).toBe(1);

    // Close drawer (showProjects: false -> mutationActive: false)
    const closeBtn = renderer.root.findByProps({ 'aria-label': '关闭' });
    await act(async () => {
      closeBtn.props.onClick();
    });

    // Verify badge on the join button reflects joined count 1 inside menu
    const closedBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    const badge = closedBtn.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(badge.props.children).toBe(1);
  });
});
