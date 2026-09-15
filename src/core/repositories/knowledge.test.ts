import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  chunkTranscript,
  tokenizeText,
  scoreChunk,
  indexVideoTranscript,
  searchKnowledgeChunks,
  deleteKnowledgeDocument,
  getKnowledgeStats,
  clearKnowledgeBase,
  getKnowledgeDocument,
  getKnowledgeChunk,
  indexSourceTranscript,
  recordSourceKnowledgeFailure,
  RequiredProjectMembershipRevokedError,
  searchKnowledge,
  getKnowledgeChunkInScope,
  getKnowledgeChunkWithReferenceInScope,
} from './knowledge';
import type { Cue, Transcript, VideoRef } from '../transcript';
import type { Source } from '../domain';
import { getReferenceNavigationUrl, type MessageReference } from '../references';
import { dbClear, dbDelete, dbGetAll, dbPut, STORES } from '../db';

describe('knowledge repository', () => {
  const sampleCues: Cue[] = [
    { idx: 0, fromMs: 0, toMs: 3000, content: 'Welcome to Rust and WebAssembly tutorial.' },
    { idx: 1, fromMs: 3000, toMs: 6000, content: 'Rust memory safety without garbage collection.' },
    { idx: 2, fromMs: 6000, toMs: 9000, content: 'WebAssembly runs at near-native speed in the browser.' },
  ];

  const video: VideoRef = { tid: 'youtube', vid: 'rust101' };
  const transcript: Transcript = {
    tid: 'youtube',
    vid: 'rust101',
    source: 'native',
    lang: 'en',
    cues: sampleCues,
    fetchedAt: Date.now(),
  };

  beforeEach(async () => {
    await clearKnowledgeBase();
    await dbPut(STORES.sources, {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Persisted Rust Tutorial',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    });
    await dbPut(STORES.projects, { id: 'knowledge-test-project', name: 'Knowledge test', createdAt: 1, updatedAt: 1 });
    await dbPut(STORES.projectSources, {
      id: 'knowledge-test-project:source:video:youtube:rust101',
      projectId: 'knowledge-test-project',
      sourceId: 'source:video:youtube:rust101',
      addedAt: 1,
    });
  });

  it('chunks transcript according to target size', () => {
    const chunks = chunkTranscript('doc_1', 'youtube:rust101', 'Rust Tutorial', sampleCues, 50);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]!.documentId).toBe('doc_1');
    expect(chunks[0]!.videoTitle).toBe('Rust Tutorial');
    expect(chunks[0]!.fromMs).toBe(0);
  });

  it('tokenizes latin words and CJK characters', () => {
    const tokens = tokenizeText('Rust 编程语言 WebAssembly');
    expect(tokens).toContain('rust');
    expect(tokens).toContain('webassembly');
    expect(tokens).toContain('编');
    expect(tokens).toContain('程');
    expect(tokens).toContain('编程');
  });

  it('indexes video transcript and performs lexical search', async () => {
    const doc = await indexVideoTranscript(video, 'Rust & WASM 指南', transcript, 'https://youtube.com/watch?v=rust101');
    expect(doc.id).toBe('doc_youtube:rust101');
    expect(doc.sourceId).toBe('source:video:youtube:rust101');
    const chunks = await dbGetAll<{ sourceId: string }>(STORES.knowledgeChunks);
    expect(chunks.every((chunk) => chunk.sourceId === doc.sourceId)).toBe(true);
    expect(doc.cuesCount).toBe(3);

    const stats = await getKnowledgeStats();
    expect(stats.documentsCount).toBe(1);
    expect(stats.chunksCount).toBeGreaterThan(0);

    const searchHits = await searchKnowledgeChunks('memory safety');
    expect(searchHits.length).toBeGreaterThan(0);
    expect(searchHits[0]!.content).toContain('memory safety');
    expect(searchHits[0]!.videoTitle).toBe('Persisted Rust Tutorial');

    const titleHits = await searchKnowledgeChunks('Rust');
    expect(titleHits.length).toBeGreaterThan(0);
  });

  it('indexes through the Source API with one document/chunk set and preserves global search', async () => {
    const source = {
      id: 'source:video:youtube:rust101',
      type: 'video' as const,
      canonicalKey: 'video:youtube:rust101',
      title: 'Source-owned Rust',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    };
    const first = await indexSourceTranscript(source, transcript);
    const second = await indexSourceTranscript(source, { ...transcript, cues: transcript.cues.slice(0, 1) });
    expect(second.id).toBe(first.id);
    expect((await dbGetAll(STORES.knowledgeDocuments)).length).toBe(1);
    expect((await dbGetAll(STORES.knowledgeChunks)).length).toBe(1);
    expect((await searchKnowledgeChunks('Welcome'))[0]?.sourceId).toBe(source.id);
  });

  it('removes noncanonical legacy documents and chunks owned by the Source during reindex', async () => {
    const sourceId = 'source:video:youtube:rust101';
    const legacyDocument = {
      id: 'legacy-knowledge-document',
      sourceId,
      videoKey: 'youtube:rust101',
      title: 'Legacy Rust Tutorial',
      url: 'https://youtube.com/watch?v=rust101',
      lang: 'en',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
      transcriptVersion: 'legacy-version',
    };
    const legacyChunk = {
      id: `${legacyDocument.id}_chunk_0`,
      documentId: legacyDocument.id,
      sourceId,
      videoKey: legacyDocument.videoKey,
      videoTitle: legacyDocument.title,
      chunkIndex: 0,
      content: '[00:00] Welcome to Rust and WebAssembly tutorial.',
      fromMs: 0,
      toMs: 3000,
      cueIndices: [0],
    };
    await dbPut(STORES.knowledgeDocuments, legacyDocument);
    await dbPut(STORES.knowledgeChunks, legacyChunk);

    await indexSourceTranscript(
      {
        id: sourceId,
        type: 'video',
        canonicalKey: 'video:youtube:rust101',
        title: 'Caller title is not authoritative',
        url: 'https://example.test/caller-url',
        video,
        createdAt: 1,
        updatedAt: 1,
      },
      transcript,
    );

    const documents = await dbGetAll<{ id: string; sourceId: string }>(STORES.knowledgeDocuments);
    const chunks = await dbGetAll<{ documentId: string; sourceId: string }>(STORES.knowledgeChunks);
    expect(documents.filter((document) => document.sourceId === sourceId)).toEqual([
      expect.objectContaining({ id: 'doc_youtube:rust101', sourceId }),
    ]);
    expect(chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ documentId: 'doc_youtube:rust101', sourceId }),
      ]),
    );
    expect(chunks.every((chunk) => chunk.documentId === 'doc_youtube:rust101')).toBe(true);
    expect(await getKnowledgeDocument(legacyDocument.id)).toBeNull();
    expect(await getKnowledgeChunk(legacyChunk.id)).toBeNull();
    expect(await searchKnowledgeChunks('Welcome')).toHaveLength(1);
  });

  it('preserves a noncanonical indexed legacy document and searchable chunks when recording failure', async () => {
    const sourceId = 'source:video:youtube:rust101';
    const legacyDocument = {
      id: 'legacy-failure-document',
      sourceId,
      videoKey: 'youtube:rust101',
      title: 'Legacy failure document',
      url: 'https://youtube.com/watch?v=rust101',
      lang: 'en',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 42,
      status: 'indexed' as const,
      transcriptVersion: 'indexed-version',
    };
    const legacyChunk = {
      id: `${legacyDocument.id}_chunk_0`,
      documentId: legacyDocument.id,
      sourceId,
      videoKey: legacyDocument.videoKey,
      videoTitle: legacyDocument.title,
      chunkIndex: 0,
      content: 'legacy failure content',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    };
    await dbPut(STORES.knowledgeDocuments, legacyDocument);
    await dbPut(STORES.knowledgeChunks, legacyChunk);

    await recordSourceKnowledgeFailure(
      {
        id: sourceId,
        type: 'video',
        canonicalKey: 'video:youtube:rust101',
        title: 'Caller failure title',
        url: 'https://example.test/caller-url',
        video,
        createdAt: 1,
        updatedAt: 1,
      },
      new Error('current failure'),
      'current-attempt',
    );

    const persisted = await getKnowledgeDocument(legacyDocument.id);
    expect(persisted).toMatchObject({
      ...legacyDocument,
      status: 'indexed',
      transcriptVersion: 'indexed-version',
      errorMessage: 'current failure',
    });
    expect(persisted?.id).toBe(legacyDocument.id);
    expect(persisted?.createdAt).toBe(legacyDocument.createdAt);
    expect(persisted?.updatedAt).toBe(legacyDocument.updatedAt);
    expect(persisted?.cuesCount).toBe(legacyDocument.cuesCount);
    expect(persisted?.chunksCount).toBe(legacyDocument.chunksCount);
    expect(await getKnowledgeChunk(legacyChunk.id)).toEqual(legacyChunk);
    expect(await getKnowledgeDocument('doc_youtube:rust101')).toBeNull();
    expect(await searchKnowledgeChunks('legacy failure content')).toHaveLength(1);
  });

  it('creates one canonical failed document with zero chunks for a never-successful Source', async () => {
    const sourceId = 'source:video:youtube:never-indexed';
    const neverIndexedSource: Source = {
      id: sourceId,
      type: 'video',
      canonicalKey: 'video:youtube:never-indexed',
      title: 'Never indexed source',
      url: 'https://example.test/never-indexed',
      video: { tid: 'youtube', vid: 'never-indexed' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, neverIndexedSource);
    await dbPut(STORES.projectSources, {
      id: `knowledge-test-project:${sourceId}`,
      projectId: 'knowledge-test-project',
      sourceId,
      addedAt: 1,
    });

    const failed = await recordSourceKnowledgeFailure(
      neverIndexedSource,
      new Error('first indexing failure'),
      'first-attempt',
    );

    expect(failed).toMatchObject({
      id: 'doc_youtube:never-indexed',
      sourceId,
      videoKey: 'youtube:never-indexed',
      status: 'failed',
      transcriptVersion: 'first-attempt',
      errorMessage: 'first indexing failure',
      chunksCount: 0,
    });
    expect((await dbGetAll<{ sourceId: string }>(STORES.knowledgeDocuments)).filter((document) => document.sourceId === sourceId)).toEqual([
      expect.objectContaining({ id: 'doc_youtube:never-indexed', sourceId }),
    ]);
    expect((await dbGetAll<{ sourceId: string }>(STORES.knowledgeChunks)).filter((chunk) => chunk.sourceId === sourceId)).toEqual([]);
  });

  it('preserves indexed knowledge and chunks after a controlled indexing failure is recorded', async () => {
    const indexed = await indexSourceTranscript(
      {
        id: 'source:video:youtube:rust101',
        type: 'video',
        canonicalKey: 'video:youtube:rust101',
        title: 'Caller title',
        url: 'https://example.test/caller-url',
        video,
        createdAt: 1,
        updatedAt: 1,
      },
      transcript,
    );
    const original = await getKnowledgeDocument(indexed.id);
    const originalChunks = await dbGetAll(STORES.knowledgeChunks);

    await recordSourceKnowledgeFailure(
      {
        id: 'source:video:youtube:rust101',
        type: 'video',
        canonicalKey: 'video:youtube:rust101',
        title: 'Different caller title',
        url: 'https://example.test/different-url',
        video,
        createdAt: 1,
        updatedAt: 1,
      },
      new Error('controlled indexing failure'),
      'failed-attempt',
    );

    const after = await getKnowledgeDocument(indexed.id);
    expect(after).toMatchObject({
      ...original,
      lastAttemptedVersion: 'failed-attempt',
      errorMessage: 'controlled indexing failure',
    });
    expect(after?.status).toBe('indexed');
    expect(after?.transcriptVersion).toBe(original?.transcriptVersion);
    expect(after?.cuesCount).toBe(original?.cuesCount);
    expect(after?.chunksCount).toBe(original?.chunksCount);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual(originalChunks);
    expect(await searchKnowledgeChunks('memory safety')).toHaveLength(1);
  });

  it('searches and reads Knowledge only through an effective project scope', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const projectA = { id: 'scope-project-a', name: 'Scope A', createdAt: 1, updatedAt: 1 };
    const projectB = { id: 'scope-project-b', name: 'Scope B', createdAt: 1, updatedAt: 1 };
    await dbPut(STORES.projects, projectA);
    await dbPut(STORES.projects, projectB);
    const makeSource = (id: string, vid: string): Source => ({
      id,
      type: 'video',
      canonicalKey: `video:youtube:${vid}`,
      title: id,
      url: `https://example.test/${vid}`,
      video: { tid: 'youtube', vid },
      createdAt: 1,
      updatedAt: 1,
    });
    const sourceA = makeSource('scope-source-a', 'scope-a');
    const sourceB = makeSource('scope-source-b', 'scope-b');
    const shared = makeSource('scope-source-shared', 'scope-shared');
    for (const source of [sourceA, sourceB, shared]) await dbPut(STORES.sources, source);
    for (const membership of [
      { id: `${projectA.id}:${sourceA.id}`, projectId: projectA.id, sourceId: sourceA.id, addedAt: 1 },
      { id: `${projectB.id}:${sourceB.id}`, projectId: projectB.id, sourceId: sourceB.id, addedAt: 1 },
      { id: `${projectA.id}:${shared.id}`, projectId: projectA.id, sourceId: shared.id, addedAt: 1 },
      { id: `${projectB.id}:${shared.id}`, projectId: projectB.id, sourceId: shared.id, addedAt: 1 },
    ]) await dbPut(STORES.projectSources, membership);

    const putKnowledge = async (source: Source, marker: string): Promise<string> => {
      const documentId = `doc_${source.video!.vid}`;
      await dbPut(STORES.knowledgeDocuments, {
        id: documentId, sourceId: source.id, videoKey: `${source.video!.tid}:${source.video!.vid}`,
        title: source.title, cuesCount: 1, chunksCount: 1, createdAt: 1, updatedAt: 1, status: 'indexed' as const,
      });
      const chunkId = `${documentId}_chunk_0`;
      await dbPut(STORES.knowledgeChunks, {
        id: chunkId, documentId, sourceId: source.id, videoKey: `${source.video!.tid}:${source.video!.vid}`,
        videoTitle: source.title, chunkIndex: 0, content: marker, fromMs: 0, toMs: 1000, cueIndices: [0],
      });
      return chunkId;
    };
    const chunkA = await putKnowledge(sourceA, 'scoped alpha marker');
    const chunkB = await putKnowledge(sourceB, 'scoped bravo marker');
    const sharedChunk = await putKnowledge(shared, 'scoped shared marker');
    await dbPut(STORES.knowledgeChunks, {
      id: 'doc_scope-shared_chunk_1',
      documentId: 'doc_scope-shared',
      sourceId: shared.id,
      videoKey: 'youtube:scope-shared',
      videoTitle: shared.title,
      chunkIndex: 1,
      content: 'scoped shared second marker',
      fromMs: 1000,
      toMs: 2000,
      cueIndices: [1],
    });

    const onlyA = await searchKnowledge('scoped', { projectIds: [projectA.id] }, 10);
    expect(onlyA.map((hit) => hit.source.id)).toEqual(expect.arrayContaining([sourceA.id, shared.id]));
    expect(onlyA.some((hit) => hit.source.id === sourceB.id)).toBe(false);
    expect(onlyA.find((hit) => hit.source.id === shared.id)?.projectIds).toEqual([projectA.id]);
    const both = await searchKnowledge('scoped', { projectIds: [projectA.id, projectB.id, projectA.id] }, 10);
    expect(both).toHaveLength(4);
    expect(both.find((hit) => hit.source.id === shared.id)?.projectIds).toEqual([projectA.id, projectB.id]);
    expect(await searchKnowledge('scoped', { projectIds: [] })).toEqual([]);
    expect(await searchKnowledge('scoped', { projectIds: ['missing-project'] })).toEqual([]);
    expect(await getKnowledgeChunkInScope(chunkA, { projectIds: [projectA.id] })).not.toBeNull();
    expect(await getKnowledgeChunkInScope(chunkA, { projectIds: [projectB.id] })).toBeNull();
    expect(await getKnowledgeChunkInScope(chunkB, { projectIds: [projectA.id] })).toBeNull();
    expect(await getKnowledgeChunkInScope(sharedChunk, { projectIds: [projectB.id] })).not.toBeNull();
    expect(await getKnowledgeChunkInScope('doc_scope-b_chunk_0', { projectIds: [projectA.id] })).toBeNull();
    const scopedHits = await searchKnowledge('scoped', { projectIds: [projectA.id, projectB.id] }, 10);
    const sourceHits = scopedHits.filter((hit) => hit.source.id === shared.id);
    expect(sourceHits.length).toBe(2);
    expect(sourceHits[0]?.projectIds).toEqual([projectA.id, projectB.id]);
    expect(sourceHits[1]?.projectIds).toEqual(sourceHits[0]?.projectIds);
    expect(sourceHits[1]?.projectIds).not.toBe(sourceHits[0]?.projectIds);

    const invalidSourceIds = [
      ['scope-source-bad-tuple', 'scopebadtuple', 'bad-scope-membership', projectA.id, 1],
      ['scope-source-nan', 'scopenan', `${projectA.id}:scope-source-nan`, projectA.id, Number.NaN],
      ['scope-source-missing-source', 'scopemissingsource', `${projectA.id}:scope-source-missing-source`, projectA.id, 1],
    ] as const;
    for (const [sourceId, vid, membershipId, membershipProjectId, addedAt] of invalidSourceIds) {
      if (sourceId !== 'scope-source-missing-source') {
        await dbPut(STORES.sources, makeSource(sourceId, vid));
      }
      await dbPut(STORES.projectSources, {
        id: membershipId,
        projectId: membershipProjectId,
        sourceId,
        addedAt,
      });
      await putKnowledge(makeSource(sourceId, vid), `invalid ${vid} marker`);
    }
    await dbPut(STORES.sources, makeSource('scope-source-missing-added-at', 'scopemissingaddedat'));
    await dbPut(STORES.projectSources, {
      id: `${projectA.id}:scope-source-missing-added-at`,
      projectId: projectA.id,
      sourceId: 'scope-source-missing-added-at',
    });
    await putKnowledge(
      makeSource('scope-source-missing-added-at', 'scopemissingaddedat'),
      'invalid missing added at marker',
    );
    await dbPut(STORES.projectSources, {
      id: 'missing-scope-project:scope-source-missing-project',
      projectId: 'missing-scope-project',
      sourceId: 'scope-source-missing-project',
      addedAt: 1,
    });
    await dbPut(STORES.sources, makeSource('scope-source-missing-project', 'scopemissingproject'));
    await putKnowledge(makeSource('scope-source-missing-project', 'scopemissingproject'), 'invalid missing project marker');
    expect(await searchKnowledge('invalid', { projectIds: [projectA.id] }, 20)).toEqual([]);
    expect(await searchKnowledge('invalid', { projectIds: ['missing-scope-project'] }, 20)).toEqual([]);

    await dbPut(STORES.sources, {
      ...makeSource('scope-source-malformed', 'scopemalformed'),
      title: '',
    });
    await dbPut(STORES.projectSources, {
      id: `${projectA.id}:scope-source-malformed`,
      projectId: projectA.id,
      sourceId: 'scope-source-malformed',
      addedAt: 1,
    });
    await putKnowledge(makeSource('scope-source-malformed', 'scopemalformed'), 'malformedsourcetoken marker');
    expect(await searchKnowledge('malformedsourcetoken', { projectIds: [projectA.id] })).toEqual([]);
    expect(await getKnowledgeChunkInScope('doc_scopemalformed_chunk_0', { projectIds: [projectA.id] })).toBeNull();

    await dbPut(STORES.knowledgeChunks, {
      id: 'corrupt-scope-chunk', documentId: 'doc_scope-b', sourceId: sourceA.id, videoKey: 'youtube:scope-a',
      videoTitle: sourceA.title, chunkIndex: 1, content: 'ownershipcorrupt', fromMs: 0, toMs: 1000, cueIndices: [0],
    });
    expect(await searchKnowledge('ownershipcorrupt', { projectIds: [projectA.id] })).toEqual([]);
    expect(await getKnowledgeChunkInScope('corrupt-scope-chunk', { projectIds: [projectA.id] })).toBeNull();
    await expect(getKnowledgeChunkInScope('', { projectIds: [projectA.id] })).resolves.toBeNull();
    await expect(getKnowledgeChunkInScope('   ', { projectIds: [projectA.id] })).resolves.toBeNull();
    await expect(getKnowledgeChunkInScope(42 as unknown as string, { projectIds: [projectA.id] })).resolves.toBeNull();
  });

  it('attaches a complete MessageReference when the scope resolves to one project', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const project = { id: 'reference-project-a', name: 'Reference A', createdAt: 1, updatedAt: 1 };
    const source: Source = {
      id: 'reference-source',
      type: 'video',
      canonicalKey: 'video:youtube:reference-video',
      title: 'Trusted persisted title',
      url: 'https://example.test/trusted-url',
      video: { tid: 'youtube', vid: 'reference-video' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.projects, project);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${source.id}`,
      projectId: project.id,
      sourceId: source.id,
      addedAt: 1,
    });
    const documentId = 'doc_youtube:reference-video';
    await dbPut(STORES.knowledgeDocuments, {
      id: documentId,
      sourceId: source.id,
      videoKey: 'youtube:reference-video',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    });
    const chunkId = `${documentId}_chunk_0`;
    await dbPut(STORES.knowledgeChunks, {
      id: chunkId,
      documentId,
      sourceId: source.id,
      videoKey: 'youtube:reference-video',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'reference alpha marker',
      fromMs: 1500,
      toMs: 2600,
      cueIndices: [0],
    });

    const hits = await searchKnowledge('reference alpha marker', { projectIds: [project.id] }, 10);
    expect(hits).toHaveLength(1);
    const hit = hits[0]!;
    expect(hit.reference).toStrictEqual({
      id: `knowledge:${chunkId}`,
      kind: 'video',
      sourceId: source.id,
      video: source.video,
      documentId,
      chunkId,
      projectId: project.id,
      title: 'Trusted persisted title',
      url: 'https://example.test/trusted-url',
      fromMs: 1500,
      toMs: 2600,
    });
    expect('projectId' in hit.reference).toBe(true);
    expect(hit.projectIds).toEqual([project.id]);
  });

  it('omits projectId in references when a Source is shared across the requested scope', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const projectA = { id: 'shared-ref-project-a', name: 'Shared A', createdAt: 1, updatedAt: 1 };
    const projectB = { id: 'shared-ref-project-b', name: 'Shared B', createdAt: 1, updatedAt: 1 };
    const shared: Source = {
      id: 'shared-ref-source',
      type: 'video',
      canonicalKey: 'video:youtube:shared-ref',
      title: 'Shared trusted title',
      url: 'https://example.test/shared-trusted',
      video: { tid: 'youtube', vid: 'shared-ref' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.projects, projectA);
    await dbPut(STORES.projects, projectB);
    await dbPut(STORES.sources, shared);
    await dbPut(STORES.projectSources, {
      id: `${projectA.id}:${shared.id}`,
      projectId: projectA.id,
      sourceId: shared.id,
      addedAt: 1,
    });
    await dbPut(STORES.projectSources, {
      id: `${projectB.id}:${shared.id}`,
      projectId: projectB.id,
      sourceId: shared.id,
      addedAt: 1,
    });
    const documentId = 'doc_youtube:shared-ref';
    await dbPut(STORES.knowledgeDocuments, {
      id: documentId,
      sourceId: shared.id,
      videoKey: 'youtube:shared-ref',
      title: shared.title,
      cuesCount: 2,
      chunksCount: 2,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    });
    await dbPut(STORES.knowledgeChunks, {
      id: `${documentId}_chunk_0`,
      documentId,
      sourceId: shared.id,
      videoKey: 'youtube:shared-ref',
      videoTitle: shared.title,
      chunkIndex: 0,
      content: 'shared reference marker one',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.knowledgeChunks, {
      id: `${documentId}_chunk_1`,
      documentId,
      sourceId: shared.id,
      videoKey: 'youtube:shared-ref',
      videoTitle: shared.title,
      chunkIndex: 1,
      content: 'shared reference marker two',
      fromMs: 1000,
      toMs: 2000,
      cueIndices: [1],
    });

    const dual = await searchKnowledge('shared reference marker', { projectIds: [projectA.id, projectB.id] }, 10);
    expect(dual).toHaveLength(2);
    for (const hit of dual) {
      expect('projectId' in hit.reference).toBe(false);
      expect(hit.reference.id).toBe(`knowledge:${hit.chunk.id}`);
      expect(hit.reference.sourceId).toBe(shared.id);
      expect(hit.reference.documentId).toBe(documentId);
      expect(hit.reference.chunkId).toBe(hit.chunk.id);
      expect(hit.reference.title).toBe('Shared trusted title');
      expect(hit.reference.url).toBe('https://example.test/shared-trusted');
      expect(hit.projectIds).toEqual([projectA.id, projectB.id]);
    }
    // Each hit carries independent, safely cloned values.
    expect(dual[0]!.reference).not.toBe(dual[1]!.reference);
    expect(dual[0]!.reference.id).not.toBe(dual[1]!.reference.id);
    expect(dual[1]!.projectIds).not.toBe(dual[0]!.projectIds);
    dual[0]!.reference.title = 'mutated';
    expect(dual[1]!.reference.title).toBe('Shared trusted title');

    // The same Source requested through exactly one project regains a projectId.
    const singleSide = await searchKnowledge('shared reference marker', { projectIds: [projectB.id] }, 10);
    expect(singleSide).toHaveLength(2);
    for (const hit of singleSide) {
      expect(hit.reference.projectId).toBe(projectB.id);
    }
  });

  it('never lets tampered chunk or document metadata reach the MessageReference', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const project = { id: 'tamper-ref-project', name: 'Tamper ref', createdAt: 1, updatedAt: 1 };
    const source: Source = {
      id: 'tamper-ref-source',
      type: 'video',
      canonicalKey: 'video:youtube:tamper-ref',
      title: 'Persisted source title',
      url: 'https://example.test/persisted-url',
      video: { tid: 'youtube', vid: 'tamper-ref' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.projects, project);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${source.id}`,
      projectId: project.id,
      sourceId: source.id,
      addedAt: 1,
    });
    const documentId = 'doc_youtube:tamper-ref';
    await dbPut(STORES.knowledgeDocuments, {
      id: documentId,
      sourceId: source.id,
      videoKey: 'youtube:tamper-ref',
      title: 'Tampered document title',
      url: 'https://tampered.test/document-url',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    });
    await dbPut(STORES.knowledgeChunks, {
      id: `${documentId}_chunk_0`,
      documentId,
      sourceId: source.id,
      videoKey: 'youtube:tamper-ref',
      videoTitle: 'Tampered chunk videoTitle',
      chunkIndex: 0,
      content: 'tamper reference marker',
      fromMs: 4200,
      toMs: 9750,
      cueIndices: [0],
    });

    const hits = await searchKnowledge('tamper reference marker', { projectIds: [project.id] }, 10);
    expect(hits).toHaveLength(1);
    const hit = hits[0]!;
    // The tampered metadata still flows through in its own payloads, but the
    // reference stays anchored to the verified persisted Source.
    expect(hit.chunk.videoTitle).toBe('Tampered chunk videoTitle');
    expect(hit.reference.title).toBe('Persisted source title');
    expect(hit.reference.url).toBe('https://example.test/persisted-url');
    expect(hit.reference.fromMs).toBe(4200);
    expect(hit.reference.toMs).toBe(9750);
    expect(hit.reference).toStrictEqual({
      id: `knowledge:${documentId}_chunk_0`,
      kind: 'video',
      sourceId: source.id,
      video: source.video,
      documentId,
      chunkId: `${documentId}_chunk_0`,
      projectId: project.id,
      title: 'Persisted source title',
      url: 'https://example.test/persisted-url',
      fromMs: 4200,
      toMs: 9750,
    });
  });

  it('builds a trusted reference in getKnowledgeChunkWithReferenceInScope for single and shared scopes', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const projectA = { id: 'chunkref-project-a', name: 'Chunkref A', createdAt: 1, updatedAt: 1 };
    const projectB = { id: 'chunkref-project-b', name: 'Chunkref B', createdAt: 1, updatedAt: 1 };
    const source: Source = {
      id: 'chunkref-source',
      type: 'video',
      canonicalKey: 'video:youtube:chunkref-video',
      title: 'Chunkref trusted title',
      url: 'https://example.test/chunkref-trusted',
      video: { tid: 'youtube', vid: 'chunkref-video' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.projects, projectA);
    await dbPut(STORES.projects, projectB);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, {
      id: `${projectA.id}:${source.id}`,
      projectId: projectA.id,
      sourceId: source.id,
      addedAt: 1,
    });
    await dbPut(STORES.projectSources, {
      id: `${projectB.id}:${source.id}`,
      projectId: projectB.id,
      sourceId: source.id,
      addedAt: 1,
    });
    const documentId = 'doc_youtube:chunkref-video';
    await dbPut(STORES.knowledgeDocuments, {
      id: documentId,
      sourceId: source.id,
      videoKey: 'youtube:chunkref-video',
      title: 'Tampered document title',
      url: 'https://tampered.test/document-url',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    });
    const chunkId = `${documentId}_chunk_0`;
    const storedChunk = {
      id: chunkId,
      documentId,
      sourceId: source.id,
      videoKey: 'youtube:chunkref-video',
      videoTitle: 'Tampered chunk videoTitle',
      chunkIndex: 0,
      content: 'chunkref marker',
      fromMs: 800,
      toMs: 1600,
      cueIndices: [0],
    };
    await dbPut(STORES.knowledgeChunks, storedChunk);

    // Exactly one project inside the requested effective scope: complete reference.
    const single = await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [projectA.id] });
    expect(single).not.toBeNull();
    expect(single!.chunk).toEqual(storedChunk);
    expect(single!.reference).toStrictEqual({
      id: `knowledge:${chunkId}`,
      kind: 'video',
      sourceId: source.id,
      video: source.video,
      documentId,
      chunkId,
      projectId: projectA.id,
      title: 'Chunkref trusted title',
      url: 'https://example.test/chunkref-trusted',
      fromMs: 800,
      toMs: 1600,
    });

    // Shared across the requested scope: projectId omitted entirely, trusted
    // Source values and stable ids preserved (tampered metadata never enters).
    const shared = await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [projectA.id, projectB.id] });
    expect(shared).not.toBeNull();
    expect('projectId' in shared!.reference).toBe(false);
    expect(shared!.reference.id).toBe(`knowledge:${chunkId}`);
    expect(shared!.reference.sourceId).toBe(source.id);
    expect(shared!.reference.title).toBe('Chunkref trusted title');
    expect(shared!.reference.url).toBe('https://example.test/chunkref-trusted');
    expect(shared!.reference.fromMs).toBe(800);
    expect(shared!.reference.toMs).toBe(1600);

    // Requested through the other single project regains that project id.
    const otherSide = await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [projectB.id] });
    expect(otherSide).not.toBeNull();
    expect(otherSide!.reference.projectId).toBe(projectB.id);

    // Each call yields an independent reference object.
    expect(shared!.reference).not.toBe(otherSide!.reference);
    shared!.reference.title = 'mutated';
    expect(otherSide!.reference.title).toBe('Chunkref trusted title');

    // The plain scoped read keeps its exact existing public behavior.
    expect(await getKnowledgeChunkInScope(chunkId, { projectIds: [projectA.id] })).toEqual(storedChunk);

    // Unknown ids, missing scopes, and malformed input still resolve to null.
    expect(await getKnowledgeChunkWithReferenceInScope('chunkref-missing-chunk', { projectIds: [projectA.id] })).toBeNull();
    expect(await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: ['chunkref-missing-project'] })).toBeNull();
    expect(await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [] })).toBeNull();
    await expect(getKnowledgeChunkWithReferenceInScope('   ', { projectIds: [projectA.id] })).resolves.toBeNull();
  });

  it('multi-source Bilibili P retrieval: returns distinct Source IDs and video identities, independently cites canonical P URL/time', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const project = { id: 'multi-p-project', name: 'Multi P Project', createdAt: 1, updatedAt: 1 };
    await dbPut(STORES.projects, project);

    const bvid = 'BV1multiP123';

    // Source P1
    const sourceP1: Source = {
      id: `source:video:bilibili:${bvid}`,
      type: 'video',
      canonicalKey: `video:bilibili:${bvid}`,
      title: 'Course Chapter 1',
      url: `https://www.bilibili.com/video/${bvid}`,
      video: { tid: 'bilibili', vid: bvid },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, sourceP1);
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${sourceP1.id}`,
      projectId: project.id,
      sourceId: sourceP1.id,
      addedAt: 1,
    });

    // Source P2
    const sourceP2: Source = {
      id: `source:video:bilibili:${bvid}_2`,
      type: 'video',
      canonicalKey: `video:bilibili:${bvid}_2`,
      title: 'Course Chapter 2',
      url: `https://www.bilibili.com/video/${bvid}?p=2`,
      video: { tid: 'bilibili', vid: `${bvid}_2` },
      createdAt: 2,
      updatedAt: 2,
    };
    await dbPut(STORES.sources, sourceP2);
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${sourceP2.id}`,
      projectId: project.id,
      sourceId: sourceP2.id,
      addedAt: 2,
    });

    // Index P1 transcript containing 'architecture'
    const transcriptP1: Transcript = {
      tid: 'bilibili',
      vid: bvid,
      lang: 'zh-CN',
      source: 'native',
      fetchedAt: 100,
      cues: [
        { idx: 0, fromMs: 45200, toMs: 50000, content: 'Welcome to architecture overview.' },
      ],
    };
    await indexSourceTranscript(sourceP1, transcriptP1, { requiredProjectId: project.id });

    // Index P2 transcript containing 'architecture'
    const transcriptP2: Transcript = {
      tid: 'bilibili',
      vid: `${bvid}_2`,
      lang: 'zh-CN',
      source: 'native',
      fetchedAt: 200,
      cues: [
        { idx: 0, fromMs: 92800, toMs: 98000, content: 'Deep dive into service architecture details.' },
      ],
    };
    await indexSourceTranscript(sourceP2, transcriptP2, { requiredProjectId: project.id });

    // Query scoped to the project
    const hits = await searchKnowledge('architecture', { projectIds: [project.id] }, 10);
    expect(hits).toHaveLength(2);

    const hitP1 = hits.find((h) => h.reference.sourceId === sourceP1.id);
    const hitP2 = hits.find((h) => h.reference.sourceId === sourceP2.id);
    expect(hitP1).toBeDefined();
    expect(hitP2).toBeDefined();

    // 1. Assert hits/references retain distinct trusted Source IDs
    expect(hitP1!.reference.sourceId).toBe(sourceP1.id);
    expect(hitP2!.reference.sourceId).toBe(sourceP2.id);

    // 2. Assert distinct trusted video identities
    expect(hitP1!.reference.video).toEqual({ tid: 'bilibili', vid: bvid });
    expect(hitP2!.reference.video).toEqual({ tid: 'bilibili', vid: `${bvid}_2` });

    // 3. Independently cite their own canonical P URL/time
    const navUrlP1 = getReferenceNavigationUrl(hitP1!.reference);
    const navUrlP2 = getReferenceNavigationUrl(hitP2!.reference);

    expect(navUrlP1).toBe(`https://www.bilibili.com/video/${bvid}?p=1&t=45`);
    expect(navUrlP2).toBe(`https://www.bilibili.com/video/${bvid}?p=2&t=92`);

    // 4. Raw citation data preserved unmutated
    expect(hitP1!.reference.url).toBe(`https://www.bilibili.com/video/${bvid}`);
    expect(hitP2!.reference.url).toBe(`https://www.bilibili.com/video/${bvid}?p=2`);

    // 5. Malformed or mismatched reference fails closed (null)
    const malformedRef: MessageReference = {
      ...hitP2!.reference,
      url: `https://www.bilibili.com/video/${bvid}`, // P1 URL with P2 video identity!
    };
    expect(getReferenceNavigationUrl(malformedRef)).toBeNull();
  });

  it('excludes malformed or missing Source.url from scoped results and references while keeping global reads intact', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const project = { id: 'urlint-project', name: 'URL integrity', createdAt: 1, updatedAt: 1 };
    await dbPut(STORES.projects, project);

    const cases: Array<{ vid: string; url: unknown; marker: string }> = [
      { vid: 'urlint-bad-string', url: 'not-a-valid-url', marker: 'urlintbadstring' },
      { vid: 'urlint-js-scheme', url: 'javascript:alert(1)', marker: 'urlintjsscheme' },
      { vid: 'urlint-missing', url: undefined, marker: 'urlintmissing' },
      { vid: 'urlint-non-string', url: 42, marker: 'urlintnonstring' },
    ];

    for (const item of cases) {
      const source: Source = {
        id: `urlint-source-${item.vid}`,
        type: 'video',
        canonicalKey: `video:youtube:${item.vid}`,
        title: `URL integrity ${item.vid}`,
        url: item.url as string,
        video: { tid: 'youtube', vid: item.vid },
        createdAt: 1,
        updatedAt: 1,
      };
      const documentId = `doc_youtube:${item.vid}`;
      const chunkId = `${documentId}_chunk_0`;
      await dbPut(STORES.sources, source);
      await dbPut(STORES.projectSources, {
        id: `${project.id}:${source.id}`,
        projectId: project.id,
        sourceId: source.id,
        addedAt: 1,
      });
      await dbPut(STORES.knowledgeDocuments, {
        id: documentId,
        sourceId: source.id,
        videoKey: `youtube:${item.vid}`,
        title: source.title,
        cuesCount: 1,
        chunksCount: 1,
        createdAt: 1,
        updatedAt: 1,
        status: 'indexed' as const,
      });
      await dbPut(STORES.knowledgeChunks, {
        id: chunkId,
        documentId,
        sourceId: source.id,
        videoKey: `youtube:${item.vid}`,
        videoTitle: source.title,
        chunkIndex: 0,
        content: item.marker,
        fromMs: 0,
        toMs: 1000,
        cueIndices: [0],
      });

      // A malformed or missing Source.url can never produce a MessageReference.
      expect(await searchKnowledge(item.marker, { projectIds: [project.id] })).toEqual([]);
      expect(await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [project.id] })).toBeNull();
      expect(await getKnowledgeChunkInScope(chunkId, { projectIds: [project.id] })).toBeNull();

      // Global APIs never build a MessageReference and stay untouched.
      expect(await searchKnowledgeChunks(item.marker)).toHaveLength(1);
      expect(await getKnowledgeChunk(chunkId)).not.toBeNull();
    }
  });

  it('keeps a legacy empty Source.url citable through scoped reads and references', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();

    const project = { id: 'legacyurl-project', name: 'Legacy URL', createdAt: 1, updatedAt: 1 };
    const source: Source = {
      id: 'legacyurl-source',
      type: 'video',
      canonicalKey: 'video:youtube:legacyurl-empty',
      title: 'Legacy empty url source',
      url: '',
      video: { tid: 'youtube', vid: 'legacyurl-empty' },
      createdAt: 1,
      updatedAt: 1,
    };
    const documentId = 'doc_youtube:legacyurl-empty';
    const chunkId = `${documentId}_chunk_0`;
    await dbPut(STORES.projects, project);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, {
      id: `${project.id}:${source.id}`,
      projectId: project.id,
      sourceId: source.id,
      addedAt: 1,
    });
    await dbPut(STORES.knowledgeDocuments, {
      id: documentId,
      sourceId: source.id,
      videoKey: 'youtube:legacyurl-empty',
      title: source.title,
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    });
    await dbPut(STORES.knowledgeChunks, {
      id: chunkId,
      documentId,
      sourceId: source.id,
      videoKey: 'youtube:legacyurl-empty',
      videoTitle: source.title,
      chunkIndex: 0,
      content: 'legacyurl empty marker',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    const hits = await searchKnowledge('legacyurl empty marker', { projectIds: [project.id] }, 10);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.reference.url).toBe('');
    expect(hits[0]!.reference.sourceId).toBe(source.id);

    const record = await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds: [project.id] });
    expect(record).not.toBeNull();
    expect(record!.reference.id).toBe(`knowledge:${chunkId}`);
    expect(record!.reference.url).toBe('');
  });

  it('keeps a valid chunk searchable through the global search', async () => {
    await indexVideoTranscript(video, 'Rust & WASM 指南', transcript);

    const hits = await searchKnowledgeChunks('memory safety');

    expect(hits).toHaveLength(1);
    expect(hits[0]?.documentId).toBe('doc_youtube:rust101');
  });

  it('rejects scoped retrieval when source and Knowledge video identities disagree', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();
    const project = { id: 'integrity-project', name: 'Integrity', createdAt: 1, updatedAt: 1 };
    const source = {
      id: 'integrity-source', type: 'video' as const, canonicalKey: 'video:youtube:video-a',
      title: 'Integrity source', url: 'https://example.test/integrity', video: { tid: 'youtube' as const, vid: 'video-a' }, createdAt: 1, updatedAt: 1,
    };
    await dbPut(STORES.projects, project);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, { id: `${project.id}:${source.id}`, projectId: project.id, sourceId: source.id, addedAt: 1 });
    await dbPut(STORES.knowledgeDocuments, { id: 'legacy-integrity-doc', sourceId: source.id, videoKey: 'youtube:video-b', title: source.title, cuesCount: 1, chunksCount: 1, createdAt: 1, updatedAt: 1, status: 'indexed' as const });
    await dbPut(STORES.knowledgeChunks, { id: 'legacy-integrity-doc_chunk_0', documentId: 'legacy-integrity-doc', sourceId: source.id, videoKey: 'youtube:video-b', videoTitle: source.title, chunkIndex: 0, content: 'integrity mismatch', fromMs: 0, toMs: 1000, cueIndices: [0] });
    expect(await searchKnowledge('integrity mismatch', { projectIds: [project.id] })).toEqual([]);
    expect(await getKnowledgeChunkInScope('legacy-integrity-doc_chunk_0', { projectIds: [project.id] })).toBeNull();
    expect(await getKnowledgeChunkWithReferenceInScope('legacy-integrity-doc_chunk_0', { projectIds: [project.id] })).toBeNull();

    await dbPut(STORES.sources, { ...source, canonicalKey: 'video:youtube:video-b' });
    expect(await searchKnowledge('integrity mismatch', { projectIds: [project.id] })).toEqual([]);
    expect(await getKnowledgeChunkInScope('legacy-integrity-doc_chunk_0', { projectIds: [project.id] })).toBeNull();
    expect(await getKnowledgeChunkWithReferenceInScope('legacy-integrity-doc_chunk_0', { projectIds: [project.id] })).toBeNull();
  });

  it('rejects failed scoped documents but preserves indexed attempted-failure Knowledge', async () => {
    await dbClear(STORES.projectSources);
    await dbClear(STORES.projects);
    await dbClear(STORES.sources);
    await clearKnowledgeBase();
    const project = { id: 'failure-scope-project', name: 'Failure scope', createdAt: 1, updatedAt: 1 };
    const source = { id: 'failure-scope-source', type: 'video' as const, canonicalKey: 'video:youtube:failure-scope', title: 'Failure source', url: 'https://example.test/failure-scope', video: { tid: 'youtube' as const, vid: 'failure-scope' }, createdAt: 1, updatedAt: 1 };
    await dbPut(STORES.projects, project);
    await dbPut(STORES.sources, source);
    await dbPut(STORES.projectSources, { id: `${project.id}:${source.id}`, projectId: project.id, sourceId: source.id, addedAt: 1 });
    const document = { id: 'failure-scope-doc', sourceId: source.id, videoKey: 'youtube:failure-scope', title: source.title, cuesCount: 1, chunksCount: 1, createdAt: 1, updatedAt: 1, status: 'failed' as const };
    const chunk = { id: 'failure-scope-doc_chunk_0', documentId: document.id, sourceId: source.id, videoKey: document.videoKey, videoTitle: source.title, chunkIndex: 0, content: 'failed scoped content', fromMs: 0, toMs: 1000, cueIndices: [0] };
    await dbPut(STORES.knowledgeDocuments, document);
    await dbPut(STORES.knowledgeChunks, chunk);
    expect(await searchKnowledge('failed scoped content', { projectIds: [project.id] })).toEqual([]);
    expect(await getKnowledgeChunkInScope(chunk.id, { projectIds: [project.id] })).toBeNull();
    expect(await getKnowledgeChunkWithReferenceInScope(chunk.id, { projectIds: [project.id] })).toBeNull();

    await dbPut(STORES.knowledgeDocuments, { ...document, status: 'indexed' as const, lastAttemptedVersion: 'attempt', errorMessage: 'retry failed' });
    expect(await searchKnowledge('failed scoped content', { projectIds: [project.id] })).toHaveLength(1);
    expect(await getKnowledgeChunkInScope(chunk.id, { projectIds: [project.id] })).toEqual(chunk);
    const recovered = await getKnowledgeChunkWithReferenceInScope(chunk.id, { projectIds: [project.id] });
    expect(recovered).not.toBeNull();
    expect(recovered!.chunk).toEqual(chunk);
    expect(recovered!.reference.id).toBe(`knowledge:${chunk.id}`);
    expect(recovered!.reference.projectId).toBe(project.id);
  });

  it('excludes a chunk whose document has a different Source owner', async () => {
    const document = {
      id: 'doc_owned-by-source-a',
      sourceId: 'source-a',
      videoKey: 'youtube:owned-by-source-a',
      title: 'Owned by source A',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    };
    await dbPut(STORES.knowledgeDocuments, document);
    await dbPut(STORES.knowledgeChunks, {
      id: 'doc_owned-by-source-a_chunk_0',
      documentId: document.id,
      sourceId: 'source-b',
      videoKey: document.videoKey,
      videoTitle: document.title,
      chunkIndex: 0,
      content: 'ownership mismatch marker',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    expect(await searchKnowledgeChunks('ownership mismatch marker')).toEqual([]);
  });

  it('excludes source-less chunks and chunks without canonical live membership', async () => {
    const orphanDocument = {
      id: 'doc_orphan-source',
      sourceId: 'missing-source',
      videoKey: 'youtube:orphan-source',
      title: 'Orphan source',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    };
    await dbPut(STORES.knowledgeDocuments, orphanDocument);
    await dbPut(STORES.knowledgeChunks, {
      id: 'doc_orphan-source_chunk_0',
      documentId: orphanDocument.id,
      sourceId: orphanDocument.sourceId,
      videoKey: orphanDocument.videoKey,
      videoTitle: orphanDocument.title,
      chunkIndex: 0,
      content: 'orphan source marker',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });

    const danglingSource: Source = {
      id: 'source:dangling',
      type: 'video',
      canonicalKey: 'video:dangling',
      title: 'Dangling source',
      url: 'https://example.test/dangling',
      video: { tid: 'youtube', vid: 'dangling' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, danglingSource);
    const danglingDocument = {
      ...orphanDocument,
      id: 'doc_dangling-source',
      sourceId: danglingSource.id,
      videoKey: 'youtube:dangling',
    };
    await dbPut(STORES.knowledgeDocuments, danglingDocument);
    await dbPut(STORES.knowledgeChunks, {
      id: 'doc_dangling-source_chunk_0',
      documentId: danglingDocument.id,
      sourceId: danglingSource.id,
      videoKey: danglingDocument.videoKey,
      videoTitle: danglingDocument.title,
      chunkIndex: 0,
      content: 'dangling membership marker',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    });
    await dbPut(STORES.projectSources, {
      id: 'not-the-canonical-id',
      projectId: 'knowledge-test-project',
      sourceId: danglingSource.id,
      addedAt: 1,
    });

    expect(await searchKnowledgeChunks('orphan source marker')).toEqual([]);
    expect(await searchKnowledgeChunks('dangling membership marker')).toEqual([]);
  });

  it('skips malformed chunks without failing global search', async () => {
    await dbPut(STORES.knowledgeChunks, {
      id: 'malformed-chunk',
      documentId: 'missing-document',
      sourceId: 'source:video:youtube:rust101',
      content: 42,
    });
    await indexVideoTranscript(video, 'Rust & WASM 指南', transcript);

    await expect(searchKnowledgeChunks('memory safety')).resolves.toHaveLength(1);
  });

  it('does not let the compatibility wrapper create unowned knowledge', async () => {
    await clearKnowledgeBase();
    await expect(indexVideoTranscript(
      { tid: 'youtube', vid: 'missing-source' },
      'Unowned',
      { ...transcript, vid: 'missing-source' },
    )).rejects.toThrow('Source not found');
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it('records source-owned failures with the persisted Source id', async () => {
    const source = {
      id: 'source:video:youtube:rust101', type: 'video' as const,
      canonicalKey: 'video:youtube:rust101', title: 'Failure source',
      url: 'https://youtube.com/watch?v=rust101', video,
      createdAt: 1, updatedAt: 1,
    };
    const doc = await recordSourceKnowledgeFailure(source, new Error('index failed'), 'v-failure');
    expect(doc.status).toBe('failed');
    expect(doc.sourceId).toBe(source.id);
    expect((await getKnowledgeDocument(doc.id))?.sourceId).toBe(source.id);
  });

  it('rejects a caller Source whose transcript does not match the persisted Source without writing', async () => {
    const mismatchedPersistedSource: Source = {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:other-video',
      title: 'Mismatched persisted source',
      url: 'https://example.test/other-video',
      video: { tid: 'youtube', vid: 'other-video' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, mismatchedPersistedSource);
    const callerSource = { ...mismatchedPersistedSource, title: 'Caller metadata must not win' };

    await expect(indexSourceTranscript(callerSource, transcript))
      .rejects.toThrow('does not match transcript');
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it('rejects source failure when the indexed document belongs to another Source', async () => {
    const otherSource: Source = {
      id: 'source:video:youtube:other-owner',
      type: 'video',
      canonicalKey: 'video:youtube:other-owner',
      title: 'Other owner',
      url: 'https://example.test/other-owner',
      video: { tid: 'youtube', vid: 'other-owner' },
      createdAt: 1,
      updatedAt: 1,
    };
    await dbPut(STORES.sources, otherSource);
    await dbPut(STORES.projectSources, {
      id: 'knowledge-test-project:source:video:youtube:other-owner',
      projectId: 'knowledge-test-project',
      sourceId: otherSource.id,
      addedAt: 1,
    });
    const conflictingDocument = {
      id: 'doc_youtube:rust101',
      sourceId: otherSource.id,
      videoKey: 'youtube:rust101',
      title: 'Other owner document',
      url: otherSource.url,
      cuesCount: 1,
      chunksCount: 0,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
      transcriptVersion: 'original',
    };
    await dbPut(STORES.knowledgeDocuments, conflictingDocument);

    const source: Source = {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Rust source',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    };
    await expect(recordSourceKnowledgeFailure(source, new Error('failed'), 'attempted'))
      .rejects.toThrow('owned by a different Source');
    expect(await getKnowledgeDocument(conflictingDocument.id)).toEqual(conflictingDocument);
  });

  it('rejects indexing when the existing document and chunks belong to another Source', async () => {
    const sourceB: Source = {
      id: 'source:video:youtube:rust101:source-b',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Source B',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 2,
      updatedAt: 2,
    };
    await dbClear(STORES.sources);
    await dbPut(STORES.sources, sourceB);
    await dbClear(STORES.projectSources);
    await dbPut(STORES.projectSources, {
      id: `knowledge-test-project:${sourceB.id}`,
      projectId: 'knowledge-test-project',
      sourceId: sourceB.id,
      addedAt: 2,
    });

    try {
      const foreignDocument = {
        id: 'doc_youtube:rust101',
        sourceId: 'source-a',
        videoKey: 'youtube:rust101',
        title: 'Source A document',
        url: 'https://example.test/source-a',
        cuesCount: 1,
        chunksCount: 1,
        createdAt: 1,
        updatedAt: 1,
        status: 'indexed' as const,
        transcriptVersion: 'source-a-version',
      };
      const foreignChunk = {
        id: `${foreignDocument.id}_chunk_0`,
        documentId: foreignDocument.id,
        sourceId: 'source-a',
        videoKey: 'youtube:rust101',
        videoTitle: 'Source A document',
        chunkIndex: 0,
        content: 'Source A transcript content',
        fromMs: 0,
        toMs: 1000,
        cueIndices: [0],
      };
      await dbPut(STORES.knowledgeDocuments, foreignDocument);
      await dbPut(STORES.knowledgeChunks, foreignChunk);

      await expect(indexSourceTranscript(sourceB, transcript))
        .rejects.toThrow('owned by a different Source');
      expect(await getKnowledgeDocument(foreignDocument.id)).toEqual(foreignDocument);
      expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([foreignChunk]);
    } finally {
      await dbClear(STORES.sources);
      await dbPut(STORES.sources, {
        id: 'source:video:youtube:rust101',
        type: 'video' as const,
        canonicalKey: 'video:youtube:rust101',
        title: 'Persisted Rust Tutorial',
        url: 'https://youtube.com/watch?v=rust101',
        video,
        createdAt: 1,
        updatedAt: 1,
      });
      await dbClear(STORES.projectSources);
      await dbPut(STORES.projectSources, {
        id: 'knowledge-test-project:source:video:youtube:rust101',
        projectId: 'knowledge-test-project',
        sourceId: 'source:video:youtube:rust101',
        addedAt: 1,
      });
    }
  });

  it('rejects a foreign chunk occupying a generated id without writing the target document', async () => {
    const foreignChunk = {
      id: 'doc_youtube:rust101_chunk_0',
      documentId: 'doc_foreign-video',
      sourceId: 'source:foreign-video',
      videoKey: 'youtube:foreign-video',
      videoTitle: 'Foreign video',
      chunkIndex: 0,
      content: 'Foreign chunk must remain untouched',
      fromMs: 10,
      toMs: 20,
      cueIndices: [7],
    };
    await dbPut(STORES.knowledgeChunks, foreignChunk);

    const source: Source = {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Rust source',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    };

    await expect(indexSourceTranscript(source, transcript))
      .rejects.toThrow('not owned by Source');
    expect(await getKnowledgeDocument('doc_youtube:rust101')).toBeNull();
    expect(await getKnowledgeChunk(foreignChunk.id)).toEqual(foreignChunk);
  });

  it('rejects the compatibility wrapper when video and transcript identities differ', async () => {
    await expect(indexVideoTranscript(
      { tid: 'youtube', vid: 'different-video' },
      'Wrong video',
      transcript,
    )).rejects.toThrow('does not match transcript identity');
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it('rejects source indexing when the Source has no ProjectSource membership', async () => {
    const { dbClear } = await import('../db');
    const { indexSourceTranscript } = await import('./knowledge');
    await dbClear(STORES.projectSources);
    const source = {
      id: 'source:video:youtube:rust101', type: 'video' as const,
      canonicalKey: 'video:youtube:rust101', title: 'Unattached',
      url: 'https://youtube.com/watch?v=rust101', video,
      createdAt: 1, updatedAt: 1,
    };
    await expect(indexSourceTranscript(source, transcript)).rejects.toThrow('not attached to a Project');
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it('does not authorize source-owned indexing or failure writes through a noncanonical membership id', async () => {
    await dbClear(STORES.projectSources);
    await dbPut(STORES.projectSources, {
      id: 'not-the-canonical-id',
      projectId: 'knowledge-test-project',
      sourceId: 'source:video:youtube:rust101',
      addedAt: 1,
    });

    const source: Source = {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Rust source',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    };

    await expect(indexSourceTranscript(source, transcript)).rejects.toThrow('not attached to a Project');
    await expect(recordSourceKnowledgeFailure(source, new Error('index failed')))
      .rejects.toThrow('not attached to a Project');
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it.each([
    ['B bad tuple', async () => {
      await dbDelete(STORES.projectSources, 'knowledge-test-project:source:video:youtube:rust101');
      await dbPut(STORES.projectSources, {
        id: 'bad-membership-id',
        projectId: 'knowledge-test-project',
        sourceId: 'source:video:youtube:rust101',
        addedAt: 1,
      });
    }, 'not attached to a Project'],
    ['C non-finite addedAt', async () => {
      await dbPut(STORES.projectSources, {
        id: 'knowledge-test-project:source:video:youtube:rust101',
        projectId: 'knowledge-test-project',
        sourceId: 'source:video:youtube:rust101',
        addedAt: Number.NaN,
      });
    }, 'not attached to a Project'],
    ['D missing Project', async () => {
      await dbPut(STORES.projectSources, {
        id: 'missing-project:source:video:youtube:rust101',
        projectId: 'missing-project',
        sourceId: 'source:video:youtube:rust101',
        addedAt: 1,
      });
      await dbDelete(STORES.projectSources, 'knowledge-test-project:source:video:youtube:rust101');
    }, 'not attached to a Project'],
    ['E missing Source', async () => {
      await dbDelete(STORES.sources, 'source:video:youtube:rust101');
    }, 'Source not found'],
  ])('rejects both Knowledge writes for ineffective membership: %s', async (_label, arrange, expectedError) => {
    await arrange();
    const source: Source = {
      id: 'source:video:youtube:rust101',
      type: 'video',
      canonicalKey: 'video:youtube:rust101',
      title: 'Rust source',
      url: 'https://youtube.com/watch?v=rust101',
      video,
      createdAt: 1,
      updatedAt: 1,
    };

    await expect(indexSourceTranscript(source, transcript)).rejects.toThrow(expectedError);
    await expect(recordSourceKnowledgeFailure(source, new Error('failure'))).rejects.toThrow(expectedError);
    expect(await dbGetAll(STORES.knowledgeDocuments)).toEqual([]);
    expect(await dbGetAll(STORES.knowledgeChunks)).toEqual([]);
  });

  it('global search uses durable membership existence while preserving B-E and source-output exclusions', async () => {
    const projectId = 'knowledge-test-project';
    const cases = [
      { key: 'effective-a', sourceId: 'source:effective-a', membershipId: `${projectId}:source:effective-a`, projectId, addedAt: 1, sourceExists: true, projectExists: true, marker: 'markeralpha' },
      { key: 'effective-b', sourceId: 'source:effective-b', membershipId: 'bad-effective-b', projectId, addedAt: 1, sourceExists: true, projectExists: true, marker: 'markerbravo' },
      { key: 'effective-c', sourceId: 'source:effective-c', membershipId: `${projectId}:source:effective-c`, projectId, addedAt: Number.NaN, sourceExists: true, projectExists: true, marker: 'markercarbon' },
      { key: 'effective-d', sourceId: 'source:effective-d', membershipId: `missing-project:source:effective-d`, projectId: 'missing-project', addedAt: 1, sourceExists: true, projectExists: false, marker: 'markerdelta' },
      { key: 'effective-e', sourceId: 'source:effective-e', membershipId: `${projectId}:source:effective-e`, projectId, addedAt: 1, sourceExists: false, projectExists: true, marker: 'markerecho' },
      { key: 'effective-f', sourceId: 'source:effective-f', membershipId: 'damaged-project:source:effective-f', projectId: 'damaged-project', addedAt: 1, sourceExists: true, projectExists: false, marker: 'markerfoxtrot' },
      { key: 'effective-g', sourceId: 'source:effective-g', membershipId: 'damaged-source-project:source:effective-g', projectId: 'damaged-source-project', addedAt: 1, sourceExists: true, projectExists: true, marker: 'markergolf' },
    ];
    for (const item of cases) {
      if (item.sourceExists) {
        await dbPut(STORES.sources, item.key === 'effective-g' ? {
          id: item.sourceId,
          type: 'video',
          canonicalKey: `video:youtube:${item.key}`,
          title: '',
          url: `https://example.test/${item.key}`,
        } : {
          id: item.sourceId,
          type: 'video',
          canonicalKey: `video:youtube:${item.key}`,
          title: item.key,
          url: `https://example.test/${item.key}`,
          video: { tid: 'youtube', vid: item.key },
          createdAt: 1,
          updatedAt: 1,
        });
      }
      if (item.key === 'effective-f') {
        await dbPut(STORES.projects, { id: item.projectId, name: '', createdAt: Number.NaN, updatedAt: Number.NaN });
      } else if (item.key === 'effective-g') {
        await dbPut(STORES.projects, { id: item.projectId, name: 'Damaged source project', createdAt: 1, updatedAt: 1 });
      }
      await dbPut(STORES.projectSources, {
        id: item.membershipId,
        projectId: item.projectId,
        sourceId: item.sourceId,
        addedAt: item.addedAt,
      });
      await dbPut(STORES.knowledgeDocuments, {
        id: `doc_${item.key}`,
        sourceId: item.sourceId,
        videoKey: `youtube:${item.key}`,
        title: item.key,
        cuesCount: 1,
        chunksCount: 1,
        createdAt: 1,
        updatedAt: 1,
        status: 'indexed' as const,
      });
      await dbPut(STORES.knowledgeChunks, {
        id: `doc_${item.key}_chunk_0`,
        documentId: `doc_${item.key}`,
        sourceId: item.sourceId,
        videoKey: `youtube:${item.key}`,
        videoTitle: item.key,
        chunkIndex: 0,
        content: item.marker,
        fromMs: 0,
        toMs: 1000,
        cueIndices: [0],
      });
    }

    expect(await searchKnowledgeChunks('markeralpha')).toHaveLength(1);
    expect(await searchKnowledgeChunks('markerbravo')).toEqual([]);
    expect(await searchKnowledgeChunks('markercarbon')).toEqual([]);
    expect(await searchKnowledgeChunks('markerdelta')).toEqual([]);
    expect(await searchKnowledgeChunks('markerecho')).toEqual([]);
    expect(await searchKnowledgeChunks('markerfoxtrot')).toHaveLength(1);
    expect(await searchKnowledgeChunks('markergolf')).toEqual([]);
  });

  it('keeps a fully valid legacy Source with an empty URL searchable', async () => {
    const legacySource: Source = {
      id: 'source:video:youtube:legacy-empty-url',
      type: 'video',
      canonicalKey: 'video:youtube:legacy-empty-url',
      title: 'Legacy source',
      url: '',
      video: { tid: 'youtube', vid: 'legacy-empty-url' },
      createdAt: 1,
      updatedAt: 1,
    };
    const document = {
      id: 'doc_youtube:legacy-empty-url',
      sourceId: legacySource.id,
      videoKey: 'youtube:legacy-empty-url',
      title: legacySource.title,
      url: '',
      cuesCount: 1,
      chunksCount: 1,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed' as const,
    };
    const chunk = {
      id: `${document.id}_chunk_0`,
      documentId: document.id,
      sourceId: legacySource.id,
      videoKey: document.videoKey,
      videoTitle: document.title,
      chunkIndex: 0,
      content: 'legacy empty URL searchable marker',
      fromMs: 0,
      toMs: 1000,
      cueIndices: [0],
    };

    await dbPut(STORES.sources, legacySource);
    await dbPut(STORES.knowledgeDocuments, document);
    await dbPut(STORES.knowledgeChunks, chunk);
    await dbPut(STORES.projectSources, {
      id: `knowledge-test-project:${legacySource.id}`,
      projectId: 'knowledge-test-project',
      sourceId: legacySource.id,
      addedAt: 1,
    });

    const hits = await searchKnowledgeChunks('legacy empty URL searchable marker');

    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({
      documentId: document.id,
      sourceId: legacySource.id,
    });
  });

  it('deletes document and its chunks', async () => {
    const doc = await indexVideoTranscript(video, 'Rust Tutorial', transcript);
    await deleteKnowledgeDocument(doc.id);

    const stats = await getKnowledgeStats();
    expect(stats.documentsCount).toBe(0);
    expect(stats.chunksCount).toBe(0);

    const searchHits = await searchKnowledgeChunks('Rust');
    expect(searchHits).toHaveLength(0);
  });

  it('replaces stale chunks, preserves createdAt, and supports zero chunks', async () => {
    const first = await indexVideoTranscript(video, 'First title', transcript);
    const firstChunk = await getKnowledgeChunk(`${first.id}_chunk_0`);
    expect(firstChunk).not.toBeNull();

    const emptyTranscript: Transcript = { ...transcript, cues: [] };
    const second = await indexVideoTranscript(video, 'Empty title', emptyTranscript);

    expect(second.createdAt).toBe(first.createdAt);
    expect(second.chunksCount).toBe(0);
    expect(await getKnowledgeChunk(`${first.id}_chunk_0`)).toBeNull();
    expect(await getKnowledgeDocument(first.id)).toEqual(second);
    expect(await getKnowledgeStats()).toEqual({ documentsCount: 1, chunksCount: 0 });
  });

  it('serializes concurrent rebuild and clear operations', async () => {
    const first = await indexVideoTranscript(video, 'Initial', transcript);
    const rebuild = indexVideoTranscript(video, 'Rebuilt', {
      ...transcript,
      cues: [{ idx: 9, fromMs: 0, toMs: 1000, content: 'rebuilt marker' }],
    });
    const clear = clearKnowledgeBase();
    await Promise.all([rebuild, clear]);

    expect(await getKnowledgeDocument(first.id)).toBeNull();
    expect(await getKnowledgeStats()).toEqual({ documentsCount: 0, chunksCount: 0 });
  });

  describe('indexSourceTranscript with requiredProjectId precondition', () => {
    it('validates exact ProjectSource membership in the write transaction and rejects when revoked, even if source belongs to another project', async () => {
      const source: Source = {
        id: 'source:video:youtube:multi-project-source',
        type: 'video',
        canonicalKey: 'video:youtube:multi-project-source',
        title: 'Multi Project Source',
        url: 'https://youtube.com/watch?v=multi-project-source',
        video: { tid: 'youtube', vid: 'multi-project-source' },
        createdAt: 1,
        updatedAt: 1,
      };
      await dbPut(STORES.sources, source);
      await dbPut(STORES.projects, { id: 'project-A', name: 'Project A', createdAt: 1, updatedAt: 1 });
      await dbPut(STORES.projects, { id: 'project-B', name: 'Project B', createdAt: 1, updatedAt: 1 });

      // Add to Project B only initially
      await dbPut(STORES.projectSources, {
        id: 'project-B:source:video:youtube:multi-project-source',
        projectId: 'project-B',
        sourceId: source.id,
        addedAt: 1,
      });

      const multiTranscript: Transcript = {
        tid: 'youtube',
        vid: 'multi-project-source',
        lang: 'en',
        source: 'native',
        fetchedAt: 1,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'multi content' }],
      };

      // Calling indexSourceTranscript with requiredProjectId: 'project-A' must fail without knowledge mutation
      await expect(
        indexSourceTranscript(source, multiTranscript, { requiredProjectId: 'project-A' }),
      ).rejects.toThrow(RequiredProjectMembershipRevokedError);

      expect(await getKnowledgeDocument('doc_youtube:multi-project-source')).toBeNull();

      // Now add membership to project-A as well
      await dbPut(STORES.projectSources, {
        id: 'project-A:source:video:youtube:multi-project-source',
        projectId: 'project-A',
        sourceId: source.id,
        addedAt: 2,
      });

      // Now it succeeds
      const doc = await indexSourceTranscript(source, multiTranscript, { requiredProjectId: 'project-A' });
      expect(doc).not.toBeNull();
      expect(doc.sourceId).toBe(source.id);
    });

    it('rejects with RequiredProjectMembershipRevokedError when target project is deleted before commit', async () => {
      const source: Source = {
        id: 'source:video:youtube:multi-deleted-proj',
        type: 'video',
        canonicalKey: 'video:youtube:multi-deleted-proj',
        title: 'Source In Deleted Proj',
        url: 'https://youtube.com/watch?v=multi-deleted-proj',
        video: { tid: 'youtube', vid: 'multi-deleted-proj' },
        createdAt: 1,
        updatedAt: 1,
      };
      await dbPut(STORES.sources, source);
      await dbPut(STORES.projects, { id: 'project-B-survives', name: 'Project B', createdAt: 1, updatedAt: 1 });
      // s belongs to B
      await dbPut(STORES.projectSources, {
        id: 'project-B-survives:source:video:youtube:multi-deleted-proj',
        projectId: 'project-B-survives',
        sourceId: source.id,
        addedAt: 1,
      });

      const multiTranscript: Transcript = {
        tid: 'youtube',
        vid: 'multi-deleted-proj',
        lang: 'en',
        source: 'native',
        fetchedAt: 1,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'deleted project test' }],
      };

      // project-A does NOT exist in DB
      await expect(
        indexSourceTranscript(source, multiTranscript, { requiredProjectId: 'project-A-deleted' }),
      ).rejects.toThrow(RequiredProjectMembershipRevokedError);

      expect(await getKnowledgeDocument('doc_youtube:multi-deleted-proj')).toBeNull();
    });
  });
});
