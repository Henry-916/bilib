import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AsrMediaEventMessage, Request } from '@/core/messaging';

vi.stubGlobal('defineContentScript', (entrypoint: unknown) => entrypoint);

const {
  startAsrMediaObservation,
  stopAsrMediaObservation,
  getActiveObserverForTesting,
  resetObserverForTesting,
  seekVideo,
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

/* ------------------------------------------------ CS_SEEK identity guard (P2) */

type SeekMessage = Extract<Request, { type: 'CS_SEEK' }>;

describe('Content CS_SEEK identity guard', () => {
  let mockVideo: MockVideoElement;

  const setLocation = (href: string) => {
    vi.stubGlobal('location', { href, hostname: new URL(href).hostname });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockVideo = new MockVideoElement(); // currentTime = 15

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
        sendMessage: vi.fn().mockResolvedValue({ ok: true }),
        onMessage: { addListener: vi.fn() },
      },
    });

    setLocation('https://www.bilibili.com/video/BV1xx411c7mD/');
  });

  const seek = (message: SeekMessage) => seekVideo(message);

  it('seeks when the freshly probed identity matches expect', () => {
    const result = seek({
      type: 'CS_SEEK',
      ms: 30_000,
      expect: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
    });
    expect(result).toEqual({ ok: true });
    expect(mockVideo.currentTime).toBe(30);
  });

  it('rejects and leaves the playhead untouched when the tab navigated to another video', () => {
    // The turn snapshotted BV1xx411c7mD; by the time the seek lands the page
    // shows a different BV id. Moving *this* player is the bug being guarded.
    setLocation('https://www.bilibili.com/video/BV999other9/');
    const result = seek({
      type: 'CS_SEEK',
      ms: 30_000,
      expect: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
    });
    expect(result).toEqual({ ok: false, error: 'identity-mismatch' });
    expect(mockVideo.currentTime).toBe(15);
  });

  it('rejects when the same vid now lives under a different tid', () => {
    setLocation('https://www.youtube.com/watch?v=BV1xx411c7mD');
    const result = seek({
      type: 'CS_SEEK',
      ms: 30_000,
      expect: { tid: 'bilibili', vid: 'BV1xx411c7mD' },
    });
    expect(result).toEqual({ ok: false, error: 'identity-mismatch' });
    expect(mockVideo.currentTime).toBe(15);
  });

  it('matches a generic page through the same derivation the snapshot used, volatile params excluded', () => {
    // The snapshot's vid is `example.test/watch?id=abc`: `spm` and `t` are
    // never part of a derived identity, so a position/referrer rewrite must
    // not read as "the video changed".
    setLocation('https://example.test/watch?id=abc&spm=341.x&t=99');
    const result = seek({
      type: 'CS_SEEK',
      ms: 12_000,
      expect: { tid: 'generic', vid: 'example.test/watch?id=abc' },
    });
    expect(result).toEqual({ ok: true });
    expect(mockVideo.currentTime).toBe(12);
  });

  it('rejects a generic route change that keeps the same query', () => {
    setLocation('https://example.test/live?id=abc');
    const result = seek({
      type: 'CS_SEEK',
      ms: 12_000,
      expect: { tid: 'generic', vid: 'example.test/watch?id=abc' },
    });
    expect(result).toEqual({ ok: false, error: 'identity-mismatch' });
    expect(mockVideo.currentTime).toBe(15);
  });

  it('still serves a legacy seek that carries no expected identity', () => {
    const result = seek({ type: 'CS_SEEK', ms: 5_000 });
    expect(result).toEqual({ ok: true });
    expect(mockVideo.currentTime).toBe(5);
  });

  it('fails closed when a hand-crafted expect is missing its tid', () => {
    const malformed = {
      type: 'CS_SEEK',
      ms: 5_000,
      expect: { vid: 'BV1xx411c7mD' },
    } as unknown as SeekMessage;
    const result = seekVideo(malformed);
    expect(result).toEqual({ ok: false, error: 'identity-mismatch' });
    expect(mockVideo.currentTime).toBe(15);
  });

  it('reports no-video without touching the playhead when nothing playable is on the page', () => {
    vi.mocked(document.querySelectorAll).mockReturnValue([] as never);
    const result = seek({
      type: 'CS_SEEK',
      ms: 5_000,
      expect: { tid: 'generic', vid: 'anything' },
    });
    expect(result).toEqual({ ok: false, error: 'no-video' });
  });
});
