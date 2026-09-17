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
