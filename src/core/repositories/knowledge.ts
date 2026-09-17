import {
  dbCount,
  dbGet,
  dbGetByIndex,
  dbGetAll,
  dbTransaction,
  STORES,
  type StoreName,
} from '../db';
import {
  formatTimestamp,
  videoKey as makeVideoKey,
  type Cue,
  type Transcript,
  type VideoRef,
} from '../transcript';
import type { Source } from '../domain';
import type { MessageReference } from '../references';
import { chunkEmbeddingHash } from '../retrieval/embedding-profile';
import { emitKnowledgeIndexed } from '../knowledge-events';
import {
  inspectEffectiveSourceMembershipsInTransaction,
  isCanonicalMembership,
  isEffectiveMembership,
  isUsableMembershipId,
} from './memberships';

// Re-exported for import compatibility; the canonical definition lives in
// the neutral `@/core/references` data model.
export type { MessageReference };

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

/**
 * Semantic index row for one KnowledgeChunk (`id === chunkId`). A vector is
 * an attachment of its chunk and nothing more: it is only ever read for a
 * chunk that already passed the scoped Source/Document/Chunk checks, and it
 * is only used while `profileKey` and `contentHash` still match.
 */
export interface KnowledgeVector {
  id: string;
  chunkId: string;
  documentId: string;
  sourceId: string;
  /** Embedding endpoint/model/dimensions identity the vector was produced with. */
  profileKey: string;
  /** `chunkEmbeddingHash` of the chunk text that was embedded. */
  contentHash: string;
  dimensions: number;
  /** Unit length. */
  vector: Float32Array;
  updatedAt: number;
}

export interface KnowledgeSearchScope {
  projectIds: string[];
}

export interface KnowledgeHit {
  chunk: KnowledgeChunk;
  score: number;
  source: Source;
  projectIds: string[];
  reference: MessageReference;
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

export class RequiredProjectMembershipRevokedError extends Error {
  readonly code = 'REQUIRED_PROJECT_MEMBERSHIP_REVOKED' as const;
  constructor(
    readonly projectId: string,
    readonly sourceId: string,
    message: string,
  ) {
    super(message);
    this.name = 'RequiredProjectMembershipRevokedError';
  }
}

export function isRequiredProjectMembershipRevokedError(
  error: unknown,
): error is RequiredProjectMembershipRevokedError {
  if (error instanceof RequiredProjectMembershipRevokedError) return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === 'REQUIRED_PROJECT_MEMBERSHIP_REVOKED'
  ) {
    return true;
  }
  if (error instanceof Error) {
    if (
      error.name === 'RequiredProjectMembershipRevokedError' ||
      error.message.includes('is not an effective member of project') ||
      error.message.includes('Project not found')
    ) {
      return true;
    }
  }
  return false;
}

export type SourceIndexOptions = {
  transcriptVersion?: string;
  requiredProjectId?: string;
};

export async function indexSourceTranscript(
  source: Source,
  transcript: Transcript,
  options?: SourceIndexOptions,
): Promise<KnowledgeDocument> {
  // Validate the caller's identity without trusting its metadata for the write.
  assertSourceMatchesTranscript(source, transcript);
  return serializeKnowledgeMutation(() => indexSourceTranscriptMutation(source, transcript, options)).then(
    emitKnowledgeIndexed,
  );
}

