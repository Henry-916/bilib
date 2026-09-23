/**
 * A conversation belongs to at most one Project. Earlier builds let a
 * conversation hold several, so this one-time migration trims every stored
 * multi-project scope down to a single Project:
 *
 * - the first listed id that still names an existing Project wins (list order
 *   is attach order, so this keeps the Project the conversation joined first);
 * - when none of the listed ids exist any more, the scope becomes empty;
 * - malformed scopes are left untouched — the read-side normalizer already
 *   fails them closed, and rewriting them here would only guess.
 *
 * The migration keeps its own marker so it runs independently of the
 * Project/Source data migrations and never moves their version.
 */
export const CONVERSATION_SCOPE_MIGRATION_META_KEY = 'conversationScopeMigrationVersion';
export const CONVERSATION_SCOPE_MIGRATION_VERSION = 1;

const STORES = {
  conversations: 'conversations',
  projects: 'projects',
  meta: 'meta',
} as const;

function isWellFormedScope(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.trim().length > 0);
}

export function runConversationScopeMigration(db: IDBDatabase): Promise<void> {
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

    transaction.onerror = () => fail(transaction.error ?? new Error('Conversation scope migration failed'));
    transaction.onabort = () => fail(transaction.error ?? new Error('Conversation scope migration aborted'));
    transaction.oncomplete = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };

    const meta = transaction.objectStore(STORES.meta);
    const markerRequest = meta.get(CONVERSATION_SCOPE_MIGRATION_META_KEY);
    markerRequest.onerror = () => fail(markerRequest.error ?? new Error('Unable to read migration state'));
    markerRequest.onsuccess = () => {
      const marker = markerRequest.result as { value?: unknown } | undefined;
      if (typeof marker?.value === 'number' && marker.value >= CONVERSATION_SCOPE_MIGRATION_VERSION) return;

      const projectKeys = transaction.objectStore(STORES.projects).getAllKeys();
      projectKeys.onerror = () => fail(projectKeys.error ?? new Error('Unable to inspect projects'));
      projectKeys.onsuccess = () => {
        const existing = new Set(projectKeys.result.filter((key): key is string => typeof key === 'string'));
        const cursorRequest = transaction.objectStore(STORES.conversations).openCursor();
        cursorRequest.onerror = () => fail(cursorRequest.error ?? new Error('Unable to inspect conversations'));
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) {
            meta.put({ id: CONVERSATION_SCOPE_MIGRATION_META_KEY, value: CONVERSATION_SCOPE_MIGRATION_VERSION });
            return;
          }
          const row = cursor.value as { projectIds?: unknown };
          const scope = row.projectIds;
          if (isWellFormedScope(scope) && new Set(scope).size > 1) {
            const kept = scope.find((id) => existing.has(id));
            cursor.update({ ...row, projectIds: kept ? [kept] : [] });
          }
          cursor.continue();
        };
      };
    };
  });
}
