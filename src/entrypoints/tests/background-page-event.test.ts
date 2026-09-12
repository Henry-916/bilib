import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouterMessage } from '../background';

const recordSniffedPayloadMock = vi.fn();
const clearSniffedPayloadsMock = vi.fn();

vi.mock('@/capture', () => ({
  capture: vi.fn(),
  recordSniffedPayload: (...args: unknown[]) => recordSniffedPayloadMock(...args),
  clearSniffedPayloads: (...args: unknown[]) => clearSniffedPayloadsMock(...args),
}));

vi.mock('@/core/storage', () => ({
  getSettings: vi.fn().mockResolvedValue({ extraSites: ['custom.example.com'] }),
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
}));

vi.stubGlobal('defineBackground', (entrypoint: unknown) => entrypoint);

const { handleMessage, registerInjectedScript } = await import('../background');

describe('Background PAGE_EVENT Handling & Validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-extension-id',
      },
      scripting: {
        getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
        unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
        registerContentScripts: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  const validPayload = {
    kind: 'subtitle-payload' as const,
    url: 'https://example.com/subs.vtt',
    body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello',
    lang: 'en',
    vid: 'v123',
  };

  const validSender = {
    id: 'test-extension-id',
    url: 'https://example.com/watch?v=v123',
    frameId: 0,
    documentId: 'doc-123',
    tab: {
      id: 42,
      url: 'https://example.com/watch?v=v123',
    },
  } as unknown as chrome.runtime.MessageSender;

  it('accepts valid PAGE_EVENT and attributes strictly from sender MessageSender', async () => {
    recordSniffedPayloadMock.mockResolvedValueOnce({ ok: true });

    const message: RouterMessage = {
      type: 'PAGE_EVENT',
      payload: {
        ...validPayload,
        // Caller tries to inject a spoofed tabId or frameId in payload
        tabId: 999,
        frameId: 888,
      } as unknown as typeof validPayload,
    };

    const res = await handleMessage(message, validSender);
    expect(res).toEqual({ ok: true });

    // Verify recordSniffedPayload called with sender attribution, NOT payload fields
    expect(recordSniffedPayloadMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: 'https://example.com/subs.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello',
      }),
      expect.objectContaining({
        tabId: 42, // from validSender.tab.id, NOT 999
        frameId: 0, // from validSender.frameId, NOT 888
        documentId: 'doc-123',
        frameUrl: 'https://example.com/watch?v=v123',
        topUrl: 'https://example.com/watch?v=v123',
      }),
    );
  });

  it('rejects message when sender.id does not match extension runtime id', async () => {
    const foreignSender = {
      ...validSender,
      id: 'attacker-extension-id',
    } as chrome.runtime.MessageSender;

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, foreignSender);
    expect(res).toEqual({
      ok: false,
      ignored: true,
      error: 'unauthorized sender id',
    });
    expect(recordSniffedPayloadMock).not.toHaveBeenCalled();
  });

  it('rejects message when sender has no tab (e.g. extension page)', async () => {
    const noTabSender = {
      id: 'test-extension-id',
      url: 'chrome-extension://test-extension-id/popup.html',
      frameId: 0,
      tab: undefined,
    } as unknown as chrome.runtime.MessageSender;

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, noTabSender);
    expect(res).toEqual({
      ok: false,
      ignored: true,
      error: 'no sender tab',
    });
    expect(recordSniffedPayloadMock).not.toHaveBeenCalled();
  });

  it('rejects message when sender.frameId is negative or invalid', async () => {
    const badFrameSender = {
      ...validSender,
      frameId: -1,
    } as unknown as chrome.runtime.MessageSender;

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, badFrameSender);
    expect(res).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid sender frameId',
    });
    expect(recordSniffedPayloadMock).not.toHaveBeenCalled();
  });

  it('rejects message when sender.url is not a valid web URL (http/https)', async () => {
    const badUrlSender = {
      ...validSender,
      url: 'data:text/html,<html>',
    } as unknown as chrome.runtime.MessageSender;

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, badUrlSender);
    expect(res).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid sender url protocol',
    });
    expect(recordSniffedPayloadMock).not.toHaveBeenCalled();
  });

  it('rejects message when sender.tab.url is invalid/non-http(s) and does NOT silently fall back to sender.url', async () => {
    const badTabUrlSender = {
      ...validSender,
      url: 'https://example.com/frame',
      tab: {
        id: 42,
        url: 'chrome://extensions/', // invalid non-http protocol
      },
    } as unknown as chrome.runtime.MessageSender;

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, badTabUrlSender);
    expect(res).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid sender tab url protocol',
    });
    // Must NOT have called recordSniffedPayload with sender.url fallback
    expect(recordSniffedPayloadMock).not.toHaveBeenCalled();
  });

  it('rejects message when payload is an array or has malformed/oversize lang or vid', async () => {
    // Array payload
    const arrayRes = await handleMessage(
      { type: 'PAGE_EVENT', payload: [validPayload] as unknown as typeof validPayload },
      validSender,
    );
    expect(arrayRes).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid payload kind or object',
    });

    // Oversize lang
    const badLangRes = await handleMessage(
      {
        type: 'PAGE_EVENT',
        payload: { ...validPayload, lang: 'l'.repeat(65) },
      },
      validSender,
    );
    expect(badLangRes).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid lang',
    });

    // Non-string vid
    const badVidRes = await handleMessage(
      {
        type: 'PAGE_EVENT',
        payload: { ...validPayload, vid: 12345 as unknown as string },
      },
      validSender,
    );
    expect(badVidRes).toEqual({
      ok: false,
      ignored: true,
      error: 'invalid vid',
    });
  });

  it('returns structured error when cache storage fails rather than throwing network error', async () => {
    recordSniffedPayloadMock.mockResolvedValueOnce({
      ok: false,
      error: 'Session storage quota exceeded',
    });

    const res = await handleMessage({ type: 'PAGE_EVENT', payload: validPayload }, validSender);
    expect(res).toEqual({
      ok: false,
      error: 'Session storage quota exceeded',
    });
  });

  it('registerInjectedScript registers hook, relay (allFrames true, document_start), and control (allFrames false, document_idle)', async () => {
    const registered: chrome.scripting.RegisteredContentScript[] = [];
    vi.stubGlobal('chrome', {
      runtime: { id: 'test-extension-id' },
      scripting: {
        getRegisteredContentScripts: vi.fn().mockResolvedValue([]),
        unregisterContentScripts: vi.fn().mockResolvedValue(undefined),
        registerContentScripts: vi.fn().mockImplementation((scripts: chrome.scripting.RegisteredContentScript[]) => {
          registered.push(...scripts);
          return Promise.resolve();
        }),
      },
    });

    await registerInjectedScript();

    // 1. Hook
    const hook = registered.find((s) => s.id === 'vsub-injected');
    expect(hook).toBeDefined();
    expect(hook?.world).toBe('MAIN');
    expect(hook?.allFrames).toBe(true);
    expect(hook?.runAt).toBe('document_start');

    // 2. Extra Relay: allFrames true, document_start
    const relay = registered.find((s) => s.id === 'vsub-relay-extra');
    expect(relay).toBeDefined();
    expect(relay?.js).toContain('content-scripts/relay.js');
    expect(relay?.allFrames).toBe(true);
    expect(relay?.runAt).toBe('document_start');

    // 3. Extra Control: allFrames false, document_idle
    const control = registered.find((s) => s.id === 'vsub-content-extra');
    expect(control).toBeDefined();
    expect(control?.js).toContain('content-scripts/content.js');
    expect(control?.allFrames).toBe(false);
    expect(control?.runAt).toBe('document_idle');
  });
});
