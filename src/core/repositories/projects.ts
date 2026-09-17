import { dbGet, dbGetAll, dbTransaction, STORES } from '../db';
import type { Project } from '../domain';
import {
  deleteProjectMembershipsInTransaction,
  inspectEffectiveSourceMembershipsInTransaction,
  isUsableMembershipId,
} from './memberships';
import { deleteVectorsForSourceInTransaction } from './knowledge-vectors-tx';
import { normalizeConversationProjectIds } from './conversations';

export type ProjectInput = { name: string; description?: string };

function validName(name: string): string {
  const value = name.trim();
  if (!value) throw new Error('Project name must not be empty');
  return value;
}

export async function createProject(input: ProjectInput | string): Promise<Project> {
  const name = typeof input === 'string' ? validName(input) : validName(input.name);
  const description = typeof input === 'string' ? undefined : input.description;
  const now = Date.now();
  const project: Project = {
    id: crypto.randomUUID(), name, createdAt: now, updatedAt: now,
    ...(description === undefined ? {} : { description }),
  };
  await dbTransaction(STORES.projects, 'readwrite', (transaction) => {
    transaction.objectStore(STORES.projects).put(project);
    return project;
  });
  return project;
}

export function getProject(id: string): Promise<Project | null> {
  return dbGet<Project>(STORES.projects, id);
}

export async function listProjects(): Promise<Project[]> {
  const projects = await dbGetAll<Project>(STORES.projects);
  return projects.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function renameProject(id: string, name: string): Promise<Project | null> {
  return updateProject(id, { name });
}

export type ProjectUpdateInput = { name?: string; description?: string | null };

/**
 * Applies a metadata patch to an existing Project. An omitted field is kept;
 * an empty (or null) description clears it. The name, when present, must not
 * be blank.
 */
export function updateProject(id: string, patch: ProjectUpdateInput): Promise<Project | null> {
  const nextName = patch.name === undefined ? undefined : validName(patch.name);
  const hasDescription = Object.prototype.hasOwnProperty.call(patch, 'description');
  const nextDescription =
    typeof patch.description === 'string' ? patch.description.trim() : '';
  return dbTransaction<Project | null>(STORES.projects, 'readwrite', (transaction, complete) => {
    const store = transaction.objectStore(STORES.projects);
    const request = store.get(id);
    request.onsuccess = () => {
      const project = request.result as Project | undefined;
      if (!project) { complete(null); return; }
      const updated: Project = { ...project, updatedAt: Date.now() };
      if (nextName !== undefined) updated.name = nextName;
      if (hasDescription) {
        if (nextDescription) updated.description = nextDescription;
        else delete updated.description;
      }
      store.put(updated);
      complete(updated);
    };
    request.onerror = () => complete(null);
  });
}

export function deleteProject(id: string): Promise<void> {
  if (!isUsableMembershipId(id)) return Promise.resolve();
  return dbTransaction(
    [
      STORES.projects,
      STORES.projectSources,
      STORES.sources,
      STORES.knowledgeDocuments,
      STORES.knowledgeChunks,
      STORES.knowledgeVectors,
      STORES.conversations,
    ],
    'readwrite',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const memberships = transaction.objectStore(STORES.projectSources);
      const sources = transaction.objectStore(STORES.sources);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunks = transaction.objectStore(STORES.knowledgeChunks);
      const vectors = transaction.objectStore(STORES.knowledgeVectors);
      const conversations = transaction.objectStore(STORES.conversations);
      removeProjectFromConversationsInTransaction(conversations, id, () => {
        deleteProjectMembershipsInTransaction(memberships, id, (sourceIds) => {
          projects.delete(id);
          const sourceIdList = sourceIds;
          let position = 0;
          const removeOrphans = (): void => {
            const sourceId = sourceIdList[position++];
            if (sourceId === undefined) { complete(undefined); return; }
            inspectEffectiveSourceMembershipsInTransaction(
              { projects, sources, memberships },
              sourceId,
              { deleteInvalid: true },
              (hasEffectiveMembership) => {
                if (hasEffectiveMembership) {
                  removeOrphans();
                  return;
                }
                sources.delete(sourceId);
                deleteKnowledgeForSourceInTransaction(documents, chunks, vectors, sourceId, removeOrphans, fail);
              },
              fail,
            );
          };
          removeOrphans();
        }, fail);
      }, fail);
    },
  );
}

function removeProjectFromConversationsInTransaction(
  conversations: IDBObjectStore,
  projectId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = conversations.index('by_projectId').openCursor(projectId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete();
        return;
      }

      const conversation = cursor.value as Record<string, unknown>;
      const projectIds = normalizeConversationProjectIds(conversation.projectIds);
      const remainingProjectIds = projectIds.filter((value) => value !== projectId);
      const storedProjectIds = conversation.projectIds;
      const needsRepair = !Array.isArray(storedProjectIds) ||
        storedProjectIds.length !== remainingProjectIds.length ||
        storedProjectIds.some((value, index) => value !== remainingProjectIds[index]);
      if (needsRepair) {
        const updateRequest = cursor.update({
          ...conversation,
          projectIds: remainingProjectIds,
          updatedAt: Date.now(),
        });
        updateRequest.onerror = () =>
          fail(updateRequest.error ?? new Error('Unable to update conversation project scope'));
      }
      cursor.continue();
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () =>
    fail(request.error ?? new Error('Unable to inspect conversations for project deletion'));
}

function deleteKnowledgeForSourceInTransaction(
  documents: IDBObjectStore,
  chunks: IDBObjectStore,
  vectors: IDBObjectStore,
  sourceId: string,
  done: () => void,
  fail: (error: unknown) => void,
): void {
  const complete = (): void => deleteVectorsForSourceInTransaction(vectors, sourceId, done, fail);
  const deleteChunks = chunks.index('by_sourceId').openCursor(sourceId);
  deleteChunks.onsuccess = () => {
    try {
      const cursor = deleteChunks.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }

      const documentIds: string[] = [];
      const collectDocuments = documents.index('by_sourceId').openCursor(sourceId);
      collectDocuments.onsuccess = () => {
        try {
          const cursor = collectDocuments.result;
          if (cursor) {
            const document = cursor.value as { id?: unknown };
            if (isUsableMembershipId(document.id)) documentIds.push(document.id);
            cursor.continue();
            return;
          }
          deleteChunksByDocumentIds(chunks, documentIds, 0, () => {
            deleteDocumentsForSource(documents, sourceId, complete, fail);
          }, fail);
        } catch (error) {
          fail(error);
        }
      };
      collectDocuments.onerror = () =>
        fail(collectDocuments.error ?? new Error('Unable to inspect source knowledge documents'));
    } catch (error) {
      fail(error);
    }
  };
  deleteChunks.onerror = () =>
    fail(deleteChunks.error ?? new Error('Unable to remove source knowledge chunks'));
}

function deleteChunksByDocumentIds(
  chunks: IDBObjectStore,
  documentIds: readonly string[],
  position: number,
  done: () => void,
  fail: (error: unknown) => void,
): void {
  const documentId = documentIds[position];
  if (documentId === undefined) {
    done();
    return;
  }
  const request = chunks.index('by_documentId').openCursor(documentId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }
      deleteChunksByDocumentIds(chunks, documentIds, position + 1, done, fail);
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to remove document knowledge chunks'));
}

function deleteDocumentsForSource(
  documents: IDBObjectStore,
  sourceId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = documents.index('by_sourceId').openCursor(sourceId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }
      complete();
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to remove source knowledge documents'));
}
