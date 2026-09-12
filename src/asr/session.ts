import type { AsrPortEvent, PageVideo, Settings } from '@/core/messaging';
import { normalizeCues, type Cue, type Transcript } from '@/core/transcript';
import { fetchMeta } from '@/capture/adapters/bilibili';
import { fetchBilibiliAudio, SizeError } from './audio-source';
import { AsrHttpError, transcribe } from './transcribe';
import { TRANSCRIBE_FILE_TIMEOUT_MS } from '@/core/net';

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

interface Session {
  tabId: number;
  page: PageVideo;
  settings: Settings;
  emit: (event: AsrPortEvent) => void;
  cues: Cue[];
  /** Playback position and wall clock when recording started; see `sliceOffset`. */
  base: { currentMs: number; at: number } | null;
  recording: boolean;
  cancelled: boolean;
  /** Aborts uploads still in flight when the run is stopped. */
  abort: AbortController;
}

let active: Session | null = null;

export async function start(
  tabId: number,
  page: PageVideo,
  settings: Settings,
  emit: (event: AsrPortEvent) => void,
): Promise<void> {
  if (active) {
    emit({ type: 'error', message: '已经有一个识别任务在跑了。' });
    return;
  }
  if (!settings.asr.enabled) {
    emit({ type: 'error', message: '语音识别没有开启，去设置页打开并填好接口。' });
    return;
  }

  const session: Session = {
    tabId,
    page,
    settings,
    emit,
    cues: [],
    base: null,
    recording: false,
    cancelled: false,
    abort: new AbortController(),
  };
  active = session;

  try {
    if (await tryDownload(session)) return;
    await startRecording(session);
  } catch (error) {
    session.emit({ type: 'error', message: (error as Error).message });
    // Silent: the error above is this run's terminal event already.
    await stop({ silent: true });
  }
}

/** Returns true when the whole video was transcribed from a downloaded file. */
async function tryDownload(session: Session): Promise<boolean> {
  if (session.page.tid !== 'bilibili') return false;

  session.emit({ type: 'stage', text: '正在下载音频…' });
  try {
    const meta = await fetchMeta(session.page.url);
    if (!meta) return false;

    const audio = await fetchBilibiliAudio(session.page, meta, (received, total) => {
      const size = total ? `${(received / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB` : `${(received / 1048576).toFixed(1)} MB`;
      session.emit({ type: 'stage', text: `正在下载音频… ${size}` });
    });
    if (!audio) return false;
    if (session.cancelled) return true;

    session.emit({ type: 'stage', text: '音频下好了，正在识别…' });
    const cues = await transcribe(session.settings.asr, audio, {
      language: asrLanguage(session),
      signal: session.abort.signal,
      // The whole track in one request — the slow part, and the whole reason
      // this path beats recording the tab.
      timeoutMs: TRANSCRIBE_FILE_TIMEOUT_MS,
    });
    if (session.cancelled) return true;

    session.cues = cues;
    await finish(session);
    return true;
  } catch (error) {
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

async function startRecording(session: Session): Promise<void> {
  await ensureOffscreen();

  const streamId = await getMediaStreamId(session.tabId);

  session.base = { currentMs: session.page.currentMs, at: Date.now() };
  session.recording = true;

  const reply = (await chrome.runtime.sendMessage({ type: 'OFF_START', streamId })) as
    | { ok: true }
    | { ok: false; error: string };
  if (!reply?.ok) throw new Error(`录音启动失败：${reply?.error ?? '未知原因'}`);

  session.emit({
    type: 'stage',
    text: '正在边播边识别。让视频播着，识别结果会一段段出现；点「停止」结束。',
  });
}

/**
 * Handles one recorded slice from the offscreen document.
 *
 * Slices are transcribed as they arrive and may finish out of order, which does
 * not matter: each carries its own timestamps and the cues are sorted at the
 * end.
 */
export async function handleSlice(slice: {
  startedAt: number;
  mimeType: string;
  base64: string;
}): Promise<void> {
  const session = active;
  if (!session || !session.recording || session.cancelled) return;

  const binary = atob(slice.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: slice.mimeType });
  try {
    const cues = await transcribe(
      session.settings.asr,
      { blob, filename: 'slice.webm' },
      {
        language: asrLanguage(session),
        offsetMs: sliceOffset(session, slice.startedAt),
        signal: session.abort.signal,
      },
    );
    if (session.cancelled || cues.length === 0) return;

    session.cues = normalizeCues([...session.cues, ...cues]);
    // The whole list, not the delta. Every slice comes back indexed from zero,
    // and slices can finish out of order, so appending raw deltas in the panel
    // would give duplicate keys and rows sorted by luck. `normalizeCues` has
    // just re-sorted and re-indexed the lot.
    session.emit({ type: 'cues', cues: session.cues });
  } catch (error) {
    // Stop already aborted this upload and emitted the run's terminal event.
    // Reporting the resulting AbortError would tell the user recognition is
    // still going after it has ended.
    if (session.cancelled) return;

    // A rejected key or model name will reject every remaining slice too.
    // Ending the run here costs one failed upload instead of one per 25
    // seconds for the rest of the video. `stop` is *not* silent: whatever was
    // recognised before this point is only persisted by the `done` event it
    // emits, and discarding half an hour of work over one bad response is a
    // far worse outcome than the failure itself.
    if (error instanceof AsrHttpError && error.isFatal) {
      const reason = `${error.message} 已停止识别。`;
      session.emit({ type: 'stage', text: reason });
      void stop({ reason });
      return;
    }

    // One transient failure is not worth ending the run over — the next slice
    // may well succeed — but the user should see that something went wrong.
    // Re-state how to stop: this message replaces the standing instructions.
    session.emit({
      type: 'stage',
      text: `有一段没识别成功：${(error as Error).message} 识别继续，点「停止」可结束。`,
    });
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

/** Ends the run, keeping whatever was recognised. */
export async function stop(
  options: {
    silent?: boolean;
    /** Shown instead of the generic copy when nothing was recognised. */
    reason?: string;
  } = {},
): Promise<void> {
  const session = active;
  if (!session) return;
  session.cancelled = true;
  active = null;
  // Cancel uploads already in flight. A 25-second slice is several megabytes
  // and is still billable after the user has pressed stop.
  session.abort.abort();

  if (session.recording) {
    await chrome.runtime.sendMessage({ type: 'OFF_STOP' }).catch(() => {
      // Already gone.
    });
    await closeOffscreen();
  }

  if (options.silent) return;

  if (session.cues.length > 0) {
    await finish(session);
    return;
  }

  // Every path has to end in a terminal event. The panel keeps its port open
  // waiting for one, so staying quiet here — which is what stopping during the
  // download leg used to do — leaves the button stuck on "停止识别" with no way
  // back short of closing the side panel.
  session.emit({
    type: 'error',
    message: options.reason ?? (session.recording ? '没识别出任何内容。' : '已取消。'),
  });
}

async function finish(session: Session): Promise<void> {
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
  session.emit({ type: 'done', transcript });
  active = null;
}

/**
 * Wrapped by hand because @types/chrome only knows the callback form.
 *
 * The tab has to be one the extension was invoked on, which the side-panel
 * button satisfies; the rejection carries Chrome's own explanation when it is
 * not.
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

async function closeOffscreen(): Promise<void> {
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    // Not open.
  }
}
