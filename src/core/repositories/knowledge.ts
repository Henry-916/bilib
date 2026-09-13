import {
  dbCount,
  dbGet,
  dbGetByIndex,
  dbGetAll,
  dbTransaction,
  STORES,
} from '../db';
import {
  formatTimestamp,
  videoKey as makeVideoKey,
  type Cue,
  type Transcript,
  type VideoRef,
} from '../transcript';
import type { Source } from '../domain';

export interface KnowledgeDocument {
  id: string; // `doc_${videoKey}`
  sourceId: string;
  videoKey: string;
  title: string;
  url?: string;
  lang?: string;
  cuesCount: number;
  chunksCount: number;
  createdAt: number;
  updatedAt: number;
  status: 'indexed' | 'failed';
  transcriptVersion?: string;
  lastAttemptedVersion?: string;
  errorMessage?: string;
}

export interface KnowledgeChunk {
  id: string; // `${documentId}_chunk_${index}`
  documentId: string;
  sourceId: string;
  videoKey: string;
  videoTitle: string;
  chunkIndex: number;
  content: string;
  fromMs: number;
  toMs: number;
  cueIndices: number[];
}

let knowledgeMutationTail: Promise<void> = Promise.resolve();

function serializeKnowledgeMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const run = knowledgeMutationTail.then(mutation, mutation);
  knowledgeMutationTail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function chunkTranscript(
  documentId: string,
  videoKey: string,
  videoTitle: string,
  cues: Cue[],
  targetChunkChars = 600,
  sourceId = '',
): KnowledgeChunk[] {
  const chunks: KnowledgeChunk[] = [];
  let currentCues: Cue[] = [];
  let currentChars = 0;

  const flush = () => {
    if (currentCues.length === 0) return;
    const fromMs = currentCues[0]!.fromMs;
    const toMs = currentCues[currentCues.length - 1]!.toMs;
    const content = currentCues
      .map((c) => `[${formatTimestamp(c.fromMs)}] ${c.content}`)
      .join(' ');
    const cueIndices = currentCues.map((c) => c.idx);

    chunks.push({
      id: `${documentId}_chunk_${chunks.length}`,
      documentId,
      sourceId,
      videoKey,
      videoTitle,
      chunkIndex: chunks.length,
      content,
      fromMs,
      toMs,
      cueIndices,
    });
    currentCues = [];
    currentChars = 0;
  };

  for (const cue of cues) {
    currentCues.push(cue);
    currentChars += cue.content.length;
    if (currentChars >= targetChunkChars) {
      flush();
    }
  }
  flush();

  return chunks;
}

export function tokenizeText(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens: string[] = [];
  const words = lower.match(/[a-z0-9_]+/g) || [];
  tokens.push(...words);
  const cjkChars = lower.match(/[\u4e00-\u9fa5]/g) || [];
  tokens.push(...cjkChars);
  for (let i = 0; i < cjkChars.length - 1; i++) {
    const a = cjkChars[i];
    const b = cjkChars[i + 1];
    if (a && b) {
      tokens.push(a + b);
    }
  }
  return tokens;
}

export function scoreChunk(chunk: KnowledgeChunk, queryTokens: string[]): number {
  if (queryTokens.length === 0) return 0;
  let score = 0;
  const contentLower = chunk.content.toLowerCase();
  const titleLower = chunk.videoTitle.toLowerCase();

  for (const token of queryTokens) {
    if (!token) continue;
    let idx = 0;
    let occurrences = 0;
    while ((idx = contentLower.indexOf(token, idx)) !== -1) {
      occurrences++;
      idx += token.length;
    }
    score += occurrences * (token.length > 1 ? 2 : 1);

    if (titleLower.includes(token)) {
      score += 5 * (token.length > 1 ? 2 : 1);
    }
  }

  return score;
}

export function computeTranscriptVersion(transcript: Transcript): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x27d4eb2f;

  const update = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ code, 0x01000193);
      h2 = Math.imul(h2 ^ ((code >> 8) | (code << 8)), 0x5bd1e995);
    }
  };

  update(transcript.lang);
  update(transcript.source);
  update(String(transcript.cues.length));

  for (let i = 0; i < transcript.cues.length; i++) {
    const cue = transcript.cues[i]!;
    update(`${cue.idx}:${cue.fromMs}-${cue.toMs}:${cue.content};`);
  }

  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `v1_${transcript.lang}_${transcript.cues.length}_${hex1}${hex2}`;
}

