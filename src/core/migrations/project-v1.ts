export const DATA_MIGRATION_META_KEY = 'dataMigrationVersion';
export const PROJECT_DATA_MIGRATION_VERSION = 2;
import { isCanonicalMembershipTuple } from '../repositories/memberships';
import { runConversationScopeMigration } from './conversation-scope-v1';

const P1_DATA_MIGRATION_VERSION = 1;
const LEGACY_PROJECT_ID = 'system:legacy-knowledge';
const LEGACY_PROJECT_NAME = '已有知识库';

const STORES = {
  conversations: 'conversations',
  messages: 'messages',
  transcripts: 'transcripts',
  knowledgeDocuments: 'knowledgeDocuments',
  knowledgeChunks: 'knowledgeChunks',
  projects: 'projects',
  sources: 'sources',
  projectSources: 'projectSources',
  // v4 store; listed so the migration transaction spans the whole schema.
  knowledgeVectors: 'knowledgeVectors',
  meta: 'meta',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

type RecordValue = Record<string, unknown>;

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null;
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function legacySourceVideo(videoKey: string): { tid: string; vid: string } | undefined {
  const separator = videoKey.indexOf(':');
  if (separator <= 0 || separator === videoKey.length - 1) return undefined;
  const tid = videoKey.slice(0, separator);
  const vid = videoKey.slice(separator + 1);
  if (!['youtube', 'bilibili', 'generic'].includes(tid) || !vid.trim()) return undefined;
  return {
    tid,
    vid,
  };
}

const REQUIRED_INDEXES: Readonly<Record<StoreName, readonly string[]>> = {
  [STORES.conversations]: ['by_videoKey', 'by_projectId'],
  [STORES.messages]: ['by_conversationId'],
  [STORES.transcripts]: ['by_videoKey'],
  [STORES.knowledgeDocuments]: ['by_videoKey', 'by_sourceId'],
  [STORES.knowledgeChunks]: ['by_documentId', 'by_sourceId'],
  [STORES.projects]: ['by_updatedAt'],
  [STORES.sources]: ['by_canonicalKey', 'by_updatedAt'],
  [STORES.projectSources]: ['by_projectId', 'by_sourceId'],
  [STORES.knowledgeVectors]: ['by_documentId', 'by_sourceId'],
  [STORES.meta]: [],
};

function verifyV3Schema(db: IDBDatabase, transaction: IDBTransaction): void {
  if (db.version < 3) {
    throw new Error(`Expected IndexedDB version at least 3, got ${db.version}`);
  }
  for (const [storeName, indexNames] of Object.entries(REQUIRED_INDEXES) as [StoreName, readonly string[]][]) {
    if (!db.objectStoreNames.contains(storeName)) {
      throw new Error(`Missing IndexedDB store ${storeName}`);
    }
    const store = transaction.objectStore(storeName);
    for (const indexName of indexNames) {
      if (!store.indexNames.contains(indexName)) {
        throw new Error(`Missing IndexedDB index ${storeName}.${indexName}`);
      }
    }
  }
}

/**
 * P0/P1 data migration. The v3 schema is deliberately additive: legacy rows
 * are not rewritten, re-keyed, or deleted. This makes the migration safe to
 * retry and leaves old conversations, messages, transcripts, and knowledge
 * records readable verbatim until the later source-owned knowledge slice.
 */
export function runProjectV1Migration(db: IDBDatabase): Promise<void> {
  return runMigrationTransaction(db, P1_DATA_MIGRATION_VERSION, (transaction, complete, fail) => {
    try {
      verifyV3Schema(db, transaction);
      const meta = transaction.objectStore(STORES.meta);
      const request = meta.get(DATA_MIGRATION_META_KEY);
      request.onsuccess = () => {
        const value = request.result as { id: string; value?: unknown } | undefined;
        if (typeof value?.value === 'number' && value.value >= P1_DATA_MIGRATION_VERSION) {
          complete(undefined);
          return;
        }
        try {
          meta.put({ id: DATA_MIGRATION_META_KEY, value: P1_DATA_MIGRATION_VERSION });
          complete(undefined);
        } catch (error) {
          fail(error);
        }
      };
      request.onerror = () => fail(request.error ?? new Error('Unable to read migration state'));
    } catch (error) {
      fail(error);
    }
  });
}

function runMigrationTransaction(
  db: IDBDatabase,
  expectedVersion: number,
  body: (transaction: IDBTransaction, complete: (value: void) => void, fail: (error: unknown) => void) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(Object.values(STORES), 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }

    let finished = false;
    const fail = (error: unknown): void => {
      if (finished) return;
      finished = true;
      try {
        transaction.abort();
      } catch {
        // The transaction may already be completing.
      }
      reject(error);
    };

    transaction.onerror = () => fail(transaction.error ?? new Error('Data migration failed'));
    transaction.onabort = () => fail(transaction.error ?? new Error('Data migration aborted'));
    transaction.oncomplete = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };

    try {
      verifyV3Schema(db, transaction);
      const meta = transaction.objectStore(STORES.meta);
      const request = meta.get(DATA_MIGRATION_META_KEY);
      request.onsuccess = () => {
        if (finished) return;
        const value = request.result as { id: string; value?: unknown } | undefined;
        if (typeof value?.value === 'number' && value.value >= expectedVersion) return;
        body(transaction, () => undefined, fail);
      };
      request.onerror = () => fail(request.error ?? new Error('Unable to read migration state'));
    } catch (error) {
      fail(error);
    }
  });
}

