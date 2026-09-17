import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as knowledgeRepo from '@/core/repositories/knowledge';
import { runLexicalBaseline } from './baseline';
import { runCorrectnessChecks } from './correctness';
import { RETRIEVAL_EVAL_DATASET, queryScope } from './dataset';
import type { Retriever } from './lexical';
import { formatReport } from './report';
import { evaluateRetrieval } from './run';
import { seedDataset } from './seed';

describe('lexical retrieval baseline', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs the real searchKnowledge for every query, is reproducible, and passes every correctness check', async () => {
    const spy = vi.spyOn(knowledgeRepo, 'searchKnowledge');
    const result = await runLexicalBaseline();

    // Two quality runs go through the production function, once per query each.
    const qualityCalls = spy.mock.calls.filter(([, , limit]) => limit === 10);
    expect(qualityCalls).toHaveLength(RETRIEVAL_EVAL_DATASET.queries.length * 2);
    expect(result.repeatIdentical).toBe(true);
    expect(result.checks.map((check) => [check.name, check.passed])).toEqual(
      result.checks.map((check) => [check.name, true]),
    );
    expect(result.passed).toBe(true);

    const { overall } = result.quality;
    expect(overall.queries).toBe(RETRIEVAL_EVAL_DATASET.queries.length);
    for (const value of [overall.recallAt5, overall.recallAt10, overall.mrrAt10, overall.noHitAccuracy]) {
      expect(value).not.toBeNull();
      expect(value!).toBeGreaterThanOrEqual(0);
      expect(value!).toBeLessThanOrEqual(1);
    }
    // Every retrieved key maps to a dataset chunk; nothing unknown leaks in.
    expect(result.quality.runs.flatMap((run) => run.retrieved).filter((key) => key.startsWith('unknown:'))).toEqual([]);

    const report = formatReport(result.quality, result.checks, result.repeatIdentical);
    expect(report).toContain('retrieval-eval-v1');
    expect(report).toContain('44 chunks · 48 queries');
    for (const category of ['OVERALL', 'exact', 'synonym', 'no-answer', 'scoped']) expect(report).toContain(category);
    expect(report).not.toContain('[FAIL]');
  });

  it('the evaluator is independent of the retriever: an oracle scores perfectly and an empty retriever scores zero', async () => {
    const dataset = RETRIEVAL_EVAL_DATASET;
    const byQuery = new Map(dataset.queries.map((query) => [query.query + queryScope(dataset, query).join(), query.relevant]));
    const oracle: Retriever = async (query, scope) =>
      (byQuery.get(query + scope.join()) ?? []).map((key) => ({ key, chunkId: key, sourceId: '', score: 1 }));
    const perfect = await evaluateRetrieval(dataset, oracle, 'oracle');
    expect(perfect.overall).toMatchObject({ recallAt5: 1, recallAt10: 1, mrrAt10: 1, noHitAccuracy: 1 });

    const empty = await evaluateRetrieval(dataset, async () => [], 'empty');
    expect(empty.overall).toMatchObject({ recallAt5: 0, recallAt10: 0, mrrAt10: 0, noHitAccuracy: 1 });
  });

  it('correctness checks fail when retrieval ignores the requested scope', async () => {
    const original = knowledgeRepo.searchKnowledge;
    const seeded = await seedDataset(RETRIEVAL_EVAL_DATASET);
    const everyProject = [...seeded.projectIdByKey.values()];
    vi.spyOn(knowledgeRepo, 'searchKnowledge').mockImplementation((query, _scope, limit) =>
      original(query, { projectIds: everyProject }, limit),
    );
    const checks = await runCorrectnessChecks(RETRIEVAL_EVAL_DATASET);
    const scope = checks.find((check) => check.name.startsWith('scope isolation'))!;
    expect(scope.passed).toBe(false);
    expect(scope.detail).toContain('returned');
  });
});
