import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import { runLexicalBaseline } from './baseline';
import { runCorrectnessChecks } from './correctness';
import { RETRIEVAL_EVAL_DATASET } from './dataset';
import { FIXTURE_GATE } from './hybrid';
import { hybridCorrectnessProbe, runHybridComparison, type HybridComparisonResult } from './hybrid-baseline';
import { formatComparisonReport } from './report';
import { summarizeQuality } from './summary';

const readJson = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as Record<string, unknown>;
const committedLexical = readJson('./retrieval-eval-v1-lexical.json');
const committedHybrid = readJson('./retrieval-eval-v1-hybrid-fixture.json');

describe('P9C lexical baseline is unchanged', () => {
  it('the current lexical searchKnowledge reproduces the committed baseline exactly', async () => {
    const result = await runLexicalBaseline();
    const { correctness, ...committedQuality } = committedLexical;
    expect(summarizeQuality(RETRIEVAL_EVAL_DATASET, result.quality)).toEqual(committedQuality);
    expect(Object.values(correctness as Record<string, boolean>).every(Boolean)).toBe(true);
    expect(result.passed).toBe(true);
  });
});

describe('Hybrid retrieval evaluation', () => {
  let result: HybridComparisonResult;

  beforeAll(async () => {
    result = await runHybridComparison();
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs every query through the semantic index, reproducibly, with every correctness and fallback check passing', () => {
    expect(result.hybridModeQueries).toBe(RETRIEVAL_EVAL_DATASET.queries.length);
    expect(result.repeatIdentical).toBe(true);
    expect([...result.lexicalChecks, ...result.hybridChecks].filter((item) => !item.passed)).toEqual([]);
    expect(result.hybridChecks.map((item) => item.name)).toEqual([
      'scope isolation (no cross-Project leak)',
      'removed membership is not retrievable',
      'deleted Project is not retrievable',
      'orphan / corrupt / failed Knowledge is not retrievable',
      'embedding failure falls back to lexical',
      'vectors of another embedding profile are never used',
      'partial semantic index keeps scope and lexical recall',
    ]);
    expect(result.passed).toBe(true);
    expect(result.indexRun).toMatchObject({ total: 44, embedded: 44 });
  });

  it('matches the committed lexical-vs-hybrid comparison', () => {
    expect(summarizeQuality(RETRIEVAL_EVAL_DATASET, result.lexical)).toEqual(committedHybrid.lexical);
    expect(committedHybrid.lexical).toEqual((({ correctness: _c, ...rest }) => rest)(committedLexical));
    expect(summarizeQuality(RETRIEVAL_EVAL_DATASET, result.hybrid)).toEqual(committedHybrid.hybrid);
    expect(committedHybrid.gate).toEqual({ ...FIXTURE_GATE, rrfK: 60 });
  });

  it('improves no-answer, synonym, multi-source and scoped retrieval without losing exact or title matches', () => {
    const lexical = result.lexical.byCategory;
    const hybrid = result.hybrid.byCategory;
    expect(result.lexical.overall.noHitAccuracy).toBe(0);
    expect(result.hybrid.overall.noHitAccuracy).toBe(1);
    for (const category of ['synonym', 'multi-source', 'scoped', 'english']) {
      expect(hybrid[category]!.recallAt10!, category).toBeGreaterThan(lexical[category]!.recallAt10!);
    }
    for (const category of ['exact', 'title']) {
      expect(hybrid[category]!.recallAt10!, category).toBeGreaterThanOrEqual(lexical[category]!.recallAt10!);
      expect(hybrid[category]!.mrrAt10!, category).toBeGreaterThanOrEqual(lexical[category]!.mrrAt10!);
    }
    expect(result.hybrid.overall.mrrAt10!).toBeGreaterThan(result.lexical.overall.mrrAt10!);
  });

  it('prints a comparison report with the threshold sweep', () => {
    const report = formatComparisonReport({ ...result, gate: FIXTURE_GATE });
    expect(report).toContain('lexical baseline vs. Hybrid');
    expect(report).toContain('48/48 queries ran in hybrid mode');
    expect(report).toContain('Similarity floor sweep');
    expect(report).not.toContain('[FAIL]');
  });

  it('hybrid correctness checks fail when the vector path and its re-validation ignore scope', async () => {
    // Simulate a vector path that ignores the requested scope *and* a
    // re-validation that checks against every Project instead of the scope.
    const semantic = knowledgeRepo.searchKnowledgeSemantic;
    const revalidate = knowledgeRepo.getKnowledgeHitsInScope;
    const everyProject = { projectIds: RETRIEVAL_EVAL_DATASET.projects.map((project) => `eval-project-${project.key}`) };
    vi.spyOn(knowledgeRepo, 'searchKnowledgeSemantic').mockImplementation((vector, _scope, options) =>
      semantic(vector, everyProject, options),
    );
    vi.spyOn(knowledgeRepo, 'getKnowledgeHitsInScope').mockImplementation((ids) => revalidate(ids, everyProject));
    const checks = await runCorrectnessChecks(RETRIEVAL_EVAL_DATASET, hybridCorrectnessProbe());
    const scope = checks.find((item) => item.name.startsWith('scope isolation'))!;
    expect(scope.passed).toBe(false);
  }, 120_000);
});
