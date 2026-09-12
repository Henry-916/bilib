import { beforeEach, describe, expect, it, vi } from 'vitest';

class MockMediaRecorder {
  static isTypeSupported = vi.fn().mockReturnValue(true);
  state: 'inactive' | 'recording' | 'paused' = 'inactive';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: ((event: Event) => void) | null = null;
  stream: MediaStream;
  options?: MediaRecorderOptions;
  mimeType: string;

  static instances: MockMediaRecorder[] = [];

  constructor(stream: MediaStream, options?: MediaRecorderOptions) {
    this.stream = stream;
    this.options = options;
    this.mimeType = options?.mimeType || 'audio/webm';
    MockMediaRecorder.instances.push(this);
  }

  start() {
    this.state = 'recording';
  }

  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    if (this.ondataavailable) {
      this.ondataavailable({ data: new Blob(['audio-data'], { type: this.mimeType }) });
    }
    if (this.onstop) {
      this.onstop(new Event('stop'));
    }
  }
}

class MockAudioContext {
  destination = {};
  createMediaStreamSource = vi.fn().mockReturnValue({
    connect: vi.fn(),
  });
  close = vi.fn().mockResolvedValue(undefined);
  static instances: MockAudioContext[] = [];

  constructor() {
    MockAudioContext.instances.push(this);
  }
}

vi.stubGlobal('MediaRecorder', MockMediaRecorder);
vi.stubGlobal('AudioContext', MockAudioContext);
vi.stubGlobal('chrome', {
  runtime: {
    sendMessage: vi.fn().mockResolvedValue({ ok: true }),
    onMessage: {
      addListener: vi.fn(),
    },
  },
});

const {
  start,
  stop,
  rotate,
  getOffscreenStateForTesting,
  resetOffscreenForTesting,
} = await import('./main');

