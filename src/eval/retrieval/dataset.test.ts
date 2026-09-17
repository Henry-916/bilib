import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  datasetChunkKeys,
  DATASET_VERSION,
  REQUIRED_CATEGORIES,
  RETRIEVAL_EVAL_DATASET,
  validateDataset,
  type EvalDataset,
} from './dataset';

/**
 * Pinned content fingerprint for DATASET_VERSION. If this fails, the dataset
 * changed: bump DATASET_VERSION (so old and new baselines are never compared)
 * and update the fingerprint in the same change.
 */
const PINNED = {
  version: 'retrieval-eval-v1',
  fingerprint: 'ed37a13c77280d739d94f7d0ead92c64c342b62a12f314179bb4e34d42f2abf3',
};

function fingerprint(dataset: EvalDataset): string {
  return createHash('sha256').update(JSON.stringify(dataset)).digest('hex');
}

function clone(dataset: EvalDataset): EvalDataset {
  return JSON.parse(JSON.stringify(dataset)) as EvalDataset;
}

describe('retrieval evaluation dataset', () => {
  it('is structurally valid: labels exist, are in scope, and every category is covered', () => {
    expect(validateDataset(RETRIEVAL_EVAL_DATASET)).toEqual([]);
  });

  it('has the intended size and category distribution', () => {
    const dataset = RETRIEVAL_EVAL_DATASET;
    expect(dataset.projects.length).toBeGreaterThanOrEqual(3);
    expect(dataset.sources.length).toBeGreaterThanOrEqual(8);
    expect(datasetChunkKeys(dataset).length).toBeGreaterThanOrEqual(30);
    expect(dataset.queries.length).toBeGreaterThanOrEqual(40);
    expect(dataset.queries.length).toBeLessThanOrEqual(50);
    for (const category of REQUIRED_CATEGORIES) {
      const count = dataset.queries.filter((query) => query.categories.includes(category)).length;
      expect(count, category).toBeGreaterThanOrEqual(4);
    }
    // At least one Source is shared across Projects, so scope matters.
    expect(dataset.sources.some((source) => source.projectKeys.length > 1)).toBe(true);
  });

  it('is pinned to its version', () => {
    expect(DATASET_VERSION).toBe(PINNED.version);
    expect(fingerprint(RETRIEVAL_EVAL_DATASET)).toBe(PINNED.fingerprint);
  });

  it('the validator rejects broken labels, scopes and coverage', () => {
    const unknownLabel = clone(RETRIEVAL_EVAL_DATASET);
    unknownLabel.queries[0]!.relevant = ['ml-linear#99'];
    expect(validateDataset(unknownLabel).join()).toContain('unknown chunk ml-linear#99');

    const outOfScope = clone(RETRIEVAL_EVAL_DATASET);
    const scoped = outOfScope.queries.find((query) => query.id === 'q45')!;
    scoped.relevant = ['ds-hash#0'];
    expect(validateDataset(outOfScope).join()).toContain('outside its scope');

    const labelledNoAnswer = clone(RETRIEVAL_EVAL_DATASET);
    labelledNoAnswer.queries.find((query) => query.id === 'q40')!.relevant = ['ml-linear#0'];
    expect(validateDataset(labelledNoAnswer).join()).toContain('no-answer query q40 has labels');

    const missingCategory = clone(RETRIEVAL_EVAL_DATASET);
    missingCategory.queries = missingCategory.queries.filter((query) => !query.categories.includes('synonym'));
    expect(validateDataset(missingCategory).join()).toContain('category synonym has no queries');

    const duplicate = clone(RETRIEVAL_EVAL_DATASET);
    duplicate.queries[1]!.id = duplicate.queries[0]!.id;
    expect(validateDataset(duplicate).join()).toContain('duplicate query id');
  });
});
