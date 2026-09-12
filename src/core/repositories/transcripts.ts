import { dbClear, dbCount, dbDelete, dbGet, dbGetAll, dbGetByIndex, dbPut, withTransaction, STORES } from '../db';
import { videoKey as makeVideoKey, type Transcript, type VideoRef } from '../transcript';

/** An original track and a translation into the same language are different rows. */
export type TranscriptKind = 'original' | 'translated';

export interface StoredTranscriptRecord {
  id: string; // `${videoKey}:${kind}:${lang}`
  videoKey: string;
  lang: string;
  /** Absent on rows written before the kind existed; treat those as originals. */
  kind?: TranscriptKind;
  transcript: Transcript;
  updatedAt: number;
  /** Fingerprint of the source cues that produced this translation. */
  originalFingerprint?: string;
}

export function transcriptKind(t: Pick<Transcript, 'source'>): TranscriptKind {
  return t.source === 'translated' ? 'translated' : 'original';
}

/**
 * The kind has to be part of the key.
 *
 * Without it, a Chinese video's own subtitles and a translation *into* Chinese
 * are the same row: the captured original was returned as though it were the
 * translation — so the 原文/译文 switch appeared on every Chinese video with
 * both sides identical — and actually translating one overwrote the original.
 */
const recordId = (videoKey: string, kind: TranscriptKind, lang: string): string =>
  `${videoKey}:${kind}:${lang}`;

/**
 * Rewrites rows written before the kind was part of the key.
 *
 * Those rows are all `${videoKey}:${lang}` and, because translations used to
 * be stored with `source: 'native'`, there is no way to tell an original from
 * a translation after the fact. Re-keying them by what `source` now says would
 * silently present old machine translations as the publisher's own subtitles,
 * so they are dropped instead: originals are re-mirrored from
 * `chrome.storage.local` on the next fetch, and a translation can be
 * regenerated. Leaving them would also leak quota forever, since nothing can
 * address them any more.
 */
export async function purgeLegacyTranscriptRecords(): Promise<void> {
  const all = await dbGetAll<StoredTranscriptRecord>(STORES.transcripts);
  await Promise.all(
    all.filter((record) => record.kind === undefined).map((record) => dbDelete(STORES.transcripts, record.id)),
  );
}

let legacyPurge: Promise<void> | null = null;

/** Runs the purge once per worker, and never lets its failure break a read. */
function ensureLegacyPurged(): Promise<void> {
  legacyPurge ??= purgeLegacyTranscriptRecords().catch((error: unknown) => {
    console.error('[vsub] could not clean up legacy transcript records', error);
  });
  return legacyPurge;
}

export async function saveTranscriptToDB(
  t: Transcript,
  isCurrentOwner?: () => boolean,
): Promise<boolean> {
  await ensureLegacyPurged();

  if (isCurrentOwner && !isCurrentOwner()) {
    return false;
  }

  const vKey = makeVideoKey(t.tid, t.vid);
  const kind = transcriptKind(t);
  const record: StoredTranscriptRecord = {
    id: recordId(vKey, kind, t.lang),
    videoKey: vKey,
    lang: t.lang,
    kind,
    transcript: t,
    updatedAt: Date.now(),
    originalFingerprint: t.originalFingerprint,
  };

  if (!isCurrentOwner) {
    await dbPut(STORES.transcripts, record);
    return true;
  }

  return withTransaction(STORES.transcripts, 'readwrite', (transaction, complete, fail) => {
    // Check still-current ownership inside the transaction immediately before put
    if (!isCurrentOwner()) {
      complete(false);
      return;
    }
    const store = transaction.objectStore(STORES.transcripts);
    const req = store.put(record);
    req.onsuccess = () => {
      complete(true);
    };
    req.onerror = () => {
      fail(req.error);
    };
  });
}

export async function loadTranscriptFromDB(
  refOrTid: VideoRef | string,
  vid?: string,
  lang?: string,
  kind: TranscriptKind = 'original',
  expectedFingerprint?: string,
): Promise<Transcript | null> {
  await ensureLegacyPurged();
  const vKey = typeof refOrTid === 'string' ? `${refOrTid}:${vid}` : makeVideoKey(refOrTid.tid, refOrTid.vid);

  if (lang) {
    const rec = await dbGet<StoredTranscriptRecord>(STORES.transcripts, recordId(vKey, kind, lang));
    if (!rec) return null;
    if (kind === 'translated' && expectedFingerprint !== undefined) {
      const recordFp = rec.originalFingerprint ?? rec.transcript.originalFingerprint;
      if (!recordFp || recordFp !== expectedFingerprint) {
        return null;
      }
    }
    return rec.transcript;
  }

  const allForVideo = await dbGetByIndex<StoredTranscriptRecord>(
    STORES.transcripts,
    'by_videoKey',
    vKey,
  );
  const matching = allForVideo.filter((record) => {
    if ((record.kind ?? 'original') !== kind) return false;
    if (kind === 'translated' && expectedFingerprint !== undefined) {
      const recordFp = record.originalFingerprint ?? record.transcript.originalFingerprint;
      return recordFp !== undefined && recordFp === expectedFingerprint;
    }
    return true;
  });
  if (matching.length === 0) return null;
  matching.sort((a, b) => b.updatedAt - a.updatedAt);
  return matching[0]?.transcript ?? null;
}

export async function listTranscriptsForVideo(
  refOrTid: VideoRef | string,
  vid?: string,
): Promise<Transcript[]> {
  const vKey = typeof refOrTid === 'string' ? `${refOrTid}:${vid}` : makeVideoKey(refOrTid.tid, refOrTid.vid);
  const allForVideo = await dbGetByIndex<StoredTranscriptRecord>(
    STORES.transcripts,
    'by_videoKey',
    vKey,
  );
  allForVideo.sort((a, b) => b.updatedAt - a.updatedAt);
  return allForVideo.map((r) => r.transcript);
}

export async function getTranscriptsStats(): Promise<{ transcriptsCount: number }> {
  const count = await dbCount(STORES.transcripts);
  return { transcriptsCount: count };
}

export async function clearTranscriptsFromDB(): Promise<void> {
  await dbClear(STORES.transcripts);
}
