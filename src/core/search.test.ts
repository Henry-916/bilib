import { describe, it, expect } from 'vitest';
import { searchTranscript } from './search';
import type { Cue } from './transcript';

describe('searchTranscript', () => {
  const sampleCues: Cue[] = [
    { idx: 0, fromMs: 0, toMs: 1500, content: 'Hello everyone, welcome to the course.' },
    { idx: 1, fromMs: 1500, toMs: 4000, content: 'Today we will discuss Machine Learning algorithms.' },
    { idx: 2, fromMs: 4000, toMs: 7000, content: 'Specifically, deep learning and neural networks.' },
    { idx: 3, fromMs: 7000, toMs: 9000, content: 'Machine learning is fascinating.' },
  ];

  it('returns empty array when query is empty or only whitespace', () => {
    expect(searchTranscript(sampleCues, '')).toEqual([]);
    expect(searchTranscript(sampleCues, '   ')).toEqual([]);
  });

  it('finds matches case-insensitively with accurate highlight indices', () => {
    const results = searchTranscript(sampleCues, 'learning');
    expect(results).toHaveLength(3);

    expect(results[0]?.cue.idx).toBe(1);
    expect(results[0]?.matchIndices).toEqual([[30, 38]]);

    expect(results[1]?.cue.idx).toBe(2);
    expect(results[1]?.matchIndices).toEqual([[19, 27]]);

    expect(results[2]?.cue.idx).toBe(3);
    expect(results[2]?.matchIndices).toEqual([[8, 16]]);
  });

  it('respects limit parameter', () => {
    const results = searchTranscript(sampleCues, 'learning', 1);
    expect(results).toHaveLength(1);
  });

  it('returns empty array when no cues match', () => {
    const results = searchTranscript(sampleCues, 'quantum physics');
    expect(results).toHaveLength(0);
  });
});
