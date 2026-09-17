import { runDataMigrations } from './migrations/project-v1';

export const DB_NAME = 'vsub-agent';
/**
 * Schema version 3 adds the Project/Source domain stores and indexes. Data
 * migration is intentionally separate and recorded in the meta store.
 * Version 4 adds `knowledgeVectors`, the optional semantic index: purely
 * additive, so upgrading never touches existing rows.
 * Version 5 adds `knowledgeVectors.by_identity`, so index status can be read
 * from index keys without deserializing any vector.
 * Version 6 changes no schema: it re-runs the idempotent `createSchema` so
 * development profiles already at an intermediate v5 (missing
 * `knowledgeVectors` or `by_identity`) get repaired. Existing rows are kept.
 */
export const DB_VERSION = 6;

export const STORES = {
  conversations: 'conversations',
  messages: 'messages',
  transcripts: 'transcripts',
  knowledgeDocuments: 'knowledgeDocuments',
  knowledgeChunks: 'knowledgeChunks',
  projects: 'projects',
  sources: 'sources',
  projectSources: 'projectSources',
  knowledgeVectors: 'knowledgeVectors',
  meta: 'meta',
} as const;

export type StoreName = (typeof STORES)[keyof typeof STORES];
export type TransactionMode = 'readonly' | 'readwrite';
export type TransactionCallback<T> = (
  transaction: IDBTransaction,
  complete: (value: T) => void,
  fail: (error: unknown) => void,
) => T | void;

export type IndexDefinition = {
  name: string;
  keyPath: string | string[];
  options?: IDBIndexParameters;
};

export type StoreDefinition = {
  name: StoreName;
  keyPath?: string | string[];
  indexes: readonly IndexDefinition[];
};

export const STORE_DEFINITIONS: readonly StoreDefinition[] = [
  {
    name: STORES.conversations,
    indexes: [
      { name: 'by_videoKey', keyPath: 'videoKey', options: { unique: false } },
      { name: 'by_projectId', keyPath: 'projectIds', options: { unique: false, multiEntry: true } },
    ],
  },
  { name: STORES.messages, indexes: [{ name: 'by_conversationId', keyPath: 'conversationId', options: { unique: false } }] },
  { name: STORES.transcripts, indexes: [{ name: 'by_videoKey', keyPath: 'videoKey', options: { unique: false } }] },
  {
    name: STORES.knowledgeDocuments,
    indexes: [
      { name: 'by_videoKey', keyPath: 'videoKey', options: { unique: false } },
      { name: 'by_sourceId', keyPath: 'sourceId', options: { unique: false } },
    ],
  },
  {
    name: STORES.knowledgeChunks,
    indexes: [
      { name: 'by_documentId', keyPath: 'documentId', options: { unique: false } },
      { name: 'by_sourceId', keyPath: 'sourceId', options: { unique: false } },
    ],
  },
  { name: STORES.projects, indexes: [{ name: 'by_updatedAt', keyPath: 'updatedAt', options: { unique: false } }] },
  {
    name: STORES.sources,
    indexes: [
      { name: 'by_canonicalKey', keyPath: 'canonicalKey', options: { unique: true } },
      { name: 'by_updatedAt', keyPath: 'updatedAt', options: { unique: false } },
    ],
  },
  {
    name: STORES.projectSources,
    indexes: [
      { name: 'by_projectId', keyPath: 'projectId', options: { unique: false } },
      { name: 'by_sourceId', keyPath: 'sourceId', options: { unique: false } },
    ],
  },
  {
    // One row per KnowledgeChunk, keyed by chunk id. A vector is only an
    // attachment of its chunk: it never grants scope on its own.
    name: STORES.knowledgeVectors,
    indexes: [
      { name: 'by_documentId', keyPath: 'documentId', options: { unique: false } },
      { name: 'by_sourceId', keyPath: 'sourceId', options: { unique: false } },
      // Everything freshness depends on except the vector itself; rows with a
      // malformed field are simply absent from this index.
      {
        name: 'by_identity',
        keyPath: ['profileKey', 'contentHash', 'documentId', 'sourceId', 'dimensions'],
        options: { unique: false },
      },
    ],
  },
  { name: STORES.meta, indexes: [] },
];

let database: IDBDatabase | null = null;
let opening: Promise<IDBDatabase> | null = null;

function createSchema(db: IDBDatabase, upgradeTransaction: IDBTransaction | null): void {
  for (const definition of STORE_DEFINITIONS) {
    const store = db.objectStoreNames.contains(definition.name)
      ? upgradeTransaction?.objectStore(definition.name)
      : db.createObjectStore(definition.name, { keyPath: definition.keyPath ?? 'id' });
    if (!store) throw new Error(`Unable to access IndexedDB store ${definition.name}`);
    for (const indexDefinition of definition.indexes) {
      if (store.indexNames.contains(indexDefinition.name)) continue;
      store.createIndex(indexDefinition.name, indexDefinition.keyPath, indexDefinition.options ?? {});
    }
  }
}

function closeDatabase(db: IDBDatabase): void {
  db.close();
  if (database === db) database = null;
}

function openDatabase(): Promise<IDBDatabase> {
  if (database) return Promise.resolve(database);
  if (opening) return opening;

  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      createSchema(request.result, request.transaction);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => closeDatabase(db);
      void runDataMigrations(db).then(
        () => {
          database = db;
          opening = null;
          resolve(db);
        },
        (error: unknown) => {
          // Schema creation is independent from data repair. Keep the v3
          // connection usable when a migration aborts; the marker remains
          // old because migration transactions are atomic, so a later fresh
          // open can retry without a tight retry loop here.
          console.error('Data migration failed; opening the database without marking it complete', error);
          database = db;
          opening = null;
          resolve(db);
        },
      );
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error(`Unable to open IndexedDB database ${DB_NAME}`));
    };
    request.onblocked = () => {
      // The existing connection closes from its versionchange handler. The
      // browser will continue this open request once that connection is gone.
    };
  });

  return opening;
}

