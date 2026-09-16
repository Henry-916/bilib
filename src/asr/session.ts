import type { AsrPortEvent, PageVideo, Settings } from '@/core/messaging';
import { normalizeCues, type Cue, type Transcript } from '@/core/transcript';
import { fetchMeta } from '@/capture/adapters/bilibili';
import { fetchBilibiliAudio, SizeError } from './audio-source';
import { AsrHttpError, transcribe } from './transcribe';
import { TRANSCRIBE_FILE_TIMEOUT_MS } from '@/core/net';
import type {
  AsrMediaEventMessage,
  AsrMediaEventType,
  AsrMediaSnapshot,
  AsrSliceMessage,
  AsrSliceResponse,
  MediaSegmentMeta,
  OffRotateMessage,
  OffStartMessage,
  OffStopMessage,
  OffscreenRotateResponse,
  OffscreenStartResponse,
  OffscreenStopResponse,
} from './protocol';

/**
 * One speech-recognition run.
 *
 * Two ways to get the audio, tried in that order:
 *
 *  1. Download it. Bilibili's DASH manifest has an audio-only track, so the
 *     whole video can be transcribed in one request, far faster than real
 *     time, with the endpoint's own segment timestamps.
 *  2. Record the tab as it plays. Works anywhere, but only at playback speed —
 *     a forty-minute video takes forty minutes.
 *
 * Only one run at a time: the second would fight the first for the tab's audio
 * and write into the same transcript.
 */

const OFFSCREEN_PATH = 'offscreen.html';

/**
 * Whole-file download transcription duration limit.
 * Qwen Audio enforces a maximum audio duration of 5 minutes (300,000 ms) per synchronous request.
 */
export const MAX_WHOLE_FILE_DURATION_MS = 5 * 60 * 1000;

export type SessionState = 'starting' | 'downloading' | 'recording' | 'stopping' | 'stopped';

export type VideoRevalidator = (tabId: number) => Promise<PageVideo | null> | PageVideo | null;

export interface SessionStartOptions {
  revalidateVideo?: VideoRevalidator;
}

export type StartOptions = SessionStartOptions;

/* ------------------------------------------------ Timeline & State Machine */

export interface MediaTimelineState {
  observerId: string;
  lastEventSeq: number;
  suspended: boolean;
  activeSegment: MediaSegmentMeta | null;
  nextSegmentId: number;
  lastPlaybackRate: number;
  lastCurrentMs: number;
  knownSegments: Map<number, MediaSegmentMeta>;
}

export type TimelineTransition =
  | { type: 'ignore'; reason: string }
  | { type: 'none' }
  | { type: 'suspend'; expectedSegmentId: number | null; next: null }
  | { type: 'start_segment'; expectedSegmentId: null; next: MediaSegmentMeta }
  | { type: 'rotate_segment'; expectedSegmentId: number | null; next: MediaSegmentMeta };

export function commitTimelineTransition(
  state: MediaTimelineState,
  event: AsrMediaEventMessage,
  transition: TimelineTransition,
): void {
  state.lastEventSeq = event.eventSeq;
  state.lastCurrentMs = event.currentMs;
  const currentRate = event.playbackRate || state.lastPlaybackRate || 1;

  if (transition.type === 'suspend') {
    state.suspended = true;
    state.activeSegment = null;
  } else if (transition.type === 'start_segment' || transition.type === 'rotate_segment') {
    state.suspended = false;
    state.lastPlaybackRate = currentRate;
    state.nextSegmentId = Math.max(state.nextSegmentId, transition.next.segmentId + 1);
    state.activeSegment = transition.next;
    state.knownSegments.set(transition.next.segmentId, transition.next);
  } else if (transition.type === 'none') {
    if (event.eventType === 'ratechange' && state.suspended) {
      state.lastPlaybackRate = currentRate;
    }
  }
}

export function createTimelineState(
  observerId: string,
  snapshot: AsrMediaSnapshot,
  initialSegment: MediaSegmentMeta | null,
): MediaTimelineState {
  const isPlaying = !snapshot.paused && !snapshot.seeking;
  const playbackRate = snapshot.playbackRate || 1;
  const knownSegments = new Map<number, MediaSegmentMeta>();

  let activeSegment: MediaSegmentMeta | null = null;
  let nextSegmentId = 0;

  if (initialSegment !== null && isPlaying) {
    activeSegment = initialSegment;
    knownSegments.set(initialSegment.segmentId, initialSegment);
    nextSegmentId = initialSegment.segmentId + 1;
  }

  return {
    observerId,
    lastEventSeq: 0,
    suspended: !isPlaying,
    activeSegment,
    nextSegmentId,
    lastPlaybackRate: playbackRate,
    lastCurrentMs: snapshot.currentMs,
    knownSegments,
  };
}