export type SourceIndexOptions = { transcriptVersion?: string };

export async function indexSourceTranscript(
  source: Source,
  transcript: Transcript,
  options?: SourceIndexOptions,
): Promise<KnowledgeDocument> {
  // Validate the caller's identity without trusting its metadata for the write.
  assertSourceMatchesTranscript(source, transcript);
  return serializeKnowledgeMutation(() => indexSourceTranscriptMutation(source, transcript, options));
}

function indexSourceTranscriptMutation(
  source: Source,
  transcript: Transcript,
  options?: SourceIndexOptions,
): Promise<KnowledgeDocument> {
  const transcriptVersion = options?.transcriptVersion ?? computeTranscriptVersion(transcript);
  const now = Date.now();

  return dbTransaction<KnowledgeDocument>(
    [STORES.sources, STORES.projectSources, STORES.projects, STORES.knowledgeDocuments, STORES.knowledgeChunks],
    'readwrite',
    (transaction, complete, fail) => {
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const projects = transaction.objectStore(STORES.projects);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunksStore = transaction.objectStore(STORES.knowledgeChunks);
      const sourceRequest = sources.get(source.id);
      sourceRequest.onsuccess = () => {
        try {
          const persistedSource = sourceRequest.result as Source | undefined;
          if (!persistedSource) {
            fail(new Error(`Source not found: ${source.id}`));
            return;
          }
          const vKey = validateSourceForVideo(persistedSource, transcript);
          const docId = `doc_${vKey}`;
          const chunks = chunkTranscript(docId, vKey, persistedSource.title, transcript.cues, 600, persistedSource.id);
          hasValidProjectMembershipInTransaction(memberships, projects, persistedSource.id, (hasMembership) => {
            try {
              if (!hasMembership) {
                fail(new Error(`Source is not attached to a Project: ${persistedSource.id}`));
                return;
              }
              normalizeSourceDocumentsInTransaction(
                documents,
                chunksStore,
                persistedSource.id,
                docId,
                () => {
                  const existingRequest = documents.get(docId);
                  existingRequest.onsuccess = () => {
                    try {
                      const existing = existingRequest.result as KnowledgeDocument | undefined;
                      if (
                        existing &&
                        (typeof existing.sourceId !== 'string' ||
                          existing.sourceId.trim().length === 0 ||
                          existing.sourceId !== persistedSource.id ||
                          existing.videoKey !== vKey)
                      ) {
                        fail(new Error(`Knowledge document is owned by a different Source: ${docId}`));
                        return;
                      }
                      readChunksByDocumentIdInTransaction(chunksStore, docId, (existingChunks) => {
                        try {
                          assertChunksBelongToSource(existingChunks, persistedSource.id, docId);
                          inspectGeneratedChunkIdsInTransaction(
                            chunksStore,
                            chunks,
                            docId,
                            persistedSource.id,
                            () => {
                              try {
                                const doc: KnowledgeDocument = {
                                  id: docId,
                                  sourceId: persistedSource.id,
                                  videoKey: vKey,
                                  title: persistedSource.title,
                                  url: persistedSource.url,
                                  lang: transcript.lang,
                                  cuesCount: transcript.cues.length,
                                  chunksCount: chunks.length,
                                  createdAt: existing?.createdAt ?? now,
                                  updatedAt: now,
                                  status: 'indexed',
                                  transcriptVersion,
                                  errorMessage: undefined,
                                  lastAttemptedVersion: undefined,
                                };
                                deleteChunksInTransaction(chunksStore, docId, () => {
                                  try {
                                    documents.put(doc);
                                    for (const chunk of chunks) chunksStore.put(chunk);
                                    complete(doc);
                                  } catch (error) {
                                    fail(error);
                                  }
                                }, fail);
                              } catch (error) {
                                fail(error);
                              }
                            },
                            fail,
                          );
                        } catch (error) {
                          fail(error);
                        }
                      }, fail);
                    } catch (error) {
                      fail(error);
                    }
                  };
                  existingRequest.onerror = () => fail(existingRequest.error);
                },
                fail,
              );
            } catch (error) {
              fail(error);
            }
          }, fail);
        } catch (error) {
          fail(error);
        }
      };
      sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect source'));
    },
  );
}

