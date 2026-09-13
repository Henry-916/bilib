import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  STORE_DEFINITIONS,
  STORES,
} from '../db';
import {
  DATA_MIGRATION_META_KEY,
  PROJECT_DATA_MIGRATION_VERSION,
  runDataMigrations,
} from './project-v1';

type LegacyRows = Record<string, string>;

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Unable to delete test database'));
    request.onblocked = () => reject(new Error('Test database deletion was blocked'));
  });
}

function createLegacyV2Database(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const conversations = db.createObjectStore(STORES.conversations, { keyPath: 'id' });
      conversations.createIndex('by_videoKey', 'videoKey', { unique: false });
      const messages = db.createObjectStore(STORES.messages, { keyPath: 'id' });
      messages.createIndex('by_conversationId', 'conversationId', { unique: false });
      const transcripts = db.createObjectStore(STORES.transcripts, { keyPath: 'id' });
      transcripts.createIndex('by_videoKey', 'videoKey', { unique: false });
      const documents = db.createObjectStore(STORES.knowledgeDocuments, { keyPath: 'id' });
      documents.createIndex('by_videoKey', 'videoKey', { unique: false });
      const chunks = db.createObjectStore(STORES.knowledgeChunks, { keyPath: 'id' });
      chunks.createIndex('by_documentId', 'documentId', { unique: false });
    };
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(
        [
          STORES.conversations,
          STORES.messages,
          STORES.transcripts,
          STORES.knowledgeDocuments,
          STORES.knowledgeChunks,
        ],
        'readwrite',
      );
      transaction.objectStore(STORES.conversations).put({
        id: 'legacy-conversation',
        videoKey: 'youtube:legacy',
        title: 'Legacy conversation',
      });
      transaction.objectStore(STORES.messages).put({
        id: 'legacy-message',
        conversationId: 'legacy-conversation',
        content: 'verbatim message',
      });
      transaction.objectStore(STORES.transcripts).put({
        id: 'legacy-transcript',
        videoKey: 'youtube:legacy',
        transcript: { cues: [{ idx: 0, content: 'verbatim transcript' }] },
      });
      transaction.objectStore(STORES.knowledgeDocuments).put({
        id: 'legacy-document',
        videoKey: 'youtube:legacy',
        title: 'Legacy knowledge',
      });
      transaction.objectStore(STORES.knowledgeChunks).put({
        id: 'legacy-chunk',
        documentId: 'legacy-document',
        content: 'verbatim knowledge',
      });
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to seed legacy database'));
    };
    request.onerror = () => reject(request.error ?? new Error('Unable to create legacy database'));
  });
}

/** Applies only the schema portion of the v2 -> v3 upgrade for this test. */
function upgradeSchemaToV3(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const transaction = request.transaction;
      if (!transaction) throw new Error('Missing schema upgrade transaction');
      for (const definition of STORE_DEFINITIONS) {
        const store = db.objectStoreNames.contains(definition.name)
          ? transaction.objectStore(definition.name)
          : db.createObjectStore(definition.name, { keyPath: definition.keyPath ?? 'id' });
        for (const index of definition.indexes) {
          if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, index.options ?? {});
          }
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to upgrade schema'));
  });
}

function readAllFromStore(db: IDBDatabase, storeName: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly');
    const request = transaction.objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`Unable to read ${storeName}`));
  });
}

async function readLegacyRows(): Promise<LegacyRows> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to reopen database'));
  });
  const rows: LegacyRows = {};
  for (const storeName of [
    STORES.conversations,
    STORES.messages,
    STORES.transcripts,
    STORES.knowledgeDocuments,
    STORES.knowledgeChunks,
  ]) {
    rows[storeName] = JSON.stringify(await readAllFromStore(db, storeName));
  }
  db.close();
  return rows;
}

async function readMigrationMarker(): Promise<unknown> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to reopen database'));
  });
  const rows = await readAllFromStore(db, STORES.meta);
  db.close();
  return rows.find((row) => (row as { id?: string }).id === DATA_MIGRATION_META_KEY);
}

describe('v2 to v3 data migration retry behavior', () => {
  beforeEach(async () => {
    await deleteDatabase();
  });

  it('aborts the first direct migration, then reopens and retries without rewriting legacy data', async () => {
    await createLegacyV2Database();
    const upgradedDb = await upgradeSchemaToV3();
    const beforeRows = await readLegacyRows();

    const originalTransaction = IDBDatabase.prototype.transaction;
    const transactionSpy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    let forcedAbort = false;
    transactionSpy.mockImplementation((storeNames, mode, options) => {
      const names = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
      const expectedNames = Object.values(STORES);
      const isMigrationTransaction =
        mode === 'readwrite' &&
        names.length === expectedNames.length &&
        names.every((name, index) => name === expectedNames[index]);
      const transaction = originalTransaction.call(
        upgradedDb,
        storeNames,
        mode,
        options,
      );
      if (!forcedAbort && isMigrationTransaction) {
        forcedAbort = true;
        transaction.abort();
      }
      return transaction;
    });

    await expect(runDataMigrations(upgradedDb)).rejects.toBeDefined();
    expect(forcedAbort).toBe(true);
    transactionSpy.mockRestore();
    upgradedDb.close();

    expect(await readMigrationMarker()).toBeUndefined();
    expect(await readLegacyRows()).toEqual(beforeRows);

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    reopenedDb.close();

    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    expect(await readLegacyRows()).toEqual(beforeRows);
  });
});
