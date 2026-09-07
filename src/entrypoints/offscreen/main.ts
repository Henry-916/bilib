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

interface StartMessage {
  type: 'OFF_START';
  streamId: string;
}

type OffscreenMessage = StartMessage | { type: 'OFF_STOP' };

let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let stopping = false;
let sliceIndex = 0;
let sliceTimer: number | null = null;

chrome.runtime.onMessage.addListener((message: OffscreenMessage, _sender, sendResponse) => {
  if (message.type === 'OFF_START') {
    void start(message.streamId).then(
      () => sendResponse({ ok: true }),
      (error: unknown) => sendResponse({ ok: false, error: String(error) }),
    );
    return true;
  }
  if (message.type === 'OFF_STOP') {
    stop();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

async function start(streamId: string): Promise<void> {
  stop();
  stopping = false;
  sliceIndex = 0;

  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId },
    },
  } as MediaStreamConstraints);

  // Capturing a tab takes its audio away from the speakers. Route it back, or
  // the user watches the rest of the video in silence.
  const context = new AudioContext();
  context.createMediaStreamSource(stream).connect(context.destination);

  recordSlice();
}

function recordSlice(): void {
  if (!stream || stopping) return;

  const chunks: Blob[] = [];
  const startedAt = Date.now();
  const index = sliceIndex++;

  recorder = new MediaRecorder(stream, { mimeType: pickMimeType() });
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };
  recorder.onstop = () => {
    const blob = new Blob(chunks, { type: recorder?.mimeType ?? 'audio/webm' });
    void deliver(blob, index, startedAt);
    // Start the next slice immediately; the gap is the handful of
    // milliseconds it takes to construct a new recorder.
    recordSlice();
  };

  recorder.start();
  sliceTimer = self.setTimeout(() => {
    if (recorder?.state === 'recording') recorder.stop();
  }, SLICE_MS);
}

async function deliver(blob: Blob, index: number, startedAt: number): Promise<void> {
  if (blob.size === 0) return;
  // runtime.sendMessage serialises to JSON, so a Blob cannot go through and a
  // byte array would cost about four characters per byte. Base64 is a third of
  // that for the same bytes.
  await chrome.runtime
    .sendMessage({
      type: 'ASR_SLICE',
      index,
      startedAt,
      mimeType: blob.type,
      base64: await toBase64(blob),
    })
    .catch(() => {
      // The worker stopped listening — the run was cancelled.
    });
}

function stop(): void {
  stopping = true;
  if (sliceTimer != null) {
    clearTimeout(sliceTimer);
    sliceTimer = null;
  }
  if (recorder?.state === 'recording') {
    // Drop the handler first: the running slice is incomplete and restarting
    // from onstop would defeat the stop.
    recorder.onstop = null;
    recorder.stop();
  }
  recorder = null;
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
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
