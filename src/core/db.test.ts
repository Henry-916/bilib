import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  DB_NAME,
  DB_VERSION,
  STORES,
  dbClear,
  dbCount,
  dbDelete,
  dbGet,
  dbGetAll,
  dbGetByIndex,
  dbPut,
  type TransactionCallback,
  withTransaction,
} from './db';

function openForInspection(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to inspect database'));
  });
}

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Failed to delete database'));
    request.onblocked = () => reject(new Error('Database deletion was blocked'));
  });
}

describe('database wrapper', () => {
  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((storeName) => dbClear(storeName)));
  });

  it('creates the v3 schema with explicit index definitions', async () => {
    const db = await openForInspection();

    expect(db.name).toBe(DB_NAME);
    expect(db.version).toBe(DB_VERSION);
    expect(Array.from(db.objectStoreNames)).toEqual(
      expect.arrayContaining(Object.values(STORES)),
    );

    const transaction = db.transaction(Object.values(STORES), 'readonly');
    const conversations = transaction.objectStore(STORES.conversations);
    const messages = transaction.objectStore(STORES.messages);
    const transcripts = transaction.objectStore(STORES.transcripts);
    const documents = transaction.objectStore(STORES.knowledgeDocuments);
    const chunks = transaction.objectStore(STORES.knowledgeChunks);
    const projects = transaction.objectStore(STORES.projects);
    const sources = transaction.objectStore(STORES.sources);
    const projectSources = transaction.objectStore(STORES.projectSources);

    expect(conversations.keyPath).toBe('id');
    expect(conversations.index('by_videoKey').unique).toBe(false);
    expect(messages.keyPath).toBe('id');
    expect(messages.index('by_conversationId').unique).toBe(false);
    expect(transcripts.keyPath).toBe('id');
    expect(transcripts.index('by_videoKey').unique).toBe(false);
    expect(documents.keyPath).toBe('id');
    expect(documents.index('by_videoKey').unique).toBe(false);
    expect(chunks.keyPath).toBe('id');
    expect(chunks.index('by_documentId').unique).toBe(false);
    expect(conversations.index('by_projectId').keyPath).toBe('projectIds');
    expect(conversations.index('by_projectId').multiEntry).toBe(true);
    expect(documents.index('by_sourceId').keyPath).toBe('sourceId');
    expect(chunks.index('by_sourceId').keyPath).toBe('sourceId');
    expect(projects.index('by_updatedAt').keyPath).toBe('updatedAt');
    expect(sources.index('by_canonicalKey').keyPath).toBe('canonicalKey');
    expect(sources.index('by_canonicalKey').unique).toBe(true);
    expect(sources.index('by_updatedAt').keyPath).toBe('updatedAt');
    expect(projectSources.index('by_projectId').keyPath).toBe('projectId');
    expect(projectSources.index('by_sourceId').keyPath).toBe('sourceId');

    db.close();
  });

  it('uses null for missing records and empty arrays for collection misses', async () => {
    expect(await dbGet(STORES.conversations, 'missing')).toBeNull();
    expect(await dbGetAll(STORES.conversations)).toEqual([]);
    expect(await dbGetByIndex(STORES.conversations, 'by_videoKey', 'missing')).toEqual([]);
    expect(await dbCount(STORES.conversations)).toBe(0);

    await dbDelete(STORES.conversations, 'missing');
    await dbClear(STORES.conversations);
  });

  it('commits CRUD writes before resolving and queries nonunique indexes', async () => {
    await dbPut(STORES.conversations, { id: 'conversation-1', videoKey: 'video-1' });
    await dbPut(STORES.conversations, { id: 'conversation-2', videoKey: 'video-1' });

    expect(await dbGet(STORES.conversations, 'conversation-1')).toEqual({
      id: 'conversation-1',
      videoKey: 'video-1',
    });
    expect(await dbGetByIndex(STORES.conversations, 'by_videoKey', 'video-1')).toHaveLength(2);
    expect(await dbCount(STORES.conversations)).toBe(2);

    await dbDelete(STORES.conversations, 'conversation-1');
    expect(await dbGet(STORES.conversations, 'conversation-1')).toBeNull();
    await dbClear(STORES.conversations);
    expect(await dbGetAll(STORES.conversations)).toEqual([]);
  });

  it('commits a multi-store transaction and rolls it back atomically on failure', async () => {
    const conversation = { id: 'conversation-transaction', videoKey: 'video-transaction' };
    const message = { id: 'message-transaction', conversationId: conversation.id };

    const result = await withTransaction(
      [STORES.conversations, STORES.messages],
      'readwrite',
      (transaction) => {
        transaction.objectStore(STORES.conversations).put(conversation);
        transaction.objectStore(STORES.messages).put(message);
        return 'committed';
      },
    );

    expect(result).toBe('committed');
    expect(await dbGet(STORES.conversations, conversation.id)).toEqual(conversation);
    expect(await dbGet(STORES.messages, message.id)).toEqual(message);

    await expect(
      withTransaction(
        [STORES.conversations, STORES.messages],
        'readwrite',
        (transaction) => {
          transaction.objectStore(STORES.conversations).put({
            id: 'rolled-back-conversation',
            videoKey: 'video-rollback',
          });
          transaction.objectStore(STORES.messages).put({
            id: 'rolled-back-message',
            conversationId: 'rolled-back-conversation',
          });
          throw new Error('rollback');
        },
      ),
    ).rejects.toThrow('rollback');

    expect(await dbGet(STORES.conversations, 'rolled-back-conversation')).toBeNull();
    expect(await dbGet(STORES.messages, 'rolled-back-message')).toBeNull();
  });

  it('rejects thenable callbacks before a delayed result can commit', async () => {
    const callback = ((transaction: IDBTransaction) => {
      transaction.objectStore(STORES.conversations).put({
        id: 'async-callback-conversation',
        videoKey: 'video-async-callback',
      });
      return new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('delayed callback failure')), 0);
      });
    }) as unknown as TransactionCallback<void>;

    await expect(withTransaction(STORES.conversations, 'readwrite', callback)).rejects.toThrow(
      'synchronous',
    );
    expect(await dbGet(STORES.conversations, 'async-callback-conversation')).toBeNull();
  });

  it('closes the cached connection on versionchange and reopens after deletion', async () => {
    await dbPut(STORES.conversations, { id: 'before-delete', videoKey: 'video-delete' });
    await deleteDatabase();

    expect(await dbGet(STORES.conversations, 'before-delete')).toBeNull();
    await dbPut(STORES.conversations, { id: 'after-delete', videoKey: 'video-delete' });
    expect(await dbCount(STORES.conversations)).toBe(1);
  });
});
