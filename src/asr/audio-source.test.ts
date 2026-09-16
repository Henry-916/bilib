import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageVideo } from '@/core/messaging';
import {
  AudioDownloadTimeoutError,
  fetchBilibiliAudio,
  getActiveDnrOwnerForTest,
  getInstalledDnrLeaseForTest,
  MAX_RAW_AUDIO_BYTES,
  MAX_UPLOAD_BYTES,
  resetDnrOwnerForTest,
  setDashManifestDeadlineForTest,
  SizeError,
} from './audio-source';
import { resolveMediaFormat } from './transcribe';

describe('fetchBilibiliAudio and audio download lifecycle', () => {
  const biliPage: PageVideo = {
    tid: 'bilibili',
    vid: '1001_1',
    url: 'https://www.bilibili.com/video/BV1xx411c7mD',
    title: 'Test Video',
    durationMs: 60000,
    currentMs: 0,
    paused: false,
  };

  const meta = { aid: 1001, cid: 2001 };

  let updateSessionRulesMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetDnrOwnerForTest();

    updateSessionRulesMock = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      declarativeNetRequest: {
        updateSessionRules: updateSessionRulesMock,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetDnrOwnerForTest();
  });

  function makeManifestResponse(baseUrl: string, backupUrl: string[] = []) {
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          dash: {
            audio: [
              { id: 30280, baseUrl, backupUrl, bandwidth: 64000 },
              { id: 30216, baseUrl: 'https://cdn.bili.com/high.m4a', bandwidth: 192000 },
            ],
          },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  it('returns null for non-bilibili pages without fetching or modifying DNR', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchBilibiliAudio(
      { ...biliPage, tid: 'youtube' },
      meta,
    );

    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(updateSessionRulesMock).not.toHaveBeenCalled();
  });

  it('returns null when DASH manifest contains no audio tracks', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 0, data: { dash: { audio: [] } } }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchBilibiliAudio(biliPage, meta);
    expect(result).toBeNull();
    expect(updateSessionRulesMock).not.toHaveBeenCalled();
  });

  it('main -> backup success: primary mirror fails (500), backup mirror succeeds', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const backupUrl = 'https://mirror2.bili.com/audio.m4a';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        return new Response('Internal Server Error', { status: 500 });
      }
      if (url === backupUrl) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'content-length': '4' },
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const progressCalls: number[] = [];
    const audio = await fetchBilibiliAudio(biliPage, meta, (recv) => progressCalls.push(recv));

    expect(audio).not.toBeNull();
    expect(audio?.filename).toBe('audio.mp4');
    expect(audio?.blob.type).toBe('audio/mp4');
    expect(audio?.blob.size).toBe(4);
    expect(progressCalls).toEqual([4]);

    // Verified DNR set for mirror 1, then mirror 2, and cleared at the end
    expect(updateSessionRulesMock).toHaveBeenCalledTimes(3);
    // Last call removes rule 8901
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('header timeout on primary mirror fails over to backup mirror', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const backupUrl = 'https://mirror2.bili.com/audio.m4a';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        // Hang until aborted by header timeout
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }
      if (url === backupUrl) {
        return new Response(new Uint8Array([10, 20]), {
          status: 200,
          headers: { 'content-length': '2' },
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const audio = await fetchBilibiliAudio(
      biliPage,
      meta,
      undefined,
      { headerTimeoutMs: 25 },
    );

    expect(audio).not.toBeNull();
    expect(audio?.blob.size).toBe(2);
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('header timeout on all mirrors throws AudioDownloadTimeoutError header', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl);
      }
      if (url === primaryUrl) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      fetchBilibiliAudio(biliPage, meta, undefined, { headerTimeoutMs: 20 }),
    ).rejects.toThrow(AudioDownloadTimeoutError);

    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('cancellation while pending headers stops immediately, does not try backup URL, and cleans up DNR', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const backupUrl = 'https://mirror2.bili.com/audio.m4a';
    const controller = new AbortController();

    let primaryFetchStarted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        primaryFetchStarted = true;
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('User cancelled', 'AbortError'));
          });
        });
      }
      if (url === backupUrl) {
        return new Response('should not be called', { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const downloadPromise = fetchBilibiliAudio(
      biliPage,
      meta,
      undefined,
      { signal: controller.signal },
    );

    // Wait until primary fetch begins
    while (!primaryFetchStarted) {
      await new Promise((r) => setTimeout(r, 5));
    }

    // User cancels
    controller.abort(new DOMException('User cancelled', 'AbortError'));

    await expect(downloadPromise).rejects.toThrow('User cancelled');

    // Backup URL was NEVER requested
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === backupUrl)).toBe(false);

    // DNR rule was cleaned up
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('cancellation mid-body cancels reader, stops immediately, does not try backup URL, and cleans up DNR', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const backupUrl = 'https://mirror2.bili.com/audio.m4a';
    const controller = new AbortController();

    const streamCancelSpy = vi.fn();
    let pushChunk!: (chunk: Uint8Array) => void;

    const streamingBody = new ReadableStream<Uint8Array>({
      start(ctrl) {
        pushChunk = (c) => ctrl.enqueue(c);
      },
      cancel(reason) {
        streamCancelSpy(reason);
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        return new Response(streamingBody, {
          status: 200,
          headers: { 'content-length': '1000' },
        });
      }
      if (url === backupUrl) {
        return new Response('should not be called', { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const progress: number[] = [];
    const downloadPromise = fetchBilibiliAudio(
      biliPage,
      meta,
      (recv) => progress.push(recv),
      { signal: controller.signal },
    );

    // Feed first chunk
    await new Promise((r) => setTimeout(r, 10));
    pushChunk(new Uint8Array([1, 2, 3]));
    await new Promise((r) => setTimeout(r, 10));
    expect(progress).toEqual([3]);

    // User cancels mid-body
    controller.abort(new DOMException('Cancel mid-stream', 'AbortError'));

    await expect(downloadPromise).rejects.toThrow('Cancel mid-stream');

    // Stream reader was explicitly cancelled
    expect(streamCancelSpy).toHaveBeenCalled();

    // Backup URL was NOT attempted
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === backupUrl)).toBe(false);

    // DNR rule was cleaned up
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('body idle timeout cancels reader and fails over to backup URL', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const backupUrl = 'https://mirror2.bili.com/audio.m4a';

    const primaryCancelSpy = vi.fn();
    let pushChunk1!: (chunk: Uint8Array) => void;

    // Stalling primary stream: sends 2 bytes then stalls forever
    const stalledStream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        pushChunk1 = (c) => ctrl.enqueue(c);
      },
      cancel(reason) {
        primaryCancelSpy(reason);
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        return new Response(stalledStream, {
          status: 200,
          headers: { 'content-length': '100' },
        });
      }
      if (url === backupUrl) {
        return new Response(new Uint8Array([5, 6, 7]), {
          status: 200,
          headers: { 'content-length': '3' },
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const downloadPromise = fetchBilibiliAudio(
      biliPage,
      meta,
      undefined,
      { bodyIdleTimeoutMs: 30 },
    );

    // Deliver 2 bytes on primary, then stall
    await new Promise((r) => setTimeout(r, 5));
    pushChunk1(new Uint8Array([1, 2]));

    // Await download completion: idle timeout should fire on primary, cancel it, and succeed on backup
    const audio = await downloadPromise;

    expect(audio).not.toBeNull();
    expect(audio?.blob.size).toBe(3);
    expect(primaryCancelSpy).toHaveBeenCalled();
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('permanent body read without cancellation times out with AudioDownloadTimeoutError body_idle', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';

    const cancelSpy = vi.fn();
    // Never produces any chunk and never closes
    const hungStream = new ReadableStream<Uint8Array>({
      start() {},
      cancel(reason) {
        cancelSpy(reason);
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl);
      }
      if (url === primaryUrl) {
        return new Response(hungStream, { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const err = await fetchBilibiliAudio(
      biliPage,
      meta,
      undefined,
      { bodyIdleTimeoutMs: 25 },
    ).catch((e) => e);

    expect(err).toBeInstanceOf(AudioDownloadTimeoutError);
    expect((err as AudioDownloadTimeoutError).stage).toBe('body_idle');
    expect(cancelSpy).toHaveBeenCalled();
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('permanent body read with caller cancellation aborts immediately and cancels reader', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4a';
    const controller = new AbortController();

    const cancelSpy = vi.fn();
    const hungStream = new ReadableStream<Uint8Array>({
      start() {},
      cancel(reason) {
        cancelSpy(reason);
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl);
      }
      if (url === primaryUrl) {
        return new Response(hungStream, { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const downloadPromise = fetchBilibiliAudio(
      biliPage,
      meta,
      undefined,
      { signal: controller.signal, bodyIdleTimeoutMs: 5000 },
    );

    await new Promise((r) => setTimeout(r, 10));
    controller.abort(new DOMException('Immediate user abort', 'AbortError'));

    await expect(downloadPromise).rejects.toThrow('Immediate user abort');
    expect(cancelSpy).toHaveBeenCalled();
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('downloader-contract: returns AudioFile identifying Bilibili fMP4 as MP4 compatible with Bailian adapter', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4s';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl);
      }
      if (url === primaryUrl) {
        return new Response(new Uint8Array([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]), {
          status: 200,
          headers: {
            'content-type': 'audio/mp4',
            'content-length': '8',
          },
        });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const audio = await fetchBilibiliAudio(biliPage, meta);
    expect(audio).not.toBeNull();
    expect(audio!.blob.type).toBe('audio/mp4');
    expect(audio!.filename).toBe('audio.mp4');

    // Downloader contract matches Bailian transcription adapter format expectations
    const resolved = resolveMediaFormat(audio!.blob, audio!.filename);
    expect(resolved.mime).toBe('audio/mp4');
    expect(resolved.format).toBe('mp4');
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('Bailian raw audio limit protection via declared Content-Length throws SizeError and does not retry mirrors', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4s';
    const backupUrl = 'https://mirror2.bili.com/audio.m4s';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        return new Response('pretend large audio', {
          status: 200,
          headers: { 'content-length': String(MAX_RAW_AUDIO_BYTES + 1024) },
        });
      }
      if (url === backupUrl) {
        return new Response('should not be called', { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const err = await fetchBilibiliAudio(biliPage, meta).catch((e) => e);
    expect(err).toBeInstanceOf(SizeError);
    expect((err as SizeError).bytes).toBe(MAX_RAW_AUDIO_BYTES + 1024);
    expect((err as SizeError).message).toContain('百炼');
    expect((err as SizeError).message).toContain('Base64');
    expect((err as SizeError).message).toContain('回退');
    expect((err as SizeError).message).not.toContain('Whisper');
    expect((err as SizeError).message).not.toContain('24 MB');

    // Mirror 2 was NOT called
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === backupUrl)).toBe(false);
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  it('Bailian raw audio limit protection via streaming chunk accumulation cancels reader and throws SizeError', async () => {
    const primaryUrl = 'https://mirror1.bili.com/audio.m4s';
    const backupUrl = 'https://mirror2.bili.com/audio.m4s';

    const cancelSpy = vi.fn();
    // 4MB chunk: first chunk is under 7MB limit, second chunk pushes accumulation to 8MB (> 7MB)
    const chunk = new Uint8Array(4 * 1024 * 1024);
    let controllerEnq!: ReadableStreamDefaultController<Uint8Array>;

    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        controllerEnq = ctrl;
      },
      cancel(reason) {
        cancelSpy(reason);
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        return makeManifestResponse(primaryUrl, [backupUrl]);
      }
      if (url === primaryUrl) {
        // No Content-Length
        return new Response(stream, { status: 200 });
      }
      if (url === backupUrl) {
        return new Response('should not be called', { status: 200 });
      }
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const downloadPromise = fetchBilibiliAudio(biliPage, meta);

    // Send first 4MB (accumulated 4MB <= 7MB)
    await new Promise((r) => setTimeout(r, 5));
    controllerEnq.enqueue(chunk);

    // Send second 4MB (accumulated 8MB > 7MB MAX_RAW_AUDIO_BYTES)
    await new Promise((r) => setTimeout(r, 5));
    controllerEnq.enqueue(chunk);

    const err = await downloadPromise.catch((e) => e);
    expect(err).toBeInstanceOf(SizeError);
    expect((err as SizeError).bytes).toBe(8 * 1024 * 1024);
    expect((err as SizeError).message).toContain('百炼');
    expect((err as SizeError).message).toContain('回退');
    expect((err as SizeError).message).not.toContain('Whisper');
    expect(cancelSpy).toHaveBeenCalled();
    expect(fetchMock.mock.calls.some((c) => String(c[0]) === backupUrl)).toBe(false);
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
  });

  describe('raw audio boundary checks (Content-Length and accumulated bytes)', () => {
    it('exact limit Content-Length succeeds and returns fMP4 AudioFile', async () => {
      const primaryUrl = 'https://mirror1.bili.com/audio.m4s';
      const exactData = new Uint8Array([1, 2, 3, 4]);

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          return makeManifestResponse(primaryUrl);
        }
        if (url === primaryUrl) {
          return new Response(exactData, {
            status: 200,
            headers: {
              'content-type': 'audio/mp4',
              'content-length': String(MAX_RAW_AUDIO_BYTES),
            },
          });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const audio = await fetchBilibiliAudio(biliPage, meta);
      expect(audio).not.toBeNull();
      expect(audio?.filename).toBe('audio.mp4');
      expect(audio?.blob.type).toBe('audio/mp4');

      const resolved = resolveMediaFormat(audio!.blob, audio!.filename);
      expect(resolved.mime).toBe('audio/mp4');
      expect(resolved.format).toBe('mp4');
      expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
    });

    it('over-limit by 1 byte declared Content-Length throws SizeError before body download', async () => {
      const primaryUrl = 'https://mirror1.bili.com/audio.m4s';

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          return makeManifestResponse(primaryUrl);
        }
        if (url === primaryUrl) {
          return new Response('should not download', {
            status: 200,
            headers: { 'content-length': String(MAX_RAW_AUDIO_BYTES + 1) },
          });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchBilibiliAudio(biliPage, meta).catch((e) => e);
      expect(err).toBeInstanceOf(SizeError);
      expect((err as SizeError).bytes).toBe(MAX_RAW_AUDIO_BYTES + 1);
      expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
    });

    it('streaming accumulation exceeding limit by 1 byte throws SizeError before full Blob creation', async () => {
      const primaryUrl = 'https://mirror1.bili.com/audio.m4s';
      const cancelSpy = vi.fn();
      let ctrlRef!: ReadableStreamDefaultController<Uint8Array>;

      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          ctrlRef = c;
        },
        cancel(reason) {
          cancelSpy(reason);
        },
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          return makeManifestResponse(primaryUrl);
        }
        if (url === primaryUrl) {
          return new Response(stream, { status: 200 });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const downloadPromise = fetchBilibiliAudio(biliPage, meta);

      await new Promise((r) => setTimeout(r, 5));
      // First chunk: exactly MAX_RAW_AUDIO_BYTES
      ctrlRef.enqueue(new Uint8Array(MAX_RAW_AUDIO_BYTES));

      await new Promise((r) => setTimeout(r, 5));
      // Second chunk: 1 extra byte
      ctrlRef.enqueue(new Uint8Array(1));

      const err = await downloadPromise.catch((e) => e);
      expect(err).toBeInstanceOf(SizeError);
      expect((err as SizeError).bytes).toBe(MAX_RAW_AUDIO_BYTES + 1);
      expect(cancelSpy).toHaveBeenCalled();
      expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
    });
  });

  it('DNR lease ownership: old run finally does NOT remove new run DNR rule', async () => {
    const url1 = 'https://cdn1.bili.com/audio1.m4a';
    const url2 = 'https://cdn2.bili.com/audio2.m4a';

    let resolveFetch1!: (res: Response) => void;
    const fetch1Promise = new Promise<Response>((resolve) => {
      resolveFetch1 = resolve;
    });

    let resolveFetch2!: (res: Response) => void;
    const fetch2Promise = new Promise<Response>((resolve) => {
      resolveFetch2 = resolve;
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/x/player/playurl')) {
        if (url.includes('avid=1001')) return makeManifestResponse(url1);
        if (url.includes('avid=2002')) return makeManifestResponse(url2);
      }
      if (url === url1) return fetch1Promise;
      if (url === url2) return fetch2Promise;
      throw new Error(`Unexpected url: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Run 1 starts
    const run1Promise = fetchBilibiliAudio(biliPage, { aid: 1001, cid: 2001 });
    await new Promise((r) => setTimeout(r, 10));

    expect(getActiveDnrOwnerForTest()).toBe(1);
    expect(updateSessionRulesMock).toHaveBeenCalledTimes(1);
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        addRules: [expect.objectContaining({ id: 8901 })],
      }),
    );

    // Run 2 starts before Run 1 finishes
    const run2Promise = fetchBilibiliAudio(
      { ...biliPage, vid: '2002_1' },
      { aid: 2002, cid: 3002 },
    );
    await new Promise((r) => setTimeout(r, 10));

    expect(getActiveDnrOwnerForTest()).toBe(2);
    expect(updateSessionRulesMock).toHaveBeenCalledTimes(2);

    // Run 1 now settles
    resolveFetch1(new Response('Error', { status: 500 }));
    await expect(run1Promise).rejects.toThrow('已取消或被新任务替代。');

    // CRITICAL: Run 1 finally did NOT remove the DNR rule because owner 2 is active!
    expect(updateSessionRulesMock).toHaveBeenCalledTimes(2); // Still 2, no removeRuleIds called!
    expect(getActiveDnrOwnerForTest()).toBe(2);

    // Run 2 completes
    resolveFetch2(new Response(new Uint8Array([1, 2]), { status: 200, headers: { 'content-length': '2' } }));
    const audio2 = await run2Promise;
    expect(audio2?.blob.size).toBe(2);

    // Now Run 2 cleans up the DNR rule!
    expect(updateSessionRulesMock).toHaveBeenCalledTimes(3);
    expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
    expect(getActiveDnrOwnerForTest()).toBe(0);
  });

  describe('Gate F DNR Race Remediation: Deferred Manifest & Mutex Serialization', () => {
    it('old cancelled A with deferred manifest, followed by B install, then A settle late must neither install over B nor remove B', async () => {
      const urlA = 'https://cdn-a.bili.com/audio-a.m4a';
      const urlB = 'https://cdn-b.bili.com/audio-b.m4a';

      let resolveManifestA!: (res: Response) => void;
      const manifestPromiseA = new Promise<Response>((resolve) => {
        resolveManifestA = resolve;
      });

      let resolveAudioB!: (res: Response) => void;
      const audioPromiseB = new Promise<Response>((resolve) => {
        resolveAudioB = resolve;
      });

      const controllerA = new AbortController();

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          if (url.includes('avid=1001')) return manifestPromiseA;
          if (url.includes('avid=2002')) return makeManifestResponse(urlB);
        }
        if (url === urlB) {
          return audioPromiseB;
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. Run A starts: lease token 1 is allocated immediately BEFORE awaiting pickAudioTrack!
      const runAPromise = fetchBilibiliAudio(
        biliPage,
        { aid: 1001, cid: 2001 },
        undefined,
        { signal: controllerA.signal },
      );

      // Verify lease 1 was allocated before manifest settled
      expect(getActiveDnrOwnerForTest()).toBe(1);
      expect(getInstalledDnrLeaseForTest()).toBe(0);
      expect(updateSessionRulesMock).not.toHaveBeenCalled();

      // 2. Caller cancels Run A while manifest is pending
      controllerA.abort(new DOMException('Cancelled A', 'AbortError'));

      // 3. Run B starts: allocates lease token 2
      const runBPromise = fetchBilibiliAudio(
        { ...biliPage, vid: '2002_1' },
        { aid: 2002, cid: 3002 },
      );

      // Allow Run B manifest & ensureRefererRule to proceed while audio download is pending
      await new Promise((r) => setTimeout(r, 20));

      // Verify Run B took ownership and installed DNR rule for host B
      expect(getActiveDnrOwnerForTest()).toBe(2);
      expect(getInstalledDnrLeaseForTest()).toBe(2);
      expect(updateSessionRulesMock).toHaveBeenCalledTimes(1);
      expect(updateSessionRulesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({
          addRules: [
            expect.objectContaining({
              id: 8901,
              condition: expect.objectContaining({ requestDomains: ['cdn-b.bili.com'] }),
            }),
          ],
        }),
      );

      // 4. Run A's deferred manifest now resolves late
      resolveManifestA(makeManifestResponse(urlA));

      // Run A settles with AbortError
      await expect(runAPromise).rejects.toThrow('Cancelled A');

      // 5. CRITICAL: Run A settle late must NEITHER install over B nor remove B!
      expect(getInstalledDnrLeaseForTest()).toBe(2);
      expect(getActiveDnrOwnerForTest()).toBe(2);
      // updateSessionRules was NOT called again (still exactly 1 from Run B)
      expect(updateSessionRulesMock).toHaveBeenCalledTimes(1);

      // 6. Run B audio download now completes
      resolveAudioB(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-length': '3' },
        }),
      );
      const audioB = await runBPromise;
      expect(audioB?.blob.size).toBe(3);

      // Run B finally cleans up its rule
      expect(updateSessionRulesMock).toHaveBeenCalledTimes(2);
      expect(updateSessionRulesMock).toHaveBeenLastCalledWith({ removeRuleIds: [8901] });
      expect(getInstalledDnrLeaseForTest()).toBe(0);
      expect(getActiveDnrOwnerForTest()).toBe(0);
    });

    it('old cancelled A with deferred updateSessionRules install, followed by B install, then A settle late must neither install over B nor remove B', async () => {
      const urlA = 'https://cdn-a.bili.com/audio-a.m4a';
      const urlB = 'https://cdn-b.bili.com/audio-b.m4a';

      let resolveDnrA!: () => void;
      const dnrPromiseA = new Promise<void>((resolve) => {
        resolveDnrA = resolve;
      });

      let resolveAudioB!: (res: Response) => void;
      const audioPromiseB = new Promise<Response>((resolve) => {
        resolveAudioB = resolve;
      });

      const dnrCalls: any[] = [];
      updateSessionRulesMock.mockImplementation(async (arg: any) => {
        dnrCalls.push(arg);
        if (arg?.addRules?.[0]?.condition?.requestDomains?.includes('cdn-a.bili.com')) {
          // Defer Run A's updateSessionRules install
          await dnrPromiseA;
        }
      });

      const controllerA = new AbortController();

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          if (url.includes('avid=1001')) return makeManifestResponse(urlA);
          if (url.includes('avid=2002')) return makeManifestResponse(urlB);
        }
        if (url === urlB) {
          return audioPromiseB;
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. Run A starts
      const runAPromise = fetchBilibiliAudio(
        biliPage,
        { aid: 1001, cid: 2001 },
        undefined,
        { signal: controllerA.signal },
      );
      // Attach catch handler early to prevent unhandled rejection during race
      const runAErrPromise = runAPromise.catch((e) => e);

      // Wait until Run A calls updateSessionRules (deferred)
      await new Promise((r) => setTimeout(r, 15));
      expect(dnrCalls).toHaveLength(1);
      expect(dnrCalls[0]?.addRules?.[0]?.condition?.requestDomains).toContain('cdn-a.bili.com');

      // 2. Caller cancels Run A while its DNR install is deferred
      controllerA.abort(new DOMException('Cancelled A during DNR install', 'AbortError'));

      // 3. Run B starts: allocates lease token 2
      const runBPromise = fetchBilibiliAudio(
        { ...biliPage, vid: '2002_1' },
        { aid: 2002, cid: 3002 },
      );

      await new Promise((r) => setTimeout(r, 15));
      expect(getActiveDnrOwnerForTest()).toBe(2);

      // 4. Now release Run A's deferred updateSessionRules
      resolveDnrA();

      // Run A's ensureRefererRule records installedDnrLease = 1 upon physical install completion.
      // Immediately next in the mutex queue, Run B's ensureRefererRule executes and overwrites with installedDnrLease = 2.
      await new Promise((r) => setTimeout(r, 20));

      // Verify Run A threw
      const errA = await runAErrPromise;
      expect(errA).toBeInstanceOf(DOMException);

      // Verify Run B successfully installed rule for host B and recorded lease 2
      expect(getInstalledDnrLeaseForTest()).toBe(2);
      expect(dnrCalls.some((c) => c?.addRules?.[0]?.condition?.requestDomains?.includes('cdn-b.bili.com'))).toBe(true);

      // Verify Run A's clearRefererRule did NOT remove Run B's rule
      const removeCalls = dnrCalls.filter((c) => c?.removeRuleIds?.includes(8901) && !c?.addRules);
      expect(removeCalls).toHaveLength(0);

      // 5. Run B completes
      resolveAudioB(
        new Response(new Uint8Array([4, 5]), {
          status: 200,
          headers: { 'content-length': '2' },
        }),
      );
      const audioB = await runBPromise;
      expect(audioB?.blob.size).toBe(2);

      // Now Run B's clearRefererRule removes the rule
      const removeCallsAfterB = dnrCalls.filter((c) => c?.removeRuleIds?.includes(8901) && !c?.addRules);
      expect(removeCallsAfterB).toHaveLength(1);
      expect(getInstalledDnrLeaseForTest()).toBe(0);
    });

    it('deferred transport regression: A late deferred install succeeds after B takes ownership; B manifest resolves no audio track; A cleanup removes physical rule and no installed lease/rule remains', async () => {
      const urlA = 'https://cdn-a.bili.com/audio-a.m4a';

      let resolveDnrA!: () => void;
      const dnrPromiseA = new Promise<void>((resolve) => {
        resolveDnrA = resolve;
      });

      const dnrCalls: any[] = [];
      updateSessionRulesMock.mockImplementation(async (arg: any) => {
        dnrCalls.push(arg);
        if (arg?.addRules?.[0]?.condition?.requestDomains?.includes('cdn-a.bili.com')) {
          // Defer Run A's updateSessionRules install
          await dnrPromiseA;
        }
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          if (url.includes('avid=1001')) return makeManifestResponse(urlA);
          // Run B manifest returns no audio tracks
          if (url.includes('avid=2002')) {
            return new Response(JSON.stringify({ code: 0, data: { dash: { audio: [] } } }), {
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. Run A starts
      const runAPromise = fetchBilibiliAudio(biliPage, { aid: 1001, cid: 2001 });
      const runAErrPromise = runAPromise.catch((e) => e);

      // Wait until Run A calls updateSessionRules (deferred)
      await new Promise((r) => setTimeout(r, 15));
      expect(dnrCalls).toHaveLength(1);
      expect(dnrCalls[0]?.addRules?.[0]?.condition?.requestDomains).toContain('cdn-a.bili.com');

      // 2. Run B starts: allocates lease 2 and takes logical active ownership
      const runBPromise = fetchBilibiliAudio(
        { ...biliPage, vid: '2002_1' },
        { aid: 2002, cid: 3002 },
      );

      // Give Run B time to fetch manifest and enter clearRefererRule (which queues in dnrMutex)
      await new Promise((r) => setTimeout(r, 15));
      expect(getActiveDnrOwnerForTest()).toBe(2);

      // 3. Now Run A's deferred updateSessionRules install succeeds!
      resolveDnrA();

      // Run B completes manifest fetch (resolving no audio tracks) and exits
      const resultB = await runBPromise;
      expect(resultB).toBeNull();

      // Wait for Run A to settle
      const errA = await runAErrPromise;
      expect(errA).toBeInstanceOf(DOMException);

      // 4. Assertions:
      // - Run A's install mutation physically succeeded and recorded installedDnrLease = 1
      // - Then Run A's cleanup ran clearRefererRule(1), saw installedDnrLease === 1, and removed the rule!
      expect(getInstalledDnrLeaseForTest()).toBe(0);
      expect(getActiveDnrOwnerForTest()).toBe(0);

      const removeCalls = dnrCalls.filter((c) => c?.removeRuleIds?.includes(8901) && !c?.addRules);
      expect(removeCalls).toHaveLength(1);
    });

    it('deferred transport regression: A late deferred install succeeds after B takes ownership; B manifest rejects; A cleanup removes physical rule and no installed lease/rule remains', async () => {
      const urlA = 'https://cdn-a.bili.com/audio-a.m4a';

      let resolveDnrA!: () => void;
      const dnrPromiseA = new Promise<void>((resolve) => {
        resolveDnrA = resolve;
      });

      const dnrCalls: any[] = [];
      updateSessionRulesMock.mockImplementation(async (arg: any) => {
        dnrCalls.push(arg);
        if (arg?.addRules?.[0]?.condition?.requestDomains?.includes('cdn-a.bili.com')) {
          await dnrPromiseA;
        }
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          if (url.includes('avid=1001')) return makeManifestResponse(urlA);
          // Run B manifest rejects
          if (url.includes('avid=2002')) {
            throw new Error('Manifest fetch failed for B');
          }
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      // 1. Run A starts
      const runAPromise = fetchBilibiliAudio(biliPage, { aid: 1001, cid: 2001 });
      const runAErrPromise = runAPromise.catch((e) => e);

      await new Promise((r) => setTimeout(r, 15));
      expect(dnrCalls).toHaveLength(1);

      // 2. Run B starts
      const runBPromise = fetchBilibiliAudio(
        { ...biliPage, vid: '2002_1' },
        { aid: 2002, cid: 3002 },
      );
      const runBErrPromise = runBPromise.catch((e) => e);

      // Give Run B time to reject manifest and enter clearRefererRule (which queues in dnrMutex)
      await new Promise((r) => setTimeout(r, 15));
      expect(getActiveDnrOwnerForTest()).toBe(2);

      // 3. Now Run A's deferred updateSessionRules install succeeds
      resolveDnrA();

      const errB = await runBErrPromise;
      expect(errB).toBeInstanceOf(Error);
      expect((errB as Error).message).toContain('Manifest fetch failed for B');

      await runAErrPromise;

      // 4. Assert A cleanup removed the physical rule and no installed lease/rule remains
      expect(getInstalledDnrLeaseForTest()).toBe(0);
      expect(getActiveDnrOwnerForTest()).toBe(0);

      const removeCalls = dnrCalls.filter((c) => c?.removeRuleIds?.includes(8901) && !c?.addRules);
      expect(removeCalls).toHaveLength(1);
    });

    it('cleanup does not call updateSessionRules if the lease never actually installed a rule', async () => {
      // Manifest returns no audio tracks
      const fetchMock = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 0, data: { dash: { audio: [] } } }), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await fetchBilibiliAudio(biliPage, meta);
      expect(result).toBeNull();

      // No DNR rules should ever have been added or removed
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
      expect(getInstalledDnrLeaseForTest()).toBe(0);
      expect(getActiveDnrOwnerForTest()).toBe(0);
    });
  });

  describe('DASH Manifest bounded deadlines and timeouts', () => {
    it('manifest response header timeout settles without manual cancellation', async () => {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchBilibiliAudio(
        biliPage,
        meta,
        undefined,
        { manifestHeaderTimeoutMs: 25 },
      ).catch((e) => e);

      expect(err).toBeInstanceOf(AudioDownloadTimeoutError);
      expect((err as AudioDownloadTimeoutError).stage).toBe('manifest_header');
      expect((err as AudioDownloadTimeoutError).message).toContain('playurl 响应头超时');
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
    });

    it('manifest response body timeout settles without manual cancellation (hanging stream)', async () => {
      const hangingStream = new ReadableStream<Uint8Array>({
        start() {},
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/x/player/playurl')) {
          return new Response(hangingStream, { status: 200 });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchBilibiliAudio(
        biliPage,
        meta,
        undefined,
        { manifestBodyTimeoutMs: 25 },
      ).catch((e) => e);

      expect(err).toBeInstanceOf(AudioDownloadTimeoutError);
      expect((err as AudioDownloadTimeoutError).stage).toBe('manifest_body');
      expect((err as AudioDownloadTimeoutError).message).toContain('playurl 响应体超时');
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
    });

    it('injectable module manifest deadline facility works without options parameter', async () => {
      setDashManifestDeadlineForTest({ headerTimeoutMs: 25, bodyTimeoutMs: 25 });

      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchBilibiliAudio(biliPage, meta).catch((e) => e);
      expect(err).toBeInstanceOf(AudioDownloadTimeoutError);
      expect((err as AudioDownloadTimeoutError).stage).toBe('manifest_header');
    });

    it('caller cancellation during manifest wait aborts immediately without waiting for deadline', async () => {
      const controller = new AbortController();
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('User manual cancel manifest', 'AbortError'));
          });
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      const startMs = Date.now();
      const audioPromise = fetchBilibiliAudio(
        biliPage,
        meta,
        undefined,
        { signal: controller.signal, manifestHeaderTimeoutMs: 5000 },
      );

      await new Promise((r) => setTimeout(r, 10));
      controller.abort();

      await expect(audioPromise).rejects.toThrow('User manual cancel manifest');
      expect(Date.now() - startMs).toBeLessThan(1000);
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
    });

    it('slow-drip DASH manifest body where chunks arrive faster than timeout but total duration exceeds it settles by bounded rejection and cancels reader', async () => {
      const cancelSpy = vi.fn();
      let timer: any;
      const encoder = new TextEncoder();

      const slowDripStream = new ReadableStream<Uint8Array>({
        start(controller) {
          let count = 0;
          timer = setInterval(() => {
            count++;
            try {
              controller.enqueue(encoder.encode(count === 1 ? '{"code":0,' : '"audio":[]'));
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
        if (url.includes('/x/player/playurl')) {
          return new Response(slowDripStream, { status: 200 });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const err = await fetchBilibiliAudio(
        biliPage,
        meta,
        undefined,
        { manifestBodyTimeoutMs: 35 },
      ).catch((e) => e);
      clearInterval(timer);

      expect(err).toBeInstanceOf(AudioDownloadTimeoutError);
      expect((err as AudioDownloadTimeoutError).stage).toBe('manifest_body');
      expect((err as AudioDownloadTimeoutError).message).toContain('playurl 响应体超时');
      expect(cancelSpy).toHaveBeenCalled();
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
    });

    it('caller abort during slow-drip manifest body remains AbortError, not timeout', async () => {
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
        if (url.includes('/x/player/playurl')) {
          return new Response(slowDripStream, { status: 200 });
        }
        throw new Error(`Unexpected url: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      const audioPromise = fetchBilibiliAudio(
        biliPage,
        meta,
        undefined,
        { signal: controller.signal, manifestBodyTimeoutMs: 5000 },
      );

      await new Promise((r) => setTimeout(r, 15));
      controller.abort(new DOMException('Caller cancelled manifest mid-body', 'AbortError'));

      const err = await audioPromise.catch((e) => e);
      clearInterval(timer);

      expect(err).toBeInstanceOf(DOMException);
      expect(err.name).toBe('AbortError');
      expect(err.message).toBe('Caller cancelled manifest mid-body');
      expect(err).not.toBeInstanceOf(AudioDownloadTimeoutError);
      expect(cancelSpy).toHaveBeenCalled();
      expect(updateSessionRulesMock).not.toHaveBeenCalled();
    });
  });
});
