import { describe, expect, it } from 'vitest';
import {
  activeCueIndex,
  cuesInRange,
  cuesToText,
  estimateTokens,
  formatTimestamp,
  parseTimestamp,
  windowCues,
  type Cue,
} from './transcript';

const cue = (idx: number, fromMs: number, toMs: number, content = `c${idx}`): Cue => ({
  idx,
  fromMs,
  toMs,
  content,
});

const sample: Cue[] = [cue(0, 0, 1000), cue(1, 1000, 2000), cue(2, 5000, 6000)];

describe('formatTimestamp / parseTimestamp', () => {
  it('formats under and over an hour', () => {
    expect(formatTimestamp(12_345)).toBe('00:12');
    expect(formatTimestamp(62_000)).toBe('01:02');
    expect(formatTimestamp(3_723_000)).toBe('1:02:03');
  });

  it('clamps negatives to zero', () => {
    expect(formatTimestamp(-5)).toBe('00:00');
  });

  it('round-trips through parseTimestamp', () => {
    for (const ms of [0, 12_000, 62_000, 3_723_000]) {
      expect(parseTimestamp(formatTimestamp(ms))).toBe(ms);
    }
  });

  it('rejects malformed timestamps', () => {
    expect(parseTimestamp('12')).toBeNull();
    expect(parseTimestamp('abc')).toBeNull();
  });
});

describe('cuesInRange', () => {
  it('includes cues that overlap the window at either edge', () => {
    expect(cuesInRange(sample, 1500, 5500).map((c) => c.idx)).toEqual([1, 2]);
  });

  it('excludes cues that merely touch the boundary', () => {
    expect(cuesInRange(sample, 1000, 2000).map((c) => c.idx)).toEqual([1]);
  });
});

describe('activeCueIndex', () => {
  it('finds the covering cue', () => {
    expect(activeCueIndex(sample, 1500)).toBe(1);
  });

  it('returns the last started cue inside a gap', () => {
    expect(activeCueIndex(sample, 3000)).toBe(1);
  });

  it('returns -1 before the first cue', () => {
    expect(activeCueIndex([cue(0, 500, 1000)], 0)).toBe(-1);
  });
});

describe('windowCues', () => {
  it('never splits a cue and starts a new window past the limit', () => {
    const cues = [cue(0, 0, 1000), cue(1, 1000, 2000), cue(2, 2000, 3000)];
    const windows = windowCues(cues, 2000);
    expect(windows.map((w) => w.map((c) => c.idx))).toEqual([[0, 1], [2]]);
  });

  it('keeps an over-long single cue in its own window rather than dropping it', () => {
    const windows = windowCues([cue(0, 0, 99_000)], 2000);
    expect(windows).toEqual([[cue(0, 0, 99_000)]]);
  });

  it('returns no windows for an empty transcript', () => {
    expect(windowCues([], 1000)).toEqual([]);
  });
});

describe('cuesToText', () => {
  it('prefixes timestamps by default and omits them on request', () => {
    expect(cuesToText([cue(0, 62_000, 63_000, 'hi')])).toBe('[01:02] hi');
    expect(cuesToText([cue(0, 62_000, 63_000, 'hi')], false)).toBe('hi');
  });
});

describe('estimateTokens', () => {
  it('counts CJK heavier than latin', () => {
    expect(estimateTokens('你好世界')).toBe(4);
    expect(estimateTokens('abcd')).toBe(1);
  });
});
