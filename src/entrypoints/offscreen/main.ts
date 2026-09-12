import type {
  AsrSliceMessage,
  AsrSliceResponse,
  MediaSegmentMeta,
  OffRotateMessage,
  OffscreenMessage,
  OffscreenRotateResponse,
  OffscreenStartResponse,
  OffscreenStopResponse,
  SliceDeliveryResult,
} from '@/asr/protocol';

/**
 * Records the audio of one tab, a slice at a time.
 *
 * Lives in an offscreen document because `getUserMedia` and `MediaRecorder`
 * need a DOM and the service worker has none. It knows nothing about
 * transcription: it hands finished slices to the worker and lets it deal with
 * the network.
 *
 * Each slice is its own complete recording — the recorder is stopped and
 * started again rather than left running with a timeslice. A `dataavailable`
 * chunk from a running recorder has no container header, so it is not a file
 * any endpoint can decode; only the first chunk of a session would work. The
 * cost is a few milliseconds of audio lost at each boundary.
 */

/** Long enough for context, short enough that the first result comes quickly. */
const SLICE_MS = 25_000;
const ACK_TIMEOUT_MS = 60_000;

let currentRunId: string | null = null;
let currentStartPromise: Promise<void> | null = null;
let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let audioContext: AudioContext | null = null;
let currentSegment: MediaSegmentMeta | null = null;
let stopping = false;
let isFlushing = false;
let sliceIndex = 0;
let sliceTimer: ReturnType<typeof setTimeout> | null = null;
const pendingDeliveries = new Set<Promise<SliceDeliveryResult>>();
let lastFinalDelivery: Promise<SliceDeliveryResult> | null = null;
let runAbortController: AbortController | null = null;
let transitionQueue: Promise<unknown> = Promise.resolve();

const stoppedRunTombstones = new Map<string, number>();
const TOMBSTONE_TTL_MS = 60_000;

function pruneTombstones(): void {
  const now = Date.now();
  for (const [runId, expireAt] of stoppedRunTombstones.entries()) {
    if (expireAt <= now) {
      stoppedRunTombstones.delete(runId);
    }
  }
}

function recordTombstone(runId: string): void {
  pruneTombstones();
  stoppedRunTombstones.set(runId, Date.now() + TOMBSTONE_TTL_MS);
}

function isRunStoppedTombstoned(runId: string): boolean {
  pruneTombstones();
  return stoppedRunTombstones.has(runId);
}

chrome.runtime.onMessage.addListener((message: OffscreenMessage, _sender, sendResponse) => {
  if (message.type === 'OFF_START') {
    void start(message.runId, message.streamId, message.segment).then(
      () => sendResponse({ ok: true } satisfies OffscreenStartResponse),
      (error: unknown) => sendResponse({ ok: false, error: String(error) } satisfies OffscreenStartResponse),
    );
    return true;
  }
  if (message.type === 'OFF_STOP') {
    void stop(message.runId, message.flush).then(
      (result) => sendResponse(result),
      (error: unknown) => sendResponse({ ok: false, error: String(error) } satisfies OffscreenStopResponse),
    );
    return true;
  }
  if (message.type === 'OFF_ROTATE') {
    void rotate(message.runId, message.expectedSegmentId, message.next).then(
      (result) => sendResponse(result),
      (error: unknown) =>
        sendResponse({ ok: false, error: String(error), ignored: true } satisfies OffscreenRotateResponse),
    );
    return true;
  }
  return false;
});