export function runDataMigrations(db: IDBDatabase): Promise<void> {
  return runProjectV1Migration(db)
    .then(() => runLegacyKnowledgeMigration(db))
    .then(() => runConversationScopeMigration(db));
}

function runLegacyKnowledgeMigration(db: IDBDatabase): Promise<void> {
  return runMigrationTransaction(db, PROJECT_DATA_MIGRATION_VERSION, (transaction, complete, fail) => {
    try {
      verifyV3Schema(db, transaction);
      const meta = transaction.objectStore(STORES.meta);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunks = transaction.objectStore(STORES.knowledgeChunks);
      const projects = transaction.objectStore(STORES.projects);
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const markerRequest = meta.get(DATA_MIGRATION_META_KEY);

      markerRequest.onsuccess = () => {
        const marker = markerRequest.result as { value?: unknown } | undefined;
        if (typeof marker?.value === 'number' && marker.value >= PROJECT_DATA_MIGRATION_VERSION) {
          complete(undefined);
          return;
        }

        const projectsRequest = projects.getAll();
        projectsRequest.onsuccess = () => {
          const documentsRequest = documents.getAll();
          documentsRequest.onsuccess = () => {
            migrateLegacyDocuments(
              documentsRequest.result.filter(isRecord),
              projectsRequest.result.filter(isRecord),
              documents,
              chunks,
              projects,
              sources,
              memberships,
              meta,
              complete,
              fail,
            );
          };
          documentsRequest.onerror = () => fail(documentsRequest.error ?? new Error('Unable to inspect knowledge documents'));
        };
        projectsRequest.onerror = () => fail(projectsRequest.error ?? new Error('Unable to inspect projects'));
      };
      markerRequest.onerror = () => fail(markerRequest.error ?? new Error('Unable to read migration state'));
    } catch (error) {
      fail(error);
    }
  });
}

