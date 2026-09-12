import {
  dbCount,
  dbGet,
  dbGetAll,
  dbGetByIndex,
  dbPut,
  dbTransaction,
  STORES,
} from '../db';
import type { Conversation, ConversationMessage } from '../messaging';
import { videoKey as makeVideoKey, type VideoRef } from '../transcript';

export async function listConversations(videoKeyFilter?: string): Promise<Conversation[]> {
  let list: Conversation[];
  if (videoKeyFilter) {
    list = await dbGetByIndex<Conversation>(STORES.conversations, 'by_videoKey', videoKeyFilter);
  } else {
    list = await dbGetAll<Conversation>(STORES.conversations);
  }
  return list
    .filter((c) => c.status !== 'deleted')
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getConversation(id: string): Promise<Conversation | null> {
  const c = await dbGet<Conversation>(STORES.conversations, id);
  if (!c || c.status === 'deleted') return null;
  return c;
}

export async function createConversation(data: {
  video?: VideoRef | null;
  title?: string;
  scope?: 'video' | 'global';
}): Promise<Conversation> {
  const now = Date.now();
  const vKey = data.video ? makeVideoKey(data.video.tid, data.video.vid) : null;
  const conversation: Conversation = {
    id: crypto.randomUUID(),
    title: data.title?.trim() || '新会话',
    scope: data.scope ?? (data.video ? 'video' : 'global'),
    video: data.video ?? null,
    videoKey: vKey,
    createdAt: now,
    updatedAt: now,
    status: 'active',
  };
  await dbPut(STORES.conversations, conversation);
  return conversation;
}

export async function updateConversation(
  id: string,
  patch: Partial<Conversation>,
): Promise<Conversation | null> {
  return dbTransaction<Conversation | null>(
    STORES.conversations,
    'readwrite',
    (transaction, complete) => {
      const store = transaction.objectStore(STORES.conversations);
      const request = store.get(id);
      request.onsuccess = () => {
        const conversation = request.result as Conversation | undefined;
        if (!conversation) {
          complete(null);
          return;
        }

        const updated: Conversation = {
          ...conversation,
          ...patch,
          updatedAt: Date.now(),
        };
        store.put(updated);
        complete(updated);
      };
    },
  );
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
        const conversation = request.result as Conversation | undefined;
        if (!conversation || conversation.status === 'deleted' || conversation.title !== '新会话') {
          complete(null);
          return;
        }

        const updated: Conversation = {
          ...conversation,
          title: nextTitle,
          updatedAt: Date.now(),
        };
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

export async function saveMessage(msg: ConversationMessage): Promise<boolean> {
  return dbTransaction<boolean>(
    [STORES.conversations, STORES.messages],
    'readwrite',
    (transaction, complete) => {
      const messages = transaction.objectStore(STORES.messages);
      const conversations = transaction.objectStore(STORES.conversations);

      const request = conversations.get(msg.conversationId);
      request.onsuccess = () => {
        const conversation = request.result as Conversation | undefined;
        // Chat ports can legitimately use an in-memory temporary id when
        // history saving is disabled. Never turn such an id (or a stale id)
        // into an orphan message. The lookup and the message write share one
        // transaction so a conversation deleted concurrently cannot pass a
        // separate preflight check.
        if (!conversation || conversation.status === 'deleted') {
          complete(false);
          return;
        }

        messages.put(msg);
        conversations.put({ ...conversation, updatedAt: Date.now() });
        complete(true);
      };
    },
  );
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

        const conversation = request.result as Conversation | undefined;
        if (!conversation || conversation.status === 'deleted') {
          finish(false);
          return;
        }

        messages.put(userMsg);
        messages.put(assistantMsg);
        conversations.put({ ...conversation, updatedAt: Date.now() });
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
