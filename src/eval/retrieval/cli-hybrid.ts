/**
 * `npm run eval:retrieval:hybrid [-- --json <path>]`
 *
 * Runs `retrieval-eval-v1` through the unchanged lexical search and through
 * Hybrid retrieval (deterministic fixture embedding) against an in-memory
 * IndexedDB, and prints the side-by-side comparison. Exits non-zero when a
 * correctness or fallback check fails, when rankings are not reproducible,
 * or when any query silently skipped the semantic index; quality numbers
 * never fail the run.
 */
import 'fake-indexeddb/auto';
import { writeFile } from 'node:fs/promises';
import { RETRIEVAL_EVAL_DATASET } from './dataset';
import { FIXTURE_GATE } from './hybrid';
import { runHybridComparison } from './hybrid-baseline';
import { formatComparisonReport } from './report';
import { summarizeQuality } from './summary';

function checksRecord(checks: ReadonlyArray<{ name: string; passed: boolean }>): Record<string, boolean> {
  return Object.fromEntries(checks.map((item) => [item.name, item.passed]));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf('--json');
  const jsonPath = jsonIndex >= 0 ? args[jsonIndex + 1] : undefined;

  const result = await runHybridComparison();
  console.log(
    formatComparisonReport({
      lexical: result.lexical,
      hybrid: result.hybrid,
      hybridModeQueries: result.hybridModeQueries,
      repeatIdentical: result.repeatIdentical,
      lexicalChecks: result.lexicalChecks,
      hybridChecks: result.hybridChecks,
      indexRun: result.indexRun,
      sweep: result.sweep,
      gate: FIXTURE_GATE,
    }),
  );

  if (jsonPath) {
    const output = {
      embedding: 'deterministic concept-embedding fixture (src/eval/retrieval/fixture-embedding.ts)',
      gate: { ...FIXTURE_GATE, rrfK: 60 },
      lexical: summarizeQuality(RETRIEVAL_EVAL_DATASET, result.lexical),
      hybrid: summarizeQuality(RETRIEVAL_EVAL_DATASET, result.hybrid),
      similarityFloorSweep: result.sweep.map((row) => ({
        minSimilarity: row.minSimilarity,
        recallAt10: Math.round((row.overall.recallAt10 ?? 0) * 1000) / 1000,
        mrrAt10: Math.round((row.overall.mrrAt10 ?? 0) * 1000) / 1000,
        noHitAccuracy: Math.round((row.overall.noHitAccuracy ?? 0) * 1000) / 1000,
      })),
      correctness: {
        lexical: checksRecord(result.lexicalChecks),
        hybrid: {
          ...checksRecord(result.hybridChecks),
          repeatedRankingsIdentical: result.repeatIdentical,
          everyQueryUsedSemanticIndex: result.hybridModeQueries === result.hybrid.queries,
        },
      },
    };
    await writeFile(jsonPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    console.log(`\nJSON written to ${jsonPath}`);
  }
  if (!result.passed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