export function reduceMediaEvent(
  state: MediaTimelineState,
  event: AsrMediaEventMessage,
  autoCommit = true,
): TimelineTransition {
  if (event.observerId !== state.observerId) {
    return { type: 'ignore', reason: 'mismatched observerId' };
  }
  if (event.eventSeq <= state.lastEventSeq) {
    return { type: 'ignore', reason: 'duplicate or out-of-order eventSeq' };
  }

  const currentRate = event.playbackRate || state.lastPlaybackRate || 1;

  let transition: TimelineTransition;

  switch (event.eventType) {
    case 'pause':
    case 'seeking': {
      if (!state.suspended) {
        const oldSegment = state.activeSegment;
        transition = {
          type: 'suspend',
          expectedSegmentId: oldSegment ? oldSegment.segmentId : null,
          next: null,
        };
      } else {
        transition = { type: 'none' };
      }
      break;
    }

    case 'play': {
      const canPlay = !event.paused && !event.seeking;
      if (canPlay && state.suspended) {
        const newSegId = state.nextSegmentId;
        const newSeg: MediaSegmentMeta = {
          segmentId: newSegId,
          mediaStartMs: event.currentMs,
          playbackRate: currentRate,
          anchorAt: event.timestamp || Date.now(),
        };
        transition = {
          type: 'start_segment',
          expectedSegmentId: null,
          next: newSeg,
        };
      } else {
        transition = { type: 'none' };
      }
      break;
    }

    case 'seeked': {
      const canPlay = !event.paused && !event.seeking;
      if (canPlay) {
        const newSegId = state.nextSegmentId;
        const newSeg: MediaSegmentMeta = {
          segmentId: newSegId,
          mediaStartMs: event.currentMs,
          playbackRate: currentRate,
          anchorAt: event.timestamp || Date.now(),
        };

        if (state.suspended) {
          transition = {
            type: 'start_segment',
            expectedSegmentId: null,
            next: newSeg,
          };
        } else {
          const oldSegment = state.activeSegment;
          transition = {
            type: 'rotate_segment',
            expectedSegmentId: oldSegment ? oldSegment.segmentId : null,
            next: newSeg,
          };
        }
      } else {
        transition = { type: 'none' };
      }
      break;
    }

    case 'ratechange': {
      const isRateChanged = Math.abs(currentRate - state.lastPlaybackRate) > 1e-4;
      if (!isRateChanged) {
        transition = { type: 'none' };
      } else if (state.suspended) {
        transition = { type: 'none' };
      } else {
        const oldSegment = state.activeSegment;
        const newSegId = state.nextSegmentId;
        const newSeg: MediaSegmentMeta = {
          segmentId: newSegId,
          mediaStartMs: event.currentMs,
          playbackRate: currentRate,
          anchorAt: event.timestamp || Date.now(),
        };
        transition = {
          type: 'rotate_segment',
          expectedSegmentId: oldSegment ? oldSegment.segmentId : null,
          next: newSeg,
        };
      }
      break;
    }

    default:
      transition = { type: 'none' };
      break;
  }

  if (autoCommit) {
    commitTimelineTransition(state, event, transition);
  }

  return transition;
}

/* ------------------------------------------------------------------ Session */

export interface Session {
  runId: string;
  tabId: number;
  page: PageVideo;
  settings: Settings;
  emit: (event: AsrPortEvent) => void;
  cues: Cue[];
  /** Playback position and wall clock when recording started; see `sliceOffset`. */
  base: { currentMs: number; at: number } | null;
  state: SessionState;
  recording: boolean;
  cancelled: boolean;
  /** Aborts uploads still in flight when the run is stopped. */
  abort: AbortController;
  pendingSlices: Set<Promise<void>>;
  stopPromise: Promise<void> | null;
  hasEmittedTerminal: boolean;
  teardownOwner: number;
  observerId: string | null;
  timeline: MediaTimelineState | null;
  processedSlices: Set<string>;
  mediaEventQueue: Promise<unknown>;
  revalidateVideo?: VideoRevalidator;
}

let active: Session | null = null;