function indexSourceTranscriptMutation(
  source: Source,
  transcript: Transcript,
  options?: SourceIndexOptions,
): Promise<KnowledgeDocument> {
  const transcriptVersion = options?.transcriptVersion ?? computeTranscriptVersion(transcript);
  const now = Date.now();

  return dbTransaction<KnowledgeDocument>(
    [
      STORES.sources,
      STORES.projectSources,
      STORES.projects,
      STORES.knowledgeDocuments,
      STORES.knowledgeChunks,
      STORES.knowledgeVectors,
    ],
    'readwrite',
    (transaction, complete, fail) => {
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const projects = transaction.objectStore(STORES.projects);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const chunksStore = transaction.objectStore(STORES.knowledgeChunks);
      const vectorsStore = transaction.objectStore(STORES.knowledgeVectors);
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

          const proceedWithWrites = () => {
            normalizeSourceDocumentsInTransaction(
              documents,
              chunksStore,
              vectorsStore,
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
                                  // Rebuilt chunks reuse ids, so a vector
                                  // survives only while its chunk id still
                                  // exists with the exact text it embedded.
                                  const keep = new Map(chunks.map((chunk) => [chunk.id, chunkEmbeddingHash(chunk)]));
                                  pruneDocumentVectorsInTransaction(vectorsStore, docId, keep, () => complete(doc), fail);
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
                existingRequest.onerror = () =>
                  fail(existingRequest.error ?? new Error(`Unable to read existing knowledge document: ${docId}`));
              },
              fail,
            );
          };

          if (options?.requiredProjectId) {
            const reqProjectId = options.requiredProjectId;
            if (!isUsableMembershipId(reqProjectId)) {
              fail(
                new RequiredProjectMembershipRevokedError(
                  reqProjectId,
                  persistedSource.id,
                  'Required project id must not be empty',
                ),
              );
              return;
            }
            const projectRequest = projects.get(reqProjectId);
            projectRequest.onsuccess = () => {
              try {
                if (!projectRequest.result) {
                  fail(
                    new RequiredProjectMembershipRevokedError(
                      reqProjectId,
                      persistedSource.id,
                      `Project not found: ${reqProjectId}`,
                    ),
                  );
                  return;
                }
                const membershipId = `${reqProjectId}:${persistedSource.id}`;
                const membershipRequest = memberships.get(membershipId);
                membershipRequest.onsuccess = () => {
                  try {
                    const membership = membershipRequest.result as unknown;
                    if (!isCanonicalMembership(membership)) {
                      fail(
                        new RequiredProjectMembershipRevokedError(
                          reqProjectId,
                          persistedSource.id,
                          `Source is not an effective member of project: ${reqProjectId}`,
                        ),
                      );
                      return;
                    }
                    proceedWithWrites();
                  } catch (error) {
                    fail(error);
                  }
                };
                membershipRequest.onerror = () =>
                  fail(membershipRequest.error ?? new Error('Unable to inspect project membership'));
              } catch (error) {
                fail(error);
              }
            };
            projectRequest.onerror = () =>
              fail(projectRequest.error ?? new Error('Unable to inspect project'));
          } else {
            inspectEffectiveSourceMembershipsInTransaction(
              { projects, sources, memberships },
              persistedSource.id,
              {},
              (hasMembership) => {
                try {
                  if (!hasMembership) {
                    fail(new Error(`Source is not attached to a Project: ${persistedSource.id}`));
                    return;
                  }
                  proceedWithWrites();
                } catch (error) {
                  fail(error);
                }
              },
              fail,
            );
          }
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
  }).then(emitKnowledgeIndexed);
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
          inspectEffectiveSourceMembershipsInTransaction(
            { projects, sources, memberships },
            persistedSource.id,
            {},
            (hasMembership) => {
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
            },
            fail,
          );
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
        [STORES.knowledgeDocuments, STORES.knowledgeChunks, STORES.knowledgeVectors],
        'readwrite',
        (transaction, complete, fail) => {
          const documents = transaction.objectStore(STORES.knowledgeDocuments);
          const chunks = transaction.objectStore(STORES.knowledgeChunks);
          const vectors = transaction.objectStore(STORES.knowledgeVectors);
          documents.delete(documentId);
          deleteChunksInTransaction(
            chunks,
            documentId,
            () => pruneDocumentVectorsInTransaction(vectors, documentId, new Map(), () => complete(undefined), fail),
            fail,
          );
        },
      ),
  );
}

export async function getKnowledgeChunk(chunkId: string): Promise<KnowledgeChunk | null> {
  return dbGet<KnowledgeChunk>(STORES.knowledgeChunks, chunkId);
}

