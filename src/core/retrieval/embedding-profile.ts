import type { EmbeddingSettings, KnowledgeBaseSettings, KnowledgeRetrievalMode } from '../messaging';

/**
 * Pure helpers shared by the embedding client, the semantic index and
 * retrieval. Nothing here touches the network or storage, and nothing here
 * imports runtime values, so any context (worker, pages, tests) can use it.
 */

export const DEFAULT_EMBEDDING_SETTINGS: EmbeddingSettings = {
  baseURL: '',
  apiKey: '',
  model: '',
  dimensions: 0,
  batchSize: 10,
  minSimilarity: 0.45,
};

export const MAX_EMBEDDING_BATCH_SIZE = 256;
export const MAX_EMBEDDING_DIMENSIONS = 8192;

export interface ResolvedRetrievalSettings {
  mode: KnowledgeRetrievalMode;
  embedding: EmbeddingSettings;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function normalizeEmbeddingSettings(value: Partial<EmbeddingSettings> | undefined): EmbeddingSettings {
  const raw = value ?? {};
  const dimensions = Math.floor(finiteOr(raw.dimensions, DEFAULT_EMBEDDING_SETTINGS.dimensions));
  const batchSize = Math.floor(finiteOr(raw.batchSize, DEFAULT_EMBEDDING_SETTINGS.batchSize));
  const minSimilarity = finiteOr(raw.minSimilarity, DEFAULT_EMBEDDING_SETTINGS.minSimilarity);
  return {
    baseURL: typeof raw.baseURL === 'string' ? raw.baseURL.trim().replace(/\/+$/, '') : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    dimensions: dimensions > 0 ? Math.min(dimensions, MAX_EMBEDDING_DIMENSIONS) : 0,
    batchSize: batchSize > 0 ? Math.min(batchSize, MAX_EMBEDDING_BATCH_SIZE) : DEFAULT_EMBEDDING_SETTINGS.batchSize,
    minSimilarity: Math.min(1, Math.max(-1, minSimilarity)),
  };
}

/** Settings written before Hybrid existed resolve to lexical with an empty embedding config. */
export function resolveKnowledgeRetrievalSettings(
  knowledgeBase: Partial<KnowledgeBaseSettings> | undefined,
): ResolvedRetrievalSettings {
  return {
    mode: knowledgeBase?.retrievalMode === 'hybrid' ? 'hybrid' : 'lexical',
    embedding: normalizeEmbeddingSettings(knowledgeBase?.embedding),
  };
}

/** Enough to call an endpoint. The api key may legitimately be empty for local gateways. */
export function isEmbeddingConfigured(embedding: EmbeddingSettings): boolean {
  if (!embedding.model) return false;
  try {
    const protocol = new URL(embedding.baseURL).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** 64-bit FNV-style fingerprint, the same construction as transcript versions. */
export function hashText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x27d4eb2f;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ ((code >> 8) | (code << 8)), 0x5bd1e995);
  }
  h1 = Math.imul(h1 ^ text.length, 0x01000193);
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Identity of the vector space. Vectors from a different endpoint, model or
 * requested dimension count are never comparable, so any of those changing
 * makes every stored vector stale. The api key is deliberately excluded:
 * rotating a key does not change the model.
 */
export function embeddingProfileKey(embedding: EmbeddingSettings): string {
  const normalized = normalizeEmbeddingSettings(embedding);
  return `emb1:${hashText(`${normalized.baseURL.toLowerCase()}\n${normalized.model}\n${normalized.dimensions}`)}`;
}

/** The exact text sent to the embedding service for one chunk. */
export function embeddingTextForChunk(chunk: { videoTitle: string; content: string }): string {
  return `${chunk.videoTitle}\n${chunk.content}`;
}

/** Freshness fingerprint of a chunk's embedding text; changes whenever the chunk or its title does. */
export function chunkEmbeddingHash(chunk: { videoTitle: string; content: string }): string {
  return `t1:${hashText(embeddingTextForChunk(chunk))}`;
}