async function getPersistedSourceByVideo(video: VideoRef): Promise<Source | null> {
  const vKey = normalizedVideoKey(video);
  const matches = await dbGetByIndex<Source>(
    STORES.sources,
    'by_canonicalKey',
    `video:${vKey}`,
  );
  return matches[0] ?? null;
}

export async function indexVideoTranscript(
  video: VideoRef,
  title: string,
  transcript: Transcript,
  url?: string,
  options?: { transcriptVersion?: string },
): Promise<KnowledgeDocument> {
  // These arguments remain for the legacy API; durable Source metadata wins.
  void title;
  void url;
  assertVideoMatchesTranscript(video, transcript);
  return serializeKnowledgeMutation(async () => {
    const source = await getPersistedSourceByVideo(video);
    if (!source) throw new Error(`Source not found for video ${video.tid}:${video.vid}`);
    return indexSourceTranscriptMutation(source, transcript, options);
  });
}

export async function recordKnowledgeFailure(
  video: VideoRef,
  title: string,
  error: unknown,
  transcriptVersion?: string,
  url?: string,
): Promise<KnowledgeDocument> {
  // These arguments remain for the legacy API; durable Source metadata wins.
  void title;
  void url;
  const source = await getPersistedSourceByVideo(video);
  if (!source) throw new Error(`Source not found for video ${video.tid}:${video.vid}`);
  return recordSourceKnowledgeFailure(source, error, transcriptVersion);
}

export async function recordSourceKnowledgeFailure(
  source: Source,
  error: unknown,
  transcriptVersion?: string,
): Promise<KnowledgeDocument> {
  const now = Date.now();
  const errorMessage = error instanceof Error ? error.message : String(error);

  return serializeKnowledgeMutation(() => dbTransaction<KnowledgeDocument>(
    [STORES.sources, STORES.projectSources, STORES.projects, STORES.knowledgeDocuments, STORES.knowledgeChunks],
    'readwrite',
    (transaction, complete, fail) => {
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const projects = transaction.objectStore(STORES.projects);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunksStore = transaction.objectStore(STORES.knowledgeChunks);
      const sourceRequest = sources.get(source.id);
      sourceRequest.onsuccess = () => {
        try {
          const persistedSource = sourceRequest.result as Source | undefined;
          if (!persistedSource) { fail(new Error(`Source not found: ${source.id}`)); return; }
          const vKey = validatePersistedSource(persistedSource);
          const docId = `doc_${vKey}`;
          hasValidProjectMembershipInTransaction(memberships, projects, persistedSource.id, (hasMembership) => {
            try {
              if (!hasMembership) {
                fail(new Error(`Source is not attached to a Project: ${persistedSource.id}`));
                return;
              }
              readDocumentsBySourceIdInTransaction(documents, persistedSource.id, (sourceDocuments) => {
                try {
                  const indexedDocument = sourceDocuments.find((document) => document.status === 'indexed');
                  const canonicalRequest = documents.get(docId);
                  canonicalRequest.onsuccess = () => {
                    try {
                      const canonicalDocument = canonicalRequest.result as KnowledgeDocument | undefined;
                      if (canonicalDocument && (canonicalDocument.sourceId !== persistedSource.id || canonicalDocument.videoKey !== vKey)) {
                        fail(new Error(`Knowledge document is owned by a different Source: ${docId}`));
                        return;
                      }
                      const targetDocument = indexedDocument ?? canonicalDocument;
                      if (targetDocument) {
                        readChunksByDocumentIdInTransaction(chunksStore, targetDocument.id, (existingChunks) => {
                          try {
                            assertChunksBelongToSource(existingChunks, persistedSource.id, targetDocument.id);
                            if (targetDocument.status === 'indexed') {
                              const updatedDocument: KnowledgeDocument = {
                                ...targetDocument,
                                lastAttemptedVersion: transcriptVersion,
                                errorMessage,
                              };
                              documents.put(updatedDocument);
                              complete(updatedDocument);
                              return;
                            }
                            const failedDocument: KnowledgeDocument = {
                              id: docId,
                              sourceId: persistedSource.id,
                              videoKey: vKey,
                              title: persistedSource.title,
                              url: persistedSource.url,
                              lang: targetDocument.lang,
                              cuesCount: targetDocument.cuesCount,
                              chunksCount: targetDocument.chunksCount,
                              createdAt: targetDocument.createdAt,
                              updatedAt: targetDocument.updatedAt,
                              status: 'failed',
                              transcriptVersion,
                              errorMessage,
                            };
                            documents.put(failedDocument);
                            complete(failedDocument);
                          } catch (error) {
                            fail(error);
                          }
                        }, fail);
                        return;
                      }
                      const failedDocument: KnowledgeDocument = {
                        id: docId,
                        sourceId: persistedSource.id,
                        videoKey: vKey,
                        title: persistedSource.title,
                        url: persistedSource.url,
                        lang: undefined,
                        cuesCount: 0,
                        chunksCount: 0,
                        createdAt: now,
                        updatedAt: now,
                        status: 'failed',
                        transcriptVersion,
                        errorMessage,
                      };
                      documents.put(failedDocument);
                      complete(failedDocument);
                    } catch (error) {
                      fail(error);
                    }
                  };
                  canonicalRequest.onerror = () => fail(canonicalRequest.error);
                } catch (error) {
                  fail(error);
                }
              }, fail);
            } catch (error) {
              fail(error);
            }
          }, fail);
        } catch (error) {
          fail(error);
        }
      };
      sourceRequest.onerror = () => fail(sourceRequest.error ?? new Error('Unable to inspect source'));
    },
  ));
}

