import { getSettings } from './storage';
import { videoKey as makeVideoKey, type Transcript, type VideoRef } from './transcript';
import {
  computeTranscriptVersion,
  getKnowledgeDocument,
  indexSourceTranscript,
  recordSourceKnowledgeFailure,
  type KnowledgeDocument,
} from './repositories/knowledge';
import { getSourceByVideo, hasSourceMembership } from './repositories/sources';
import type { AutoIndexStatus } from './messaging';

export type AutoIndexTrigger = 'transcript-persisted' | 'project-membership';

export interface AutoIndexOptions {
  video: VideoRef;
  title: string;
  url?: string;
  transcript: Transcript;
  force?: boolean;
  trigger?: AutoIndexTrigger;
}

export interface AutoIndexResult {
  ok: boolean;
  status: 'indexed' | 'skipped' | 'failed';
  videoKey: string;
  version?: string;
  document?: KnowledgeDocument;
  error?: string;
  reason?: string;
}

const statusRegistry = new Map<string, AutoIndexStatus>();
const inFlightByVersion = new Map<string, Promise<AutoIndexResult>>();
const videoSerialTails = new Map<string, Promise<unknown>>();
const pendingBackgroundTasks = new Set<Promise<unknown>>();

export function getCachedAutoIndexStatus(videoKey: string): AutoIndexStatus | null {
  return statusRegistry.get(videoKey) ?? null;
}

export async function getAutoIndexStatus(vKey: string): Promise<AutoIndexStatus> {
  const cached = statusRegistry.get(vKey);
  if (cached) return cached;

  const doc = await getKnowledgeDocument(`doc_${vKey}`);
  if (doc) {
    const status: AutoIndexStatus = {
      videoKey: vKey,
      status: doc.errorMessage ? 'failed' : doc.status,
      version: doc.lastAttemptedVersion ?? doc.transcriptVersion,
      updatedAt: doc.updatedAt,
      error: doc.errorMessage,
    };
    statusRegistry.set(vKey, status);
    return status;
  }

  return {
    videoKey: vKey,
    status: 'idle',
    updatedAt: 0,
  };
}

export function recordManualIndexSuccess(vKey: string, doc: KnowledgeDocument): void {
  statusRegistry.set(vKey, {
    videoKey: vKey,
    status: 'indexed',
    version: doc.transcriptVersion,
    updatedAt: doc.updatedAt,
    error: undefined,
  });
}

export function clearAutoIndexStatus(vKey: string): void {
  statusRegistry.delete(vKey);
}

export function resetAutoIndexStateForTesting(): void {
  statusRegistry.clear();
  inFlightByVersion.clear();
  videoSerialTails.clear();
  pendingBackgroundTasks.clear();
}

export function trackPendingAutoIndex(task: Promise<unknown>): void {
  pendingBackgroundTasks.add(task);
  task.finally(() => {
    pendingBackgroundTasks.delete(task);
  });
}

export async function waitForPendingAutoIndex(vKey?: string): Promise<void> {
  if (vKey) {
    const tail = videoSerialTails.get(vKey);
    if (tail) await tail.catch(() => undefined);
  }
  await Promise.all(
    Array.from(pendingBackgroundTasks).map((p) => p.catch(() => undefined)),
  );
  if (!vKey) {
    await Promise.all(Array.from(videoSerialTails.values()).map((p) => p.catch(() => undefined)));
  }
}

export async function autoIndexTranscript(options: AutoIndexOptions): Promise<AutoIndexResult> {
  const { video, title, url, transcript, force, trigger } = options;
  const vKey = makeVideoKey(video.tid, video.vid);

  // 1. Guard against translating transcripts
  if (transcript.source === 'translated') {
    return {
      ok: true,
      status: 'skipped',
      videoKey: vKey,
      reason: 'translation',
    };
  }

  // 2. Guard against incomplete / empty transcript
  if (!transcript.cues || transcript.cues.length === 0) {
    return {
      ok: true,
      status: 'skipped',
      videoKey: vKey,
      reason: 'empty-cues',
    };
  }

  // 3. Read current settings (durable order: after transcript save)
  // Only normal/default trigger reads/respects settings.knowledgeBase.autoIndex;
  // project-membership skips that settings check completely.
  if (trigger !== 'project-membership') {
    const settings = await getSettings();
    if (!settings?.knowledgeBase?.autoIndex) {
      return {
        ok: true,
        status: 'skipped',
        videoKey: vKey,
        reason: 'disabled',
      };
    }
  }

  const source = await getSourceByVideo(video);
  if (!source) {
    return {
      ok: true,
      status: 'skipped',
      videoKey: vKey,
      reason: 'source-not-found',
    };
  }
  if (!(await hasSourceMembership(source.id))) {
    return {
      ok: true,
      status: 'skipped',
      videoKey: vKey,
      reason: 'source-not-in-project',
    };
  }

  // Compute version BEFORE deduplication so full video key + version are distinguished
  const version = computeTranscriptVersion(transcript);
  const dedupeKey = `${vKey}:${version}`;

  // 4. In-flight deduplication by exact video key + version
  const existingInFlight = inFlightByVersion.get(dedupeKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  // 5. Serialize different versions for the same video so version B arriving while
  // version A is in flight does not get coalesced or lost.
  const previousTail = videoSerialTails.get(vKey) ?? Promise.resolve();

  const run = (async (): Promise<AutoIndexResult> => {
    // Wait for prior version mutation on this video to settle
    await previousTail.catch(() => undefined);

    try {
      // Version deduplication against stored index (unless force)
      if (!force) {
        const existingDoc = await getKnowledgeDocument(`doc_${vKey}`);
        if (
          existingDoc &&
          existingDoc.sourceId === source.id &&
          existingDoc.videoKey === vKey &&
          existingDoc.status === 'indexed' &&
          existingDoc.transcriptVersion === version
        ) {
          const outcome: AutoIndexResult = {
            ok: true,
            status: 'skipped',
            videoKey: vKey,
            version,
            reason: 'already-indexed',
            document: existingDoc,
          };
          statusRegistry.set(vKey, {
            videoKey: vKey,
            status: 'skipped',
            version,
            updatedAt: existingDoc.updatedAt,
            reason: 'already-indexed',
          });
          return outcome;
        }
      }

      statusRegistry.set(vKey, {
        videoKey: vKey,
        status: 'indexing',
        version,
        updatedAt: Date.now(),
      });

      const doc = await indexSourceTranscript(source, transcript, {
        transcriptVersion: version,
      });

      const outcome: AutoIndexResult = {
        ok: true,
        status: 'indexed',
        videoKey: vKey,
        version,
        document: doc,
      };
      statusRegistry.set(vKey, {
        videoKey: vKey,
        status: 'indexed',
        version,
        updatedAt: doc.updatedAt,
      });
      return outcome;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      let failedDoc: KnowledgeDocument | undefined;
      try {
        failedDoc = await recordSourceKnowledgeFailure(source, error, version);
      } catch {
        // Storage failure fallback
      }

      statusRegistry.set(vKey, {
        videoKey: vKey,
        status: 'failed',
        version,
        updatedAt: Date.now(),
        error: errorMessage,
      });

      return {
        ok: false,
        status: 'failed',
        videoKey: vKey,
        version,
        error: errorMessage,
        document: failedDoc,
      };
    } finally {
      inFlightByVersion.delete(dedupeKey);
    }
  })();

  inFlightByVersion.set(dedupeKey, run);
  videoSerialTails.set(vKey, run);
  run.finally(() => {
    if (videoSerialTails.get(vKey) === run) {
      videoSerialTails.delete(vKey);
    }
  });

  return run;
}
