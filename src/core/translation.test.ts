import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  buildTranslationPrompt,
  parseTranslationResponse,
  batchTranslate,
} from './translation';
import type { Cue, VideoRef } from './transcript';
import type { Provider } from './messaging';
import * as openaiCompat from '@/llm/openai-compat';

describe('translation engine', () => {
  const mockCues: Cue[] = [
    { idx: 0, fromMs: 0, toMs: 1000, content: 'Hello' },
    { idx: 1, fromMs: 1000, toMs: 2000, content: 'World' },
    { idx: 2, fromMs: 2000, toMs: 3000, content: 'TypeScript' },
  ];

  const mockProvider: Provider = {
    id: 'p1',
    name: 'Test',
    baseURL: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
  };

  const mockVideo: VideoRef = {
    tid: 'youtube',
    vid: 'abc12345',
  };

  it('builds system prompt and numbered user input', () => {
    const messages = buildTranslationPrompt(mockCues, 'zh-CN');
    expect(messages).toHaveLength(2);
    expect(messages[0]!.role).toBe('system');
    expect(messages[0]!.content).toContain('zh-CN');
    expect(messages[1]!.role).toBe('user');
    expect(messages[1]!.content).toContain('[0] Hello');
    expect(messages[1]!.content).toContain('[1] World');
  });

  it('parses translation responses accurately', () => {
    const response = `[0] 你好\n[1]: 世界\n[2] - 微软TypeScript`;
    const map = parseTranslationResponse(response);
    expect(map.get(0)).toBe('你好');
    expect(map.get(1)).toBe('世界');
    expect(map.get(2)).toBe('微软TypeScript');
  });

  it('translates in batches and reports progress', async () => {
    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async (_p, messages) => {
      const userMessage = messages.find((m) => m.role === 'user');
      const userContent = typeof userMessage?.content === 'string' ? userMessage.content : '';
      if (userContent.includes('[0]')) {
        return {
          content: '[0] 你好\n[1] 世界',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      } else {
        return {
          content: '[2] 类型系统',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      }
    });

    const progressCalls: Array<{ done: number; total: number }> = [];

    const result = await batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', {
      batchSize: 2,
      onProgress: (done, total) => progressCalls.push({ done, total }),
    });

    expect(result.vid).toBe('abc12345');
    expect(result.lang).toBe('zh-CN');
    expect(result.cues).toHaveLength(3);
    expect(result.cues[0]!.content).toBe('你好');
    expect(result.cues[1]!.content).toBe('世界');
    expect(result.cues[2]!.content).toBe('类型系统');

    expect(progressCalls).toEqual([
      { done: 2, total: 3 },
      { done: 3, total: 3 },
    ]);
  });

  it('rejects translation when a chunk has incomplete termination (bare EOF)', async () => {
    vi.spyOn(openaiCompat, 'streamChat').mockResolvedValueOnce({
      content: '[0] 你好',
      reasoning: '',
      toolCalls: [],
      finishReason: null,
      termination: { reason: 'incomplete', ok: false, message: '响应流异常中断' },
    });

    await expect(
      batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', { batchSize: 2 }),
    ).rejects.toThrow(/未完整完成/);
  });

  it('rejects translation when finish_reason is length', async () => {
    vi.spyOn(openaiCompat, 'streamChat').mockResolvedValueOnce({
      content: '[0] 你好',
      reasoning: '',
      toolCalls: [],
      finishReason: 'length',
      termination: { reason: 'length', ok: false, message: '达到最大长度' },
    });

    await expect(
      batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', { batchSize: 2 }),
    ).rejects.toThrow(/未完整完成/);
  });

  it('accepts translation when ending in DONE-only', async () => {
    vi.spyOn(openaiCompat, 'streamChat').mockResolvedValue({
      content: '[0] 你好\n[1] 世界\n[2] 类型系统',
      reasoning: '',
      toolCalls: [],
      finishReason: null,
      sawDone: true,
      termination: { reason: 'done', ok: true },
    });

    const result = await batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', {
      batchSize: 5,
    });
    expect(result.cues).toHaveLength(3);
    expect(result.cues[0]!.content).toBe('你好');
  });

  it('never silently fills missing row with source text; retries only missing rows and succeeds', async () => {
    let callCount = 0;
    const requestedBodies: string[] = [];

    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async (_p, messages) => {
      callCount++;
      const userMessage = messages.find((m) => m.role === 'user');
      const text = typeof userMessage?.content === 'string' ? userMessage.content : '';
      requestedBodies.push(text);

      if (callCount === 1) {
        // Omits cue [1]
        return {
          content: '[0] 你好\n[2] 类型系统',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      }
      // Retry round 1: should ONLY receive cue [1]
      return {
        content: '[1] 世界',
        reasoning: '',
        toolCalls: [],
        finishReason: 'stop',
        termination: { reason: 'stop', ok: true },
      };
    });

    const result = await batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', {
      batchSize: 3,
    });

    expect(callCount).toBe(2);
    // First call asked for [0], [1], [2]
    expect(requestedBodies[0]).toContain('[0] Hello');
    expect(requestedBodies[0]).toContain('[1] World');
    expect(requestedBodies[0]).toContain('[2] TypeScript');
    // Retry round 1 includes neighboring cues marked as context-only
    expect(requestedBodies[1]).toContain('[CONTEXT] [0] Hello');
    expect(requestedBodies[1]).toContain('[CONTEXT] [2] TypeScript');
    // Lines to translate section asks ONLY for missing [1]
    const linesToTranslateSection = requestedBodies[1]!.split('Lines to translate:\n')[1]!;
    expect(linesToTranslateSection).toContain('[1] World');
    expect(linesToTranslateSection).not.toContain('[0] Hello');
    expect(linesToTranslateSection).not.toContain('[2] TypeScript');

    // All cues translated, never filled with source 'World'
    expect(result.cues).toHaveLength(3);
    expect(result.cues[0]!.content).toBe('你好');
    expect(result.cues[1]!.content).toBe('世界');
    expect(result.cues[2]!.content).toBe('类型系统');
  });

  it('fails with count when retries are exhausted and never fills with source', async () => {
    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async () => {
      // Model stubbornly never translates [1]
      return {
        content: '[0] 你好\n[2] 类型系统',
        reasoning: '',
        toolCalls: [],
        finishReason: 'stop',
        termination: { reason: 'stop', ok: true },
      };
    });

    await expect(
      batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', { batchSize: 3 }),
    ).rejects.toThrow(/1 行字幕/);
  });

  it('treats duplicate IDs, empty text, and unknown IDs as invalid and retries only them', async () => {
    let callCount = 0;
    const requestedBodies: string[] = [];

    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async (_p, messages) => {
      callCount++;
      const userMessage = messages.find((m) => m.role === 'user');
      const text = typeof userMessage?.content === 'string' ? userMessage.content : '';
      requestedBodies.push(text);

      if (callCount === 1) {
        // [0] valid, [1] empty text, [2] duplicate, [999] unknown
        return {
          content: '[0] 你好\n[1]\n[2] 重复A\n[2] 重复B\n[999] 异次元字幕',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      }
      // Retry round 1 for [1] and [2]
      return {
        content: '[1] 世界\n[2] 类型系统',
        reasoning: '',
        toolCalls: [],
        finishReason: 'stop',
        termination: { reason: 'stop', ok: true },
      };
    });

    const result = await batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', {
      batchSize: 3,
    });

    expect(callCount).toBe(2);
    expect(requestedBodies[1]).toContain('[CONTEXT] [0] Hello');
    const retryLinesToTranslate = requestedBodies[1]!.split('Lines to translate:\n')[1]!;
    expect(retryLinesToTranslate).toContain('[1] World');
    expect(retryLinesToTranslate).toContain('[2] TypeScript');
    expect(retryLinesToTranslate).not.toContain('[0] Hello');

    expect(result.cues[0]!.content).toBe('你好');
    expect(result.cues[1]!.content).toBe('世界');
    expect(result.cues[2]!.content).toBe('类型系统');
  });

  it('correctly matches unordered and non-contiguous cue IDs', async () => {
    const nonContiguousCues: Cue[] = [
      { idx: 5, fromMs: 5000, toMs: 6000, content: 'Five' },
      { idx: 12, fromMs: 12000, toMs: 13000, content: 'Twelve' },
      { idx: 30, fromMs: 30000, toMs: 31000, content: 'Thirty' },
    ];

    vi.spyOn(openaiCompat, 'streamChat').mockResolvedValue({
      // Model returns lines in reverse/unordered sequence
      content: '[30] 三十\n[5] 五\n[12] 十二',
      reasoning: '',
      toolCalls: [],
      finishReason: 'stop',
      termination: { reason: 'stop', ok: true },
    });

    const result = await batchTranslate(mockProvider, mockVideo, nonContiguousCues, 'zh-CN', {
      batchSize: 3,
    });

    expect(result.cues[0]).toEqual({ idx: 5, fromMs: 5000, toMs: 6000, content: '五' });
    expect(result.cues[1]).toEqual({ idx: 12, fromMs: 12000, toMs: 13000, content: '十二' });
    expect(result.cues[2]).toEqual({ idx: 30, fromMs: 30000, toMs: 31000, content: '三十' });
  });

  it('accepts legal source-identical translated text', async () => {
    const brandCues: Cue[] = [
      { idx: 0, fromMs: 0, toMs: 1000, content: 'TypeScript' },
      { idx: 1, fromMs: 1000, toMs: 2000, content: 'React' },
    ];

    vi.spyOn(openaiCompat, 'streamChat').mockResolvedValue({
      // Proper nouns identical to source text
      content: '[0] TypeScript\n[1] React',
      reasoning: '',
      toolCalls: [],
      finishReason: 'stop',
      termination: { reason: 'stop', ok: true },
    });

    const result = await batchTranslate(mockProvider, mockVideo, brandCues, 'zh-CN', {
      batchSize: 2,
    });

    expect(result.cues[0]!.content).toBe('TypeScript');
    expect(result.cues[1]!.content).toBe('React');
  });

  it('handles cancellation during retry immediately', async () => {
    const controller = new AbortController();
    let callCount = 0;

    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async (_p, _m, _t, handlers) => {
      callCount++;
      if (callCount === 1) {
        return {
          content: '[0] 你好', // misses [1] and [2]
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      }
      // Abort during retry round 1
      controller.abort();
      if (handlers?.signal?.aborted) {
        throw new DOMException('已中止', 'AbortError');
      }
      return {
        content: '[1] 世界\n[2] 类型系统',
        reasoning: '',
        toolCalls: [],
        finishReason: 'stop',
        termination: { reason: 'stop', ok: true },
      };
    });

    await expect(
      batchTranslate(mockProvider, mockVideo, mockCues, 'zh-CN', {
        batchSize: 3,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('inspects prompt messages to prove retry includes adjacent source context and does not ask for passed-row IDs', async () => {
    const fiveCues: Cue[] = [
      { idx: 10, fromMs: 10000, toMs: 11000, content: 'Ten' },
      { idx: 20, fromMs: 20000, toMs: 21000, content: 'Twenty' },
      { idx: 30, fromMs: 30000, toMs: 31000, content: 'Thirty' },
      { idx: 40, fromMs: 40000, toMs: 41000, content: 'Forty' },
      { idx: 50, fromMs: 50000, toMs: 51000, content: 'Fifty' },
    ];

    let capturedMessages: openaiCompat.ChatMessage[][] = [];
    let callCount = 0;

    vi.spyOn(openaiCompat, 'streamChat').mockImplementation(async (_p, messages) => {
      callCount++;
      capturedMessages.push(messages);

      if (callCount === 1) {
        // Omits only cue [30]
        return {
          content: '[10] 十\n[20] 二十\n[40] 四十\n[50] 五十',
          reasoning: '',
          toolCalls: [],
          finishReason: 'stop',
          termination: { reason: 'stop', ok: true },
        };
      }
      return {
        content: '[30] 三十',
        reasoning: '',
        toolCalls: [],
        finishReason: 'stop',
        termination: { reason: 'stop', ok: true },
      };
    });

    await batchTranslate(mockProvider, mockVideo, fiveCues, 'zh-CN', { batchSize: 5 });

    expect(callCount).toBe(2);
    const retryMessages = capturedMessages[1]!;
    const systemPrompt = retryMessages.find((m) => m.role === 'system')?.content as string;
    const userPrompt = retryMessages.find((m) => m.role === 'user')?.content as string;

    // System prompt instructs [CONTEXT] handling
    expect(systemPrompt).toContain('[CONTEXT]');

    // User prompt marks immediate neighbors [20] and [40] as context-only
    expect(userPrompt).toContain('Context lines (reference only, do not translate):');
    expect(userPrompt).toContain('[CONTEXT] [20] Twenty');
    expect(userPrompt).toContain('[CONTEXT] [40] Forty');

    // Lines to translate asks ONLY for missing [30]
    const translateSection = userPrompt.split('Lines to translate:\n')[1]!;
    expect(translateSection).toContain('[30] Thirty');
    expect(translateSection).not.toContain('[10] Ten');
    expect(translateSection).not.toContain('[20] Twenty');
    expect(translateSection).not.toContain('[40] Forty');
    expect(translateSection).not.toContain('[50] Fifty');
  });
});
