import { searchKnowledgeHybrid, type HybridSearchDiagnostics } from '@/core/retrieval/hybrid';
import { buildSemanticIndex, type SemanticIndexRunResult } from '@/core/retrieval/semantic-index';
import type { RelevanceGateOptions } from '@/core/retrieval/fusion';
import { DEFAULT_MIN_LEXICAL_COVERAGE } from '@/core/retrieval/fusion';
import type { EmbeddingClient } from '@/llm/embeddings';
import { FIXTURE_MIN_SIMILARITY } from './fixture-embedding';
import type { Retriever } from './lexical';
import type { SeededDataset } from './seed';

export const HYBRID_RETRIEVER_NAME = 'hybrid searchKnowledgeHybrid (fixture concept embedding)';

export const FIXTURE_GATE: RelevanceGateOptions = {
  minSimilarity: FIXTURE_MIN_SIMILARITY,
  minLexicalCoverage: DEFAULT_MIN_LEXICAL_COVERAGE,
};

/** Builds the semantic index for a freshly seeded dataset through the production builder. */
export function indexSeededDataset(client: EmbeddingClient): Promise<SemanticIndexRunResult> {
  return buildSemanticIndex(client);
}

export function projectIdsFor(seeded: SeededDataset, projectKeys: readonly string[]): string[] {
  return projectKeys.map((key) => {
    const id = seeded.projectIdByKey.get(key);
    if (!id) throw new Error(`Unknown project key ${key}`);
    return id;
  });
}

/**
 * The production Hybrid path: `searchKnowledgeHybrid` with the given client
 * and gate over the seeded Project ids. Diagnostics of every call are kept so
 * the evaluation can prove no query silently fell back to lexical.
 */
export function createHybridRetriever(
  seeded: SeededDataset,
  client: EmbeddingClient | null,
  gate: RelevanceGateOptions = FIXTURE_GATE,
  diagnostics: HybridSearchDiagnostics[] = [],
): Retriever {
  return async (query, projectKeys, limit) => {
    const result = await searchKnowledgeHybrid(query, { projectIds: projectIdsFor(seeded, projectKeys) }, limit, {
      client,
      gate,
    });
    diagnostics.push(result.diagnostics);
    return result.hits.map((hit) => ({
      key: seeded.chunkKeyById.get(hit.chunk.id) ?? `unknown:${hit.chunk.id}`,
      chunkId: hit.chunk.id,
      sourceId: hit.source.id,
      score: hit.score,
    }));
  };
}