describe('Offscreen Tab Audio Recorder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockMediaRecorder.instances = [];
    MockAudioContext.instances = [];
    resetOffscreenForTesting();

    vi.stubGlobal('MediaRecorder', MockMediaRecorder);
    vi.stubGlobal('AudioContext', MockAudioContext);
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: true }),
        onMessage: {
          addListener: vi.fn(),
        },
      },
    });
  });

  it('(b) stop while offscreen getUserMedia is awaiting: resuming stops tracks and does not start recorder', async () => {
    let resolveUserMedia!: (stream: MediaStream) => void;
    const userMediaPromise = new Promise<MediaStream>((resolve) => {
      resolveUserMedia = resolve;
    });

    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockReturnValue(userMediaPromise),
      },
    });

    // Start recording for run-1
    const startPromise = start('run-1', 'stream-id');

    // Stop before getUserMedia completes
    await stop('run-1', false);

    // Now getUserMedia completes
    resolveUserMedia(mockStream);
    await startPromise;

    // Verify: stream tracks stopped, recorder never created, AudioContext never created
    expect(stopTrackMock).toHaveBeenCalled();
    const state = getOffscreenStateForTesting();
    expect(state.recorder).toBeNull();
    expect(state.audioContext).toBeNull();
    expect(MockMediaRecorder.instances).toHaveLength(0);
    expect(MockAudioContext.instances).toHaveLength(0);
  });

  it('(d) flush-stop before 25s delivers one final tail slice and does not start next slice', async () => {
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    const sentMessages: unknown[] = [];
    const sendMessageMock = vi.fn().mockImplementation((msg: unknown) => {
      sentMessages.push(msg);
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMessageMock,
        onMessage: {
          addListener: vi.fn(),
        },
      },
    });

    // Start recording
    await start('run-1', 'stream-id');
    expect(MockMediaRecorder.instances).toHaveLength(1);
    const rec1 = MockMediaRecorder.instances[0]!;
    expect(rec1.state).toBe('recording');

    // Flush stop before 25s
    await stop('run-1', true);

    // Verify delivered slices
    const sliceMessages = sentMessages.filter(
      (msg: unknown) => (msg as { type?: string } | undefined)?.type === 'ASR_SLICE',
    );
    expect(sliceMessages).toHaveLength(1);
    expect(sliceMessages[0]).toMatchObject({
      type: 'ASR_SLICE',
      runId: 'run-1',
      final: true,
    });

    // MediaRecorder was not recreated
    expect(MockMediaRecorder.instances).toHaveLength(1);

    // Resources cleaned up
    expect(stopTrackMock).toHaveBeenCalled();
    const state = getOffscreenStateForTesting();
    expect(state.recorder).toBeNull();
    expect(state.stream).toBeNull();
    expect(state.audioContext).toBeNull();
  });

  it('stale OFF_STOP with mismatched runId is ignored', async () => {
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    await start('run-2', 'stream-id');
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-2');

    // Stale stop with run-1
    await stop('run-1', true);

    // Run 2 is still active
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-2');
    expect(stopTrackMock).not.toHaveBeenCalled();

    // Matching stop with run-2
    await stop('run-2', true);
    expect(getOffscreenStateForTesting().currentRunId).toBeNull();
    expect(stopTrackMock).toHaveBeenCalled();
  });

  it('A getUserMedia pending -> cancel A -> B start 并拥有状态 -> A late reject, B 不受影响', async () => {
    let rejectUserMediaA!: (err: Error) => void;
    const userMediaPromiseA = new Promise<MediaStream>((_, reject) => {
      rejectUserMediaA = reject;
    });

    const stopTrackMockB = vi.fn();
    const mockStreamB = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMockB }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockImplementation((constraints: { audio: { mandatory: { chromeMediaSourceId: string } } }) => {
          if (constraints.audio.mandatory.chromeMediaSourceId === 'stream-A') {
            return userMediaPromiseA;
          }
          return Promise.resolve(mockStreamB);
        }),
      },
    });

    // Run A starts and is awaiting getUserMedia
    const startPromiseA = start('run-A', 'stream-A');

    // Cancel A
    await stop('run-A', false);

    // Run B starts and owns offscreen
    await start('run-B', 'stream-B');
    const stateB = getOffscreenStateForTesting();
    expect(stateB.currentRunId).toBe('run-B');
    expect(stateB.stream).toBe(mockStreamB);
    const recorderB = stateB.recorder;
    expect(recorderB).not.toBeNull();

    // Now A late rejects
    rejectUserMediaA(new Error('Tab closed for A'));
    await startPromiseA.catch(() => {});

    // B must remain completely unaffected!
    const stateBAfter = getOffscreenStateForTesting();
    expect(stateBAfter.currentRunId).toBe('run-B');
    expect(stateBAfter.stream).toBe(mockStreamB);
    expect(stateBAfter.recorder).toBe(recorderB);
    expect(stopTrackMockB).not.toHaveBeenCalled();

    await stop('run-B', false);
  });

  it('A getUserMedia pending -> cancel A -> B start 并拥有状态 -> A late resolve, A tracks 被 stop 且 B 不受影响', async () => {
    let resolveUserMediaA!: (stream: MediaStream) => void;
    const userMediaPromiseA = new Promise<MediaStream>((resolve) => {
      resolveUserMediaA = resolve;
    });

    const stopTrackMockA = vi.fn();
    const mockStreamA = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMockA }]),
    } as unknown as MediaStream;

    const stopTrackMockB = vi.fn();
    const mockStreamB = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMockB }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockImplementation((constraints: { audio: { mandatory: { chromeMediaSourceId: string } } }) => {
          if (constraints.audio.mandatory.chromeMediaSourceId === 'stream-A') {
            return userMediaPromiseA;
          }
          return Promise.resolve(mockStreamB);
        }),
      },
    });

    // Run A starts and is awaiting getUserMedia
    const startPromiseA = start('run-A', 'stream-A');

    // Cancel A
    await stop('run-A', false);

    // Run B starts and owns offscreen
    await start('run-B', 'stream-B');
    const stateB = getOffscreenStateForTesting();
    expect(stateB.currentRunId).toBe('run-B');
    expect(stateB.stream).toBe(mockStreamB);
    const recorderB = stateB.recorder;

    // Now A late resolves with mockStreamA
    resolveUserMediaA(mockStreamA);
    await startPromiseA;

    // A's resolved stream tracks must be stopped!
    expect(stopTrackMockA).toHaveBeenCalled();

    // B must remain completely intact!
    const stateBAfter = getOffscreenStateForTesting();
    expect(stateBAfter.currentRunId).toBe('run-B');
    expect(stateBAfter.stream).toBe(mockStreamB);
    expect(stateBAfter.recorder).toBe(recorderB);
    expect(stopTrackMockB).not.toHaveBeenCalled();

    await stop('run-B', false);
  });

  it('same-run OFF_START real idempotency: 首次 pending 时 second start 等待同个 promise，成功仅建一个 recorder，失败两者皆失败', async () => {
    let resolveUserMedia!: (stream: MediaStream) => void;
    let rejectUserMedia!: (err: Error) => void;
    let userMediaPromise = new Promise<MediaStream>((resolve, reject) => {
      resolveUserMedia = resolve;
      rejectUserMedia = reject;
    });

    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    const getUserMediaMock = vi.fn().mockImplementation(() => userMediaPromise);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: getUserMediaMock,
      },
    });

    // 1. Concurrent start calls for same run
    let call1Finished = false;
    let call2Finished = false;
    const p1 = start('run-idem', 'stream-1').then(() => {
      call1Finished = true;
    });
    const p2 = start('run-idem', 'stream-1').then(() => {
      call2Finished = true;
    });

    // Neither should finish while getUserMedia is pending (cannot be ok early)
    await new Promise((r) => setTimeout(r, 10));
    expect(call1Finished).toBe(false);
    expect(call2Finished).toBe(false);
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);

    // Resolve getUserMedia
    resolveUserMedia(mockStream);
    await Promise.all([p1, p2]);

    expect(call1Finished).toBe(true);
    expect(call2Finished).toBe(true);
    // Only one recorder and one AudioContext created
    expect(MockMediaRecorder.instances).toHaveLength(1);
    expect(MockAudioContext.instances).toHaveLength(1);

    await stop('run-idem', false);

    // 2. Both calls fail if getUserMedia fails
    MockMediaRecorder.instances = [];
    MockAudioContext.instances = [];
    userMediaPromise = new Promise<MediaStream>((resolve, reject) => {
      resolveUserMedia = resolve;
      rejectUserMedia = reject;
    });

    const errP1 = start('run-fail', 'stream-1');
    const errP2 = start('run-fail', 'stream-1');

    rejectUserMedia(new Error('Permission denied'));
    await expect(errP1).rejects.toThrow('Permission denied');
    await expect(errP2).rejects.toThrow('Permission denied');
    expect(getOffscreenStateForTesting().currentRunId).toBeNull();
  });

  it('OFF_STOP (flush/cancel) 先到、延迟 OFF_START 后到同 run: 绝不创建 stream/recorder/context', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    const getUserMediaMock = vi.fn().mockResolvedValue(mockStream);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: getUserMediaMock,
      },
    });

    // 1. OFF_STOP arrives before OFF_START for run-early-stop
    await stop('run-early-stop', true);

    // 2. Delayed OFF_START arrives for the same run
    await expect(start('run-early-stop', 'stream-id')).rejects.toThrow(/stopped/);

    // Verify: no recorder, context, or stream created
    const state = getOffscreenStateForTesting();
    expect(state.recorder).toBeNull();
    expect(state.audioContext).toBeNull();
    expect(state.stream).toBeNull();
    expect(getUserMediaMock).not.toHaveBeenCalled();

    // 3. Different future run is NOT blocked
    await start('run-future-ok', 'stream-id');
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-future-ok');
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
    await stop('run-future-ok', false);
  });

  it('异 run 的 OFF_START 返回 busy 且不抢占/不 cleanup 当前 stream', async () => {
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    await start('run-active', 'stream-active');
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-active');

    // Attempt start with a different runId
    await expect(start('run-other', 'stream-other')).rejects.toThrow(/busy/);

    // Current run must still be active and its tracks must not be stopped
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-active');
    expect(stopTrackMock).not.toHaveBeenCalled();

    // After explicit stop of current run, new run can start
    await stop('run-active', false);
    expect(getOffscreenStateForTesting().currentRunId).toBeNull();

    await start('run-other', 'stream-other');
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-other');
    await stop('run-other', false);
  });

  it('final send reject 不成功 flush', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockRejectedValue(new Error('Network disconnected')),
        onMessage: { addListener: vi.fn() },
      },
    });

    await start('run-rej', 'stream-rej');
    const result = await stop('run-rej', true);

    expect(result.ok).toBe(false);
    expect(result.flushed).toBe(false);
    expect(result.error).toContain('Network disconnected');
  });

  it('final send ack timeout 不成功 flush', async () => {
    vi.useFakeTimers();
    try {
      const mockStream = {
        getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
      } as unknown as MediaStream;

      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(mockStream),
        },
      });

      // sendMessage never resolves
      vi.stubGlobal('chrome', {
        runtime: {
          sendMessage: vi.fn().mockReturnValue(new Promise(() => {})),
          onMessage: { addListener: vi.fn() },
        },
      });

      await start('run-ack-to', 'stream-to');

      const stopPromise = stop('run-ack-to', true);

      // Fast-forward past ACK_TIMEOUT_MS (60s)
      await vi.advanceTimersByTimeAsync(65_000);

      const result = await stopPromise;
      expect(result.ok).toBe(false);
      expect(result.flushed).toBe(false);
      expect(result.error).toContain('ASR_SLICE ack timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  it('final send ignored 不成功 flush', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockResolvedValue({ ok: false, ignored: true, error: 'mismatched runId' }),
        onMessage: { addListener: vi.fn() },
      },
    });

    await start('run-ign', 'stream-ign');
    const result = await stop('run-ign', true);

    expect(result.ok).toBe(false);
    expect(result.flushed).toBe(false);
    expect(result.error).toContain('mismatched runId');
  });

  it('onstop timeout 不成功 flush', async () => {
    vi.useFakeTimers();
    try {
      const mockStream = {
        getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
      } as unknown as MediaStream;

      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(mockStream),
        },
      });

      await start('run-onstop-to', 'stream-to');
      const rec = MockMediaRecorder.instances[0]!;

      // Make rec.stop NOT invoke onstop
      rec.stop = vi.fn();

      const stopPromise = stop('run-onstop-to', true);

      // Advance past ONSTOP_TIMEOUT_MS (10s)
      await vi.advanceTimersByTimeAsync(11_000);

      const result = await stopPromise;
      expect(result.ok).toBe(false);
      expect(result.flushed).toBe(false);
      expect(result.error).toBe('onstop timeout');
    } finally {
      vi.useRealTimers();
    }
  });

  /* ------------------------------------------------ Phase 2 Rotate Tests */

  it('rotate transition does not wait for slice delivery ACK and retains old blob', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    let resolveSliceAck!: (val: unknown) => void;
    const sliceAckPromise = new Promise((resolve) => {
      resolveSliceAck = resolve;
    });

    const sentMessages: unknown[] = [];
    const sendMessageMock = vi.fn().mockImplementation((msg: { type?: string }) => {
      sentMessages.push(msg);
      if (msg.type === 'ASR_SLICE') {
        return sliceAckPromise; // Never-resolving / pending slice ACK
      }
      return Promise.resolve({ ok: true });
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: sendMessageMock,
        onMessage: { addListener: vi.fn() },
      },
    });

    // Start with segment 0
    await start('run-rotate-1', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    expect(MockMediaRecorder.instances).toHaveLength(1);
    const rec0 = MockMediaRecorder.instances[0]!;
    expect(rec0.state).toBe('recording');

    // Call rotate to segment 1 while slice ACK will hang
    let rotateFinished = false;
    const rotatePromise = rotate('run-rotate-1', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 2.0,
      anchorAt: Date.now(),
    }).then((res) => {
      rotateFinished = true;
      return res;
    });

    // Rotate must resolve promptly WITHOUT waiting for slice delivery ACK!
    const rotateResp = await rotatePromise;
    expect(rotateFinished).toBe(true);
    expect(rotateResp.ok).toBe(true);
    expect(rotateResp.rotated).toBe(true);
    expect(rotateResp.activeSegmentId).toBe(1);

    // Old recorder was sealed, next recorder promptly started
    expect(MockMediaRecorder.instances).toHaveLength(2);
    expect(rec0.state).toBe('inactive');
    const rec1 = MockMediaRecorder.instances[1]!;
    expect(rec1.state).toBe('recording');

    // Slice for segment 0 was delivered and retained
    const slice0Msg = sentMessages.find(
      (m: unknown) => (m as { type?: string; segmentId?: number })?.segmentId === 0,
    );
    expect(slice0Msg).toBeDefined();
    expect(slice0Msg).toMatchObject({
      type: 'ASR_SLICE',
      runId: 'run-rotate-1',
      segmentId: 0,
      final: false,
    });

    // Pending deliveries tracks the un-acknowledged slice
    expect(getOffscreenStateForTesting().pendingDeliveriesCount).toBe(1);

    // Release the slice ack
    resolveSliceAck({ ok: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(getOffscreenStateForTesting().pendingDeliveriesCount).toBe(0);

    await stop('run-rotate-1', false);
  });

  it('stale or duplicate rotate with mismatched expectedSegmentId is safely guarded', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    await start('run-stale-rotate', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    expect(MockMediaRecorder.instances).toHaveLength(1);

    // Mismatched expectedSegmentId: expected 99, but active is 0
    const rotateResp = await rotate('run-stale-rotate', 99, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.0,
    });

    expect(rotateResp.ok).toBe(true);
    expect(rotateResp.ignored).toBe(true);
    expect(rotateResp.activeSegmentId).toBe(0);

    // Recorder was NOT recreated or stopped
    expect(MockMediaRecorder.instances).toHaveLength(1);
    expect(MockMediaRecorder.instances[0]!.state).toBe('recording');

    await stop('run-stale-rotate', false);
  });

  it('rotate + flush: old slice and final tail slice are both drained, no post-flush next recorder', async () => {
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    const sentMessages: unknown[] = [];
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockImplementation((msg: unknown) => {
          sentMessages.push(msg);
          return Promise.resolve({ ok: true });
        }),
        onMessage: { addListener: vi.fn() },
      },
    });

    // Start segment 0
    await start('run-rot-flush', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    // Rotate to segment 1
    await rotate('run-rot-flush', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 2.0,
      anchorAt: Date.now(),
    });

    expect(MockMediaRecorder.instances).toHaveLength(2);

    // Flush stop
    const stopResp = await stop('run-rot-flush', true);
    expect(stopResp.ok).toBe(true);
    expect(stopResp.flushed).toBe(true);

    // Verified: No third recorder was created
    expect(MockMediaRecorder.instances).toHaveLength(2);

    // Both slices were delivered
    const slices = sentMessages.filter(
      (m: unknown) => (m as { type?: string })?.type === 'ASR_SLICE',
    );
    expect(slices).toHaveLength(2);
    expect(slices[0]).toMatchObject({ segmentId: 0, final: false });
    expect(slices[1]).toMatchObject({ segmentId: 1, final: true });

    // Resources cleanly released
    expect(stopTrackMock).toHaveBeenCalled();
    const state = getOffscreenStateForTesting();
    expect(state.recorder).toBeNull();
    expect(state.stream).toBeNull();
    expect(state.audioContext).toBeNull();
  });

  it('rotate + cancel: immediately suppresses next recorder and releases resources', async () => {
    const stopTrackMock = vi.fn();
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: stopTrackMock }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    await start('run-rot-cancel', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    // Rotate to segment 1
    const rotatePromise = rotate('run-rot-cancel', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.5,
    });

    // Immediately cancel
    const cancelPromise = stop('run-rot-cancel', false);

    await Promise.all([rotatePromise, cancelPromise]);

    // Offscreen cleaned up, no active recorder
    const state = getOffscreenStateForTesting();
    expect(state.recorder).toBeNull();
    expect(state.stream).toBeNull();
    expect(state.audioContext).toBeNull();
    expect(state.stopping).toBe(true);
  });

  it('normal fixed-size slices get mediaStartMs based on segment anchor and rate, never run baseline', async () => {
    vi.useFakeTimers();
    try {
      const mockStream = {
        getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
      } as unknown as MediaStream;

      vi.stubGlobal('navigator', {
        mediaDevices: {
          getUserMedia: vi.fn().mockResolvedValue(mockStream),
        },
      });

      const sentSlices: Array<{ index: number; mediaStartMs: number; playbackRate: number }> = [];
      vi.stubGlobal('chrome', {
        runtime: {
          sendMessage: vi.fn().mockImplementation((msg: { type?: string; index?: number; mediaStartMs?: number; playbackRate?: number }) => {
            if (msg.type === 'ASR_SLICE') {
              sentSlices.push({
                index: msg.index!,
                mediaStartMs: msg.mediaStartMs!,
                playbackRate: msg.playbackRate!,
              });
            }
            return Promise.resolve({ ok: true });
          }),
          onMessage: { addListener: vi.fn() },
        },
      });

      const anchorAt = 100_000;
      vi.setSystemTime(anchorAt);

      // Start recording at 2x playback rate with segment starting at 10_000 media time
      await start('run-slice-anchor', 'stream-1', {
        segmentId: 0,
        mediaStartMs: 10_000,
        playbackRate: 2.0,
        anchorAt,
      });

      // Advance by 25s for first slice completion
      await vi.advanceTimersByTimeAsync(25_000);

      expect(sentSlices).toHaveLength(1);
      expect(sentSlices[0]).toEqual({
        index: 0,
        mediaStartMs: 10_000,
        playbackRate: 2.0,
      });

      // Advance by another 25s for second normal slice completion
      await vi.advanceTimersByTimeAsync(25_000);

      expect(sentSlices).toHaveLength(2);
      // Slice 1 started at anchorAt + 25_000: mediaStartMs = 10_000 + 25_000 * 2.0 = 60_000
      expect(sentSlices[1]).toEqual({
        index: 1,
        mediaStartMs: 60_000,
        playbackRate: 2.0,
      });

      await stop('run-slice-anchor', false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('late rotate after stop/cancel or for stale run never mutates active state or recreates recorder', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    // 1. Run A starts and stops
    await start('run-old', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
    });
    await stop('run-old', false);

    // Stale rotate for run-old
    const resStale = await rotate('run-old', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.0,
    });
    expect(resStale.ok).toBe(false);
    expect(resStale.ignored).toBe(true);

    // Recorder was NOT recreated
    expect(getOffscreenStateForTesting().recorder).toBeNull();

    // 2. Start Run B
    MockMediaRecorder.instances = [];
    await start('run-new', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
    });
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-new');
    expect(MockMediaRecorder.instances).toHaveLength(1);

    // Late rotate for run-old arrives while Run B is active
    const resLateOld = await rotate('run-old', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.0,
    });
    expect(resLateOld.ok).toBe(false);
    expect(resLateOld.ignored).toBe(true);

    // Run B's state was NOT mutated
    expect(getOffscreenStateForTesting().currentRunId).toBe('run-new');
    expect(getOffscreenStateForTesting().currentSegment?.segmentId).toBe(0);
    expect(MockMediaRecorder.instances).toHaveLength(1);

    await stop('run-new', false);
  });

  /* ------------------------------------------------ Blocker 1 & 3 Tests */

  it('pending getUserMedia then pause: creates no recorder and remains suspended', async () => {
    let resolveUserMedia!: (stream: MediaStream) => void;
    const userMediaPromise = new Promise<MediaStream>((resolve) => {
      resolveUserMedia = resolve;
    });

    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockReturnValue(userMediaPromise),
      },
    });

    // 1. Start recording with initial segment 0
    const startPromise = start('run-pending-pause', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: 1000,
    });

    // 2. While getUserMedia is pending, user pauses video -> rotate with next: null
    await rotate('run-pending-pause', 0, null);

    // Verify currentSegment was set to null (suspended)
    expect(getOffscreenStateForTesting().currentSegment).toBeNull();
    expect(getOffscreenStateForTesting().recorder).toBeNull();

    // 3. getUserMedia resolves
    resolveUserMedia(mockStream);
    await startPromise;

    // Verify: No recorder was created! Offscreen stays suspended
    const state = getOffscreenStateForTesting();
    expect(state.currentRunId).toBe('run-pending-pause');
    expect(state.recorder).toBeNull();
    expect(state.stream).toBe(mockStream);
    expect(MockMediaRecorder.instances).toHaveLength(0);

    await stop('run-pending-pause', false);
  });

  it('pending getUserMedia then seeking/seeked/resume: starts intended new segment', async () => {
    let resolveUserMedia!: (stream: MediaStream) => void;
    const userMediaPromise = new Promise<MediaStream>((resolve) => {
      resolveUserMedia = resolve;
    });

    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockReturnValue(userMediaPromise),
      },
    });

    // 1. Start with segment 0 at 0ms
    const startPromise = start('run-pending-seek', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: 1000,
    });

    // 2. User seeks to 45,000ms while getUserMedia is pending
    await rotate('run-pending-seek', 0, {
      segmentId: 1,
      mediaStartMs: 45_000,
      playbackRate: 1.0,
      anchorAt: 2000,
    });

    // 3. getUserMedia resolves
    resolveUserMedia(mockStream);
    await startPromise;

    // Verify: Starts recording the intended segment 1 at 45_000ms, NOT old segment 0!
    const state = getOffscreenStateForTesting();
    expect(state.currentSegment).toEqual({
      segmentId: 1,
      mediaStartMs: 45_000,
      playbackRate: 1.0,
      anchorAt: 2000,
    });
    expect(state.recorder).not.toBeNull();
    expect(MockMediaRecorder.instances).toHaveLength(1);

    await stop('run-pending-seek', false);
  });

  it('pending getUserMedia then ratechange: starts intended segment with updated rate', async () => {
    let resolveUserMedia!: (stream: MediaStream) => void;
    const userMediaPromise = new Promise<MediaStream>((resolve) => {
      resolveUserMedia = resolve;
    });

    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockReturnValue(userMediaPromise),
      },
    });

    // 1. Start with rate 1.0
    const startPromise = start('run-pending-rate', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: 1000,
    });

    // 2. Rate change to 2.5x while getUserMedia is pending
    await rotate('run-pending-rate', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 2.5,
      anchorAt: 2000,
    });

    // 3. getUserMedia resolves
    resolveUserMedia(mockStream);
    await startPromise;

    // Verify: Starts recording segment 1 with playbackRate 2.5, NOT rate 1.0!
    const state = getOffscreenStateForTesting();
    expect(state.currentSegment?.playbackRate).toBe(2.5);
    expect(state.recorder).not.toBeNull();

    await stop('run-pending-rate', false);
  });

  it('controlled deferred recorder onstop: rotate then flush overlap with ignored slice ACK causes flush failure and prevents next recorder', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    // sendMessage returns ignored for ASR_SLICE
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockImplementation((msg: { type?: string }) => {
          if (msg?.type === 'ASR_SLICE') {
            return Promise.resolve({ ok: false, ignored: true, error: 'mismatched runId or stale' });
          }
          return Promise.resolve({ ok: true });
        }),
        onMessage: { addListener: vi.fn() },
      },
    });

    // 1. Start recording segment 0
    await start('run-def-rot-ign', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    const rec0 = MockMediaRecorder.instances[0]!;
    expect(rec0).toBeDefined();

    let releaseOnStop!: () => void;
    const onStopGate = new Promise<void>((resolve) => {
      releaseOnStop = resolve;
    });

    let resolveStopCalled!: () => void;
    const stopCalledPromise = new Promise<void>((resolve) => {
      resolveStopCalled = resolve;
    });

    // Controlled deferred stop mechanism in ONLY this test
    rec0.stop = function () {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      resolveStopCalled();
      void onStopGate.then(() => {
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob(['audio-data'], { type: this.mimeType }) });
        }
        if (this.onstop) {
          this.onstop(new Event('stop'));
        }
      });
    };

    // 2. Rotate to segment 1 (proposes next recorder)
    const rotatePromise = rotate('run-def-rot-ign', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    // Ensure rotate has stopped recorder and is awaiting deferred onstop
    await stopCalledPromise;

    // 3. Call flush stop before releasing onstop
    const flushPromise = stop('run-def-rot-ign', true);

    // 4. Release old recorder data/onstop now that flush is established
    releaseOnStop();

    const [rotateRes, flushRes] = await Promise.all([rotatePromise, flushPromise]);

    // Rotate was superseded by flush
    expect(rotateRes.ok).toBe(false);

    // Flush MUST report failure/non-flushed because the terminal slice delivery was ignored!
    expect(flushRes.ok).toBe(false);
    expect(flushRes.flushed).toBe(false);
    expect(flushRes.error).toContain('mismatched runId or stale');

    // Establish that NO next recorder was started after terminal intent
    expect(MockMediaRecorder.instances).toHaveLength(1);
    expect(getOffscreenStateForTesting().recorder).toBeNull();
  });

  it('controlled deferred recorder onstop: rotate then flush overlap with failed slice ACK causes flush failure and prevents next recorder', async () => {
    const mockStream = {
      getTracks: vi.fn().mockReturnValue([{ stop: vi.fn() }]),
    } as unknown as MediaStream;

    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn().mockResolvedValue(mockStream),
      },
    });

    // sendMessage returns failed for ASR_SLICE
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn().mockImplementation((msg: { type?: string }) => {
          if (msg?.type === 'ASR_SLICE') {
            return Promise.resolve({ ok: false, error: 'upstream model 500 error' });
          }
          return Promise.resolve({ ok: true });
        }),
        onMessage: { addListener: vi.fn() },
      },
    });

    // 1. Start recording segment 0
    await start('run-def-rot-fail', 'stream-1', {
      segmentId: 0,
      mediaStartMs: 0,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    const rec0 = MockMediaRecorder.instances[0]!;
    expect(rec0).toBeDefined();

    let releaseOnStop!: () => void;
    const onStopGate = new Promise<void>((resolve) => {
      releaseOnStop = resolve;
    });

    let resolveStopCalled!: () => void;
    const stopCalledPromise = new Promise<void>((resolve) => {
      resolveStopCalled = resolve;
    });

    rec0.stop = function () {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      resolveStopCalled();
      void onStopGate.then(() => {
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob(['audio-data'], { type: this.mimeType }) });
        }
        if (this.onstop) {
          this.onstop(new Event('stop'));
        }
      });
    };

    // 2. Rotate to segment 1
    const rotatePromise = rotate('run-def-rot-fail', 0, {
      segmentId: 1,
      mediaStartMs: 5000,
      playbackRate: 1.0,
      anchorAt: Date.now(),
    });

    // Ensure rotate has stopped recorder and is awaiting deferred onstop
    await stopCalledPromise;

    // 3. Call flush stop before releasing onstop
    const flushPromise = stop('run-def-rot-fail', true);

    // 4. Release old recorder data/onstop
    releaseOnStop();

    const [rotateRes, flushRes] = await Promise.all([rotatePromise, flushPromise]);

    expect(rotateRes.ok).toBe(false);

    // Flush MUST report failure/non-flushed because terminal slice delivery failed!
    expect(flushRes.ok).toBe(false);
    expect(flushRes.flushed).toBe(false);
    expect(flushRes.error).toContain('upstream model 500 error');

    // No next recorder started
    expect(MockMediaRecorder.instances).toHaveLength(1);
    expect(getOffscreenStateForTesting().recorder).toBeNull();
  });
});