export function hasRun(runId: string): boolean {
  return active?.runId === runId;
}

export function getActiveSessionForTest(): Session | null {
  return active;
}

export function resetSessionForTest(): void {
  active = null;
}

function isSessionTerminated(session: Session): boolean {
  return (
    active !== session ||
    session.cancelled ||
    session.abort.signal.aborted ||
    (session.state as SessionState) === 'stopped' ||
    (session.state as SessionState) === 'stopping'
  );
}

function emitTerminal(
  session: Session,
  event: { type: 'done'; transcript: Transcript } | { type: 'error'; message: string },
): void {
  if (session.hasEmittedTerminal) return;
  session.hasEmittedTerminal = true;
  session.emit(event);
}

export async function start(
  tabId: number,
  page: PageVideo,
  settings: Settings,
  emit: (event: AsrPortEvent) => void,
  runIdOrOptions?: string | SessionStartOptions | VideoRevalidator,
  options?: SessionStartOptions | VideoRevalidator,
): Promise<void> {
  let runId: string;
  let revalidateVideo: VideoRevalidator | undefined;

  if (typeof runIdOrOptions === 'string') {
    runId = runIdOrOptions;
    if (typeof options === 'function') {
      revalidateVideo = options;
    } else if (options && typeof options === 'object') {
      revalidateVideo = options.revalidateVideo;
    }
  } else if (typeof runIdOrOptions === 'function') {
    runId = crypto.randomUUID();
    revalidateVideo = runIdOrOptions;
  } else if (runIdOrOptions && typeof runIdOrOptions === 'object') {
    runId = crypto.randomUUID();
    revalidateVideo = runIdOrOptions.revalidateVideo;
  } else {
    runId = crypto.randomUUID();
  }

  if (active) {
    emit({ type: 'error', message: '已经有一个识别任务在跑了。' });
    return;
  }
  if (!settings.asr.enabled) {
    emit({ type: 'error', message: '语音识别没有开启，去设置页打开并填好接口。' });
    return;
  }

  const session: Session = {
    runId,
    tabId,
    page,
    settings,
    emit,
    cues: [],
    base: null,
    state: 'starting',
    recording: false,
    cancelled: false,
    abort: new AbortController(),
    pendingSlices: new Set(),
    stopPromise: null,
    hasEmittedTerminal: false,
    teardownOwner: 0,
    observerId: null,
    timeline: null,
    processedSlices: new Set(),
    mediaEventQueue: Promise.resolve(),
    revalidateVideo,
  };
  active = session;

  try {
    session.state = 'downloading';
    if (await tryDownload(session)) return;
    if (isSessionTerminated(session)) return;

    await startRecording(session);
  } catch (error) {
    if (isSessionTerminated(session)) return;
    emitTerminal(session, { type: 'error', message: (error as Error).message });
    // Silent: the error above is this run's terminal event already.
    await stop({ silent: true, mode: 'cancel', targetRunId: runId });
  }
}

/** Returns true when the whole video was transcribed from a downloaded file. */
async function tryDownload(session: Session): Promise<boolean> {
  if (session.page.tid !== 'bilibili') return false;
  if (isSessionTerminated(session)) return false;

  const durationMs = session.page.durationMs;
  const isEligibleDuration =
    typeof durationMs === 'number' &&
    Number.isFinite(durationMs) &&
    durationMs > 0 &&
    durationMs <= MAX_WHOLE_FILE_DURATION_MS;

  if (!isEligibleDuration) {
    const reason =
      typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > MAX_WHOLE_FILE_DURATION_MS
        ? '视频时长超过 5 分钟（模型单次识别上限 5 分钟）'
        : '视频时长未知或无效（模型单次识别上限 5 分钟）';
    session.emit({
      type: 'stage',
      text: `${reason}，改成边播边录。`,
    });
    return false;
  }

  session.emit({ type: 'stage', text: '正在下载音频…' });
  try {
    const meta = await fetchMeta(session.page.url, { signal: session.abort.signal });
    if (isSessionTerminated(session)) return false;
    if (!meta) return false;

    const audio = await fetchBilibiliAudio(
      session.page,
      meta,
      (received, total) => {
        if (isSessionTerminated(session)) return;
        const size = total
          ? `${(received / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB`
          : `${(received / 1048576).toFixed(1)} MB`;
        session.emit({ type: 'stage', text: `正在下载音频… ${size}` });
      },
      { signal: session.abort.signal },
    );
    if (isSessionTerminated(session)) return false;
    if (!audio) return false;

    session.emit({ type: 'stage', text: '音频下好了，正在识别…' });
    const cues = await transcribe(session.settings.asr, audio, {
      language: asrLanguage(session),
      signal: session.abort.signal,
      // The whole track in one request — the slow part, and the whole reason
      // this path beats recording the tab.
      timeoutMs: TRANSCRIBE_FILE_TIMEOUT_MS,
    });
    if (isSessionTerminated(session)) return false;

    session.cues = cues;
    await finish(session);
    return true;
  } catch (error) {
    if (
      isSessionTerminated(session) ||
      session.abort.signal.aborted ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
      return false;
    }
    // A rejection from the recognition endpoint itself — bad key, wrong model
    // name — is not something recording differently can fix.
    // Falling through would retry the identical failure once per 25-second
    // slice for the length of the video, then report "nothing recognised".
    if (error instanceof AsrHttpError && error.isFatal) throw error;

    // Everything else (download, manifest, size) falls through to recording,
    // which works everywhere. Say why, or a video that quietly took the slow
    // path looks like a bug.
    const why = error instanceof SizeError ? error.message : (error as Error).message;
    session.emit({ type: 'stage', text: `${why} 改成边播边录。` });
    return false;
  }
}

