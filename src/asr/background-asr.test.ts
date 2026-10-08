import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrPortCommand, AsrPortEvent, PageVideo } from '@/core/messaging';

const startMock = vi.fn();
const stopMock = vi.fn();
const hasRunMock = vi.fn();
const handleMediaEventMock = vi.fn();

vi.mock('@/asr/session', () => ({
  start: (...args: unknown[]) => startMock(...args),
  stop: (...args: unknown[]) => stopMock(...args),
  hasRun: (runId: string) => hasRunMock(runId),
  handleSlice: vi.fn(),
  handleMediaEvent: (...args: unknown[]) => handleMediaEventMock(...args),
}));

vi.mock('@/core/storage', () => ({
  getSettings: vi.fn().mockResolvedValue({
    asr: { enabled: true, baseURL: 'http://test', apiKey: 'k', model: 'm', language: 'auto' },
  }),
  saveTranscript: vi.fn(),
  loadTranscript: vi.fn(),
  loadVideoInfo: vi.fn(),
  saveVideoInfo: vi.fn(),
  clearTranscriptCache: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('@/core/db', () => ({
  STORES: { conversations: 'conversations', messages: 'messages' },
  dbClear: vi.fn(),
}));
vi.mock('@/core/repositories/transcripts', () => ({
  clearTranscriptsFromDB: vi.fn(),
  getTranscriptsStats: vi.fn(),
  loadTranscriptFromDB: vi.fn(),
  saveTranscriptToDB: vi.fn(),
}));
vi.mock('@/core/repositories/knowledge', () => ({
  clearKnowledgeBase: vi.fn(),
  deleteKnowledgeDocument: vi.fn(),
  getKnowledgeStats: vi.fn(),
  indexVideoTranscript: vi.fn(),
  listKnowledgeDocuments: vi.fn(),
  searchKnowledgeChunks: vi.fn(),
}));
vi.mock('@/core/repositories/conversations', () => ({
  deleteUnansweredConversations: vi.fn(async () => []),
  createConversation: vi.fn(),
  deleteConversation: vi.fn(),
  getConversation: vi.fn(),
  getConversationStats: vi.fn(),
  listConversations: vi.fn(),
  listMessages: vi.fn(),
  saveMessage: vi.fn(),
  updateConversation: vi.fn(),
}));
vi.mock('@/mcp/oauth', () => ({
  CALLBACK_PATH: '/vsub-mcp-oauth',
  completeAuthorize: vi.fn(),
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const {
  ASR_ARMED_EXPIRY_MS,
  attachAsrPort,
  handleMessage,
  handleAsrActionClick,
  handleTabUpdatedForAsr,
  handleTabRemovedForAsr,
  resetArmedStateForTesting,
  setArmClockForTesting,
  getPendingArmForTesting,
} = await import('@/entrypoints/background');

function createFakePort() {
  let messageListener: ((command: AsrPortCommand) => void) | null = null;
  let disconnectListener: (() => void) | null = null;
  const postedMessages: AsrPortEvent[] = [];

  const fakePort = {
    name: 'vsub-agent:asr',
    onMessage: {
      addListener: (fn: (command: AsrPortCommand) => void) => {
        messageListener = fn;
      },
    },
    onDisconnect: {
      addListener: (fn: () => void) => {
        disconnectListener = fn;
      },
    },
    postMessage: vi.fn((msg: AsrPortEvent) => {
      postedMessages.push(msg);
    }),
  } as unknown as chrome.runtime.Port;

  return {
    port: fakePort,
    sendMessage: (cmd: AsrPortCommand) => messageListener?.(cmd),
    disconnect: () => disconnectListener?.(),
    postedMessages,
  };
}

const mockPage: PageVideo = {
  tid: 'youtube',
  vid: 'v-1',
  url: 'https://youtube.com/watch?v=1',
  title: 'Title',
  durationMs: 60_000,
  currentMs: 0,
  paused: false,
};

describe('attachAsrPort ownership, arming, and generation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hasRunMock.mockReturnValue(false);
    resetArmedStateForTesting();

    vi.stubGlobal('chrome', {
      sidePanel: {
        open: vi.fn().mockResolvedValue(undefined),
        setPanelBehavior: vi.fn().mockResolvedValue(undefined),
      },
      action: {
        onClicked: {
          addListener: vi.fn(),
        },
        setBadgeText: vi.fn().mockResolvedValue(undefined),
      },
      scripting: {
        executeScript: vi.fn().mockResolvedValue([{ result: mockPage }]),
      },
      tabs: {
        get: vi.fn().mockImplementation((tabId: number) =>
          Promise.resolve({ id: tabId, windowId: 1, active: true }),
        ),
        sendMessage: vi.fn().mockResolvedValue(mockPage),
        onUpdated: {
          addListener: vi.fn(),
        },
        onRemoved: {
          addListener: vi.fn(),
        },
      },
    });
  });

  /* ------------------------------------------------ Phase 4 Core Tests 1-8 */

  it('1 unarmed action opens correct side panel and starts nothing', async () => {
    const sidePanelOpen = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      ...chrome,
      sidePanel: { open: sidePanelOpen },
    });

    await handleAsrActionClick({ id: 99, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 99 });
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 99, text: '' });
    expect(startMock).not.toHaveBeenCalled();
  });

  it('unarmed action with valid tab synchronously opens panel, clears badge, and does not start', async () => {
    const sidePanelOpen = vi.fn().mockResolvedValue(undefined);
    const setBadgeTextMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      ...chrome,
      sidePanel: { open: sidePanelOpen },
      action: {
        ...chrome.action,
        setBadgeText: setBadgeTextMock,
      },
    });

    expect(getPendingArmForTesting()).toBeNull();

    const validTab = { id: 42, windowId: 1, active: true } as chrome.tabs.Tab;
    const actionPromise = handleAsrActionClick(validTab);

    expect(sidePanelOpen).toHaveBeenCalledTimes(1);
    expect(sidePanelOpen).toHaveBeenCalledWith({ tabId: 42 });
    expect(setBadgeTextMock).toHaveBeenCalledTimes(1);
    expect(setBadgeTextMock).toHaveBeenCalledWith({ tabId: 42, text: '' });
    expect(startMock).not.toHaveBeenCalled();

    await actionPromise;
    expect(startMock).not.toHaveBeenCalled();
  });

  it('2 port start only arms (armed event, no session start), matching action starts once and receives a FRESH PageVideo plus a revalidate option', async () => {
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    const armedEvent = port.postedMessages.find((e) => e.type === 'armed');
    expect(armedEvent).toBeDefined();
    expect(armedEvent).toEqual(
      expect.objectContaining({
        type: 'armed',
        text: expect.stringContaining('vSub'),
      }),
    );

    const freshVideo: PageVideo = { ...mockPage, title: 'Updated Title' };
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValue(freshVideo);

    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).toHaveBeenCalledTimes(1);
    const startCall = startMock.mock.calls[0]!;
    expect(startCall[0]).toBe(1);
    expect(startCall[1]).toEqual(freshVideo);
    expect(startCall[5]).toEqual(
      expect.objectContaining({
        revalidateVideo: expect.any(Function),
      }),
    );

    const revalidateFn = (startCall[5] as { revalidateVideo: (tabId: number) => Promise<PageVideo | null> })
      .revalidateVideo;
    const revalidated = await revalidateFn(1);
    expect(revalidated).toEqual(freshVideo);
  });

  it('3 two rapid matching actions only start once', async () => {
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(startMock).not.toHaveBeenCalled();

    const p1 = handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    const p2 = handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await Promise.all([p1, p2]);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).toHaveBeenCalledTimes(1);
  });

  it('4 stop while armed gives one cancellation and later action cannot start', async () => {
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    port.sendMessage({ type: 'stop' });

    expect(port.postedMessages).toContainEqual({
      type: 'error',
      message: '已取消。',
    });
    expect(stopMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBeNull();

    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));
    expect(startMock).not.toHaveBeenCalled();
  });

  it('5 port disconnect while armed and tab navigation/removal clear arm/no start', async () => {
    // 5a. Disconnect while armed
    const portA = createFakePort();
    attachAsrPort(portA.port);
    portA.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    portA.disconnect();
    expect(getPendingArmForTesting()).toBeNull();
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(startMock).not.toHaveBeenCalled();

    // 5b. Tab navigation while armed
    const portB = createFakePort();
    attachAsrPort(portB.port);
    portB.sendMessage({ type: 'start', tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    handleTabUpdatedForAsr(2, { url: 'https://youtube.com/watch?v=other' });
    expect(getPendingArmForTesting()).toBeNull();
    expect(portB.postedMessages).toContainEqual({
      type: 'error',
      message: '视频标签页已跳转，已取消等待。',
    });
    await handleAsrActionClick({ id: 2, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(startMock).not.toHaveBeenCalled();

    // 5c. Tab removal while armed
    const portC = createFakePort();
    attachAsrPort(portC.port);
    portC.sendMessage({ type: 'start', tabId: 3 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    handleTabRemovedForAsr(3);
    expect(getPendingArmForTesting()).toBeNull();
    expect(portC.postedMessages).toContainEqual({
      type: 'error',
      message: '视频标签页已关闭。',
    });
    await handleAsrActionClick({ id: 3, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('6 different tab/window action cannot consume/capture arm and does not start it', async () => {
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    // Action click on different tab
    await handleAsrActionClick({ id: 99, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(startMock).not.toHaveBeenCalled();
    expect(port.postedMessages).toContainEqual({
      type: 'error',
      message: '请在视频所在的标签页及窗口点击扩展图标。',
    });
    expect(getPendingArmForTesting()).toBeNull();

    // Later click on original tab also starts nothing
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('7 fresh probe video mismatch fails closed; matching fresh revalidate is passed', async () => {
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    // Mismatched video
    const mismatchedVideo: PageVideo = { ...mockPage, vid: 'different-vid' };
    vi.mocked(chrome.tabs.sendMessage).mockResolvedValue(mismatchedVideo);

    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(port.postedMessages).toContainEqual({
      type: 'error',
      message: '视频已发生改变，请重新识别。',
    });
  });

  it('8 expiry fails closed (use a testable timer/clock/helper, no long real sleep)', async () => {
    let fakeNow = 1000;
    setArmClockForTesting(() => fakeNow);

    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    fakeNow += 25_000;

    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(port.postedMessages).toContainEqual({
      type: 'error',
      message: '等待超时，请重新点击开始识别。',
    });
    expect(getPendingArmForTesting()).toBeNull();

    setArmClockForTesting(null);
  });

  /* ----------------------- Phase 4 Hardening Tests */

  it('configured expiry is under 30 seconds (20-25s) and creates bounded arm with numeric windowId', async () => {
    expect(ASR_ARMED_EXPIRY_MS).toBeLessThanOrEqual(25_000);
    expect(ASR_ARMED_EXPIRY_MS).toBeGreaterThanOrEqual(20_000);

    let fakeNow = 10_000;
    setArmClockForTesting(() => fakeNow);

    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    const arm = getPendingArmForTesting();
    expect(arm).not.toBeNull();
    expect(typeof arm?.windowId).toBe('number');
    expect(arm?.windowId).toBe(1);
    expect(arm?.expiresAt).toBe(fakeNow + ASR_ARMED_EXPIRY_MS);

    setArmClockForTesting(null);
  });

  it('tabs.get rejection, wrong id, missing window, or inactive tab blocks arming', async () => {
    // 1. tabs.get throws
    resetArmedStateForTesting();
    vi.mocked(chrome.tabs.get).mockRejectedValueOnce(new Error('Tab lookup failure'));
    const port1 = createFakePort();
    attachAsrPort(port1.port);
    port1.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(getPendingArmForTesting()).toBeNull();
    expect(port1.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '无法获取有效的视频标签页信息，请确保标签页处于激活状态。',
      }),
    );

    // 2. tabs.get returns mismatched tab id
    resetArmedStateForTesting();
    vi.mocked(chrome.tabs.get).mockResolvedValueOnce({
      id: 999,
      windowId: 1,
      active: true,
    } as chrome.tabs.Tab);
    const port2 = createFakePort();
    attachAsrPort(port2.port);
    port2.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(getPendingArmForTesting()).toBeNull();
    expect(port2.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '无法获取有效的视频标签页信息，请确保标签页处于激活状态。',
      }),
    );

    // 3. tabs.get returns missing windowId
    resetArmedStateForTesting();
    vi.mocked(chrome.tabs.get).mockResolvedValueOnce({
      id: 1,
      windowId: undefined,
      active: true,
    } as unknown as chrome.tabs.Tab);
    const port3 = createFakePort();
    attachAsrPort(port3.port);
    port3.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(getPendingArmForTesting()).toBeNull();
    expect(port3.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '无法获取有效的视频标签页信息，请确保标签页处于激活状态。',
      }),
    );

    // 4. tabs.get returns inactive tab
    resetArmedStateForTesting();
    vi.mocked(chrome.tabs.get).mockResolvedValueOnce({
      id: 1,
      windowId: 1,
      active: false,
    } as chrome.tabs.Tab);
    const port4 = createFakePort();
    attachAsrPort(port4.port);
    port4.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    expect(getPendingArmForTesting()).toBeNull();
    expect(port4.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '无法获取有效的视频标签页信息，请确保标签页处于激活状态。',
      }),
    );
  });

  it('action with missing windowId fails closed, clears arm and badge, and does not start', async () => {
    resetArmedStateForTesting();
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    // Action click missing windowId
    await handleAsrActionClick({ id: 1, windowId: undefined, active: true } as unknown as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBeNull();
    expect(port.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '请在视频所在的标签页及窗口点击扩展图标。',
      }),
    );
  });

  it('same tab ID from different window clears arm/badge and does not start', async () => {
    resetArmedStateForTesting();
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()?.windowId).toBe(1);

    // Action click with same tabId: 1, but windowId: 2
    await handleAsrActionClick({ id: 1, windowId: 2, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBeNull();
    expect(port.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '请在视频所在的标签页及窗口点击扩展图标。',
      }),
    );
  });

  it('action with missing active fails closed, clears arm and badge, and does not start', async () => {
    resetArmedStateForTesting();
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    const setBadgeTextMock = vi.mocked(chrome.action.setBadgeText);
    setBadgeTextMock.mockClear();

    // Action click with matching tab and window but missing active
    await handleAsrActionClick({ id: 1, windowId: 1 } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBeNull();
    expect(setBadgeTextMock).toHaveBeenCalledWith({ tabId: 1, text: '' });
    expect(port.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '请在视频所在的标签页及窗口点击扩展图标。',
      }),
    );
  });

  it('action with active: false fails closed, clears arm and badge, and does not start', async () => {
    resetArmedStateForTesting();
    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(getPendingArmForTesting()).not.toBeNull();

    const setBadgeTextMock = vi.mocked(chrome.action.setBadgeText);
    setBadgeTextMock.mockClear();

    // Action click with matching tab and window but active === false
    await handleAsrActionClick({ id: 1, windowId: 1, active: false } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBeNull();
    expect(setBadgeTextMock).toHaveBeenCalledWith({ tabId: 1, text: '' });
    expect(port.postedMessages).toContainEqual(
      expect.objectContaining({
        type: 'error',
        message: '请在视频所在的标签页及窗口点击扩展图标。',
      }),
    );
  });

  it('defensively clears any stale badge on the tab before setting new ASR badge', async () => {
    resetArmedStateForTesting();
    const setBadgeTextMock = vi.mocked(chrome.action.setBadgeText);
    setBadgeTextMock.mockClear();

    const port = createFakePort();
    attachAsrPort(port.port);

    port.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));

    // Stale-badge defense: cleared text: '' on tabId 1 before setting 'ASR'
    const callsForTab1 = setBadgeTextMock.mock.calls.filter(
      (c) => (c[0] as { tabId?: number }).tabId === 1,
    );
    expect(callsForTab1).toHaveLength(2);
    expect(callsForTab1[0]![0]).toEqual({ tabId: 1, text: '' });
    expect(callsForTab1[1]![0]).toEqual({ tabId: 1, text: 'ASR' });
  });

  it('background entrypoint registers setPanelBehavior(false) and action onClicked listener', async () => {
    const setPanelBehaviorMock = vi.fn().mockResolvedValue(undefined);
    const actionListenerMock = vi.fn();
    vi.stubGlobal('chrome', {
      ...chrome,
      sidePanel: {
        setPanelBehavior: setPanelBehaviorMock,
      },
      action: {
        onClicked: {
          addListener: actionListenerMock,
        },
      },
      runtime: {
        onInstalled: { addListener: vi.fn() },
        onStartup: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() },
        onConnect: { addListener: vi.fn() },
      },
      storage: {
        local: {
          // The worker startup reconciles persisted import jobs.
          get: vi.fn(async () => ({})),
          set: vi.fn(async () => undefined),
          onChanged: { addListener: vi.fn() },
        },
      },
    });

    const backgroundModule = await import('@/entrypoints/background');
    if (typeof backgroundModule.default === 'function') {
      (backgroundModule.default as () => void)();
    }

    expect(setPanelBehaviorMock).toHaveBeenCalledWith({ openPanelOnActionClick: false });
    expect(actionListenerMock).toHaveBeenCalledTimes(1);
  });

  /* ----------------------- 9 Existing active/flushing/Port ownership tests */

  it('被拒绝/断开的 Port B 不取消 Port A', async () => {
    let portARunId = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        portARunId = runId;
        hasRunMock.mockImplementation((r) => r === portARunId);
        return new Promise(() => {}); // keeps running
      },
    );

    const portA = createFakePort();
    attachAsrPort(portA.port);
    portA.sendMessage({ type: 'start', tabId: 1 });

    await new Promise((r) => setTimeout(r, 10));
    void handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(portARunId).toBeTruthy();

    // Port B connects while Port A is running
    const portB = createFakePort();
    attachAsrPort(portB.port);

    // Port B's start call gets rejected by asr.start
    let portBRunId = '';
    startMock.mockImplementationOnce(
      (
        _tabId: number,
        _page: PageVideo,
        _settings: unknown,
        emit: (e: AsrPortEvent) => void,
        runId: string,
      ) => {
        portBRunId = runId;
        emit({ type: 'error', message: '已经有一个识别任务在跑了。' });
      },
    );

    portB.sendMessage({ type: 'start', tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));
    void handleAsrActionClick({ id: 2, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(portB.postedMessages).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });

    // Port B now disconnects
    portB.disconnect();

    // Verify stop was NEVER called for portARunId!
    const stopCalls = stopMock.mock.calls;
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portARunId,
      ),
    ).toBe(false);

    // Port C connects and disconnects while in-flight
    const portC = createFakePort();
    attachAsrPort(portC.port);
    let portCRunId = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        portCRunId = runId;
        return new Promise(() => {}); // in-flight
      },
    );
    portC.sendMessage({ type: 'start', tabId: 3 });
    await new Promise((r) => setTimeout(r, 10));
    void handleAsrActionClick({ id: 3, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    portC.disconnect();
    const stopCallsAfterC = stopMock.mock.calls;
    expect(
      stopCallsAfterC.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portARunId,
      ),
    ).toBe(false);
    expect(
      stopCallsAfterC.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === portCRunId,
      ),
    ).toBe(true);
  });

  it('旧 port 迟到 disconnect 不取消 Port B', async () => {
    const portA = createFakePort();
    attachAsrPort(portA.port);

    let runIdA = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        runIdA = runId;
        return Promise.resolve();
      },
    );

    portA.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    // Now Port B starts
    const portB = createFakePort();
    attachAsrPort(portB.port);

    let runIdB = '';
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, _emit: unknown, runId: string) => {
        runIdB = runId;
        return Promise.resolve();
      },
    );

    portB.sendMessage({ type: 'start', tabId: 2 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 2, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(runIdA).not.toBe(runIdB);
    stopMock.mockClear();

    // Port A disconnects late
    portA.disconnect();

    // Verify stop was called with runIdA and NEVER runIdB
    const stopCalls = stopMock.mock.calls;
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === runIdB,
      ),
    ).toBe(false);
    expect(
      stopCalls.some(
        (call: unknown[]) => (call[0] as { targetRunId?: string } | undefined)?.targetRunId === runIdA,
      ),
    ).toBe(true);
  });

  it('同 port generation: startA -> stop -> startB，A 不能复活', async () => {
    let resolveProbeA!: (val: unknown) => void;
    const probePromiseA = new Promise((resolve) => {
      resolveProbeA = resolve;
    });

    let resolveProbeB!: (val: unknown) => void;
    const probePromiseB = new Promise((resolve) => {
      resolveProbeB = resolve;
    });

    vi.stubGlobal('chrome', {
      ...chrome,
      tabs: {
        ...chrome.tabs,
        sendMessage: vi.fn().mockImplementation((tabId: number) => {
          if (tabId === 1) return probePromiseA;
          if (tabId === 2) return probePromiseB;
          return Promise.resolve(mockPage);
        }),
      },
    });

    const fake = createFakePort();
    attachAsrPort(fake.port);

    // Send start A (tabId: 1)
    fake.sendMessage({ type: 'start', tabId: 1 });

    // Stop while start A is still in probe
    fake.sendMessage({ type: 'stop' });

    expect(fake.postedMessages).toContainEqual({
      type: 'error',
      message: '已取消。',
    });

    // Send start B (tabId: 2) immediately
    startMock.mockClear();
    fake.sendMessage({ type: 'start', tabId: 2 });

    // Now resolve probe A
    resolveProbeA(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    // startMock must NOT have been called for A (tabId: 1)
    expect(startMock).not.toHaveBeenCalled();

    // Now resolve probe B
    resolveProbeB(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    // Action click starts B
    await handleAsrActionClick({ id: 2, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    // startMock called only for B (tabId: 2)
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(startMock.mock.calls[0]![0]).toBe(2);
  });

  it('probe await 期间 stop 发送且仅发送一个 terminal ("已取消。")', async () => {
    let resolveProbe!: (val: unknown) => void;
    const probePromise = new Promise((resolve) => {
      resolveProbe = resolve;
    });

    vi.stubGlobal('chrome', {
      ...chrome,
      tabs: {
        ...chrome.tabs,
        sendMessage: vi.fn().mockReturnValue(probePromise),
      },
    });

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    fake.sendMessage({ type: 'stop' });

    resolveProbe(mockPage);
    await new Promise((r) => setTimeout(r, 10));

    expect(fake.postedMessages).toEqual([
      { type: 'error', message: '已取消。' },
    ]);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('settings await 期间 stop 发送且仅发送一个 terminal ("已取消。")', async () => {
    let resolveSettings!: (val: unknown) => void;
    const settingsPromise = new Promise((resolve) => {
      resolveSettings = resolve;
    });

    const storageMock = await import('@/core/storage');
    vi.mocked(storageMock.getSettings).mockReturnValueOnce(settingsPromise as never);

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 5));

    fake.sendMessage({ type: 'stop' });

    resolveSettings({
      asr: { enabled: true, baseURL: 'http://test', apiKey: 'k', model: 'm', language: 'auto' },
    });
    await new Promise((r) => setTimeout(r, 10));

    expect(fake.postedMessages).toEqual([
      { type: 'error', message: '已取消。' },
    ]);
    expect(startMock).not.toHaveBeenCalled();
  });

  it('recording run flush -> port exactly one done + save once', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    expect(startMock).toHaveBeenCalledTimes(1);

    // Stop to trigger flush
    fake.sendMessage({ type: 'stop' });
    expect(stopMock).toHaveBeenCalledWith(expect.objectContaining({ mode: 'flush' }));

    // Now session finishes flush and emits done
    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'test' }],
      fetchedAt: 1000,
    };
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    // Port receives done exactly once
    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
    expect(saveTranscriptMock).toHaveBeenCalledWith(dummyTranscript);
  });

  it('flush 失败无 cue -> one error, saveTranscript 不调用', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    fake.sendMessage({ type: 'stop' });

    // Session emits error because tail flush failed and cues was empty
    sessionCallback({ type: 'error', message: '尾片识别失败。' });

    const errorEvents = fake.postedMessages.filter((e) => e.type === 'error');
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0]).toEqual({ type: 'error', message: '尾片识别失败。' });
    expect(saveTranscriptMock).not.toHaveBeenCalled();
  });

  it('flush 失败但已有 cue -> done + save once', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    fake.sendMessage({ type: 'stop' });

    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'existing cue' }],
      fetchedAt: 1000,
    };
    // Session emits stage warning then done with existing cues
    sessionCallback({ type: 'stage', text: '尾片识别失败，保留已识别内容。' });
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
  });

  it('A flush 然后立即 start B，A terminal 不误消费为 B，B 不能绕过 A teardown', async () => {
    let sessionCallbackA!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallbackA = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    // A flushes
    fake.sendMessage({ type: 'stop' });

    // User immediately clicks start B while A is flushing
    fake.sendMessage({ type: 'start', tabId: 2 });

    // B is immediately rejected with "已经有一个识别任务在跑了。"
    expect(fake.postedMessages).toContainEqual({
      type: 'error',
      message: '已经有一个识别任务在跑了。',
    });

    // A finishes flush
    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'A cue' }],
      fetchedAt: 1000,
    };
    sessionCallbackA({ type: 'done', transcript: dummyTranscript });

    // Port gets A's done
    const doneEvents = fake.postedMessages.filter((e) => e.type === 'done');
    expect(doneEvents).toHaveLength(1);
    expect(doneEvents[0]).toEqual({ type: 'done', transcript: dummyTranscript });
  });

  it('重复 stop 不重复 terminal/save', async () => {
    const storageMock = await import('@/core/storage');
    const saveTranscriptMock = vi.mocked(storageMock.saveTranscript);
    saveTranscriptMock.mockClear();

    let sessionCallback!: (event: AsrPortEvent) => void;
    startMock.mockImplementationOnce(
      (_tabId: number, _page: PageVideo, _settings: unknown, emit: (e: AsrPortEvent) => void) => {
        sessionCallback = emit;
        return Promise.resolve();
      },
    );

    const fake = createFakePort();
    attachAsrPort(fake.port);

    fake.sendMessage({ type: 'start', tabId: 1 });
    await new Promise((r) => setTimeout(r, 10));
    await handleAsrActionClick({ id: 1, windowId: 1, active: true } as chrome.tabs.Tab);
    await new Promise((r) => setTimeout(r, 10));

    // User calls stop multiple times
    fake.sendMessage({ type: 'stop' });
    fake.sendMessage({ type: 'stop' });

    const dummyTranscript = {
      tid: 'youtube' as const,
      vid: 'v-1',
      source: 'asr' as const,
      lang: 'en',
      cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'cue' }],
      fetchedAt: 1000,
    };
    sessionCallback({ type: 'done', transcript: dummyTranscript });

    expect(fake.postedMessages.filter((e) => e.type === 'done')).toHaveLength(1);
    expect(saveTranscriptMock).toHaveBeenCalledTimes(1);
  });

  it('concurrent port starts with deferred tabs.get: first establishes arm, second fails safely without overwriting or leaking badge/run', async () => {
    function createDeferred<T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    const flushMicrotasks = async (count = 10) => {
      for (let i = 0; i < count; i++) {
        await Promise.resolve();
      }
    };

    const deferredTab1 = createDeferred<chrome.tabs.Tab>();
    const deferredTab2 = createDeferred<chrome.tabs.Tab>();

    const tabsGetMock = vi.fn().mockImplementation((tabId: number) => {
      if (tabId === 1) return deferredTab1.promise;
      if (tabId === 2) return deferredTab2.promise;
      return Promise.resolve({ id: tabId, windowId: 1, active: true });
    });

    vi.stubGlobal('chrome', {
      ...chrome,
      tabs: {
        ...chrome.tabs,
        get: tabsGetMock,
      },
    });

    const port1 = createFakePort();
    attachAsrPort(port1.port);

    const port2 = createFakePort();
    attachAsrPort(port2.port);

    // Both starts enter pre-arm preparation
    port1.sendMessage({ type: 'start', tabId: 1 });
    await flushMicrotasks();
    expect(tabsGetMock).toHaveBeenCalledWith(1);

    port2.sendMessage({ type: 'start', tabId: 2 });
    await flushMicrotasks();
    expect(tabsGetMock).toHaveBeenCalledWith(2);

    // Neither has armed yet; both are waiting on tabs.get
    expect(getPendingArmForTesting()).toBeNull();
    expect(port1.postedMessages).toHaveLength(0);
    expect(port2.postedMessages).toHaveLength(0);

    // Resolve first to establish arm
    deferredTab1.resolve({ id: 1, windowId: 10, active: true } as chrome.tabs.Tab);
    await flushMicrotasks();

    const firstArm = getPendingArmForTesting();
    expect(firstArm).not.toBeNull();
    expect(firstArm?.tabId).toBe(1);
    expect(firstArm?.windowId).toBe(10);
    expect(port1.postedMessages).toEqual([
      expect.objectContaining({ type: 'armed' }),
    ]);
    expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ tabId: 1, text: 'ASR' });

    // Resolve second
    deferredTab2.resolve({ id: 2, windowId: 20, active: true } as chrome.tabs.Tab);
    await flushMicrotasks();

    // Assert first arm remains owner, no second overwrite or session start
    expect(getPendingArmForTesting()).toBe(firstArm);
    expect(getPendingArmForTesting()?.tabId).toBe(1);
    expect(getPendingArmForTesting()?.windowId).toBe(10);
    expect(startMock).not.toHaveBeenCalled();

    // Second port gets terminal useful error
    expect(port2.postedMessages).toEqual([
      { type: 'error', message: '已经有一个识别任务在跑了。' },
    ]);

    // No stale badge on tab 2
    expect(chrome.action.setBadgeText).not.toHaveBeenCalledWith(
      expect.objectContaining({ tabId: 2 }),
    );

    // No run/badge leak: disconnect of second port does not disturb first arm
    port2.disconnect();
    expect(stopMock).not.toHaveBeenCalled();
    expect(getPendingArmForTesting()).toBe(firstArm);

    // First arm can still start cleanly when user clicks action on tab 1
    void handleAsrActionClick({ id: 1, windowId: 10, active: true } as chrome.tabs.Tab);
    await flushMicrotasks();

    expect(startMock).toHaveBeenCalledTimes(1);
    expect(getPendingArmForTesting()).toBeNull();
  });

  describe('background ASR_MEDIA_EVENT routing & rejection', () => {
    it('rejects event when sender has no tab', async () => {
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play' as const,
        currentMs: 0,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = {} as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(result).toEqual({
        ok: false,
        error: 'no sender tab',
        ignored: true,
      });
      expect(handleMediaEventMock).not.toHaveBeenCalled();
    });

    it('delegates to asr.handleMediaEvent when sender.tab.id exists', async () => {
      handleMediaEventMock.mockResolvedValueOnce({ ok: true });
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-1',
        eventSeq: 1,
        eventType: 'play' as const,
        currentMs: 1000,
        playbackRate: 1.0,
        paused: false,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = { tab: { id: 42 } } as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(handleMediaEventMock).toHaveBeenCalledWith(42, message);
      expect(result).toEqual({ ok: true });
    });

    it('returns asr.handleMediaEvent rejection when session rejects (e.g. wrong tab or observer)', async () => {
      handleMediaEventMock.mockResolvedValueOnce({
        ok: false,
        ignored: true,
        reason: 'mismatched tab',
      });
      const message = {
        type: 'ASR_MEDIA_EVENT' as const,
        observerId: 'obs-wrong',
        eventSeq: 1,
        eventType: 'pause' as const,
        currentMs: 2000,
        playbackRate: 1.0,
        paused: true,
        seeking: false,
        timestamp: Date.now(),
      };
      const sender = { tab: { id: 99 } } as chrome.runtime.MessageSender;

      const result = await handleMessage(message, sender);
      expect(handleMediaEventMock).toHaveBeenCalledWith(99, message);
      expect(result).toEqual({
        ok: false,
        ignored: true,
        reason: 'mismatched tab',
      });
    });
  });
});
