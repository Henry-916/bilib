import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings, SettingsPatch } from '@/core/messaging';
import { computeTranscriptFingerprint, type VideoInfo, type Transcript } from '@/core/transcript';

interface FakePort {
  name: string;
  onMessage: { addListener(listener: (event: any) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emit(event: any): void;
}

function makePort(name = 'translate'): FakePort {
  let onMessage: ((event: any) => void) | undefined;
  let onDisconnect: (() => void) | undefined;

  return {
    name,
    onMessage: {
      addListener(listener) {
        onMessage = listener;
      },
    },
    onDisconnect: {
      addListener(listener) {
        onDisconnect = listener;
      },
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(() => onDisconnect?.()),
    emit(event) {
      onMessage?.(event);
    },
  };
}

const downloadedFiles: Array<{ content: string; filename: string; mimeType?: string }> = [];

vi.mock('@/core/export', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/export')>();
  return {
    ...actual,
    downloadFile: vi.fn((content: string, filename: string, mimeType?: string) => {
      downloadedFiles.push({ content, filename, mimeType });
    }),
  };
});

const mockVideo: VideoInfo = {
  tid: 'generic',
  vid: 'video-settings-1',
  url: 'https://example.test/video-1',
  title: '设置测试视频',
  durationMs: 60_000,
  needLoginSubtitle: false,
};

const mockTranscript: Transcript = {
  tid: 'generic',
  vid: 'video-settings-1',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: 1700000000000,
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

describe('App settings live reaction in sidepanel', () => {
  let App: typeof import('./App').App;
  let send: ReturnType<typeof vi.fn>;
  let storageListeners: Set<(changes: Record<string, chrome.storage.StorageChange>) => void>;
  let settings: Settings;
  let currentTranscriptState: Transcript | null = mockTranscript;
  let fetchTranscriptSpy = vi.fn();
  let ports: FakePort[] = [];
  const renderers: ReactTestRenderer[] = [];

  beforeEach(async () => {
    vi.resetModules();
    downloadedFiles.length = 0;
    storageListeners = new Set();
    currentTranscriptState = mockTranscript;
    fetchTranscriptSpy = vi.fn();
    ports = [];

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

    send = vi.fn(async (message: { type: string; [key: string]: any }) => {
      if (message.type === 'GET_SETTINGS') return settings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: mockVideo, transcript: currentTranscriptState, currentMs: 1500 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      return null;
    });

    vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'turn-uuid') });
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
        connect: vi.fn((info?: { name?: string }) => {
          const p = makePort(info?.name);
          ports.push(p);
          return p;
        }),
        openOptionsPage: vi.fn(),
      },
      storage: {
        local: {
          onChanged: {
            addListener: (listener: any) => storageListeners.add(listener),
            removeListener: (listener: any) => storageListeners.delete(listener),
          },
        },
      },
      tabs: {
        query: vi.fn(async () => [{ id: 10 }]),
        onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
        onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
        sendMessage: vi.fn(),
      },
    });

