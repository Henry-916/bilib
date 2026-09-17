import { searchKnowledge } from '@/core/repositories/knowledge';
import type { SeededDataset } from './seed';

export interface RetrievedItem {
  /** Dataset chunk key, or `unknown:<chunkId>` for a chunk the dataset does not define. */
  key: string;
  chunkId: string;
  sourceId: string;
  score: number;
}

/** Any retrieval strategy under evaluation: Project keys in, ranked items out. */
export type Retriever = (query: string, projectKeys: readonly string[], limit: number) => Promise<RetrievedItem[]>;

export const LEXICAL_RETRIEVER_NAME = 'lexical searchKnowledge (current)';

/**
 * The production retrieval path, unchanged: `searchKnowledge` over the Project
 * ids the dataset was seeded with. Only ids are translated back to dataset keys.
 */
export function createLexicalRetriever(seeded: SeededDataset): Retriever {
  return async (query, projectKeys, limit) => {
    const projectIds = projectKeys.map((key) => {
      const id = seeded.projectIdByKey.get(key);
      if (!id) throw new Error(`Unknown project key ${key}`);
      return id;
    });
    const hits = await searchKnowledge(query, { projectIds }, limit);
    return hits.map((hit) => ({
      key: seeded.chunkKeyById.get(hit.chunk.id) ?? `unknown:${hit.chunk.id}`,
      chunkId: hit.chunk.id,
      sourceId: hit.source.id,
      score: hit.score,
    }));
  };
}