function migrateLegacyDocuments(
  legacyDocuments: RecordValue[],
  existingProjects: RecordValue[],
  documents: IDBObjectStore,
  chunks: IDBObjectStore,
  projects: IDBObjectStore,
  sources: IDBObjectStore,
  memberships: IDBObjectStore,
  meta: IDBObjectStore,
  complete: (value: void) => void,
  fail: (error: unknown) => void,
): void {
  let position = 0;
  let legacyProjectReady = false;
  let legacyProjectRequestPending = false;
  const projectIds = new Set<string>(
    existingProjects.filter((project) => hasUsableString(project.id)).map((project) => project.id as string),
  );

  const finish = (): void => {
    try {
      meta.put({ id: DATA_MIGRATION_META_KEY, value: PROJECT_DATA_MIGRATION_VERSION });
      complete(undefined);
    } catch (error) {
      fail(error);
    }
  };

  const ensureLegacyProject = (ready: () => void): void => {
    if (legacyProjectReady) {
      ready();
      return;
    }
    if (legacyProjectRequestPending) {
      // This migration is deliberately serial, so this is only a guard against
      // accidentally issuing two project requests while handling one row.
      fail(new Error('Legacy project creation was requested concurrently'));
      return;
    }
    legacyProjectRequestPending = true;
    const projectRequest = projects.get(LEGACY_PROJECT_ID);
    projectRequest.onsuccess = () => {
      try {
        if (projectRequest.result) {
          legacyProjectReady = true;
          projectIds.add(LEGACY_PROJECT_ID);
          ready();
          return;
        }
        const now = Date.now();
        const createRequest = projects.put({
          id: LEGACY_PROJECT_ID,
          name: LEGACY_PROJECT_NAME,
          createdAt: now,
          updatedAt: now,
        });
        createRequest.onsuccess = () => {
          legacyProjectReady = true;
          projectIds.add(LEGACY_PROJECT_ID);
          ready();
        };
        createRequest.onerror = () => fail(createRequest.error ?? new Error('Unable to create legacy project'));
      } catch (error) {
        fail(error);
      }
    };
    projectRequest.onerror = () => fail(projectRequest.error ?? new Error('Unable to inspect legacy project'));
  };

  const completeMigration = (): void => {
    try {
      // This is intentionally the last write. A retry therefore sees marker v1
      // whenever a valid document could not be given complete source ownership.
      meta.put({ id: DATA_MIGRATION_META_KEY, value: PROJECT_DATA_MIGRATION_VERSION });
      complete(undefined);
    } catch (error) {
      fail(error);
    }
  };

  const next = (): void => {
    const document = legacyDocuments[position++];
    if (!document) {
      completeMigration();
      return;
    }

    const documentId = document.id;
    const videoKey = document.videoKey;
    // A malformed legacy row remains untouched: without both identities there
    // is no safe canonical source, URL, or chunk/document re-key to invent.
    // It is not a migratable Knowledge document, so it cannot make us create
    // the legacy Project by itself.
    const parsedVideo = hasUsableString(videoKey) ? legacySourceVideo(videoKey) : undefined;
    const normalizedVideoKey = parsedVideo ? `${parsedVideo.tid}:${parsedVideo.vid.trim()}` : undefined;
    const video = parsedVideo && normalizedVideoKey
      ? { tid: parsedVideo.tid, vid: normalizedVideoKey.slice(parsedVideo.tid.length + 1) }
      : undefined;
    if (!hasUsableString(documentId) || !hasUsableString(videoKey) || !video || !normalizedVideoKey) {
      queueMicrotask(next);
      return;
    }

    const chunkRequest = chunks.index('by_documentId').getAll(documentId);
    chunkRequest.onsuccess = () => {
      const documentChunks = chunkRequest.result.filter(isRecord);
      const canonicalKey = `video:${normalizedVideoKey}`;
      const existingSourceId = hasUsableString(document.sourceId) ? document.sourceId : undefined;
      const sourceRequest = existingSourceId ? sources.get(existingSourceId) : undefined;
      const defaultSourceId = `source:${canonicalKey}`;
      const canonicalRequest = sources.index('by_canonicalKey').openCursor(canonicalKey);

      const finishSource = (source: RecordValue & { id: string }, needsWrite: boolean): void => {
        try {
          if (needsWrite) sources.put(source);
          inspectSourceMemberships(source.id, memberships, projectIds, () => {
            try {
              const needsDocumentRepair = document.sourceId !== source.id || document.videoKey !== normalizedVideoKey;
              const needsChunkRepair = !chunksAgree(documentChunks, source.id, normalizedVideoKey);
              const repairRows = (): void => {
                try {
                  if (needsDocumentRepair) documents.put({ ...document, sourceId: source.id, videoKey: normalizedVideoKey });
                  if (needsChunkRepair) {
                    for (const chunk of documentChunks) {
                      chunks.put({ ...chunk, sourceId: source.id, videoKey: normalizedVideoKey });
                    }
                  }
                  queueMicrotask(next);
                } catch (error) {
                  fail(error);
                }
              };
              ensureLegacyProject(() => {
                try {
                  const membershipId = `${LEGACY_PROJECT_ID}:${source.id}`;
                  const legacyMembershipRequest = memberships.get(membershipId);
                  legacyMembershipRequest.onsuccess = () => {
                    try {
                      if (!legacyMembershipRequest.result) {
                        memberships.put({
                          id: membershipId,
                          projectId: LEGACY_PROJECT_ID,
                          sourceId: source.id,
                          addedAt: Date.now(),
                        });
                      }
                      repairRows();
                    } catch (error) {
                      fail(error);
                    }
                  };
                  legacyMembershipRequest.onerror = () =>
                    fail(legacyMembershipRequest.error ?? new Error('Unable to inspect legacy project membership'));
                } catch (error) {
                  fail(error);
                }
              });
            } catch (error) {
              fail(error);
            }
          }, fail);
        } catch (error) {
          fail(error);
        }
      };

      const chooseCollisionSafeId = (): void => {
        const keysRequest = sources.getAllKeys();
        keysRequest.onsuccess = () => {
          try {
            const occupied = new Set(keysRequest.result.map((key) => String(key)));
            let attempt = 0;
            let sourceId = defaultSourceId;
            while (occupied.has(sourceId)) {
              attempt += 1;
              sourceId = `${defaultSourceId}:legacy-${attempt}`;
            }
            finishSource(createLegacySource(document, canonicalKey, normalizedVideoKey, video, sourceId), true);
          } catch (error) {
            fail(error);
          }
        };
        keysRequest.onerror = () => fail(keysRequest.error ?? new Error('Unable to inspect legacy source ids'));
      };

      const resolveSource = (
        existing: RecordValue | undefined,
        canonical: RecordValue | undefined,
        canonicalPrimaryKey: IDBValidKey | undefined,
      ): void => {
        // A source found by canonical key is authoritative. It may be malformed,
        // but it is safe to repair because it already occupies this canonical key.
        if (canonical !== undefined) {
          if (!hasUsableString(canonical.id)) {
            if (canonicalPrimaryKey === undefined) {
              fail(new Error(`Unable to resolve the malformed canonical source for ${documentId}`));
              return;
            }
            const deleteRequest = sources.delete(canonicalPrimaryKey);
            deleteRequest.onsuccess = () => chooseCollisionSafeId();
            deleteRequest.onerror = () => fail(deleteRequest.error ?? new Error('Unable to remove malformed canonical source'));
            return;
          }
          const valid = sourceIdentityMatches(canonical, canonicalKey, video);
          finishSource(
            valid
              ? canonical
              : repairSource(canonical as RecordValue & { id: string }, document, canonicalKey, video, canonical.id),
            !valid,
          );
          return;
        }

        // A document's sourceId is only reusable when it is already the target
        // identity or has no conflicting canonical identity. In particular, a
        // fully identified source for another video must never be retargeted.
        if (existing !== undefined && hasUsableString(existing.id)) {
          if (sourceIdentityMatches(existing, canonicalKey, video)) {
            finishSource(existing, false);
            return;
          }
          if (!hasUsableString(existing.canonicalKey)) {
            finishSource(repairSource(existing as RecordValue & { id: string }, document, canonicalKey, video, existing.id), true);
            return;
          }
          if (existing.canonicalKey === canonicalKey) {
            finishSource(repairSource(existing as RecordValue & { id: string }, document, canonicalKey, video, existing.id), true);
            return;
          }
        }

        // The deterministic id can be occupied by an unrelated source. Never
        // overwrite it; probe deterministic suffixes until a free id is found.
        chooseCollisionSafeId();
      };

      let canonicalDone = false;
      let sourceDone = !sourceRequest;
      let resolved = false;
      const resolveRequests = (): void => {
        if (resolved || !canonicalDone || !sourceDone) return;
        resolved = true;
        const existing = sourceRequest?.result as RecordValue | undefined;
        const cursor = canonicalRequest.result as IDBCursorWithValue | null;
        resolveSource(existing, cursor ? (cursor.value as RecordValue) : undefined, cursor?.primaryKey);
      };
      canonicalRequest.onsuccess = () => {
        canonicalDone = true;
        resolveRequests();
      };
      canonicalRequest.onerror = () => fail(canonicalRequest.error ?? new Error('Unable to inspect canonical source'));
      if (sourceRequest) {
        sourceRequest.onsuccess = () => {
          sourceDone = true;
          resolveRequests();
        };
        sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect document source'));
      }
    };
    chunkRequest.onerror = () => fail(chunkRequest.error ?? new Error('Unable to inspect knowledge chunks'));
  };

  next();
}

