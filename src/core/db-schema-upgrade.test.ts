import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

const DB_NAME = 'vsub-agent';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function deleteDatabase(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const deletion = indexedDB.deleteDatabase(DB_NAME);
    deletion.onsuccess = () => resolve();
    deletion.onerror = () => reject(deletion.error);
  });
}

function commit(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

type VectorShape = 'absent' | 'without-identity';

/**
 * Builds a database at `version` with every current store, except that
 * `knowledgeVectors` is either absent or lacks `by_identity`.
 */
async function createLegacyDatabase(version: number, vectors: VectorShape): Promise<IDBDatabase> {
  await deleteDatabase();
  const { STORE_DEFINITIONS, STORES } = await import('./db');
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, version);
    open.onupgradeneeded = () => {
      for (const definition of STORE_DEFINITIONS) {
        const isVectors = definition.name === STORES.knowledgeVectors;
        if (isVectors && vectors === 'absent') continue;
        const store = open.result.createObjectStore(definition.name, { keyPath: definition.keyPath ?? 'id' });
        for (const index of definition.indexes) {
          if (isVectors && index.name === 'by_identity') continue;
          store.createIndex(index.name, index.keyPath, index.options ?? {});
        }
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

/** A v3 database exactly as shipped before the semantic index: every store but knowledgeVectors. */
async function createV3Database(): Promise<void> {
  const db = await createLegacyDatabase(3, 'absent');
  const { STORES } = await import('./db');
  const transaction = db.transaction([STORES.knowledgeChunks, STORES.meta], 'readwrite');
  transaction.objectStore(STORES.knowledgeChunks).put({ id: 'legacy-chunk', documentId: 'doc_x', sourceId: 's', content: 'kept' });
  // Data migrations already completed on this install.
  transaction.objectStore(STORES.meta).put({ id: 'dataMigrationVersion', value: 2 });
  await commit(transaction);
  db.close();
}

const LEGACY_ROWS = {
  projects: [{ id: 'project-1', name: 'Kept project', createdAt: 10, updatedAt: 20 }],
  sources: [{ id: 'source-1', canonicalKey: 'youtube:abc', title: 'Kept source', createdAt: 11, updatedAt: 21 }],
  projectSources: [{ id: 'project-1:source-1', projectId: 'project-1', sourceId: 'source-1', addedAt: 12 }],
  knowledgeDocuments: [{ id: 'doc-1', sourceId: 'source-1', videoKey: 'youtube:abc', title: 'Kept doc' }],
  knowledgeChunks: [{ id: 'chunk-1', documentId: 'doc-1', sourceId: 'source-1', content: 'kept chunk' }],
  conversations: [{ id: 'conv-1', videoKey: 'youtube:abc', projectIds: ['project-1'] }],
  messages: [{ id: 'msg-1', conversationId: 'conv-1', content: 'kept message' }],
} as const;

type LegacyStore = keyof typeof LEGACY_ROWS;

const LEGACY_VECTOR = {
  id: 'chunk-1', chunkId: 'chunk-1', documentId: 'doc-1', sourceId: 'source-1',
  profileKey: 'p', contentHash: 'h', dimensions: 2, vector: new Float32Array([0.6, 0.8]), updatedAt: 30,
};
const LEGACY_VECTOR_IDENTITY = ['p', 'h', 'doc-1', 'source-1', 2];

/** A development-profile v5 database with business data, as left behind by an intermediate build. */
async function createBrokenV5Database(vectors: VectorShape): Promise<void> {
  const db = await createLegacyDatabase(5, vectors);
  const { STORES } = await import('./db');
  const names: string[] = [...Object.keys(LEGACY_ROWS), STORES.meta];
  if (vectors === 'without-identity') names.push(STORES.knowledgeVectors);
  const transaction = db.transaction(names, 'readwrite');
  for (const [storeName, rows] of Object.entries(LEGACY_ROWS)) {
    for (const row of rows) transaction.objectStore(storeName).put(row);
  }
  transaction.objectStore(STORES.meta).put({ id: 'dataMigrationVersion', value: 2 });
  if (vectors === 'without-identity') transaction.objectStore(STORES.knowledgeVectors).put(LEGACY_VECTOR);
  await commit(transaction);
  db.close();
}

/** Opens without a version (no upgrade) and checks version, stores, and index key paths. */
async function expectCurrentSchema(): Promise<void> {
  const { DB_VERSION, STORE_DEFINITIONS } = await import('./db');
  const inspection = await request(indexedDB.open(DB_NAME));
  try {
    expect(inspection.version).toBe(6);
    expect(inspection.version).toBe(DB_VERSION);
    const storeNames = STORE_DEFINITIONS.map((definition) => definition.name);
    expect(Array.from(inspection.objectStoreNames).sort()).toEqual([...storeNames].sort());
    const transaction = inspection.transaction(storeNames, 'readonly');
    for (const definition of STORE_DEFINITIONS) {
      const store = transaction.objectStore(definition.name);
      expect(Array.from(store.indexNames).sort(), definition.name).toEqual(
        definition.indexes.map((index) => index.name).sort(),
      );
      for (const index of definition.indexes) {
        expect(store.index(index.name).keyPath, `${definition.name}.${index.name}`).toEqual(index.keyPath);
      }
    }
  } finally {
    inspection.close();
  }
}

async function expectLegacyRowsKept(): Promise<void> {
  const db = await import('./db');
  for (const [storeName, rows] of Object.entries(LEGACY_ROWS)) {
    expect(await db.dbGetAll(storeName as LegacyStore), storeName).toEqual(rows);
  }
  expect(await db.dbGet(db.STORES.meta, 'dataMigrationVersion')).toEqual({ id: 'dataMigrationVersion', value: 2 });
}

describe('IndexedDB v3 → current (semantic index store)', () => {
  it('adds knowledgeVectors with its indexes and leaves existing rows untouched', async () => {
    await createV3Database();
    vi.resetModules();
    const db = await import('./db');
    expect(db.DB_VERSION).toBe(6);

    expect(await db.dbGetAll(db.STORES.knowledgeChunks)).toEqual([
      { id: 'legacy-chunk', documentId: 'doc_x', sourceId: 's', content: 'kept' },
    ]);
    expect(await db.dbGetAll(db.STORES.knowledgeVectors)).toEqual([]);
    await db.dbPut(db.STORES.knowledgeVectors, {
      id: 'legacy-chunk', chunkId: 'legacy-chunk', documentId: 'doc_x', sourceId: 's',
      profileKey: 'p', contentHash: 'h', dimensions: 2, vector: new Float32Array([0.6, 0.8]), updatedAt: 1,
    });
    const [stored] = await db.dbGetByIndex<{ vector: Float32Array }>(db.STORES.knowledgeVectors, 'by_sourceId', 's');
    expect(stored!.vector).toBeInstanceOf(Float32Array);
    expect(Array.from(stored!.vector)).toEqual([Float32Array.from([0.6])[0], Float32Array.from([0.8])[0]]);
    expect(await db.dbGetByIndex(db.STORES.knowledgeVectors, 'by_documentId', 'doc_x')).toHaveLength(1);

    await expectCurrentSchema();
    expect(await db.dbGet(db.STORES.meta, 'dataMigrationVersion')).toEqual({ id: 'dataMigrationVersion', value: 2 });
  });
});

describe('IndexedDB v5 → v6 (development-profile schema repair)', () => {
  it('creates knowledgeVectors with every index when a v5 database lacks the store', async () => {
    await createBrokenV5Database('absent');
    vi.resetModules();
    const db = await import('./db');

    await expectLegacyRowsKept();
    expect(await db.dbGetAll(db.STORES.knowledgeVectors)).toEqual([]);
    await expectCurrentSchema();

    await db.dbPut(db.STORES.knowledgeVectors, LEGACY_VECTOR);
    expect(await db.dbGetByIndex(db.STORES.knowledgeVectors, 'by_identity', LEGACY_VECTOR_IDENTITY)).toHaveLength(1);
  });

  it('adds by_identity to a v5 knowledgeVectors store and indexes its existing vectors', async () => {
    await createBrokenV5Database('without-identity');
    vi.resetModules();
    const db = await import('./db');

    await expectLegacyRowsKept();
    const vectors = await db.dbGetAll<typeof LEGACY_VECTOR>(db.STORES.knowledgeVectors);
    expect(vectors).toEqual([LEGACY_VECTOR]);
    expect(vectors[0]!.vector).toBeInstanceOf(Float32Array);
    await expectCurrentSchema();

    expect(await db.dbGetByIndex(db.STORES.knowledgeVectors, 'by_identity', LEGACY_VECTOR_IDENTITY)).toEqual([
      LEGACY_VECTOR,
    ]);
  });
});