export async function start(
  runId: string,
  streamId: string,
  segment?: MediaSegmentMeta | null,
): Promise<void> {
  if (isRunStoppedTombstoned(runId)) {
    throw new Error('stopped: run has already been stopped');
  }

  if (currentRunId !== null && currentRunId !== runId) {
    // 其它 run 的 OFF_START 返回 busy 且不可抢占/cleanup 当前 stream
    throw new Error('busy: another run is currently active');
  }

  if (currentRunId === runId && currentStartPromise !== null) {
    // 相同run的重复 start 真正幂等：等待同一个初始化 promise
    return currentStartPromise;
  }

  currentRunId = runId;
  stopping = false;
  isFlushing = false;
  sliceIndex = 0;
  runAbortController = new AbortController();

  const initialSegment =
    segment === undefined
      ? { segmentId: 0, mediaStartMs: 0, playbackRate: 1, anchorAt: Date.now() }
      : segment;
  currentSegment = initialSegment;
  runAbortController = new AbortController();

  const startPromise = (async () => {
    let userStream: MediaStream;
    try {
      userStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
        },
      } as MediaStreamConstraints);
    } catch (err) {
      if (currentRunId === runId) {
        currentRunId = null;
        currentStartPromise = null;
      }
      throw err;
    }

    // If stopped, cancelled, or superseded while awaiting getUserMedia:
    if (currentRunId !== runId || stopping || isFlushing || isRunStoppedTombstoned(runId)) {
      userStream.getTracks().forEach((track) => track.stop());
      return;
    }

    stream = userStream;

    // Capturing a tab takes its audio away from the speakers. Route it back, or
    // the user watches the rest of the video in silence.
    const context = new AudioContext();
    audioContext = context;
    context.createMediaStreamSource(stream).connect(context.destination);

    // Recheck run ownership/terminal intent and read the authoritative currentSegment
    if (currentRunId !== runId || stopping || isFlushing || isRunStoppedTombstoned(runId)) {
      return;
    }

    const authoritativeSegment = currentSegment;
    if (authoritativeSegment !== null && recorder === null) {
      recordSlice(runId, authoritativeSegment);
    }
  })();

  currentStartPromise = startPromise;
  return startPromise;
}

function recordSlice(runId: string, segment: MediaSegmentMeta): void {
  if (!stream || stopping || isFlushing || currentRunId !== runId) return;

  const chunks: Blob[] = [];
  const startedAt = Date.now();
  const index = sliceIndex++;
  const anchorAt = segment.anchorAt ?? startedAt;
  const mediaStartMs =
    segment.mediaStartMs + Math.round((startedAt - anchorAt) * segment.playbackRate);
  const playbackRate = segment.playbackRate;
  const segmentId = segment.segmentId;

  const currentRecorder = new MediaRecorder(stream, { mimeType: pickMimeType() });
  recorder = currentRecorder;

  currentRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  currentRecorder.onstop = () => {
    // If run was cancelled or switched to another run, ignore
    if (currentRunId !== runId || stopping) return;

    const blob = new Blob(chunks, { type: currentRecorder.mimeType || 'audio/webm' });
    const final = isFlushing;

    void deliver(blob, index, startedAt, runId, segmentId, mediaStartMs, playbackRate, final);

    // If not flushing and not stopping, and still on same segment, start next slice immediately
    if (
      !isFlushing &&
      !stopping &&
      currentRunId === runId &&
      currentSegment?.segmentId === segmentId
    ) {
      recordSlice(runId, currentSegment);
    }
  };

  currentRecorder.start();

  sliceTimer = setTimeout(() => {
    if (
      currentRecorder.state === 'recording' &&
      currentRunId === runId &&
      !stopping &&
      !isFlushing
    ) {
      try {
        currentRecorder.stop();
      } catch {}
    }
  }, SLICE_MS);
}

function deliver(
  blob: Blob,
  index: number,
  startedAt: number,
  runId: string,
  segmentId: number,
  mediaStartMs: number,
  playbackRate: number,
  final: boolean,
): Promise<SliceDeliveryResult> {
  if (blob.size === 0) return Promise.resolve({ ok: true });

  const promise = (async (): Promise<SliceDeliveryResult> => {
    if (currentRunId !== runId || stopping) {
      return { ok: false, error: 'run stopped before deliver', ignored: true };
    }

    const base64 = await toBase64(blob);
    if (currentRunId !== runId || stopping) {
      return { ok: false, error: 'run stopped before deliver', ignored: true };
    }

    const message: AsrSliceMessage = {
      type: 'ASR_SLICE',
      runId,
      segmentId,
      mediaStartMs,
      playbackRate,
      index,
      startedAt,
      mimeType: blob.type,
      base64,
      final,
    };

    return await sendSliceWithAck(message);
  })();

  if (final) {
    lastFinalDelivery = promise;
  }

  pendingDeliveries.add(promise);
  return promise.finally(() => {
    pendingDeliveries.delete(promise);
  });
}

