import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageVideo } from '@/core/messaging';

const getLatestSniffedPayloadMock = vi.fn();
const getEligibleSniffedPayloadsMock = vi.fn();
vi.mock('./sniff-cache', () => ({
  getLatestSniffedPayload: (...args: unknown[]) => getLatestSniffedPayloadMock(...args),
  getEligibleSniffedPayloads: (...args: unknown[]) => getEligibleSniffedPayloadsMock(...args),
  recordSniffedPayload: vi.fn(),
  clearSniffedPayloads: vi.fn(),
}));

const fetchMetaMock = vi.fn();
const fetchSubtitleMock = vi.fn();
vi.mock('./adapters/bilibili', () => ({
  isBilibili: (url: string) => url.includes('bilibili.com'),
  fetchMeta: (...args: unknown[]) => fetchMetaMock(...args),
  pickSubtitle: (subs: unknown[], _lang: string) => (subs?.[0] as unknown) ?? null,
  fetchSubtitle: (...args: unknown[]) => fetchSubtitleMock(...args),
}));

const readCaptionTracksInPageMock = vi.fn();
const fetchTrackMock = vi.fn();
vi.mock('./adapters/youtube', () => ({
  isYoutube: (url: string) => url.includes('youtube.com'),
  readCaptionTracksInPage: () => readCaptionTracksInPageMock(),
  pickTrack: (tracks: unknown[], _lang: string) => (tracks?.[0] as unknown) ?? null,
  fetchTrack: (...args: unknown[]) => fetchTrackMock(...args),
}));

const { capture } = await import('./index');

