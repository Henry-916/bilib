import { dbGet, dbGetByIndex, dbTransaction, STORES } from '../db';
import type { Project, ProjectSource, Source } from '../domain';
import type { VideoInfo, VideoRef } from '../transcript';
import {
  isUsableMembershipId,
  isCanonicalMembership,
  isEffectiveMembership,
  inspectEffectiveSourceMembershipsInTransaction,
} from './memberships';
import { deleteVectorsForSourceInTransaction } from './knowledge-vectors-tx';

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
  return dbTransaction<boolean>(
    [STORES.projects, STORES.sources, STORES.projectSources],
    'readonly',
    (transaction, complete, fail) => {
      inspectEffectiveSourceMembershipsInTransaction(
        {
          projects: transaction.objectStore(STORES.projects),
          sources: transaction.objectStore(STORES.sources),
          memberships: transaction.objectStore(STORES.projectSources),
        },
        sourceId,
        {},
        complete,
        fail,
      );
    },
  );
}

/**
 * Loads and verifies the exact effective membership for (projectId, sourceId) in one transaction.
 * Returns null if the project, source, or valid canonical membership does not exist.
 */
export async function getExactProjectSource(
  projectId: string,
  sourceId: string,
): Promise<{ project: Project; source: Source; membership: ProjectSource } | null> {
  if (!isUsableMembershipId(projectId) || !isUsableMembershipId(sourceId)) return null;
  return dbTransaction<{ project: Project; source: Source; membership: ProjectSource } | null>(
    [STORES.projects, STORES.sources, STORES.projectSources],
    'readonly',
    (transaction, complete, fail) => {
      const projects = transaction.objectStore(STORES.projects);
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);

      const membershipId = `${projectId}:${sourceId}`;
      const membershipReq = memberships.get(membershipId);
      membershipReq.onsuccess = () => {
        const membership = membershipReq.result as unknown;
        if (!isCanonicalMembership(membership)) {
          complete(null);
          return;
        }
        const projectReq = projects.get(projectId);
        projectReq.onsuccess = () => {
          const project = projectReq.result as Project | undefined;
          if (!project) {
            complete(null);
            return;
          }
          const sourceReq = sources.get(sourceId);
          sourceReq.onsuccess = () => {
            const source = sourceReq.result as Source | undefined;
            if (!source) {
              complete(null);
              return;
            }
            complete({ project, source, membership });
          };
          sourceReq.onerror = () => fail(sourceReq.error);
        };
        projectReq.onerror = () => fail(projectReq.error);
      };
      membershipReq.onerror = () => fail(membershipReq.error);
    },
  );
}

/** Whether a Source is an effective member of a specific Project. */
export async function hasExactProjectSourceMembership(
  projectId: string,
  sourceId: string,
): Promise<boolean> {
  const result = await getExactProjectSource(projectId, sourceId);
  return result !== null;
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
  if (!isUsableMembershipId(projectId)) return Promise.reject(new Error('Project id must not be empty'));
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
              const current = membershipRequest.result as ProjectSource | undefined;
              const isRequestedMembership =
                isCanonicalMembership(current) &&
                current.id === membershipId &&
                current.projectId === projectId &&
                current.sourceId === source.id;
              if (!isRequestedMembership) {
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
  if (!isUsableMembershipId(projectId)) return Promise.reject(new Error('Project id must not be empty'));
  if (!isUsableMembershipId(sourceId)) return Promise.reject(new Error('Source id must not be empty'));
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
        const isRequestedMembership =
          isCanonicalMembership(existing) &&
          existing.id === membership.id &&
          existing.projectId === projectId &&
          existing.sourceId === sourceId;
        if (isRequestedMembership) complete(existing);
        else { memberships.put(membership); complete(membership); }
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
      STORES.knowledgeVectors,
    ],
    'readwrite',
    (transaction, complete, fail) => {
    const projects = transaction.objectStore(STORES.projects);
    const memberships = transaction.objectStore(STORES.projectSources);
    const sources = transaction.objectStore(STORES.sources);
    const documents = transaction.objectStore(STORES.knowledgeDocuments);
    const chunks = transaction.objectStore(STORES.knowledgeChunks);
    const vectors = transaction.objectStore(STORES.knowledgeVectors);
    if (!isUsableMembershipId(sourceId)) {
      complete(undefined);
      return;
    }
    // Remove the requested tuple even if a damaged row no longer carries a
    // usable sourceId for the by_sourceId index.
    memberships.delete(`${projectId}:${sourceId}`);
    inspectEffectiveSourceMembershipsInTransaction(
      { projects, sources, memberships },
      sourceId,
      { deleteInvalid: true, removedProjectId: projectId },
      (hasEffectiveMembership) => {
        if (hasEffectiveMembership) {
          complete(undefined);
          return;
        }
        sources.delete(sourceId);
        deleteKnowledgeForSourceInTransaction(documents, chunks, vectors, sourceId, () => complete(undefined), fail);
      },
      fail,
    );
    },
  );
}

