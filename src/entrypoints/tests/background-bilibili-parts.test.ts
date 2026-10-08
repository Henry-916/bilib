import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouterMessage } from '../background';
import { ERROR_REPLY, send, type BilibiliPartsInfo } from '@/core/messaging';

const mockCapture = vi.fn();
const mockFetchBilibiliPartsInfo = vi.fn();
const mockFetchMeta = vi.fn();
const mockFetchSubtitle = vi.fn();

vi.mock('@/capture', () => ({
  capture: (...args: unknown[]) => mockCapture(...args),
  recordSniffedPayload: vi.fn(),
  clearSniffedPayloads: vi.fn(),
}));

vi.mock('@/capture/adapters/bilibili', () => ({
  fetchBilibiliPartsInfo: (...args: unknown[]) => mockFetchBilibiliPartsInfo(...args),
  fetchMeta: (...args: unknown[]) => mockFetchMeta(...args),
  fetchSubtitle: (...args: unknown[]) => mockFetchSubtitle(...args),
}));

vi.mock('@/core/storage', () => ({
  getSettings: vi.fn(),
  loadTranscript: vi.fn(),
  loadVideoInfo: vi.fn(),
  saveTranscript: vi.fn(),
  saveVideoInfo: vi.fn(),
  clearTranscriptCache: vi.fn(),
  setSettings: vi.fn(),
  updateSettings: vi.fn(),
}));

vi.mock('@/core/db', () => ({
  STORES: { conversations: 'conversations', messages: 'messages' },
  dbClear: vi.fn(),
  dbTransaction: vi.fn(async () => []),
}));

let onMessageListener:
  | ((message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean)
  | null = null;

const sender = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/sidepanel.html',
} as chrome.runtime.MessageSender;

const chromeMock = {
  runtime: {
    id: 'test-extension-id',
    onInstalled: { addListener: vi.fn() },
    onStartup: { addListener: vi.fn() },
    onMessage: {
      addListener: vi.fn(
        (
          listener: (
            message: unknown,
            sender: unknown,
            sendResponse: (res: unknown) => void,
          ) => boolean,
        ) => {
          onMessageListener = listener;
        },
      ),
    },
    onConnect: { addListener: vi.fn() },
    sendMessage: vi.fn(async (msg: unknown) => {
      return new Promise((resolve) => {
        if (!onMessageListener) throw new Error('No onMessage listener registered');
        onMessageListener(msg, sender, (res: unknown) => {
          resolve(res);
        });
      });
    }),
  },
  storage: {
    local: {
      // The worker startup reconciles persisted import jobs.
      get: vi.fn(async () => ({})),
      set: vi.fn(async () => undefined),
      onChanged: { addListener: vi.fn() },
    },
  },
  sidePanel: {
    setPanelBehavior: vi.fn().mockResolvedValue(undefined),
  },
  tabs: {
    onUpdated: { addListener: vi.fn() },
    onRemoved: { addListener: vi.fn() },
  },
  scripting: {
    getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
    unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
    registerContentScripts: vi.fn().mockResolvedValue(undefined),
  },
};

vi.stubGlobal('chrome', chromeMock);
vi.stubGlobal('defineBackground', (entrypoint: () => void) => entrypoint);

const { default: startBackground, handleMessage } = await import('../background');
(startBackground as unknown as () => void)();

describe('P7B GET_BILIBILI_PARTS background handler and messaging bridge', () => {
  const sampleUrl = 'https://www.bilibili.com/video/BV1xx411c7mD';
  const sampleMetadata: BilibiliPartsInfo = {
    bvid: 'BV1xx411c7mD',
    title: '全栈架构课',
    parts: [
      {
        video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
        title: '全栈架构课 - 导读',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
        index: 1,
      },
      {
        video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
        title: '全栈架构课 - 核心原理',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        index: 2,
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('dispatches GET_BILIBILI_PARTS to fetchBilibiliPartsInfo and returns parts metadata', async () => {
    mockFetchBilibiliPartsInfo.mockResolvedValueOnce(sampleMetadata);

    const message: RouterMessage = {
      type: 'GET_BILIBILI_PARTS',
      pageUrl: sampleUrl,
    };

    const res = await handleMessage(message, sender);

    expect(res).toEqual(sampleMetadata);
    expect(mockFetchBilibiliPartsInfo).toHaveBeenCalledTimes(1);
    expect(mockFetchBilibiliPartsInfo).toHaveBeenCalledWith(sampleUrl);

    // Explicitly verify capture / fetchMeta / fetchSubtitle are not used
    expect(mockCapture).not.toHaveBeenCalled();
    expect(mockFetchMeta).not.toHaveBeenCalled();
    expect(mockFetchSubtitle).not.toHaveBeenCalled();
  });

  it('returns null when fetchBilibiliPartsInfo returns null (non-bilibili or missing BV)', async () => {
    mockFetchBilibiliPartsInfo.mockResolvedValueOnce(null);

    const message: RouterMessage = {
      type: 'GET_BILIBILI_PARTS',
      pageUrl: 'https://www.youtube.com/watch?v=123',
    };

    const res = await handleMessage(message, sender);

    expect(res).toBeNull();
    expect(mockFetchBilibiliPartsInfo).toHaveBeenCalledWith('https://www.youtube.com/watch?v=123');
    expect(mockCapture).not.toHaveBeenCalled();
  });

  it('retains thrown errors as plain rejection at the handler level', async () => {
    const apiError = new Error('bilibili api -404: 啥都木有');
    mockFetchBilibiliPartsInfo.mockRejectedValueOnce(apiError);

    const message: RouterMessage = {
      type: 'GET_BILIBILI_PARTS',
      pageUrl: sampleUrl,
    };

    await expect(handleMessage(message, sender)).rejects.toThrow('bilibili api -404: 啥都木有');
    expect(mockCapture).not.toHaveBeenCalled();
    expect(mockFetchMeta).not.toHaveBeenCalled();
    expect(mockFetchSubtitle).not.toHaveBeenCalled();
  });

  it('preserves plain-value request rejection semantics through runtime onMessage and send()', async () => {
    // 1. Success round-trip
    mockFetchBilibiliPartsInfo.mockResolvedValueOnce(sampleMetadata);

    const result = await send({
      type: 'GET_BILIBILI_PARTS',
      pageUrl: sampleUrl,
    });
    expect(result).toEqual(sampleMetadata);

    // 2. Failure round-trip: verify error is serialized as errorReply and rethrown by send()
    const timeoutError = new Error('view 响应头超时（5000ms）');
    mockFetchBilibiliPartsInfo.mockRejectedValueOnce(timeoutError);

    let rawReply: unknown;
    await new Promise<void>((resolve) => {
      if (!onMessageListener) throw new Error('No onMessage listener registered');
      onMessageListener(
        { type: 'GET_BILIBILI_PARTS', pageUrl: sampleUrl },
        sender,
        (res: unknown) => {
          rawReply = res;
          resolve();
        },
      );
    });

    // Verify it was answered via errorReply (not in RESULT_SHAPED_REQUESTS which would give { ok: false, reason: 'network-error' })
    expect(rawReply).toEqual({
      [ERROR_REPLY]: true,
      message: 'view 响应头超时（5000ms）',
    });

    // And verify send() rethrows that message
    mockFetchBilibiliPartsInfo.mockRejectedValueOnce(timeoutError);
    await expect(
      send({
        type: 'GET_BILIBILI_PARTS',
        pageUrl: sampleUrl,
      }),
    ).rejects.toThrow('view 响应头超时（5000ms）');
  });
});
