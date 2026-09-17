import type { KnowledgeDocument } from './repositories/knowledge';

/**
 * In-worker notification that a Source's Knowledge was (re)indexed and
 * committed. Optional derived indexes (the semantic index) subscribe to stay
 * current. Listeners run after the write and can never fail it.
 */
type KnowledgeIndexedListener = (document: KnowledgeDocument) => void;

const listeners = new Set<KnowledgeIndexedListener>();

export function onKnowledgeIndexed(listener: KnowledgeIndexedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function emitKnowledgeIndexed(document: KnowledgeDocument): KnowledgeDocument {
  for (const listener of listeners) {
    try {
      listener(document);
    } catch (error) {
      console.error('[vsub] knowledge indexed listener failed', error);
    }
  }
  return document;
}