async function cleanupObserver(session: Session): Promise<void> {
  if (session.observerId) {
    const observerId = session.observerId;
    session.observerId = null;
    if (typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
      await chrome.tabs
        .sendMessage(session.tabId, {
          type: 'CS_ASR_MEDIA_STOP',
          observerId,
        })
        .catch(() => {});
    }
  }
}

async function startRecording(session: Session): Promise<void> {
  await ensureOffscreen();
  if (isSessionTerminated(session)) {
    await closeOffscreen(session);
    return;
  }

  if (session.revalidateVideo) {
    let freshPage: PageVideo | null = null;
    try {
      freshPage = await session.revalidateVideo(session.tabId);
    } catch {
      freshPage = null;
    }

    if (isSessionTerminated(session)) {
      await closeOffscreen(session);
      return;
    }

    if (!freshPage || freshPage.tid !== session.page.tid || freshPage.vid !== session.page.vid) {
      await closeOffscreen(session);
      throw new Error('视频已变更，请重新开启语音识别。');
    }

    session.page = {
      ...session.page,
      ...freshPage,
    };
  }

  const streamId = await getMediaStreamId(session.tabId);
  if (isSessionTerminated(session)) {
    await closeOffscreen(session);
    return;
  }

  const observerId = crypto.randomUUID();
  session.observerId = observerId;

  let initialSnapshot: AsrMediaSnapshot = {
    currentMs: session.page.currentMs,
    paused: session.page.paused ?? false,
    seeking: false,
    playbackRate: 1,
    durationMs: session.page.durationMs,
  };

  if (typeof chrome !== 'undefined' && chrome.tabs?.sendMessage) {
    const obsReply = (await chrome.tabs
      .sendMessage(session.tabId, {
        type: 'CS_ASR_MEDIA_START',
        observerId,
      })
      .catch(() => null)) as { ok: boolean; snapshot?: AsrMediaSnapshot; error?: string } | null;

    if (obsReply && obsReply.ok && obsReply.snapshot) {
      initialSnapshot = obsReply.snapshot;
    } else if (obsReply && obsReply.ok === false) {
      throw new Error(`视频监听启动失败：${obsReply.error ?? '未找到视频'}`);
    }
  }

  if (isSessionTerminated(session)) {
    await cleanupObserver(session);
    await closeOffscreen(session);
    return;
  }

  const isPlaying = !initialSnapshot.paused && !initialSnapshot.seeking;
  let initialSegment: MediaSegmentMeta | null = null;
  if (isPlaying) {
    initialSegment = {
      segmentId: 0,
      mediaStartMs: initialSnapshot.currentMs,
      playbackRate: initialSnapshot.playbackRate || 1,
      anchorAt: Date.now(),
    };
  }

  session.timeline = createTimelineState(observerId, initialSnapshot, initialSegment);
  session.base = { currentMs: initialSnapshot.currentMs, at: Date.now() };
  session.recording = true;
  session.state = 'recording';

  const startMsg: OffStartMessage = {
    type: 'OFF_START',
    runId: session.runId,
    streamId,
    segment: initialSegment,
  };
  const reply = (await chrome.runtime.sendMessage(startMsg).catch(
    (err: unknown) => ({ ok: false, error: String(err) }) as OffscreenStartResponse,
  )) as OffscreenStartResponse;

  if (isSessionTerminated(session)) {
    await cleanupObserver(session);
    if ((session.state as SessionState) === 'stopping' && !session.cancelled && active === session) {
      // Flush is in progress and owns the stop protocol:
      // Silently return without sending OFF_STOP, without closeOffscreen, without emitting stage.
      return;
    }

    // Cancelled, stopped, or superseded
    if (session.stopPromise) {
      await session.stopPromise;
    } else {
      await stop({ mode: 'cancel', targetRunId: session.runId, silent: true });
    }
    return;
  }

  if (!reply?.ok) {
    await cleanupObserver(session);
    throw new Error(`录音启动失败：${reply?.error ?? '未知原因'}`);
  }

  session.emit({
    type: 'stage',
    text: '正在边播边识别。让视频播着，识别结果会一段段出现；点「停止」结束。',
  });
}

