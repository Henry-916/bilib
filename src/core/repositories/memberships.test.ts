import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { dbClear, dbGet, dbPut, STORES } from '../db';
import { isCanonicalMembership, isEffectiveMembership } from './memberships';
import { createProject, deleteProject } from './projects';
import {
  addSourceToProject,
  addVideoToProject,
  getExactProjectSource,
  getSource,
  hasExactProjectSourceMembership,
  hasSourceMembership,
  removeSourceFromProject,
  upsertVideoSource,
} from './sources';

describe('effective ProjectSource memberships', () => {
  beforeEach(async () => {
    await Promise.all(Object.values(STORES).map((store) => dbClear(store)));
  });

  it('requires canonical tuple fields and a finite addedAt', () => {
    expect(isCanonicalMembership({ id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: 1 })).toBe(true);
    expect(isCanonicalMembership({ id: 'wrong', projectId: 'project', sourceId: 'source', addedAt: 1 })).toBe(false);
    expect(isCanonicalMembership({ id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: Number.NaN })).toBe(false);
    expect(isCanonicalMembership({ id: 'project:source', projectId: 'project', sourceId: 'source' })).toBe(false);
  });

  it.each([
    ['A valid tuple with finite timestamp and existing references', true, { id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: 1 }, true, true],
    ['B bad tuple', false, { id: 'wrong', projectId: 'project', sourceId: 'source', addedAt: 1 }, true, true],
    ['C non-finite timestamp', false, { id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: Number.NaN }, true, true],
    ['D missing project', false, { id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: 1 }, true, false],
    ['E missing source', false, { id: 'project:source', projectId: 'project', sourceId: 'source', addedAt: 1 }, false, true],
  ])('reference-aware pure validation classifies %s', (_label, _expectedCanonical, membership, sourceExists, projectExists) => {
    const sources = new Map(sourceExists ? [['source', {}]] : []);
    const projects = new Map(projectExists ? [['project', {}]] : []);
    expect(isEffectiveMembership(membership, sources, projects)).toBe(sourceExists && projectExists && _expectedCanonical);
  });

  it('applies effective semantics consistently to valid, malformed, non-finite, missing-project, and missing-source rows', async () => {
    const validProject = await createProject('Valid project');
    const validSource = await addVideoToProject(validProject.id, {
      video: { tid: 'youtube', vid: 'effective-valid' },
      title: 'Effective valid',
      url: 'https://example.test/effective-valid',
    });
    expect(await hasSourceMembership(validSource.id)).toBe(true);

    const malformedProject = await createProject('Malformed project');
    const malformedSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'effective-malformed' },
      title: 'Effective malformed',
      url: 'https://example.test/effective-malformed',
    });
    await dbPut(STORES.projectSources, {
      id: 'not-the-canonical-id',
      projectId: malformedProject.id,
      sourceId: malformedSource.id,
      addedAt: 1,
    });
    expect(await hasSourceMembership(malformedSource.id)).toBe(false);

    const nonFiniteProject = await createProject('Non-finite project');
    const nonFiniteSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'effective-non-finite' },
      title: 'Effective non-finite',
      url: 'https://example.test/effective-non-finite',
    });
    await dbPut(STORES.projectSources, {
      id: `${nonFiniteProject.id}:${nonFiniteSource.id}`,
      projectId: nonFiniteProject.id,
      sourceId: nonFiniteSource.id,
      addedAt: Number.NaN,
    });
    expect(await hasSourceMembership(nonFiniteSource.id)).toBe(false);

    const missingProjectSource = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'effective-missing-project' },
      title: 'Effective missing project',
      url: 'https://example.test/effective-missing-project',
    });
    await dbPut(STORES.projectSources, {
      id: `missing-project:${missingProjectSource.id}`,
      projectId: 'missing-project',
      sourceId: missingProjectSource.id,
      addedAt: 1,
    });
    expect(await hasSourceMembership(missingProjectSource.id)).toBe(false);

    const missingSourceProject = await createProject('Missing source project');
    const missingSourceId = 'missing-source';
    await dbPut(STORES.projectSources, {
      id: `${missingSourceProject.id}:${missingSourceId}`,
      projectId: missingSourceProject.id,
      sourceId: missingSourceId,
      addedAt: 1,
    });
    expect(await hasSourceMembership(missingSourceId)).toBe(false);
  });

  it('retains a Source when an invalid row is accompanied by an effective row through both GC entry points', async () => {
    const removeProject = await createProject('Remove project');
    const retainedProject = await createProject('Retained remove project');
    const removeSource = await addVideoToProject(removeProject.id, {
      video: { tid: 'youtube', vid: 'invalid-plus-effective-remove' },
      title: 'Invalid plus effective remove',
      url: 'https://example.test/invalid-plus-effective-remove',
    });
    await addSourceToProject(retainedProject.id, removeSource.id);
    await dbPut(STORES.projectSources, {
      id: 'invalid-remove-row',
      projectId: removeProject.id,
      sourceId: removeSource.id,
      addedAt: Number.POSITIVE_INFINITY,
    });

    await removeSourceFromProject(removeProject.id, removeSource.id);

    expect(await getSource(removeSource.id)).toEqual(removeSource);
    expect(await hasSourceMembership(removeSource.id)).toBe(true);
    expect(await dbGet(STORES.projectSources, 'invalid-remove-row')).toBeNull();

    const deleteProjectOwner = await createProject('Delete project');
    const retainedDeleteProject = await createProject('Retained delete project');
    const deleteSource = await addVideoToProject(deleteProjectOwner.id, {
      video: { tid: 'youtube', vid: 'invalid-plus-effective-delete' },
      title: 'Invalid plus effective delete',
      url: 'https://example.test/invalid-plus-effective-delete',
    });
    await addSourceToProject(retainedDeleteProject.id, deleteSource.id);
    await dbPut(STORES.projectSources, {
      id: 'invalid-delete-row',
      projectId: deleteProjectOwner.id,
      sourceId: deleteSource.id,
      addedAt: Number.NEGATIVE_INFINITY,
    });

    await deleteProject(deleteProjectOwner.id);

    expect(await getSource(deleteSource.id)).toEqual(deleteSource);
    expect(await hasSourceMembership(deleteSource.id)).toBe(true);
    expect(await dbGet(STORES.projectSources, 'invalid-delete-row')).toBeNull();
  });

  it.each([
    ['bad tuple', (projectId: string, sourceId: string) => ({ id: 'bad-tuple', projectId, sourceId, addedAt: 1 })],
    ['non-finite addedAt', (projectId: string, sourceId: string) => ({ id: `${projectId}:${sourceId}`, projectId, sourceId, addedAt: Number.NaN })],
  ])('GCs a source with only a %s row through removeSourceFromProject', async (_label, makeMembership) => {
    const project = await createProject('Only invalid remove');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: `only-invalid-remove-${String(_label)}` },
      title: 'Only invalid remove',
      url: 'https://example.test/only-invalid-remove',
    });
    await dbPut(STORES.projectSources, makeMembership(project.id, source.id));
    await dbPut(STORES.transcripts, { id: `transcript-${source.id}`, videoKey: source.canonicalKey, intact: true });

    expect(await hasSourceMembership(source.id)).toBe(false);
    await removeSourceFromProject(project.id, source.id);

    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.transcripts, `transcript-${source.id}`)).toEqual({
      id: `transcript-${source.id}`,
      videoKey: source.canonicalKey,
      intact: true,
    });
  });

  it('GCs a source with only a non-finite membership through deleteProject', async () => {
    const project = await createProject('Only invalid delete');
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'only-invalid-delete' },
      title: 'Only invalid delete',
      url: 'https://example.test/only-invalid-delete',
    });
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${source.id}`,
      projectId: project.id,
      sourceId: source.id,
      addedAt: Number.POSITIVE_INFINITY,
    });
    await dbPut(STORES.transcripts, { id: 'transcript-only-invalid-delete', videoKey: source.canonicalKey, intact: true });

    expect(await hasSourceMembership(source.id)).toBe(false);
    await deleteProject(project.id);

    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript-only-invalid-delete')).toEqual({
      id: 'transcript-only-invalid-delete',
      videoKey: source.canonicalKey,
      intact: true,
    });
  });

  it('GCs rows whose Project is missing without calling remove on an absent Source', async () => {
    const source = await upsertVideoSource({
      video: { tid: 'youtube', vid: 'missing-project-gc' },
      title: 'Missing project GC',
      url: 'https://example.test/missing-project-gc',
    });
    await dbPut(STORES.projectSources, {
      id: `missing-project:${source.id}`,
      projectId: 'missing-project',
      sourceId: source.id,
      addedAt: 1,
    });
    await dbPut(STORES.transcripts, { id: 'transcript-missing-project-gc', videoKey: source.canonicalKey, intact: true });

    await deleteProject('missing-project');

    expect(await getSource(source.id)).toBeNull();
    expect(await dbGet(STORES.transcripts, 'transcript-missing-project-gc')).not.toBeNull();
  });

  it('removes a missing-Source membership through project deletion without treating it as effective', async () => {
    const project = await createProject('Missing source GC');
    await dbPut(STORES.projectSources, {
      id: `${project.id}:missing-source-gc`,
      projectId: project.id,
      sourceId: 'missing-source-gc',
      addedAt: 1,
    });

    await deleteProject(project.id);

    expect(await dbGet(STORES.projectSources, `${project.id}:missing-source-gc`)).toBeNull();
  });

  describe('getExactProjectSource & hasExactProjectSourceMembership', () => {
    it('verifies exact effective membership for (projectId, sourceId)', async () => {
      const p1 = await createProject('Project 1');
      const p2 = await createProject('Project 2');
      const s1 = await addVideoToProject(p1.id, {
        video: { tid: 'bilibili', vid: 'BV1exact' },
        title: 'Bilibili Exact',
        url: 'https://www.bilibili.com/video/BV1exact',
      });

      // s1 is member of p1
      expect(await hasExactProjectSourceMembership(p1.id, s1.id)).toBe(true);
      const exact = await getExactProjectSource(p1.id, s1.id);
      expect(exact).not.toBeNull();
      expect(exact?.project.id).toBe(p1.id);
      expect(exact?.source.id).toBe(s1.id);

      // s1 is NOT member of p2
      expect(await hasExactProjectSourceMembership(p2.id, s1.id)).toBe(false);
      expect(await getExactProjectSource(p2.id, s1.id)).toBeNull();

      // Add s1 to p2 as well
      await addSourceToProject(p2.id, s1.id);
      expect(await hasExactProjectSourceMembership(p2.id, s1.id)).toBe(true);

      // Remove s1 from p1
      await removeSourceFromProject(p1.id, s1.id);
      expect(await hasExactProjectSourceMembership(p1.id, s1.id)).toBe(false);
      expect(await hasExactProjectSourceMembership(p2.id, s1.id)).toBe(true);
    });

    it('returns null and false for malformed or missing IDs', async () => {
      expect(await hasExactProjectSourceMembership('', 's1')).toBe(false);
      expect(await hasExactProjectSourceMembership('p1', '')).toBe(false);
      expect(await getExactProjectSource('', 's1')).toBeNull();
      expect(await getExactProjectSource('p1', '')).toBeNull();
    });
  });
});
