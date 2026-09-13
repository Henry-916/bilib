import { dbGet, dbGetByIndex, dbTransaction, STORES } from '../db';
import type { Project, ProjectSource, Source } from '../domain';
import type { VideoInfo, VideoRef } from '../transcript';

export type VideoSourceInput = { video: VideoRef; title?: string; url?: string };
type VideoSourceVideoInfo = Pick<VideoInfo, 'tid' | 'vid' | 'title' | 'url'>;
export type AddVideoToProjectInput = VideoSourceInput | VideoSourceVideoInfo | VideoRef;

export type CreateProjectWithVideoInput = {
  name: string;
  description?: string;
  video: VideoRef;
  title: string;
  url: string;
};

export type CreatedProjectWithVideo = { project: Project; source: Source };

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

export function videoSourceCanonicalKey(video: VideoRef): string {
  const vid = video.vid.trim();
  if (!vid) throw new Error('Video id must not be empty');
  return `video:${video.tid}:${vid}`;
}

export function upsertVideoSource(input: VideoSourceInput): Promise<Source>;
export function upsertVideoSource(video: VideoRef, title: string, url: string): Promise<Source>;
export async function upsertVideoSource(input: VideoSourceInput | VideoRef, title?: string, url?: string): Promise<Source> {
  const data = normalizeVideoSourceInput(input, title, url);
  return upsertVideoSourceInTransaction(data);
}

function normalizeVideoSourceInput(
  input: AddVideoToProjectInput,
  title?: string,
  url?: string,
): VideoSourceInput {
  if ('video' in input) return input;
  if ('title' in input || 'url' in input) {
    const videoInfo = input as VideoSourceVideoInfo;
    return {
      video: { tid: videoInfo.tid, vid: videoInfo.vid },
      title: videoInfo.title,
      url: videoInfo.url,
    };
  }
  return { video: input, title, url };
}

function meaningfulText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function isAbsoluteHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateNewSourceMetadata(data: VideoSourceInput): void {
  if (!meaningfulText(data.title)) throw new Error('Source title must not be empty');
  const url = meaningfulText(data.url);
  if (!url) throw new Error('Source URL must not be empty');
  if (!isAbsoluteHttpUrl(url)) throw new Error('Source URL must be an absolute http(s) URL');
}

function sourceForInput(
  existing: Source | undefined,
  data: VideoSourceInput,
  canonicalKey: string,
  now: number,
): Source {
  const incomingTitle = meaningfulText(data.title);
  const incomingUrl = meaningfulText(data.url);
  if (!existing) validateNewSourceMetadata(data);
  if (existing) {
    const titleChanged = incomingTitle !== undefined && incomingTitle !== existing.title;
    const urlChanged = incomingUrl !== undefined && incomingUrl !== existing.url;
    if (!titleChanged && !urlChanged) return existing;
    return {
      ...existing,
      title: incomingTitle ?? existing.title,
      url: incomingUrl ?? existing.url,
      updatedAt: now,
    };
  }
  return {
    id: `source:${canonicalKey}`,
    type: 'video',
    canonicalKey,
    title: incomingTitle ?? '',
    url: incomingUrl ?? '',
    video: data.video,
    createdAt: now,
    updatedAt: now,
  };
}

