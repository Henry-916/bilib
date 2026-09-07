import { describe, expect, it } from 'vitest';
import { repairHistory, trimHistory } from './history';
import type { ChatMessage } from './openai-compat';

const user = (content: string): ChatMessage => ({ role: 'user', content });
const assistant = (content: string | null, ids: string[] = []): ChatMessage => ({
  role: 'assistant',
  content,
  ...(ids.length > 0
    ? {
        tool_calls: ids.map((id) => ({
          id,
          type: 'function' as const,
          function: { name: 'search_transcript', arguments: '{"query":"x"}' },
        })),
      }
    : {}),
});
const tool = (id: string, content: string): ChatMessage => ({
  role: 'tool',
  tool_call_id: id,
  name: 'search_transcript',
  content,
});

describe('repairHistory', () => {
  it('leaves a complete conversation alone', () => {
    const history = [user('hi'), assistant('hello')];
    expect(repairHistory(history)).toBe(history);
  });

  it('leaves a fully answered tool round alone', () => {
    const history = [user('hi'), assistant(null, ['a', 'b']), tool('a', '1'), tool('b', '2'), assistant('done')];
    expect(repairHistory(history)).toBe(history);
  });

  it('drops a tool round the abort interrupted before any result came back', () => {
    const history = [user('hi'), assistant('sure'), user('again'), assistant(null, ['a'])];
    expect(repairHistory(history)).toEqual([user('hi'), assistant('sure'), user('again')]);
  });

  it('drops a partially answered round — one missing result is enough', () => {
    const history = [user('hi'), assistant(null, ['a', 'b']), tool('a', '1')];
    expect(repairHistory(history)).toEqual([user('hi')]);
  });

  it('only judges the most recent round', () => {
    const history = [
      user('one'),
      assistant(null, ['a']),
      tool('a', '1'),
      assistant('answer'),
      user('two'),
      assistant(null, ['b']),
    ];
    expect(repairHistory(history)).toEqual(history.slice(0, 5));
  });
});

describe('trimHistory', () => {
  it('keeps everything that fits', () => {
    const history = [user('hi'), assistant('hello')];
    expect(trimHistory(history, 1000)).toEqual(history);
  });

  it('drops the oldest turns first', () => {
    const history = [
      user('a'.repeat(400)),
      assistant('b'.repeat(400)),
      user('c'.repeat(400)),
      assistant('d'.repeat(400)),
      user('short'),
      assistant('reply'),
    ];
    const kept = trimHistory(history, 210);
    expect(kept[0]).toEqual(user('c'.repeat(400)));
    expect(kept).toHaveLength(4);
  });

  it('never splits a tool round from its results', () => {
    const history = [
      user('old'),
      assistant('old reply'),
      user('new'),
      assistant(null, ['a']),
      tool('a', 'z'.repeat(4000)),
      assistant('final'),
    ];
    const kept = trimHistory(history, 100);
    expect(kept[0]).toEqual(user('new'));
    expect(kept.filter((m) => m.role === 'tool')).toHaveLength(1);
  });

  it('keeps the last turn even when it alone blows the budget', () => {
    const history = [user('old'), assistant('reply'), user('x'.repeat(40_000))];
    expect(trimHistory(history, 10)).toEqual([user('x'.repeat(40_000))]);
  });

  it('counts tool-call arguments, not just content', () => {
    const heavy: ChatMessage = {
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'a', type: 'function', function: { name: 'get_transcript', arguments: 'q'.repeat(4000) } },
      ],
    };
    const history = [user('old'), assistant('reply'), user('new'), heavy, tool('a', 'ok')];
    expect(trimHistory(history, 200)[0]).toEqual(user('new'));
  });
});
