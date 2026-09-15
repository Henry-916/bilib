import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BilibiliApiError,
  BilibiliApiTimeoutError,
  bilibiliPartVid,
  bilibiliVideoRef,
  fetchBilibiliPartsInfo,
  fetchMeta,
  fetchSubtitle,
  isBilibili,
  isConsistentBilibiliSource,
  parseBilibiliPart,
  parseBilibiliVideoRef,
  pickSubtitle,
  setBilibiliMetaDeadlineForTest,
} from './bilibili';
import { capture } from '../index';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setBilibiliMetaDeadlineForTest(null);
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('bilibili adapter helpers', () => {
  it('identifies desktop and mobile Bilibili video URLs', () => {
    expect(isBilibili('https://www.bilibili.com/video/BV1xx411c7mD')).toBe(true);
    expect(isBilibili('https://m.bilibili.com/video/BV1xx411c7mD')).toBe(true);
    expect(isBilibili('http://bilibili.com/video/BV1xx411c7mD')).toBe(true);
    expect(isBilibili('https://www.youtube.com/watch?v=123')).toBe(false);
    expect(isBilibili('https://www.bilibili.com/bangumi/play/ep123')).toBe(false);
  });

  it('formats BVID vid and VideoRef matching content detectVid semantics', () => {
    expect(bilibiliPartVid('BV1xx411c7mD', 1)).toBe('BV1xx411c7mD');
    expect(bilibiliPartVid('BV1xx411c7mD', 2)).toBe('BV1xx411c7mD_2');
    expect(bilibiliPartVid('BV1xx411c7mD', 10)).toBe('BV1xx411c7mD_10');

    expect(bilibiliVideoRef('BV1xx411c7mD', 1)).toEqual({
      tid: 'bilibili',
      vid: 'BV1xx411c7mD',
    });
    expect(bilibiliVideoRef('BV1xx411c7mD', 2)).toEqual({
      tid: 'bilibili',
      vid: 'BV1xx411c7mD_2',
    });
  });

  it('picks subtitle matching preferred language prefix or falls back to the first', () => {
    const subs = [
      { lan: 'zh-CN', lan_doc: '中文（中国）', subtitle_url: '//example.com/zh.json' },
      { lan: 'en-US', lan_doc: 'English', subtitle_url: '//example.com/en.json' },
    ];
    expect(pickSubtitle(subs, 'en')?.lan).toBe('en-US');
    expect(pickSubtitle(subs, 'zh')?.lan).toBe('zh-CN');
    expect(pickSubtitle(subs, 'ja')?.lan).toBe('zh-CN');
    expect(pickSubtitle([], 'zh')).toBeNull();
  });

  it('fetches subtitle JSON protocol-relative URL and parses cues', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          body: [{ from: 1.0, to: 2.5, content: '字幕测试' }],
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const cues = await fetchSubtitle({
      lan: 'zh-CN',
      lan_doc: '中文',
      subtitle_url: '//i0.hdslb.com/sub.json',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://i0.hdslb.com/sub.json',
      expect.objectContaining({ credentials: 'omit' }),
    );
    expect(cues).toEqual([{ idx: 0, fromMs: 1000, toMs: 2500, content: '字幕测试' }]);
  });

  describe('strict Bilibili source consistency and URL parsing', () => {
    it('parses valid Bilibili URLs with absent p or explicit p', () => {
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD')).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 1,
      });
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=1')).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 1,
      });
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=2')).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 2,
      });
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=12')).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 12,
      });
    });

    it('rejects invalid or malformed p parameters', () => {
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=0')).toBeNull();
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=-1')).toBeNull();
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=abc')).toBeNull();
      expect(parseBilibiliPart('https://www.bilibili.com/video/BV1xx411c7mD?p=1.5')).toBeNull();
      expect(parseBilibiliPart('https://www.youtube.com/watch?v=123')).toBeNull();
    });

    it('parses Bilibili video references into BVID and part index', () => {
      expect(parseBilibiliVideoRef({ tid: 'bilibili', vid: 'BV1xx411c7mD' })).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 1,
      });
      expect(parseBilibiliVideoRef({ tid: 'bilibili', vid: 'BV1xx411c7mD_2' })).toEqual({
        bvid: 'BV1xx411c7mD',
        part: 2,
      });
      expect(parseBilibiliVideoRef({ tid: 'youtube', vid: 'BV1xx411c7mD' })).toBeNull();
      expect(parseBilibiliVideoRef({ tid: 'bilibili', vid: 'invalid_vid_format' })).toBeNull();
    });

    it('verifies consistent Bilibili video sources', () => {
      // Valid P1 absent p
      const validP1 = {
        id: 'source:video:bilibili:BV1xx411c7mD',
        type: 'video' as const,
        canonicalKey: 'video:bilibili:BV1xx411c7mD',
        title: 'Title P1',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD' },
        createdAt: 1,
        updatedAt: 1,
      };
      expect(isConsistentBilibiliSource(validP1)).toEqual({
        ok: true,
        bvid: 'BV1xx411c7mD',
        part: 1,
        video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
      });

      // Valid P1 with p=1
      const validP1Explicit = {
        ...validP1,
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=1',
      };
      expect(isConsistentBilibiliSource(validP1Explicit)).toEqual({
        ok: true,
        bvid: 'BV1xx411c7mD',
        part: 1,
        video: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
      });

      // Valid P2
      const validP2 = {
        id: 'source:video:bilibili:BV1xx411c7mD_2',
        type: 'video' as const,
        canonicalKey: 'video:bilibili:BV1xx411c7mD_2',
        title: 'Title P2',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD_2' },
        createdAt: 1,
        updatedAt: 1,
      };
      expect(isConsistentBilibiliSource(validP2)).toEqual({
        ok: true,
        bvid: 'BV1xx411c7mD',
        part: 2,
        video: { tid: 'bilibili', vid: 'BV1xx411c7mD_2' },
      });

      // Mismatch: URL has ?p=2, but video ref is P1 (vid without _2)
      const mismatchedUrl = {
        ...validP1,
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      };
      expect(isConsistentBilibiliSource(mismatchedUrl)).toEqual({
        ok: false,
        reason: 'identity-mismatch',
        error: 'Bilibili video reference part does not match URL part',
      });

      // Mismatch: URL has ?p=invalid
      const invalidUrlPart = {
        ...validP1,
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
      };
      expect(isConsistentBilibiliSource(invalidUrlPart)).toEqual({
        ok: false,
        reason: 'identity-mismatch',
        error: 'Invalid Bilibili URL or part parameter',
      });

      // Canonical key mismatch
      const badKey = {
        ...validP2,
        canonicalKey: 'video:bilibili:wrong_key',
      };
      expect(isConsistentBilibiliSource(badKey)).toEqual({
        ok: false,
        reason: 'identity-mismatch',
        error: 'Source canonical key mismatch',
      });

      // Non-bilibili source
      const nonBili = {
        ...validP1,
        url: 'https://www.youtube.com/watch?v=123',
        video: { tid: 'youtube' as const, vid: '123' },
      };
      expect(isConsistentBilibiliSource(nonBili as any)).toEqual({
        ok: false,
        reason: 'unsupported',
        error: 'Source is not a Bilibili video',
      });
    });
  });
});

