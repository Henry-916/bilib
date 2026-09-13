import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dbClear, dbDelete, dbGet, dbPut, STORES } from '../db';
import type { VideoInfo } from '../transcript';
import { createProject, deleteProject, getProject, listProjects, renameProject } from './projects';
import {
  addSourceToProject,
  addVideoToProject,
  createProjectWithVideo,
  getSource,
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
    const reused = await addVideoToProject(project.id, source.video!);
    expect(reused).toEqual(source);
    expect(await dbGetAllRecords(STORES.sources)).toHaveLength(1);
    expect(await dbGetAllRecords(STORES.projectSources)).toHaveLength(1);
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