describe('Capture flow & sniff cache integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getLatestSniffedPayloadMock.mockResolvedValue(null);
    getEligibleSniffedPayloadsMock.mockImplementation(async (...args: unknown[]) => {
      const single = await getLatestSniffedPayloadMock(...args);
      return single ? [single] : [];
    });
  });

  const youtubePage: PageVideo = {
    tid: 'youtube',
    vid: 'v-123',
    url: 'https://youtube.com/watch?v=v-123',
    title: 'Test YouTube Video',
    durationMs: 60_000,
    currentMs: 0,
    paused: false,
  };

  const genericPage: PageVideo = {
    tid: 'generic',
    vid: 'generic-vid',
    url: 'https://other-video-site.com/watch/1',
    title: 'Generic Video',
    durationMs: 60_000,
    currentMs: 0,
    paused: false,
  };

  const bilibiliPage: PageVideo = {
    tid: 'bilibili',
    vid: 'BV1xx',
    url: 'https://bilibili.com/video/BV1xx',
    title: 'Bilibili Video',
    durationMs: 60_000,
    currentMs: 0,
    paused: false,
  };

  describe('YouTube capture', () => {
    it('returns transcript from sniff cache hit immediately without executing active script', async () => {
      getLatestSniffedPayloadMock.mockResolvedValueOnce({
        url: 'https://youtube.com/timedtext?v=v-123',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSniffed cue',
        lang: 'en',
      });

      const executeScriptMock = vi.fn();
      vi.stubGlobal('chrome', {
        scripting: { executeScript: executeScriptMock },
      });

      const res = await capture(1, youtubePage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('network');
        expect(res.transcript.cues[0]?.content).toBe('Sniffed cue');
      }
      expect(executeScriptMock).not.toHaveBeenCalled();
    });

    it('falls back to active track list when sniff cache misses', async () => {
      getLatestSniffedPayloadMock.mockResolvedValue(null);

      vi.stubGlobal('chrome', {
        scripting: {
          executeScript: vi.fn().mockResolvedValue([
            {
              result: [{ baseUrl: 'https://youtube.com/timedtext', lang: 'en' }],
            },
          ]),
        },
      });

      fetchTrackMock.mockResolvedValueOnce([
        { idx: 0, fromMs: 0, toMs: 1000, content: 'Fetched track cue' },
      ]);

      const res = await capture(1, youtubePage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('native');
        expect(res.transcript.cues[0]?.content).toBe('Fetched track cue');
      }
    });

    it('re-checks sniff cache symmetrically if active track fetching returns empty', async () => {
      // 1. Initial sniff check misses
      getLatestSniffedPayloadMock
        .mockResolvedValueOnce(null)
        // 2. Symmetric final check hits!
        .mockResolvedValueOnce({
          url: 'https://youtube.com/timedtext?v=v-123',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nSymmetric hit cue',
          lang: 'en',
        });

      vi.stubGlobal('chrome', {
        scripting: {
          executeScript: vi.fn().mockResolvedValue([
            {
              result: [{ baseUrl: 'https://youtube.com/timedtext', lang: 'en' }],
            },
          ]),
        },
      });

      fetchTrackMock.mockResolvedValueOnce([]); // fetchTrack returned empty cues

      const res = await capture(1, youtubePage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('network');
        expect(res.transcript.cues[0]?.content).toBe('Symmetric hit cue');
      }
      expect(getLatestSniffedPayloadMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('Generic capture', () => {
    it('returns transcript from sniff cache hit immediately', async () => {
      getLatestSniffedPayloadMock.mockResolvedValueOnce({
        url: 'https://other-video-site.com/sub.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:01.000\nGeneric sniffed cue',
        lang: 'zh',
      });

      const sendMessageMock = vi.fn();
      vi.stubGlobal('chrome', {
        tabs: { sendMessage: sendMessageMock },
      });

      const res = await capture(2, genericPage, 'zh');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('network');
        expect(res.transcript.cues[0]?.content).toBe('Generic sniffed cue');
      }
      expect(sendMessageMock).not.toHaveBeenCalled();
    });

    it('post-track cache re-check: uses network capture if CS_READ_TEXT_TRACKS triggers sniffed fetch', async () => {
      // 1. Initial sniff check misses
      getLatestSniffedPayloadMock.mockResolvedValueOnce(null);

      // CS_READ_TEXT_TRACKS returns empty cues (e.g. activating disabled track initiated network fetch)
      vi.stubGlobal('chrome', {
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            lang: 'en',
            cues: [],
          }),
        },
      });

      // 2. Post-track sniff check hits!
      getLatestSniffedPayloadMock.mockResolvedValueOnce({
        url: 'https://other-video-site.com/late-sub.vtt',
        body: 'WEBVTT\n\n00:00.000 --> 00:02.000\nPost-track sniff cue',
        lang: 'en',
      });

      const res = await capture(2, genericPage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('network');
        expect(res.transcript.cues[0]?.content).toBe('Post-track sniff cue');
      }
      expect(getLatestSniffedPayloadMock).toHaveBeenCalledTimes(2);
    });

    it('falls through to CS_READ_TEXT_TRACKS when sniff cache read throws (soft miss)', async () => {
      getLatestSniffedPayloadMock.mockRejectedValueOnce(new Error('Storage failure'));

      vi.stubGlobal('chrome', {
        tabs: {
          sendMessage: vi.fn().mockResolvedValue({
            lang: 'en',
            cues: [{ fromMs: 0, toMs: 1000, content: 'Track cue' }],
          }),
        },
      });

      const res = await capture(2, genericPage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('track');
        expect(res.transcript.cues[0]?.content).toBe('Track cue');
      }
    });

    it('parses candidates newest-first and selects older parseable payload when newest is unparseable', async () => {
      // Candidate 0 (newest): unparseable body (not valid VTT/JSON/etc.)
      // Candidate 1 (older): valid VTT body
      getEligibleSniffedPayloadsMock.mockResolvedValueOnce([
        {
          url: 'https://other-video-site.com/broken.vtt',
          body: 'This is an arbitrary text body without cues or valid formatting',
          lang: 'en',
        },
        {
          url: 'https://other-video-site.com/valid.vtt',
          body: 'WEBVTT\n\n00:00.000 --> 00:01.500\nOlder valid cue',
          lang: 'en',
        },
      ]);

      const res = await capture(2, genericPage, 'en');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('network');
        expect(res.transcript.cues[0]?.content).toBe('Older valid cue');
      }
    });
  });

  describe('Bilibili capture', () => {
    it('remains native API-only and does not query sniff cache', async () => {
      fetchMetaMock.mockResolvedValueOnce({
        subtitles: [{ lan: 'zh-CN', subtitle_url: 'https://bilibili.com/sub.json' }],
      });
      fetchSubtitleMock.mockResolvedValueOnce([
        { fromMs: 0, toMs: 1000, content: 'Bilibili cue' },
      ]);

      const res = await capture(3, bilibiliPage, 'zh-CN');
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.transcript.source).toBe('native');
        expect(res.transcript.tid).toBe('bilibili');
      }
      // Bilibili does not query sniff cache
      expect(getLatestSniffedPayloadMock).not.toHaveBeenCalled();
    });

    it('preserves login-required and unsupported-site error reasons', async () => {
      // 1. login-required
      fetchMetaMock.mockResolvedValueOnce({
        subtitles: [],
        needLogin: true,
      });
      const resLogin = await capture(3, bilibiliPage, 'zh-CN');
      expect(resLogin).toEqual({ ok: false, reason: 'login-required' });

      // 2. unsupported-site (meta null)
      fetchMetaMock.mockResolvedValueOnce(null);
      const resUnsupported = await capture(3, bilibiliPage, 'zh-CN');
      expect(resUnsupported).toEqual({ ok: false, reason: 'unsupported-site' });
    });
  });
});