export function handleMediaEvent(
  tabId: number,
  event: AsrMediaEventMessage,
): Promise<{ ok: boolean; ignored?: boolean; reason?: string; error?: string; activeSegmentId?: number | null }> {
  const session = active;
  if (!session) {
    return Promise.resolve({ ok: false, ignored: true, reason: 'no active session' });
  }
  if (session.tabId !== tabId) {
    return Promise.resolve({ ok: false, ignored: true, reason: 'mismatched tab' });
  }
  if (!session.observerId || session.observerId !== event.observerId) {
    return Promise.resolve({ ok: false, ignored: true, reason: 'mismatched observer' });
  }
  if (session.state !== 'recording' || session.cancelled) {
    return Promise.resolve({ ok: false, ignored: true, reason: 'session not recording' });
  }
  if (!session.timeline) {
    return Promise.resolve({ ok: false, ignored: true, reason: 'no timeline state' });
  }

  const op = async (): Promise<{
    ok: boolean;
    ignored?: boolean;
    reason?: string;
    error?: string;
    activeSegmentId?: number | null;
  }> => {
    if (active !== session || session.cancelled || session.state !== 'recording' || !session.timeline) {
      return { ok: false, ignored: true, reason: 'session no longer recording' };
    }

    // Propose transition without mutating state (autoCommit = false)
    const transition = reduceMediaEvent(session.timeline, event, false);
    if (transition.type === 'ignore') {
      return { ok: true, ignored: true, reason: transition.reason };
    }
    if (transition.type === 'none') {
      commitTimelineTransition(session.timeline, event, transition);
      return { ok: true };
    }

    const rotateMsg: OffRotateMessage = {
      type: 'OFF_ROTATE',
      runId: session.runId,
      expectedSegmentId: transition.expectedSegmentId,
      next: transition.next,
    };

    const reply = (await chrome.runtime.sendMessage(rotateMsg).catch(
      (err: unknown) => ({ ok: false, error: String(err) }) as OffscreenRotateResponse,
    )) as OffscreenRotateResponse;

    if (active !== session || session.cancelled) {
      return { ok: false, ignored: true, reason: 'session cancelled during rotate' };
    }

    // 1. Accepted transition: commit the proposal
    if (reply?.ok === true && !reply?.ignored) {
      commitTimelineTransition(session.timeline, event, transition);
      return { ok: true, activeSegmentId: reply.activeSegmentId };
    }

    // 2. Ignored transition: check if response proves target transition is ALREADY active (idempotent success)
    if (reply?.ignored === true) {
      let isTargetAlreadyActive = false;

      if (transition.next === null) {
        // Proposed suspend: only safe if activeSegmentId === null
        if (reply.activeSegmentId === null) {
          isTargetAlreadyActive = true;
        }
      } else if (
        reply.activeSegmentId !== undefined &&
        reply.activeSegmentId !== null &&
        reply.activeSegmentId === transition.next.segmentId
      ) {
        // Proposed next segment: only safe if returned activeSegmentId === proposed next.segmentId
        // AND that segment is known/metadata matches the proposed immutable target
        const existing = session.timeline.knownSegments.get(reply.activeSegmentId);
        if (
          existing &&
          existing.mediaStartMs === transition.next.mediaStartMs &&
          Math.abs(existing.playbackRate - transition.next.playbackRate) < 1e-4
        ) {
          isTargetAlreadyActive = true;
        }
      }

      if (isTargetAlreadyActive) {
        // Target is already confirmed active in offscreen: commit transition
        commitTimelineTransition(session.timeline, event, transition);
        return { ok: true, ignored: true, activeSegmentId: reply.activeSegmentId };
      }

      // If active segment differs, is absent where needed, unknown, or response is otherwise insufficient,
      // do NOT update event sequencing/live timeline to continue.
      // Terminally cancel/abort the run like unexplained rotate failure.
      const reason = `录音状态与媒体事件不一致：offscreen activeSegmentId=${String(reply.activeSegmentId)}，期望 target=${transition.next ? transition.next.segmentId : 'null'}`;
      session.emit({
        type: 'stage',
        text: `录音状态转换失败：${reason}，已停止识别。`,
      });
      void stop({
        reason: `录音状态转换失败：${reason}`,
        mode: 'cancel',
        targetRunId: session.runId,
      });

      return { ok: false, error: reason, ignored: true };
    }

    // 3. Unexplained failure: abort the run to prevent invalid cue mapping
    const errMessage = reply?.error ?? 'rotate rejected by offscreen';
    session.emit({
      type: 'stage',
      text: `录音状态转换失败：${errMessage}，已停止识别。`,
    });
    void stop({
      reason: `录音状态转换失败：${errMessage}`,
      mode: 'cancel',
      targetRunId: session.runId,
    });

    return { ok: false, error: errMessage };
  };

  const nextTask = session.mediaEventQueue.then(op, op);
  session.mediaEventQueue = nextTask.then(() => {}, () => {});
  return nextTask;
}

