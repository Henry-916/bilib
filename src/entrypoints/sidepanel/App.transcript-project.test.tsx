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
      .find((b) => b.props.role === 'tab' && b.props.children === '字幕');
    expect(transcriptTabBtn).toBeDefined();
    await act(async () => {
      transcriptTabBtn!.props.onClick();
    });
  }

  function getTranscriptPane(renderer: ReactTestRenderer) {
    return renderer.root.findByProps({ 'data-testid': 'transcript-pane' });
  }

  it('(a) no membership: clicking "加入项目" opens existing ProjectSelectDrawer and no INDEX_TRANSCRIPT is sent', async () => {
    memberships = new Set(); // no projects
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);
    // Locate the "加入项目" button in TranscriptPane
    const joinBtn = pane.findByProps({ 'data-testid': 'transcript-join-project-btn' });
    expect(joinBtn).toBeDefined();
    expect(joinBtn.props['aria-label']).toBe('加入项目');
    expect(getNodeText(joinBtn)).toContain('加入项目');
    expect(joinBtn.props.disabled).toBe(false);

    // Verify ProjectSelectDrawer is closed initially
    expect(renderer.root.findAllByProps({ children: '新建项目' }).length).toBe(0);

    // Click "加入项目" in TranscriptPane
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

  it('(b) joined: "更新项目知识" sends INDEX_TRANSCRIPT and success state is "已更新"', async () => {
    memberships = new Set(['p1']); // joined to project p1
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);
    const updateBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(updateBtn).toBeDefined();
    expect(updateBtn.props['aria-label']).toBe('更新项目知识');
    expect(getNodeText(updateBtn)).toContain('更新项目知识');
    expect(updateBtn.props.disabled).toBe(false);

    // Click "更新项目知识"
    await act(async () => {
      updateBtn.props.onClick();
    });

    // Verify INDEX_TRANSCRIPT was dispatched with expected payload
    const indexCalls = send.mock.calls.filter(([msg]) => msg.type === 'INDEX_TRANSCRIPT');
    expect(indexCalls.length).toBe(1);
    expect(indexCalls[0]![0]).toMatchObject({
      type: 'INDEX_TRANSCRIPT',
      video: { tid: 'generic', vid: 'video-123' },
      title: '测试视频：构建现代 Web 扩展',
      transcript: expect.objectContaining({
        tid: 'generic',
        vid: 'video-123',
        cues: mockTranscript.cues,
      }),
    });

    // Verify success state displays "已更新"
    const settledBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(settledBtn.props['aria-label']).toBe('已更新');
    expect(getNodeText(settledBtn)).toContain('已更新');
  });

  it('(b2) joined: in-flight state shows exact label "更新中…"', async () => {
    memberships = new Set(['p1']);
    let resolveIndex!: (res: { ok: boolean; document: any }) => void;
    indexResponse = new Promise((resolve) => {
      resolveIndex = resolve;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);
    const updateBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });

    // Trigger update
    await act(async () => {
      updateBtn.props.onClick();
    });

    // In-flight state
    const inFlightBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(inFlightBtn.props['aria-label']).toBe('更新中…');
    expect(getNodeText(inFlightBtn)).toContain('更新中…');
    expect(inFlightBtn.props.disabled).toBe(true);

    // Resolve indexing promise
    await act(async () => {
      resolveIndex({ ok: true, document: { id: 'doc-1' } });
    });

    // Settles to "已更新"
    const resolvedBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(resolvedBtn.props['aria-label']).toBe('已更新');
    expect(getNodeText(resolvedBtn)).toContain('已更新');
  });

  it('(c) rejected index shows "更新失败" when INDEX_TRANSCRIPT returns ok: false', async () => {
    memberships = new Set(['p1']);
    indexResponse = { ok: false, error: 'Database indexing failure' };

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);
    const updateBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });

    await act(async () => {
      updateBtn.props.onClick();
    });

    const failedBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(failedBtn.props['aria-label']).toBe('更新失败');
    expect(getNodeText(failedBtn)).toContain('更新失败');
  });

  it('(c2) rejected index shows "更新失败" when INDEX_TRANSCRIPT promise rejects', async () => {
    memberships = new Set(['p1']);
    shouldRejectIndex = true;

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const pane = getTranscriptPane(renderer);
    const updateBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });

    await act(async () => {
      updateBtn.props.onClick();
    });

    const failedBtn = pane.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(failedBtn.props['aria-label']).toBe('更新失败');
    expect(getNodeText(failedBtn)).toContain('更新失败');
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

    const pane = getTranscriptPane(renderer);
    const joinBtn = pane.findByProps({ 'data-testid': 'transcript-join-project-btn' });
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

    // Enabled once settled with no memberships
    const settledBtn = pane.findByProps({ 'data-testid': 'transcript-join-project-btn' });
    expect(settledBtn.props.disabled).toBe(false);
  });

  it('(f) video-switch race: deferred INDEX_TRANSCRIPT from video A does not bleed into video B', async () => {
    memberships = new Set(['p1']);
    let resolveIndexA!: (res: { ok: boolean; document: any }) => void;
    indexResponse = new Promise((resolve) => {
      resolveIndexA = resolve;
    });

    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);

    const paneA = getTranscriptPane(renderer);
    const updateBtnA = paneA.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(updateBtnA.props['aria-label']).toBe('更新项目知识');

    // Click "更新项目知识" on Video A while INDEX_TRANSCRIPT remains deferred
    await act(async () => {
      updateBtnA.props.onClick();
    });

    const inFlightBtnA = paneA.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(inFlightBtnA.props['aria-label']).toBe('更新中…');
    expect(getNodeText(inFlightBtnA)).toContain('更新中…');
    expect(inFlightBtnA.props.disabled).toBe(true);

    // Switch current rendered video to B which is also joined
    const mockVideoB: VideoInfo = {
      tid: 'generic',
      vid: 'video-456',
      title: '测试视频 B：云原生架构演进',
      url: 'https://example.com/watch?v=video-456',
      durationMs: 400_000,
    };
    const mockTranscriptB: Transcript = {
      tid: 'generic',
      vid: 'video-456',
      source: 'native',
      lang: 'zh-CN',
      fetchedAt: 2000,
      cues: [{ idx: 0, fromMs: 500, toMs: 2500, content: '视频 B 第一句字幕' }],
    };

    currentVideo = mockVideoB;
    currentTranscript = mockTranscriptB;

    await act(async () => {
      renderer.update(<App />);
    });

    // Immediately assert B transcript-index-btn is normal "更新项目知识", not "更新中…"
    const paneB = getTranscriptPane(renderer);
    const updateBtnB = paneB.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(updateBtnB.props['aria-label']).toBe('更新项目知识');
    expect(getNodeText(updateBtnB)).toContain('更新项目知识');
    expect(updateBtnB.props.disabled).toBe(false);

    // Resolve A success
    await act(async () => {
      resolveIndexA({ ok: true, document: { id: 'doc-1', tid: 'generic', vid: 'video-123' } });
    });

    // Assert B remains normal and never "已更新"
    const settledBtnB = paneB.findByProps({ 'data-testid': 'transcript-index-btn' });
    expect(settledBtnB.props['aria-label']).toBe('更新项目知识');
    expect(getNodeText(settledBtnB)).toContain('更新项目知识');
    expect(settledBtnB.props.disabled).toBe(false);
  });
});
