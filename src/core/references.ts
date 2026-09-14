/**
 * Unified message reference contract following the documented architecture
 * (docs/architecture.md §4.8). This is a pure, dependency-free data model:
 * it must never import from repositories or messaging, and producers must
 * populate it only from records that passed their own scope/integrity
 * validation — never from model or caller input.
 */
export interface MessageReference {
  /** Stable citation id; for knowledge chunks this is `knowledge:${chunk.id}`. */
  id: string;
  /** Source kind the citation points at; knowledge citations come from video Sources. */
  kind: 'video';
  /** Id of the verified persisted Source backing this citation. */
  sourceId: string;
  /** Id of the verified Knowledge document backing this citation. */
  documentId?: string;
  /** Id of the verified Knowledge chunk backing this citation. */
  chunkId?: string;
  /**
   * Present only when the effective search scope attributes the Source to
   * exactly one project; omitted entirely for shared or ambiguous scope.
   */
  projectId?: string;
  /** Trusted persisted Source title, never chunk or caller metadata. */
  title: string;
  /** Trusted persisted Source url, never chunk or caller metadata. */
  url: string;
  /** Verified chunk time range start in milliseconds. */
  fromMs: number;
  /** Verified chunk time range end in milliseconds. */
  toMs: number;
}
