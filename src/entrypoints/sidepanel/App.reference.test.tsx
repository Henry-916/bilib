import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import type { VideoInfo } from '@/core/transcript';

const biliP1Video: VideoInfo = {
  tid: 'bilibili',
  vid: 'BV1xx411c7mD',
  url: 'https://www.bilibili.com/video/BV1xx411c7mD',
  title: 'Bilibili 教程 第一讲',
  durationMs: 600_000,
};

describe('App citation and reference timestamp integration', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let tabsCreate: ReturnType<typeof vi.fn>;
  let seekMock: ReturnType<typeof vi.fn>;
  const renderers: ReactTestRenderer[] = [];

  const refP1: MessageReference = {
    id: 'ref-p1',
    sourceId: 'source:video:bilibili:BV1xx411c7mD',
    kind: 'video',
    title: 'Bilibili P1 来源',
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    fromMs: 42000,
    toMs: 80000,
    video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
  };

  const refP2: MessageReference = {
    id: 'ref-p2',
    sourceId: 'source:video:bilibili:BV1xx411c7mD_2',
    kind: 'video',
    title: 'Bilibili P2 来源',
    url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    fromMs: 95400,
    toMs: 140000,
    video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
  };

  beforeEach(async () => {
    vi.resetModules();
    seekMock = vi.fn();
    tabsCreate = vi.fn();

    const settings: Settings = {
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
        return { video: biliP1Video, transcript: null, currentMs: 0 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return [];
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
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('document', {
      documentElement: { classList: { toggle: vi.fn() }, setAttribute: vi.fn() },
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
        openOptionsPage: vi.fn(),
        getURL: (path: string) => `chrome-extension://id/${path}`,
      },
      storage: {
        local: {
          onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 1 }]),
        create: tabsCreate,
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        sendMessage: vi.fn(),
      },
    });

    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 1,
        state: {
          video: biliP1Video,
          transcript: null,
          currentMs: 0,
        },
        loading: false,
        failure: null,
        refresh: vi.fn(),
        fetchTranscript: vi.fn(),
        seek: seekMock,
      }),
    }));

    vi.doMock('./useChat', () => ({
      useChat: () => ({
        entries: [
          {
            role: 'assistant',
            text: '回答内容并引用分P与时间戳',
            references: [refP1, refP2],
          },
        ],
        streaming: false,
        error: null,
        restorationError: false,
        reload: vi.fn(),
        send: vi.fn(),
        abort: vi.fn(),
        answerConfirm: vi.fn(),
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
      for (const renderer of renderers) renderer.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders citations in App chat entries and seeks P1 reference on current P1 video', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
    expect(chips).toHaveLength(2);

    // Click P1 chip -> should seek current video to 42000 ms, NOT open tab
    act(() => {
      chips[0]!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });

    expect(seekMock).toHaveBeenCalledWith(42000);
    expect(tabsCreate).not.toHaveBeenCalled();
  });

  it('opens canonical timestamped URL when clicking P2 citation while P1 is active', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
    expect(chips).toHaveLength(2);

    // Click P2 chip -> should open canonical timestamped URL for P2, NOT seek
    act(() => {
      chips[1]!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });

    expect(seekMock).not.toHaveBeenCalled();
    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=95',
    });
  });

  it('opens raw source URL without forced timestamp when clicking reference title link', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    const links = renderer.root.findAllByProps({ 'data-testid': 'reference-title-link' });
    expect(links).toHaveLength(2);

    // Click P2 title link -> should open raw URL without ?t=
    act(() => {
      links[1]!.props.onClick({ preventDefault: vi.fn() });
    });

    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    });
  });
});
