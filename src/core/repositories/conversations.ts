import {
  dbCount,
  dbGet,
  dbGetAll,
  dbGetByIndex,
  dbPut,
  dbTransaction,
  STORES,
} from '../db';
import type { Conversation, ConversationMessage, ConversationPatch } from '../messaging';
import { videoKey as makeVideoKey, type VideoRef } from '../transcript';

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

type StoredConversation = Omit<Conversation, 'projectIds'> & { projectIds?: unknown };

function validateProjectsInTransaction(
  projects: IDBObjectStore,
  projectIds: string[],
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  let remaining = projectIds.length;
  if (remaining === 0) {
    complete();
    return;
  }
  for (const projectId of projectIds) {
    const request = projects.get(projectId);
    request.onsuccess = () => {
      if (!request.result) {
        fail(new Error(`Project not found: ${projectId}`));
        return;
      }
      remaining -= 1;
      if (remaining === 0) complete();
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to inspect project'));
  }
}

/**
 * Canonical read-side scope resolution. The persisted `projectIds` array is
 * trusted only as a whole: a missing, non-array (legacy) value resolves to an
 * empty scope, and a single malformed, sparse, non-string, or blank entry fails
 * the entire scope closed rather than leaking a partial list the writer could
 * never have produced. Duplicate valid IDs are deduplicated while keeping first
 * occurrence order. A conversation belongs to at most one Project, so a scope
 * that still names several (written by an older build and not yet migrated)
 * fails closed too. Callers that must reject bad input instead of scoping to
 * none (writes) use {@link validateConversationProjectIds}.
 */
export function normalizeConversationProjectIds(value: unknown): string[] {
  const result = dedupeProjectIds(value);
  return result !== null && result.length <= MAX_CONVERSATION_PROJECTS ? result : [];
}

/** A conversation retrieves from the Sources of at most one Project. */
export const MAX_CONVERSATION_PROJECTS = 1;

function dedupeProjectIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (!isNonEmptyString(item)) return null;
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

function validateConversationProjectIds(value: unknown): string[] {
  // Strict write gate: unlike the read-side normalizer, a caller-supplied scope
  // is rejected loudly so a malformed request never persists at all.
  const result = Array.isArray(value) ? dedupeProjectIds(value) : null;
  if (result === null) {
    throw new Error('Project IDs must be an array of non-empty strings');
  }
  if (result.length > MAX_CONVERSATION_PROJECTS) {
    throw new Error('A conversation can belong to at most one project');
  }
  return result;
}

function normalizeConversation(conversation: StoredConversation): Conversation {
  return { ...conversation, projectIds: normalizeConversationProjectIds(conversation.projectIds) };
}

function normalizeVideoRef(value: unknown): VideoRef | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const ref = value as Record<string, unknown>;
  if (
    (ref.tid === 'youtube' || ref.tid === 'bilibili' || ref.tid === 'generic') &&
    typeof ref.vid === 'string' &&
    ref.vid.trim().length > 0
  ) return { tid: ref.tid, vid: ref.vid };
  return undefined;
}

function sanitizeConversationPatch(patch: ConversationPatch): ConversationPatch {
  const sanitized: ConversationPatch = {};
  if (!patch || typeof patch !== 'object') return sanitized;

  if (Object.prototype.hasOwnProperty.call(patch, 'title') && typeof patch.title === 'string') {
    sanitized.title = patch.title.trim() || '新会话';
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'scope') && (patch.scope === 'video' || patch.scope === 'global')) {
    sanitized.scope = patch.scope;
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'video')) {
    if (patch.video === null) sanitized.video = null;
    else {
      const video = normalizeVideoRef(patch.video);
      if (video) sanitized.video = video;
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(patch, 'videoKey') &&
    (patch.videoKey === null || (typeof patch.videoKey === 'string' && patch.videoKey.length > 0))
  ) {
    sanitized.videoKey = patch.videoKey;
  }
  return sanitized;
}

