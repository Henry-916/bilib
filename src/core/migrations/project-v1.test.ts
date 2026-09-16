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

type LegacyV2Seed = {
  conversations?: Record<string, unknown>[];
  messages?: Record<string, unknown>[];
  transcripts?: Record<string, unknown>[];
  documents?: Record<string, unknown>[];
  chunks?: Record<string, unknown>[];
};

function deleteDatabase(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Unable to delete test database'));
    request.onblocked = () => reject(new Error('Test database deletion was blocked'));
  });
}

function createLegacyV2Database(overrides?: LegacyV2Seed): Promise<void> {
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
      const conversationRows = overrides?.conversations ?? [
        {
          id: 'legacy-conversation',
          videoKey: 'youtube:legacy',
          title: 'Legacy conversation',
        },
        {
          id: 'legacy-corrupt-scope',
          videoKey: 'youtube:legacy',
          title: 'Legacy corrupt scope conversation',
          projectIds: ['p1', '', null],
        },
        {
          id: 'legacy-duplicate-scope',
          videoKey: 'youtube:legacy',
          title: 'Legacy duplicate scope conversation',
          projectIds: ['system:legacy-knowledge', 'system:legacy-knowledge'],
        },
      ];
      for (const row of conversationRows) {
        transaction.objectStore(STORES.conversations).put(row);
      }
      const messageRows = overrides?.messages ?? [
        {
          id: 'legacy-message',
          conversationId: 'legacy-conversation',
          content: 'verbatim message',
        },
      ];
      for (const row of messageRows) {
        transaction.objectStore(STORES.messages).put(row);
      }
      const transcriptRows = overrides?.transcripts ?? [
        {
          id: 'legacy-transcript',
          videoKey: 'youtube:legacy',
          transcript: { cues: [{ idx: 0, content: 'verbatim transcript' }] },
        },
      ];
      for (const row of transcriptRows) {
        transaction.objectStore(STORES.transcripts).put(row);
      }
      const documentRows = overrides?.documents ?? [
        {
          id: 'legacy-document',
          videoKey: 'youtube:legacy',
          title: 'Legacy knowledge',
          url: '',
          cuesCount: 1,
          chunksCount: 1,
          createdAt: 1000,
          updatedAt: 1000,
          status: 'indexed',
        },
      ];
      for (const row of documentRows) {
        transaction.objectStore(STORES.knowledgeDocuments).put(row);
      }
      const chunkRows = overrides?.chunks ?? [
        {
          id: 'legacy-chunk',
          documentId: 'legacy-document',
          videoKey: 'youtube:legacy',
          videoTitle: 'Legacy knowledge',
          chunkIndex: 0,
          content: 'verbatim knowledge',
          fromMs: 0,
          toMs: 1000,
          cueIndices: [0],
        },
      ];
      for (const row of chunkRows) {
        transaction.objectStore(STORES.knowledgeChunks).put(row);
      }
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

async function clearLegacyKnowledge(): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to reopen database'));
  });
  const transaction = db.transaction([STORES.knowledgeDocuments, STORES.knowledgeChunks], 'readwrite');
  transaction.objectStore(STORES.knowledgeDocuments).clear();
  transaction.objectStore(STORES.knowledgeChunks).clear();
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Unable to clear legacy knowledge'));
  });
  db.close();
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

