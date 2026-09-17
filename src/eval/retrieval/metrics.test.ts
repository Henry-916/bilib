import { describe, expect, it } from 'vitest';
import { aggregate, evaluateJudgements, recallAtK, reciprocalRankAtK, scoreQuery } from './metrics';

describe('retrieval metrics', () => {
  it('recall@k counts distinct relevant ids inside the cutoff', () => {
    const retrieved = ['a', 'x', 'b', 'y', 'z', 'c'];
    expect(recallAtK(retrieved, ['a', 'b', 'c'], 5)).toBeCloseTo(2 / 3);
    expect(recallAtK(retrieved, ['a', 'b', 'c'], 10)).toBe(1);
    expect(recallAtK(retrieved, ['q'], 10)).toBe(0);
    expect(recallAtK([], ['a'], 5)).toBe(0);
    expect(recallAtK(['a', 'a'], ['a', 'a', 'b'], 5)).toBe(0.5);
    expect(() => recallAtK(['a'], [], 5)).toThrow();
  });

  it('reciprocal rank uses the first relevant id within the cutoff', () => {
    expect(reciprocalRankAtK(['a', 'b'], ['a'], 10)).toBe(1);
    expect(reciprocalRankAtK(['x', 'y', 'b', 'a'], ['a', 'b'], 10)).toBeCloseTo(1 / 3);
    expect(reciprocalRankAtK(['x', 'y', 'b'], ['b'], 2)).toBe(0);
    expect(reciprocalRankAtK([], ['b'], 10)).toBe(0);
  });

  it('scores answerable and no-answer queries separately', () => {
    expect(scoreQuery({ id: 'q', categories: [], relevant: ['a'], retrieved: ['x', 'a'] })).toMatchObject({
      answerable: true,
      recallAt5: 1,
      recallAt10: 1,
      mrrAt10: 0.5,
      noHitCorrect: null,
    });
    expect(scoreQuery({ id: 'n1', categories: [], relevant: [], retrieved: [] })).toMatchObject({
      answerable: false,
      recallAt5: null,
      noHitCorrect: true,
    });
    expect(scoreQuery({ id: 'n2', categories: [], relevant: [], retrieved: ['x'] }).noHitCorrect).toBe(false);
  });

  it('aggregates means over answerable queries and no-hit accuracy over no-answer queries, per category', () => {
    const result = evaluateJudgements([
      { id: '1', categories: ['exact', 'chinese'], relevant: ['a'], retrieved: ['a'] },
      { id: '2', categories: ['exact'], relevant: ['a', 'b'], retrieved: ['x', 'x', 'x', 'x', 'x', 'b'] },
      { id: '3', categories: ['no-answer', 'chinese'], relevant: [], retrieved: [] },
      { id: '4', categories: ['no-answer'], relevant: [], retrieved: ['z'] },
    ]);
    expect(result.overall).toEqual({
      queries: 4,
      answerable: 2,
      noAnswer: 2,
      recallAt5: 0.5, // (1 + 0) / 2
      recallAt10: 0.75, // (1 + 0.5) / 2
      mrrAt10: (1 + 1 / 6) / 2,
      noHitAccuracy: 0.5,
    });
    expect(result.byCategory.exact).toMatchObject({ queries: 2, recallAt10: 0.75, noHitAccuracy: null });
    expect(result.byCategory.chinese).toMatchObject({ queries: 2, answerable: 1, recallAt5: 1, noHitAccuracy: 1 });
    expect(result.byCategory['no-answer']).toMatchObject({ recallAt5: null, mrrAt10: null, noHitAccuracy: 0.5 });
    expect(Object.keys(result.byCategory)).toEqual(['chinese', 'exact', 'no-answer']);
  });

  it('an empty set of scores has null means', () => {
    expect(aggregate([])).toEqual({
      queries: 0,
      answerable: 0,
      noAnswer: 0,
      recallAt5: null,
      recallAt10: null,
      mrrAt10: null,
      noHitAccuracy: null,
    });
  });
});
