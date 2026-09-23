import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dbClear, dbDelete, dbGet, dbPut, STORES } from '../db';
import type { VideoInfo } from '../transcript';
import type { ConversationMessage } from '../messaging';
import {
  createConversation,
  getConversation,
  listMessages,
  saveMessage,
} from './conversations';
import { searchKnowledge } from './knowledge';
import { createProject, deleteProject, getProject, listProjects, renameProject, updateProject } from './projects';
import {
  addSourceToProject,
  addVideoToProject,
  createProjectWithVideo,
  getSource,
  hasSourceMembership,
  listProjectSources,
  listSourceProjects,
  listSourceProjectsByVideo,
  removeSourceFromProject,
  upsertVideoSource,
} from './sources';

describe('Project and Source repositories', () => {
  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
  });

  it('supports project CRUD and durable reopen reads', async () => {
    const project = await createProject({ name: '  Rust course  ', description: 'study' });
    expect(project.name).toBe('Rust course');
    expect(await getProject(project.id)).toEqual(project);
    expect((await renameProject(project.id, 'Updated'))?.name).toBe('Updated');
    expect((await listProjects()).map((item) => item.id)).toContain(project.id);
    await deleteProject(project.id);
    expect(await getProject(project.id)).toBeNull();
  });

  it('patches project name and description independently and clears an empty description', async () => {
    const project = await createProject({ name: 'Course', description: 'old' });
    const described = await updateProject(project.id, { description: '  new description  ' });
    expect(described).toMatchObject({ name: 'Course', description: 'new description' });
    const renamed = await updateProject(project.id, { name: ' Renamed ' });
    expect(renamed).toMatchObject({ name: 'Renamed', description: 'new description' });
    const cleared = await updateProject(project.id, { name: 'Renamed', description: '' });
    expect(cleared && 'description' in cleared).toBe(false);
    expect(await getProject(project.id)).toEqual(cleared);
    expect(await updateProject('missing', { name: 'x' })).toBeNull();
    expect(() => updateProject(project.id, { name: '   ' })).toThrow('Project name must not be empty');
    expect((await getProject(project.id))?.name).toBe('Renamed');
  });

  it('deduplicates membership and shares one source across projects', async () => {
    const first = await createProject('First');
    const second = await createProject('Second');
    const source = await upsertVideoSource({ video: { tid: 'youtube', vid: 'abc' }, title: 'Video', url: 'https://example.test/abc' });
    const firstMembership = await addSourceToProject(first.id, source.id);
    expect(await addSourceToProject(first.id, source.id)).toEqual(firstMembership);
    await addSourceToProject(second.id, source.id);
    expect(await listProjectSources(first.id)).toEqual([source]);
    expect((await listSourceProjects(source.id)).map((project) => project.id)).toEqual(expect.arrayContaining([first.id, second.id]));
    expect((await dbGetAllMemberships()).length).toBe(2);
  });

  it('repairs an invalid canonical membership when adding a video to a project', async () => {
    const project = await createProject('Repair video membership');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'repair-video-membership' },
      title: 'Repair video membership',
      url: 'https://example.test/repair-video-membership',
    });
    const membershipId = `${project.id}:${source.id}`;
    await dbPut(STORES.projectSources, {
      id: membershipId,
      projectId: project.id,
      sourceId: source.id,
      addedAt: Number.NaN,
    });

    const repairedSource = await addVideoToProject(project.id, source.video!);
    const repairedMembership = await dbGet(STORES.projectSources, membershipId);

    expect(repairedSource).toEqual(source);
    expect(repairedMembership).toEqual({
      id: membershipId,
      projectId: project.id,
      sourceId: source.id,
      addedAt: expect.any(Number),
    });
    expect(Number.isFinite((repairedMembership as { addedAt: number }).addedAt)).toBe(true);
    expect(await hasSourceMembership(source.id)).toBe(true);
    expect(await addVideoToProject(project.id, source.video!)).toEqual(repairedSource);
  });

  it('repairs an invalid canonical membership when adding a source to a project', async () => {
    const project = await createProject('Repair source membership');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'repair-source-membership' },
      title: 'Repair source membership',
      url: 'https://example.test/repair-source-membership',
    });
    const membershipId = `${project.id}:${source.id}`;
    await dbPut(STORES.projectSources, {
      id: membershipId,
      projectId: project.id,
      sourceId: source.id,
      addedAt: Number.POSITIVE_INFINITY,
    });

    const repairedMembership = await addSourceToProject(project.id, source.id);

    expect(repairedMembership).toEqual({
      id: membershipId,
      projectId: project.id,
      sourceId: source.id,
      addedAt: expect.any(Number),
    });
    expect(Number.isFinite(repairedMembership.addedAt)).toBe(true);
    expect(await dbGet(STORES.projectSources, membershipId)).toEqual(repairedMembership);
    expect(await hasSourceMembership(source.id)).toBe(true);
    expect(await addSourceToProject(project.id, source.id)).toEqual(repairedMembership);
  });

  it('atomically deduplicates one canonical source across two projects', async () => {
    const firstResult = await createProjectWithVideo({
      name: 'Atomic First',
      video: { tid: 'youtube', vid: 'same-video' },
      title: 'Same video',
      url: 'https://example.test/same-video',
    });
    const first = firstResult.project;
    const second = await createProject('Atomic Second');
    const video = { tid: 'youtube' as const, vid: 'same-video' };

    const firstSource = firstResult.source;
    const secondSource = await addVideoToProject(second.id, video);

    expect(secondSource.id).toBe(firstSource.id);
    expect(secondSource.canonicalKey).toBe('video:youtube:same-video');
    expect(await dbGetAllRecords(STORES.sources)).toHaveLength(1);
    expect(await dbGetAllRecords(STORES.projectSources)).toHaveLength(2);
    const stableSource = {
      id: firstSource.id,
      type: firstSource.type,
      canonicalKey: firstSource.canonicalKey,
      title: firstSource.title,
      url: firstSource.url,
      video: firstSource.video,
      createdAt: firstSource.createdAt,
    };
    expect(await listProjectSources(first.id)).toEqual([expect.objectContaining(stableSource)]);
    expect(await listProjectSources(second.id)).toEqual([expect.objectContaining(stableSource)]);
  });

  it('atomically creates a Project, Source, and membership', async () => {
    const result = await createProjectWithVideo({
      name: '  Atomic project  ',
      description: 'first video',
      video: { tid: 'bilibili', vid: 'atomic-video' },
      title: 'VideoInfo title',
      url: 'https://example.test/atomic-video',
    });

    expect(result.project.name).toBe('Atomic project');
    expect(result.source.title).toBe('VideoInfo title');
    expect(result.source.url).toBe('https://example.test/atomic-video');
    expect(await getProject(result.project.id)).toEqual(result.project);
    expect(await getSource(result.source.id)).toEqual(result.source);
    expect(await listProjectSources(result.project.id)).toEqual([result.source]);
    expect(await dbGetAllRecords(STORES.sources)).toHaveLength(1);
    expect(await dbGetAllRecords(STORES.projectSources)).toHaveLength(1);
  });

  it('preserves title, url, and video identity from a plain VideoInfo payload', async () => {
    const project = await createProject('VideoInfo input');
    const videoInfo: VideoInfo = {
      tid: 'youtube',
      vid: 'video-info-input',
      title: 'VideoInfo title',
      url: 'https://example.test/video-info-input',
      durationMs: 12_000,
    };

    const source = await addVideoToProject(project.id, videoInfo);

    expect(source.title).toBe(videoInfo.title);
    expect(source.url).toBe(videoInfo.url);
    expect(source.video).toEqual({ tid: videoInfo.tid, vid: videoInfo.vid });
  });

  it('validates before writing and leaves no records on a failing path', async () => {
    expect(() =>
      createProjectWithVideo({
        name: '   ',
        video: { tid: 'youtube', vid: 'will-not-write' },
        title: 'No source',
        url: 'https://example.test/no-source',
      }),
    ).toThrow('Project name must not be empty');
    expect(await dbGetAllRecords(STORES.projects)).toEqual([]);
    expect(await dbGetAllRecords(STORES.sources)).toEqual([]);
    expect(await dbGetAllRecords(STORES.projectSources)).toEqual([]);

    expect(() =>
      createProjectWithVideo({
        name: 'Still no records',
        video: { tid: 'youtube', vid: '   ' },
        title: 'No source',
        url: 'https://example.test/no-source',
      }),
    ).toThrow('Video id must not be empty');
    expect(await dbGetAllRecords(STORES.projects)).toEqual([]);
    expect(await dbGetAllRecords(STORES.sources)).toEqual([]);
    expect(await dbGetAllRecords(STORES.projectSources)).toEqual([]);
  });

  it('rejects empty video ids and removes only orphan sources', async () => {
    await expect(upsertVideoSource({ video: { tid: 'youtube', vid: ' ' }, title: '', url: '' })).rejects.toThrow('empty');
    const first = await createProject('First');
    const second = await createProject('Second');
    const source = await upsertVideoSource({ video: { tid: 'bilibili', vid: 'v1' }, title: 'V1', url: 'https://example.test/v1' });
    await addSourceToProject(first.id, source.id);
    await addSourceToProject(second.id, source.id);
    await dbPut(STORES.transcripts, { id: 'transcript', videoKey: 'bilibili:v1', intact: true });
    await deleteProject(first.id);
    expect(await getProject(first.id)).toBeNull();
    expect(await dbGet(STORES.sources, source.id)).not.toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript')).toEqual({ id: 'transcript', videoKey: 'bilibili:v1', intact: true });
    await removeSourceFromProject(second.id, source.id);
    expect(await dbGet(STORES.sources, source.id)).toBeNull();
  });

  it('keeps shared Source knowledge until the final membership is removed', async () => {
    const first = await createProject('Knowledge one');
    const second = await createProject('Knowledge two');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'knowledge-shared' },
      title: 'Shared knowledge',
      url: 'https://example.test/knowledge-shared',
    });
    await addSourceToProject(first.id, source.id);
    await addSourceToProject(second.id, source.id);
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_shared',
      sourceId: source.id,
      videoKey: 'youtube:knowledge-shared',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'chunk_shared',
      documentId: 'doc_shared',
      sourceId: source.id,
      videoKey: 'youtube:knowledge-shared',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'shared content',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    await removeSourceFromProject(first.id, source.id);
    expect(await dbGet(STORES.sources, source.id)).toEqual(source);
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_shared')).not.toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_shared')).not.toBeNull();

    await removeSourceFromProject(second.id, source.id);
    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_shared')).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_shared')).toBeNull();
  });

  it('retains Source knowledge when removing a Project A membership while legacy membership remains', async () => {
    const projectA = await createProject('Project A remove source');
    const legacyProjectId = 'system:legacy-knowledge';
    await dbPut(STORES.projects, {
      id: legacyProjectId,
      name: 'Legacy knowledge',
      createdAt: 1,
      updatedAt: 1,
    });
    const source = await addVideoToProject(projectA.id, {
      video: { tid: 'youtube', vid: 'm1-remove-source' },
      title: 'M1 remove source',
      url: 'https://example.test/m1-remove-source',
    });
    await addSourceToProject(legacyProjectId, source.id);
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_m1_remove_source',
      sourceId: source.id,
      videoKey: 'youtube:m1-remove-source',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'chunk_m1_remove_source',
      documentId: 'doc_m1_remove_source',
      sourceId: source.id,
      videoKey: 'youtube:m1-remove-source',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'M1 remove source content',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.transcripts, {
      id: 'transcript_m1_remove_source',
      videoKey: 'youtube:m1-remove-source',
      intact: true,
    });

    await removeSourceFromProject(projectA.id, source.id);

    expect(await listSourceProjects(source.id)).toEqual([expect.objectContaining({ id: legacyProjectId })]);
    expect(await dbGet(STORES.projectSources, `${legacyProjectId}:${source.id}`)).toEqual(
      expect.objectContaining({ projectId: legacyProjectId, sourceId: source.id }),
    );
    expect(await dbGet(STORES.sources, source.id)).toEqual(source);
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_m1_remove_source')).not.toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_m1_remove_source')).not.toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript_m1_remove_source')).toEqual({
      id: 'transcript_m1_remove_source',
      videoKey: 'youtube:m1-remove-source',
      intact: true,
    });

    await removeSourceFromProject(legacyProjectId, source.id);

    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_m1_remove_source')).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_m1_remove_source')).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript_m1_remove_source')).toEqual({
      id: 'transcript_m1_remove_source',
      videoKey: 'youtube:m1-remove-source',
      intact: true,
    });
  });

  it('retains Source knowledge when deleting Project A while legacy membership remains', async () => {
    const projectA = await createProject('Project A delete');
    const legacyProjectId = 'system:legacy-knowledge';
    await dbPut(STORES.projects, {
      id: legacyProjectId,
      name: 'Legacy knowledge',
      createdAt: 1,
      updatedAt: 1,
    });
    const source = await addVideoToProject(projectA.id, {
      video: { tid: 'youtube', vid: 'm1-delete-project' },
      title: 'M1 delete project',
      url: 'https://example.test/m1-delete-project',
    });
    await addSourceToProject(legacyProjectId, source.id);
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_m1_delete_project',
      sourceId: source.id,
      videoKey: 'youtube:m1-delete-project',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'chunk_m1_delete_project',
      documentId: 'doc_m1_delete_project',
      sourceId: source.id,
      videoKey: 'youtube:m1-delete-project',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'M1 delete project content',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.transcripts, {
      id: 'transcript_m1_delete_project',
      videoKey: 'youtube:m1-delete-project',
      intact: true,
    });

    await deleteProject(projectA.id);

    expect(await getProject(projectA.id)).toBeNull();
    expect(await listSourceProjects(source.id)).toEqual([expect.objectContaining({ id: legacyProjectId })]);
    expect(await dbGet(STORES.projectSources, `${legacyProjectId}:${source.id}`)).toEqual(
      expect.objectContaining({ projectId: legacyProjectId, sourceId: source.id }),
    );
    expect(await dbGet(STORES.sources, source.id)).toEqual(source);
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_m1_delete_project')).not.toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_m1_delete_project')).not.toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript_m1_delete_project')).toEqual({
      id: 'transcript_m1_delete_project',
      videoKey: 'youtube:m1-delete-project',
      intact: true,
    });

    await removeSourceFromProject(legacyProjectId, source.id);

    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_m1_delete_project')).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_m1_delete_project')).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript_m1_delete_project')).toEqual({
      id: 'transcript_m1_delete_project',
      videoKey: 'youtube:m1-delete-project',
      intact: true,
    });
  });

  it('treats a source with only dangling membership as unattached and GCs it on removal', async () => {
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'only-dangling' },
      title: 'Only dangling',
      url: 'https://example.test/only-dangling',
    });
    await dbPut(STORES.projectSources, {
      id: 'missing-project:only-dangling',
      projectId: 'missing-project',
      sourceId: source.id,
      addedAt: Date.now(),
    });
    await dbPut(STORES.transcripts, {
      id: 'transcript-only-dangling',
      videoKey: 'youtube:only-dangling',
      intact: true,
    });

    expect(await hasSourceMembership(source.id)).toBe(false);
    await removeSourceFromProject('missing-project', source.id);

    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.projectSources, 'missing-project:only-dangling')).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript-only-dangling')).toEqual({
      id: 'transcript-only-dangling',
      videoKey: 'youtube:only-dangling',
      intact: true,
    });
  });

  it('does not let a noncanonical tuple membership retain a Source', async () => {
    const project = await createProject('Noncanonical membership');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'noncanonical-membership' },
      title: 'Noncanonical membership',
      url: 'https://example.test/noncanonical-membership',
    });
    await dbPut(STORES.projectSources, {
      id: 'arbitrary-membership-id',
      projectId: project.id,
      sourceId: source.id,
      addedAt: Date.now(),
    });

    expect(await hasSourceMembership(source.id)).toBe(false);
    await removeSourceFromProject(project.id, source.id);

    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.projectSources, 'arbitrary-membership-id')).toBeNull();
  });

  it('deletes noncanonical memberships and their orphan Source during project deletion', async () => {
    const project = await createProject('Noncanonical delete');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'noncanonical-delete' },
      title: 'Noncanonical delete',
      url: 'https://example.test/noncanonical-delete',
    });
    await dbPut(STORES.projectSources, {
      id: 'unexpected-membership-id',
      projectId: project.id,
      sourceId: source.id,
      addedAt: Date.now(),
    });

    expect(await hasSourceMembership(source.id)).toBe(false);
    await deleteProject(project.id);

    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.projectSources, 'unexpected-membership-id')).toBeNull();
  });

  it('cleans dangling memberships during project deletion without removing a legitimate shared source', async () => {
    const deletedProject = await createProject('Deleted project');
    const retainedProject = await createProject('Retained project');
    const source = await addVideoToProject(deletedProject.id, {
      video: { tid: 'youtube', vid: 'dangling-with-legitimate' },
      title: 'Shared source',
      url: 'https://example.test/dangling-with-legitimate',
    });
    await addSourceToProject(retainedProject.id, source.id);
    await dbPut(STORES.projectSources, {
      id: 'deleted-project-row',
      projectId: 'deleted-project-row-target',
      sourceId: source.id,
      addedAt: Date.now(),
    });
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_shared-dangling',
      sourceId: source.id,
      videoKey: 'youtube:dangling-with-legitimate',
      title: source.title,
      cuesCount: 0,
      chunksCount: 0,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });

    await deleteProject(deletedProject.id);

    expect(await dbGet(STORES.sources, source.id)).toEqual(source);
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_shared-dangling')).not.toBeNull();
    expect(await dbGet(STORES.projectSources, 'deleted-project-row')).toBeNull();
    expect(await hasSourceMembership(source.id)).toBe(true);
  });

  it('cleans invalid membership IDs without blocking orphan Knowledge GC or valid members', async () => {
    const deletedProject = await createProject('Invalid membership owner');
    const retainedProject = await createProject('Valid member');
    const orphanSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'invalid-membership-orphan' },
      title: 'Invalid membership orphan',
      url: 'https://example.test/invalid-membership-orphan',
    });
    const sharedSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'invalid-membership-shared' },
      title: 'Invalid membership shared',
      url: 'https://example.test/invalid-membership-shared',
    });
    await addSourceToProject(deletedProject.id, orphanSource.id);
    await addSourceToProject(deletedProject.id, sharedSource.id);
    await addSourceToProject(retainedProject.id, sharedSource.id);
    await dbPut(STORES.projectSources, {
      id: 'invalid-project-id-membership',
      projectId: '  ',
      sourceId: orphanSource.id,
      addedAt: Date.now(),
    });
    await dbPut(STORES.projectSources, {
      id: 'invalid-source-id-membership',
      projectId: deletedProject.id,
      sourceId: '  ',
      addedAt: Date.now(),
    });
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_invalid_membership_orphan',
      sourceId: orphanSource.id,
      videoKey: 'youtube:invalid-membership-orphan',
      title: orphanSource.title,
      cuesCount: 0,
      chunksCount: 0,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });

    await expect(removeSourceFromProject(deletedProject.id, sharedSource.id)).resolves.toBeUndefined();
    expect(await hasSourceMembership(sharedSource.id)).toBe(true);
    await deleteProject(deletedProject.id);

    expect(await dbGet(STORES.sources, orphanSource.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_invalid_membership_orphan')).toBeNull();
    expect(await dbGet(STORES.sources, sharedSource.id)).toEqual(sharedSource);
    expect(await dbGet(STORES.projectSources, 'invalid-project-id-membership')).toBeNull();
    expect(await dbGet(STORES.projectSources, 'invalid-source-id-membership')).toBeNull();
    expect(await hasSourceMembership(sharedSource.id)).toBe(true);
  });

  it('returns false for a source whose only membership has an invalid project ID', async () => {
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'invalid-only-membership' },
      title: 'Invalid only membership',
      url: 'https://example.test/invalid-only-membership',
    });
    await dbPut(STORES.projectSources, {
      id: 'invalid-only-membership',
      projectId: ' ',
      sourceId: source.id,
      addedAt: Date.now(),
    });

    await expect(hasSourceMembership(source.id)).resolves.toBe(false);
    await expect(removeSourceFromProject('missing-project', source.id)).resolves.toBeUndefined();
    expect(await dbGet(STORES.sources, source.id)).toBeNull();
  });

  it('omits ineffective relationships from Source and Project listing APIs', async () => {
    const project = await createProject('Listing effective project');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'listing-effective' },
      title: 'Listing effective source',
      url: 'https://example.test/listing-effective',
    });
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${source.id}`,
      projectId: project.id,
      sourceId: source.id,
      addedAt: Number.NaN,
    });
    expect(await listProjectSources(project.id)).toEqual([]);
    expect(await listSourceProjects(source.id)).toEqual([]);

    const missingProjectSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'listing-missing-project' },
      title: 'Listing missing project source',
      url: 'https://example.test/listing-missing-project',
    });
    await dbPut(STORES.projectSources, {
      id: `missing-project:${missingProjectSource.id}`,
      projectId: 'missing-project',
      sourceId: missingProjectSource.id,
      addedAt: 1,
    });
    expect(await listSourceProjects(missingProjectSource.id)).toEqual([]);

    const missingSourceId = 'source:listing-missing-source';
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${missingSourceId}`,
      projectId: project.id,
      sourceId: missingSourceId,
      addedAt: 1,
    });
    expect(await listProjectSources(project.id)).toEqual([]);
  });

  it('deleteProject performs final-membership Knowledge GC while preserving transcripts', async () => {
    const project = await createProject('Delete project GC');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'delete-project-knowledge' },
      title: 'Delete project source',
      url: 'https://example.test/delete-project-knowledge',
    });
    await dbPut(STORES.transcripts, {
      id: 'transcript-delete-project',
      videoKey: 'bilibili:delete-project-knowledge',
      intact: true,
    });
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_delete_project',
      sourceId: source.id,
      videoKey: 'bilibili:delete-project-knowledge',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'chunk_delete_project',
      documentId: 'doc_delete_project',
      sourceId: source.id,
      videoKey: 'bilibili:delete-project-knowledge',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'delete project content',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    await deleteProject(project.id);
    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_delete_project')).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_delete_project')).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript-delete-project')).toEqual({
      id: 'transcript-delete-project',
      videoKey: 'bilibili:delete-project-knowledge',
      intact: true,
    });
  });

  it('removes deleted project scope from conversations while retaining conversations and messages', async () => {
    const projectA = await createProject('Conversation project A');
    const projectB = await createProject('Conversation project B');
    const conversationA = await createConversation({ title: 'Only A', projectIds: [projectA.id] });
    const conversationAB = await createConversation({ title: 'Only B', projectIds: [projectB.id] });

    const messages: ConversationMessage[] = [
      {
        id: 'conversation-project-a-message',
        conversationId: conversationA.id,
        turnId: 'conversation-project-a-turn',
        role: 'user',
        content: 'Keep this message',
        status: 'complete',
        createdAt: 1,
      },
      {
        id: 'conversation-project-ab-message',
        conversationId: conversationAB.id,
        turnId: 'conversation-project-ab-turn',
        role: 'assistant',
        content: 'Keep this shared message',
        status: 'complete',
        createdAt: 2,
      },
    ];
    for (const message of messages) await saveMessage(message);

    await deleteProject(projectA.id);

    expect((await getConversation(conversationA.id))?.projectIds).toEqual([]);
    expect((await getConversation(conversationAB.id))?.projectIds).toEqual([projectB.id]);
    expect(await listMessages(conversationA.id)).toEqual([messages[0]]);
    expect(await listMessages(conversationAB.id)).toEqual([messages[1]]);

    await deleteProject(projectB.id);
    expect((await getConversation(conversationAB.id))?.projectIds).toEqual([]);

    await expect(deleteProject(projectB.id)).resolves.toBeUndefined();
    await expect(deleteProject('absent-conversation-project')).resolves.toBeUndefined();
    expect((await getConversation(conversationA.id))?.projectIds).toEqual([]);
    expect((await getConversation(conversationAB.id))?.projectIds).toEqual([]);
    expect(await listMessages(conversationA.id)).toEqual([messages[0]]);
    expect(await listMessages(conversationAB.id)).toEqual([messages[1]]);
  });

  it('executes continuous P8 project-deletion lifecycle: preserves shared Source/Knowledge and normalizes conversation scope on partial delete, then performs GC and fails closed on final delete', async () => {
    // 1. Two Projects share a Source and source-owned Knowledge, while a third surviving Project owns a distinct Source/Knowledge
    const projectA = await createProject('P8 Project A');
    const projectB = await createProject('P8 Project B');
    const source = await addVideoToProject(projectA.id, {
      video: { tid: 'bilibili', vid: 'p8-shared-vid' },
      title: 'P8 Shared Title',
      url: 'https://example.test/p8-shared-vid',
    });
    await addSourceToProject(projectB.id, source.id);

    const docId = 'doc_p8_shared';
    const chunkId = 'chunk_p8_shared';
    const transcriptId = 'transcript_p8_shared';

    await dbPut(STORES.knowledgeDocuments, {
      id: docId,
      sourceId: source.id,
      videoKey: 'bilibili:p8-shared-vid',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1000,
      updatedAt: 1000,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: chunkId,
      documentId: docId,
      sourceId: source.id,
      videoKey: 'bilibili:p8-shared-vid',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'shared knowledge content for p8 lifecycle',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.transcripts, {
      id: transcriptId,
      videoKey: 'bilibili:p8-shared-vid',
      intact: true,
    });

    // Third surviving project with distinct Source and Knowledge record
    const survivingProject = await createProject('P8 Surviving Project');
    const survivingSource = await addVideoToProject(survivingProject.id, {
      video: { tid: 'youtube', vid: 'p8-surviving-vid' },
      title: 'P8 Surviving Title',
      url: 'https://example.test/p8-surviving-vid',
    });
    const docIdSurviving = 'doc_p8_surviving';
    const chunkIdSurviving = 'chunk_p8_surviving';

    await dbPut(STORES.knowledgeDocuments, {
      id: docIdSurviving,
      sourceId: survivingSource.id,
      videoKey: 'youtube:p8-surviving-vid',
      title: survivingSource.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1000,
      updatedAt: 1000,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: chunkIdSurviving,
      documentId: docIdSurviving,
      sourceId: survivingSource.id,
      videoKey: 'youtube:p8-surviving-vid',
      videoTitle: survivingSource.title,
      chunkIndex: 0,
      content: 'surviving distinct knowledge content for p8 lifecycle',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    // 2. One Conversation per Project (a conversation belongs to at most one):
    //    the one in Project B survives Project A's deletion.
    const conversationInA = await createConversation({
      title: 'P8 Project A Conversation',
      projectIds: [projectA.id],
    });
    const conversation = await createConversation({
      title: 'P8 Shared Scope Conversation',
      projectIds: [projectB.id],
    });
    expect(conversation.projectIds).toEqual([projectB.id]);

    const initialMessage: ConversationMessage = {
      id: 'msg_p8_1',
      conversationId: conversation.id,
      turnId: 'turn_p8_1',
      role: 'user',
      content: 'Initial question across both projects',
      status: 'complete',
      createdAt: 1000,
    };
    await saveMessage(initialMessage);

    // Verify initial state: both projects share source and knowledge, scope grants access
    expect((await listSourceProjects(source.id)).map((p) => p.id)).toEqual(
      expect.arrayContaining([projectA.id, projectB.id]),
    );
    expect(await hasSourceMembership(source.id)).toBe(true);
    expect(await listProjectSources(projectA.id)).toEqual([expect.objectContaining({ id: source.id })]);
    expect(await listProjectSources(projectB.id)).toEqual([expect.objectContaining({ id: source.id })]);
    const initialHits = await searchKnowledge('shared', { projectIds: [projectA.id, projectB.id] });
    expect(initialHits).toHaveLength(1);
    expect(initialHits[0]?.chunk.id).toBe(chunkId);
    expect(initialHits[0]?.projectIds).toEqual(expect.arrayContaining([projectA.id, projectB.id]));

    // 3. Deleting one Project removes only its membership, preserves shared Source/Knowledge
    //    because the second membership remains, and durable conversation scope is normalized/usable
    await deleteProject(projectA.id);

    expect(await getProject(projectA.id)).toBeNull();
    expect(await getProject(projectB.id)).toEqual(projectB);
    expect(await dbGet(STORES.projectSources, `${projectA.id}:${source.id}`)).toBeNull();
    expect(await dbGet(STORES.projectSources, `${projectB.id}:${source.id}`)).not.toBeNull();
    expect((await listSourceProjects(source.id)).map((p) => p.id)).toEqual([projectB.id]);
    expect(await listProjectSources(projectA.id)).toEqual([]);
    expect(await listProjectSources(projectB.id)).toEqual([expect.objectContaining({ id: source.id })]);
    expect(await hasSourceMembership(source.id)).toBe(true);

    // Preserved shared Source and Knowledge:
    expect(await getSource(source.id)).toEqual(source);
    expect(await dbGet(STORES.sources, source.id)).not.toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, docId)).not.toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, chunkId)).not.toBeNull();
    expect(await dbGet(STORES.transcripts, transcriptId)).not.toBeNull();
    expect(await getProject(survivingProject.id)).toEqual(survivingProject);
    expect(await getSource(survivingSource.id)).toEqual(survivingSource);

    // The deleted Project's conversation loses its scope; the surviving one keeps it and stays usable:
    expect((await getConversation(conversationInA.id))?.projectIds).toEqual([]);
    const convAfterFirst = await getConversation(conversation.id);
    expect(convAfterFirst?.projectIds).toEqual([projectB.id]);
    const hitsAfterFirst = await searchKnowledge('shared', { projectIds: convAfterFirst!.projectIds });
    expect(hitsAfterFirst).toHaveLength(1);
    expect(hitsAfterFirst[0]?.chunk.id).toBe(chunkId);
    expect(hitsAfterFirst[0]?.projectIds).toEqual([projectB.id]);

    const messageAfterFirst: ConversationMessage = {
      id: 'msg_p8_2',
      conversationId: conversation.id,
      turnId: 'turn_p8_2',
      role: 'assistant',
      content: 'Continuation after Project A deleted',
      status: 'complete',
      createdAt: 2000,
    };
    await saveMessage(messageAfterFirst);
    expect(await listMessages(conversation.id)).toEqual([initialMessage, messageAfterFirst]);

    // 4. Deleting final Project membership performs appropriate Source/Knowledge GC
    //    and scope behavior fails closed/does not resurrect deleted access
    await deleteProject(projectB.id);

    expect(await getProject(projectB.id)).toBeNull();
    expect(await dbGet(STORES.projectSources, `${projectB.id}:${source.id}`)).toBeNull();
    expect(await listSourceProjects(source.id)).toEqual([]);
    expect(await listProjectSources(projectB.id)).toEqual([]);
    expect(await hasSourceMembership(source.id)).toBe(false);

    // Garbage collection of orphan Source and Knowledge:
    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, docId)).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, chunkId)).toBeNull();

    // Transcripts are video-keyed and preserved across project/source deletion:
    expect(await dbGet(STORES.transcripts, transcriptId)).toEqual({
      id: transcriptId,
      videoKey: 'bilibili:p8-shared-vid',
      intact: true,
    });

    // Surviving third project and its distinct Source/Knowledge remain intact in persistence:
    expect(await getProject(survivingProject.id)).toEqual(survivingProject);
    expect(await getSource(survivingSource.id)).toEqual(survivingSource);
    expect(await dbGet(STORES.sources, survivingSource.id)).not.toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, docIdSurviving)).not.toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, chunkIdSurviving)).not.toBeNull();

    // Conversation scope fails closed and does not resurrect deleted access:
    const convAfterFinal = await getConversation(conversation.id);
    expect(convAfterFinal?.projectIds).toEqual([]);
    const rawConv = await dbGet<{ projectIds: unknown }>(STORES.conversations, conversation.id);
    expect(rawConv?.projectIds).toEqual([]);

    // Scoped search fails closed:
    const hitsAfterFinal = await searchKnowledge('shared', { projectIds: convAfterFinal!.projectIds });
    expect(hitsAfterFinal).toEqual([]);

    // Stale/resurrected project ID requests cannot resurrect access:
    const hitsStale = await searchKnowledge('shared', { projectIds: [projectA.id, projectB.id] });
    expect(hitsStale).toEqual([]);

    // Independent authorization verification with surviving third project:
    // (a) conversation normalized scope [] cannot access the third source
    const hitsSurvivingWithEmptyScope = await searchKnowledge('surviving', {
      projectIds: convAfterFinal!.projectIds,
    });
    expect(hitsSurvivingWithEmptyScope).toEqual([]);

    // (b) stale [A, B] IDs cannot access the third source
    const hitsSurvivingWithStaleScope = await searchKnowledge('surviving', {
      projectIds: [projectA.id, projectB.id],
    });
    expect(hitsSurvivingWithStaleScope).toEqual([]);

    // (c) valid third Project scope can access the third source
    const hitsSurvivingWithValidScope = await searchKnowledge('surviving', {
      projectIds: [survivingProject.id],
    });
    expect(hitsSurvivingWithValidScope).toHaveLength(1);
    expect(hitsSurvivingWithValidScope[0]?.chunk.id).toBe(chunkIdSurviving);
    expect(hitsSurvivingWithValidScope[0]?.source.id).toBe(survivingSource.id);
    expect(hitsSurvivingWithValidScope[0]?.projectIds).toEqual([survivingProject.id]);

    // Conversation history remains intact and conversation can record subsequent messages:
    expect(await listMessages(conversation.id)).toEqual([initialMessage, messageAfterFirst]);
    const messageAfterFinal: ConversationMessage = {
      id: 'msg_p8_3',
      conversationId: conversation.id,
      turnId: 'turn_p8_3',
      role: 'user',
      content: 'Subsequent query after all projects deleted',
      status: 'complete',
      createdAt: 3000,
    };
    await saveMessage(messageAfterFinal);
    expect(await listMessages(conversation.id)).toEqual([initialMessage, messageAfterFirst, messageAfterFinal]);
    expect((await getConversation(conversation.id))?.projectIds).toEqual([]);

    // Idempotent delete does not resurrect or throw:
    await expect(deleteProject(projectB.id)).resolves.toBeUndefined();
    await expect(deleteProject(projectA.id)).resolves.toBeUndefined();
    expect((await getConversation(conversation.id))?.projectIds).toEqual([]);
  });

  it('repairs a scalar legacy project scope selected by the project index', async () => {
    const project = await createProject('Legacy conversation project');
    const conversation = await createConversation({ title: 'Legacy scalar scope' });
    await dbPut(STORES.conversations, { ...conversation, projectIds: project.id });

    await deleteProject(project.id);

    expect(await dbGet(STORES.conversations, conversation.id)).toEqual(
      expect.objectContaining({ projectIds: [] }),
    );
    expect((await getConversation(conversation.id))?.projectIds).toEqual([]);
  });

  it('removes cross-source chunks by owned document ID during final GC', async () => {
    const project = await createProject('Corrupt chunk GC');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'corrupt-chunk-gc' },
      title: 'Corrupt chunk source',
      url: 'https://example.test/corrupt-chunk-gc',
    });
    await dbPut(STORES.knowledgeDocuments, {
      id: 'doc_corrupt_chunk_gc',
      sourceId: source.id,
      videoKey: 'bilibili:corrupt-chunk-gc',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
    });
    await dbPut(STORES.knowledgeChunks, {
      id: 'chunk_corrupt_chunk_gc',
      documentId: 'doc_corrupt_chunk_gc',
      sourceId: 'wrong-source-id',
      videoKey: 'bilibili:corrupt-chunk-gc',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'corrupt source reference',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.transcripts, {
      id: 'transcript-corrupt-chunk-gc',
      videoKey: 'bilibili:corrupt-chunk-gc',
      intact: true,
    });

    await deleteProject(project.id);

    expect(await dbGet(STORES.sources, source.id)).toBeNull();
    expect(await dbGet(STORES.knowledgeDocuments, 'doc_corrupt_chunk_gc')).toBeNull();
    expect(await dbGet(STORES.knowledgeChunks, 'chunk_corrupt_chunk_gc')).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript-corrupt-chunk-gc')).toEqual({
      id: 'transcript-corrupt-chunk-gc',
      videoKey: 'bilibili:corrupt-chunk-gc',
      intact: true,
    });
  });

  it('atomically rejects a missing project without creating a source or membership', async () => {
    await expect(
      addVideoToProject('missing-project', {
        video: { tid: 'youtube', vid: 'never-created' },
        title: 'Should roll back',
        url: 'https://example.test/never-created',
      }),
    ).rejects.toThrow('Project not found');
    expect(await dbGet(STORES.sources, 'source:video:youtube:never-created')).toBeNull();
    expect(await dbGetAllMemberships()).toEqual([]);
  });

  it('preserves existing metadata when later inputs are partial or empty', async () => {
    const project = await createProject('Metadata');
    const originalVideo = { tid: 'youtube' as const, vid: 'metadata-video' };
    const created = await addVideoToProject(project.id, {
      video: originalVideo,
      title: 'Original title',
      url: 'https://example.test/original',
    });
    const partial = await addVideoToProject(project.id, { video: originalVideo });
    expect(partial.title).toBe('Original title');
    expect(partial.url).toBe('https://example.test/original');
    expect(partial.video).toEqual(created.video);

    const empty = await upsertVideoSource({ video: originalVideo, title: '  ', url: '' });
    expect(empty.title).toBe('Original title');
    expect(empty.url).toBe('https://example.test/original');
    expect(await dbGetAllMemberships()).toHaveLength(1);
  });

  it('requires complete metadata for a new bare VideoRef but reuses an existing Source', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1_000);
      const project = await createProject('Bare VideoRef');
      await expect(addVideoToProject(project.id, { tid: 'youtube', vid: 'new-bare' })).rejects.toThrow(
        'Source title and URL are required',
      );
      expect(await dbGetAllRecords(STORES.projects)).toHaveLength(1);
      expect(await dbGetAllRecords(STORES.sources)).toEqual([]);
      expect(await dbGetAllRecords(STORES.projectSources)).toEqual([]);

      const source = await upsertVideoSource({
        video: { tid: 'youtube', vid: 'existing-bare' },
        title: 'Existing',
        url: 'https://example.test/existing-bare',
      });
      now.mockReturnValue(2_000);
      const reused = await addVideoToProject(project.id, source.video!);
      expect(reused).toEqual(source);
      expect(await getSource(source.id)).toEqual(source);
      expect(await dbGetAllRecords(STORES.sources)).toHaveLength(1);
      expect(await dbGetAllRecords(STORES.projectSources)).toHaveLength(1);

      now.mockReturnValue(3_000);
      const updated = await addVideoToProject(project.id, {
        video: source.video!,
        title: 'Updated title',
        url: 'https://example.test/updated-bare',
      });
      expect(updated).toEqual({
        ...source,
        title: 'Updated title',
        url: 'https://example.test/updated-bare',
        updatedAt: 3_000,
      });
      expect(await getSource(source.id)).toEqual(updated);
    } finally {
      now.mockRestore();
    }
  });

  it('resolves source projects by canonical video lookup rather than derived source id', async () => {
    const first = await createProject('Video lookup one');
    const second = await createProject('Video lookup two');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'lookup-video' },
      title: 'Lookup',
      url: 'https://example.test/lookup-video',
    });
    await dbDelete(STORES.sources, source.id);
    const persistedSource = { ...source, id: 'persisted-source-id' };
    await dbPut(STORES.sources, persistedSource);
    await addSourceToProject(first.id, persistedSource.id);
    await addSourceToProject(second.id, persistedSource.id);

    expect((await listSourceProjectsByVideo(source.video!)).map((project) => project.id)).toEqual(
      expect.arrayContaining([first.id, second.id]),
    );
    expect(await listSourceProjectsByVideo({ tid: 'youtube', vid: 'not-present' })).toEqual([]);
  });

  it('reads Project, Source, and membership after a fresh repository/database module load', async () => {
    const project = await createProject('Restartable');
    const source = await addVideoToProject(project.id, {
      video: { tid: 'bilibili', vid: 'durable-video' },
      title: 'Durable video',
      url: 'https://example.test/durable-video',
    });

    vi.resetModules();
    const freshProjects = await import('./projects');
    const freshSources = await import('./sources');
    const freshDb = await import('../db');

    expect(await freshProjects.getProject(project.id)).toEqual(project);
    expect(await freshSources.getSource(source.id)).toEqual(source);
    expect(await freshSources.listProjectSources(project.id)).toEqual([source]);
    expect((await freshSources.listSourceProjects(source.id)).map((item) => item.id)).toEqual([project.id]);
    expect(await freshDb.dbGetAll(freshDb.STORES.projectSources)).toHaveLength(1);
  });
});

async function dbGetAllMemberships(): Promise<unknown[]> {
  return dbGetAllRecords(STORES.projectSources);
}

async function dbGetAllRecords(storeName: (typeof STORES)[keyof typeof STORES]): Promise<unknown[]> {
  const { dbGetAll } = await import('../db');
  return dbGetAll(storeName);
}
