import { dbPut, dbDelete, dbGetAll, STORES } from '@/core/db';
import { searchKnowledge, type KnowledgeVector } from '@/core/repositories/knowledge';
import { chunkEmbeddingHash } from '@/core/retrieval/embedding-profile';
import type { RelevanceGateOptions } from '@/core/retrieval/fusion';
import { searchKnowledgeHybrid, type HybridSearchDiagnostics } from '@/core/retrieval/hybrid';
import { buildSemanticIndex, type SemanticIndexRunResult } from '@/core/retrieval/semantic-index';
import type { EmbeddingClient } from '@/llm/embeddings';
import { queryScope, RETRIEVAL_EVAL_DATASET, type EvalDataset } from './dataset';
import { runCorrectnessChecks, type CorrectnessCheck, type CorrectnessProbe } from './correctness';
import {
  createFixtureEmbeddingClient,
  fixtureEmbed,
  FIXTURE_MIN_SIMILARITY,
} from './fixture-embedding';
import { createHybridRetriever, FIXTURE_GATE, HYBRID_RETRIEVER_NAME, projectIdsFor } from './hybrid';
import { createLexicalRetriever, LEXICAL_RETRIEVER_NAME } from './lexical';
import type { AggregateMetrics } from './metrics';
import { evaluateRetrieval, EVAL_RETRIEVAL_LIMIT, type QualityReport } from './run';
import { seedDataset } from './seed';

export interface ThresholdSweepRow {
  minSimilarity: number;
  overall: AggregateMetrics;
}

export interface HybridComparisonResult {
  lexical: QualityReport;
  hybrid: QualityReport;
  indexRun: SemanticIndexRunResult;
  /** Queries whose Hybrid call actually used vectors (no silent lexical fallback). */
  hybridModeQueries: number;
  repeatIdentical: boolean;
  lexicalChecks: CorrectnessCheck[];
  hybridChecks: CorrectnessCheck[];
  sweep: ThresholdSweepRow[];
  passed: boolean;
}

export const THRESHOLD_SWEEP = [0.2, FIXTURE_MIN_SIMILARITY, 0.3, 0.35];

function hybridSearch(client: EmbeddingClient | null, gate: RelevanceGateOptions) {
  return async (query: string, projectIds: string[], limit: number) =>
    (await searchKnowledgeHybrid(query, { projectIds }, limit, { client, gate })).hits.map((hit) => ({
      chunkId: hit.chunk.id,
      sourceId: hit.source.id,
    }));
}

/**
 * Hybrid correctness probe: the semantic index is built after every seed, and
 * every planted corrupt/orphan chunk also gets a vector that matches the probe
 * query perfectly — so only the scoped chunk validation can keep it out.
 */
export function hybridCorrectnessProbe(client: EmbeddingClient = createFixtureEmbeddingClient()): CorrectnessProbe {
  return {
    prepare: async () => {
      await buildSemanticIndex(client);
    },
    plantChunk: async (row) => {
      if (typeof row.id !== 'string') return;
      const text = { videoTitle: String(row.videoTitle ?? ''), content: String(row.content ?? '') };
      const vector = fixtureEmbed(`${text.videoTitle}\n${text.content}`);
      const planted: KnowledgeVector = {
        id: row.id,
        chunkId: row.id,
        documentId: String(row.documentId ?? ''),
        sourceId: String(row.sourceId ?? ''),
        profileKey: client.profileKey,
        contentHash: chunkEmbeddingHash(text),
        dimensions: vector.length,
        vector,
        updatedAt: 1,
      };
      await dbPut(STORES.knowledgeVectors, planted);
    },
    search: hybridSearch(client, FIXTURE_GATE),
  };
}

function check(name: string, failures: string[], passDetail: string): CorrectnessCheck {
  return failures.length === 0
    ? { name, passed: true, detail: passDetail }
    : { name, passed: false, detail: failures.slice(0, 5).join('; ') };
}

async function lexicalIds(query: string, projectIds: string[]): Promise<string[]> {
  return (await searchKnowledge(query, { projectIds }, EVAL_RETRIEVAL_LIMIT)).map((hit) => hit.chunk.id);
}