export async function searchKnowledge(
  query: string,
  scope: KnowledgeSearchScope,
  limit = 5,
): Promise<KnowledgeHit[]> {
  const q = query.trim();
  if (!q) return [];
  const tokens = tokenizeText(q);
  if (tokens.length === 0) return [];
  const projectIds = normalizeScopeProjectIds(scope);
  if (projectIds.length === 0) return [];

  const records = await readScopedKnowledgeRecords(projectIds);
  const scored: KnowledgeHit[] = [];
  for (const candidate of records.candidates) {
    const chunk = candidate.chunk;
    if (!isWellFormedKnowledgeChunk(chunk)) continue;
    const sourceValue = records.sourcesById.get(chunk.sourceId);
    if (!isScopedKnowledgeCandidate(chunk, candidate.document, sourceValue)) continue;
    const source = sourceValue as Source;
    const sourceProjectIds = records.sourceProjectIds.get(source.id);
    if (!sourceProjectIds || sourceProjectIds.length === 0) continue;
    const score = scoreChunk(chunk, tokens);
    if (score > 0) {
      // The reference is only created after the candidate's persisted Source,
      // Document, and Chunk have passed the scoped integrity checks above.
      scored.push({
        chunk,
        score,
        source,
        projectIds: [...sourceProjectIds],
        reference: createKnowledgeReference(chunk, source, sourceProjectIds),
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit));
}

function createKnowledgeReference(
  chunk: KnowledgeChunk,
  source: Source,
  scopedProjectIds: readonly string[],
): MessageReference {
  const reference: MessageReference = {
    id: `knowledge:${chunk.id}`,
    kind: 'video',
    sourceId: source.id,
    documentId: chunk.documentId,
    chunkId: chunk.id,
    title: source.title,
    url: source.url,
    fromMs: chunk.fromMs,
    toMs: chunk.toMs,
  };
  if (source.video) {
    reference.video = { tid: source.video.tid, vid: source.video.vid };
  }
  // Attribute a project only when the effective scope resolves to exactly one
  // membership; with zero or several, omit the property entirely.
  const onlyProjectId = scopedProjectIds.length === 1 ? scopedProjectIds[0] : undefined;
  if (isNonEmptyString(onlyProjectId)) {
    reference.projectId = onlyProjectId;
  }
  return reference;
}

/**
 * Every retrievable chunk of one Source, read through a Project scope, in
 * chunk order. The Source must be an effective member of the scope: a
 * `sourceId` from another Project, a removed membership, a deleted Project,
 * or Knowledge whose Source/Document/Chunk identities disagree all resolve to
 * `null`, exactly like a Source that does not exist. Candidates pass the same
 * integrity checks as `searchKnowledge`, and references are built only after.
 */
export async function listSourceKnowledgeInScope(
  sourceId: string,
  scope: KnowledgeSearchScope,
): Promise<KnowledgeChunkWithReference[] | null> {
  if (!isNonEmptyString(sourceId)) return null;
  const projectIds = normalizeScopeProjectIds(scope);
  if (projectIds.length === 0) return null;

  const records = await readScopedKnowledgeRecords(projectIds, sourceId);
  const sourceValue = records.sourcesById.get(sourceId);
  const sourceProjectIds = records.sourceProjectIds.get(sourceId);
  if (!sourceProjectIds || sourceProjectIds.length === 0 || !isUsableKnowledgeSource(sourceValue)) {
    return null;
  }
  const source = sourceValue;
  const results: KnowledgeChunkWithReference[] = [];
  for (const candidate of records.candidates) {
    const chunk = candidate.chunk;
    if (!isScopedKnowledgeCandidate(chunk, candidate.document, sourceValue)) continue;
    if (chunk.sourceId !== sourceId) continue;
    results.push({ chunk, reference: createKnowledgeReference(chunk, source, sourceProjectIds) });
  }
  results.sort((a, b) => a.chunk.chunkIndex - b.chunk.chunkIndex || a.chunk.fromMs - b.chunk.fromMs);
  return results;
}

/** A scoped chunk paired with its trusted reference, safe for agent citation. */
export interface KnowledgeChunkWithReference {
  chunk: KnowledgeChunk;
  reference: MessageReference;
}

export async function getKnowledgeChunkInScope(
  chunkId: string,
  scope: KnowledgeSearchScope,
): Promise<KnowledgeChunk | null> {
  const record = await readScopedKnowledgeChunkRecord(chunkId, scope);
  return record ? record.chunk : null;
}

/**
 * Same scoped Source/Document/Chunk/membership integrity validation as
 * `getKnowledgeChunkInScope`, but additionally builds the trusted
 * `MessageReference` only after that validation has accepted the candidate.
 */
export async function getKnowledgeChunkWithReferenceInScope(
  chunkId: string,
  scope: KnowledgeSearchScope,
): Promise<KnowledgeChunkWithReference | null> {
  const record = await readScopedKnowledgeChunkRecord(chunkId, scope);
  if (!record) return null;
  return {
    chunk: record.chunk,
    reference: createKnowledgeReference(record.chunk, record.source, record.sourceProjectIds),
  };
}

/* ------------------------------------------------------ semantic index */

export interface SemanticKnowledgeHit extends KnowledgeHit {
  /** Cosine similarity between the query and the chunk vector. */
  similarity: number;
}

export interface SemanticKnowledgeSearchResult {
  /** Ranked by similarity, best first. `score` equals `similarity`. */
  hits: SemanticKnowledgeHit[];
  /** Retrievable chunks inside the scope. */
  candidates: number;
  /** Of those, chunks whose vector is fresh for this profile and query. */
  freshVectors: number;
  /** Ids of those chunks, including ones ranked below `limit`. */
  freshChunkIds: Set<string>;
}

function vectorValues(value: unknown): ArrayLike<number> | null {
  if (value instanceof Float32Array || value instanceof Float64Array) return value;
  if (Array.isArray(value)) return value as number[];
  return null;
}

/**
 * A stored vector is usable for `chunk` only when it is filed under the
 * same chunk/document/Source, was produced by `profileKey`, embedded the
 * chunk's current text, and has the expected dimensions with finite values.
 */
export function isFreshKnowledgeVector(
  value: unknown,
  chunk: KnowledgeChunk,
  profileKey: string,
  dimensions?: number,
): value is KnowledgeVector {
  if (typeof value !== 'object' || value === null) return false;
  const vector = value as Partial<KnowledgeVector>;
  const values = vectorValues(vector.vector);
  if (!values || values.length === 0) return false;
  if (dimensions !== undefined && values.length !== dimensions) return false;
  return (
    vector.id === chunk.id &&
    vector.chunkId === chunk.id &&
    vector.documentId === chunk.documentId &&
    vector.sourceId === chunk.sourceId &&
    vector.profileKey === profileKey &&
    vector.contentHash === chunkEmbeddingHash(chunk) &&
    vector.dimensions === values.length
  );
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return Number.isFinite(sum) ? sum : Number.NaN;
}

/**
 * Semantic retrieval with exactly the scope semantics of `searchKnowledge`:
 * candidates come from the same scoped read and pass the same
 * Source/Document/Chunk/membership checks before their vector is looked at.
 * References are built only for those validated candidates. Vectors that
 * are missing or stale for `profileKey` simply do not rank.
 */
export async function searchKnowledgeSemantic(
  queryVector: ArrayLike<number>,
  scope: KnowledgeSearchScope,
  options: { profileKey: string; limit: number },
): Promise<SemanticKnowledgeSearchResult> {
  const empty: SemanticKnowledgeSearchResult = { hits: [], candidates: 0, freshVectors: 0, freshChunkIds: new Set() };
  if (!isNonEmptyString(options.profileKey) || queryVector.length === 0) return empty;
  const projectIds = normalizeScopeProjectIds(scope);
  if (projectIds.length === 0) return empty;

  const records = await readScopedKnowledgeRecords(projectIds, undefined, true);
  const hits: SemanticKnowledgeHit[] = [];
  let candidates = 0;
  let freshVectors = 0;
  const freshChunkIds = new Set<string>();
  for (const candidate of records.candidates) {
    const chunk = candidate.chunk;
    if (!isWellFormedKnowledgeChunk(chunk)) continue;
    const sourceValue = records.sourcesById.get(chunk.sourceId);
    if (!isScopedKnowledgeCandidate(chunk, candidate.document, sourceValue)) continue;
    const source = sourceValue as Source;
    const sourceProjectIds = records.sourceProjectIds.get(source.id);
    if (!sourceProjectIds || sourceProjectIds.length === 0) continue;
    candidates += 1;
    const stored = records.vectorsById.get(chunk.id);
    if (!isFreshKnowledgeVector(stored, chunk, options.profileKey, queryVector.length)) continue;
    const similarity = dot(queryVector, stored.vector);
    if (Number.isNaN(similarity)) continue;
    freshVectors += 1;
    freshChunkIds.add(chunk.id);
    hits.push({
      chunk,
      score: similarity,
      similarity,
      source,
      projectIds: [...sourceProjectIds],
      reference: createKnowledgeReference(chunk, source, sourceProjectIds),
    });
  }
  hits.sort((a, b) => b.similarity - a.similarity);
  return { hits: hits.slice(0, Math.max(1, options.limit)), candidates, freshVectors, freshChunkIds };
}

/**
 * Re-reads each chunk id through the scoped single-chunk validation used by
 * `get_knowledge_chunk`, returning fresh Source/reference data for the ids
 * that are still retrievable. Ids that are missing, out of scope, or no
 * longer consistent are absent from the result.
 */
export async function getKnowledgeHitsInScope(
  chunkIds: readonly string[],
  scope: KnowledgeSearchScope,
): Promise<Map<string, Omit<KnowledgeHit, 'score'>>> {
  const unique = [...new Set(chunkIds.filter(isNonEmptyString))];
  const records = await Promise.all(unique.map((chunkId) => readScopedKnowledgeChunkRecord(chunkId, scope)));
  const result = new Map<string, Omit<KnowledgeHit, 'score'>>();
  records.forEach((record, index) => {
    if (!record || record.chunk.id !== unique[index]) return;
    result.set(record.chunk.id, {
      chunk: record.chunk,
      source: record.source,
      projectIds: [...record.sourceProjectIds],
      reference: createKnowledgeReference(record.chunk, record.source, record.sourceProjectIds),
    });
  });
  return result;
}

export type SemanticVectorState = 'fresh' | 'stale' | 'missing';

export interface SemanticIndexInventoryItem {
  chunk: KnowledgeChunk;
  contentHash: string;
  state: SemanticVectorState;
}

export interface SemanticIndexInventory {
  /** Every retrievable chunk of an effective Source, in store order. */
  items: SemanticIndexInventoryItem[];
  /** Vector rows whose chunk is gone or no longer retrievable anywhere. */
  orphanVectorIds: string[];
  vectorCount: number;
}

/** A vector row's `by_identity` index key: every freshness input but the vector. */
interface KnowledgeVectorIdentity {
  profileKey: unknown;
  contentHash: unknown;
  documentId: unknown;
  sourceId: unknown;
  dimensions: unknown;
}

function isFreshVectorIdentity(identity: KnowledgeVectorIdentity | undefined, chunk: KnowledgeChunk, profileKey: string): boolean {
  return (
    identity !== undefined &&
    identity.profileKey === profileKey &&
    identity.contentHash === chunkEmbeddingHash(chunk) &&
    identity.documentId === chunk.documentId &&
    identity.sourceId === chunk.sourceId &&
    typeof identity.dimensions === 'number' &&
    identity.dimensions > 0
  );
}

/**
 * The semantic index relative to one profile: which retrievable chunks have
 * a fresh vector, a stale one (other profile / changed text / malformed), or
 * none. Retrievable means exactly what scoped retrieval accepts, restricted
 * to Sources with at least one effective Project membership.
 *
 * Vectors are inspected through primary and `by_identity` index keys only, so
 * this never deserializes a vector: status polling stays cheap at any index
 * size. The vector values themselves are validated at query time
 * (`isFreshKnowledgeVector`), where a corrupt one simply does not rank.
 */
export function readSemanticIndexInventory(profileKey: string): Promise<SemanticIndexInventory> {
  return dbTransaction<SemanticIndexInventory>(
    [
      STORES.knowledgeChunks,
      STORES.knowledgeDocuments,
      STORES.sources,
      STORES.projectSources,
      STORES.projects,
      STORES.knowledgeVectors,
    ],
    'readonly',
    (transaction, complete, fail) => {
      const names = [
        STORES.knowledgeChunks,
        STORES.knowledgeDocuments,
        STORES.sources,
        STORES.projectSources,
        STORES.projects,
      ] as const;
      const values: unknown[][] = [];
      let vectorIds: string[] | undefined;
      const identities = new Map<string, KnowledgeVectorIdentity>();
      let identitiesDone = false;
      let remaining = names.length;
      let failed = false;
      const onError = (request: IDBRequest) => () => {
        if (failed) return;
        failed = true;
        fail(request.error ?? new Error('Unable to inspect the semantic index'));
      };

      const vectorsStore = transaction.objectStore(STORES.knowledgeVectors);
      const keysRequest = vectorsStore.getAllKeys();
      keysRequest.onsuccess = () => {
        vectorIds = (keysRequest.result as IDBValidKey[]).filter(isNonEmptyString);
        finish();
      };
      keysRequest.onerror = onError(keysRequest);
      const cursorRequest = vectorsStore.index('by_identity').openKeyCursor();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) {
          identitiesDone = true;
          finish();
          return;
        }
        const [key0, key1, key2, key3, key4] = cursor.key as unknown[];
        if (isNonEmptyString(cursor.primaryKey)) {
          identities.set(cursor.primaryKey, {
            profileKey: key0,
            contentHash: key1,
            documentId: key2,
            sourceId: key3,
            dimensions: key4,
          });
        }
        cursor.continue();
      };
      cursorRequest.onerror = onError(cursorRequest);

      names.forEach((name, position) => {
        const request = transaction.objectStore(name).getAll();
        request.onsuccess = () => {
          values[position] = request.result as unknown[];
          remaining -= 1;
          finish();
        };
        request.onerror = onError(request);
      });

      function finish(): void {
        if (failed || remaining > 0 || !vectorIds || !identitiesDone) return;
        try {
          const [chunks = [], documents = [], sources = [], memberships = [], projects = []] = values;
          const byId = (rows: unknown[]) => {
            const map = new Map<string, unknown>();
            for (const row of rows) {
              const id = typeof row === 'object' && row !== null ? (row as { id?: unknown }).id : undefined;
              if (isNonEmptyString(id)) map.set(id, row);
            }
            return map;
          };
          const documentsById = byId(documents);
          const sourcesById = byId(sources);
          const projectsById = byId(projects);
          const storedVectorIds = new Set(vectorIds);
          const effectiveSourceIds = new Set<string>();
          for (const membership of memberships) {
            if (isEffectiveMembership(membership, sourcesById, projectsById)) {
              effectiveSourceIds.add(membership.sourceId);
            }
          }
          const items: SemanticIndexInventoryItem[] = [];
          const eligible = new Set<string>();
          for (const chunk of chunks) {
            if (!isWellFormedKnowledgeChunk(chunk) || !effectiveSourceIds.has(chunk.sourceId)) continue;
            if (!isScopedKnowledgeCandidate(chunk, documentsById.get(chunk.documentId), sourcesById.get(chunk.sourceId))) continue;
            eligible.add(chunk.id);
            items.push({
              chunk,
              contentHash: chunkEmbeddingHash(chunk),
              state: !storedVectorIds.has(chunk.id)
                ? 'missing'
                : isFreshVectorIdentity(identities.get(chunk.id), chunk, profileKey)
                  ? 'fresh'
                  : 'stale',
            });
          }
          const orphanVectorIds = vectorIds.filter((id) => !eligible.has(id));
          complete({ items, orphanVectorIds, vectorCount: vectorIds.length });
        } catch (error) {
          failed = true;
          fail(error);
        }
      }
    },
  );
}