async function seedKnowledge(
  documents: unknown[],
  chunks: unknown[] = [],
  sources: unknown[] = [],
  projectSources: unknown[] = [],
  projects: unknown[] = [],
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Unable to reopen database'));
  });
  const transaction = db.transaction(
    [STORES.knowledgeDocuments, STORES.knowledgeChunks, STORES.sources, STORES.projectSources, STORES.projects],
    'readwrite',
  );
  for (const document of documents) transaction.objectStore(STORES.knowledgeDocuments).put(document);
  for (const chunk of chunks) transaction.objectStore(STORES.knowledgeChunks).put(chunk);
  for (const source of sources) transaction.objectStore(STORES.sources).put(source);
  for (const projectSource of projectSources) transaction.objectStore(STORES.projectSources).put(projectSource);
  for (const project of projects) transaction.objectStore(STORES.projects).put(project);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Unable to seed knowledge'));
  });
  db.close();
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
    const abortedRows = await readLegacyRows();
    expect(JSON.parse(abortedRows.conversations!)).toEqual(JSON.parse(beforeRows.conversations!));
    expect(JSON.parse(abortedRows.messages!)).toEqual(JSON.parse(beforeRows.messages!));
    expect(JSON.parse(abortedRows.transcripts!)).toEqual(JSON.parse(beforeRows.transcripts!));

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    reopenedDb.close();

    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    const migratedRows = await readLegacyRows();
    expect(JSON.parse(migratedRows.conversations!)).toEqual(JSON.parse(beforeRows.conversations!));
    expect(JSON.parse(migratedRows.messages!)).toEqual(JSON.parse(beforeRows.messages!));
    expect(JSON.parse(migratedRows.transcripts!)).toEqual(JSON.parse(beforeRows.transcripts!));
    expect(JSON.parse(migratedRows.knowledgeDocuments!)).toEqual([
      {
        id: 'legacy-document',
        videoKey: 'youtube:legacy',
        title: 'Legacy knowledge',
        url: '',
        cuesCount: 1,
        chunksCount: 1,
        createdAt: 1000,
        updatedAt: 1000,
        status: 'indexed',
        sourceId: 'source:video:youtube:legacy',
      },
    ]);
    expect(JSON.parse(migratedRows.knowledgeChunks!)).toEqual([
      {
        id: 'legacy-chunk',
        documentId: 'legacy-document',
        videoKey: 'youtube:legacy',
        videoTitle: 'Legacy knowledge',
        chunkIndex: 0,
        content: 'verbatim knowledge',
        fromMs: 0,
        toMs: 1000,
        cueIndices: [0],
        sourceId: 'source:video:youtube:legacy',
      },
    ]);
  });

  it('creates one deterministic legacy Project, Source, and membership and is idempotent', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    await runDataMigrations(db);
    const first = {
      projects: await readAllFromStore(db, STORES.projects),
      sources: await readAllFromStore(db, STORES.sources),
      projectSources: await readAllFromStore(db, STORES.projectSources),
      documents: await readAllFromStore(db, STORES.knowledgeDocuments),
      chunks: await readAllFromStore(db, STORES.knowledgeChunks),
    };
    await runDataMigrations(db);
    const second = {
      projects: await readAllFromStore(db, STORES.projects),
      sources: await readAllFromStore(db, STORES.sources),
      projectSources: await readAllFromStore(db, STORES.projectSources),
      documents: await readAllFromStore(db, STORES.knowledgeDocuments),
      chunks: await readAllFromStore(db, STORES.knowledgeChunks),
    };
    db.close();

    expect(first.projects).toHaveLength(1);
    expect(first.projects[0]).toMatchObject({ id: 'system:legacy-knowledge', name: '已有知识库' });
    expect(first.sources).toEqual([
      expect.objectContaining({
        id: 'source:video:youtube:legacy',
        canonicalKey: 'video:youtube:legacy',
        title: 'Legacy knowledge',
        url: '',
      }),
    ]);
    expect(first.projectSources).toEqual([
      expect.objectContaining({
        id: 'system:legacy-knowledge:source:video:youtube:legacy',
        projectId: 'system:legacy-knowledge',
        sourceId: 'source:video:youtube:legacy',
      }),
    ]);
    expect(first.documents).toEqual([
      expect.objectContaining({ id: 'legacy-document', sourceId: 'source:video:youtube:legacy' }),
    ]);
    expect(first.chunks).toEqual([
      expect.objectContaining({ id: 'legacy-chunk', content: 'verbatim knowledge', sourceId: 'source:video:youtube:legacy' }),
    ]);
    expect(second).toEqual(first);
  });

  it('aborts P2 after P1 commits, then retries P2 on reopen without duplicates', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    const originalTransaction = IDBDatabase.prototype.transaction;
    const transactionSpy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    let migrationTransactions = 0;
    transactionSpy.mockImplementation((storeNames, mode, options) => {
      const names = typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
      const isMigrationTransaction = mode === 'readwrite' && names.length === Object.values(STORES).length;
      const transaction = originalTransaction.call(db, storeNames, mode, options);
      if (isMigrationTransaction && ++migrationTransactions === 2) transaction.abort();
      return transaction;
    });

    await expect(runDataMigrations(db)).rejects.toBeDefined();
    transactionSpy.mockRestore();
    db.close();

    expect(await readMigrationMarker()).toEqual({ id: DATA_MIGRATION_META_KEY, value: 1 });
    const retryDb = await upgradeSchemaToV3();
    await runDataMigrations(retryDb);
    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    expect(await readAllFromStore(retryDb, STORES.projects)).toHaveLength(1);
    expect(await readAllFromStore(retryDb, STORES.sources)).toHaveLength(1);
    expect(await readAllFromStore(retryDb, STORES.projectSources)).toHaveLength(1);
    retryDb.close();
  });

  it('does not create the system Project when there is no legacy Knowledge', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    const transaction = db.transaction([STORES.knowledgeDocuments, STORES.knowledgeChunks], 'readwrite');
    transaction.objectStore(STORES.knowledgeDocuments).clear();
    transaction.objectStore(STORES.knowledgeChunks).clear();
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Unable to clear legacy knowledge'));
    });
    await runDataMigrations(db);
    expect(await readAllFromStore(db, STORES.projects)).toEqual([]);
    expect(await readAllFromStore(db, STORES.sources)).toEqual([]);
    expect(await readAllFromStore(db, STORES.projectSources)).toEqual([]);
    db.close();
  });

  it.each([
    ['blank sourceId', '   '],
    ['dangling sourceId', 'source:video:youtube:missing'],
  ])('repairs a %s and mismatching chunks', async (_label, sourceId) => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await seedKnowledge(
      [{ id: 'repair-document', videoKey: 'youtube:repair', title: 'Repair me', sourceId }],
      [{ id: 'repair-chunk', documentId: 'repair-document', content: 'keep me', sourceId: 'other-source' }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'repair-document',
    )).toEqual(expect.objectContaining({ sourceId: 'source:video:youtube:repair' }));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).find(
      (row) => (row as { id?: string }).id === 'repair-chunk',
    )).toEqual(expect.objectContaining({ sourceId: 'source:video:youtube:repair' }));
    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    reopenedDb.close();
  });

  it('repairs an existing source when its membership is missing, and reuses the canonical source', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await seedKnowledge(
      [{ id: 'membership-document', videoKey: 'youtube:membership', title: 'Membership repair', sourceId: 'old-source' }],
      [{ id: 'membership-chunk', documentId: 'membership-document', content: 'keep me', sourceId: 'old-source' }],
      [
        {
          id: 'canonical-source',
          type: 'video',
          canonicalKey: 'video:youtube:membership',
          title: 'Canonical source',
          url: 'https://example.test/video',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect((await readAllFromStore(reopenedDb, STORES.sources)).find(
      (row) => (row as { id?: string }).id === 'canonical-source',
    )).toEqual(expect.objectContaining({ canonicalKey: 'video:youtube:membership' }));
    expect((await readAllFromStore(reopenedDb, STORES.projectSources)).find(
      (row) => (row as { sourceId?: string }).sourceId === 'canonical-source',
    )).toEqual(expect.objectContaining({ projectId: 'system:legacy-knowledge' }));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'membership-document',
    )).toEqual(expect.objectContaining({ sourceId: 'canonical-source' }));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).find(
      (row) => (row as { id?: string }).id === 'membership-chunk',
    )).toEqual(expect.objectContaining({ sourceId: 'canonical-source' }));
    reopenedDb.close();
  });

  it.each([
    ['missing addedAt', undefined],
    ['non-finite addedAt', Number.NaN],
  ])('keeps a canonical pre-existing ProjectSource tuple with %s under legacy tuple-only migration behavior', async (_label, addedAt) => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'pre-existing-membership-document', videoKey: 'youtube:pre-existing-membership', title: 'Pre-existing membership', sourceId: 'pre-existing-source' }],
      [],
      [{
        id: 'pre-existing-source',
        type: 'video',
        canonicalKey: 'video:youtube:pre-existing-membership',
        title: 'Pre-existing source',
        url: '',
        video: { tid: 'youtube', vid: 'pre-existing-membership' },
        createdAt: 1,
        updatedAt: 1,
      }],
      [{
        id: 'pre-existing-project:pre-existing-source',
        projectId: 'pre-existing-project',
        sourceId: 'pre-existing-source',
        ...(addedAt === undefined ? {} : { addedAt }),
      }],
      [{ id: 'pre-existing-project', name: 'Pre-existing project', createdAt: 1, updatedAt: 1 }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.projectSources)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'pre-existing-project:pre-existing-source',
        projectId: 'pre-existing-project',
        sourceId: 'pre-existing-source',
      }),
      expect.objectContaining({
        id: 'system:legacy-knowledge:pre-existing-source',
        projectId: 'system:legacy-knowledge',
        sourceId: 'pre-existing-source',
      }),
    ]));
    reopenedDb.close();
  });

  it('repairs an existing wrong/no-video source in place while preserving its identity and metadata', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'source-repair-document', videoKey: 'youtube:source-repair', title: 'Document title', sourceId: 'existing-source' }],
      [],
      [{
        id: 'existing-source',
        type: 'note',
        canonicalKey: 'video:youtube:source-repair',
        title: 'Meaningful source title',
        url: 'https://example.test/existing',
        createdAt: 7,
        updatedAt: 8,
      }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect((await readAllFromStore(reopenedDb, STORES.sources)).find(
      (row) => (row as { id?: string }).id === 'existing-source',
    )).toEqual(expect.objectContaining({
        id: 'existing-source',
        type: 'video',
        canonicalKey: 'video:youtube:source-repair',
        title: 'Meaningful source title',
        url: 'https://example.test/existing',
        video: { tid: 'youtube', vid: 'source-repair' },
      }));
    reopenedDb.close();
  });

  it('repairs a canonical occupant with wrong canonical/video identity in place', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'canonical-repair-document', videoKey: 'youtube:canonical-repair', title: 'Canonical repair', sourceId: 'canonical-occupant' }],
      [],
      [{
        id: 'canonical-occupant',
        type: 'video',
        canonicalKey: 'video:youtube:canonical-repair',
        title: 'Keep this title',
        url: 'https://example.test/canonical',
        video: { tid: 'vimeo', vid: 'wrong' },
        createdAt: 11,
        updatedAt: 12,
      }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual([
      expect.objectContaining({
        id: 'canonical-occupant',
        canonicalKey: 'video:youtube:canonical-repair',
        video: { tid: 'youtube', vid: 'canonical-repair' },
      }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toHaveLength(1);
    reopenedDb.close();
  });

  it('ignores dangling ProjectSource ownership and creates a valid legacy membership', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'dangling-membership-document', videoKey: 'youtube:dangling-membership', sourceId: 'dangling-source' }],
      [],
      [{
        id: 'dangling-source',
        type: 'video',
        canonicalKey: 'video:youtube:dangling-membership',
        title: 'Dangling source',
        url: '',
        video: { tid: 'youtube', vid: 'dangling-membership' },
        createdAt: 1,
        updatedAt: 1,
      }],
      [{ id: 'missing-project:dangling-source', projectId: 'missing-project', sourceId: 'dangling-source', addedAt: 1 }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.projects)).toEqual([
      expect.objectContaining({ id: 'system:legacy-knowledge' }),
    ]);
    expect((await readAllFromStore(reopenedDb, STORES.projectSources)).filter(
      (row) => (row as { sourceId?: string }).sourceId === 'dangling-source',
    )).toEqual([
      expect.objectContaining({ projectId: 'system:legacy-knowledge', sourceId: 'dangling-source' }),
    ]);
    reopenedDb.close();
  });

  it('normalizes trailing legacy video ids across source, document, and chunks', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'trailing-document', videoKey: 'youtube:trailing-id  ', title: 'Trailing id' }],
      [{ id: 'trailing-chunk', documentId: 'trailing-document', content: 'preserve' }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual([
      expect.objectContaining({
        id: 'source:video:youtube:trailing-id',
        canonicalKey: 'video:youtube:trailing-id',
        video: { tid: 'youtube', vid: 'trailing-id' },
      }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).toEqual([
      expect.objectContaining({ id: 'trailing-document', videoKey: 'youtube:trailing-id' }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).toEqual([
      expect.objectContaining({ id: 'trailing-chunk', videoKey: 'youtube:trailing-id' }),
    ]);
    reopenedDb.close();
  });

  it('removes a malformed canonical occupant and creates a valid replacement', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'malformed-occupant-document', videoKey: 'youtube:recoverable', title: 'Recoverable' }],
      [],
      [{ id: '   ', type: 'video', canonicalKey: 'video:youtube:recoverable', title: 'Malformed', url: '' }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual([
      expect.objectContaining({
        id: 'source:video:youtube:recoverable',
        canonicalKey: 'video:youtube:recoverable',
        video: { tid: 'youtube', vid: 'recoverable' },
      }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).toEqual([
      expect.objectContaining({ sourceId: 'source:video:youtube:recoverable' }),
    ]);
    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    reopenedDb.close();
  });

  it('does not treat an arbitrary membership key as real ownership', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'arbitrary-membership-document', videoKey: 'youtube:arbitrary-membership', sourceId: 'arbitrary-source' }],
      [],
      [{
        id: 'arbitrary-source',
        type: 'video',
        canonicalKey: 'video:youtube:arbitrary-membership',
        title: 'Arbitrary membership',
        url: '',
        video: { tid: 'youtube', vid: 'arbitrary-membership' },
      }],
      [{ id: 'not-canonical', projectId: 'real-project', sourceId: 'arbitrary-source' }],
      [{ id: 'real-project', name: 'Real project', createdAt: 1, updatedAt: 1 }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.projects)).toEqual([
      expect.objectContaining({ id: 'real-project' }),
      expect.objectContaining({ id: 'system:legacy-knowledge' }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.projectSources)).toEqual([
      expect.objectContaining({
        id: 'system:legacy-knowledge:arbitrary-source',
        projectId: 'system:legacy-knowledge',
        sourceId: 'arbitrary-source',
      }),
    ]);
    reopenedDb.close();
  });

  it('repairs chunks for a source owned by a real Project and adds legacy ownership', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'real-project-document', videoKey: 'youtube:real-project', sourceId: 'real-project-source' }],
      [{ id: 'real-project-chunk', documentId: 'real-project-document', content: 'preserve', sourceId: 'wrong-source' }],
      [{
        id: 'real-project-source',
        type: 'video',
        canonicalKey: 'video:youtube:real-project',
        title: 'Real project source',
        url: '',
        video: { tid: 'youtube', vid: 'real-project' },
        createdAt: 1,
        updatedAt: 1,
      }],
      [{ id: 'real-project:real-project-source', projectId: 'real-project', sourceId: 'real-project-source', addedAt: 1 }],
      [{ id: 'real-project', name: 'Real project', createdAt: 1, updatedAt: 1 }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.projects)).toEqual([
      expect.objectContaining({ id: 'real-project' }),
      expect.objectContaining({ id: 'system:legacy-knowledge' }),
    ]);
    expect((await readAllFromStore(reopenedDb, STORES.projectSources)).filter(
      (row) => (row as { sourceId?: string }).sourceId === 'real-project-source',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId: 'real-project', sourceId: 'real-project-source' }),
      expect.objectContaining({ projectId: 'system:legacy-knowledge', sourceId: 'real-project-source' }),
    ]));
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).toEqual([
      expect.objectContaining({ id: 'real-project-chunk', sourceId: 'real-project-source' }),
    ]);

    const removeUserMembership = reopenedDb.transaction(STORES.projectSources, 'readwrite');
    removeUserMembership.objectStore(STORES.projectSources).delete('real-project:real-project-source');
    await new Promise<void>((resolve, reject) => {
      removeUserMembership.oncomplete = () => resolve();
      removeUserMembership.onerror = () => reject(removeUserMembership.error ?? new Error('Unable to remove user membership'));
    });
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual([
      expect.objectContaining({ id: 'real-project-source' }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).toEqual([
      expect.objectContaining({ sourceId: 'real-project-source' }),
    ]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).toEqual([
      expect.objectContaining({ id: 'real-project-chunk', sourceId: 'real-project-source' }),
    ]);
    reopenedDb.close();
  });

  it('leaves malformed identity rows untouched while still marking valid rows migrated', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await seedKnowledge(
      [
        { id: 'malformed-document', title: 'No safe identity' },
        { id: 'valid-document', videoKey: 'youtube:valid', title: 'Valid document' },
      ],
      [{ id: 'malformed-chunk', documentId: 'malformed-document', content: 'preserve me' }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'malformed-document',
    )).toEqual(expect.objectContaining({ title: 'No safe identity' }));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'valid-document',
    )).toEqual(expect.objectContaining({ sourceId: 'source:video:youtube:valid' }));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeChunks)).find(
      (row) => (row as { id?: string }).id === 'malformed-chunk',
    )).toEqual(expect.objectContaining({ content: 'preserve me' }));
    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    reopenedDb.close();
  });

  it('does not retarget a fully identified source from another video', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [
        { id: 'video-a-document', videoKey: 'youtube:video-a', sourceId: 'source-a' },
        { id: 'video-b-document', videoKey: 'youtube:video-b', sourceId: 'source-a' },
      ],
      [
        { id: 'video-a-chunk', documentId: 'video-a-document', content: 'A', sourceId: 'source-a' },
        { id: 'video-b-chunk', documentId: 'video-b-document', content: 'B', sourceId: 'source-a' },
      ],
      [{
        id: 'source-a',
        type: 'video',
        canonicalKey: 'video:youtube:video-a',
        title: 'Video A',
        url: 'https://example.test/a',
        video: { tid: 'youtube', vid: 'video-a' },
        createdAt: 1,
        updatedAt: 1,
      }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    const sources = await readAllFromStore(reopenedDb, STORES.sources);
    expect(sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'source-a', canonicalKey: 'video:youtube:video-a', video: { tid: 'youtube', vid: 'video-a' } }),
      expect.objectContaining({ canonicalKey: 'video:youtube:video-b', video: { tid: 'youtube', vid: 'video-b' } }),
    ]));
    expect(sources).toHaveLength(2);
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'video-a-document',
    )).toEqual(expect.objectContaining({ sourceId: 'source-a' }));
    const videoBDocument = (await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'video-b-document',
    ) as { sourceId?: string };
    expect(videoBDocument.sourceId).not.toBe('source-a');
    expect(await readAllFromStore(reopenedDb, STORES.projectSources)).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId: 'system:legacy-knowledge', sourceId: videoBDocument.sourceId }),
    ]));
    reopenedDb.close();
  });

  it('keeps a deterministic collision source untouched and uses a collision-safe target', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge(
      [{ id: 'collision-document', videoKey: 'youtube:collision', title: 'Collision document', sourceId: 'wrong-source' }],
      [],
      [{
        id: 'source:video:youtube:collision',
        type: 'video',
        canonicalKey: 'video:youtube:other',
        title: 'Other video',
        url: 'https://example.test/other',
        video: { tid: 'youtube', vid: 'other' },
        createdAt: 1,
        updatedAt: 1,
      }],
    );

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: 'source:video:youtube:collision',
        canonicalKey: 'video:youtube:other',
        video: { tid: 'youtube', vid: 'other' },
      }),
      expect.objectContaining({
        id: 'source:video:youtube:collision:legacy-1',
        canonicalKey: 'video:youtube:collision',
        video: { tid: 'youtube', vid: 'collision' },
      }),
    ]));
    expect((await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).find(
      (row) => (row as { id?: string }).id === 'collision-document',
    )).toEqual(expect.objectContaining({ sourceId: 'source:video:youtube:collision:legacy-1' }));
    reopenedDb.close();
  });

  it('leaves an unsupported legacy platform untouched without creating migration ownership', async () => {
    await createLegacyV2Database();
    const db = await upgradeSchemaToV3();
    db.close();
    await clearLegacyKnowledge();
    await seedKnowledge([
      { id: 'unsupported-document', videoKey: 'vimeo:unsupported', title: 'Keep untouched' },
    ], [{ id: 'unsupported-chunk', documentId: 'unsupported-document', content: 'Keep chunk' }]);

    const reopenedDb = await upgradeSchemaToV3();
    await runDataMigrations(reopenedDb);
    expect(await readAllFromStore(reopenedDb, STORES.projects)).toEqual([]);
    expect(await readAllFromStore(reopenedDb, STORES.sources)).toEqual([]);
    expect(await readAllFromStore(reopenedDb, STORES.projectSources)).toEqual([]);
    expect(await readAllFromStore(reopenedDb, STORES.knowledgeDocuments)).toEqual([
      { id: 'unsupported-document', videoKey: 'vimeo:unsupported', title: 'Keep untouched' },
    ]);
    expect(await readMigrationMarker()).toEqual({
      id: DATA_MIGRATION_META_KEY,
      value: PROJECT_DATA_MIGRATION_VERSION,
    });
    reopenedDb.close();
  });
});

