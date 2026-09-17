import {
  getKnowledgeHitsInScope,
  searchKnowledge,
  searchKnowledgeSemantic,
  type KnowledgeHit,
  type KnowledgeSearchScope,
} from '../repositories/knowledge';
import type { EmbeddingClient } from '@/llm/embeddings';
import {
  applyRelevanceGate,
  DEFAULT_MIN_LEXICAL_COVERAGE,
  reciprocalRankFusion,
  lexicalCoverage,
  type RelevanceGateOptions,
} from './fusion';

/**
 * Hybrid Knowledge retrieval: the production lexical search, embedding
 * similarity over the same Project scope, a relevance gate, and RRF.
 *
 * Lexical is the floor. Whenever the semantic side cannot contribute — no
 * client, the query embedding fails or times out, or no chunk in scope has a
 * fresh vector — the result is exactly `searchKnowledge(query, scope, limit)`.
 */

export const HYBRID_CANDIDATE_DEPTH = 50;
export const QUERY_EMBEDDING_TIMEOUT_MS = 8_000;

export type HybridFallbackReason =
  | 'empty-query'
  | 'no-embedding-client'
  | 'embedding-failed'
  | 'semantic-index-empty';

export interface HybridSearchDiagnostics {
  mode: 'hybrid' | 'lexical-fallback';
  fallbackReason?: HybridFallbackReason;
  error?: string;
  /** Retrievable chunks in scope, and how many had a fresh vector. */
  candidates?: number;
  freshVectors?: number;
}

export interface HybridSearchResult {
  hits: KnowledgeHit[];
  diagnostics: HybridSearchDiagnostics;
}

export interface HybridSearchOptions {
  client: EmbeddingClient | null;
  gate: RelevanceGateOptions;
  signal?: AbortSignal;
  timeoutMs?: number;
  depth?: number;
}

export function hybridGateOptions(minSimilarity: number): RelevanceGateOptions {
  return { minSimilarity, minLexicalCoverage: DEFAULT_MIN_LEXICAL_COVERAGE };
}

async function embedQuery(
  client: EmbeddingClient,
  query: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Float32Array> {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new DOMException('Query embedding timed out', 'TimeoutError'));
        reject(new Error(`Query embedding timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });
    const [vector] = await Promise.race([client.embed([query], controller.signal), timeout]);
    if (!vector || vector.length === 0) throw new Error('Query embedding is empty');
    return vector;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function searchKnowledgeHybrid(
  query: string,
  scope: KnowledgeSearchScope,
  limit: number,
  options: HybridSearchOptions,
): Promise<HybridSearchResult> {
  const cappedLimit = Math.max(1, limit);
  const depth = Math.max(cappedLimit, options.depth ?? HYBRID_CANDIDATE_DEPTH);
  // Unchanged production lexical search; also the fallback result.
  const lexicalHits = await searchKnowledge(query, scope, depth);
  const lexicalOnly = (diagnostics: HybridSearchDiagnostics): HybridSearchResult => ({
    hits: lexicalHits.slice(0, cappedLimit),
    diagnostics,
  });

  if (!query.trim()) return lexicalOnly({ mode: 'lexical-fallback', fallbackReason: 'empty-query' });
  if (!options.client) return lexicalOnly({ mode: 'lexical-fallback', fallbackReason: 'no-embedding-client' });

  let queryVector: Float32Array;
  try {
    queryVector = await embedQuery(options.client, query.trim(), options.timeoutMs ?? QUERY_EMBEDDING_TIMEOUT_MS, options.signal);
  } catch (error: unknown) {
    if (options.signal?.aborted) throw error;
    return lexicalOnly({
      mode: 'lexical-fallback',
      fallbackReason: 'embedding-failed',
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const semantic = await searchKnowledgeSemantic(queryVector, scope, {
    profileKey: options.client.profileKey,
    limit: depth,
  });
  if (semantic.freshVectors === 0) {
    return lexicalOnly({
      mode: 'lexical-fallback',
      fallbackReason: 'semantic-index-empty',
      candidates: semantic.candidates,
      freshVectors: 0,
    });
  }

  const gated = applyRelevanceGate(
    lexicalHits.map((hit) => ({
      id: hit.chunk.id,
      score: hit.score,
      coverage: lexicalCoverage(query, hit.chunk),
      // While the index is partial, chunks without a vector keep lexical as their floor.
      semanticallyIndexed: semantic.freshChunkIds.has(hit.chunk.id),
    })),
    semantic.hits.map((hit) => ({ id: hit.chunk.id, similarity: hit.similarity })),
    options.gate,
  );
  const fused = reciprocalRankFusion(gated.lexical, gated.semantic).slice(0, cappedLimit);
  const diagnostics: HybridSearchDiagnostics = {
    mode: 'hybrid',
    candidates: semantic.candidates,
    freshVectors: semantic.freshVectors,
  };
  if (fused.length === 0) return { hits: [], diagnostics };

  // Every fused id is re-read through the scoped single-chunk validation, so
  // the chunk and reference that leave here are current, whichever list
  // nominated them.
  const validated = await getKnowledgeHitsInScope(fused.map((candidate) => candidate.id), scope);
  const hits: KnowledgeHit[] = [];
  for (const candidate of fused) {
    const hit = validated.get(candidate.id);
    if (hit) hits.push({ ...hit, score: candidate.rrf });
  }
  return { hits, diagnostics };
}