describe('fetchMeta and capture error handling', () => {
  const pageUrl = 'https://www.bilibili.com/video/BV1xx411c7mD';
  const pageVideo = {
    tid: 'bilibili' as const,
    vid: '1001_1',
    url: pageUrl,
    title: '测试视频',
    durationMs: 60000,
    currentMs: 0,
    paused: false,
  };

  const mockViewSuccess = {
    code: 0,
    data: {
      aid: 1001,
      title: '测试视频',
      pages: [{ cid: 2001, part: 'P1' }],
    },
  };

  it('returns subtitles and needLogin=false when player API succeeds with subtitles', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        return jsonResponse({
          code: 0,
          data: {
            subtitle: {
              subtitles: [
                { lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//i0.hdslb.com/sub.json' },
              ],
            },
          },
        });
      }
      if (url.includes('/sub.json')) {
        return new Response(JSON.stringify({ body: [{ from: 0, to: 1, content: '你好' }] }));
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const meta = await fetchMeta(pageUrl);
    expect(meta).not.toBeNull();
    expect(meta?.subtitles).toHaveLength(1);
    expect(meta?.needLogin).toBe(false);

    // Nav must NOT be called when player API succeeded.
    expect(requestedUrls.some((u) => u.includes('/x/web-interface/nav'))).toBe(false);

    // Capture layer should succeed.
    const result = await capture(1, pageVideo, 'zh-CN');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.transcript.tid).toBe('bilibili');
      expect(result.transcript.cues[0]?.content).toBe('你好');
    }
  });

  it('swallows player business error as subtitles=[] and needLogin=true when confirmed not logged in', async () => {
    const navCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        // Player business refusal with arbitrary code (no code assumption).
        return jsonResponse({ code: -404, message: '啥都木有' });
      }
      if (url.includes('/x/web-interface/nav')) {
        navCalls.push(url);
        return jsonResponse({ code: -101, message: '账号未登录' });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const meta = await fetchMeta(pageUrl);
    expect(meta).not.toBeNull();
    expect(meta?.subtitles).toEqual([]);
    expect(meta?.needLogin).toBe(true);

    // Nav is queried exactly once, not duplicated.
    expect(navCalls).toHaveLength(1);

    // Capture layer surfaces login-required when needLogin=true and no subtitles.
    const result = await capture(1, pageVideo, 'zh-CN');
    expect(result).toEqual({ ok: false, reason: 'login-required' });
  });

  it('re-throws original BilibiliApiError when player business error occurs and confirmed logged in', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        // Player business refusal (e.g. risk control or API refusal).
        return jsonResponse({ code: -412, message: '请求被风控拦截' });
      }
      if (url.includes('/x/web-interface/nav')) {
        // Confirmed logged in.
        return jsonResponse({ code: 0, data: { isLogin: true } });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // fetchMeta must re-throw the original BilibiliApiError without hiding it as "no subtitles".
    let caught: unknown;
    try {
      await fetchMeta(pageUrl);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(BilibiliApiError);
    const apiError = caught as BilibiliApiError;
    expect(apiError.code).toBe(-412);
    expect(apiError.message).toContain('-412');
    expect(apiError.message).toContain('请求被风控拦截');

    // From capture layer, this error is visible failure ('network-error'), NEVER disguised as 'no-subtitles'.
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await capture(1, pageVideo, 'zh-CN');
    expect(result).toEqual({ ok: false, reason: 'network-error' });
    consoleSpy.mockRestore();
  });

  it('directly throws HTTP errors without consulting login state', async () => {
    const navCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        // HTTP 500 server error (not an API business JSON body).
        return new Response('Internal Server Error', { status: 500 });
      }
      if (url.includes('/x/web-interface/nav')) {
        navCalls.push(url);
        return jsonResponse({ code: 0, data: { isLogin: false } });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMeta(pageUrl)).rejects.toThrow('bilibili 500');
    // Nav must NOT be called for an HTTP transport error.
    expect(navCalls).toHaveLength(0);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await capture(1, pageVideo, 'zh-CN');
    expect(result).toEqual({ ok: false, reason: 'network-error' });
    consoleSpy.mockRestore();
  });

  it('directly throws network fetch rejections without consulting login state', async () => {
    const navCalls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        // Network connection dropped.
        throw new TypeError('Failed to fetch');
      }
      if (url.includes('/x/web-interface/nav')) {
        navCalls.push(url);
        return jsonResponse({ code: 0, data: { isLogin: false } });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMeta(pageUrl)).rejects.toThrow('Failed to fetch');
    expect(navCalls).toHaveLength(0);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await capture(1, pageVideo, 'zh-CN');
    expect(result).toEqual({ ok: false, reason: 'network-error' });
    consoleSpy.mockRestore();
  });

  it('does not treat a nav business error as proof that the user is signed out', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();

      if (url.includes('/x/web-interface/view')) {
        return jsonResponse(mockViewSuccess);
      }
      if (url.includes('/x/player/wbi/v2')) {
        return jsonResponse({ code: -412, message: '请求被风控拦截' });
      }
      if (url.includes('/x/web-interface/nav')) {
        return jsonResponse({ code: -503, message: '服务不可用' });
      }
      throw new Error(`unexpected url ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchMeta(pageUrl)).rejects.toMatchObject({
      name: 'BilibiliApiError',
      code: -503,
    });
  });

  describe('fetchMeta strictPart behavior', () => {
    const multiPageViewSuccess = {
      code: 0,
      data: {
        aid: 1001,
        title: '多P视频',
        pages: [
          { cid: 2001, part: '第一集' },
          { cid: 2002, part: '第二集' },
        ],
      },
    };

    it('fetches exact P2 when strictPart is true', async () => {
      let playerCid = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(multiPageViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          const match = /cid=(\d+)/.exec(url);
          playerCid = Number(match?.[1]);
          return jsonResponse({
            code: 0,
            data: {
              subtitle: {
                subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//example.com/p2.json' }],
              },
            },
          });
        }
        throw new Error(`unexpected url ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const meta = await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=2', { strictPart: true });
      expect(meta).not.toBeNull();
      expect(meta?.cid).toBe(2002);
      expect(meta?.page).toBe(2);
      expect(playerCid).toBe(2002);
    });

    it('fails closed (returns null) for out-of-range part when strictPart is true and NEVER falls back to P1', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(multiPageViewSuccess);
        }
        throw new Error(`unexpected url ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const meta = await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=3', { strictPart: true });
      expect(meta).toBeNull();
      // Verifies player API was never called because it failed closed immediately
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('fails closed (returns null) for invalid p param when strictPart is true and NEVER falls back to P1', async () => {
      const fetchMock = vi.fn(async () => jsonResponse(multiPageViewSuccess));
      vi.stubGlobal('fetch', fetchMock);

      expect(await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=0', { strictPart: true })).toBeNull();
      expect(await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=abc', { strictPart: true })).toBeNull();
      expect(await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=-1', { strictPart: true })).toBeNull();
    });

    it('preserves existing active-tab fallback to P1 when strictPart is not specified', async () => {
      let playerCid = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(multiPageViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          const match = /cid=(\d+)/.exec(url);
          playerCid = Number(match?.[1]);
          return jsonResponse({
            code: 0,
            data: { subtitle: { subtitles: [] } },
          });
        }
        throw new Error(`unexpected url ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      // Default active-tab fetchMeta call with out-of-range P3 falls back to P1 (CID 2001)
      const meta = await fetchMeta('https://www.bilibili.com/video/BV1xx411c7mD?p=3');
      expect(meta).not.toBeNull();
      expect(meta?.cid).toBe(2001);
      expect(playerCid).toBe(2001);
    });
  });

  describe('fetchMeta and fetchSubtitle cancellation', () => {
    it('aborts at view query when signal is aborted, without calling player or nav', async () => {
      const controller = new AbortController();
      const requestedUrls: string[] = [];

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/x/web-interface/view')) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('View query aborted', 'AbortError'));
            });
          });
        }
        return jsonResponse(mockViewSuccess);
      });
      vi.stubGlobal('fetch', fetchMock);

      const metaPromise = fetchMeta(pageUrl, { signal: controller.signal });
      await new Promise((r) => setTimeout(r, 5));

      controller.abort();

      await expect(metaPromise).rejects.toThrow('View query aborted');
      expect(requestedUrls).toHaveLength(1);
      expect(requestedUrls[0]).toContain('/x/web-interface/view');
    });

    it('aborts at player query when signal is aborted, without calling nav', async () => {
      const controller = new AbortController();
      const requestedUrls: string[] = [];

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(mockViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Player query aborted', 'AbortError'));
            });
          });
        }
        return jsonResponse({ code: 0, data: {} });
      });
      vi.stubGlobal('fetch', fetchMock);

      const metaPromise = fetchMeta(pageUrl, controller.signal);
      await new Promise((r) => setTimeout(r, 5));

      controller.abort();

      await expect(metaPromise).rejects.toThrow('Player query aborted');
      expect(requestedUrls.some((u) => u.includes('/x/player/wbi/v2'))).toBe(true);
      expect(requestedUrls.some((u) => u.includes('/x/web-interface/nav'))).toBe(false);
    });

    it('aborts at nav query when signal is aborted', async () => {
      const controller = new AbortController();
      const requestedUrls: string[] = [];

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(mockViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          return jsonResponse({ code: -404, message: '啥都木有' });
        }
        if (url.includes('/x/web-interface/nav')) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Nav query aborted', 'AbortError'));
            });
          });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const metaPromise = fetchMeta(pageUrl, { signal: controller.signal });
      await new Promise((r) => setTimeout(r, 5));

      controller.abort();

      await expect(metaPromise).rejects.toThrow('Nav query aborted');
      expect(requestedUrls.some((u) => u.includes('/x/web-interface/nav'))).toBe(true);
    });

    it('aborts fetchSubtitle when signal is aborted', async () => {
      const controller = new AbortController();
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Subtitle fetch aborted', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const subPromise = fetchSubtitle(
        { lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//i0.hdslb.com/sub.json' },
        controller.signal,
      );
      await new Promise((r) => setTimeout(r, 5));

      controller.abort();

      await expect(subPromise).rejects.toThrow('Subtitle fetch aborted');
    });
  });

  describe('fetchMeta bounded deadlines and timeouts', () => {
    it('view response header timeout settles without manual cancellation', async () => {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl, { headerTimeoutMs: 25 }).catch((e) => e);
      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('header');
      expect((err as BilibiliApiTimeoutError).message).toContain('view 响应头超时');
    });

    it('view response body timeout settles without manual cancellation (hanging stream)', async () => {
      const hangingStream = new ReadableStream<Uint8Array>({
        start() {},
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return new Response(hangingStream, { status: 200 });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl, { bodyTimeoutMs: 25 }).catch((e) => e);
      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('body');
      expect((err as BilibiliApiTimeoutError).message).toContain('view 响应体超时');
    });

    it('player response header timeout settles without manual cancellation', async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(mockViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          return new Promise<Response>((_, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl, { headerTimeoutMs: 25 }).catch((e) => e);
      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('header');
      expect((err as BilibiliApiTimeoutError).message).toContain('player 响应头超时');
    });

    it('player response body timeout settles without manual cancellation', async () => {
      const hangingStream = new ReadableStream<Uint8Array>({
        start() {},
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return jsonResponse(mockViewSuccess);
        }
        if (url.includes('/x/player/wbi/v2')) {
          return new Response(hangingStream, { status: 200 });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl, { bodyTimeoutMs: 25 }).catch((e) => e);
      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('body');
      expect((err as BilibiliApiTimeoutError).message).toContain('player 响应体超时');
    });

    it('injectable module deadline facility works without options parameter', async () => {
      setBilibiliMetaDeadlineForTest({ headerTimeoutMs: 25, bodyTimeoutMs: 25 });

      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl).catch((e) => e);
      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('header');
    });

    it('manual cancellation during header wait aborts immediately without waiting for deadline', async () => {
      const controller = new AbortController();
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('User manual cancel', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const startMs = Date.now();
      const metaPromise = fetchMeta(pageUrl, { signal: controller.signal, headerTimeoutMs: 5000 });

      await new Promise((r) => setTimeout(r, 10));
      controller.abort();

      await expect(metaPromise).rejects.toThrow('User manual cancel');
      expect(Date.now() - startMs).toBeLessThan(1000);
    });

    it('slow-drip response body where chunks arrive faster than timeout but total duration exceeds it settles by bounded rejection and cancels reader', async () => {
      const cancelSpy = vi.fn();
      let timer: any;
      const encoder = new TextEncoder();

      const slowDripStream = new ReadableStream<Uint8Array>({
        start(controller) {
          let count = 0;
          timer = setInterval(() => {
            count++;
            try {
              controller.enqueue(encoder.encode(count === 1 ? '{"code":0,' : '"part":1,'));
            } catch {
              clearInterval(timer);
            }
          }, 10);
        },
        cancel(reason) {
          clearInterval(timer);
          cancelSpy(reason);
        },
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return new Response(slowDripStream, { status: 200 });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchMeta(pageUrl, { bodyTimeoutMs: 35 }).catch((e) => e);
      clearInterval(timer);

      expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
      expect((err as BilibiliApiTimeoutError).stage).toBe('body');
      expect((err as BilibiliApiTimeoutError).message).toContain('view 响应体超时');
      expect(cancelSpy).toHaveBeenCalled();
    });

    it('caller abort during slow-drip body remains AbortError, not timeout', async () => {
      const cancelSpy = vi.fn();
      let timer: any;
      const encoder = new TextEncoder();
      const controller = new AbortController();

      const slowDripStream = new ReadableStream<Uint8Array>({
        start(streamCtrl) {
          timer = setInterval(() => {
            try {
              streamCtrl.enqueue(encoder.encode('{"chunk":1,'));
            } catch {
              clearInterval(timer);
            }
          }, 10);
        },
        cancel(reason) {
          clearInterval(timer);
          cancelSpy(reason);
        },
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/web-interface/view')) {
          return new Response(slowDripStream, { status: 200 });
        }
        throw new Error(`unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const metaPromise = fetchMeta(pageUrl, {
        signal: controller.signal,
        bodyTimeoutMs: 5000,
      });

      await new Promise((r) => setTimeout(r, 15));
      controller.abort(new DOMException('Caller cancelled mid-body', 'AbortError'));

      const err = await metaPromise.catch((e) => e);
      clearInterval(timer);

      expect(err).toBeInstanceOf(DOMException);
      expect(err.name).toBe('AbortError');
      expect(err.message).toBe('Caller cancelled mid-body');
      expect(err).not.toBeInstanceOf(BilibiliApiTimeoutError);
      expect(cancelSpy).toHaveBeenCalled();
    });
  });
});

describe('fetchBilibiliPartsInfo', () => {
  const bvid = 'BV1xx411c7mD';
  const pageUrl = `https://www.bilibili.com/video/${bvid}`;

  it('fetches single-P metadata with course title, one part, P1 vid and ?p=1 URL and title', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '单P视频教程',
          pages: [{ cid: 2001, part: '完整篇' }],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(pageUrl);
    expect(info).toEqual({
      bvid,
      title: '单P视频教程',
      parts: [
        {
          video: { tid: 'bilibili', vid: bvid },
          title: '单P视频教程 - 完整篇',
          url: `https://www.bilibili.com/video/${bvid}?p=1`,
          index: 1,
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      expect.objectContaining({ credentials: 'include' }),
    );
  });

  it('falls back to P<index> title for empty part names', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '单P视频无分P名',
          pages: [{ cid: 2001, part: '' }],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(pageUrl);
    expect(info?.parts[0]?.title).toBe('单P视频无分P名 - P1');
  });

  it('returns null and makes one view request when view pages is empty array', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '空分P视频',
          pages: [],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(pageUrl);
    expect(info).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      expect.anything(),
    );
  });

  it('returns null and makes one view request when view pages is omitted', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '无分P字段视频',
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(pageUrl);
    expect(info).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      expect.anything(),
    );
  });

  it('fetches multi-P metadata with original order, full titles, and P1/P2/Pn BVID IDs and URLs', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '全栈架构课',
          pages: [
            { cid: 3001, part: '导读' },
            { cid: 3002, part: '核心原理' },
            { cid: 3003, part: '' },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(pageUrl);
    expect(info).toEqual({
      bvid,
      title: '全栈架构课',
      parts: [
        {
          video: { tid: 'bilibili', vid: bvid },
          title: '全栈架构课 - 导读',
          url: `https://www.bilibili.com/video/${bvid}?p=1`,
          index: 1,
        },
        {
          video: { tid: 'bilibili', vid: `${bvid}_2` },
          title: '全栈架构课 - 核心原理',
          url: `https://www.bilibili.com/video/${bvid}?p=2`,
          index: 2,
        },
        {
          video: { tid: 'bilibili', vid: `${bvid}_3` },
          title: '全栈架构课 - P3',
          url: `https://www.bilibili.com/video/${bvid}?p=3`,
          index: 3,
        },
      ],
    });
  });

  it('returns the same full parts list and identities when given a ?p=N URL', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          aid: 1001,
          title: '全栈架构课',
          pages: [
            { cid: 3001, part: '导读' },
            { cid: 3002, part: '核心原理' },
            { cid: 3003, part: '实战' },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const info = await fetchBilibiliPartsInfo(`${pageUrl}?p=2`);
    expect(info).not.toBeNull();
    expect(info?.parts).toHaveLength(3);
    expect(info?.parts[0]).toEqual({
      video: { tid: 'bilibili', vid: bvid },
      title: '全栈架构课 - 导读',
      url: `https://www.bilibili.com/video/${bvid}?p=1`,
      index: 1,
    });
    expect(info?.parts[1]).toEqual({
      video: { tid: 'bilibili', vid: `${bvid}_2` },
      title: '全栈架构课 - 核心原理',
      url: `https://www.bilibili.com/video/${bvid}?p=2`,
      index: 2,
    });
    expect(info?.parts[2]).toEqual({
      video: { tid: 'bilibili', vid: `${bvid}_3` },
      title: '全栈架构课 - 实战',
      url: `https://www.bilibili.com/video/${bvid}?p=3`,
      index: 3,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`,
      expect.anything(),
    );
  });

  it('returns null and does not fetch when BVID is missing or malformed', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(await fetchBilibiliPartsInfo('https://www.bilibili.com/video/')).toBeNull();
    expect(await fetchBilibiliPartsInfo('https://www.bilibili.com/video/not-a-bv')).toBeNull();
    expect(await fetchBilibiliPartsInfo('https://www.youtube.com/watch?v=123')).toBeNull();
    expect(await fetchBilibiliPartsInfo('https://www.bilibili.com/bangumi/play/ep123')).toBeNull();
    expect(await fetchBilibiliPartsInfo('')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('propagates BilibiliApiError on view API business error', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ code: -404, message: '啥都木有' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchBilibiliPartsInfo(pageUrl)).rejects.toMatchObject({
      name: 'BilibiliApiError',
      code: -404,
      message: expect.stringContaining('啥都木有'),
    });
  });

  it('propagates BilibiliApiTimeoutError on view header timeout', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const err = await fetchBilibiliPartsInfo(pageUrl, { headerTimeoutMs: 25 }).catch((e) => e);
    expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
    expect((err as BilibiliApiTimeoutError).stage).toBe('header');
    expect((err as BilibiliApiTimeoutError).message).toContain('view 响应头超时');
  });

  it('propagates BilibiliApiTimeoutError on view body timeout', async () => {
    const hangingStream = new ReadableStream<Uint8Array>({
      start() {},
    });
    const fetchMock = vi.fn().mockResolvedValue(new Response(hangingStream, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const err = await fetchBilibiliPartsInfo(pageUrl, { bodyTimeoutMs: 25 }).catch((e) => e);
    expect(err).toBeInstanceOf(BilibiliApiTimeoutError);
    expect((err as BilibiliApiTimeoutError).stage).toBe('body');
    expect((err as BilibiliApiTimeoutError).message).toContain('view 响应体超时');
  });

  it('aborts when signal is cancelled', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('View query cancelled', 'AbortError'));
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const infoPromise = fetchBilibiliPartsInfo(pageUrl, { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();

    await expect(infoPromise).rejects.toThrow('View query cancelled');
  });
});
