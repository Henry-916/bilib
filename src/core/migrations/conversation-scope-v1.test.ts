import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DB_NAME, DB_VERSION, STORE_DEFINITIONS, STORES } from '../db';
import {
  CONVERSATION_SCOPE_MIGRATION_META_KEY,
  CONVERSATION_SCOPE_MIGRATION_VERSION,
  runConversationScopeMigration,
} from './conversation-scope-v1';
import { DATA_MIGRATION_META_KEY, PROJECT_DATA_MIGRATION_VERSION, runDataMigrations } from './project-v1';

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Unable to delete test database'));
    request.onblocked = () => reject(new Error('Test database deletion was blocked'));
  });
}

/** Opens a current-schema database seeded with the given rows. */
function openSeeded(seed: Partial<Record<string, Record<string, unknown>[]>>): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const definition of STORE_DEFINITIONS) {
        const store = db.createObjectStore(definition.name, { keyPath: definition.keyPath ?? 'id' });
        for (const index of definition.indexes) store.createIndex(index.name, index.keyPath, index.options ?? {});
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const names = Object.keys(seed);
      if (names.length === 0) {
        resolve(db);
        return;
      }
      const transaction = db.transaction(names, 'readwrite');
      for (const [name, rows] of Object.entries(seed)) {
        for (const row of rows ?? []) transaction.objectStore(name).put(row);
      }
      transaction.oncomplete = () => resolve(db);
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  });
}

function readAll<T>(db: IDBDatabase, store: string): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).getAll();
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(request.error);
  });
}

function read<T>(db: IDBDatabase, store: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store, 'readonly').objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
  });
}

const project = (id: string) => ({ id, name: id, createdAt: 1, updatedAt: 1 });
const conversation = (id: string, projectIds: unknown) => ({
  id, title: id, scope: 'global', video: null, videoKey: null, createdAt: 1, updatedAt: 1, status: 'active', projectIds,
});

describe('conversation scope migration v1', () => {
  beforeEach(async () => {
    await deleteDatabase();
  });

  it('trims multi-project scopes to the first Project that still exists', async () => {
    const db = await openSeeded({
      [STORES.projects]: [project('p-live'), project('p-other')],
      [STORES.conversations]: [
        conversation('two-live', ['p-live', 'p-other']),
        conversation('first-deleted', ['p-gone', 'p-other']),
        conversation('all-deleted', ['p-gone', 'p-also-gone']),
        conversation('single', ['p-live']),
        conversation('empty', []),
        conversation('duplicates', ['p-live', 'p-live']),
        conversation('corrupt', ['p-live', 42]),
        conversation('legacy', undefined),
      ],
    });

    await runConversationScopeMigration(db);

    const byId = Object.fromEntries(
      (await readAll<{ id: string; projectIds?: unknown }>(db, STORES.conversations)).map((row) => [row.id, row.projectIds]),
    );
    expect(byId).toEqual({
      'two-live': ['p-live'],
      'first-deleted': ['p-other'],
      'all-deleted': [],
      single: ['p-live'],
      empty: [],
      // Already single-Project once deduplicated; the reader handles it.
      duplicates: ['p-live', 'p-live'],
      // Malformed scopes are left for the fail-closed reader, never guessed at.
      corrupt: ['p-live', 42],
      legacy: undefined,
    });
    expect(await read(db, STORES.meta, CONVERSATION_SCOPE_MIGRATION_META_KEY)).toEqual({
      id: CONVERSATION_SCOPE_MIGRATION_META_KEY,
      value: CONVERSATION_SCOPE_MIGRATION_VERSION,
    });
    db.close();
  });

  it('keeps the rest of the record and the by_projectId index consistent', async () => {
    const db = await openSeeded({
      [STORES.projects]: [project('p1'), project('p2')],
      [STORES.conversations]: [{ ...conversation('c1', ['p1', 'p2']), title: 'Keep me', extra: 'kept' }],
    });

    await runConversationScopeMigration(db);

    expect(await read(db, STORES.conversations, 'c1')).toEqual({
      ...conversation('c1', ['p1']), title: 'Keep me', extra: 'kept',
    });
    const inP2 = await new Promise<unknown[]>((resolve, reject) => {
      const request = db.transaction(STORES.conversations, 'readonly')
        .objectStore(STORES.conversations).index('by_projectId').getAll('p2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    expect(inP2).toEqual([]);
    db.close();
  });

  it('runs once: a marked database is never rewritten again', async () => {
    const db = await openSeeded({
      [STORES.projects]: [project('p1'), project('p2')],
      [STORES.meta]: [{ id: CONVERSATION_SCOPE_MIGRATION_META_KEY, value: CONVERSATION_SCOPE_MIGRATION_VERSION }],
      [STORES.conversations]: [conversation('c1', ['p1', 'p2'])],
    });

    await runConversationScopeMigration(db);

    expect((await read<{ projectIds: unknown }>(db, STORES.conversations, 'c1'))?.projectIds).toEqual(['p1', 'p2']);
    db.close();
  });

  it('runs as part of the data migrations without moving the Project/Source marker', async () => {
    const db = await openSeeded({
      [STORES.projects]: [project('p1'), project('p2')],
      [STORES.meta]: [{ id: DATA_MIGRATION_META_KEY, value: PROJECT_DATA_MIGRATION_VERSION }],
      [STORES.conversations]: [conversation('c1', ['p2', 'p1'])],
    });

    await runDataMigrations(db);

    expect((await read<{ projectIds: unknown }>(db, STORES.conversations, 'c1'))?.projectIds).toEqual(['p2']);
    expect(await read(db, STORES.meta, DATA_MIGRATION_META_KEY)).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    db.close();
  });
});
