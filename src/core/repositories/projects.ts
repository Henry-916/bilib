import { dbGet, dbGetAll, dbTransaction, STORES } from '../db';
import type { Project } from '../domain';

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
  return dbTransaction(
    [STORES.projects, STORES.projectSources, STORES.sources], 'readwrite',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const memberships = transaction.objectStore(STORES.projectSources);
      const sources = transaction.objectStore(STORES.sources);
      const sourceIds: string[] = [];
      const request = memberships.index('by_projectId').openCursor(id);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          sourceIds.push((cursor.value as { sourceId: string }).sourceId);
          cursor.delete(); cursor.continue(); return;
        }
        projects.delete(id);
        let position = 0;
        const removeOrphans = (): void => {
          const sourceId = sourceIds[position++];
          if (sourceId === undefined) { complete(undefined); return; }
          const count = memberships.index('by_sourceId').count(sourceId);
          count.onsuccess = () => { if (count.result === 0) sources.delete(sourceId); removeOrphans(); };
          count.onerror = () => fail(count.error ?? new Error('Unable to inspect membership'));
        };
        removeOrphans();
      };
      request.onerror = () => fail(request.error ?? new Error('Unable to delete memberships'));
    },
  );
}