    vi.doMock('./useVideoState', () => ({
      useVideoState: () => ({
        tabId: 10,
        state: {
          video: mockVideo,
          transcript: currentTranscriptState,
          currentMs: 1500,
        },
        loading: false,
        failure: null,
        refresh: vi.fn(),
        fetchTranscript: fetchTranscriptSpy,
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
      for (const renderer of renderers) renderer.unmount();
    });
    renderers.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function emitSettingsStorageChange(patch: SettingsPatch) {
    const updatedSettings = {
      ...settings,
      ...patch,
      asr: { ...settings.asr, ...(patch.asr || {}) },
      chat: { ...settings.chat, ...(patch.chat || {}) },
      subtitle: { ...settings.subtitle, ...(patch.subtitle || {}) },
      export: { ...settings.export, ...(patch.export || {}) },
    };
    settings = updatedSettings as Settings;

    for (const listener of storageListeners) {
      listener({
        settings: {
          newValue: updatedSettings,
          oldValue: {},
        },
      });
    }
  }

  async function mountAppAndSwitchToTranscript(): Promise<ReactTestRenderer> {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Click "字幕" tab button to show TranscriptPane
    const transcriptTabBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label'] === '字幕');
    expect(transcriptTabBtn).toBeDefined();
    await act(async () => {
      transcriptTabBtn?.props.onClick();
      await Promise.resolve();
    });

    return renderer;
  }

  it('subtitle.fontSize sm/base/lg visibly changes source cue sizing immediately without reopening', async () => {
    const renderer = await mountAppAndSwitchToTranscript();

    // 1. Initial fontSize: 'sm'
    let cueButtons = renderer.root.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons.length).toBe(2);
    expect(cueButtons[0]?.props['data-font-size']).toBe('sm');

    // First cue's content container text size
    let textSpan = cueButtons[0]?.findAllByType('span')[1];
    expect(textSpan?.props.className).toContain('text-xs');

    // 2. Change setting to fontSize: 'lg' via storage change
    await act(async () => {
      emitSettingsStorageChange({ subtitle: { ...settings.subtitle, fontSize: 'lg' } });
      await Promise.resolve();
    });

    cueButtons = renderer.root.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons[0]?.props['data-font-size']).toBe('lg');
    textSpan = cueButtons[0]?.findAllByType('span')[1];
    expect(textSpan?.props.className).toContain('text-base');

    // 3. Change setting to fontSize: 'base'
    await act(async () => {
      emitSettingsStorageChange({ subtitle: { ...settings.subtitle, fontSize: 'base' } });
      await Promise.resolve();
    });

    cueButtons = renderer.root.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons[0]?.props['data-font-size']).toBe('base');
    textSpan = cueButtons[0]?.findAllByType('span')[1];
    expect(textSpan?.props.className).toContain('text-sm');
  });

