import { describe, expect, it } from 'vitest';
import { toCues } from './transcribe';

describe('toCues', () => {
  it('converts segment seconds to integer milliseconds', () => {
    const cues = toCues({
      segments: [
        { start: 0, end: 2.5, text: ' 你好 ' },
        { start: 2.5, end: 5.25, text: '世界' },
      ],
    });
    expect(cues).toEqual([
      { idx: 0, fromMs: 0, toMs: 2500, content: '你好' },
      { idx: 1, fromMs: 2500, toMs: 5250, content: '世界' },
    ]);
  });

  it('shifts everything by the offset, for a slice of a longer recording', () => {
    const cues = toCues({ segments: [{ start: 1, end: 2, text: 'x' }] }, 60_000);
    expect(cues[0]).toMatchObject({ fromMs: 61_000, toMs: 62_000 });
  });

  it('drops empty and zero-length segments', () => {
    const cues = toCues({
      segments: [
        { start: 0, end: 1, text: '  ' },
        { start: 1, end: 1, text: 'instant' },
        { start: 2, end: 3, text: 'kept' },
      ],
    });
    expect(cues).toHaveLength(1);
    expect(cues[0]!.content).toBe('kept');
  });

  it('falls back to one cue when the gateway ignores verbose_json', () => {
    // Better a transcript with one useless timestamp than reporting that
    // recognition produced nothing at all.
    const cues = toCues({ text: '整段文字' });
    expect(cues).toHaveLength(1);
    expect(cues[0]!.content).toBe('整段文字');
  });

  it('returns nothing for an empty response', () => {
    expect(toCues({})).toEqual([]);
    expect(toCues({ text: '   ' })).toEqual([]);
  });
});
