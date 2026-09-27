import { describe, expect, it } from 'vitest';
import { formatConversationTime } from './ConversationDrawer';

describe('formatConversationTime', () => {
  const now = new Date(2026, 8, 24, 16, 0);

  it('names today and yesterday', () => {
    expect(formatConversationTime(new Date(2026, 8, 24, 14, 32).getTime(), now)).toBe('今天 14:32');
    expect(formatConversationTime(new Date(2026, 8, 24, 0, 0).getTime(), now)).toBe('今天 00:00');
    expect(formatConversationTime(new Date(2026, 8, 23, 22, 18).getTime(), now)).toBe('昨天 22:18');
  });

  it('drops the year within this year and the time before it', () => {
    expect(formatConversationTime(new Date(2026, 8, 20, 9, 12).getTime(), now)).toBe('9月20日 09:12');
    expect(formatConversationTime(new Date(2025, 11, 3, 8, 0).getTime(), now)).toBe('2025年12月3日');
  });
});
