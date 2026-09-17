import { dbClear, dbPut, STORES } from '@/core/db';
import type { Project } from '@/core/domain';
import {
  chunkTranscript,
  computeTranscriptVersion,
  type KnowledgeChunk,
  type KnowledgeDocument,
} from '@/core/repositories/knowledge';
import { addVideoToProject } from '@/core/repositories/sources';
import type { Cue, Transcript } from '@/core/transcript';
import type { EvalDataset, EvalSource } from './dataset';

export interface SeededDataset {
  dataset: EvalDataset;
  projectIdByKey: Map<string, string>;
  sourceIdByKey: Map<string, string>;
  /** Persisted chunk id -> dataset chunk key. */
  chunkKeyById: Map<string, string>;
  chunkIdByKey: Map<string, string>;
  /** Persisted Source id -> dataset Project keys it belongs to. */
  projectKeysBySourceId: Map<string, string[]>;
  documentIdBySourceKey: Map<string, string>;
}

/** Deterministic id so candidate order, and therefore tie order, never varies between runs. */
export function evalProjectId(key: string): string {
  return `eval-project-${key}`;
}

function sourceCues(source: EvalSource): Cue[][] {
  const flat = source.chunks.flatMap((chunk) => chunk.cues);
  let idx = 0;
  return source.chunks.map((chunk) =>
    chunk.cues.map((cue) => {
      const next = flat[idx + 1];
      const built: Cue = {
        idx,
        fromMs: cue.fromMs,
        toMs: next ? next.fromMs : cue.fromMs + 6_000,
        content: cue.text,
      };
      idx += 1;
      return built;
    }),
  );
}

/**
 * Loads a dataset into IndexedDB through the production repositories.
 *
 * Projects are stored with fixed ids; Sources and memberships are created by
 * `addVideoToProject`. Knowledge rows use the exact document/chunk records the
 * indexer writes, and chunk text is formatted by the production
 * `chunkTranscript`. The only difference from live indexing is that chunk
 * boundaries follow the dataset's passages instead of the 600-character
 * packing, so every relevance label points at a stable chunk.
 */
export async function seedDataset(dataset: EvalDataset): Promise<SeededDataset> {
  await Promise.all(Object.values(STORES).map((store) => dbClear(store)));

  const projectIdByKey = new Map<string, string>();
  for (const project of dataset.projects) {
    const row: Project = { id: evalProjectId(project.key), name: project.name, createdAt: 1, updatedAt: 1 };
    await dbPut(STORES.projects, row);
    projectIdByKey.set(project.key, row.id);
  }

  const sourceIdByKey = new Map<string, string>();
  const chunkKeyById = new Map<string, string>();
  const chunkIdByKey = new Map<string, string>();
  const projectKeysBySourceId = new Map<string, string[]>();
  const documentIdBySourceKey = new Map<string, string>();

  for (const source of dataset.sources) {
    let sourceId: string | null = null;
    for (const projectKey of source.projectKeys) {
      const persisted = await addVideoToProject(projectIdByKey.get(projectKey)!, {
        video: { tid: source.tid, vid: source.vid },
        title: source.title,
        url: source.url,
      });
      sourceId = persisted.id;
    }
    if (!sourceId) throw new Error(`Source ${source.key} has no project`);
    sourceIdByKey.set(source.key, sourceId);
    projectKeysBySourceId.set(sourceId, [...source.projectKeys]);

    const videoKey = `${source.tid}:${source.vid}`;
    const documentId = `doc_${videoKey}`;
    documentIdBySourceKey.set(source.key, documentId);
    const cueGroups = sourceCues(source);
    const allCues = cueGroups.flat();
    const transcript: Transcript = { tid: source.tid, vid: source.vid, lang: 'zh-CN', cues: allCues, source: 'native', fetchedAt: 1 };

    const rows: KnowledgeChunk[] = cueGroups.map((cues, index) => {
      const [formatted] = chunkTranscript(documentId, videoKey, source.title, cues, Number.MAX_SAFE_INTEGER, sourceId!);
      if (!formatted) throw new Error(`Chunk ${source.key}#${index} produced no content`);
      return { ...formatted, id: `${documentId}_chunk_${index}`, chunkIndex: index };
    });
    const document: KnowledgeDocument = {
      id: documentId,
      sourceId,
      videoKey,
      title: source.title,
      url: source.url,
      lang: transcript.lang,
      cuesCount: allCues.length,
      chunksCount: rows.length,
      createdAt: 1,
      updatedAt: 1,
      status: 'indexed',
      transcriptVersion: computeTranscriptVersion(transcript),
    };
    await dbPut(STORES.knowledgeDocuments, document);
    for (const [index, row] of rows.entries()) {
      await dbPut(STORES.knowledgeChunks, row);
      const key = source.chunks[index]!.key;
      chunkKeyById.set(row.id, key);
      chunkIdByKey.set(key, row.id);
    }
  }

  return { dataset, projectIdByKey, sourceIdByKey, chunkKeyById, chunkIdByKey, projectKeysBySourceId, documentIdBySourceKey };
}
