import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AsrHttpError,
  BAILIAN_MAX_DATA_URI_BYTES,
  blobToBase64,
  buildBailianGenerationUrl,
  estimateDataUriSize,
  readBlobArrayBufferWithSignal,
  resolveMediaFormat,
  toCues,
  transcribe,
} from './transcribe';
import type { AsrSettings } from '@/core/messaging';

describe('buildBailianGenerationUrl', () => {
  it('accepts official Beijing host root and constructs fixed generation endpoint', () => {
    expect(
      buildBailianGenerationUrl('https://my-ws.cn-beijing.maas.aliyuncs.com'),
    ).toBe(
      'https://my-ws.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
  });

  it('accepts official Singapore host root with trailing slash', () => {
    expect(
      buildBailianGenerationUrl('https://my-ws.ap-southeast-1.maas.aliyuncs.com/'),
    ).toBe(
      'https://my-ws.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
  });

  it('accepts legacy DashScope host root and strips multiple trailing slashes', () => {
    expect(
      buildBailianGenerationUrl('https://dashscope.aliyuncs.com///'),
    ).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
  });

  it('trims whitespace around baseURL', () => {
    expect(
      buildBailianGenerationUrl('   https://dashscope.aliyuncs.com   '),
    ).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    );
  });

  it('rejects empty or whitespace baseURL with clear Chinese error', () => {
    expect(() => buildBailianGenerationUrl('')).toThrow('还没有填百炼语音识别的接口地址。');
    expect(() => buildBailianGenerationUrl('   ')).toThrow('还没有填百炼语音识别的接口地址。');
  });

  it('rejects malformed URL strings', () => {
    expect(() => buildBailianGenerationUrl('not-a-url')).toThrow(
      '百炼语音识别接口地址格式不正确',
    );
  });

  it('rejects unsupported protocols', () => {
    expect(() => buildBailianGenerationUrl('ftp://dashscope.aliyuncs.com')).toThrow(
      '百炼语音识别接口地址协议必须为 https 或 http。',
    );
  });

  it('rejects URLs containing port', () => {
    expect(() => buildBailianGenerationUrl('https://dashscope.aliyuncs.com:8443')).toThrow(
      '百炼语音识别接口地址仅支持根地址，不能包含端口。',
    );
  });

  it('rejects URLs containing query parameters', () => {
    expect(() => buildBailianGenerationUrl('https://dashscope.aliyuncs.com?workspace=123')).toThrow(
      '百炼语音识别接口地址仅支持根地址，不能包含查询参数。',
    );
  });

  it('rejects URLs containing hash fragments', () => {
    expect(() => buildBailianGenerationUrl('https://dashscope.aliyuncs.com#endpoint')).toThrow(
      '百炼语音识别接口地址仅支持根地址，不能包含锚点。',
    );
  });

  it('rejects URLs containing paths including /v1, /audio/transcriptions, and generation path', () => {
    expect(() => buildBailianGenerationUrl('https://dashscope.aliyuncs.com/v1')).toThrow(
      '百炼语音识别接口地址仅支持工作空间根地址，请勿填写任何 API 路径',
    );
    expect(() =>
      buildBailianGenerationUrl('https://dashscope.aliyuncs.com/audio/transcriptions'),
    ).toThrow('百炼语音识别接口地址仅支持工作空间根地址，请勿填写任何 API 路径');
    expect(() =>
      buildBailianGenerationUrl(
        'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
      ),
    ).toThrow('百炼语音识别接口地址仅支持工作空间根地址，请勿填写任何 API 路径');
  });
});

describe('10 MiB Base64 Data URI limit & estimateDataUriSize', () => {
  it('accurately calculates Data URI character length from raw bytes and MIME', () => {
    const rawBytes = 3000;
    const mime = 'audio/webm';
    const expected = `data:${mime};base64,`.length + Math.ceil(rawBytes / 3) * 4;
    expect(estimateDataUriSize(rawBytes, mime)).toBe(expected);
  });

  it('rejects oversized inputs prior to arrayBuffer and fetch with 10 MiB error copy', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    // 8 MB of raw audio produces > 10.6 MB of Base64 Data URI, exceeding 10 MiB
    const oversizedBlob = {
      size: 8 * 1024 * 1024,
      type: 'audio/webm',
      arrayBuffer: vi.fn(),
    } as unknown as Blob;

    const asrSettings: AsrSettings = {
      enabled: true,
      baseURL: 'https://dashscope.aliyuncs.com',
      apiKey: 'sk-test',
      model: 'qwen-audio-3.0-asr-flash',
      language: 'auto',
    };

    await expect(
      transcribe(asrSettings, { blob: oversizedBlob, filename: 'slice.webm' }),
    ).rejects.toThrow('音频数据过大：百炼语音识别 Data URI 大小不能超过 10 MiB');

    // Preflight must prevent reading arrayBuffer and network request
    expect(oversizedBlob.arrayBuffer).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('resolveMediaFormat', () => {
  it('normalizes webm with codecs parameter', () => {
    const blob = new Blob([], { type: 'audio/webm;codecs=opus' });
    expect(resolveMediaFormat(blob, 'slice.webm')).toEqual({
      mime: 'audio/webm',
      format: 'webm',
    });
  });

  it('normalizes mp4 and m4s conventions', () => {
    const blobMp4 = new Blob([], { type: 'audio/mp4' });
    expect(resolveMediaFormat(blobMp4, 'audio.m4s')).toEqual({
      mime: 'audio/mp4',
      format: 'mp4',
    });
    expect(resolveMediaFormat(blobMp4, 'audio.m4a')).toEqual({
      mime: 'audio/mp4',
      format: 'm4a',
    });
  });

  it('infers from filename when blob type is generic octet-stream', () => {
    const blob = new Blob([], { type: 'application/octet-stream' });
    expect(resolveMediaFormat(blob, 'audio.m4s')).toEqual({
      mime: 'audio/mp4',
      format: 'mp4',
    });
    expect(resolveMediaFormat(blob, 'slice.webm')).toEqual({
      mime: 'audio/webm',
      format: 'webm',
    });
    expect(resolveMediaFormat(blob, 'audio.mp3')).toEqual({
      mime: 'audio/mp3',
      format: 'mp3',
    });
  });

  it('safely falls back to audio/webm when binary/empty type has no recognizable extension', () => {
    const emptyBlob = new Blob([], { type: '' });
    expect(resolveMediaFormat(emptyBlob, 'unknown_file')).toEqual({
      mime: 'audio/webm',
      format: 'webm',
    });
  });
});

describe('toCues hardening & fixtures', () => {
  it('handles official synchronous output.sentence response fixture with word-level timings', () => {
    // Exact official FunASR / Model Studio synchronous response fixture
    const officialFixture = {
      status_code: 200,
      request_id: '0df6e58b-f41e-9fcf-bba2-58835824fe5b',
      code: '',
      message: '',
      output: {
        sentence: [
          {
            begin_time: 100,
            end_time: 2500,
            text: '欢迎使用阿里云百炼语音识别服务。',
            words: [
              { begin_time: 100, end_time: 600, text: '欢迎', punctuation: '' },
              { begin_time: 600, end_time: 1000, text: '使用', punctuation: '' },
              { begin_time: 1000, end_time: 1600, text: '阿里云', punctuation: '' },
              { begin_time: 1600, end_time: 2000, text: '百炼', punctuation: '' },
              { begin_time: 2000, end_time: 2300, text: '语音识别', punctuation: '' },
              { begin_time: 2300, end_time: 2500, text: '服务', punctuation: '。' },
            ],
          },
        ],
      },
      usage: {
        duration: 3,
      },
    };

    const cues = toCues(officialFixture);
    expect(cues).toEqual([
      { idx: 0, fromMs: 100, toMs: 600, content: '欢迎' },
      { idx: 1, fromMs: 600, toMs: 1000, content: '使用' },
      { idx: 2, fromMs: 1000, toMs: 1600, content: '阿里云' },
      { idx: 3, fromMs: 1600, toMs: 2000, content: '百炼' },
      { idx: 4, fromMs: 2000, toMs: 2300, content: '语音识别' },
      { idx: 5, fromMs: 2300, toMs: 2500, content: '服务。' },
    ]);
  });

  it('converts documented output.sentence single object preserving integer milliseconds', () => {
    const cues = toCues({
      output: {
        sentence: {
          begin_time: 1500,
          end_time: 4250,
          text: '百炼语音识别单对象测试',
        },
      },
    });

    expect(cues).toEqual([
      {
        idx: 0,
        fromMs: 1500,
        toMs: 4250,
        content: '百炼语音识别单对象测试',
      },
    ]);
  });

  it('shifts timestamps by offsetMs without dividing milliseconds to seconds', () => {
    const cues = toCues(
      {
        output: {
          sentence: {
            begin_time: 1000,
            end_time: 2500,
            text: '偏移测试',
          },
        },
      },
      60_000,
    );

    expect(cues).toEqual([
      {
        idx: 0,
        fromMs: 61_000,
        toMs: 62_500,
        content: '偏移测试',
      },
    ]);
  });

  it('preserves recognized word text and punctuation without dropping words with leading spaces', () => {
    const cues = toCues({
      output: {
        sentence: {
          begin_time: 100,
          end_time: 2500,
          text: 'Hello world!',
          words: [
            { begin_time: 100, end_time: 1200, text: 'Hello', punctuation: ',' },
            { begin_time: 1200, end_time: 2500, text: ' world', punctuation: '!' },
          ],
        },
      },
    });

    expect(cues).toEqual([
      { idx: 0, fromMs: 100, toMs: 1200, content: 'Hello,' },
      { idx: 1, fromMs: 1200, toMs: 2500, content: 'world!' },
    ]);
  });

  it('avoids dropping sentence content when a subset of word timings is invalid, using sentence timing instead', () => {
    const cues = toCues({
      output: {
        sentence: {
          begin_time: 100,
          end_time: 3000,
          text: '第一 第二 第三',
          words: [
            { begin_time: 100, end_time: 1000, text: '第一', punctuation: '' },
            // Second word has missing/invalid zero timing
            { begin_time: 0, end_time: 0, text: '第二', punctuation: '' },
            { begin_time: 2000, end_time: 3000, text: '第三', punctuation: '' },
          ],
        },
      },
    });

    // Must not drop "第二" by discarding words and losing text; falls back to full sentence timing
    expect(cues).toEqual([
      {
        idx: 0,
        fromMs: 100,
        toMs: 3000,
        content: '第一 第二 第三',
      },
    ]);
  });

  it('rejects non-finite timestamps (Infinity / NaN)', () => {
    const cues = toCues({
      output: {
        sentence: [
          { begin_time: Number.POSITIVE_INFINITY, end_time: 2000, text: '无穷大起始' },
          { begin_time: 100, end_time: Number.NaN, text: 'NaN 结束' },
          { begin_time: 500, end_time: 1500, text: '有限时间' },
        ],
      },
    });

    expect(cues).toEqual([
      { idx: 0, fromMs: 500, toMs: 1500, content: '有限时间' },
    ]);
  });

  it('supports plural output.sentences array', () => {
    const cues = toCues({
      output: {
        sentences: [
          { begin_time: 200, end_time: 800, text: '复数句子属性' },
        ],
      },
    });

    expect(cues).toEqual([
      { idx: 0, fromMs: 200, toMs: 800, content: '复数句子属性' },
    ]);
  });

  it('provides safe bounded 1-second fallback cue when only untimed text is present', () => {
    const cues = toCues(
      {
        output: {
          text: '只有纯文本结果',
        },
      },
      5000,
    );

    expect(cues).toEqual([
      {
        idx: 0,
        fromMs: 5000,
        toMs: 6000, // strictly bounded 1s fallback, no multi-minute invention
        content: '只有纯文本结果',
      },
    ]);
  });

  it('returns empty array on empty or malformed response without throwing', () => {
    expect(toCues({})).toEqual([]);
    expect(toCues(null)).toEqual([]);
    expect(toCues(undefined)).toEqual([]);
    expect(toCues({ output: {} })).toEqual([]);
    expect(toCues({ output: { text: '   ' } })).toEqual([]);
  });

  it('drops zero-duration, negative range, and whitespace cues', () => {
    const cues = toCues({
      output: {
        sentence: [
          { begin_time: 100, end_time: 100, text: '零时长' },
          { begin_time: 500, end_time: 300, text: '倒退时长' },
          { begin_time: 1000, end_time: 2000, text: '   ' },
          { begin_time: 2000, end_time: 3000, text: '有效内容' },
        ],
      },
    });

    expect(cues).toEqual([
      { idx: 0, fromMs: 2000, toMs: 3000, content: '有效内容' },
    ]);
  });
});

describe('transcribe execution & error handling', () => {
  const defaultSettings: AsrSettings = {
    enabled: true,
    baseURL: 'https://dashscope.aliyuncs.com',
    apiKey: 'sk-dashscope-secret',
    model: 'qwen-audio-3.0-asr-flash',
    language: 'auto',
  };

  const sampleBlob = new Blob(['mock-audio-data'], { type: 'audio/webm;codecs=opus' });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('throws Bailian Chinese error copy when model is missing', async () => {
    await expect(
      transcribe({ ...defaultSettings, model: '   ' }, { blob: sampleBlob, filename: 'slice.webm' }),
    ).rejects.toThrow('还没有填百炼语音识别的模型名。');
  });

  it('sends correct JSON headers, bearer auth, and no X-DashScope-Async', async () => {
    let capturedHeaders: Record<string, string> = {};
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      return {
        ok: true,
        json: async () => ({
          output: { text: 'ok' },
        }),
      };
    }));

    await transcribe(defaultSettings, { blob: sampleBlob, filename: 'slice.webm' });

    expect(capturedHeaders['Content-Type']).toBe('application/json');
    expect(capturedHeaders['X-DashScope-SSE']).toBe('disable');
    expect(capturedHeaders['Authorization']).toBe('Bearer sk-dashscope-secret');
    expect(capturedHeaders['X-DashScope-Async']).toBeUndefined();
  });

  it('omits language_hints when language is auto or undefined, and sets zh/en hints', async () => {
    let capturedParams: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string);
      capturedParams = body.parameters;
      return {
        ok: true,
        json: async () => ({ output: { text: 'ok' } }),
      };
    }));

    // auto language -> omit
    await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
      { language: 'auto' },
    );
    expect(capturedParams.language_hints).toBeUndefined();
    expect(JSON.stringify(capturedParams)).not.toContain('auto');

    // undefined language -> omit
    await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
      {},
    );
    expect(capturedParams.language_hints).toBeUndefined();

    // zh -> ['zh']
    await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
      { language: 'zh' },
    );
    expect(capturedParams.language_hints).toEqual(['zh']);

    // en -> ['en']
    await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
      { language: 'en' },
    );
    expect(capturedParams.language_hints).toEqual(['en']);
  });

  it('extracts structured Bailian error and classifies fatal vs 429 transient', async () => {
    // 400 Bad Request with Bailian code and message
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ code: 'InvalidParameter', message: 'Audio duration too long' }),
    }));

    const err400 = await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
    ).catch((e) => e);

    expect(err400).toBeInstanceOf(AsrHttpError);
    expect(err400.status).toBe(400);
    expect(err400.isFatal).toBe(true);
    expect(err400.message).toContain('InvalidParameter: Audio duration too long');

    // 401 Unauthorized
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ code: 'InvalidApiKey', message: 'API key is invalid' }),
    }));

    const err401 = await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
    ).catch((e) => e);
    expect(err401).toBeInstanceOf(AsrHttpError);
    expect(err401.isFatal).toBe(true);

    // 429 Rate Limit Exceeded -> isFatal must be false (transient)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({ code: 'RateLimitExceeded', message: 'Requests throttled' }),
    }));

    const err429 = await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
    ).catch((e) => e);

    expect(err429).toBeInstanceOf(AsrHttpError);
    expect(err429.status).toBe(429);
    expect(err429.isFatal).toBe(false);

    // HTTP 500 Internal Server Error -> isFatal must be false
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 500,
      text: async () => 'Internal Server Error',
    }));

    const err500 = await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
    ).catch((e) => e);
    expect(err500).toBeInstanceOf(AsrHttpError);
    expect(err500.status).toBe(500);
    expect(err500.isFatal).toBe(false);

    // HTTP 200 with structured Bailian error code
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ status_code: 400, code: 'DataInspectionFailed', message: 'Content rejected' }),
    }));

    const err200Code = await transcribe(
      defaultSettings,
      { blob: sampleBlob, filename: 'slice.webm' },
    ).catch((e) => e);

    expect(err200Code).toBeInstanceOf(AsrHttpError);
    expect(err200Code.status).toBe(400);
    expect(err200Code.isFatal).toBe(true);
    expect(err200Code.message).toContain('DataInspectionFailed: Content rejected');
  });

  it('respects caller abort signal before preparation', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('用户主动中止', 'AbortError'));

    await expect(
      transcribe(
        defaultSettings,
        { blob: sampleBlob, filename: 'slice.webm' },
        { signal: controller.signal },
      ),
    ).rejects.toThrow('用户主动中止');
  });

  it('enforces deadline timeout covering preparation and network exchange', async () => {
    vi.stubGlobal('fetch', vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted', 'AbortError'));
          });
        }),
    ));

    await expect(
      transcribe(
        defaultSettings,
        { blob: sampleBlob, filename: 'slice.webm' },
        { timeoutMs: 50 },
      ),
    ).rejects.toThrow('语音识别接口 0 秒内没有响应。');
  });

  describe('abort-aware preparation & deadline handling', () => {
    it('(1) user abort rejects transcribe before prep resolves, preserving caller abort reason', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const unresolvedBlob = {
        size: 1024,
        type: 'audio/webm',
        arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
      } as unknown as Blob;

      const controller = new AbortController();
      const callerReason = new DOMException('用户在准备阶段主动中止', 'AbortError');

      const transcribePromise = transcribe(
        defaultSettings,
        { blob: unresolvedBlob, filename: 'slice.webm' },
        { signal: controller.signal },
      );

      // Promptly abort while arrayBuffer prep is still pending
      controller.abort(callerReason);

      await expect(transcribePromise).rejects.toThrow('用户在准备阶段主动中止');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('(2) deadline rejects before prep resolves with configured Chinese timeout message', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const unresolvedBlob = {
        size: 1024,
        type: 'audio/webm',
        arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
      } as unknown as Blob;

      const transcribePromise = transcribe(
        defaultSettings,
        { blob: unresolvedBlob, filename: 'slice.webm' },
        { timeoutMs: 50 },
      );

      await expect(transcribePromise).rejects.toThrow('语音识别接口 0 秒内没有响应。');
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('(3) resolving prep later cannot call fetch, and late rejection causes no unhandled rejection', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      // Part A: resolving prep later cannot call fetch or mutate state
      let resolvePrep!: (buf: ArrayBuffer) => void;
      const controlledBlob = {
        size: 1024,
        type: 'audio/webm',
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) => {
            resolvePrep = resolve;
          }),
      } as unknown as Blob;

      const controller = new AbortController();
      const callerReason = new DOMException('用户取消', 'AbortError');

      const transcribePromise = transcribe(
        defaultSettings,
        { blob: controlledBlob, filename: 'slice.webm' },
        { signal: controller.signal },
      );

      controller.abort(callerReason);
      await expect(transcribePromise).rejects.toThrow('用户取消');

      // Late resolution after transcribe already rejected
      resolvePrep(new ArrayBuffer(1024));
      // Yield to the event loop to ensure any microtasks settle
      await new Promise((r) => setTimeout(r, 20));

      expect(fetchSpy).not.toHaveBeenCalled();

      // Part B: late prep rejection causes no unhandled rejection
      let rejectPrep!: (err: unknown) => void;
      const rejectingBlob = {
        size: 1024,
        type: 'audio/webm',
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((_resolve, reject) => {
            rejectPrep = reject;
          }),
      } as unknown as Blob;

      let unhandledCaught = false;
      const onUnhandledRejection = () => {
        unhandledCaught = true;
      };
      process.on('unhandledRejection', onUnhandledRejection);

      try {
        const controller2 = new AbortController();
        const transcribePromise2 = transcribe(
          defaultSettings,
          { blob: rejectingBlob, filename: 'slice.webm' },
          { signal: controller2.signal },
        );

        controller2.abort(new DOMException('用户再次取消', 'AbortError'));
        await expect(transcribePromise2).rejects.toThrow('用户再次取消');

        // Late rejection of prep promise
        rejectPrep(new Error('late prep failure'));
        await new Promise((r) => setTimeout(r, 20));

        expect(unhandledCaught).toBe(false);
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', onUnhandledRejection);
      }
    });

    it('readBlobArrayBufferWithSignal and blobToBase64 abort promptly when signal aborts during pending arrayBuffer', async () => {
      const controller = new AbortController();
      const pendingBlob = {
        size: 100,
        type: 'audio/webm',
        arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
      } as unknown as Blob;

      const base64Promise = blobToBase64(pendingBlob, controller.signal);
      controller.abort(new DOMException('base64 abort', 'AbortError'));

      await expect(base64Promise).rejects.toThrow('base64 abort');
    });
  });
});