function hasUsableString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasDurableSource(value: RecordValue | undefined): value is RecordValue & { id: string } {
  return isRecord(value) && hasUsableString(value.id);
}

function inspectSourceMemberships(
  sourceId: string,
  memberships: IDBObjectStore,
  projectIds: Set<string>,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = memberships.index('by_sourceId').openCursor(sourceId);
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) {
      complete();
      return;
    }
    const membership = cursor.value;
    if (
      isCanonicalMembershipTuple(membership) &&
      membership.sourceId === sourceId &&
      projectIds.has(membership.projectId)
    ) {
    } else {
      try {
        cursor.delete();
      } catch (error) {
        fail(error);
        return;
      }
    }
    cursor.continue();
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect source membership'));
}

function sourceIdentityMatches(
  source: RecordValue | undefined,
  canonicalKey: string,
  video: { tid: string; vid: string },
): source is RecordValue & { id: string } {
  return (
    hasDurableSource(source) &&
    source.type === 'video' &&
    source.canonicalKey === canonicalKey &&
    isRecord(source.video) &&
    source.video.tid === video.tid &&
    source.video.vid === video.vid
  );
}

function repairSource(
  existing: RecordValue & { id: string },
  document: RecordValue,
  canonicalKey: string,
  video: { tid: string; vid: string },
  sourceId: string,
): RecordValue & { id: string } {
  const title = hasUsableString(existing.title)
    ? existing.title
    : typeof document.title === 'string' && document.title.trim()
      ? document.title
      : canonicalKey;
  const url = isHttpUrl(existing.url) ? existing.url : isHttpUrl(document.url) ? document.url : '';
  const now = Date.now();
  return {
    ...existing,
    id: sourceId,
    type: 'video',
    canonicalKey,
    title,
    url,
    video,
    createdAt: typeof existing.createdAt === 'number' ? existing.createdAt : now,
    updatedAt: now,
  };
}

function chunksAgree(chunks: RecordValue[], sourceId: string, videoKey: string): boolean {
  return chunks.every((chunk) => chunk.sourceId === sourceId && chunk.videoKey === videoKey);
}

function createLegacySource(
  document: RecordValue,
  canonicalKey: string,
  videoKey: string,
  video: { tid: string; vid: string },
  sourceId = `source:${canonicalKey}`,
): RecordValue & { id: string } {
  const title = typeof document.title === 'string' && document.title.trim() ? document.title : videoKey;
  return {
    id: sourceId,
    type: 'video',
    canonicalKey,
    title,
    url: isHttpUrl(document.url) ? document.url : '',
    video,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