function normalizedVideoKey(video: VideoRef): string {
  const vid = video.vid.trim();
  if (!vid) throw new Error('Video id must not be empty');
  return makeVideoKey(video.tid, vid);
}

function validatePersistedSource(source: Source): string {
  if (source.type !== 'video' || !source.video) {
    throw new Error(`Source has no video identity: ${source.id}`);
  }
  const vKey = normalizedVideoKey(source.video);
  if (source.canonicalKey !== `video:${vKey}`) {
    throw new Error(`Source canonical key does not match its video identity: ${source.id}`);
  }
  return vKey;
}

function validateSourceForVideo(source: Source, transcript: Transcript): string {
  const vKey = validatePersistedSource(source);
  const transcriptKey = normalizedVideoKey(transcript);
  if (vKey !== transcriptKey) {
    throw new Error(`Source video does not match transcript: ${source.id}`);
  }
  return vKey;
}

function assertSourceMatchesTranscript(source: Source, transcript: Transcript): void {
  if (source.type !== 'video' || !source.video) {
    throw new Error(`Source has no video identity: ${source.id}`);
  }
  const sourceKey = normalizedVideoKey(source.video);
  const transcriptKey = normalizedVideoKey(transcript);
  if (sourceKey !== transcriptKey || source.canonicalKey !== `video:${sourceKey}`) {
    throw new Error(`Source does not match transcript identity: ${source.id}`);
  }
}

function assertVideoMatchesTranscript(video: VideoRef, transcript: Transcript): void {
  if (normalizedVideoKey(video) !== normalizedVideoKey(transcript)) {
    throw new Error('Video does not match transcript identity');
  }
}

export async function getKnowledgeDocument(documentId: string): Promise<KnowledgeDocument | null> {
  return dbGet<KnowledgeDocument>(STORES.knowledgeDocuments, documentId);
}

export async function listKnowledgeDocuments(): Promise<KnowledgeDocument[]> {
  const docs = await dbGetAll<KnowledgeDocument>(STORES.knowledgeDocuments);
  docs.sort((a, b) => b.updatedAt - a.updatedAt);
  return docs;
}

export function deleteKnowledgeDocument(documentId: string): Promise<void> {
  return serializeKnowledgeMutation(
    () =>
      dbTransaction(
        [STORES.knowledgeDocuments, STORES.knowledgeChunks],
        'readwrite',
        (transaction, complete, fail) => {
          const documents = transaction.objectStore(STORES.knowledgeDocuments);
          const chunks = transaction.objectStore(STORES.knowledgeChunks);
          documents.delete(documentId);
          deleteChunksInTransaction(chunks, documentId, () => complete(undefined), fail);
        },
      ),
  );
}

