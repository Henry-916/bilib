import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/core/messaging';
import type { Cue, Transcript, VideoInfo } from '@/core/transcript';

const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-123',
  title: '测试视频：构建现代 Web 扩展',
  url: 'https://example.com/watch?v=video-123',
  durationMs: 600_000,
};

const mockTranscript: Transcript = {
  tid: 'generic',
  vid: 'video-123',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: 1000,
  cues: [
    { idx: 0, fromMs: 1000, toMs: 3000, content: '第一句字幕内容' },
    { idx: 1, fromMs: 4000, toMs: 7000, content: '第二句字幕内容' },
  ],
};

function getNodeText(node: any): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(getNodeText).join('');
  if (node && typeof node === 'object') {
    if (node.props?.children) return getNodeText(node.props.children);
    if (Array.isArray(node.children)) return node.children.map(getNodeText).join('');
  }
  return '';
}

describe('App TranscriptPane Project integration and knowledge index semantics', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let currentVideo: VideoInfo | null = mockVideo;
  let currentTranscript: Transcript | null = mockTranscript;
  let settings: Settings;
  let projectsList: Array<{ id: string; name: string; createdAt: number; updatedAt: number }>;
  let memberships: Set<string>;
  let shouldRejectIndex = false;
  let sourceProjectsHandler: (() => Promise<any[]>) | null = null;
  let indexResponse:
    | { ok: boolean; document?: any; error?: string }
    | Promise<{ ok: boolean; document?: any; error?: string }>
    | null = null;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    currentVideo = mockVideo;
    currentTranscript = mockTranscript;
    projectsList = [
      { id: 'p1', name: '全栈架构', createdAt: 100, updatedAt: 100 },
      { id: 'p2', name: '云原生实战', createdAt: 150, updatedAt: 150 },
    ];
    memberships = new Set();
    shouldRejectIndex = false;
    sourceProjectsHandler = null;
    indexResponse = { ok: true, document: { id: 'doc-1', tid: 'generic', vid: 'video-123' } };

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
        return { video: currentVideo, transcript: currentTranscript, currentMs: 1500 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      if (message.type === 'GET_PROJECTS') return projectsList;
      if (message.type === 'GET_SOURCE_PROJECTS') {
        if (sourceProjectsHandler) return await sourceProjectsHandler();
        return projectsList.filter((p) => memberships.has(p.id));
      }
      if (message.type === 'INDEX_TRANSCRIPT') {
        if (shouldRejectIndex) throw new Error('Network IPC error');
        if (indexResponse instanceof Promise) return await indexResponse;
        return indexResponse;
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
          transcript: currentTranscript,
          currentMs: 1500,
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

  async function switchToTranscriptTab(renderer: ReactTestRenderer) {
    const transcriptTabBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props.role === 'tab' && b.props['aria-label'] === '字幕');
    expect(transcriptTabBtn).toBeDefined();
    await act(async () => {
      transcriptTabBtn!.props.onClick();
    });
  }

  function getTranscriptPane(renderer: ReactTestRenderer) {
    return renderer.root.findByProps({ 'data-testid': 'transcript-pane' });
  }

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

  it('(a) no membership: clicking "加入项目" opens existing ProjectSelectDrawer and no INDEX_TRANSCRIPT is sent', async () => {
    memberships = new Set(); // no projects
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    getTranscriptPane(renderer);
    // Locate the "加入项目" button in overflow menu
    const joinBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(joinBtn).toBeDefined();
    expect(joinBtn.props['aria-label']).toBe('加入项目');
    expect(getNodeText(joinBtn)).toContain('加入项目');
    expect(joinBtn.props.disabled).toBe(false);

    // Verify ProjectSelectDrawer is closed initially
    expect(renderer.root.findAllByProps({ children: '新建项目' }).length).toBe(0);

    // Click "加入项目" in overflow menu
    await act(async () => {
      joinBtn.props.onClick();
    });

    // Verify existing ProjectSelectDrawer opens (showing its action and project list)
    expect(renderer.root.findAllByProps({ children: '新建项目' }).length).toBe(1);
    expect(renderer.root.findAllByProps({ children: '全栈架构' }).length).toBeGreaterThan(0);

    // Verify INDEX_TRANSCRIPT was NEVER dispatched
    const indexCalls = send.mock.calls.filter(([msg]) => msg.type === 'INDEX_TRANSCRIPT');
    expect(indexCalls.length).toBe(0);
  });

  it('(d) Transcript pane has no global knowledge search controls and never sends SEARCH_KNOWLEDGE', async () => {
    memberships = new Set(['p1']);
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);

    // Verify there is no knowledge search input
    expect(pane.findAllByProps({ placeholder: '搜索知识库…' }).length).toBe(0);
    const inputs = pane.findAllByType('input');
    for (const input of inputs) {
      if (typeof input.props.placeholder === 'string') {
        expect(input.props.placeholder).not.toContain('搜索知识库');
      }
    }

    // Verify there are no search submit buttons or search knowledge action buttons
    const forms = pane.findAllByType('form');
    expect(forms.length).toBe(0);

    const searchBtns = pane
      .findAllByType('button')
      .filter((b) => b.props.type === 'submit' || getNodeText(b).trim() === '搜索');
    expect(searchBtns.length).toBe(0);

    // Verify subtitle search input is preserved
    const subtitleSearchInput = pane.findByProps({ placeholder: '在字幕中搜索关键词…' });
    expect(subtitleSearchInput).toBeDefined();

    // Type in subtitle search to ensure it operates locally on cues and does NOT dispatch SEARCH_KNOWLEDGE
    await act(async () => {
      subtitleSearchInput.props.onChange({ target: { value: '第一句' } });
    });

    // Ensure SEARCH_KNOWLEDGE was never called
    const searchCalls = send.mock.calls.filter(([msg]) => msg.type === 'SEARCH_KNOWLEDGE');
    expect(searchCalls.length).toBe(0);
  });

  it('disables "加入项目" action and forbids INDEX_TRANSCRIPT during unresolved membership loading', async () => {
    let resolveSourceProjects!: (res: any[]) => void;
    const pendingSourceProjects = new Promise<any[]>((resolve) => {
      resolveSourceProjects = resolve;
    });

    sourceProjectsHandler = () => pendingSourceProjects;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    getTranscriptPane(renderer);
    // The join affordance now lives only in the overflow menu; it stays inert until
    // memberships resolve.
    const joinBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(joinBtn.props.disabled).toBe(true);

    // Attempting to click does not dispatch INDEX_TRANSCRIPT
    await act(async () => {
      if (!joinBtn.props.disabled) {
        joinBtn.props.onClick();
      }
    });

    expect(send.mock.calls.filter(([msg]) => msg.type === 'INDEX_TRANSCRIPT').length).toBe(0);

    // Settle membership loading
    await act(async () => {
      resolveSourceProjects([]);
    });

    // Enabled once settled with no memberships inside menu
    const settledBtn = await getMenuItem(renderer, { 'aria-label': '加入项目' });
    expect(settledBtn.props.disabled).toBe(false);
  });

});
