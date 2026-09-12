import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('defineContentScript', (entrypoint: unknown) => entrypoint);

const {
  isValidRelayMessage,
  sanitizeSubtitlePayload,
  relayMessageListener,
  MAX_PAYLOAD_BODY_LENGTH,
  MAX_PAYLOAD_URL_LENGTH,
  MAX_LANG_LENGTH,
  MAX_VID_LENGTH,
} = await import('../relay.content');

import { PAGE_MESSAGE } from '@/core/messaging';

describe('Relay Content Script', () => {
  const mockWindow = {
    location: {
      origin: 'https://example.com',
      href: 'https://example.com/watch?v=1',
    },
  } as unknown as Window;

  it('accepts valid same-frame same-origin message with correct marker', () => {
    const event = {
      source: mockWindow,
      origin: 'https://example.com',
      data: {
        source: PAGE_MESSAGE,
        payload: {
          kind: 'subtitle-payload',
          url: 'https://example.com/subs.vtt',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello',
        },
      },
    } as unknown as MessageEvent;

    expect(isValidRelayMessage(event, mockWindow)).toBe(true);
  });

  it('rejects foreign window source', () => {
    const foreignWindow = {
      location: { origin: 'https://example.com' },
    } as unknown as Window;

    const event = {
      source: foreignWindow,
      origin: 'https://example.com',
      data: { source: PAGE_MESSAGE, payload: { kind: 'subtitle-payload' } },
    } as unknown as MessageEvent;

    expect(isValidRelayMessage(event, mockWindow)).toBe(false);
  });

  it('rejects foreign origin', () => {
    const event = {
      source: mockWindow,
      origin: 'https://attacker.com',
      data: { source: PAGE_MESSAGE, payload: { kind: 'subtitle-payload' } },
    } as unknown as MessageEvent;

    expect(isValidRelayMessage(event, mockWindow)).toBe(false);
  });

  it('handles sandboxed opaque origin ("null") explicitly', () => {
    const opaqueWindow = {
      location: {
        origin: 'null',
        href: 'about:blank',
      },
    } as unknown as Window;

    // Same opaque origin event matches
    const validOpaqueEvent = {
      source: opaqueWindow,
      origin: 'null',
      data: { source: PAGE_MESSAGE, payload: { kind: 'subtitle-payload' } },
    } as unknown as MessageEvent;
    expect(isValidRelayMessage(validOpaqueEvent, opaqueWindow)).toBe(true);

    // Mismatched origin rejected on opaque window
    const invalidOpaqueEvent = {
      source: opaqueWindow,
      origin: 'https://attacker.com',
      data: { source: PAGE_MESSAGE, payload: { kind: 'subtitle-payload' } },
    } as unknown as MessageEvent;
    expect(isValidRelayMessage(invalidOpaqueEvent, opaqueWindow)).toBe(false);
  });

  it('rejects wrong marker or missing payload in data', () => {
    // Missing marker
    expect(
      isValidRelayMessage(
        {
          source: mockWindow,
          origin: 'https://example.com',
          data: { source: 'other-extension', payload: { kind: 'subtitle-payload' } },
        } as unknown as MessageEvent,
        mockWindow,
      ),
    ).toBe(false);

    // Missing data or payload
    expect(
      isValidRelayMessage(
        {
          source: mockWindow,
          origin: 'https://example.com',
          data: null,
        } as unknown as MessageEvent,
        mockWindow,
      ),
    ).toBe(false);
  });

  describe('sanitizeSubtitlePayload', () => {
    it('sanitizes valid payload into fresh object with strictly known fields', () => {
      const rawWithSpoofedAttribution = {
        kind: 'subtitle-payload',
        url: '/captions.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub text',
        lang: 'en-US',
        vid: 'video-123',
        // Injected fields that must NOT leak into the sanitized object
        tabId: 999,
        frameId: 888,
        topUrl: 'https://spoofed.com',
        admin: true,
      };

      const sanitized = sanitizeSubtitlePayload(
        rawWithSpoofedAttribution,
        'https://example.com/watch?v=1',
      );
      expect(sanitized).not.toBeNull();
      expect(sanitized).toEqual({
        kind: 'subtitle-payload',
        url: 'https://example.com/captions.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub text',
        lang: 'en-US',
        vid: 'video-123',
      });

      // Assert spoofed attribution properties are stripped
      expect((sanitized as Record<string, unknown>).tabId).toBeUndefined();
      expect((sanitized as Record<string, unknown>).frameId).toBeUndefined();
      expect((sanitized as Record<string, unknown>).topUrl).toBeUndefined();
    });

    it('rejects invalid or non-http(s) URLs', () => {
      // javascript: URL
      expect(
        sanitizeSubtitlePayload({
          kind: 'subtitle-payload',
          url: 'javascript:alert(1)',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nText',
        }),
      ).toBeNull();

      // data: URL
      expect(
        sanitizeSubtitlePayload({
          kind: 'subtitle-payload',
          url: 'data:text/vtt,WEBVTT',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nText',
        }),
      ).toBeNull();

      // Oversized URL
      expect(
        sanitizeSubtitlePayload({
          kind: 'subtitle-payload',
          url: 'https://example.com/' + 'a'.repeat(MAX_PAYLOAD_URL_LENGTH + 10),
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nText',
        }),
      ).toBeNull();
    });

    it('rejects too short or oversized body', () => {
      // Too short (< 16 chars)
      expect(
        sanitizeSubtitlePayload({
          kind: 'subtitle-payload',
          url: 'https://example.com/sub.vtt',
          body: 'short',
        }),
      ).toBeNull();

      // Oversized body (> 1 MB)
      expect(
        sanitizeSubtitlePayload({
          kind: 'subtitle-payload',
          url: 'https://example.com/sub.vtt',
          body: 'A'.repeat(MAX_PAYLOAD_BODY_LENGTH + 10),
        }),
      ).toBeNull();
    });

    it('rejects wrong kind or non-object payloads', () => {
      expect(sanitizeSubtitlePayload(null)).toBeNull();
      expect(sanitizeSubtitlePayload('string-payload')).toBeNull();
      expect(sanitizeSubtitlePayload([1, 2, 3])).toBeNull();
      expect(
        sanitizeSubtitlePayload({
          kind: 'other-kind',
          url: 'https://example.com/sub.vtt',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nText',
        }),
      ).toBeNull();
    });

    it('rejects arrays at every runtime object boundary', () => {
      // Array as event.data
      expect(
        isValidRelayMessage(
          {
            source: mockWindow,
            origin: 'https://example.com',
            data: [{ source: PAGE_MESSAGE, payload: {} }],
          } as unknown as MessageEvent,
          mockWindow,
        ),
      ).toBe(false);

      // Array as data.payload
      expect(
        isValidRelayMessage(
          {
            source: mockWindow,
            origin: 'https://example.com',
            data: { source: PAGE_MESSAGE, payload: ['array', 'payload'] },
          } as unknown as MessageEvent,
          mockWindow,
        ),
      ).toBe(false);

      // Array as rawPayload
      expect(sanitizeSubtitlePayload([{ kind: 'subtitle-payload' }])).toBeNull();
    });

    it('rejects wrong type or over-limit optional lang and vid rather than silently dropping', () => {
      const validBase = {
        kind: 'subtitle-payload',
        url: 'https://example.com/subs.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSub text',
      };

      // Non-string lang (e.g. number)
      expect(
        sanitizeSubtitlePayload({
          ...validBase,
          lang: 12345,
        }),
      ).toBeNull();

      // Oversized lang (> 64 chars)
      expect(
        sanitizeSubtitlePayload({
          ...validBase,
          lang: 'l'.repeat(MAX_LANG_LENGTH + 1),
        }),
      ).toBeNull();

      // Non-string vid (e.g. boolean)
      expect(
        sanitizeSubtitlePayload({
          ...validBase,
          vid: true,
        }),
      ).toBeNull();

      // Oversized vid (> 128 chars)
      expect(
        sanitizeSubtitlePayload({
          ...validBase,
          vid: 'v'.repeat(MAX_VID_LENGTH + 1),
        }),
      ).toBeNull();

      // Blank string omitted cleanly
      const blankOmitted = sanitizeSubtitlePayload({
        ...validBase,
        lang: '   ',
        vid: '',
      });
      expect(blankOmitted).not.toBeNull();
      expect(blankOmitted?.lang).toBeUndefined();
      expect(blankOmitted?.vid).toBeUndefined();
    });
  });

  describe('relayMessageListener invocation & forwarding', () => {
    it('forwards valid event via chrome.runtime.sendMessage and ignores invalid events', () => {
      const sentMessages: unknown[] = [];
      vi.stubGlobal('chrome', {
        runtime: {
          sendMessage: vi.fn().mockImplementation((msg: unknown) => {
            sentMessages.push(msg);
            return Promise.resolve({ ok: true });
          }),
        },
      });

      // Stub window.location
      vi.stubGlobal('window', {
        location: {
          origin: 'https://example.com',
          href: 'https://example.com/watch?v=1',
        },
      });

      // 1. Dispatch valid same-frame message
      const validEvent = {
        source: window,
        origin: 'https://example.com',
        data: {
          source: PAGE_MESSAGE,
          payload: {
            kind: 'subtitle-payload',
            url: 'https://example.com/subtitles.vtt',
            body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nRelayed cue',
            lang: 'en',
          },
        },
      } as unknown as MessageEvent;

      relayMessageListener(validEvent);

      expect(sentMessages).toHaveLength(1);
      expect(sentMessages[0]).toEqual({
        type: 'PAGE_EVENT',
        payload: {
          kind: 'subtitle-payload',
          url: 'https://example.com/subtitles.vtt',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nRelayed cue',
          lang: 'en',
          vid: undefined,
        },
      });

      // 2. Dispatch invalid event (foreign origin): must NOT forward
      const invalidOriginEvent = {
        source: window,
        origin: 'https://malicious.com',
        data: {
          source: PAGE_MESSAGE,
          payload: {
            kind: 'subtitle-payload',
            url: 'https://example.com/subtitles.vtt',
            body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nRelayed cue',
          },
        },
      } as unknown as MessageEvent;

      relayMessageListener(invalidOriginEvent);
      expect(sentMessages).toHaveLength(1); // Still 1, not forwarded!

      // 3. Dispatch invalid event (array payload): must NOT forward
      const invalidArrayEvent = {
        source: window,
        origin: 'https://example.com',
        data: {
          source: PAGE_MESSAGE,
          payload: ['array', 'payload'],
        },
      } as unknown as MessageEvent;

      relayMessageListener(invalidArrayEvent);
      expect(sentMessages).toHaveLength(1); // Still 1, not forwarded!
    });
  });
});