  it('export.defaultFormat updates shortcut export button while preserving full format menu', async () => {
    const renderer = await mountAppAndSwitchToTranscript();

    // 1. Initial defaultFormat is 'markdown'
    let defaultExportBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(defaultExportBtn).toBeDefined();
    expect(defaultExportBtn?.props['aria-label']).toContain('Markdown');

    // Click shortcut export button -> exports Markdown
    await act(async () => {
      defaultExportBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('设置测试视频.md');
    expect(downloadedFiles[0]?.content).toContain('# 设置测试视频');
    expect(downloadedFiles[0]?.content).toContain('第一句字幕内容');

    // 2. Change defaultFormat to 'srt' via storage
    await act(async () => {
      emitSettingsStorageChange({ export: { ...settings.export, defaultFormat: 'srt' } });
      await Promise.resolve();
    });

    defaultExportBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(defaultExportBtn?.props['aria-label']).toContain('SRT');

    // Click shortcut export button -> now exports SRT
    await act(async () => {
      defaultExportBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(2);
    expect(downloadedFiles[1]?.filename).toBe('设置测试视频.srt');
    expect(downloadedFiles[1]?.content).toContain('00:00:01,000 --> 00:00:03,000');

    // 3. Open dropdown menu to verify all formats remain available
    const menuToggleBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label'] === '更多导出格式');
    expect(menuToggleBtn).toBeDefined();
    await act(async () => {
      menuToggleBtn?.props.onClick();
    });

    // Check all format options exist in menu
    const menuButtons = renderer.root
      .findAllByType('button')
      .filter((b) =>
        [
          'SRT 字幕 (.srt)',
          'VTT 字幕 (.vtt)',
          '纯文本 (.txt)',
          'Markdown (.md)',
          'JSON 数据 (.json)',
        ].some((l) => getNodeText(b).includes(l)),
      );
    expect(menuButtons.length).toBe(5);
  });

  it('export.includeTimestamps toggles timestamps in TXT/Markdown without altering SRT timing', async () => {
    const renderer = await mountAppAndSwitchToTranscript();

    // 1. With includeTimestamps: true (default)
    // Export TXT via menu
    const menuToggleBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label'] === '更多导出格式');
    await act(async () => {
      menuToggleBtn?.props.onClick();
    });

    const txtBtn = renderer.root
      .findAllByType('button')
      .find((b) => getNodeText(b).includes('纯文本 (.txt)'));
    await act(async () => {
      txtBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.content).toContain('[00:01] 第一句字幕内容');

    // 2. Change includeTimestamps to false
    await act(async () => {
      emitSettingsStorageChange({
        export: { ...settings.export, includeTimestamps: false, defaultFormat: 'txt' },
      });
      await Promise.resolve();
    });

    // Export TXT via shortcut button
    const defaultExportBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    await act(async () => {
      defaultExportBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(2);
    // TXT output must NOT have timestamps
    expect(downloadedFiles[1]?.content).toBe('第一句字幕内容\n第二句字幕内容');

    // Export Markdown without timestamps via menu
    await act(async () => {
      menuToggleBtn?.props.onClick();
    });
    const mdBtn = renderer.root
      .findAllByType('button')
      .find((b) => getNodeText(b).includes('Markdown (.md)'));
    await act(async () => {
      mdBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(3);
    // Markdown output must NOT have timestamps `**`00:01`**`
    expect(downloadedFiles[2]?.content).toContain('- 第一句字幕内容');
    expect(downloadedFiles[2]?.content).not.toContain('**`00:01`**');

    // Export SRT: must STILL have timestamps
    await act(async () => {
      menuToggleBtn?.props.onClick();
    });
    const srtBtn = renderer.root
      .findAllByType('button')
      .find((b) => getNodeText(b).includes('SRT 字幕 (.srt)'));
    await act(async () => {
      srtBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(4);
    expect(downloadedFiles[3]?.content).toContain('00:00:01,000 --> 00:00:03,000');
  });

  it('subtitle.targetLang drives translation and export in open sidepanel without reload', async () => {
    const renderer = await mountAppAndSwitchToTranscript();

    // 1. Initial targetLang: 'zh-CN'
    let translatedTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTab).toBeDefined();
    expect(translatedTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    // 2. Storage change targetLang to 'en'
    await act(async () => {
      emitSettingsStorageChange({
        subtitle: { ...settings.subtitle, targetLang: 'en' },
      });
      await Promise.resolve();
    });

    translatedTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTab).toBeDefined();
    expect(translatedTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    // Translation task starts via the translated tab
    await act(async () => {
      translatedTab.props.onClick();
    });

    expect(ports.length).toBeGreaterThan(0);
    const port = ports[ports.length - 1]!;
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        targetLang: 'en',
      }),
    );
  });

  it('REAL App regression: source language change with same video/cues/timing produces distinct fingerprint, invalidates prior task and rejects stale cache/task, while identical language reload remains valid', async () => {
    // 1. Same video, same cues, same timing, initial language is 'en'
    currentTranscriptState = {
      ...mockTranscript,
      lang: 'en',
    };

    const expectedFpEn = computeTranscriptFingerprint(mockTranscript.cues, 'en');

    const renderer = await mountAppAndSwitchToTranscript();

    // Verify GET_TRANSLATION was sent with English fingerprint
    const getCallsEn = send.mock.calls.filter(([m]) => m.type === 'GET_TRANSLATION');
    expect(getCallsEn.length).toBeGreaterThan(0);
    expect(getCallsEn[getCallsEn.length - 1]![0].originalFingerprint).toBe(expectedFpEn);

    // Click translated tab in real App to start translation task for English
    const translatedTabEn = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTabEn).toBeDefined();

    await act(async () => {
      translatedTabEn.props.onClick();
    });

    // Task for English connected with expectedFpEn and sourceLang: 'en'
    expect(ports.length).toBeGreaterThan(0);
    const portEn = ports[ports.length - 1]!;
    expect(portEn.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        originalFingerprint: expectedFpEn,
        sourceLang: 'en',
      }),
    );

    // 2. Source language changes to 'es' on the same video, cues, and timing
    const expectedFpEs = computeTranscriptFingerprint(mockTranscript.cues, 'es');
    expect(expectedFpEs).not.toBe(expectedFpEn);

    currentTranscriptState = {
      ...mockTranscript,
      lang: 'es',
    };

    // Trigger state refresh in App
    await act(async () => {
      emitSettingsStorageChange({ subtitle: { ...settings.subtitle } });
      await Promise.resolve();
    });

    // Active prior English task must be aborted
    expect(portEn.postMessage).toHaveBeenCalledWith({ type: 'abort' });

    // Next GET_TRANSLATION must include the distinct Spanish fingerprint
    const getCallsEs = send.mock.calls.filter(([m]) => m.type === 'GET_TRANSLATION');
    expect(getCallsEs[getCallsEs.length - 1]![0].originalFingerprint).toBe(expectedFpEs);

    // Stale delayed response from prior English task arrives -> MUST BE REJECTED
    await act(async () => {
      portEn.emit({
        type: 'done',
        transcript: {
          ...mockTranscript,
          lang: 'zh-CN',
          cues: [{ idx: 0, fromMs: 1000, toMs: 3000, content: 'Stale English Translation' }],
        },
      });
      await Promise.resolve();
    });

    // Cue list in App must NOT display stale translation
    const allRenderedText = JSON.stringify(renderer.toJSON());
    expect(allRenderedText).not.toContain('Stale English Translation');

    // 3. Stale cache response with English fingerprint must also be rejected
    send.mockImplementation(async (msg: { type: string; originalFingerprint?: string }) => {
      if (msg.type === 'GET_TRANSLATION') {
        if (msg.originalFingerprint === expectedFpEn) {
          return {
            ...mockTranscript,
            lang: 'zh-CN',
            cues: [{ idx: 0, fromMs: 1000, toMs: 3000, content: 'Old English Cached Translation' }],
          };
        }
      }
      return null;
    });

    await act(async () => {
      emitSettingsStorageChange({ subtitle: { ...settings.subtitle } });
      await Promise.resolve();
    });

    expect(JSON.stringify(renderer.toJSON())).not.toContain('Old English Cached Translation');

    // 4. Identical language and cue reload remains cache-valid
    const validSpanishTranslation = {
      ...mockTranscript,
      lang: 'zh-CN',
      originalFingerprint: expectedFpEs,
      cues: [
        { idx: 0, fromMs: 1000, toMs: 3000, content: 'Valid Spanish Translation' },
        { idx: 1, fromMs: 4000, toMs: 7000, content: 'Segunda línea traducida' },
      ],
    };

    send.mockImplementation(async (msg: { type: string; [key: string]: any }) => {
      if (msg.type === 'GET_SETTINGS') return settings;
      if (msg.type === 'GET_VIDEO_STATE') {
        return { video: mockVideo, transcript: currentTranscriptState, currentMs: 1500 };
      }
      if (msg.type === 'GET_CONVERSATIONS') return [];
      if (msg.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (msg.type === 'GET_TRANSLATION') {
        if (msg.originalFingerprint === expectedFpEs) {
          return validSpanishTranslation;
        }
      }
      return null;
    });

    // Reload with identical video, language 'es', and identical cues
    const reloadRenderer = await mountAppAndSwitchToTranscript();

    // Cached Spanish translation is loaded and visible in App
    expect(JSON.stringify(reloadRenderer.toJSON())).toContain('Valid Spanish Translation');
  });

  it('preserves live storage changes when deferred initial GET_SETTINGS resolves later (race guard)', async () => {
    let resolveGetSettings!: (settings: Settings) => void;
    const deferredGetSettings = new Promise<Settings>((resolve) => {
      resolveGetSettings = resolve;
    });

    currentTranscriptState = null;
    fetchTranscriptSpy.mockClear();

    send.mockImplementation(async (message: { type: string; [key: string]: any }) => {
      if (message.type === 'GET_SETTINGS') return deferredGetSettings;
      if (message.type === 'GET_VIDEO_STATE') {
        return { video: mockVideo, transcript: currentTranscriptState, currentMs: 1500 };
      }
      if (message.type === 'GET_CONVERSATIONS') return [];
      if (message.type === 'GET_CONVERSATION_MESSAGES') return [];
      if (message.type === 'GET_TRANSLATION') return null;
      return null;
    });

    // 1. Mount App while GET_SETTINGS is still deferred (in flight)
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<App />);
      renderers.push(renderer);
      await Promise.resolve();
    });

    expect(fetchTranscriptSpy).not.toHaveBeenCalled();

    // 2. While GET_SETTINGS is still in-flight, a live storage change is received
    // Emitting ALL settings consumed by App: autoFetchOnLoad, asr.enabled, quickPrompts, chat.saveHistory, subtitle, export
    await act(async () => {
      emitSettingsStorageChange({
        autoFetchOnLoad: true,
        asr: { enabled: true },
        chat: { saveHistory: false },
        quickPrompts: [
          {
            id: 'live-prompt-1',
            name: '提炼核心要点',
            prompt: '请提炼核心要点',
            scope: 'video',
            enabled: true,
            order: 0,
          },
        ],
        subtitle: { targetLang: 'ja', fontSize: 'lg', bilingual: true },
        export: { defaultFormat: 'srt', includeTimestamps: false },
      });
      await Promise.resolve();
    });

    // Verify chat view behaviors immediately active from live storage change:
    // a) auto-fetch triggered
    expect(fetchTranscriptSpy).toHaveBeenCalled();
    // b) ASR "语音识别" item rendered in overflow menu
    const overflowTrigger = renderer.root.findByProps({ 'aria-label': '更多操作' });
    await act(async () => {
      overflowTrigger.props.onClick();
    });
    expect(renderer.root.findAllByType('button').some((b) => getNodeText(b).includes('语音识别'))).toBe(true);
    // c) Quick prompt button "提炼核心要点" rendered in chat pane
    expect(renderer.root.findAllByType('button').some((b) => getNodeText(b) === '提炼核心要点')).toBe(true);

    // Provide transcript for subtitle view inspection
    currentTranscriptState = mockTranscript;

    // Switch to transcript tab
    const transcriptTabBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label'] === '字幕');
    await act(async () => {
      transcriptTabBtn?.props.onClick();
      await Promise.resolve();
    });

    // Verify the live storage change has taken effect immediately
    let cueButtons = renderer.root.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons[0]?.props['data-font-size']).toBe('lg');
    let textSpan = cueButtons[0]?.findAllByType('span')[1];
    expect(textSpan?.props.className).toContain('text-base');

    let defaultExportBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(defaultExportBtn?.props['aria-label']).toContain('SRT');
    expect(getNodeText(defaultExportBtn)).toContain('导出 (SRT)');

    let translatedTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTab).toBeDefined();
    expect(translatedTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    // 3. Now the older initial GET_SETTINGS finally resolves with stale values across ALL consumed settings
    await act(async () => {
      resolveGetSettings({
        ...settings,
        autoFetchOnLoad: false,
        asr: { enabled: false, baseURL: '', apiKey: '', model: '', language: 'auto' },
        chat: { saveHistory: true, autoTitle: true },
        quickPrompts: [],
        subtitle: { targetLang: 'zh-CN', fontSize: 'sm', bilingual: false },
        export: { defaultFormat: 'markdown', includeTimestamps: true },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // 4. Assert UI/hook-visible behavior STILL follows the newer live values across all settings:
    // Subtitle & export:
    cueButtons = renderer.root.findAll((node) => node.props['data-cue-idx'] !== undefined);
    expect(cueButtons[0]?.props['data-font-size']).toBe('lg');
    textSpan = cueButtons[0]?.findAllByType('span')[1];
    expect(textSpan?.props.className).toContain('text-base');

    defaultExportBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label']?.includes('按默认格式导出'));
    expect(defaultExportBtn?.props['aria-label']).toContain('SRT');
    expect(getNodeText(defaultExportBtn)).toContain('导出 (SRT)');

    translatedTab = renderer.root.findByProps({ 'data-testid': 'transcript-view-translated' });
    expect(translatedTab).toBeDefined();
    expect(translatedTab.props.title).toBe('还没翻译 —— 点一下会先用当前模型翻译全部 2 条');

    // Clicking default export button still exports SRT without timestamps
    await act(async () => {
      defaultExportBtn?.props.onClick();
    });
    expect(downloadedFiles).toHaveLength(1);
    expect(downloadedFiles[0]?.filename).toBe('设置测试视频.srt');
    expect(downloadedFiles[0]?.content).toContain('00:00:01,000 --> 00:00:03,000');

    // Switch back to chat tab and assert ASR & quick prompt remain active:
    const chatTabBtn = renderer.root
      .findAllByType('button')
      .find((b) => b.props['aria-label'] === '对话');
    await act(async () => {
      chatTabBtn?.props.onClick();
      await Promise.resolve();
    });

    expect(renderer.root.findAllByType('button').some((b) => getNodeText(b).includes('语音识别'))).toBe(true);
    expect(renderer.root.findAllByType('button').some((b) => getNodeText(b) === '提炼核心要点')).toBe(true);
  });
});