function upsertVideoSourceInTransaction(data: VideoSourceInput): Promise<Source> {
  const canonicalKey = videoSourceCanonicalKey(data.video);
  const now = Date.now();
  return dbTransaction<Source>(STORES.sources, 'readwrite', (transaction, complete, fail) => {
    const store = transaction.objectStore(STORES.sources);
    const request = store.index('by_canonicalKey').get(canonicalKey);
    request.onsuccess = () => {
      const existing = request.result as Source | undefined;
      const source = sourceForInput(existing, data, canonicalKey, now);
      try {
        if (source !== existing) store.put(source);
        complete(source);
      } catch (error) {
        fail(error);
      }
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to upsert source'));
  });
}

export function getSource(id: string): Promise<Source | null> { return dbGet<Source>(STORES.sources, id); }

/** Resolve the durable Source row for a video identity. */
export async function getSourceByVideo(video: VideoRef): Promise<Source | null> {
  const matches = await dbGetByIndex<Source>(
    STORES.sources,
    'by_canonicalKey',
    videoSourceCanonicalKey(video),
  );
  return matches[0] ?? null;
}

/** Whether a Source is currently attached to at least one Project. */
export async function hasSourceMembership(sourceId: string): Promise<boolean> {
  if (!isUsableMembershipId(sourceId)) return false;
  const memberships = await dbGetByIndex<ProjectSource>(
    STORES.projectSources,
    'by_sourceId',
    sourceId,
  );
  const projects = await Promise.all(
    memberships
      .filter(
        (membership) =>
          isCanonicalMembership(membership),
      )
      .map((membership) => dbGet<Project>(STORES.projects, membership.projectId)),
  );
  return projects.some((project) => project !== null);
}

/**
 * Atomically adds a video to a project. The project existence check, source
 * upsert, and membership dedupe all happen in one transaction. Consequently a
 * missing project or any later constraint/request failure rolls back a newly
 * created source instead of leaving an orphan behind.
 */
export function addVideoToProject(
  projectId: string,
  input: VideoSourceInput | VideoSourceVideoInfo | VideoRef,
): Promise<Source> {
  const data = normalizeVideoSourceInput(input);
  const canonicalKey = videoSourceCanonicalKey(data.video);
  const now = Date.now();
  return dbTransaction<Source>(
    [STORES.projects, STORES.sources, STORES.projectSources],
    'readwrite',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const projectRequest = projects.get(projectId);

      projectRequest.onsuccess = () => {
        if (!projectRequest.result) {
          fail(new Error('Project not found'));
          return;
        }

        const sourceRequest = sources.index('by_canonicalKey').get(canonicalKey);
        sourceRequest.onsuccess = () => {
          const existing = sourceRequest.result as Source | undefined;
          if (!existing && (!meaningfulText(data.title) || !meaningfulText(data.url))) {
            fail(new Error('Source title and URL are required when creating a Source'));
            return;
          }
          const source = sourceForInput(existing, data, canonicalKey, now);
          const membershipId = `${projectId}:${source.id}`;
          const membershipRequest = memberships.get(membershipId);
          membershipRequest.onsuccess = () => {
            try {
              if (source !== existing) sources.put(source);
              if (!membershipRequest.result) {
                const membership: ProjectSource = {
                  id: membershipId,
                  projectId,
                  sourceId: source.id,
                  addedAt: now,
                };
                memberships.put(membership);
              }
              complete(source);
            } catch (error) {
              fail(error);
            }
          };
          membershipRequest.onerror = () =>
            fail(membershipRequest.error ?? new Error('Unable to inspect membership'));
        };
        sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect source'));
      };
      projectRequest.onerror = () => fail(projectRequest.error ?? new Error('Unable to inspect project'));
    },
  );
}

/**
 * Creates a Project and atomically adds its first video Source. All three
 * records are committed by one transaction, so validation, canonical Source
 * reuse, and membership creation cannot leave a partial Project or orphaned
 * Source behind.
 */
export function createProjectWithVideo(
  input: CreateProjectWithVideoInput,
): Promise<CreatedProjectWithVideo> {
  const name = input.name.trim();
  if (!name) throw new Error('Project name must not be empty');
  const canonicalKey = videoSourceCanonicalKey(input.video);
  const now = Date.now();
  const project: Project = {
    id: crypto.randomUUID(),
    name,
    ...(input.description === undefined ? {} : { description: input.description }),
    createdAt: now,
    updatedAt: now,
  };

  return dbTransaction<CreatedProjectWithVideo>(
    [STORES.projects, STORES.sources, STORES.projectSources],
    'readwrite',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const sourceRequest = sources.index('by_canonicalKey').get(canonicalKey);

      sourceRequest.onsuccess = () => {
        const existing = sourceRequest.result as Source | undefined;
        const source = sourceForInput(
          existing,
          { video: input.video, title: input.title, url: input.url },
          canonicalKey,
          now,
        );
        const membership: ProjectSource = {
          id: `${project.id}:${source.id}`,
          projectId: project.id,
          sourceId: source.id,
          addedAt: now,
        };
        try {
          projects.put(project);
          if (source !== existing) sources.put(source);
          memberships.put(membership);
          complete({ project, source });
        } catch (error) {
          fail(error);
        }
      };
      sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect source'));
    },
  );
}