/**
 * Handles one recorded slice from the offscreen document.
 *
 * Slices are transcribed as they arrive and may finish out of order, which does
 * not matter: each carries its own timestamps and the cues are sorted at the
 * end.
 */
export async function handleSlice(slice: AsrSliceMessage): Promise<AsrSliceResponse> {
  const session = active;
  if (!session || session.runId !== slice.runId) {
    return { ok: false, error: 'mismatched or stale runId', ignored: true };
  }
  if (session.cancelled || session.state === 'stopped') {
    return { ok: false, error: 'session cancelled or stopped', ignored: true };
  }

  const segmentId = slice.segmentId ?? 0;
  const segment = session.timeline?.knownSegments.get(segmentId);

  // If session has timeline, reject unknown segment
  if (session.timeline && !segment) {
    return { ok: false, error: `unknown segmentId: ${segmentId}`, ignored: true };
  }

  // Reject mismatched immutable slice metadata
  if (segment) {
    if (slice.playbackRate !== undefined && Math.abs(slice.playbackRate - segment.playbackRate) > 1e-4) {
      return { ok: false, error: 'mismatched immutable slice metadata: playbackRate', ignored: true };
    }
    if (slice.mediaStartMs !== undefined && slice.mediaStartMs < segment.mediaStartMs) {
      return { ok: false, error: 'mismatched immutable slice metadata: mediaStartMs', ignored: true };
    }
  }

  const sliceKey = `${segmentId}:${slice.index}`;
  if (session.processedSlices.has(sliceKey)) {
    return { ok: false, error: `duplicate slice: ${sliceKey}`, ignored: true };
  }
  session.processedSlices.add(sliceKey);

  const mediaStartMs =
    slice.mediaStartMs ??
    (segment
      ? segment.mediaStartMs +
        Math.round((slice.startedAt - (segment.anchorAt ?? slice.startedAt)) * segment.playbackRate)
      : sliceOffset(session, slice.startedAt));
  const playbackRate = slice.playbackRate ?? (segment ? segment.playbackRate : 1);

  let resolveWork!: () => void;
  const workPromise = new Promise<void>((resolve) => {
    resolveWork = resolve;
  });
  session.pendingSlices.add(workPromise);

  try {
    const binary = atob(slice.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const blob = new Blob([bytes], { type: slice.mimeType });

    const localCues = await transcribe(
      session.settings.asr,
      { blob, filename: 'slice.webm' },
      {
        language: asrLanguage(session),
        signal: session.abort.signal,
      },
    );

    if (active !== session || session.cancelled || session.runId !== slice.runId) {
      return { ok: false, error: 'session superseded or cancelled', ignored: true };
    }

    if (localCues.length > 0) {
      // Map local ASR cues in session after transcription, using mediaStartMs + localCueMs * playbackRate
      const mappedCues = localCues.map((cue) => ({
        ...cue,
        fromMs: Math.round(mediaStartMs + cue.fromMs * playbackRate),
        toMs: Math.round(mediaStartMs + cue.toMs * playbackRate),
      }));

      session.cues = normalizeCues([...session.cues, ...mappedCues]);
      session.emit({ type: 'cues', cues: session.cues });
    }
    return { ok: true };
  } catch (error) {
    // Stop already aborted this upload and emitted the run's terminal event.
    // Reporting the resulting AbortError would tell the user recognition is
    // still going after it has ended.
    if (session.cancelled || active !== session || session.runId !== slice.runId) {
      return { ok: false, error: 'cancelled or aborted', ignored: true };
    }

    // A rejected key or model name will reject every remaining slice too.
    // Ending the run here costs one failed upload instead of one per 25
    // seconds for the rest of the video. `stop` is *not* silent: whatever was
    // recognised before this point is only persisted by the `done` event it
    // emits, and discarding half an hour of work over one bad response is a
    // far worse outcome than the failure itself.
    if (error instanceof AsrHttpError && error.isFatal) {
      const reason = `${error.message} 已停止识别。`;
      session.emit({ type: 'stage', text: reason });
      void stop({ reason, mode: 'flush', targetRunId: session.runId });
      return { ok: false, error: error.message };
    }

    // One transient failure is not worth ending the run over — the next slice
    // may well succeed — but the user should see that something went wrong.
    // Re-state how to stop: this message replaces the standing instructions.
    session.emit({
      type: 'stage',
      text: `有一段没识别成功：${(error as Error).message} 识别继续，点「停止」可结束。`,
    });
    return { ok: false, error: (error as Error).message, transient: true };
  } finally {
    session.pendingSlices.delete(workPromise);
    resolveWork();
  }
}

/**
 * What to tell the recognition endpoint about the audio's language.
 *
 * `undefined` means "do not send the parameter", which lets the endpoint
 * detect the language itself. That is the right default: the old behaviour
 * derived the hint from the UI language setting, so watching an English video
 * with a Chinese interface asserted the audio was Chinese and wrecked the
 * recognition.
 */
function asrLanguage(session: Session): string | undefined {
  const configured = session.settings.asr.language ?? 'auto';
  return configured === 'auto' ? undefined : configured;
}

/**
 * Where a slice sits in the video.
 *
 * Wall-clock elapsed time added to the playback position at the start. That
 * assumes the video plays straight through at normal speed: pausing or seeking
 * mid-recording pushes every later timestamp out. Reading the real position per
 * slice would mean messaging the tab from here on every slice, and the drift
 * only matters to someone who is watching normally anyway.
 */
function sliceOffset(session: Session, startedAt: number): number {
  if (!session.base) return 0;
  return session.base.currentMs + (startedAt - session.base.at);
}

export interface StopOptions {
  silent?: boolean;
  /** Shown instead of the generic copy when nothing was recognised. */
  reason?: string;
  mode?: 'flush' | 'cancel';
  targetRunId?: string;
}

/** Ends the run, keeping whatever was recognised. */
export async function stop(options: StopOptions = {}): Promise<void> {
  const session = active;
  if (!session) return;
  if (options.targetRunId && session.runId !== options.targetRunId) {
    return;
  }
  if (session.state === 'stopped') {
    return;
  }

  const mode = options.mode ?? 'flush';

  if (mode === 'cancel') {
    // If already in cancel teardown, return the existing cancel promise (idempotent)
    if (session.cancelled && session.stopPromise) {
      return session.stopPromise;
    }

    const wasRecording = session.recording || session.base !== null;
    session.cancelled = true;
    session.state = 'stopping';
    session.abort.abort();
    void cleanupObserver(session);

    if (!options.silent) {
      emitTerminal(session, {
        type: 'error',
        message: options.reason ?? '已取消。',
      });
    }

    const cancelToken = ++session.teardownOwner;

    const cancelCleanupPromise = (async () => {
      try {
        if (wasRecording) {
          const stopMsg: OffStopMessage = {
            type: 'OFF_STOP',
            runId: session.runId,
            flush: false,
          };
          await chrome.runtime.sendMessage(stopMsg).catch(() => {});
        }
        if (session.teardownOwner === cancelToken) {
          await closeOffscreen(session);
        }
      } finally {
        if (session.teardownOwner === cancelToken) {
          session.state = 'stopped';
          if (active === session) {
            active = null;
          }
        }
      }
    })();

    session.stopPromise = cancelCleanupPromise;
    return cancelCleanupPromise;
  }

  // mode === 'flush'
  if (session.stopPromise) {
    return session.stopPromise;
  }

  const flushToken = ++session.teardownOwner;

  session.stopPromise = (async () => {
    session.state = 'stopping';
    void cleanupObserver(session);
    let stopReply: OffscreenStopResponse | null = null;

    try {
      if (session.base !== null || session.recording) {
        const stopMsg: OffStopMessage = {
          type: 'OFF_STOP',
          runId: session.runId,
          flush: true,
        };
        stopReply = (await chrome.runtime.sendMessage(stopMsg).catch(() => null)) as OffscreenStopResponse | null;

        // Drain all pending slices in background before completing
        while (session.pendingSlices.size > 0) {
          if (session.teardownOwner !== flushToken || session.cancelled) break;
          await Promise.allSettled(Array.from(session.pendingSlices));
        }

        if (session.teardownOwner === flushToken) {
          await closeOffscreen(session);
        }
      } else {
        // Stopped during download or initialization
        session.cancelled = true;
        session.abort.abort();
        if (session.teardownOwner === flushToken) {
          await closeOffscreen(session);
        }
      }
    } finally {
      if (session.teardownOwner === flushToken) {
        session.state = 'stopped';
        if (active === session) {
          active = null;
        }
      }
    }

    if (options.silent) {
      return;
    }

    // Stopped before recording started (initialization or download)
    if (session.base === null && !session.recording) {
      emitTerminal(session, {
        type: 'error',
        message: options.reason ?? '已取消。',
      });
      return;
    }

    // If superseded by cancel, exit immediately
    if (session.teardownOwner !== flushToken || session.cancelled) {
      return;
    }

    const flushOk = stopReply?.ok === true && stopReply?.flushed === true;
    if (!flushOk) {
      if (session.cues.length > 0) {
        session.emit({
          type: 'stage',
          text: `尾片识别失败：${stopReply?.error ?? '未成功交付'}，保留已识别内容。`,
        });
        await finish(session);
      } else {
        emitTerminal(session, {
          type: 'error',
          message: options.reason ?? stopReply?.error ?? '尾片识别失败。',
        });
      }
      return;
    }

    if (session.cues.length > 0) {
      await finish(session);
      return;
    }

    emitTerminal(session, {
      type: 'error',
      message: options.reason ?? '没识别出任何内容。',
    });
  })();

  return session.stopPromise;
}

async function finish(session: Session): Promise<void> {
  if (session.cancelled || session.hasEmittedTerminal) return;
  void cleanupObserver(session);
  const transcript: Transcript = {
    tid: session.page.tid,
    vid: session.page.vid,
    source: 'asr',
    // What was actually asked for, not what the interface language happens to
    // be. With auto-detection there is nothing to claim, so say so rather than
    // mislabelling an English recording as Chinese.
    lang: asrLanguage(session) ?? 'unknown',
    cues: normalizeCues(session.cues),
    fetchedAt: Date.now(),
  };
  emitTerminal(session, { type: 'done', transcript });
  session.state = 'stopped';
  if (active === session) {
    active = null;
  }
}

/**
 * Wrapped by hand because @types/chrome only knows the callback form.
 *
 * The tab has to be one the extension was invoked on under an activeTab permission
 * grant. A side panel click alone does NOT satisfy tabCapture invocation in Chrome MV3;
 * action-bound permission must be established and owned by the caller/background flow
 * before tabCapture is acquired just-in-time here. The rejection carries Chrome's own
 * explanation when it is not.
 */
function getMediaStreamId(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(`拿不到标签页的音频：${error.message}`));
      else resolve(streamId);
    });
  });
}

async function ensureOffscreen(): Promise<void> {
  const url = chrome.runtime.getURL(OFFSCREEN_PATH);
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType],
    documentUrls: [url],
  });
  if (existing.length > 0) return;

  await chrome.offscreen.createDocument({
    url,
    reasons: ['USER_MEDIA' as chrome.offscreen.Reason],
    justification: '录制当前标签页的声音，交给语音识别接口转成字幕。',
  });
}

async function closeOffscreen(session?: Session): Promise<void> {
  if (session && active !== null && active !== session) {
    // Teardown of old session must never close another active session
    return;
  }
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Not open.
  }
}
