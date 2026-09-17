import { RETRIEVAL_EVAL_DATASET, type EvalDataset } from './dataset';
import { runCorrectnessChecks, type CorrectnessCheck } from './correctness';
import { createLexicalRetriever, LEXICAL_RETRIEVER_NAME } from './lexical';
import { evaluateRetrieval, type QualityReport } from './run';
import { seedDataset } from './seed';

export interface LexicalBaselineResult {
  quality: QualityReport;
  checks: CorrectnessCheck[];
  repeatIdentical: boolean;
  passed: boolean;
}

async function qualityRun(dataset: EvalDataset): Promise<QualityReport> {
  const seeded = await seedDataset(dataset);
  return evaluateRetrieval(dataset, createLexicalRetriever(seeded), LEXICAL_RETRIEVER_NAME);
}

/**
 * Seeds the dataset, scores the current lexical `searchKnowledge`, re-seeds
 * and scores again to confirm the rankings are reproducible, then runs the
 * correctness checks on fresh copies. Requires an IndexedDB implementation.
 */
export async function runLexicalBaseline(dataset: EvalDataset = RETRIEVAL_EVAL_DATASET): Promise<LexicalBaselineResult> {
  const quality = await qualityRun(dataset);
  const repeat = await qualityRun(dataset);
  const repeatIdentical =
    JSON.stringify(quality.runs.map((run) => run.retrieved)) === JSON.stringify(repeat.runs.map((run) => run.retrieved));
  const checks = await runCorrectnessChecks(dataset);
  return { quality, checks, repeatIdentical, passed: repeatIdentical && checks.every((item) => item.passed) };
}
