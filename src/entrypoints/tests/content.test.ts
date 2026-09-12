import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrMediaEventMessage } from '@/core/messaging';

vi.stubGlobal('defineContentScript', (entrypoint: unknown) => entrypoint);

const {
  startAsrMediaObservation,
  stopAsrMediaObservation,
  getActiveObserverForTesting,
  resetObserverForTesting,
} = await import('../content');

class MockVideoElement extends EventTarget {
  readyState = 4;
  duration = 120;
  currentTime = 15;
  paused = false;
  seeking = false;
  playbackRate = 1.0;
  clientWidth = 1280;
  clientHeight = 720;
}

describe('Content ASR Media Observer', () => {
  let mockVideo: MockVideoElement;
  let sentMessages: AsrMediaEventMessage[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    resetObserverForTesting();
    sentMessages = [];
    mockVideo = new MockVideoElement();

    vi.stubGlobal('document', {
      querySelectorAll: vi.fn((selector: string) => {
        if (selector === 'video') return [mockVideo] as never;
        return [] as never;
      }),
      querySelector: vi.fn().mockReturnValue(null),
      title: 'Test Page',
    });

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn((msg: AsrMediaEventMessage) => {
          sentMessages.push(msg);
          return Promise.resolve({ ok: true });
        }),
        onMessage: {
          addListener: vi.fn(),
        },
      },
    });
  });

  it('start returns initial snapshot and pins video', () => {
    mockVideo.currentTime = 25.5;
    mockVideo.paused = false;
    mockVideo.seeking = false;
    mockVideo.playbackRate = 1.5;
    mockVideo.duration = 180;

    const result = startAsrMediaObservation('obs-1');
    expect(result.ok).toBe(true);
    expect(result.snapshot).toEqual({
      currentMs: 25500,
      paused: false,
      seeking: false,
      playbackRate: 1.5,
      durationMs: 180000,
    });

    const active = getActiveObserverForTesting();
    expect(active).toEqual({
      observerId: 'obs-1',
      eventSeq: 0,
    });
  });

  it('start with no video returns error', () => {
    vi.mocked(document.querySelectorAll).mockReturnValue([] as never);

    const result = startAsrMediaObservation('obs-no-video');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('no-video');
    expect(getActiveObserverForTesting()).toBeNull();
  });

  it('emits strictly increasing eventSeq for play, pause, seeking, seeked, ratechange', () => {
    startAsrMediaObservation('obs-seq');

    // 1. play
    mockVideo.paused = false;
    mockVideo.currentTime = 20;
    mockVideo.dispatchEvent(new Event('play'));

    // 2. pause
    mockVideo.paused = true;
    mockVideo.currentTime = 25;
    mockVideo.dispatchEvent(new Event('pause'));

    // 3. seeking
    mockVideo.seeking = true;
    mockVideo.currentTime = 50;
    mockVideo.dispatchEvent(new Event('seeking'));

    // 4. seeked
    mockVideo.seeking = false;
    mockVideo.currentTime = 50;
    mockVideo.dispatchEvent(new Event('seeked'));

    // 5. ratechange
    mockVideo.playbackRate = 2.0;
    mockVideo.dispatchEvent(new Event('ratechange'));

    expect(sentMessages).toHaveLength(5);

    expect(sentMessages[0]).toMatchObject({
      type: 'ASR_MEDIA_EVENT',
      observerId: 'obs-seq',
      eventSeq: 1,
      eventType: 'play',
      currentMs: 20000,
      playbackRate: 1.0,
      paused: false,
      seeking: false,
    });

    expect(sentMessages[1]).toMatchObject({
      type: 'ASR_MEDIA_EVENT',
      observerId: 'obs-seq',
      eventSeq: 2,
      eventType: 'pause',
      currentMs: 25000,
      playbackRate: 1.0,
      paused: true,
      seeking: false,
    });

    expect(sentMessages[2]).toMatchObject({
      type: 'ASR_MEDIA_EVENT',
      observerId: 'obs-seq',
      eventSeq: 3,
      eventType: 'seeking',
      currentMs: 50000,
      playbackRate: 1.0,
      paused: true,
      seeking: true,
    });

    expect(sentMessages[3]).toMatchObject({
      type: 'ASR_MEDIA_EVENT',
      observerId: 'obs-seq',
      eventSeq: 4,
      eventType: 'seeked',
      currentMs: 50000,
      playbackRate: 1.0,
      paused: true,
      seeking: false,
    });

    expect(sentMessages[4]).toMatchObject({
      type: 'ASR_MEDIA_EVENT',
      observerId: 'obs-seq',
      eventSeq: 5,
      eventType: 'ratechange',
      currentMs: 50000,
      playbackRate: 2.0,
      paused: true,
      seeking: false,
    });

    const active = getActiveObserverForTesting();
    expect(active?.eventSeq).toBe(5);
  });

  it('stop only unbinds when observerId matches', () => {
    startAsrMediaObservation('obs-active');

    // Mismatched stop does NOT unbind
    stopAsrMediaObservation('obs-other');
    expect(getActiveObserverForTesting()?.observerId).toBe('obs-active');

    mockVideo.dispatchEvent(new Event('play'));
    expect(sentMessages).toHaveLength(1);

    // Matching stop unbinds
    stopAsrMediaObservation('obs-active');
    expect(getActiveObserverForTesting()).toBeNull();

    // Subsequent events are NOT sent
    mockVideo.dispatchEvent(new Event('pause'));
    expect(sentMessages).toHaveLength(1);
  });

  it('starting a second observation automatically unbinds previous observer', () => {
    startAsrMediaObservation('obs-1');
    mockVideo.dispatchEvent(new Event('play'));
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.observerId).toBe('obs-1');

    // Start second observation
    startAsrMediaObservation('obs-2');
    expect(getActiveObserverForTesting()?.observerId).toBe('obs-2');

    mockVideo.dispatchEvent(new Event('play'));
    expect(sentMessages).toHaveLength(2);
    expect(sentMessages[1]?.observerId).toBe('obs-2');
    expect(sentMessages[1]?.eventSeq).toBe(1); // sequence restarts for new observer
  });

  it('pins the initial findVideo result and ignores subsequent DOM video additions', () => {
    startAsrMediaObservation('obs-pinned');

    // Introduce a second, larger video element into the DOM
    const secondVideo = new MockVideoElement();
    secondVideo.clientWidth = 1920;
    secondVideo.clientHeight = 1080;
    vi.mocked(document.querySelectorAll).mockImplementation((selector: string) => {
      if (selector === 'video') return [secondVideo, mockVideo] as never;
      return [] as never;
    });

    // Events on the second video must be ignored because observer pinned mockVideo
    secondVideo.dispatchEvent(new Event('play'));
    expect(sentMessages).toHaveLength(0);

    // Events on the pinned video are still captured
    mockVideo.dispatchEvent(new Event('play'));
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]?.observerId).toBe('obs-pinned');
  });

  it('stop unbinds all listeners and disallows further event emission', () => {
    startAsrMediaObservation('obs-unbind');
    stopAsrMediaObservation('obs-unbind');

    mockVideo.dispatchEvent(new Event('play'));
    mockVideo.dispatchEvent(new Event('pause'));
    mockVideo.dispatchEvent(new Event('seeking'));
    mockVideo.dispatchEvent(new Event('seeked'));
    mockVideo.dispatchEvent(new Event('ratechange'));

    expect(sentMessages).toHaveLength(0);
    expect(getActiveObserverForTesting()).toBeNull();
  });
});