function normalizeVideoPatch(
  conversation: StoredConversation,
  patch: ConversationPatch,
): ConversationPatch {
  const sanitized = sanitizeConversationPatch(patch);
  const hasVideo = Object.prototype.hasOwnProperty.call(sanitized, 'video');
  const hasVideoKey = Object.prototype.hasOwnProperty.call(sanitized, 'videoKey');

  if (hasVideo && hasVideoKey) {
    const video = sanitized.video;
    const expectedKey = video === null ? null : makeVideoKey(video as VideoRef);
    if (sanitized.videoKey !== expectedKey) {
      delete sanitized.video;
      delete sanitized.videoKey;
    }
    return sanitized;
  }

  if (hasVideo) {
    const video = sanitized.video;
    sanitized.videoKey = video === null ? null : makeVideoKey(video as VideoRef);
    return sanitized;
  }

  if (hasVideoKey) {
    const video = conversation.video;
    const normalizedVideo = video === null || video === undefined ? undefined : normalizeVideoRef(video);
    const expectedKey = video === null || video === undefined
      ? null
      : normalizedVideo ? makeVideoKey(normalizedVideo) : undefined;
    if (sanitized.videoKey !== expectedKey) delete sanitized.videoKey;
  }
  return sanitized;
}

export async function listConversations(videoKeyFilter?: string): Promise<Conversation[]> {
  let list: StoredConversation[];
  if (videoKeyFilter) {
    list = await dbGetByIndex<StoredConversation>(STORES.conversations, 'by_videoKey', videoKeyFilter);
  } else {
    list = await dbGetAll<StoredConversation>(STORES.conversations);
  }
  return list
    .filter((c) => c.status !== 'deleted')
    .map(normalizeConversation)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getConversation(id: string): Promise<Conversation | null> {
  const c = await dbGet<StoredConversation>(STORES.conversations, id);
  if (!c || c.status === 'deleted') return null;
  return normalizeConversation(c);
}

export async function createConversation(data: {
  video?: VideoRef | null;
  title?: string;
  scope?: 'video' | 'global';
  projectIds?: string[];
  draft?: boolean;
}): Promise<Conversation> {
  const now = Date.now();
  const vKey = data.video ? makeVideoKey(data.video.tid, data.video.vid) : null;
  const projectIds = data.projectIds === undefined ? [] : validateConversationProjectIds(data.projectIds);
  const conversation: Conversation = {
    id: crypto.randomUUID(),
    title: data.title?.trim() || '新会话',
    scope: data.scope ?? (data.video ? 'video' : 'global'),
    video: data.video ?? null,
    videoKey: vKey,
    createdAt: now,
    updatedAt: now,
    status: 'active',
    projectIds,
    ...(data.draft ? { draft: true } : {}),
  };
  return dbTransaction<Conversation>([STORES.conversations, STORES.projects], 'readwrite', (transaction, complete, fail) => {
    const projects = transaction.objectStore(STORES.projects);
    const conversations = transaction.objectStore(STORES.conversations);
    validateProjectsInTransaction(projects, projectIds, () => {
      conversations.put(conversation);
      complete(conversation);
    }, fail);
  });
}

export async function updateConversation(
  id: string,
  patch: ConversationPatch,
): Promise<Conversation | null> {
  return dbTransaction<Conversation | null>(
    STORES.conversations,
    'readwrite',
    (transaction, complete) => {
      const store = transaction.objectStore(STORES.conversations);
      const request = store.get(id);
      request.onsuccess = () => {
        const conversation = request.result as StoredConversation | undefined;
        if (!conversation) {
          complete(null);
          return;
        }
        if (conversation.status === 'deleted') {
          complete(null);
          return;
        }

        const updated: Conversation = normalizeConversation({
          ...conversation,
          ...normalizeVideoPatch(conversation, patch),
          updatedAt: Date.now(),
        });
        store.put(updated);
        complete(updated);
      };
    },
  );
}

export async function setConversationProjects(
  conversationId: string,
  projectIds: string[],
  patch: ConversationPatch = {},
): Promise<Conversation | null> {
  const normalized = validateConversationProjectIds(projectIds);
  return dbTransaction<Conversation | null>([STORES.conversations, STORES.projects], 'readwrite', (transaction, complete, fail) => {
    const conversations = transaction.objectStore(STORES.conversations);
    const request = conversations.get(conversationId);
    request.onsuccess = () => {
      const conversation = request.result as StoredConversation | undefined;
      if (!conversation || conversation.status === 'deleted') { complete(null); return; }
      validateProjectsInTransaction(transaction.objectStore(STORES.projects), normalized, () => {
        const updated = normalizeConversation({
          ...conversation,
          ...normalizeVideoPatch(conversation, patch),
          projectIds: normalized,
          updatedAt: Date.now(),
        });
        conversations.put(updated);
        complete(updated);
      }, fail);
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to inspect conversation'));
  });
}

export async function addConversationProject(conversationId: string, projectId: string): Promise<Conversation | null> {
  return dbTransaction<Conversation | null>([STORES.conversations, STORES.projects], 'readwrite', (transaction, complete, fail) => {
    const conversations = transaction.objectStore(STORES.conversations);
    const request = conversations.get(conversationId);
    request.onsuccess = () => {
      const conversation = request.result as StoredConversation | undefined;
      if (!conversation || conversation.status === 'deleted') { complete(null); return; }
      validateProjectsInTransaction(transaction.objectStore(STORES.projects), [projectId], () => {
        // At most one Project: joining another one moves the conversation.
        const updated = normalizeConversation({ ...conversation, projectIds: [projectId], updatedAt: Date.now() });
        conversations.put(updated);
        complete(updated);
      }, fail);
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to inspect conversation'));
  });
}

export async function removeConversationProject(conversationId: string, projectId: string): Promise<Conversation | null> {
  return dbTransaction<Conversation | null>(STORES.conversations, 'readwrite', (transaction, complete) => {
    const conversations = transaction.objectStore(STORES.conversations);
    const request = conversations.get(conversationId);
    request.onsuccess = () => {
      const conversation = request.result as StoredConversation | undefined;
      if (!conversation || conversation.status === 'deleted') { complete(null); return; }
      const projectIds = normalizeConversationProjectIds(conversation.projectIds).filter((id) => id !== projectId);
      const updated = normalizeConversation({ ...conversation, projectIds, updatedAt: Date.now() });
      conversations.put(updated);
      complete(updated);
    };
  });
}

export function updateConversationTitleIfDefault(
  id: string,
  title: string,
): Promise<Conversation | null> {
  const nextTitle = title.trim();
  if (!nextTitle) return Promise.resolve(null);

  return dbTransaction<Conversation | null>(
    STORES.conversations,
    'readwrite',
    (transaction, complete) => {
      const store = transaction.objectStore(STORES.conversations);
      const request = store.get(id);
      request.onsuccess = () => {
        const conversation = request.result as StoredConversation | undefined;
        if (!conversation || conversation.status === 'deleted' || conversation.title !== '新会话') {
          complete(null);
          return;
        }

        const updated: Conversation = normalizeConversation({
          ...conversation,
          title: nextTitle,
          updatedAt: Date.now(),
        });
        store.put(updated);
        complete(updated);
      };
    },
  );
}

/**
 * Replaces a title only while it still reads `expected` — the model-written
 * title that follows the first-turn claim must never clobber a manual rename
 * made in the meantime.
 */
export function replaceConversationTitleIf(
  id: string,
  expected: string,
  title: string,
): Promise<Conversation | null> {
  const nextTitle = title.trim();
  if (!nextTitle) return Promise.resolve(null);

  return dbTransaction<Conversation | null>(
    STORES.conversations,
    'readwrite',
    (transaction, complete) => {
      const store = transaction.objectStore(STORES.conversations);
      const request = store.get(id);
      request.onsuccess = () => {
        const conversation = request.result as StoredConversation | undefined;
        if (!conversation || conversation.status === 'deleted' || conversation.title !== expected) {
          complete(null);
          return;
        }
        const updated: Conversation = normalizeConversation({
          ...conversation,
          title: nextTitle,
          updatedAt: Date.now(),
        });
        store.put(updated);
        complete(updated);
      };
    },
  );
}

export async function deleteConversation(id: string): Promise<void> {
  await dbTransaction(
    [STORES.conversations, STORES.messages],
    'readwrite',
    (transaction, complete) => {
      transaction.objectStore(STORES.conversations).delete(id);
      deleteMessagesInTransaction(transaction.objectStore(STORES.messages), id, () => {
        complete(undefined);
      });
    },
  );
}

export async function listMessages(conversationId: string): Promise<ConversationMessage[]> {
  const messages = await dbGetByIndex<ConversationMessage>(
    STORES.messages,
    'by_conversationId',
    conversationId,
  );
  return messages.sort((a, b) => a.createdAt - b.createdAt);
}

/**
 * Narrow projection of message content for workspace search.
 * Fetches only the text `content` of messages belonging to the specified
 * conversation IDs, in a single readonly transaction on STORES.messages.
 * This avoids loading full message entities (reasoning, tools, references)
 * and keeps memory usage strictly bounded to the requested conversations.
 */
export async function getConversationMessageTexts(
  conversationIds: readonly string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const ids = [...new Set(conversationIds.filter((id) => typeof id === 'string' && id.length > 0))];
  if (ids.length === 0) return result;

  for (const id of ids) {
    result.set(id, []);
  }

  return dbTransaction<Map<string, string[]>>(
    STORES.messages,
    'readonly',
    (transaction, complete, fail) => {
      const index = transaction.objectStore(STORES.messages).index('by_conversationId');
      let remaining = ids.length;
      let failed = false;

      for (const id of ids) {
        const request = index.getAll(id);
        request.onsuccess = () => {
          if (failed) return;
          const rows = (request.result as Array<{ content?: unknown }>) ?? [];
          const texts: string[] = [];
          for (const row of rows) {
            if (row && typeof row.content === 'string' && row.content.trim().length > 0) {
              texts.push(row.content);
            }
          }
          result.set(id, texts);
          remaining -= 1;
          if (remaining === 0) {
            complete(result);
          }
        };
        request.onerror = () => {
          if (failed) return;
          failed = true;
          fail(request.error ?? new Error('Unable to read conversation message texts'));
        };
      }
    },
  );
}

/**
 * Persist a single message and bump its conversation, in one transaction so a
 * concurrently deleted conversation can never pass a separate preflight. The
 * optional `signal` is a *transaction guard* — analogous to the
 * {@link saveSummaryTurn} guard — and must not be the ordinary model/user
 * abort signal: only an authorization revocation aborts it. The guard stays
 * armed until the write physically settles: a revocation at any point from
 * before the transaction opens through the window where both puts are
 * queued but the commit has not completed aborts the transaction and rolls
 * the writes back, and the result is `false` — never a falsely reported
 * success. Only after the commit wins can the write stand. An un-aborted (or
 * absent) guard leaves the normal persistence behavior untouched, including
 * terminals for ordinary user interruptions.
 */
export async function saveMessage(
  msg: ConversationMessage,
  options?: { signal?: AbortSignal },
): Promise<boolean> {
  const signal = options?.signal;
  // Preflight: a revoked guard never opens a transaction at all.
  if (signal?.aborted) return false;

  let detachGuard: (() => void) | null = null;
  const clearGuard = (): void => {
    detachGuard?.();
    detachGuard = null;
  };
  try {
    return await dbTransaction<boolean>(
      [STORES.conversations, STORES.messages],
      'readwrite',
      (transaction, complete) => {
        // Logical callback completion — deliberately distinct from the
        // transaction's physical settlement. It only ever latches the single
        // `complete()` hand-off; it must NOT disarm the guard, because after
        // `complete(true)` the queued puts still have to reach commit, and a
        // revocation in that window aborts the commit. Listener teardown is
        // finally-based, once the dbTransaction promise genuinely settles.
        let callbackDone = false;
        const finish = (result: boolean) => {
          if (callbackDone) return;
          callbackDone = true;
          complete(result);
        };

        const abortTx = () => {
          try {
            transaction.abort();
          } catch {
            // The transaction already finished (the commit won) or already
            // aborted; there is nothing left for the guard to revoke.
          }
          // Before callback completion the refusal is `false`; afterwards,
          // the abort itself is what matters — it turns the pending commit
          // into a rejection, which the catch below converts to the same
          // guarded `false` (including through the runner's single retry).
          if (!callbackDone) {
            finish(false);
          }
        };

        if (signal) {
          // A retry attempt re-arms the guard; drop any prior attempt's
          // listener first so exactly one listener is ever live per attempt.
          clearGuard();
          signal.addEventListener('abort', abortTx, { once: true });
          detachGuard = () => signal.removeEventListener('abort', abortTx);
          // Close the preflight/creation gap: the guard may have aborted
          // after the preflight above but before this transaction existed.
          if (signal.aborted) {
            abortTx();
            return;
          }
        }

        const messages = transaction.objectStore(STORES.messages);
        const conversations = transaction.objectStore(STORES.conversations);

        const request = conversations.get(msg.conversationId);
        request.onsuccess = () => {
          // Re-check right before the writes: a revocation that landed while
          // this read was in flight must still win.
          if (signal?.aborted) {
            abortTx();
            return;
          }
          const conversation = request.result as StoredConversation | undefined;
          // Chat ports can legitimately use an in-memory temporary id when
          // history saving is disabled. Never turn such an id (or a stale id)
          // into an orphan message. The lookup and the message write share
          // one transaction so a conversation deleted concurrently cannot
          // pass a separate preflight check.
          if (!conversation || conversation.status === 'deleted') {
            finish(false);
            return;
          }

          messages.put(msg);
          conversations.put({ ...normalizeConversation(conversation), updatedAt: Date.now() });
          finish(true);
        };
      },
    );
  } catch (error: unknown) {
    // A guard abort rejects the transaction it aborted; that is the intended
    // guarded refusal, not a storage error. Anything else keeps its old
    // rejection behavior.
    if (signal?.aborted) return false;
    throw error;
  } finally {
    clearGuard();
  }
}

/**
 * Atomically writes the user summary instruction and final assistant summary
 * in a single IndexedDB transaction. Checks AbortSignal and ownership guard
 * to abort the transaction cleanly on supersession or cancellation.
 */
export async function saveSummaryTurn(
  userMsg: ConversationMessage,
  assistantMsg: ConversationMessage,
  options?: { signal?: AbortSignal; owns?: () => boolean },
): Promise<boolean> {
  if (options?.signal?.aborted || (options?.owns && !options.owns())) {
    return false;
  }

  return dbTransaction<boolean>(
    [STORES.conversations, STORES.messages],
    'readwrite',
    (transaction, complete) => {
      let settled = false;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        complete(result);
      };

      const abortTx = () => {
        try {
          transaction.abort();
        } catch {
          // Transaction may already be finished or aborted
        }
        finish(false);
      };

      if (options?.signal?.aborted || (options?.owns && !options.owns())) {
        abortTx();
        return;
      }

      if (options?.signal) {
        options.signal.addEventListener('abort', abortTx, { once: true });
      }

      const messages = transaction.objectStore(STORES.messages);
      const conversations = transaction.objectStore(STORES.conversations);

      const request = conversations.get(userMsg.conversationId);
      request.onsuccess = () => {
        if (options?.signal?.aborted || (options?.owns && !options.owns())) {
          abortTx();
          return;
        }

        const conversation = request.result as StoredConversation | undefined;
        if (!conversation || conversation.status === 'deleted') {
          finish(false);
          return;
        }

        messages.put(userMsg);
        messages.put(assistantMsg);
        conversations.put({ ...normalizeConversation(conversation), updatedAt: Date.now() });
        finish(true);
      };

      request.onerror = () => {
        finish(false);
      };
    },
  );
}

export async function updateMessage(
  id: string,
  patch: Partial<ConversationMessage>,
): Promise<ConversationMessage | null> {
  const m = await dbGet<ConversationMessage>(STORES.messages, id);
  if (!m) return null;
  const updated = { ...m, ...patch };
  await dbPut(STORES.messages, updated);
  return updated;
}

export async function deleteMessagesForConversation(conversationId: string): Promise<void> {
  await dbTransaction(STORES.messages, 'readwrite', (transaction, complete) => {
    deleteMessagesInTransaction(
      transaction.objectStore(STORES.messages),
      conversationId,
      () => complete(undefined),
    );
  });
}

function deleteMessagesInTransaction(
  store: IDBObjectStore,
  conversationId: string,
  complete: () => void,
): void {
  const request = store.index('by_conversationId').openCursor(conversationId);
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) {
      complete();
      return;
    }
    cursor.delete();
    cursor.continue();
  };
}

