import { dbGet, dbGetAll, dbTransaction, STORES } from '../db';
import type { Project, ProjectSource } from '../domain';

export type ProjectInput = { name: string; description?: string };

function isUsableMembershipId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isCanonicalMembership(membership: ProjectSource | undefined): boolean {
  return Boolean(
    membership &&
      isUsableMembershipId(membership.id) &&
      isUsableMembershipId(membership.projectId) &&
      isUsableMembershipId(membership.sourceId) &&
      membership.id === `${membership.projectId}:${membership.sourceId}`,
  );
}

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
  const nextName = validName(name);
  return dbTransaction<Project | null>(STORES.projects, 'readwrite', (transaction, complete) => {
    const store = transaction.objectStore(STORES.projects);
    const request = store.get(id);
    request.onsuccess = () => {
      const project = request.result as Project | undefined;
      if (!project) { complete(null); return; }
      const updated = { ...project, name: nextName, updatedAt: Date.now() };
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
    ],
    'readwrite',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const memberships = transaction.objectStore(STORES.projectSources);
      const sources = transaction.objectStore(STORES.sources);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunks = transaction.objectStore(STORES.knowledgeChunks);
      const sourceIds = new Set<string>();
      const request = memberships.index('by_projectId').openCursor(id);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          const membership = cursor.value as ProjectSource;
          if (
            isUsableMembershipId(membership?.projectId) &&
            isUsableMembershipId(membership?.sourceId)
          ) {
            sourceIds.add(membership.sourceId);
          }
          cursor.delete();
          cursor.continue();
          return;
        }
        projects.delete(id);
        const sourceIdList = [...sourceIds];
        let position = 0;
        const removeOrphans = (): void => {
          const sourceId = sourceIdList[position++];
          if (sourceId === undefined) { complete(undefined); return; }
          deleteDanglingMembershipsAndCheckEffective(
            projects,
            memberships,
            sourceId,
            (hasEffectiveMembership) => {
              if (hasEffectiveMembership) {
                removeOrphans();
                return;
              }
              sources.delete(sourceId);
              deleteKnowledgeForSourceInTransaction(documents, chunks, sourceId, removeOrphans, fail);
            },
            fail,
          );
        };
        removeOrphans();
      };
      request.onerror = () => fail(request.error ?? new Error('Unable to delete memberships'));
    },
  );
}

function deleteDanglingMembershipsAndCheckEffective(
  projects: IDBObjectStore,
  memberships: IDBObjectStore,
  sourceId: string,
  done: (hasEffectiveMembership: boolean) => void,
  fail: (error: unknown) => void,
): void {
  if (!isUsableMembershipId(sourceId)) {
    done(false);
    return;
  }
  let hasEffectiveMembership = false;
  const request = memberships.openCursor();
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        done(hasEffectiveMembership);
        return;
      }
      const membership = cursor.value as ProjectSource;
      if (!isCanonicalMembership(membership)) {
        cursor.delete();
        cursor.continue();
        return;
      }
      if (membership.sourceId !== sourceId) {
        cursor.continue();
        return;
      }
      const projectRequest = projects.get(membership.projectId);
      projectRequest.onsuccess = () => {
        try {
          if (projectRequest.result) hasEffectiveMembership = true;
          else cursor.delete();
          cursor.continue();
        } catch (error) {
          fail(error);
        }
      };
      projectRequest.onerror = () => fail(projectRequest.error ?? new Error('Unable to inspect project membership'));
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect source membership'));
}

function deleteKnowledgeForSourceInTransaction(
  documents: IDBObjectStore,
  chunks: IDBObjectStore,
  sourceId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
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