function isRetryableDatabaseError(error: unknown): boolean {
  if (!(error instanceof DOMException)) return false;
  return (
    error.name === 'AbortError' ||
    error.name === 'InvalidStateError' ||
    error.name === 'TransactionInactiveError'
  );
}

async function retryOnce<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isRetryableDatabaseError(error)) throw error;
    database = null;
    return operation();
  }
}

function transactionError(transaction: IDBTransaction): Error {
  return transaction.error ?? new Error('IndexedDB transaction failed');
}

function runRequest<T>(
  storeName: StoreName,
  mode: TransactionMode,
  requestFactory: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return retryOnce(
    () =>
      new Promise<T>((resolve, reject) => {
        void openDatabase().then(
          (db) => {
            let request: IDBRequest<T>;
            let settled = false;
            let value: T;

            let transaction: IDBTransaction;
            try {
              transaction = db.transaction(storeName, mode);
            } catch (error) {
              reject(error);
              return;
            }
            transaction.oncomplete = () => {
              if (!settled) {
                settled = true;
                resolve(value);
              }
            };
            transaction.onabort = () => {
              if (!settled) {
                settled = true;
                reject(transactionError(transaction));
              }
            };
            transaction.onerror = () => {
              if (!settled) {
                settled = true;
                reject(transactionError(transaction));
              }
            };

            try {
              request = requestFactory(transaction.objectStore(storeName));
              request.onsuccess = () => {
                value = request.result;
              };
              request.onerror = () => {
                if (!settled) {
                  settled = true;
                  reject(request.error ?? new Error('IndexedDB request failed'));
                }
              };
            } catch (error) {
              settled = true;
              reject(error);
            }
          },
          reject,
        );
      }),
  );
}

export async function dbGet<T>(storeName: StoreName, key: IDBValidKey): Promise<T | null> {
  const value = await runRequest<T | undefined>(storeName, 'readonly', (store) => store.get(key));
  return value === undefined ? null : value;
}

export function dbGetAll<T>(storeName: StoreName): Promise<T[]> {
  return runRequest<T[]>(storeName, 'readonly', (store) => store.getAll());
}

export function dbGetByIndex<T>(
  storeName: StoreName,
  indexName: string,
  key: IDBValidKey,
): Promise<T[]> {
  return runRequest<T[]>(storeName, 'readonly', (store) => store.index(indexName).getAll(key));
}

export async function dbPut<T extends { id: IDBValidKey }>(
  storeName: StoreName,
  value: T,
): Promise<void> {
  await runRequest<IDBValidKey>(storeName, 'readwrite', (store) => store.put(value));
}

export async function dbDelete(storeName: StoreName, key: IDBValidKey): Promise<void> {
  await runRequest<undefined>(storeName, 'readwrite', (store) => store.delete(key));
}

export async function dbClear(storeName: StoreName): Promise<void> {
  await runRequest<undefined>(storeName, 'readwrite', (store) => store.clear());
}

export function dbCount(storeName: StoreName): Promise<number> {
  return runRequest<number>(storeName, 'readonly', (store) => store.count());
}

export function withTransaction<T>(
  storeNames: StoreName | readonly StoreName[],
  mode: TransactionMode,
  callback: TransactionCallback<T>,
): Promise<T> {
  return retryOnce(
    () =>
      new Promise<T>((resolve, reject) => {
        void openDatabase().then(
          (db) => {
            let callbackResult: T | undefined;
            let callbackDone = false;
            let settled = false;

            const names = typeof storeNames === 'string' ? [storeNames] : [...storeNames];
            let transaction: IDBTransaction;
            try {
              transaction = db.transaction(names, mode);
            } catch (error) {
              reject(error);
              return;
            }
            transaction.oncomplete = () => {
              if (!settled && callbackDone) {
                settled = true;
                resolve(callbackResult as T);
              } else if (!settled) {
                settled = true;
                reject(new Error('IndexedDB transaction callback did not complete'));
              }
            };
            transaction.onabort = () => {
              if (!settled) {
                settled = true;
                reject(transactionError(transaction));
              }
            };
            transaction.onerror = () => {
              if (!settled) {
                settled = true;
                reject(transactionError(transaction));
              }
            };

            const complete = (value: T): void => {
              callbackResult = value;
              callbackDone = true;
            };
            const fail = (error: unknown): void => {
              if (settled) return;
              settled = true;
              try {
                transaction.abort();
              } catch {
                // The transaction may already have completed or aborted.
              }
              reject(error);
            };

            let result: T | void;
            try {
              result = callback(transaction, complete, fail);
            } catch (error) {
              fail(error);
              return;
            }

            let thenable = false;
            try {
              thenable =
                result !== null &&
                (typeof result === 'object' || typeof result === 'function') &&
                typeof (result as { then?: unknown }).then === 'function';
            } catch (error) {
              fail(error);
              return;
            }
            if (thenable) {
              void Promise.resolve(result).catch(() => undefined);
              fail(new TypeError('IndexedDB transaction callbacks must be synchronous'));
              return;
            }
            if (result !== undefined) {
              callbackResult = result as T;
              callbackDone = true;
            }
          },
          reject,
        );
      }),
  );
}

export const dbTransaction = withTransaction;