export async function getConversationStats(): Promise<{
  conversationsCount: number;
  messagesCount: number;
}> {
  const conversationsCount = await dbCount(STORES.conversations);
  const messagesCount = await dbCount(STORES.messages);
  return { conversationsCount, messagesCount };
}

/**
 * Deletes conversations that never got an answer: no messages at all, or only
 * questions whose replies failed. Under the old "create on click" flow these
 * piled up as 「新会话」 rows; a conversation now only becomes real once a turn
 * succeeds. An interrupted reply with some text counts as an answer and is
 * kept. Anything younger than `olderThanMs` is left alone. Returns the ids
 * removed (their messages go with them).
 */
export function deleteUnansweredConversations(olderThanMs: number, now = Date.now()): Promise<string[]> {
  return dbTransaction<string[]>(
    [STORES.conversations, STORES.messages],
    'readwrite',
    (transaction, complete) => {
      const conversations = transaction.objectStore(STORES.conversations);
      const messages = transaction.objectStore(STORES.messages);
      const byConversation = messages.index('by_conversationId');
      const removed: string[] = [];
      const request = conversations.getAll();
      request.onsuccess = () => {
        const candidates = ((request.result as StoredConversation[]) ?? []).filter(
          (c) => c && typeof c.id === 'string' && (c.createdAt ?? 0) < now - olderThanMs,
        );
        let remaining = candidates.length;
        if (remaining === 0) {
          complete(removed);
          return;
        }
        const settle = () => {
          if (--remaining === 0) complete(removed);
        };
        for (const conversation of candidates) {
          const rows = byConversation.getAll(conversation.id);
          rows.onsuccess = () => {
            const answered = ((rows.result as ConversationMessage[]) ?? []).some(
              (m) => m.role === 'assistant' && m.status !== 'failed' && m.content.trim().length > 0,
            );
            if (answered) {
              settle();
              return;
            }
            conversations.delete(conversation.id);
            removed.push(conversation.id);
            deleteMessagesInTransaction(messages, conversation.id, settle);
          };
        }
      };
    },
  );
}

