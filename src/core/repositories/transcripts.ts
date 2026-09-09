import { dbClear, dbCount, dbGet, dbGetByIndex, dbPut, STORES } from '../db';
import { videoKey as makeVideoKey, type Transcript, type VideoRef } from '../transcript';

export interface StoredTranscriptRecord {
  id: string; // `${videoKey}:${lang}`
  videoKey: string;
  lang: string;
  transcript: Transcript;
  updatedAt: number;
}

export async function saveTranscriptToDB(t: Transcript): Promise<void> {
  const vKey = makeVideoKey(t.tid, t.vid);
  const record: StoredTranscriptRecord = {
    id: `${vKey}:${t.lang}`,
    videoKey: vKey,
    lang: t.lang,
    transcript: t,
    updatedAt: Date.now(),
  };
  await dbPut(STORES.transcripts, record);
}

export async function loadTranscriptFromDB(
  refOrTid: VideoRef | string,
  vid?: string,
  lang?: string,
): Promise<Transcript | null> {
  const vKey = typeof refOrTid === 'string' ? `${refOrTid}:${vid}` : makeVideoKey(refOrTid.tid, refOrTid.vid);

  if (lang) {
    const rec = await dbGet<StoredTranscriptRecord>(STORES.transcripts, `${vKey}:${lang}`);
    return rec?.transcript ?? null;
  }

  const allForVideo = await dbGetByIndex<StoredTranscriptRecord>(
    STORES.transcripts,
    'by_videoKey',
    vKey,
  );
  if (allForVideo.length === 0) return null;
  allForVideo.sort((a, b) => b.updatedAt - a.updatedAt);
  return allForVideo[0]?.transcript ?? null;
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
