import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildTitlePrompt, cleanTitle, generateConversationTitle } from './title';
import * as openai from './openai-compat';

describe('cleanTitle', () => {
  it('keeps the first line and strips quotes, labels and trailing punctuation', () => {
    expect(cleanTitle('「高并发系统的扩展性」\n解释：……')).toBe('高并发系统的扩展性');
    expect(cleanTitle('标题：矩阵的特征值。')).toBe('矩阵的特征值');
    expect(cleanTitle('**LangChain 入门**')).toBe('LangChain 入门');
    expect(cleanTitle('<think>先想想</think>\n\n“梯度下降”')).toBe('梯度下降');
  });

  it('caps the length and rejects empty output', () => {
    expect(Array.from(cleanTitle('一'.repeat(40))!).length).toBe(20);
    expect(cleanTitle('  \n  ')).toBeNull();
    expect(cleanTitle('“”')).toBeNull();
  });
});

describe('generateConversationTitle', () => {
  afterEach(() => vi.restoreAllMocks());
  const provider = { id: 'p', name: 'p', baseURL: 'https://x', apiKey: 'k', model: 'm' };

  it('returns the cleaned model title', async () => {
    vi.spyOn(openai, 'streamChat').mockResolvedValue({
      content: '《LangChain 的记忆模块》',
      termination: { ok: true },
    } as unknown as Awaited<ReturnType<typeof openai.streamChat>>);
    await expect(generateConversationTitle(provider, '问题', '回答')).resolves.toBe('LangChain 的记忆模块');
  });

  it('returns null when the model fails, so the caller keeps the question text', async () => {
    vi.spyOn(openai, 'streamChat').mockRejectedValue(new Error('offline'));
    await expect(generateConversationTitle(provider, '问题', '回答')).resolves.toBeNull();
  });

  it('puts both sides of the first exchange in the prompt', () => {
    const prompt = buildTitlePrompt('什么是 RAG？', '检索增强生成……');
    expect(prompt).toContain('什么是 RAG？');
    expect(prompt).toContain('检索增强生成');
  });

  it('can name a conversation from the question alone', () => {
    const prompt = buildTitlePrompt('什么是 RAG？', '');
    expect(prompt).toContain('用户：什么是 RAG？');
    expect(prompt).not.toContain('助手：');
  });
});
