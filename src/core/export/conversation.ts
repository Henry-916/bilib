import type { Conversation } from '../messaging';

export function exportConversationMarkdown(
  conversation: Pick<Conversation, 'title'> & Partial<Conversation>,
  messages: Array<{ role: string; content: string }>,
  videoMeta?: { title?: string; url?: string },
): string {
  const lines: string[] = [];
  lines.push(`# 会话记录: ${conversation.title}`);
  if (videoMeta?.title) lines.push(`> 视频: ${videoMeta.title}`);
  if (videoMeta?.url) lines.push(`> 链接: ${videoMeta.url}`);
  if (conversation.createdAt) lines.push(`> 时间: ${new Date(conversation.createdAt).toLocaleString()}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const m of messages) {
    if (m.role === 'user') {
      lines.push(`### 👤 用户`);
      lines.push(m.content);
      lines.push('');
    } else if (m.role === 'assistant') {
      lines.push(`### 🤖 vSub Agent`);
      lines.push(m.content);
      lines.push('');
    }
  }

  return lines.join('\n');
}

export function exportConversationJson(
  conversation: Pick<Conversation, 'title'> & Partial<Conversation>,
  messages: Array<{ role: string; content: string }>,
): string {
  return JSON.stringify(
    {
      conversation,
      messages,
      exportedAt: Date.now(),
    },
    null,
    2,
  );
}
