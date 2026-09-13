import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, DB_VERSION, dbGet, dbGetAll, STORES } from '../db';
import {
  DATA_MIGRATION_META_KEY,
  PROJECT_DATA_MIGRATION_VERSION,
  runDataMigrations,
} from './project-v1';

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
      db.createObjectStore(STORES.messages, { keyPath: 'id' }).createIndex('by_conversationId', 'conversationId', { unique: false });
      db.createObjectStore(STORES.transcripts, { keyPath: 'id' }).createIndex('by_videoKey', 'videoKey', { unique: false });
      db.createObjectStore(STORES.knowledgeDocuments, { keyPath: 'id' }).createIndex('by_videoKey', 'videoKey', { unique: false });
      db.createObjectStore(STORES.knowledgeChunks, { keyPath: 'id' }).createIndex('by_documentId', 'documentId', { unique: false });
    };
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(Object.values({
        conversations: STORES.conversations,
        messages: STORES.messages,
        transcripts: STORES.transcripts,
        knowledgeDocuments: STORES.knowledgeDocuments,
        knowledgeChunks: STORES.knowledgeChunks,
      }), 'readwrite');
      transaction.objectStore(STORES.conversations).put({ id: 'legacy-conversation', videoKey: 'youtube:legacy' });
      transaction.objectStore(STORES.messages).put({ id: 'legacy-message', conversationId: 'legacy-conversation', content: 'verbatim' });
      transaction.objectStore(STORES.transcripts).put({ id: 'legacy-transcript', videoKey: 'youtube:legacy', transcript: { cues: [] } });
      transaction.objectStore(STORES.knowledgeDocuments).put({ id: 'legacy-document', videoKey: 'youtube:legacy', title: 'legacy' });
      transaction.objectStore(STORES.knowledgeChunks).put({ id: 'legacy-chunk', documentId: 'legacy-document', content: 'legacy content' });
      transaction.oncomplete = () => { db.close(); resolve(); };
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to seed legacy database'));
    };
    request.onerror = () => reject(request.error ?? new Error('Unable to create legacy database'));
  });
}

function openDatabaseAtCurrentVersion(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to open current database'));
  });
}

async function readLegacyRows(): Promise<Record<string, unknown[]>> {
  return {
    conversations: await dbGetAll(STORES.conversations),
    messages: await dbGetAll(STORES.messages),
    transcripts: await dbGetAll(STORES.transcripts),
    knowledgeDocuments: await dbGetAll(STORES.knowledgeDocuments),
    knowledgeChunks: await dbGetAll(STORES.knowledgeChunks),
  };
}

describe('v2 to v3 data migration', () => {
  beforeEach(async () => {
    await deleteDatabase();
  });

  it('runs the data migration framework twice without changing legacy rows', async () => {
    await createLegacyV2Database();
    const before = await readLegacyRows();
    const db = await openDatabaseAtCurrentVersion();
    await runDataMigrations(db);
    const afterFirstRun = await readLegacyRows();
    await runDataMigrations(db);
    const afterSecondRun = await readLegacyRows();
    db.close();

    expect(afterFirstRun).toEqual(before);
    expect(afterSecondRun).toEqual(before);

    const meta = await dbGet<{ id: string; value: number }>(STORES.meta, DATA_MIGRATION_META_KEY);
    expect(meta).toEqual({ id: DATA_MIGRATION_META_KEY, value: PROJECT_DATA_MIGRATION_VERSION });
    const inspected = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(inspected.version).toBe(3);
    expect(inspected.objectStoreNames.contains(STORES.projects)).toBe(true);
    expect(inspected.objectStoreNames.contains(STORES.sources)).toBe(true);
    inspected.close();
  });
});
