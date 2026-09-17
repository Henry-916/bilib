import { createHash } from 'node:crypto';
import { REQUIRED_CATEGORIES, type EvalDataset } from './dataset';
import type { AggregateMetrics } from './metrics';
import type { QualityReport } from './run';

/**
 * The committed baseline JSON shape (`retrieval-eval-v1-*.json`): metrics
 * rounded to three decimals, categories in dataset order, and the queries
 * that missed or falsely hit. Shared by the baseline lock test and the
 * Hybrid comparison output so both files are produced the same way.
 */

export interface MetricSummary {
  recallAt5: number | null;
  recallAt10: number | null;
  mrrAt10: number | null;
  noHitAccuracy: number | null;
}

export interface QualitySummary {
  datasetVersion: string;
  datasetFingerprint: string;
  retriever: string;
  size: {
    projects: number;
    sources: number;
    chunks: number;
    queries: number;
    answerableQueries: number;
    noAnswerQueries: number;
  };
  cutoff: number;
  overall: MetricSummary;
  byCategory: Record<string, MetricSummary>;
  missesAt10: Array<{ queryId: string; query: string }>;
  noAnswerFalseHits: Array<{ queryId: string; query: string; retrievedCount: number }>;
}

export function datasetFingerprint(dataset: EvalDataset): string {
  return createHash('sha256').update(JSON.stringify(dataset)).digest('hex');
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 1000) / 1000;
}

function metrics(aggregate: AggregateMetrics): MetricSummary {
  return {
    recallAt5: round(aggregate.recallAt5),
    recallAt10: round(aggregate.recallAt10),
    mrrAt10: round(aggregate.mrrAt10),
    noHitAccuracy: round(aggregate.noHitAccuracy),
  };
}

export function summarizeQuality(dataset: EvalDataset, quality: QualityReport): QualitySummary {
  const byCategory: Record<string, MetricSummary> = {};
  for (const category of REQUIRED_CATEGORIES) {
    const aggregate = quality.byCategory[category];
    if (aggregate) byCategory[category] = metrics(aggregate);
  }
  return {
    datasetVersion: quality.datasetVersion,
    datasetFingerprint: datasetFingerprint(dataset),
    retriever: quality.retriever,
    size: {
      projects: quality.projects,
      sources: quality.sources,
      chunks: quality.chunks,
      queries: quality.queries,
      answerableQueries: quality.overall.answerable,
      noAnswerQueries: quality.overall.noAnswer,
    },
    cutoff: 10,
    overall: metrics(quality.overall),
    byCategory,
    missesAt10: quality.runs
      .filter((run) => run.score.answerable && run.score.recallAt10 === 0)
      .map((run) => ({ queryId: run.id, query: run.query })),
    noAnswerFalseHits: quality.runs
      .filter((run) => !run.score.answerable && !run.score.noHitCorrect)
      .map((run) => ({ queryId: run.id, query: run.query, retrievedCount: run.score.retrievedCount })),
  };
}