export interface KnowledgeVectorInput {
  chunkId: string;
  /** Hash of the text that was actually embedded. */
  contentHash: string;
  profileKey: string;
  vector: Float32Array;
}

/**
 * Stores vectors for chunks that still exist with the text that was
 * embedded. A chunk deleted or rewritten while its embedding was in flight is
 * skipped, so a slow response can never attach an outdated vector. Returns
 * the number of vectors written.
 */
export function putKnowledgeVectors(inputs: readonly KnowledgeVectorInput[]): Promise<number> {
  if (inputs.length === 0) return Promise.resolve(0);
  return serializeKnowledgeMutation(() =>
    dbTransaction<number>(
      [STORES.knowledgeChunks, STORES.knowledgeVectors],
      'readwrite',
      (transaction, complete, fail) => {
        const chunks = transaction.objectStore(STORES.knowledgeChunks);
        const vectors = transaction.objectStore(STORES.knowledgeVectors);
        const now = Date.now();
        let written = 0;
        let position = 0;
        const next = (): void => {
          const input = inputs[position++];
          if (!input) {
            complete(written);
            return;
          }
          const request = chunks.get(input.chunkId);
          request.onsuccess = () => {
            try {
              const chunk = request.result as unknown;
              if (
                isWellFormedKnowledgeChunk(chunk) &&
                chunkEmbeddingHash(chunk) === input.contentHash &&
                isNonEmptyString(input.profileKey) &&
                input.vector.length > 0
              ) {
                const row: KnowledgeVector = {
                  id: chunk.id,
                  chunkId: chunk.id,
                  documentId: chunk.documentId,
                  sourceId: chunk.sourceId,
                  profileKey: input.profileKey,
                  contentHash: input.contentHash,
                  dimensions: input.vector.length,
                  vector: input.vector,
                  updatedAt: now,
                };
                vectors.put(row);
                written += 1;
              }
              next();
            } catch (error) {
              fail(error);
            }
          };
          request.onerror = () => fail(request.error ?? new Error('Unable to inspect chunk for vector'));
        };
        next();
      },
    ),
  );
}

