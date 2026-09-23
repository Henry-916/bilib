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
    if (Array.isArray(node.children) && node.children.length > 0) {
      return node.children.map(getNodeText).join('');
    }
    if (node.props?.children) return getNodeText(node.props.children);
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
  let ports: Array<{
    name: string;
    listeners: Array<(msg: any) => void>;
    disconnectListeners: Array<() => void>;
    postMessage: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    emit: (event: any) => void;
  }> = [];
  let connectMock: ReturnType<typeof vi.fn>;
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    ports = [];
    connectMock = vi.fn((info?: { name?: string }) => {
      const listeners: Array<(msg: any) => void> = [];
      const disconnectListeners: Array<() => void> = [];
      const port = {
        name: info?.name ?? '',
        listeners,
        disconnectListeners,
        onMessage: {
          addListener: vi.fn((cb) => listeners.push(cb)),
          removeListener: vi.fn((cb) => {
            const idx = listeners.indexOf(cb);
            if (idx >= 0) listeners.splice(idx, 1);
          }),
        },
        onDisconnect: {
          addListener: vi.fn((cb) => disconnectListeners.push(cb)),
          removeListener: vi.fn(),
        },
        postMessage: vi.fn(),
        disconnect: vi.fn(() => {
          disconnectListeners.forEach((cb) => cb());
        }),
        emit(event: any) {
          listeners.forEach((cb) => cb(event));
        },
      };
      ports.push(port);
      return port as any;
    });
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
        connect: connectMock,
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

  it('Group 5: renders no standalone AI 翻译 button and displays original/translated/bilingual view controls with untranslated styling and titles', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);
    const pane = getTranscriptPane(renderer);

    // 1. Verify NO standalone AI 翻译 button anywhere
    const aiTranslateBtns = pane
      .findAllByType('button')
      .filter((b) => getNodeText(b).trim() === 'AI 翻译');
    expect(aiTranslateBtns.length).toBe(0);

    // 2. Verify all three view tabs are present with exact testids and container has role="tablist"
    const tablist = pane.findByProps({ role: 'tablist' });
    expect(tablist).toBeDefined();
    expect(tablist.props['aria-label']).toBe('字幕视图');

    const originalTab = tablist.findByProps({ 'data-testid': 'transcript-view-original' });
    const translatedTab = tablist.findByProps({ 'data-testid': 'transcript-view-translated' });
    const bilingualTab = tablist.findByProps({ 'data-testid': 'transcript-view-bilingual' });

    expect(originalTab).toBeDefined();
    expect(translatedTab).toBeDefined();
    expect(bilingualTab).toBeDefined();

    expect(getNodeText(originalTab).trim()).toBe('原文');
    expect(getNodeText(translatedTab).trim()).toBe('译文');
    expect(getNodeText(bilingualTab).trim()).toBe('双语');

    // 3. Default viewMode is 'original'
    expect(originalTab.props['aria-selected']).toBe(true);
    expect(translatedTab.props['aria-selected']).toBe(false);
    expect(bilingualTab.props['aria-selected']).toBe(false);

    // 4. Untranslated noncurrent tabs use fg-subtle, inset copper underline, and exact title
    expect(translatedTab.props.className).toContain('text-fg-subtle');
    expect(translatedTab.props.style?.boxShadow).toContain('inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / .22)');
    expect(translatedTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    expect(bilingualTab.props.className).toContain('text-fg-subtle');
    expect(bilingualTab.props.style?.boxShadow).toContain('inset 0 -1px 0 0 rgb(var(--vsub-accent-rgb) / .22)');
    expect(bilingualTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    // 5. Follow playback switch is present with role="switch"
    const followSwitch = pane.findByProps({ role: 'switch' });
    expect(followSwitch).toBeDefined();
    expect(followSwitch.props.checked).toBe(true);

    // 6. Bottom band contains language label on left and export affordance on right
    const bottomBand = pane.findByProps({ 'data-testid': 'transcript-bottom-band' });
    expect(bottomBand).toBeDefined();
    const bottomLabel = bottomBand.findByProps({ 'data-testid': 'transcript-bottom-label' });
    expect(bottomLabel).toBeDefined();
    expect(getNodeText(bottomLabel).trim()).toBe('SOURCE · 中文');

    const exportBtn = bottomBand
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(exportBtn).toBeDefined();
    expect(getNodeText(exportBtn)).toContain('导出 (MD)');

    // 7. Top toolbar does NOT contain export affordance
    const toolbar = tablist.parent?.parent;
    expect(toolbar).toBeDefined();
    const toolbarExportBtn = toolbar
      ?.findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(toolbarExportBtn).toBeUndefined();
  });

  it('Group 5: untranslated bilingual click starts task, hides tabs, shows transcript-translating/progress/cancel, and cancel resets to original', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);
    let pane = getTranscriptPane(renderer);

    const bilingualTab = pane.findByProps({ 'data-testid': 'transcript-view-bilingual' });

    // Click untranslated bilingual tab to start translation
    await act(async () => {
      bilingualTab.props.onClick();
    });

    // 1. Verify translation task was started via connect
    expect(connectMock).toHaveBeenCalledWith({ name: 'vsub-agent:translate' });
    const translatePorts = ports.filter((p) => p.name === 'vsub-agent:translate');
    expect(translatePorts.length).toBe(1);
    const activePort = translatePorts[0]!;

    pane = getTranscriptPane(renderer);

    // 2. Verify translated and bilingual tabs are hidden, original tab remains
    expect(pane.findByProps({ 'data-testid': 'transcript-view-original' })).toBeDefined();
    expect(pane.findAllByProps({ 'data-testid': 'transcript-view-translated' }).length).toBe(0);
    expect(pane.findAllByProps({ 'data-testid': 'transcript-view-bilingual' }).length).toBe(0);

    // 3. Verify transcript-translating host appears with requested label "双语" and count 0/2
    const translatingEl = pane.findByProps({ 'data-testid': 'transcript-translating' });
    expect(translatingEl).toBeDefined();
    expect(getNodeText(translatingEl)).toContain('双语');
    expect(getNodeText(translatingEl)).toContain('0/2');

    // 4. Verify transcript-translate-progress bar appears
    const progressEl = pane.findByProps({ 'data-testid': 'transcript-translate-progress' });
    expect(progressEl).toBeDefined();
    expect(progressEl.props.style?.backgroundColor).toBe('rgb(var(--vsub-accent-rgb) / 0.14)');

    // 5. Verify cancel button testid is present
    const cancelBtn = pane.findByProps({ 'data-testid': 'transcript-translate-cancel' });
    expect(cancelBtn).toBeDefined();

    // 6. Emit progress event and verify update
    await act(async () => {
      activePort.emit({ type: 'progress', done: 1, total: 2 });
    });
    pane = getTranscriptPane(renderer);
    const updatedTranslatingEl = pane.findByProps({ 'data-testid': 'transcript-translating' });
    expect(getNodeText(updatedTranslatingEl)).toContain('1/2');

    // 7. Click cancel button
    await act(async () => {
      cancelBtn.props.onClick();
    });

    pane = getTranscriptPane(renderer);

    // 8. Verify translating status and progress bar are removed
    expect(pane.findAllByProps({ 'data-testid': 'transcript-translating' }).length).toBe(0);
    expect(pane.findAllByProps({ 'data-testid': 'transcript-translate-progress' }).length).toBe(0);

    // 9. Verify tabs are restored, and original tab is active
    const restoredOriginal = pane.findByProps({ 'data-testid': 'transcript-view-original' });
    const restoredTranslated = pane.findByProps({ 'data-testid': 'transcript-view-translated' });
    const restoredBilingual = pane.findByProps({ 'data-testid': 'transcript-view-bilingual' });

    expect(restoredOriginal.props['aria-selected']).toBe(true);
    expect(restoredTranslated.props['aria-selected']).toBe(false);
    expect(restoredBilingual.props['aria-selected']).toBe(false);
  });

  it('Group 5: untranslated "译文" click starts task and displays requested label "译文" in translating state', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);
    let pane = getTranscriptPane(renderer);

    const translatedTab = pane.findByProps({ 'data-testid': 'transcript-view-translated' });

    await act(async () => {
      translatedTab.props.onClick();
    });

    expect(connectMock).toHaveBeenCalledWith({ name: 'vsub-agent:translate' });
    pane = getTranscriptPane(renderer);

    const translatingEl = pane.findByProps({ 'data-testid': 'transcript-translating' });
    expect(getNodeText(translatingEl)).toContain('译文');
  });

  it('Group 5: completing translation automatically switches to requested view, and subsequent view switches do NOT retranslate', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);
    let pane = getTranscriptPane(renderer);

    const getTranslateCalls = () =>
      connectMock.mock.calls.filter(([arg]) => arg?.name === 'vsub-agent:translate');

    // Start bilingual translation
    await act(async () => {
      pane.findByProps({ 'data-testid': 'transcript-view-bilingual' }).props.onClick();
    });

    expect(getTranslateCalls().length).toBe(1);
    const translatePorts = ports.filter((p) => p.name === 'vsub-agent:translate');
    const activePort = translatePorts[translatePorts.length - 1]!;

    // Complete translation via done event
    const translatedTranscript: Transcript = {
      tid: 'generic',
      vid: 'video-123',
      source: 'native',
      lang: 'zh-CN',
      fetchedAt: 2000,
      cues: [
        { idx: 0, fromMs: 1000, toMs: 3000, content: 'Translated cue 1' },
        { idx: 1, fromMs: 4000, toMs: 7000, content: 'Translated cue 2' },
      ],
    };

    await act(async () => {
      activePort.emit({ type: 'done', transcript: translatedTranscript });
    });

    pane = getTranscriptPane(renderer);

    // 1. Translating indicators are gone
    expect(pane.findAllByProps({ 'data-testid': 'transcript-translating' }).length).toBe(0);
    expect(pane.findAllByProps({ 'data-testid': 'transcript-translate-progress' }).length).toBe(0);

    // 2. View automatically switched to bilingual
    const bilingualTab = pane.findByProps({ 'data-testid': 'transcript-view-bilingual' });
    expect(bilingualTab.props['aria-selected']).toBe(true);

    // 3. Untranslated styling and title are removed
    expect(bilingualTab.props.title).toBeUndefined();
    const translatedTab = pane.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTab.props.title).toBeUndefined();

    // 4. Bilingual cues render both source and translated text with row-in class
    const cueButtons = pane.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons.length).toBe(2);
    expect(getNodeText(cueButtons[0])).toContain('第一句字幕内容');
    expect(getNodeText(cueButtons[0])).toContain('Translated cue 1');

    const rowInNodes = pane.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('row-in'));
    expect(rowInNodes.length).toBeGreaterThan(0);

    // 5. Switch to "原文" view: must NOT start translate again
    const originalTab = pane.findByProps({ 'data-testid': 'transcript-view-original' });
    await act(async () => {
      originalTab.props.onClick();
    });
    expect(getTranslateCalls().length).toBe(1);

    pane = getTranscriptPane(renderer);
    expect(pane.findByProps({ 'data-testid': 'transcript-view-original' }).props['aria-selected']).toBe(true);
    // Only source text displayed
    const originalCueButtons = pane.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(getNodeText(originalCueButtons[0])).toContain('第一句字幕内容');
    expect(getNodeText(originalCueButtons[0])).not.toContain('Translated cue 1');

    // 6. Switch to "译文" view: must NOT start translate again
    await act(async () => {
      pane.findByProps({ 'data-testid': 'transcript-view-translated' }).props.onClick();
    });
    expect(getTranslateCalls().length).toBe(1);

    pane = getTranscriptPane(renderer);
    expect(pane.findByProps({ 'data-testid': 'transcript-view-translated' }).props['aria-selected']).toBe(true);
    // Translated text displayed
    const translatedCueButtons = pane.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(getNodeText(translatedCueButtons[0])).toContain('Translated cue 1');

    // 7. Switch back to "双语" view: must NOT start translate again
    await act(async () => {
      pane.findByProps({ 'data-testid': 'transcript-view-bilingual' }).props.onClick();
    });
    expect(getTranslateCalls().length).toBe(1);
    pane = getTranscriptPane(renderer);
    expect(pane.findByProps({ 'data-testid': 'transcript-view-bilingual' }).props['aria-selected']).toBe(true);
  });

  it('Group 5: presentation detail — search prefix ✦, 52px mono timestamp, active cue ✦ marker with bg-cue', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
    });

    await switchToTranscriptTab(renderer);
    const pane = getTranscriptPane(renderer);

    // 1. Search box prefix ✦
    const searchInput = pane.findByProps({ placeholder: '在字幕中搜索关键词…' });
    expect(searchInput).toBeDefined();
    expect(getNodeText(searchInput.parent)).toContain('✦');

    // 2. Cue rows timestamp styling
    const cueButtons = pane.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons.length).toBe(2);

    // First cue is active because currentMs: 1500 (fromMs: 1000, toMs: 3000)
    const activeCue = cueButtons[0]!;
    expect(activeCue.props.className).toContain('bg-cue');
    expect(activeCue.props.className).toContain('border-cue');
    expect(activeCue.props.style?.boxShadow).toBe('inset 2px 0 0 0 var(--vsub-cue-bar)');

    const activeTimestampSpan = activeCue.findAllByType('span')[0]!;
    expect(activeTimestampSpan.props.className).toContain('w-[52px]');
    expect(activeTimestampSpan.props.className).toContain('font-mono');
    expect(activeTimestampSpan.props.className).toContain('text-[9.5px]');
    expect(getNodeText(activeTimestampSpan)).toContain('✦');

    // Second cue is inactive
    const inactiveCue = cueButtons[1]!;
    expect(inactiveCue.props.className).not.toContain('bg-cue');
    expect(inactiveCue.props.style?.boxShadow).toBeUndefined();
    const inactiveTimestampSpan = inactiveCue.findAllByType('span')[0]!;
    expect(inactiveTimestampSpan.props.className).toContain('text-fg-faint');
    expect(getNodeText(inactiveTimestampSpan)).not.toContain('✦');
  });

});