export async function getKnowledgeChunk(chunkId: string): Promise<KnowledgeChunk | null> {
  return dbGet<KnowledgeChunk>(STORES.knowledgeChunks, chunkId);
}

export async function searchKnowledgeChunks(
  query: string,
  limit = 5,
): Promise<Array<KnowledgeChunk & { score: number }>> {
  const q = query.trim();
  if (!q) return [];

  const tokens = tokenizeText(q);
  if (tokens.length === 0) return [];

  const { chunks: allChunks, documents, sources, memberships, projects } =
    await readKnowledgeSearchRecords();
  const documentsById = new Map<string, KnowledgeDocument>();
  for (const document of documents) {
    if (isWellFormedKnowledgeDocument(document)) {
      documentsById.set(document.id, document);
    }
  }
  const sourcesById = new Map<string, Source>();
  for (const source of sources) {
    if (isUsableKnowledgeSource(source)) sourcesById.set(source.id, source);
  }
  const projectsById = new Map<string, unknown>();
  for (const project of projects) {
    if (isUsableKnowledgeProject(project)) projectsById.set(project.id, project);
  }
  const effectiveSourceIds = new Set<string>();
  for (const membership of memberships) {
    if (!isEffectiveKnowledgeMembership(membership, sourcesById, projectsById)) continue;
    effectiveSourceIds.add(membership.sourceId);
  }

  const scored: Array<KnowledgeChunk & { score: number }> = [];
  for (const chunk of allChunks) {
    if (!isWellFormedKnowledgeChunk(chunk)) continue;
    const document = documentsById.get(chunk.documentId);
    if (!document || document.sourceId !== chunk.sourceId) continue;
    if (!sourcesById.has(chunk.sourceId) || !effectiveSourceIds.has(chunk.sourceId)) continue;
    const score = scoreChunk(chunk, tokens);
    if (score > 0) {
      scored.push({ ...chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit));
}

type KnowledgeSearchRecords = {
  chunks: unknown[];
  documents: unknown[];
  sources: unknown[];
  memberships: unknown[];
  projects: unknown[];
};

function readKnowledgeSearchRecords(): Promise<KnowledgeSearchRecords> {
  return dbTransaction<KnowledgeSearchRecords>(
    [
      STORES.knowledgeChunks,
      STORES.knowledgeDocuments,
      STORES.sources,
      STORES.projectSources,
      STORES.projects,
    ],
    'readonly',
    (transaction, complete, fail) => {
      const requests = [
        transaction.objectStore(STORES.knowledgeChunks).getAll(),
        transaction.objectStore(STORES.knowledgeDocuments).getAll(),
        transaction.objectStore(STORES.sources).getAll(),
        transaction.objectStore(STORES.projectSources).getAll(),
        transaction.objectStore(STORES.projects).getAll(),
      ];
      const values: unknown[][] = [];
      let remaining = requests.length;
      let failed = false;

      requests.forEach((request, index) => {
        request.onsuccess = () => {
          if (failed) return;
          values[index] = request.result as unknown[];
          remaining -= 1;
          if (remaining === 0) {
            complete({
              chunks: values[0] ?? [],
              documents: values[1] ?? [],
              sources: values[2] ?? [],
              memberships: values[3] ?? [],
              projects: values[4] ?? [],
            });
          }
        };
        request.onerror = () => {
          if (failed) return;
          failed = true;
          fail(request.error ?? new Error('Unable to inspect knowledge search records'));
        };
      });
    },
  );
}

export async function getKnowledgeStats(): Promise<{
  documentsCount: number;
  chunksCount: number;
}> {
  const [documentsCount, chunksCount] = await Promise.all([
    dbCount(STORES.knowledgeDocuments),
    dbCount(STORES.knowledgeChunks),
  ]);
  return { documentsCount, chunksCount };
}

export function clearKnowledgeBase(): Promise<void> {
  return serializeKnowledgeMutation(() =>
    dbTransaction(
      [STORES.knowledgeDocuments, STORES.knowledgeChunks],
      'readwrite',
      (transaction, complete) => {
        transaction.objectStore(STORES.knowledgeDocuments).clear();
        transaction.objectStore(STORES.knowledgeChunks).clear();
        complete(undefined);
      },
    ),
  );
}

function deleteChunksInTransaction(
  store: IDBObjectStore,
  documentId: string,
  complete: () => void,
  fail?: (error: unknown) => void,
): void {
  const request = store.index('by_documentId').openCursor(documentId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete();
        return;
      }
      cursor.delete();
      cursor.continue();
    } catch (error) {
      fail?.(error);
    }
  };
}

