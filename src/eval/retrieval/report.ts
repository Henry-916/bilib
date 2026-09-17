import { REQUIRED_CATEGORIES } from './dataset';
import type { CorrectnessCheck } from './correctness';
import type { AggregateMetrics } from './metrics';
import type { QualityReport } from './run';

function pct(value: number | null): string {
  return value === null ? '   -  ' : `${(value * 100).toFixed(1).padStart(5)}%`;
}

function num(value: number | null): string {
  return value === null ? '  -  ' : value.toFixed(3);
}

function row(label: string, metrics: AggregateMetrics): string {
  return [
    label.padEnd(14),
    String(metrics.queries).padStart(3),
    String(metrics.answerable).padStart(4),
    String(metrics.noAnswer).padStart(4),
    pct(metrics.recallAt5).padStart(8),
    pct(metrics.recallAt10).padStart(8),
    num(metrics.mrrAt10).padStart(7),
    pct(metrics.noHitAccuracy).padStart(8),
  ].join('  ');
}

const HEADER = [
  'category'.padEnd(14),
  '  n',
  ' ans',
  '  na',
  'R@5'.padStart(8),
  'R@10'.padStart(8),
  'MRR@10'.padStart(7),
  'NoHit'.padStart(8),
].join('  ');

export function formatReport(
  quality: QualityReport,
  checks: readonly CorrectnessCheck[],
  repeatIdentical: boolean | null,
): string {
  const lines: string[] = [];
  lines.push('Retrieval Evaluation — lexical baseline');
  lines.push('='.repeat(72));
  lines.push(`dataset    ${quality.datasetVersion}`);
  lines.push(`retriever  ${quality.retriever}`);
  lines.push(
    `size       ${quality.projects} projects · ${quality.sources} sources · ${quality.chunks} chunks · ${quality.queries} queries`,
  );
  lines.push(`cutoff     top ${10} per query`);
  lines.push('');
  lines.push('Quality (answerable queries: Recall/MRR; no-answer queries: NoHit)');
  lines.push(HEADER);
  lines.push('-'.repeat(HEADER.length));
  lines.push(row('OVERALL', quality.overall));
  for (const category of REQUIRED_CATEGORIES) {
    const metrics = quality.byCategory[category];
    if (metrics) lines.push(row(category, metrics));
  }
  lines.push('');

  const misses = quality.runs.filter((run) => run.score.answerable && run.score.recallAt10 === 0);
  const falseHits = quality.runs.filter((run) => !run.score.answerable && !run.score.noHitCorrect);
  lines.push(`Answerable queries with nothing relevant in top 10: ${misses.length}`);
  for (const run of misses) lines.push(`  ${run.id} [${run.categories.join(',')}] ${run.query}`);
  lines.push(`No-answer queries that still returned hits: ${falseHits.length}`);
  for (const run of falseHits) lines.push(`  ${run.id} (${run.score.retrievedCount} hits) ${run.query}`);
  lines.push('');

  lines.push('Correctness (must all PASS; not part of quality metrics)');
  for (const item of checks) {
    lines.push(`  [${item.passed ? 'PASS' : 'FAIL'}] ${item.name} — ${item.detail}`);
  }
  if (repeatIdentical !== null) {
    lines.push(`  [${repeatIdentical ? 'PASS' : 'FAIL'}] repeated run produces identical rankings`);
  }
  return lines.join('\n');
}

function delta(before: number | null, after: number | null, percent: boolean): string {
  if (before === null || after === null) return '';
  const diff = after - before;
  if (Math.abs(diff) < 0.0005) return '  =';
  const sign = diff > 0 ? '+' : '-';
  return percent ? ` ${sign}${(Math.abs(diff) * 100).toFixed(1)}` : ` ${sign}${Math.abs(diff).toFixed(3)}`;
}

function pair(before: number | null, after: number | null, percent: boolean): string {
  const format = percent ? pct : num;
  return `${format(before).trim().padStart(6)} → ${format(after).trim().padStart(6)}${delta(before, after, percent).padEnd(7)}`;
}

export interface ComparisonReportInput {
  lexical: QualityReport;
  hybrid: QualityReport;
  hybridModeQueries: number;
  repeatIdentical: boolean;
  lexicalChecks: readonly CorrectnessCheck[];
  hybridChecks: readonly CorrectnessCheck[];
  indexRun: { total: number; embedded: number; reused: number; skipped: number };
  sweep: ReadonlyArray<{ minSimilarity: number; overall: AggregateMetrics }>;
  gate: { minSimilarity: number; minLexicalCoverage: number };
}

