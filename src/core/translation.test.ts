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
});