export function addSourceToProject(projectId: string, sourceId: string): Promise<ProjectSource> {
  const membership: ProjectSource = { id: `${projectId}:${sourceId}`, projectId, sourceId, addedAt: Date.now() };
  return dbTransaction<ProjectSource>([STORES.projects, STORES.sources, STORES.projectSources], 'readwrite', (transaction, complete, fail) => {
    const projects = transaction.objectStore(STORES.projects);
    const sources = transaction.objectStore(STORES.sources);
    const memberships = transaction.objectStore(STORES.projectSources);
    const projectRequest = projects.get(projectId);
    const sourceRequest = sources.get(sourceId);
    let projectDone = false; let sourceDone = false;
    let project: Project | undefined; let source: Source | undefined;
    const write = (): void => {
      if (!projectDone || !sourceDone) return;
      if (!project || !source) { fail(new Error('Project or source not found')); return; }
      const existingRequest = memberships.get(membership.id);
      existingRequest.onsuccess = () => {
        const existing = existingRequest.result as ProjectSource | undefined;
        if (existing) complete(existing); else { memberships.put(membership); complete(membership); }
      };
      existingRequest.onerror = () => fail(existingRequest.error ?? new Error('Unable to inspect membership'));
    };
    projectRequest.onsuccess = () => { project = projectRequest.result as Project | undefined; projectDone = true; write(); };
    sourceRequest.onsuccess = () => { source = sourceRequest.result as Source | undefined; sourceDone = true; write(); };
    projectRequest.onerror = () => fail(projectRequest.error); sourceRequest.onerror = () => fail(sourceRequest.error);
  });
}

export function removeSourceFromProject(projectId: string, sourceId: string): Promise<void> {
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
    if (!isUsableMembershipId(sourceId)) {
      complete(undefined);
      return;
    }
    deleteDanglingMembershipsAndCheckEffective(
      projects,
      memberships,
      projectId,
      sourceId,
      (hasEffectiveMembership) => {
        if (hasEffectiveMembership) {
          complete(undefined);
          return;
        }
        sources.delete(sourceId);
        deleteKnowledgeForSourceInTransaction(documents, chunks, sourceId, complete, fail);
      },
      fail,
    );
    },
  );
}

export async function listProjectSources(projectId: string): Promise<Source[]> {
  const memberships = await dbGetByIndex<ProjectSource>(STORES.projectSources, 'by_projectId', projectId);
  const sources = await Promise.all(
    memberships
      .filter(
        (membership) =>
          isCanonicalMembership(membership),
      )
      .map((membership) => getSource(membership.sourceId)),
  );
  return sources.filter((source): source is Source => source !== null);
}

export async function listSourceProjects(sourceId: string): Promise<Project[]> {
  if (!isUsableMembershipId(sourceId)) return [];
  const memberships = await dbGetByIndex<ProjectSource>(STORES.projectSources, 'by_sourceId', sourceId);
  const projects = await Promise.all(
    memberships
      .filter(
        (membership) =>
          isCanonicalMembership(membership),
      )
      .map((membership) => dbGet<Project>(STORES.projects, membership.projectId)),
  );
  return projects.filter((project): project is Project => project !== null);
}

/** Resolves a video to its persisted Source before reading memberships. */
export async function listSourceProjectsByVideo(video: VideoRef): Promise<Project[]> {
  const source = await getSourceByVideo(video);
  return source ? listSourceProjects(source.id) : [];
}

function deleteDanglingMembershipsAndCheckEffective(
  projects: IDBObjectStore,
  memberships: IDBObjectStore,
  removedProjectId: string,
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
      if (membership?.sourceId !== sourceId) {
        cursor.continue();
        return;
      }
      if (!isCanonicalMembership(membership) || membership.projectId === removedProjectId) {
        cursor.delete();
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