/**
 * Turns a draft into a real conversation after its first successful exchange,
 * optionally naming it in the same write. Returns null when the conversation
 * is gone or was already promoted, so concurrent turns promote it only once.
 */
export function promoteDraftConversation(id: string, title: string | null): Promise<Conversation | null> {
  const nextTitle = title?.trim() ?? '';
  return dbTransaction<Conversation | null>(
    STORES.conversations,
    'readwrite',
    (transaction, complete) => {
      const store = transaction.objectStore(STORES.conversations);
      const request = store.get(id);
      request.onsuccess = () => {
        const conversation = request.result as StoredConversation | undefined;
        if (!conversation || conversation.status === 'deleted' || conversation.draft !== true) {
          complete(null);
          return;
        }
        const { draft: _draft, ...rest } = conversation;
        const promoted: Conversation = normalizeConversation({
          ...rest,
          ...(nextTitle ? { title: nextTitle } : {}),
          updatedAt: Date.now(),
        });
        store.put(promoted);
        complete(promoted);
      };
    },
  );
}

/**
 * Removes drafts nobody finished: a first message that failed and was then
 * left, or a tab closed mid-draft. Drafts touched within `olderThanMs` are
 * kept — their first turn may still be running or about to be retried.
 */
export function deleteStaleDraftConversations(olderThanMs: number, now = Date.now()): Promise<string[]> {
  return dbTransaction<string[]>(
    [STORES.conversations, STORES.messages],
    'readwrite',
    (transaction, complete) => {
      const conversations = transaction.objectStore(STORES.conversations);
      const messages = transaction.objectStore(STORES.messages);
      const removed: string[] = [];
      const request = conversations.getAll();
      request.onsuccess = () => {
        const stale = ((request.result as StoredConversation[]) ?? []).filter(
          (c) => c && c.draft === true && (c.updatedAt ?? 0) < now - olderThanMs,
        );
        let remaining = stale.length;
        if (remaining === 0) {
          complete(removed);
          return;
        }
        for (const conversation of stale) {
          conversations.delete(conversation.id);
          removed.push(conversation.id);
          deleteMessagesInTransaction(messages, conversation.id, () => {
            if (--remaining === 0) complete(removed);
          });
        }
      };
    },
  );
}
