import { datasetChunkKeys, queryScope, validateDataset, type EvalDataset } from './dataset';
import { evaluateJudgements, type AggregateMetrics, type QueryJudgement, type QueryScore } from './metrics';
import type { Retriever } from './lexical';

export const EVAL_RETRIEVAL_LIMIT = 10;

export interface QueryRun {
  id: string;
  query: string;
  categories: string[];
  scope: string[];
  relevant: string[];
  retrieved: string[];
  score: QueryScore;
}

export interface QualityReport {
  datasetVersion: string;
  retriever: string;
  projects: number;
  sources: number;
  chunks: number;
  queries: number;
  overall: AggregateMetrics;
  byCategory: Record<string, AggregateMetrics>;
  runs: QueryRun[];
}

/**
 * Runs every dataset query through `retriever` and scores the ranked lists.
 * The evaluator never looks at scores or text, only at the ids returned.
 */
export async function evaluateRetrieval(
  dataset: EvalDataset,
  retriever: Retriever,
  retrieverName: string,
): Promise<QualityReport> {
  const problems = validateDataset(dataset);
  if (problems.length > 0) throw new Error(`Invalid dataset: ${problems.join('; ')}`);

  const judgements: QueryJudgement[] = [];
  const runs: Omit<QueryRun, 'score'>[] = [];
  for (const query of dataset.queries) {
    const scope = queryScope(dataset, query);
    const retrieved = (await retriever(query.query, scope, EVAL_RETRIEVAL_LIMIT)).map((item) => item.key);
    judgements.push({ id: query.id, categories: query.categories, relevant: query.relevant, retrieved });
    runs.push({ id: query.id, query: query.query, categories: [...query.categories], scope, relevant: [...query.relevant], retrieved });
  }
  const { perQuery, overall, byCategory } = evaluateJudgements(judgements);
  return {
    datasetVersion: dataset.version,
    retriever: retrieverName,
    projects: dataset.projects.length,
    sources: dataset.sources.length,
    chunks: datasetChunkKeys(dataset).length,
    queries: dataset.queries.length,
    overall,
    byCategory,
    runs: runs.map((run, index) => ({ ...run, score: perQuery[index]! })),
  };
}