/** Lexical baseline vs. Hybrid on the same dataset, per category, with per-query changes. */
export function formatComparisonReport(input: ComparisonReportInput): string {
  const { lexical, hybrid } = input;
  const lines: string[] = [];
  lines.push('Retrieval Evaluation — lexical baseline vs. Hybrid');
  lines.push('='.repeat(96));
  lines.push(`dataset    ${hybrid.datasetVersion}`);
  lines.push(`baseline   ${lexical.retriever}`);
  lines.push(`hybrid     ${hybrid.retriever}`);
  lines.push(`gate       minSimilarity ${input.gate.minSimilarity} · minLexicalCoverage ${input.gate.minLexicalCoverage} · RRF k=60`);
  lines.push(
    `index      ${input.indexRun.embedded} chunks embedded, ${input.indexRun.reused} reused, ${input.indexRun.skipped} skipped`,
  );
  lines.push(`semantic   ${input.hybridModeQueries}/${hybrid.queries} queries ran in hybrid mode (no silent lexical fallback)`);
  lines.push(`size       ${hybrid.projects} projects · ${hybrid.sources} sources · ${hybrid.chunks} chunks · ${hybrid.queries} queries`);
  lines.push('');
  const header = [
    'category'.padEnd(13),
    '  n',
    'R@5 lexical → hybrid'.padEnd(23),
    'R@10 lexical → hybrid'.padEnd(23),
    'MRR@10 lexical → hybrid'.padEnd(23),
    'NoHit lexical → hybrid',
  ].join(' ');
  lines.push(header);
  lines.push('-'.repeat(header.length));
  const rowFor = (label: string, before: AggregateMetrics, after: AggregateMetrics) =>
    [
      label.padEnd(13),
      String(after.queries).padStart(3),
      pair(before.recallAt5, after.recallAt5, true).padEnd(23),
      pair(before.recallAt10, after.recallAt10, true).padEnd(23),
      pair(before.mrrAt10, after.mrrAt10, false).padEnd(23),
      pair(before.noHitAccuracy, after.noHitAccuracy, true),
    ].join(' ');
  lines.push(rowFor('OVERALL', lexical.overall, hybrid.overall));
  for (const category of REQUIRED_CATEGORIES) {
    const before = lexical.byCategory[category];
    const after = hybrid.byCategory[category];
    if (before && after) lines.push(rowFor(category, before, after));
  }
  lines.push('');

  const lexicalRuns = new Map(lexical.runs.map((run) => [run.id, run]));
  const changes: string[] = [];
  for (const run of hybrid.runs) {
    const before = lexicalRuns.get(run.id);
    if (!before) continue;
    if (run.score.answerable) {
      const r10 = [before.score.recallAt10!, run.score.recallAt10!];
      const mrr = [before.score.mrrAt10!, run.score.mrrAt10!];
      if (r10[0] === r10[1] && mrr[0] === mrr[1]) continue;
      const better = r10[1]! > r10[0]! || (r10[1] === r10[0] && mrr[1]! > mrr[0]!);
      changes.push(
        `  ${better ? '+' : '-'} ${run.id} [${run.categories.join(',')}] R@10 ${r10[0]!.toFixed(2)}→${r10[1]!.toFixed(2)} MRR ${mrr[0]!.toFixed(2)}→${mrr[1]!.toFixed(2)}  ${run.query}`,
      );
    } else if (before.score.noHitCorrect !== run.score.noHitCorrect || before.score.retrievedCount !== run.score.retrievedCount) {
      changes.push(
        `  ${run.score.noHitCorrect ? '+' : '-'} ${run.id} [${run.categories.join(',')}] hits ${before.score.retrievedCount}→${run.score.retrievedCount}  ${run.query}`,
      );
    }
  }
  lines.push(`Per-query changes (+ better, - worse): ${changes.length}`);
  lines.push(...changes);
  const misses = hybrid.runs.filter((run) => run.score.answerable && run.score.recallAt10 === 0);
  const falseHits = hybrid.runs.filter((run) => !run.score.answerable && !run.score.noHitCorrect);
  lines.push(`Hybrid answerable queries with nothing relevant in top 10: ${misses.length}`);
  for (const run of misses) lines.push(`  ${run.id} ${run.query}`);
  lines.push(`Hybrid no-answer queries that still returned hits: ${falseHits.length}`);
  for (const run of falseHits) lines.push(`  ${run.id} (${run.score.retrievedCount} hits) ${run.query}`);
  lines.push('');

  lines.push('Similarity floor sweep (fixture scale; chosen floor marked *)');
  for (const row of input.sweep) {
    const marker = row.minSimilarity === input.gate.minSimilarity ? '*' : ' ';
    lines.push(
      `  ${marker} ${row.minSimilarity.toFixed(2)}  R@10 ${pct(row.overall.recallAt10)}  MRR@10 ${num(row.overall.mrrAt10)}  NoHit ${pct(row.overall.noHitAccuracy)}`,
    );
  }
  lines.push('');

  lines.push('Correctness — lexical (must all PASS)');
  for (const item of input.lexicalChecks) lines.push(`  [${item.passed ? 'PASS' : 'FAIL'}] ${item.name} — ${item.detail}`);
  lines.push('Correctness — hybrid (must all PASS)');
  for (const item of input.hybridChecks) lines.push(`  [${item.passed ? 'PASS' : 'FAIL'}] ${item.name} — ${item.detail}`);
  lines.push(`  [${input.repeatIdentical ? 'PASS' : 'FAIL'}] repeated hybrid run produces identical rankings`);
  lines.push(`  [${input.hybridModeQueries === hybrid.queries ? 'PASS' : 'FAIL'}] every query used the semantic index`);
  lines.push('');
  lines.push(
    'Note: Hybrid numbers use a deterministic concept-embedding fixture, not a real provider; they validate the',
  );
  lines.push('pipeline (index, scope, gate, fusion, fallback). Real-provider quality is measured in live acceptance.');
  return lines.join('\n');
}