/** Every query through Hybrid with `client`, compared id-for-id with lexical. */
async function fallbackMatchesLexical(
  dataset: EvalDataset,
  name: string,
  client: EmbeddingClient,
  expectedReason: HybridSearchDiagnostics['fallbackReason'],
): Promise<CorrectnessCheck> {
  const seeded = await seedDataset(dataset);
  await buildSemanticIndex(createFixtureEmbeddingClient());
  const failures: string[] = [];
  for (const query of dataset.queries) {
    const projectIds = projectIdsFor(seeded, queryScope(dataset, query));
    const result = await searchKnowledgeHybrid(query.query, { projectIds }, EVAL_RETRIEVAL_LIMIT, {
      client,
      gate: FIXTURE_GATE,
    });
    if (result.diagnostics.fallbackReason !== expectedReason) {
      failures.push(`${query.id} diagnostics ${result.diagnostics.mode}/${result.diagnostics.fallbackReason}`);
    }
    const expected = await lexicalIds(query.query, projectIds);
    const actual = result.hits.map((hit) => hit.chunk.id);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${query.id} differs from lexical`);
  }
  return check(name, failures, `${dataset.queries.length} queries returned exactly the lexical rankings`);
}

async function partialIndex(dataset: EvalDataset): Promise<CorrectnessCheck> {
  const seeded = await seedDataset(dataset);
  const client = createFixtureEmbeddingClient();
  await buildSemanticIndex(client);
  const hashSource = seeded.sourceIdByKey.get('ds-hash')!;
  const vectors = await dbGetAll<KnowledgeVector>(STORES.knowledgeVectors);
  for (const vector of vectors) if (vector.sourceId === hashSource) await dbDelete(STORES.knowledgeVectors, vector.id);

  const failures: string[] = [];
  for (const query of dataset.queries) {
    const scope = queryScope(dataset, query);
    const result = await searchKnowledgeHybrid(query.query, { projectIds: projectIdsFor(seeded, scope) }, EVAL_RETRIEVAL_LIMIT, {
      client,
      gate: FIXTURE_GATE,
    });
    for (const hit of result.hits) {
      const owners = seeded.projectKeysBySourceId.get(hit.source.id) ?? [];
      if (!owners.some((key) => scope.includes(key))) failures.push(`${query.id} returned ${hit.chunk.id} outside scope`);
    }
  }
  const chaining = await searchKnowledgeHybrid('separate chaining', { projectIds: projectIdsFor(seeded, ['ds']) }, 5, {
    client,
    gate: FIXTURE_GATE,
  });
  if (chaining.diagnostics.mode !== 'hybrid') failures.push('partial index should still run hybrid');
  if (!chaining.hits.some((hit) => hit.chunk.id === seeded.chunkIdByKey.get('ds-hash#1'))) {
    failures.push('chunk without a vector was not retrievable through its lexical match');
  }
  return check(
    'partial semantic index keeps scope and lexical recall',
    failures,
    'vectors of one Source removed; its chunks still found lexically, every hit in scope',
  );
}

async function qualityRun(dataset: EvalDataset, gate: RelevanceGateOptions) {
  const seeded = await seedDataset(dataset);
  const client = createFixtureEmbeddingClient();
  const indexRun = await buildSemanticIndex(client);
  const diagnostics: HybridSearchDiagnostics[] = [];
  const quality = await evaluateRetrieval(dataset, createHybridRetriever(seeded, client, gate, diagnostics), HYBRID_RETRIEVER_NAME);
  return { quality, indexRun, diagnostics };
}

/**
 * Scores the unchanged lexical search and the Hybrid search on the same
 * dataset, runs the scope/integrity checks through both, verifies the
 * lexical fallbacks, and sweeps the similarity floor.
 */
export async function runHybridComparison(dataset: EvalDataset = RETRIEVAL_EVAL_DATASET): Promise<HybridComparisonResult> {
  const lexicalSeed = await seedDataset(dataset);
  const lexical = await evaluateRetrieval(dataset, createLexicalRetriever(lexicalSeed), LEXICAL_RETRIEVER_NAME);

  const first = await qualityRun(dataset, FIXTURE_GATE);
  const repeat = await qualityRun(dataset, FIXTURE_GATE);
  const repeatIdentical =
    JSON.stringify(first.quality.runs.map((run) => run.retrieved)) ===
    JSON.stringify(repeat.quality.runs.map((run) => run.retrieved));

  const sweep: ThresholdSweepRow[] = [];
  for (const minSimilarity of THRESHOLD_SWEEP) {
    const run = await qualityRun(dataset, { ...FIXTURE_GATE, minSimilarity });
    sweep.push({ minSimilarity, overall: run.quality.overall });
  }

  const lexicalChecks = await runCorrectnessChecks(dataset);
  const failingClient: EmbeddingClient = {
    profileKey: createFixtureEmbeddingClient().profileKey,
    embed: async () => {
      throw new Error('embedding service unavailable');
    },
  };
  const hybridChecks = [
    ...(await runCorrectnessChecks(dataset, hybridCorrectnessProbe())),
    await fallbackMatchesLexical(dataset, 'embedding failure falls back to lexical', failingClient, 'embedding-failed'),
    await fallbackMatchesLexical(
      dataset,
      'vectors of another embedding profile are never used',
      createFixtureEmbeddingClient('fixture:other-model'),
      'semantic-index-empty',
    ),
    await partialIndex(dataset),
  ];

  const hybridModeQueries = first.diagnostics.filter((item) => item.mode === 'hybrid').length;
  const passed =
    repeatIdentical &&
    hybridModeQueries === dataset.queries.length &&
    [...lexicalChecks, ...hybridChecks].every((item) => item.passed);
  return {
    lexical,
    hybrid: first.quality,
    indexRun: first.indexRun,
    hybridModeQueries,
    repeatIdentical,
    lexicalChecks,
    hybridChecks,
    sweep,
    passed,
  };
}