export function deleteKnowledgeVectors(ids: readonly string[]): Promise<void> {
  const unique = [...new Set(ids.filter(isNonEmptyString))];
  if (unique.length === 0) return Promise.resolve();
  return serializeKnowledgeMutation(() =>
    dbTransaction(STORES.knowledgeVectors, 'readwrite', (transaction, complete) => {
      const store = transaction.objectStore(STORES.knowledgeVectors);
      for (const id of unique) store.delete(id);
      complete(undefined);
    }),
  );
}

function readScopedKnowledgeChunkRecord(
  chunkId: string,
  scope: KnowledgeSearchScope,
): Promise<{ chunk: KnowledgeChunk; source: Source; sourceProjectIds: string[] } | null> {
  if (!isNonEmptyString(chunkId)) return Promise.resolve(null);
  const projectIds = normalizeScopeProjectIds(scope);
  if (projectIds.length === 0) return Promise.resolve(null);
  return dbTransaction<{ chunk: KnowledgeChunk; source: Source; sourceProjectIds: string[] } | null>(
    [STORES.knowledgeChunks, STORES.knowledgeDocuments, STORES.sources, STORES.projectSources, STORES.projects],
    'readonly',
    (transaction, complete) => {
      const chunks = transaction.objectStore(STORES.knowledgeChunks);
      const documents = transaction.objectStore(STORES.knowledgeDocuments);
      const sources = transaction.objectStore(STORES.sources);
      const memberships = transaction.objectStore(STORES.projectSources);
      const projects = transaction.objectStore(STORES.projects);
      const chunkRequest = chunks.get(chunkId);
      chunkRequest.onsuccess = () => {
        const chunk = chunkRequest.result as unknown;
        if (!isWellFormedKnowledgeChunk(chunk)) {
          complete(null);
          return;
        }
        const documentRequest = documents.get(chunk.documentId);
        documentRequest.onsuccess = () => {
          const document = documentRequest.result as unknown;
          if (!isWellFormedKnowledgeDocument(document) || document.id !== chunk.documentId || document.sourceId !== chunk.sourceId) {
            complete(null);
            return;
          }
          const sourceRequest = sources.get(chunk.sourceId);
          sourceRequest.onsuccess = () => {
            const source = sourceRequest.result as unknown;
            if (!isScopedKnowledgeCandidate(chunk, document, source)) {
              complete(null);
              return;
            }
            if (!isUsableKnowledgeSource(source)) {
              complete(null);
              return;
            }
            readScopedSourceProjectIdsInTransaction(
              memberships,
              projects,
              source,
              projectIds,
              source.id,
              (sourceProjectIds: string[]) =>
                complete(sourceProjectIds.length > 0 ? { chunk, source, sourceProjectIds } : null),
              () => complete(null),
            );
          };
          sourceRequest.onerror = () => complete(null);
        };
        documentRequest.onerror = () => complete(null);
      };
      chunkRequest.onerror = () => complete(null);
    },
  );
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
  const sourceRowsById = new Map<string, unknown>();
  for (const source of sources) {
    const sourceId = typeof source === 'object' && source !== null
      ? (source as { id?: unknown }).id
      : undefined;
    if (isNonEmptyString(sourceId)) sourceRowsById.set(sourceId, source);
  }
  const projectRowsById = new Map<string, unknown>();
  for (const project of projects) {
    const projectId = typeof project === 'object' && project !== null
      ? (project as { id?: unknown }).id
      : undefined;
    if (isNonEmptyString(projectId)) projectRowsById.set(projectId, project);
  }
  const effectiveSourceIds = new Set<string>();
  for (const membership of memberships) {
    if (!isEffectiveMembership(membership, sourceRowsById, projectRowsById)) continue;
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

type ScopedKnowledgeCandidate = { chunk: unknown; document: unknown };
type ScopedKnowledgeRecords = {
  candidates: ScopedKnowledgeCandidate[];
  sourcesById: Map<string, unknown>;
  sourceProjectIds: Map<string, string[]>;
  /** Only filled when vectors were requested; keyed by the vector row id. */
  vectorsById: Map<string, unknown>;
};

function isScopedKnowledgeCandidate(
  chunkValue: unknown,
  documentValue: unknown,
  sourceValue: unknown,
): chunkValue is KnowledgeChunk {
  if (!isWellFormedKnowledgeChunk(chunkValue)) return false;
  if (!isWellFormedKnowledgeDocument(documentValue) || documentValue.status !== 'indexed') return false;
  if (!isUsableKnowledgeSource(sourceValue)) return false;
  if (!isTrustedSourceUrl(sourceValue.url)) return false;
  const sourceKey = getSafeSourceVideoKey(sourceValue);
  if (!sourceKey || sourceValue.canonicalKey !== `video:${sourceKey}`) return false;
  return (
    documentValue.id === chunkValue.documentId &&
    documentValue.sourceId === sourceValue.id &&
    chunkValue.sourceId === sourceValue.id &&
    documentValue.videoKey === sourceKey &&
    chunkValue.videoKey === sourceKey
  );
}

function getSafeSourceVideoKey(source: Source): string | null {
  try {
    if (!source.video) return null;
    return normalizedVideoKey(source.video);
  } catch {
    return null;
  }
}

function normalizeScopeProjectIds(scope: KnowledgeSearchScope): string[] {
  if (!scope || !Array.isArray(scope.projectIds)) return [];
  return [...new Set(scope.projectIds.filter(isNonEmptyString))];
}

/**
 * `onlySourceId` narrows the candidate read to one Source after membership has
 * been resolved; it never widens the scope.
 */
function readScopedKnowledgeRecords(
  projectIds: string[],
  onlySourceId?: string,
  withVectors = false,
): Promise<ScopedKnowledgeRecords> {
  const storeNames: StoreName[] = [STORES.projects, STORES.sources, STORES.projectSources, STORES.knowledgeDocuments, STORES.knowledgeChunks];
  if (withVectors) storeNames.push(STORES.knowledgeVectors);
  return dbTransaction<ScopedKnowledgeRecords>(
    storeNames,
    'readonly',
    (transaction, complete, fail) => {
      const projectsStore = transaction.objectStore(STORES.projects);
      const sourcesStore = transaction.objectStore(STORES.sources);
      const membershipsStore = transaction.objectStore(STORES.projectSources);
      const documentsStore = transaction.objectStore(STORES.knowledgeDocuments);
      const chunksStore = transaction.objectStore(STORES.knowledgeChunks);
      const vectorsStore = withVectors ? transaction.objectStore(STORES.knowledgeVectors) : null;
      const projectsById = new Map<string, unknown>();
      const sourcesById = new Map<string, unknown>();
      const sourceProjectIds = new Map<string, string[]>();
      const vectorsById = new Map<string, unknown>();
      const candidates: ScopedKnowledgeCandidate[] = [];
      const membershipsByProject = new Map<string, unknown[]>();
      const projectRequests = projectIds.map((projectId) => projectsStore.get(projectId));
      let remainingProjects = projectRequests.length;
      const afterProjects = (): void => {
        const existingProjectIds = projectIds.filter((projectId) => projectsById.has(projectId));
        if (existingProjectIds.length === 0) {
          complete({ candidates, sourcesById, sourceProjectIds, vectorsById });
          return;
        }
        let remainingMemberships = existingProjectIds.length;
        const sourceIds = new Set<string>();
        const afterMemberships = (): void => {
          const sourceRequests = [...sourceIds].map((sourceId) => ({ sourceId, request: sourcesStore.get(sourceId) }));
          let remainingSources = sourceRequests.length;
          const afterSources = (): void => {
            for (const projectId of existingProjectIds) {
              for (const membership of membershipsByProject.get(projectId) ?? []) {
                if (!isEffectiveMembership(membership, sourcesById, projectsById)) continue;
                const sourceId = membership.sourceId;
                const ids = sourceProjectIds.get(sourceId) ?? [];
                if (!ids.includes(projectId)) ids.push(projectId);
                sourceProjectIds.set(sourceId, ids);
              }
            }
            const effectiveSourceIds = [...sourceProjectIds.keys()].filter(
              (sourceId) => onlySourceId === undefined || sourceId === onlySourceId,
            );
            if (effectiveSourceIds.length === 0) {
              complete({ candidates, sourcesById, sourceProjectIds, vectorsById });
              return;
            }
            let remainingCandidateSources = effectiveSourceIds.length;
            for (const sourceId of effectiveSourceIds) {
              const documentsRequest = documentsStore.index('by_sourceId').getAll(sourceId);
              const chunksRequest = chunksStore.index('by_sourceId').getAll(sourceId);
              let documents: unknown[] | undefined;
              let chunks: unknown[] | undefined;
              let vectors: unknown[] | undefined = vectorsStore ? undefined : [];
              if (vectorsStore) {
                // Vectors are read by the Source that already resolved as an
                // effective member; they are joined to chunks by id only after
                // those chunks pass the same integrity checks as lexical.
                const vectorsRequest = vectorsStore.index('by_sourceId').getAll(sourceId);
                vectorsRequest.onsuccess = () => { vectors = vectorsRequest.result as unknown[]; finishSource(); };
                vectorsRequest.onerror = () => fail(vectorsRequest.error ?? new Error('Unable to inspect scoped vectors'));
              }
              const finishSource = (): void => {
                if (!documents || !chunks || !vectors) return;
                for (const vector of vectors) {
                  const id = typeof vector === 'object' && vector !== null ? (vector as { id?: unknown }).id : undefined;
                  if (isNonEmptyString(id)) vectorsById.set(id, vector);
                }
                for (const document of documents) {
                  if (!isWellFormedKnowledgeDocument(document)) continue;
                  for (const chunk of chunks) {
                    if (isWellFormedKnowledgeChunk(chunk) && chunk.documentId === document.id) {
                      candidates.push({ chunk, document });
                    }
                  }
                }
                remainingCandidateSources -= 1;
                if (remainingCandidateSources === 0) complete({ candidates, sourcesById, sourceProjectIds, vectorsById });
              };
              documentsRequest.onsuccess = () => { documents = documentsRequest.result as unknown[]; finishSource(); };
              chunksRequest.onsuccess = () => { chunks = chunksRequest.result as unknown[]; finishSource(); };
              documentsRequest.onerror = () => fail(documentsRequest.error ?? new Error('Unable to inspect scoped documents'));
              chunksRequest.onerror = () => fail(chunksRequest.error ?? new Error('Unable to inspect scoped chunks'));
            }
          };
          if (remainingSources === 0) { afterSources(); return; }
          for (const item of sourceRequests) {
            item.request.onsuccess = () => {
              const source = item.request.result as unknown;
              if (source !== undefined) sourcesById.set(item.sourceId, source);
              remainingSources -= 1;
              if (remainingSources === 0) afterSources();
            };
            item.request.onerror = () => fail(item.request.error ?? new Error('Unable to inspect scoped source'));
          }
        };
        for (const projectId of existingProjectIds) {
          const request = membershipsStore.index('by_projectId').getAll(projectId);
          request.onsuccess = () => {
            const rows = request.result as unknown[];
            membershipsByProject.set(projectId, rows);
            for (const row of rows) {
              const sourceId = isCanonicalMembershipSourceId(row);
              if (sourceId) sourceIds.add(sourceId);
            }
            remainingMemberships -= 1;
            if (remainingMemberships === 0) afterMemberships();
          };
          request.onerror = () => fail(request.error ?? new Error('Unable to inspect scoped memberships'));
        }
      };
      if (remainingProjects === 0) { afterProjects(); return; }
      projectRequests.forEach((request, index) => {
        request.onsuccess = () => {
          const project = request.result as unknown;
          if (project) projectsById.set(projectIds[index]!, project);
          remainingProjects -= 1;
          if (remainingProjects === 0) afterProjects();
        };
        request.onerror = () => fail(request.error ?? new Error('Unable to inspect scoped project'));
      });
    },
  );
}

function isCanonicalMembershipSourceId(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const sourceId = (value as { sourceId?: unknown }).sourceId;
  return isNonEmptyString(sourceId) ? sourceId : null;
}

function readScopedSourceProjectIdsInTransaction(
  memberships: IDBObjectStore,
  projects: IDBObjectStore,
  source: unknown,
  projectIds: string[],
  sourceId: string,
  complete: (projectIds: string[]) => void,
  fail: (error: unknown) => void,
): void {
  const effectiveProjectIds: string[] = [];
  let remaining = projectIds.length;
  if (remaining === 0) { complete([]); return; }
  for (const projectId of projectIds) {
    const projectRequest = projects.get(projectId);
    projectRequest.onsuccess = () => {
      if (!projectRequest.result) { if (--remaining === 0) complete(effectiveProjectIds); return; }
      const request = memberships.index('by_projectId').getAll(projectId);
      request.onsuccess = () => {
        for (const membership of request.result as unknown[]) {
          if (isEffectiveMembership(membership, new Map([[sourceId, source]]), new Map([[projectId, projectRequest.result]])) && (membership as { sourceId: string }).sourceId === sourceId) {
            effectiveProjectIds.push(projectId);
            break;
          }
        }
        if (--remaining === 0) complete([...new Set(effectiveProjectIds)]);
      };
      request.onerror = () => fail(request.error ?? new Error('Unable to inspect scoped membership'));
    };
    projectRequest.onerror = () => fail(projectRequest.error ?? new Error('Unable to inspect scoped project'));
  }
}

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
      [STORES.knowledgeDocuments, STORES.knowledgeChunks, STORES.knowledgeVectors],
      'readwrite',
      (transaction, complete) => {
        transaction.objectStore(STORES.knowledgeDocuments).clear();
        transaction.objectStore(STORES.knowledgeChunks).clear();
        transaction.objectStore(STORES.knowledgeVectors).clear();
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

/**
 * Deletes every vector filed under `documentId` except those whose chunk id
 * is in `keep` with the same content hash. An empty `keep` removes them all.
 */
function pruneDocumentVectorsInTransaction(
  store: IDBObjectStore,
  documentId: string,
  keep: ReadonlyMap<string, string>,
  complete: () => void,
  fail: (error: unknown) => void,
): void {
  const request = store.index('by_documentId').openCursor(documentId);
  request.onsuccess = () => {
    try {
      const cursor = request.result;
      if (!cursor) {
        complete();
        return;
      }
      const vector = cursor.value as Partial<KnowledgeVector> | undefined;
      const keptHash = typeof vector?.id === 'string' ? keep.get(vector.id) : undefined;
      if (keptHash === undefined || keptHash !== vector?.contentHash) cursor.delete();
      cursor.continue();
    } catch (error) {
      fail(error);
    }
  };
  request.onerror = () => fail(request.error ?? new Error('Unable to prune knowledge vectors'));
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
  vectorsStore: IDBObjectStore,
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
        () =>
          pruneDocumentVectorsInTransaction(
            vectorsStore,
            documentId,
            new Map(),
            () => {
              try {
                cursor.delete();
                cursor.continue();
              } catch (error) {
                fail(error);
              }
            },
            fail,
          ),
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

/**
 * A Source url may only enter a MessageReference when it is a parseable
 * http(s) URL. Legacy Sources indexed before url capture legitimately hold an
 * empty string, and that compatibility behavior is preserved; missing,
 * non-string, or malformed urls are rejected so no scoped read can cite them.
 */
function isTrustedSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0) return true;
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}