function hasValidProjectMembershipInTransaction(
  memberships: IDBObjectStore,
  projects: IDBObjectStore,
  sourceId: string,
  complete: (hasMembership: boolean) => void,
  fail: (error: unknown) => void,
): void {
  const request = memberships.index('by_sourceId').openCursor(sourceId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete(false);
        return;
      }
      const membership = cursor.value as {
        id?: unknown;
        projectId?: unknown;
        sourceId?: unknown;
      };
      if (
        !isNonEmptyString(membership.id) ||
        !isNonEmptyString(membership.projectId) ||
        !isNonEmptyString(membership.sourceId) ||
        membership.sourceId !== sourceId ||
        membership.id !== `${membership.projectId}:${sourceId}`
      ) {
        cursor.continue();
        return;
      }
      const projectRequest = projects.get(membership.projectId);
      projectRequest.onsuccess = () => {
        try {
          if (projectRequest.result !== undefined) complete(true);
          else cursor.continue();
        } catch (error) {
          fail(error);
        }
      };
      projectRequest.onerror = () => fail(projectRequest.error ?? new Error('Unable to inspect Project membership'));
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect source membership'));
}

function readChunksByDocumentIdInTransaction(
  store: IDBObjectStore,
  documentId: string,
  complete: (chunks: unknown[]) => void,
  fail: (error: unknown) => void,
): void {
  const request = store.index('by_documentId').getAll(documentId);
  request.onsuccess = () => complete(request.result);
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect knowledge chunks'));
}

function readDocumentsBySourceIdInTransaction(
  store: IDBObjectStore,
  sourceId: string,
  complete: (documents: KnowledgeDocument[]) => void,
  fail: (error: unknown) => void,
): void {
  const request = store.index('by_sourceId').getAll(sourceId);
  request.onsuccess = () => complete(request.result as KnowledgeDocument[]);
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect source knowledge documents'));
}

function normalizeSourceDocumentsInTransaction(
  documents: IDBObjectStore,
  chunksStore: IDBObjectStore,
  sourceId: string,
  canonicalDocumentId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = documents.index('by_sourceId').openCursor(sourceId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete();
        return;
      }
      const document = cursor.value as Partial<KnowledgeDocument>;
      if (document.id === canonicalDocumentId) {
        cursor.continue();
        return;
      }
      const documentId = document.id;
      if (typeof documentId !== 'string' || documentId.length === 0) {
        fail(new Error(`Knowledge document owned by Source ${sourceId} has an invalid id`));
        return;
      }
      deleteChunksInTransaction(
        chunksStore,
        documentId,
        () => {
          try {
            cursor.delete();
            cursor.continue();
          } catch (error) {
            fail(error);
          }
        },
        fail,
      );
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to inspect source knowledge documents'));
}

function inspectGeneratedChunkIdsInTransaction(
  store: IDBObjectStore,
  chunks: KnowledgeChunk[],
  documentId: string,
  sourceId: string,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  let index = 0;

  const inspectNext = (): void => {
    if (index >= chunks.length) {
      complete();
      return;
    }

    const chunk = chunks[index]!;
    index += 1;
    const request = store.get(chunk.id);
    request.onsuccess = () => {
      try {
        const existing = request.result as Partial<KnowledgeChunk> | undefined;
        if (
          existing !== undefined &&
          (existing.documentId !== documentId || existing.sourceId !== sourceId)
        ) {
          fail(new Error(`Knowledge chunk is not owned by Source ${sourceId}: ${chunk.id}`));
          return;
        }
        inspectNext();
      } catch (error) {
        fail(error);
      }
    };
    request.onerror = () => fail(request.error ?? new Error('Unable to inspect generated knowledge chunk'));
  };

  inspectNext();
}

