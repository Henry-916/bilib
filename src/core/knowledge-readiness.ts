/**
 * User-facing Knowledge readiness for a Project Source.
 *
 * "Added to a Project" is not the same as "retrievable by Project RAG". This
 * module is the single place that turns durable facts (KnowledgeDocument,
 * stored chunks, stored transcripts) plus the worker's in-flight work into
 * one readiness value, so no UI has to interpret KnowledgeDocument fields.
 */

export type KnowledgeReadiness =
  /** Not retrievable yet; content exists or can be fetched headlessly. */
  | 'pending'
  /** An index or import operation for this Source is running in the worker. */
  | 'indexing'
  /** An indexed KnowledgeDocument with stored chunks exists. */
  | 'ready'
  /** The latest index attempt failed and nothing retrievable exists. */
  | 'failed'
  /** No stored transcript, and this Source cannot fetch one in the background. */
  | 'needs-source-content';

/** Durable and in-flight facts about one Source, gathered by the worker. */
export interface SourceKnowledgeFacts {
  sourceId: string;
  document: {
    status: 'indexed' | 'failed';
    errorMessage?: string;
    updatedAt: number;
  } | null;
  /** Chunks actually stored for the document, not its recorded count. */
  storedChunks: number;
  hasOriginalTranscript: boolean;
  /** Whether IMPORT_PROJECT_SOURCE can fetch a transcript without a tab. */
  canFetchTranscript: boolean;
  inFlight: boolean;
}

export interface SourceKnowledgeStatus {
  sourceId: string;
  readiness: KnowledgeReadiness;
  /** Failure detail; on a `ready` Source it describes a failed later refresh. */
  error?: string;
  chunksCount: number;
  updatedAt?: number;
  hasOriginalTranscript: boolean;
  canFetchTranscript: boolean;
  /** Number of Projects this Source currently belongs to (including this one). */
  projectCount: number;
}

export interface ProjectKnowledgeSummary {
  total: number;
  ready: number;
  indexing: number;
  /** `pending` plus `needs-source-content`: not retrievable, not failed. */
  pending: number;
  failed: number;
}

export function resolveKnowledgeReadiness(
  facts: SourceKnowledgeFacts,
): { readiness: KnowledgeReadiness; error?: string } {
  const { document } = facts;
  if (facts.inFlight) return { readiness: 'indexing' };

  if (document?.status === 'indexed' && facts.storedChunks > 0) {
    // Still retrievable from the previous index even if a later refresh failed.
    return document.errorMessage
      ? { readiness: 'ready', error: document.errorMessage }
      : { readiness: 'ready' };
  }

  if (document?.status === 'failed') {
    return { readiness: 'failed', error: document.errorMessage || '建立知识失败' };
  }

  if (document?.status === 'indexed') {
    // A document without chunks cannot answer anything; never call it ready.
    return {
      readiness: 'failed',
      error: document.errorMessage || '知识索引缺少可检索内容，请重新建立',
    };
  }

  if (!facts.hasOriginalTranscript && !facts.canFetchTranscript) {
    return { readiness: 'needs-source-content' };
  }
  return { readiness: 'pending' };
}

export function summarizeKnowledgeReadiness(
  statuses: readonly Pick<SourceKnowledgeStatus, 'readiness'>[],
): ProjectKnowledgeSummary {
  const summary: ProjectKnowledgeSummary = { total: 0, ready: 0, indexing: 0, pending: 0, failed: 0 };
  for (const status of statuses) {
    summary.total += 1;
    switch (status.readiness) {
      case 'ready':
        summary.ready += 1;
        break;
      case 'indexing':
        summary.indexing += 1;
        break;
      case 'failed':
        summary.failed += 1;
        break;
      default:
        summary.pending += 1;
    }
  }
  return summary;
}

export const KNOWLEDGE_READINESS_LABEL: Record<KnowledgeReadiness, string> = {
  ready: '可检索',
  pending: '待建立',
  indexing: '建立中',
  failed: '建立失败',
  'needs-source-content': '缺少字幕',
};
