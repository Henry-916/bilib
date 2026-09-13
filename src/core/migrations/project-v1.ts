export const DATA_MIGRATION_META_KEY = 'dataMigrationVersion';
export const PROJECT_DATA_MIGRATION_VERSION = 1;

const STORES = {
  conversations: 'conversations',
  messages: 'messages',
  transcripts: 'transcripts',
  knowledgeDocuments: 'knowledgeDocuments',
  knowledgeChunks: 'knowledgeChunks',
  projects: 'projects',
  sources: 'sources',
  projectSources: 'projectSources',
  meta: 'meta',
} as const;

type StoreName = (typeof STORES)[keyof typeof STORES];

const REQUIRED_INDEXES: Readonly<Record<StoreName, readonly string[]>> = {
  [STORES.conversations]: ['by_videoKey', 'by_projectId'],
  [STORES.messages]: ['by_conversationId'],
  [STORES.transcripts]: ['by_videoKey'],
  [STORES.knowledgeDocuments]: ['by_videoKey', 'by_sourceId'],
  [STORES.knowledgeChunks]: ['by_documentId', 'by_sourceId'],
  [STORES.projects]: ['by_updatedAt'],
  [STORES.sources]: ['by_canonicalKey', 'by_updatedAt'],
  [STORES.projectSources]: ['by_projectId', 'by_sourceId'],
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
        if (typeof value?.value === 'number' && value.value >= PROJECT_DATA_MIGRATION_VERSION) return;
        try {
          meta.put({ id: DATA_MIGRATION_META_KEY, value: PROJECT_DATA_MIGRATION_VERSION });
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

export function runDataMigrations(db: IDBDatabase): Promise<void> {
  return runProjectV1Migration(db);
}