function assertChunksBelongToSource(chunks: unknown[], sourceId: string, documentId: string): void {
  for (const chunk of chunks) {
    const chunkSourceId = typeof chunk === 'object' && chunk !== null
      ? (chunk as { sourceId?: unknown }).sourceId
      : undefined;
    if (typeof chunkSourceId !== 'string' || chunkSourceId.trim().length === 0 || chunkSourceId !== sourceId) {
      throw new Error(`Knowledge chunk is not owned by Source ${sourceId}: ${documentId}`);
    }
  }
}

function isWellFormedKnowledgeChunk(value: unknown): value is KnowledgeChunk {
  if (typeof value !== 'object' || value === null) return false;
  const chunk = value as Partial<KnowledgeChunk>;
  return (
    isNonEmptyString(chunk.id) &&
    isNonEmptyString(chunk.documentId) &&
    isNonEmptyString(chunk.sourceId) &&
    isNonEmptyString(chunk.videoKey) &&
    isNonEmptyString(chunk.videoTitle) &&
    typeof chunk.chunkIndex === 'number' && Number.isFinite(chunk.chunkIndex) &&
    isNonEmptyString(chunk.content) &&
    typeof chunk.fromMs === 'number' && Number.isFinite(chunk.fromMs) &&
    typeof chunk.toMs === 'number' && Number.isFinite(chunk.toMs) &&
    Array.isArray(chunk.cueIndices) &&
    chunk.cueIndices.every((cueIndex) => typeof cueIndex === 'number' && Number.isFinite(cueIndex))
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isWellFormedKnowledgeDocument(value: unknown): value is KnowledgeDocument {
  if (typeof value !== 'object' || value === null) return false;
  const document = value as Partial<KnowledgeDocument>;
  return (
    isNonEmptyString(document.id) &&
    isNonEmptyString(document.sourceId) &&
    isNonEmptyString(document.videoKey) &&
    isNonEmptyString(document.title) &&
    typeof document.cuesCount === 'number' && Number.isFinite(document.cuesCount) &&
    typeof document.chunksCount === 'number' && Number.isFinite(document.chunksCount) &&
    typeof document.createdAt === 'number' && Number.isFinite(document.createdAt) &&
    typeof document.updatedAt === 'number' && Number.isFinite(document.updatedAt) &&
    (document.status === 'indexed' || document.status === 'failed')
  );
}

function isUsableKnowledgeSource(value: unknown): value is Source {
  if (typeof value !== 'object' || value === null) return false;
  const source = value as Partial<Source>;
  return (
    isNonEmptyString(source.id) &&
    source.type === 'video' &&
    isNonEmptyString(source.canonicalKey) &&
    isNonEmptyString(source.title) &&
    typeof source.createdAt === 'number' && Number.isFinite(source.createdAt) &&
    typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt)
  );
}

function isUsableKnowledgeProject(value: unknown): value is { id: string; name: string } {
  if (typeof value !== 'object' || value === null) return false;
  const project = value as { id?: unknown; name?: unknown; createdAt?: unknown; updatedAt?: unknown };
  return (
    isNonEmptyString(project.id) &&
    isNonEmptyString(project.name) &&
    typeof project.createdAt === 'number' && Number.isFinite(project.createdAt) &&
    typeof project.updatedAt === 'number' && Number.isFinite(project.updatedAt)
  );
}

function isEffectiveKnowledgeMembership(
  value: unknown,
  sources: Map<string, Source>,
  projects: Map<string, unknown>,
): value is { id: string; projectId: string; sourceId: string } {
  if (typeof value !== 'object' || value === null) return false;
  const membership = value as {
    id?: unknown;
    projectId?: unknown;
    sourceId?: unknown;
    addedAt?: unknown;
  };
  if (
    !isNonEmptyString(membership.id) ||
    !isNonEmptyString(membership.projectId) ||
    !isNonEmptyString(membership.sourceId) ||
    typeof membership.addedAt !== 'number' ||
    !Number.isFinite(membership.addedAt) ||
    membership.id !== `${membership.projectId}:${membership.sourceId}`
  ) {
    return false;
  }
  return sources.has(membership.sourceId) && projects.has(membership.projectId);
}
