import type { KnowledgeBaseSettings } from '../messaging';
import type { KnowledgeHit, KnowledgeSearchScope } from '../repositories/knowledge';
import { createOpenAiEmbeddingClient, type EmbeddingClient } from '@/llm/embeddings';
import { isEmbeddingConfigured, resolveKnowledgeRetrievalSettings } from './embedding-profile';
import { hybridGateOptions, searchKnowledgeHybrid } from './hybrid';

/** The retrieval behind the Agent's `search_knowledge` tool. */
export type KnowledgeSearchFn = (
  query: string,
  scope: KnowledgeSearchScope,
  limit: number,
) => Promise<KnowledgeHit[]>;

export interface ConfiguredKnowledgeSearchDeps {
  createClient?: (settings: ReturnType<typeof resolveKnowledgeRetrievalSettings>['embedding']) => EmbeddingClient;
}

/**
 * Resolves the Agent's Knowledge retrieval from the user's settings. Lexical
 * mode (the default) returns `null`, meaning "use the production lexical
 * search unchanged" — no embedding client exists and nothing leaves the
 * device. Hybrid mode returns a search that degrades to lexical on its own.
 */
export function createConfiguredKnowledgeSearch(
  knowledgeBase: Partial<KnowledgeBaseSettings> | undefined,
  deps: ConfiguredKnowledgeSearchDeps = {},
): KnowledgeSearchFn | null {
  const settings = resolveKnowledgeRetrievalSettings(knowledgeBase);
  if (settings.mode !== 'hybrid') return null;
  const client = isEmbeddingConfigured(settings.embedding)
    ? (deps.createClient ?? createOpenAiEmbeddingClient)(settings.embedding)
    : null;
  const gate = hybridGateOptions(settings.embedding.minSimilarity);
  return async (query, scope, limit) => {
    const result = await searchKnowledgeHybrid(query, scope, limit, { client, gate });
    if (result.diagnostics.mode === 'lexical-fallback' && result.diagnostics.fallbackReason === 'embedding-failed') {
      console.warn('[vsub/knowledge] hybrid search fell back to lexical:', result.diagnostics.error);
    }
    return result.hits;
  };
}
