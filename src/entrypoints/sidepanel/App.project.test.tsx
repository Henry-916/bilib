import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/core/messaging';
import type { VideoInfo } from '@/core/transcript';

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

  it('renders "加入项目" button and enables it when video is present', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    const projectBtn = renderer.root.findByProps({ 'aria-label': '加入项目' });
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

    const projectBtn = renderer.root.findByProps({ 'aria-label': '加入项目' });
    expect(projectBtn).toBeDefined();
    expect(projectBtn.props.disabled).toBe(true);
  });

  it('opens ProjectSelectDrawer when "加入项目" button is clicked and closes on close button', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    // Initially drawer is closed
    expect(renderer.root.findAllByProps({ children: '加入项目' }).length).toBe(1); // just button text

    // Click "加入项目" button
    const projectBtn = renderer.root.findByProps({ 'aria-label': '加入项目' });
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
});