async function sendSliceWithAck(message: AsrSliceMessage): Promise<SliceDeliveryResult> {
  const abortCtrl = runAbortController;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const timeoutPromise = new Promise<SliceDeliveryResult>((_, reject) => {
    timer = setTimeout(() => reject(new Error('ASR_SLICE ack timeout')), ACK_TIMEOUT_MS);
  });

  const abortPromise = new Promise<SliceDeliveryResult>((resolve) => {
    if (abortCtrl?.signal.aborted) {
      resolve({ ok: false, error: 'cancelled', ignored: true });
      return;
    }
    abortCtrl?.signal.addEventListener(
      'abort',
      () => {
        resolve({ ok: false, error: 'cancelled', ignored: true });
      },
      { once: true },
    );
  });

  try {
    const rawResp = (await Promise.race([
      chrome.runtime.sendMessage(message),
      timeoutPromise,
      abortPromise,
    ])) as AsrSliceResponse | undefined;

    if (!rawResp) {
      return { ok: false, error: 'empty response' };
    }
    if (rawResp.ignored) {
      return { ok: false, error: rawResp.error ?? 'slice ignored', ignored: true };
    }
    if (!rawResp.ok) {
      return { ok: false, error: rawResp.error ?? 'transcription failed', transient: rawResp.transient };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

export function rotate(
  runId: string,
  expectedSegmentId?: number | null,
  next?: MediaSegmentMeta | null,
): Promise<OffscreenRotateResponse> {
  const op = async (): Promise<OffscreenRotateResponse> => {
    if (isRunStoppedTombstoned(runId)) {
      return { ok: false, error: 'stopped: run has already been stopped', ignored: true };
    }
    if (currentRunId !== runId) {
      return { ok: false, error: 'mismatched runId', ignored: true };
    }
    if (stopping || isFlushing) {
      return { ok: false, error: 'already stopping or flushing', ignored: true };
    }

    const activeSegId = currentSegment ? currentSegment.segmentId : null;
    if (expectedSegmentId !== undefined && expectedSegmentId !== activeSegId) {
      return { ok: true, ignored: true, activeSegmentId: activeSegId };
    }

    if (sliceTimer != null) {
      clearTimeout(sliceTimer);
      sliceTimer = null;
    }

    const oldRecorder = recorder;
    recorder = null;
    currentSegment = next ?? null;

    if (oldRecorder && oldRecorder.state === 'recording') {
      let resolveOnStop!: () => void;
      const stoppedPromise = new Promise<void>((resolve) => {
        resolveOnStop = resolve;
      });

      const originalOnStop = oldRecorder.onstop;
      oldRecorder.onstop = (event) => {
        try {
          if (originalOnStop) {
            originalOnStop.call(oldRecorder, event);
          }
        } finally {
          resolveOnStop();
        }
      };

      try {
        oldRecorder.stop();
      } catch {}

      await Promise.race([
        stoppedPromise,
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
    }

    if (stopping || isFlushing || currentRunId !== runId) {
      return { ok: false, error: 'stopped or flushing during rotate', ignored: true };
    }

    if (next != null) {
      recordSlice(runId, next);
      return { ok: true, rotated: true, activeSegmentId: next.segmentId };
    } else {
      return { ok: true, rotated: true, activeSegmentId: null };
    }
  };

  const nextTask = transitionQueue.then(op, op);
  transitionQueue = nextTask.then(() => {}, () => {});
  return nextTask;
}

export async function stop(runId?: string, flush = false): Promise<OffscreenStopResponse> {
  if (runId) {
    recordTombstone(runId);
  }

  if (runId && currentRunId && runId !== currentRunId) {
    return { ok: true, flushed: false };
  }

  if (sliceTimer != null) {
    clearTimeout(sliceTimer);
    sliceTimer = null;
  }

  if (!flush) {
    stopping = true;
    if (runAbortController) {
      runAbortController.abort();
    }
    await cleanupResources();
    return { ok: true, flushed: false };
  }

  isFlushing = true;
  const op = async (): Promise<OffscreenStopResponse> => {
    return await executeFlushStop(runId);
  };

  const nextTask = transitionQueue.then(op, op);
  transitionQueue = nextTask.then(() => {}, () => {});
  return nextTask;
}

async function executeFlushStop(runId?: string): Promise<OffscreenStopResponse> {
  if (runId && currentRunId && runId !== currentRunId) {
    return { ok: true, flushed: false };
  }
  if (stopping) {
    return { ok: true, flushed: false };
  }

  const currentRec = recorder;
  const thisRunId = currentRunId;

  if (currentRec && currentRec.state === 'recording') {
    lastFinalDelivery = null;
    let resolveOnStop!: () => void;
    const stoppedPromise = new Promise<void>((resolve) => {
      resolveOnStop = resolve;
    });

    const originalOnStop = currentRec.onstop;
    currentRec.onstop = (event) => {
      try {
        if (originalOnStop) {
          originalOnStop.call(currentRec, event);
        }
      } finally {
        resolveOnStop();
      }
    };

    const ONSTOP_TIMEOUT_MS = 10_000;
    let onstopTimer: ReturnType<typeof setTimeout> | null = null;
    const onstopTimeoutPromise = new Promise<'timeout'>((resolve) => {
      onstopTimer = setTimeout(() => resolve('timeout'), ONSTOP_TIMEOUT_MS);
    });

    try {
      currentRec.stop();
    } catch {
      // In case recorder threw or was already stopped
    }

    const raceResult = await Promise.race([stoppedPromise, onstopTimeoutPromise]);
    if (onstopTimer != null) clearTimeout(onstopTimer);

    if (raceResult === 'timeout') {
      await cleanupResources();
      return { ok: false, flushed: false, error: 'onstop timeout' };
    }
  }

  // Wait for the final slice delivery if initiated
  let finalResult: SliceDeliveryResult = { ok: true };
  if (lastFinalDelivery) {
    finalResult = await lastFinalDelivery;
  }

  // Also drain any other pending slice deliveries and inspect results
  let anyPendingFailure: SliceDeliveryResult | null = null;
  while (pendingDeliveries.size > 0) {
    const settled = await Promise.allSettled(Array.from(pendingDeliveries));
    for (const item of settled) {
      if (item.status === 'rejected') {
        anyPendingFailure ??= { ok: false, error: String(item.reason) };
      } else if (!item.value.ok || item.value.ignored) {
        anyPendingFailure ??= item.value;
      }
    }
  }

  if (currentRunId === thisRunId) {
    await cleanupResources();
  }

  const failedOutcome = !finalResult.ok || finalResult.ignored ? finalResult : anyPendingFailure;
  if (failedOutcome) {
    return {
      ok: false,
      flushed: false,
      error:
        failedOutcome.error ??
        (failedOutcome.ignored ? 'tail slice delivery ignored' : 'tail slice delivery failed'),
    };
  }

  return { ok: true, flushed: true };
}

async function cleanupResources(): Promise<void> {
  stopping = true;
  isFlushing = false;
  currentRunId = null;
  currentStartPromise = null;
  currentSegment = null;

  if (runAbortController) {
    runAbortController.abort();
    runAbortController = null;
  }

  if (sliceTimer != null) {
    clearTimeout(sliceTimer);
    sliceTimer = null;
  }

  if (recorder) {
    recorder.ondataavailable = null;
    recorder.onstop = null;
    if (recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {}
    }
    recorder = null;
  }

  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }

  if (audioContext) {
    const ctx = audioContext;
    audioContext = null;
    try {
      if (ctx.state !== 'closed') {
        await ctx.close();
      }
    } catch {}
  }
}

export function getOffscreenStateForTesting() {
  return {
    currentRunId,
    currentSegment,
    stream,
    recorder,
    audioContext,
    stopping,
    isFlushing,
    sliceIndex,
    sliceTimer,
    pendingDeliveriesCount: pendingDeliveries.size,
  };
}

export function resetOffscreenForTesting(): void {
  void cleanupResources();
  currentSegment = null;
  pendingDeliveries.clear();
  lastFinalDelivery = null;
  stoppedRunTombstones.clear();
  transitionQueue = Promise.resolve();
}

/**
 * Base64 without the FileReader dance.
 *
 * `btoa` needs a binary string, and building that with `String.fromCharCode`
 * applied to the whole array blows the argument limit on anything over a few
 * tens of kilobytes — hence the chunking.
 */
async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** webm/opus everywhere Chrome runs; the fallback is for future-proofing only. */
function pickMimeType(): string {
  for (const type of ['audio/webm;codecs=opus', 'audio/webm']) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return '';
}
