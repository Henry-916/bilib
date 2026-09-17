/**
 * Retrieval quality metrics. Everything here works on ranked id lists and
 * relevance labels only, so any retriever (lexical today, hybrid later) can be
 * scored by the same code.
 */

export interface QueryJudgement {
  id: string;
  categories: readonly string[];
  /** Relevant ids; empty for a query that should return nothing. */
  relevant: readonly string[];
  /** Retrieved ids in rank order. */
  retrieved: readonly string[];
}

export interface QueryScore {
  id: string;
  answerable: boolean;
  recallAt5: number | null;
  recallAt10: number | null;
  mrrAt10: number | null;
  /** For no-answer queries: whether nothing was retrieved. */
  noHitCorrect: boolean | null;
  retrievedCount: number;
}

export interface AggregateMetrics {
  queries: number;
  answerable: number;
  noAnswer: number;
  /** Means over answerable queries; null when there are none. */
  recallAt5: number | null;
  recallAt10: number | null;
  mrrAt10: number | null;
  /** Share of no-answer queries that retrieved nothing; null when there are none. */
  noHitAccuracy: number | null;
}

/** Fraction of relevant ids found in the top `k` retrieved ids. */
export function recallAtK(retrieved: readonly string[], relevant: readonly string[], k: number): number {
  const relevantSet = new Set(relevant);
  if (relevantSet.size === 0) throw new Error('recallAtK requires at least one relevant id');
  const top = new Set(retrieved.slice(0, k));
  let found = 0;
  for (const id of relevantSet) if (top.has(id)) found += 1;
  return found / relevantSet.size;
}

/** 1 / rank of the first relevant id within the top `k`, or 0. */
export function reciprocalRankAtK(retrieved: readonly string[], relevant: readonly string[], k: number): number {
  const relevantSet = new Set(relevant);
  const limit = Math.min(k, retrieved.length);
  for (let index = 0; index < limit; index += 1) {
    if (relevantSet.has(retrieved[index]!)) return 1 / (index + 1);
  }
  return 0;
}

export function scoreQuery(judgement: QueryJudgement): QueryScore {
  const answerable = judgement.relevant.length > 0;
  if (!answerable) {
    return {
      id: judgement.id,
      answerable,
      recallAt5: null,
      recallAt10: null,
      mrrAt10: null,
      noHitCorrect: judgement.retrieved.length === 0,
      retrievedCount: judgement.retrieved.length,
    };
  }
  return {
    id: judgement.id,
    answerable,
    recallAt5: recallAtK(judgement.retrieved, judgement.relevant, 5),
    recallAt10: recallAtK(judgement.retrieved, judgement.relevant, 10),
    mrrAt10: reciprocalRankAtK(judgement.retrieved, judgement.relevant, 10),
    noHitCorrect: null,
    retrievedCount: judgement.retrieved.length,
  };
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function aggregate(scores: readonly QueryScore[]): AggregateMetrics {
  const answerable = scores.filter((score) => score.answerable);
  const noAnswer = scores.filter((score) => !score.answerable);
  return {
    queries: scores.length,
    answerable: answerable.length,
    noAnswer: noAnswer.length,
    recallAt5: mean(answerable.map((score) => score.recallAt5!)),
    recallAt10: mean(answerable.map((score) => score.recallAt10!)),
    mrrAt10: mean(answerable.map((score) => score.mrrAt10!)),
    noHitAccuracy: mean(noAnswer.map((score) => (score.noHitCorrect ? 1 : 0))),
  };
}

/** Overall metrics plus one aggregate per category (a query counts in each of its categories). */
export function evaluateJudgements(judgements: readonly QueryJudgement[]): {
  perQuery: QueryScore[];
  overall: AggregateMetrics;
  byCategory: Record<string, AggregateMetrics>;
} {
  const perQuery = judgements.map(scoreQuery);
  const byCategoryScores = new Map<string, QueryScore[]>();
  judgements.forEach((judgement, index) => {
    for (const category of judgement.categories) {
      const list = byCategoryScores.get(category) ?? [];
      list.push(perQuery[index]!);
      byCategoryScores.set(category, list);
    }
  });
  const byCategory: Record<string, AggregateMetrics> = {};
  for (const [category, scores] of [...byCategoryScores.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    byCategory[category] = aggregate(scores);
  }
  return { perQuery, overall: aggregate(perQuery), byCategory };
}
