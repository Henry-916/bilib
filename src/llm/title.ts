import type { Provider } from '@/core/messaging';
import { streamChat } from './openai-compat';

/** Longest title we keep; the prompt asks for far less. */
const MAX_TITLE_CHARS = 20;
/** A title is a nicety — never let it hang around after the answer is done. */
const TITLE_TIMEOUT_MS = 20_000;
/** Enough of the answer to know the topic without paying for all of it. */
const ANSWER_EXCERPT_CHARS = 800;

/**
 * The answer is optional: a draft's title is requested from the question alone
 * as the turn starts, so the conversation can be named while it is answered.
 */
export function buildTitlePrompt(question: string, answer: string): string {
  const excerpt = answer.trim().slice(0, ANSWER_EXCERPT_CHARS);
  return [
    excerpt
      ? '为下面这段对话起一个简短的中文标题，概括用户在问什么。'
      : '为下面这个提问起一个简短的中文标题，概括所问的内容。',
    '要求：不超过 12 个字；只输出标题本身，不要引号、书名号、句末标点或任何解释。',
    '',
    `用户：${question.trim()}`,
    ...(excerpt ? ['', `助手：${excerpt}`] : []),
  ].join('\n');
}

/** First non-empty line, stripped of wrapping quotes, markdown and trailing punctuation. */
export function cleanTitle(raw: string): string | null {
  const line = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!line) return null;
  const title = line
    .replace(/^(?:标题|title)\s*[:：]\s*/i, '')
    .replace(/^[#*\s]+|[*\s]+$/g, '')
    .replace(/^["'“”‘’「」『』《》【】]+|["'“”‘’「」『』《》【】]+$/g, '')
    .replace(/[。．.!！?？,，;；:：、]+$/, '')
    .trim();
  if (!title) return null;
  return Array.from(title).slice(0, MAX_TITLE_CHARS).join('');
}

/**
 * Asks the model for a short title summarising the first exchange. Returns
 * null on any failure so the caller can fall back to the question text.
 */
export async function generateConversationTitle(
  provider: Provider,
  question: string,
  answer: string,
): Promise<string | null> {
  try {
    const completion = await streamChat(
      provider,
      [{ role: 'user', content: buildTitlePrompt(question, answer) }],
      [],
      { signal: AbortSignal.timeout(TITLE_TIMEOUT_MS) },
    );
    if (!completion.termination.ok) return null;
    return cleanTitle(completion.content);
  } catch {
    return null;
  }
}
