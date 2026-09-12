import {
  dbCount,
  dbGet,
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

export interface KnowledgeDocument {
  id: string; // `doc_${videoKey}`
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

export async function indexVideoTranscript(
  video: VideoRef,
  title: string,
  transcript: Transcript,
  url?: string,
  options?: { transcriptVersion?: string },
): Promise<KnowledgeDocument> {
  return serializeKnowledgeMutation(async () => {
    const vKey = makeVideoKey(video.tid, video.vid);
    const docId = `doc_${vKey}`;
    const transcriptVersion = options?.transcriptVersion ?? computeTranscriptVersion(transcript);

    // Chunking is intentionally performed before opening the write transaction.
    const chunks = chunkTranscript(docId, vKey, title, transcript.cues);
    const now = Date.now();

    return dbTransaction<KnowledgeDocument>(
      [STORES.knowledgeDocuments, STORES.knowledgeChunks],
      'readwrite',
      (transaction, complete, fail) => {
        try {
          const documents = transaction.objectStore(STORES.knowledgeDocuments);
          const chunksStore = transaction.objectStore(STORES.knowledgeChunks);
          const existingRequest = documents.get(docId);

          existingRequest.onsuccess = () => {
            try {
              const existing = existingRequest.result as KnowledgeDocument | undefined;
              const doc: KnowledgeDocument = {
                id: docId,
                videoKey: vKey,
                title,
                url,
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

              deleteChunksInTransaction(
                chunksStore,
                docId,
                () => {
                  try {
                    documents.put(doc);
                    for (const chunk of chunks) {
                      chunksStore.put(chunk);
                    }
                    complete(doc);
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
          existingRequest.onerror = () => fail(existingRequest.error);
        } catch (error) {
          fail(error);
        }
      },
    );
  });
}

export async function recordKnowledgeFailure(
  video: VideoRef,
  title: string,
  error: unknown,
  transcriptVersion?: string,
  url?: string,
): Promise<KnowledgeDocument> {
  return serializeKnowledgeMutation(async () => {
    const vKey = makeVideoKey(video.tid, video.vid);
    const docId = `doc_${vKey}`;
    const now = Date.now();
    const errorMessage = error instanceof Error ? error.message : String(error);

    return dbTransaction<KnowledgeDocument>(
      [STORES.knowledgeDocuments],
      'readwrite',
      (transaction, complete, fail) => {
        try {
          const documents = transaction.objectStore(STORES.knowledgeDocuments);
          const existingRequest = documents.get(docId);

          existingRequest.onsuccess = () => {
            try {
              const existing = existingRequest.result as KnowledgeDocument | undefined;

              // If document is already successfully indexed, preserve its indexed status,
              // version, and cue/chunk counts. Record the attempted version and error
              // without corrupting searchable state.
              if (existing && existing.status === 'indexed') {
                const doc: KnowledgeDocument = {
                  ...existing,
                  lastAttemptedVersion: transcriptVersion,
                  errorMessage,
                };
                documents.put(doc);
                complete(doc);
                return;
              }

              // Otherwise (no prior index, or prior index was already failed):
              const doc: KnowledgeDocument = {
                id: docId,
                videoKey: vKey,
                title,
                url,
                lang: existing?.lang,
                cuesCount: existing?.cuesCount ?? 0,
                chunksCount: existing?.chunksCount ?? 0,
                createdAt: existing?.createdAt ?? now,
                updatedAt: now,
                status: 'failed',
                transcriptVersion,
                errorMessage,
              };
              documents.put(doc);
              complete(doc);
            } catch (putErr) {
              fail(putErr);
            }
          };
          existingRequest.onerror = () => fail(existingRequest.error);
        } catch (txErr) {
          fail(txErr);
        }
      },
    );
  });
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

  const allChunks = await dbGetAll<KnowledgeChunk>(STORES.knowledgeChunks);

  const scored: Array<KnowledgeChunk & { score: number }> = [];
  for (const chunk of allChunks) {
    const score = scoreChunk(chunk, tokens);
    if (score > 0) {
      scored.push({ ...chunk, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, Math.max(1, limit));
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
