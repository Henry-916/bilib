import { dbTransaction, STORES } from '../db';
import type { Project, ProjectSource, Source } from '../domain';
import { isEffectiveMembership, isUsableMembershipId } from './memberships';
import type { KnowledgeDocument } from './knowledge';

/** Durable Knowledge facts for one effective Source of a Project. */
export interface ProjectSourceKnowledgeRecord {
  source: Source;
  /** Effective memberships of this Source across all Projects. */
  projectCount: number;
  document: KnowledgeDocument | null;
  /** Chunks stored under `document.id`, counted rather than trusted. */
  storedChunks: number;
  hasOriginalTranscript: boolean;
}

/**
 * Reads the Knowledge facts of every effective Source in a Project with one
 * readonly transaction: the relationship and document stores are each read
 * once, transcript presence comes from the transcript keys alone, and only
 * indexed documents get a chunk count. This keeps the Workspace list at a
 * single worker request regardless of how many Sources a Project has.
 *
 * Resolves `null` when the Project does not exist.
 */
export function readProjectSourceKnowledgeRecords(
  projectId: string,
): Promise<ProjectSourceKnowledgeRecord[] | null> {
  if (!isUsableMembershipId(projectId)) return Promise.resolve(null);
  return dbTransaction<ProjectSourceKnowledgeRecord[] | null>(
    [
      STORES.projects,
      STORES.sources,
      STORES.projectSources,
      STORES.knowledgeDocuments,
      STORES.knowledgeChunks,
      STORES.transcripts,
    ],
    'readonly',
    (transaction, complete, fail) => {
      const projectsRequest = transaction.objectStore(STORES.projects).getAll();
      const sourcesRequest = transaction.objectStore(STORES.sources).getAll();
      const membershipsRequest = transaction.objectStore(STORES.projectSources).getAll();
      const documentsRequest = transaction.objectStore(STORES.knowledgeDocuments).getAll();
      const transcriptKeysRequest = transaction.objectStore(STORES.transcripts).getAllKeys();
      const chunksIndex = transaction.objectStore(STORES.knowledgeChunks).index('by_documentId');

      let remaining = 5;
      let failed = false;
      const onError = (request: IDBRequest, message: string) => () => {
        if (failed) return;
        failed = true;
        fail(request.error ?? new Error(message));
      };

      const finish = (): void => {
        remaining -= 1;
        if (remaining !== 0 || failed) return;
        try {
          const projects = projectsRequest.result as Project[];
          const sources = sourcesRequest.result as Source[];
          const memberships = membershipsRequest.result as ProjectSource[];
          const documents = documentsRequest.result as KnowledgeDocument[];
          const transcriptKeys = transcriptKeysRequest.result as IDBValidKey[];

          const projectsById = new Map(projects.map((project) => [project.id, project]));
          if (!projectsById.has(projectId)) {
            complete(null);
            return;
          }
          const sourcesById = new Map(sources.map((source) => [source.id, source]));

          const projectCounts = new Map<string, number>();
          const orderedSourceIds: string[] = [];
          for (const membership of memberships) {
            if (!isEffectiveMembership(membership, sourcesById, projectsById)) continue;
            projectCounts.set(membership.sourceId, (projectCounts.get(membership.sourceId) ?? 0) + 1);
            if (membership.projectId === projectId) orderedSourceIds.push(membership.sourceId);
          }

          const videoKeysWithOriginal = new Set<string>();
          for (const key of transcriptKeys) {
            if (typeof key !== 'string') continue;
            const marker = key.indexOf(':original:');
            if (marker > 0) videoKeysWithOriginal.add(key.slice(0, marker));
          }

          const documentsBySource = new Map<string, KnowledgeDocument[]>();
          for (const document of documents) {
            if (!document || typeof document.sourceId !== 'string') continue;
            const list = documentsBySource.get(document.sourceId) ?? [];
            list.push(document);
            documentsBySource.set(document.sourceId, list);
          }

          const records: ProjectSourceKnowledgeRecord[] = [];
          for (const sourceId of orderedSourceIds) {
            const source = sourcesById.get(sourceId);
            if (!source) continue;
            const videoKey = source.video ? `${source.video.tid}:${source.video.vid}` : null;
            const owned = documentsBySource.get(sourceId) ?? [];
            // Prefer the canonical per-video document, then any indexed one.
            const document =
              owned.find((doc) => videoKey !== null && doc.id === `doc_${videoKey}`) ??
              owned.find((doc) => doc.status === 'indexed') ??
              owned[0] ??
              null;
            records.push({
              source,
              projectCount: projectCounts.get(sourceId) ?? 0,
              document,
              storedChunks: 0,
              hasOriginalTranscript: videoKey !== null && videoKeysWithOriginal.has(videoKey),
            });
          }

          const toCount = records.filter((record) => record.document?.status === 'indexed');
          if (toCount.length === 0) {
            complete(records);
            return;
          }
          let pendingCounts = toCount.length;
          for (const record of toCount) {
            const countRequest = chunksIndex.count(record.document!.id);
            countRequest.onsuccess = () => {
              record.storedChunks = countRequest.result;
              pendingCounts -= 1;
              if (pendingCounts === 0 && !failed) complete(records);
            };
            countRequest.onerror = onError(countRequest, 'Unable to count knowledge chunks');
          }
        } catch (error) {
          failed = true;
          fail(error);
        }
      };

      projectsRequest.onsuccess = finish;
      sourcesRequest.onsuccess = finish;
      membershipsRequest.onsuccess = finish;
      documentsRequest.onsuccess = finish;
      transcriptKeysRequest.onsuccess = finish;
      projectsRequest.onerror = onError(projectsRequest, 'Unable to inspect projects');
      sourcesRequest.onerror = onError(sourcesRequest, 'Unable to inspect sources');
      membershipsRequest.onerror = onError(membershipsRequest, 'Unable to inspect memberships');
      documentsRequest.onerror = onError(documentsRequest, 'Unable to inspect knowledge documents');
      transcriptKeysRequest.onerror = onError(transcriptKeysRequest, 'Unable to inspect transcripts');
    },
  );
}