describe('v2 to v3 post-upgrade application repository integration evidence (P8)', () => {
  beforeEach(async () => {
    await deleteDatabase();
  });

  it('executes the real migration/open path and provides usable Project, Source, and ProjectSource membership', async () => {
    await createLegacyV2Database();

    // Execute the real application open path through repositories
    vi.resetModules();
    const projectsRepo = await import('../repositories/projects');
    const sourcesRepo = await import('../repositories/sources');
    const dbModule = await import('../db');

    // 1. Verify Project usability via repository
    const legacyProject = await projectsRepo.getProject('system:legacy-knowledge');
    expect(legacyProject).not.toBeNull();
    expect(legacyProject).toMatchObject({
      id: 'system:legacy-knowledge',
      name: '已有知识库',
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    });

    const allProjects = await projectsRepo.listProjects();
    expect(allProjects).toHaveLength(1);
    expect(allProjects[0]).toEqual(legacyProject);

    // 2. Verify Source usability via repository
    const legacySource = await sourcesRepo.getSource('source:video:youtube:legacy');
    expect(legacySource).not.toBeNull();
    expect(legacySource).toMatchObject({
      id: 'source:video:youtube:legacy',
      type: 'video',
      canonicalKey: 'video:youtube:legacy',
      title: 'Legacy knowledge',
      url: '',
      video: { tid: 'youtube', vid: 'legacy' },
      createdAt: expect.any(Number),
      updatedAt: expect.any(Number),
    });

    const sourceByVideo = await sourcesRepo.getSourceByVideo({ tid: 'youtube', vid: 'legacy' });
    expect(sourceByVideo).toEqual(legacySource);

    // 3. Verify ProjectSource membership usability via repository
    const projectSources = await sourcesRepo.listProjectSources('system:legacy-knowledge');
    expect(projectSources).toEqual([legacySource]);

    const sourceProjects = await sourcesRepo.listSourceProjects('source:video:youtube:legacy');
    expect(sourceProjects).toEqual([legacyProject]);

    const hasExact = await sourcesRepo.hasExactProjectSourceMembership(
      'system:legacy-knowledge',
      'source:video:youtube:legacy',
    );
    expect(hasExact).toBe(true);

    // 4. Demonstrate post-upgrade membership mutations work seamlessly
    const userProject = await projectsRepo.createProject('Research Workspace');
    expect(userProject.name).toBe('Research Workspace');

    await sourcesRepo.addSourceToProject(userProject.id, legacySource!.id);

    const userProjectSources = await sourcesRepo.listProjectSources(userProject.id);
    expect(userProjectSources).toEqual([legacySource]);

    const multiSourceProjects = await sourcesRepo.listSourceProjects(legacySource!.id);
    expect(multiSourceProjects.map((p) => p.id)).toEqual(
      expect.arrayContaining(['system:legacy-knowledge', userProject.id]),
    );
    expect(multiSourceProjects).toHaveLength(2);

    const membershipRows = await dbModule.dbGetAll(dbModule.STORES.projectSources);
    expect(membershipRows).toHaveLength(2);
  });

  it('normalizes legacy Conversation project scope on read and supports post-upgrade scoping', async () => {
    await createLegacyV2Database();

    // Execute real open path
    vi.resetModules();
    const conversationsRepo = await import('../repositories/conversations');

    // 1. Missing projectIds in v2 fixture normalizes to empty array
    const legacyConv = await conversationsRepo.getConversation('legacy-conversation');
    expect(legacyConv).not.toBeNull();
    expect(legacyConv!.id).toBe('legacy-conversation');
    expect(legacyConv!.title).toBe('Legacy conversation');
    expect(legacyConv!.projectIds).toEqual([]);

    // 2. Corrupted projectIds array (with empty/null elements) fails closed to []
    const corruptConv = await conversationsRepo.getConversation('legacy-corrupt-scope');
    expect(corruptConv).not.toBeNull();
    expect(corruptConv!.projectIds).toEqual([]);

    // 3. Duplicate projectIds array is deduplicated
    const dupConv = await conversationsRepo.getConversation('legacy-duplicate-scope');
    expect(dupConv).not.toBeNull();
    expect(dupConv!.projectIds).toEqual(['system:legacy-knowledge']);

    // 4. listConversations normalizes all active conversations
    const convList = await conversationsRepo.listConversations();
    expect(convList).toHaveLength(3);
    for (const conv of convList) {
      expect(Array.isArray(conv.projectIds)).toBe(true);
      expect(conv.projectIds.every((id: unknown) => typeof id === 'string' && (id as string).trim().length > 0)).toBe(true);
    }

    // 5. Post-upgrade conversation project scoping mutation works
    const scoped = await conversationsRepo.setConversationProjects('legacy-conversation', [
      'system:legacy-knowledge',
    ]);
    expect(scoped).not.toBeNull();
    expect(scoped!.projectIds).toEqual(['system:legacy-knowledge']);

    const reloaded = await conversationsRepo.getConversation('legacy-conversation');
    expect(reloaded!.projectIds).toEqual(['system:legacy-knowledge']);

    // 6. Creating a new post-upgrade conversation with project scoping succeeds
    const newConv = await conversationsRepo.createConversation({
      title: 'New Scoped Conversation',
      projectIds: ['system:legacy-knowledge'],
    });
    expect(newConv.projectIds).toEqual(['system:legacy-knowledge']);
  });

  it('demonstrates source-owned Knowledge search, scoped retrieval, and trusted citation references', async () => {
    await createLegacyV2Database();

    // Execute real open path
    vi.resetModules();
    const knowledgeRepo = await import('../repositories/knowledge');

    // 1. Search knowledge within migrated legacy project scope
    const hits = await knowledgeRepo.searchKnowledge('verbatim', {
      projectIds: ['system:legacy-knowledge'],
    });
    expect(hits).toHaveLength(1);
    const hit = hits[0]!;
    expect(hit.chunk.id).toBe('legacy-chunk');
    expect(hit.chunk.documentId).toBe('legacy-document');
    expect(hit.chunk.sourceId).toBe('source:video:youtube:legacy');
    expect(hit.chunk.videoKey).toBe('youtube:legacy');
    expect(hit.source.id).toBe('source:video:youtube:legacy');
    expect(hit.projectIds).toEqual(['system:legacy-knowledge']);

    // Verify trusted MessageReference construction
    expect(hit.reference).toEqual({
      id: 'knowledge:legacy-chunk',
      kind: 'video',
      sourceId: 'source:video:youtube:legacy',
      documentId: 'legacy-document',
      chunkId: 'legacy-chunk',
      title: 'Legacy knowledge',
      url: '',
      fromMs: 0,
      toMs: 1000,
      video: { tid: 'youtube', vid: 'legacy' },
      projectId: 'system:legacy-knowledge',
    });

    // 2. Direct scoped chunk retrieval
    const scopedChunk = await knowledgeRepo.getKnowledgeChunkInScope('legacy-chunk', {
      projectIds: ['system:legacy-knowledge'],
    });
    expect(scopedChunk).not.toBeNull();
    expect(scopedChunk!.id).toBe('legacy-chunk');
    expect(scopedChunk!.sourceId).toBe('source:video:youtube:legacy');

    // 3. Direct scoped chunk retrieval with reference
    const chunkWithRef = await knowledgeRepo.getKnowledgeChunkWithReferenceInScope('legacy-chunk', {
      projectIds: ['system:legacy-knowledge'],
    });
    expect(chunkWithRef).not.toBeNull();
    expect(chunkWithRef!.chunk.id).toBe('legacy-chunk');
    expect(chunkWithRef!.reference).toEqual(hit.reference);

    // 4. Strict scope isolation: unlinked project scope yields no hits or references
    const isolatedHits = await knowledgeRepo.searchKnowledge('verbatim', {
      projectIds: ['unlinked-project'],
    });
    expect(isolatedHits).toEqual([]);

    const isolatedChunk = await knowledgeRepo.getKnowledgeChunkInScope('legacy-chunk', {
      projectIds: ['unlinked-project'],
    });
    expect(isolatedChunk).toBeNull();

    const isolatedRef = await knowledgeRepo.getKnowledgeChunkWithReferenceInScope('legacy-chunk', {
      projectIds: ['unlinked-project'],
    });
    expect(isolatedRef).toBeNull();
  });

  it('guarantees complete idempotency across reopen, repeat migration, and post-upgrade mutations', async () => {
    await createLegacyV2Database();

    // First open: executes real migration/open path
    vi.resetModules();
    const firstProjectsRepo = await import('../repositories/projects');
    const firstSourcesRepo = await import('../repositories/sources');
    const firstKnowledgeRepo = await import('../repositories/knowledge');
    const firstDb = await import('../db');
    const firstMigrations = await import('./project-v1');

    const firstProject = await firstProjectsRepo.getProject('system:legacy-knowledge');
    expect(firstProject).not.toBeNull();

    // Snapshot complete persisted migrated records right after initial migration
    const initialMigratedSnapshot = {
      projects: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.projects),
      sources: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.sources),
      projectSources: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.projectSources),
      documents: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.knowledgeDocuments),
      chunks: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.knowledgeChunks),
    };
    expect(initialMigratedSnapshot.projects).toHaveLength(1);
    expect(initialMigratedSnapshot.sources).toHaveLength(1);
    expect(initialMigratedSnapshot.projectSources).toHaveLength(1);
    expect(initialMigratedSnapshot.documents).toHaveLength(1);
    expect(initialMigratedSnapshot.chunks).toHaveLength(1);

    // Make one simple valid post-upgrade mutation through an application repository
    const createdProject = await firstProjectsRepo.createProject('Post-upgrade Workspace');
    expect(createdProject.name).toBe('Post-upgrade Workspace');

    // Snapshot complete persisted records before reopen
    const beforeReopenSnapshot = {
      projects: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.projects),
      sources: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.sources),
      projectSources: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.projectSources),
      documents: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.knowledgeDocuments),
      chunks: await firstDb.dbGetAll<{ id: string; [key: string]: unknown }>(firstDb.STORES.knowledgeChunks),
    };
    expect(beforeReopenSnapshot.projects).toEqual(expect.arrayContaining([firstProject, createdProject]));
    expect(beforeReopenSnapshot.sources).toEqual(initialMigratedSnapshot.sources);
    expect(beforeReopenSnapshot.projectSources).toEqual(initialMigratedSnapshot.projectSources);
    expect(beforeReopenSnapshot.documents).toEqual(initialMigratedSnapshot.documents);
    expect(beforeReopenSnapshot.chunks).toEqual(initialMigratedSnapshot.chunks);

    // Verify migration marker
    const markerAfterFirst = await firstDb.dbGet<{ id: string; value: number }>(
      firstDb.STORES.meta,
      firstMigrations.DATA_MIGRATION_META_KEY,
    );
    expect(markerAfterFirst?.value).toBe(firstMigrations.PROJECT_DATA_MIGRATION_VERSION);

    // Second open: fresh module load, simulates browser/extension restart
    vi.resetModules();
    const reopenedProjectsRepo = await import('../repositories/projects');
    const reopenedSourcesRepo = await import('../repositories/sources');
    const reopenedKnowledgeRepo = await import('../repositories/knowledge');
    const reopenedDb = await import('../db');
    const reopenedMigrations = await import('./project-v1');

    // Verify post-upgrade mutation survives reopening
    const reloadedCreatedProject = await reopenedProjectsRepo.getProject(createdProject.id);
    expect(reloadedCreatedProject).toEqual(createdProject);

    // Verify reopen through repositories
    const reopenedProject = await reopenedProjectsRepo.getProject('system:legacy-knowledge');
    expect(reopenedProject).toEqual(firstProject);

    const projectList = await reopenedProjectsRepo.listProjects();
    expect(projectList).toHaveLength(2);
    expect(projectList).toEqual(expect.arrayContaining([firstProject, createdProject]));

    const sourcesList = await reopenedSourcesRepo.listProjectSources('system:legacy-knowledge');
    expect(sourcesList).toHaveLength(1);
    expect(sourcesList[0]!.id).toBe('source:video:youtube:legacy');

    // Run explicit data migration again to assert idempotency at migration layer
    const underlyingDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(reopenedDb.DB_NAME, reopenedDb.DB_VERSION);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    await reopenedMigrations.runDataMigrations(underlyingDb);
    underlyingDb.close();

    // Confirm meta version unchanged
    const markerAfterSecond = await reopenedDb.dbGet<{ id: string; value: number }>(
      reopenedDb.STORES.meta,
      reopenedMigrations.DATA_MIGRATION_META_KEY,
    );
    expect(markerAfterSecond?.value).toBe(reopenedMigrations.PROJECT_DATA_MIGRATION_VERSION);

    // Snapshot complete persisted records after reopen and repeat migration invocation
    const afterRepeatSnapshot = {
      projects: await reopenedDb.dbGetAll<{ id: string; [key: string]: unknown }>(reopenedDb.STORES.projects),
      sources: await reopenedDb.dbGetAll<{ id: string; [key: string]: unknown }>(reopenedDb.STORES.sources),
      projectSources: await reopenedDb.dbGetAll<{ id: string; [key: string]: unknown }>(reopenedDb.STORES.projectSources),
      documents: await reopenedDb.dbGetAll<{ id: string; [key: string]: unknown }>(reopenedDb.STORES.knowledgeDocuments),
      chunks: await reopenedDb.dbGetAll<{ id: string; [key: string]: unknown }>(reopenedDb.STORES.knowledgeChunks),
    };

    // Assert complete persisted record snapshot equality across reopen + repeat migration
    expect(afterRepeatSnapshot).toEqual(beforeReopenSnapshot);

    // Excluding genuinely expected post-upgrade mutation effects (createdProject),
    // persisted migrated records match initial migrated state exactly with zero in-place drift
    const migratedProjectsAfterRepeat = afterRepeatSnapshot.projects.filter(
      (project) => project.id !== createdProject.id,
    );
    expect(migratedProjectsAfterRepeat).toEqual(initialMigratedSnapshot.projects);
    expect(afterRepeatSnapshot.sources).toEqual(initialMigratedSnapshot.sources);
    expect(afterRepeatSnapshot.projectSources).toEqual(initialMigratedSnapshot.projectSources);
    expect(afterRepeatSnapshot.documents).toEqual(initialMigratedSnapshot.documents);
    expect(afterRepeatSnapshot.chunks).toEqual(initialMigratedSnapshot.chunks);

    // Confirm store counts
    expect(await reopenedDb.dbCount(reopenedDb.STORES.projects)).toBe(2);
    expect(await reopenedDb.dbCount(reopenedDb.STORES.sources)).toBe(1);
    expect(await reopenedDb.dbCount(reopenedDb.STORES.projectSources)).toBe(1);
    expect(await reopenedDb.dbCount(reopenedDb.STORES.knowledgeDocuments)).toBe(1);
    expect(await reopenedDb.dbCount(reopenedDb.STORES.knowledgeChunks)).toBe(1);

    // Confirm knowledge query remains intact
    const hits = await reopenedKnowledgeRepo.searchKnowledge('verbatim', {
      projectIds: ['system:legacy-knowledge'],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.reference.projectId).toBe('system:legacy-knowledge');
  });
});