export async function listProjectSources(projectId: string): Promise<Source[]> {
  return listEffectiveProjectSources(projectId);
}

export async function listSourceProjects(sourceId: string): Promise<Project[]> {
  if (!isUsableMembershipId(sourceId)) return [];
  return listEffectiveSourceProjects(sourceId);
}

function listEffectiveProjectSources(projectId: string): Promise<Source[]> {
  return listEffectiveRelationships(projectId, 'project') as Promise<Source[]>;
}

function listEffectiveSourceProjects(sourceId: string): Promise<Project[]> {
  return listEffectiveRelationships(sourceId, 'source') as Promise<Project[]>;
}

function listEffectiveRelationships(
  id: string,
  direction: 'project' | 'source',
): Promise<Source[] | Project[]> {
  return dbTransaction<Source[] | Project[]>(
    [STORES.projects, STORES.sources, STORES.projectSources],
    'readonly',
    (transaction, complete, fail) => {
      const projectsRequest = transaction.objectStore(STORES.projects).getAll();
      const sourcesRequest = transaction.objectStore(STORES.sources).getAll();
      const membershipsRequest = transaction
        .objectStore(STORES.projectSources)
        .index(direction === 'project' ? 'by_projectId' : 'by_sourceId')
        .getAll(id);
      let remaining = 3;
      let failed = false;
      let projects: Project[] = [];
      let sources: Source[] = [];
      let memberships: ProjectSource[] = [];

      const finish = (): void => {
        remaining -= 1;
        if (remaining !== 0 || failed) return;
        const projectsById = new Map(projects.map((project) => [project.id, project]));
        const sourcesById = new Map(sources.map((source) => [source.id, source]));
        const effective = memberships.filter((membership) =>
          isEffectiveMembership(membership, sourcesById, projectsById),
        );
        complete(
          direction === 'project'
            ? effective
                .filter((membership) => membership.projectId === id)
                .map((membership) => sourcesById.get(membership.sourceId))
                .filter((source): source is Source => source !== undefined)
            : effective
                .filter((membership) => membership.sourceId === id)
                .map((membership) => projectsById.get(membership.projectId))
                .filter((project): project is Project => project !== undefined),
        );
      };

      projectsRequest.onsuccess = () => { projects = projectsRequest.result as Project[]; finish(); };
      sourcesRequest.onsuccess = () => { sources = sourcesRequest.result as Source[]; finish(); };
      membershipsRequest.onsuccess = () => { memberships = membershipsRequest.result as ProjectSource[]; finish(); };
      projectsRequest.onerror = () => { failed = true; fail(projectsRequest.error ?? new Error('Unable to inspect projects')); };
      sourcesRequest.onerror = () => { failed = true; fail(sourcesRequest.error ?? new Error('Unable to inspect sources')); };
      membershipsRequest.onerror = () => { failed = true; fail(membershipsRequest.error ?? new Error('Unable to inspect memberships')); };
    },
  );
}

/** Resolves a video to its persisted Source before reading memberships. */
export async function listSourceProjectsByVideo(video: VideoRef): Promise<Project[]> {
  const source = await getSourceByVideo(video);
  return source ? listSourceProjects(source.id) : [];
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
