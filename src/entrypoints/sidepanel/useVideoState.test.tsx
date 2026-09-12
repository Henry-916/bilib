import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect, useRef } from 'react';
import type { VideoState } from '@/core/messaging';
import type { Tid, Transcript, VideoInfo } from '@/core/transcript';
import { videoKey } from '@/core/transcript';
import { useVideoState } from './useVideoState';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeTab(id: number): chrome.tabs.Tab {
  return {
    id,
    index: 0,
    pinned: false,
    highlighted: true,
    windowId: 1,
    active: true,
    incognito: false,
    selected: true,
    discarded: false,
    autoDiscardable: true,
    groupId: -1,
  } as chrome.tabs.Tab;
}

function makeVideo(tid: Tid, vid: string, title = 'Video'): VideoInfo {
  return {
    tid,
    vid,
    title,
    url: `https://example.test/${vid}`,
    durationMs: 60000,
    needLoginSubtitle: false,
  };
}

const sampleTranscriptA: Transcript = {
  tid: 'youtube',
  vid: 'vid-a',
  source: 'native',
  lang: 'en',
  fetchedAt: 100,
  cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello from Video A' }],
};

const sampleTranscriptB: Transcript = {
  tid: 'youtube',
  vid: 'vid-b',
  source: 'native',
  lang: 'en',
  fetchedAt: 200,
  cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello from Video B' }],
};

function Harness({ onReady }: { onReady: (val: ReturnType<typeof useVideoState>) => void }) {
  const value = useVideoState();
  onReady(value);
  return null;
}

function renderHook() {
  let current!: ReturnType<typeof useVideoState>;
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(<Harness onReady={(val) => { current = val; }} />);
  });
  return {
    get current() {
      return current;
    },
    renderer,
  };
}

describe('useVideoState regression tests', () => {
  let activeTab: chrome.tabs.Tab;
  let currentVideoState: VideoState;
  let runtimeSendHandler: (message: any) => Promise<any>;
  let tabSendMessageHandler: (tabId: number, message: any) => Promise<any>;
  let activatedListeners: Set<() => void>;
  let updatedListeners: Set<(tabId: number, changeInfo: chrome.tabs.TabChangeInfo) => void>;

  beforeEach(() => {
    activatedListeners = new Set();
    updatedListeners = new Set();
    activeTab = makeTab(1);
    currentVideoState = {
      video: makeVideo('youtube', 'vid-a', 'Video A'),
      transcript: null,
      currentMs: 0,
    };

    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') {
        return currentVideoState;
      }
      if (message.type === 'FETCH_TRANSCRIPT') {
        return { ok: true, transcript: sampleTranscriptA };
      }
      return {};
    };

    tabSendMessageHandler = async () => null;

    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: vi.fn(async (msg: any) => runtimeSendHandler(msg)),
      },
      tabs: {
        query: vi.fn(async () => [activeTab]),
        sendMessage: vi.fn(async (tabId: number, msg: any) => tabSendMessageHandler(tabId, msg)),
        onActivated: {
          addListener: (fn: any) => activatedListeners.add(fn),
          removeListener: (fn: any) => activatedListeners.delete(fn),
        },
        onUpdated: {
          addListener: (fn: any) => updatedListeners.add(fn),
          removeListener: (fn: any) => updatedListeners.delete(fn),
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('demonstrates race: A success after B does not overwrite Video B state', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    const hook = renderHook();
    await act(async () => {}); // settle initial mount refresh
    expect(hook.current.state.video?.vid).toBe('vid-a');

    // Video A starts fetch
    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });
    expect(hook.current.loading).toBe(true);

    // Switch to Video B
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.state.video?.vid).toBe('vid-b');
    expect(hook.current.state.transcript).toBeNull();

    // Fetch A completes with success
    await act(async () => {
      fetchDeferred.resolve({ ok: true, transcript: sampleTranscriptA });
      await fetchPromise;
    });

    // Transcript A must NOT be attached to Video B
    expect(hook.current.state.video?.vid).toBe('vid-b');
    expect(hook.current.state.transcript).toBeNull();
  });

  it('demonstrates race: A failure after B does not set failure on Video B', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.state.video?.vid).toBe('vid-a');

    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });

    // Switch to Video B
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.failure).toBeNull();

    // Fetch A fails
    await act(async () => {
      fetchDeferred.resolve({ ok: false, reason: 'no-subtitles' });
      await fetchPromise;
    });

    // Failure on Video B must remain null
    expect(hook.current.failure).toBeNull();
  });

  it('demonstrates race: A catch error after B does not set network-error on Video B (stale catch isolation)', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.state.video?.vid).toBe('vid-a');

    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });
    expect(hook.current.loading).toBe(true);

    // Switch to Video B
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.failure).toBeNull();

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Fetch A throws/rejects with a network error
    await act(async () => {
      fetchDeferred.reject(new Error('connection timeout'));
      await fetchPromise;
    });

    // Video B's failure must remain null (not 'network-error')
    expect(hook.current.failure).toBeNull();
    // Since Video A's request was no longer current, its catch block did not log
    expect(consoleSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('[vsub] fetching the transcript failed'),
      expect.anything(),
    );
    consoleSpy.mockRestore();
  });

  it('demonstrates race: completed failure in Tab 1 does not survive crossing to Tab 2 for same video', async () => {
    let fetchResult: any = { ok: false, reason: 'login-required' };
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchResult;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.tabId).toBe(1);

    // Trigger fetch and let it fail on Tab 1
    await act(async () => {
      await hook.current.fetchTranscript();
    });
    expect(hook.current.failure).toBe('login-required');

    // Switch to Tab 2 with the exact same Video A
    activeTab = makeTab(2);
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.tabId).toBe(2);

    // Completed failure must NEVER survive crossing to Tab 2 for the same video
    expect(hook.current.failure).toBeNull();
  });

  it('demonstrates race: A finally cannot clear B loading', async () => {
    const fetchADeferred = createDeferred<any>();
    const fetchBDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') {
        if (currentVideoState.video?.vid === 'vid-a') return fetchADeferred.promise;
        return fetchBDeferred.promise;
      }
      return {};
    };

    const hook = renderHook();
    await act(async () => {});

    // Fetch A starts
    let fetchAPromise!: Promise<void>;
    act(() => {
      fetchAPromise = hook.current.fetchTranscript();
    });
    expect(hook.current.loading).toBe(true);

    // Switch to Video B
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });

    // Video B starts fetch
    let fetchBPromise!: Promise<void>;
    act(() => {
      fetchBPromise = hook.current.fetchTranscript();
    });
    expect(hook.current.loading).toBe(true);

    // A finishes late
    await act(async () => {
      fetchADeferred.resolve({ ok: true, transcript: sampleTranscriptA });
      await fetchAPromise;
    });

    // Loading MUST STILL BE true for B!
    expect(hook.current.loading).toBe(true);

    // Now B finishes
    await act(async () => {
      fetchBDeferred.resolve({ ok: true, transcript: sampleTranscriptB });
      await fetchBPromise;
    });

    // Now loading clears and transcript is B
    expect(hook.current.loading).toBe(false);
    expect(hook.current.state.transcript).toEqual(sampleTranscriptB);
  });

  it('demonstrates race: same identity two requests out of order', async () => {
    const req1Deferred = createDeferred<any>();
    const req2Deferred = createDeferred<any>();
    let reqCount = 0;
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') {
        reqCount++;
        return reqCount === 1 ? req1Deferred.promise : req2Deferred.promise;
      }
      return {};
    };

    const hook = renderHook();
    await act(async () => {});

    // First request starts
    let req1Promise!: Promise<void>;
    act(() => {
      req1Promise = hook.current.fetchTranscript();
    });

    // Second request (e.g. force refetch) starts
    let req2Promise!: Promise<void>;
    act(() => {
      req2Promise = hook.current.fetchTranscript(true);
    });
    expect(hook.current.loading).toBe(true);

    const transcriptV2: Transcript = {
      ...sampleTranscriptA,
      fetchedAt: 999,
      cues: [{ idx: 0, fromMs: 0, toMs: 2000, content: 'Updated transcript' }],
    };

    // Request 2 completes first
    await act(async () => {
      req2Deferred.resolve({ ok: true, transcript: transcriptV2 });
      await req2Promise;
    });
    expect(hook.current.state.transcript).toEqual(transcriptV2);

    // Request 1 completes later with older transcript
    await act(async () => {
      req1Deferred.resolve({ ok: true, transcript: sampleTranscriptA });
      await req1Promise;
    });

    // State must NOT be overwritten by older request 1
    expect(hook.current.state.transcript).toEqual(transcriptV2);
  });

  it('demonstrates race: same video different tab', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.tabId).toBe(1);

    // Fetch started on Tab 1
    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });

    // Switch to Tab 2 with the SAME Video A
    activeTab = makeTab(2);
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.tabId).toBe(2);
    expect(hook.current.state.transcript).toBeNull();

    // Tab 1 fetch completes
    await act(async () => {
      fetchDeferred.resolve({ ok: true, transcript: sampleTranscriptA });
      await fetchPromise;
    });

    // Must NOT commit to Tab 2
    expect(hook.current.state.transcript).toBeNull();
  });

  it('demonstrates race: same vid different tid', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    currentVideoState = {
      video: makeVideo('youtube', 'shared-id', 'YT Video'),
      transcript: null,
      currentMs: 0,
    };
    const hook = renderHook();
    await act(async () => {});

    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });

    // Switch to Bilibili video with same vid
    currentVideoState = {
      video: makeVideo('bilibili', 'shared-id', 'Bili Video'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });

    // YouTube fetch returns
    await act(async () => {
      fetchDeferred.resolve({
        ok: true,
        transcript: {
          tid: 'youtube',
          vid: 'shared-id',
          source: 'native',
          lang: 'zh',
          fetchedAt: 1,
          cues: [],
        },
      });
      await fetchPromise;
    });

    // Must NOT commit to Bilibili video
    expect(hook.current.state.transcript).toBeNull();
  });

  it('demonstrates race: unmount invalidates in-flight request and causes no observable commit', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    let renderCount = 0;
    let lastState: ReturnType<typeof useVideoState> | null = null;
    function UnmountHarness({ onRender }: { onRender: (val: ReturnType<typeof useVideoState>) => void }) {
      const value = useVideoState();
      renderCount++;
      lastState = value;
      onRender(value);
      return null;
    }

    let hookVal!: ReturnType<typeof useVideoState>;
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<UnmountHarness onRender={(val) => { hookVal = val; }} />);
    });
    await act(async () => {});

    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hookVal.fetchTranscript();
    });
    expect(hookVal.loading).toBe(true);
    const rendersBeforeUnmount = renderCount;

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // Unmount hook
    act(() => {
      renderer.unmount();
    });

    // Fetch resolves after unmount with transcript
    await act(async () => {
      fetchDeferred.resolve({ ok: true, transcript: sampleTranscriptA });
      await fetchPromise;
    });

    // No React unmounted state update warning was logged
    expect(consoleSpy).not.toHaveBeenCalled();
    // No render occurred after unmount
    expect(renderCount).toBe(rendersBeforeUnmount);
    // Unmounted state transcript was never updated
    const finalState = lastState as ReturnType<typeof useVideoState> | null;
    expect(finalState?.state.transcript).toBeNull();

    consoleSpy.mockRestore();
  });

  it('demonstrates race: response full-key mismatch is rejected', async () => {
    const fetchDeferred = createDeferred<any>();
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchDeferred.promise;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});

    let fetchPromise!: Promise<void>;
    act(() => {
      fetchPromise = hook.current.fetchTranscript();
    });

    // Worker returns transcript with mismatched vid
    await act(async () => {
      fetchDeferred.resolve({
        ok: true,
        transcript: {
          tid: 'youtube',
          vid: 'completely-different-vid',
          source: 'native',
          lang: 'en',
          fetchedAt: 1,
          cues: [],
        },
      });
      await fetchPromise;
    });

    // Mismatched transcript rejected
    expect(hook.current.state.transcript).toBeNull();
  });

  it('preserves normal success, failure, and refetch behavior', async () => {
    let fetchResult: any = { ok: true, transcript: sampleTranscriptA };
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return fetchResult;
      return {};
    };

    const hook = renderHook();
    await act(async () => {});

    // Normal success
    await act(async () => {
      await hook.current.fetchTranscript();
    });
    expect(hook.current.state.transcript).toEqual(sampleTranscriptA);
    expect(hook.current.loading).toBe(false);
    expect(hook.current.failure).toBeNull();

    // Reset and simulate failure
    currentVideoState = {
      video: makeVideo('youtube', 'vid-fail', 'Fail Video'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });

    fetchResult = { ok: false, reason: 'login-required' };
    await act(async () => {
      await hook.current.fetchTranscript();
    });
    expect(hook.current.failure).toBe('login-required');
    expect(hook.current.state.transcript).toBeNull();
    expect(hook.current.loading).toBe(false);

    // Refetch succeeds
    fetchResult = {
      ok: true,
      transcript: { ...sampleTranscriptA, vid: 'vid-fail' },
    };
    await act(async () => {
      await hook.current.fetchTranscript(true);
    });
    expect(hook.current.failure).toBeNull();
    expect(hook.current.state.transcript?.vid).toBe('vid-fail');
    expect(hook.current.loading).toBe(false);
  });

  it('preserves empty transcript refresh protection for same video', async () => {
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return { ok: true, transcript: sampleTranscriptA };
      return {};
    };

    const hook = renderHook();
    await act(async () => {});

    // Fetch transcript
    await act(async () => {
      await hook.current.fetchTranscript();
    });
    expect(hook.current.state.transcript).toEqual(sampleTranscriptA);

    // Refresh returns null transcript for the SAME video
    currentVideoState = {
      video: makeVideo('youtube', 'vid-a', 'Video A'),
      transcript: null,
      currentMs: 1234,
    };
    await act(async () => {
      await hook.current.refresh();
    });

    // Transcript is preserved
    expect(hook.current.state.transcript).toEqual(sampleTranscriptA);
    expect(hook.current.state.currentMs).toBe(1234);
  });

  it('demonstrates race: stale old-tab playback probe does not update currentMs on new tab', async () => {
    vi.useFakeTimers();
    const probeDeferred = createDeferred<any>();
    tabSendMessageHandler = async (tabId: number, message: any) => {
      if (message.type === 'CS_PROBE_VIDEO') {
        if (tabId === 1) return probeDeferred.promise;
        return { vid: 'vid-b', currentMs: 100 };
      }
      return null;
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.tabId).toBe(1);

    // Advance 1s to trigger probe on Tab 1
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    // Tab switches to Tab 2
    activeTab = makeTab(2);
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.tabId).toBe(2);
    expect(hook.current.state.currentMs).toBe(0);

    // Tab 1 probe late response resolves
    await act(async () => {
      probeDeferred.resolve({ vid: 'vid-a', currentMs: 88888 });
      await probeDeferred.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    // Tab 2's currentMs MUST NOT be set to Tab 1's position (88888)
    expect(hook.current.state.currentMs).toBe(0);
  });

  it('demonstrates race: pending playback probe from video A does not mutate currentMs or trigger promotion after Video B committed in same tab', async () => {
    vi.useFakeTimers();
    const probeADeferred = createDeferred<any>();
    let probeCalls = 0;
    tabSendMessageHandler = async (_tabId: number, message: any) => {
      if (message.type === 'CS_PROBE_VIDEO') {
        probeCalls++;
        // First probe is for Video A
        if (probeCalls === 1) return probeADeferred.promise;
        return { tid: 'youtube', vid: 'vid-b', currentMs: 50 };
      }
      return null;
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.state.video?.vid).toBe('vid-a');
    expect(hook.current.state.currentMs).toBe(0);

    // Advance 1s to trigger probe on Tab 1 (for Video A)
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(probeCalls).toBe(1);

    // In the SAME tab, navigation commits Video B
    currentVideoState = {
      video: makeVideo('youtube', 'vid-b', 'Video B'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });
    expect(hook.current.state.video?.vid).toBe('vid-b');
    expect(hook.current.state.currentMs).toBe(0);

    const sendCountBefore = vi.mocked(chrome.runtime.sendMessage).mock.calls.length;

    // Now the stale probe from Video A resolves with currentMs: 77777
    await act(async () => {
      probeADeferred.resolve({ tid: 'youtube', vid: 'vid-a', currentMs: 77777 });
      await probeADeferred.promise;
      await Promise.resolve();
      await Promise.resolve();
    });

    // Stale probe from Video A must NOT mutate Video B's currentMs
    expect(hook.current.state.currentMs).toBe(0);
    // Stale probe from Video A must NOT trigger promotion (GET_VIDEO_STATE)
    const sendCountAfter = vi.mocked(chrome.runtime.sendMessage).mock.calls.length;
    expect(sendCountAfter).toBe(sendCountBefore);
  });

  it('preserves null-video delayed discovery when initial state has no video', async () => {
    vi.useFakeTimers();
    // Initially, GET_VIDEO_STATE has no video
    currentVideoState = {
      video: null,
      transcript: null,
      currentMs: 0,
    };

    tabSendMessageHandler = async (_tabId: number, message: any) => {
      if (message.type === 'CS_PROBE_VIDEO') {
        // Content script discovers video metadata
        return { tid: 'youtube', vid: 'vid-discovered', currentMs: 1234 };
      }
      return null;
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.state.video).toBeNull();

    // Once probe discovers video, background GET_VIDEO_STATE will return the discovered video
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') {
        return {
          video: makeVideo('youtube', 'vid-discovered', 'Discovered Video'),
          transcript: null,
          currentMs: 1234,
        };
      }
      return {};
    };

    // Advance 1s to trigger probe
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    // Promotion refresh commits the discovered video
    expect(hook.current.state.video?.vid).toBe('vid-discovered');
    expect(hook.current.state.currentMs).toBe(1234);
  });

  it('preserves committed transcript across tabs for identical full video key when refresh returns null transcript', async () => {
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return { ok: true, transcript: sampleTranscriptA };
      return {};
    };

    const hook = renderHook();
    await act(async () => {});
    expect(hook.current.tabId).toBe(1);

    // Commit transcript on Tab 1
    await act(async () => {
      await hook.current.fetchTranscript();
    });
    expect(hook.current.state.transcript).toEqual(sampleTranscriptA);

    // Switch to Tab 2 with identical full video key (tid: 'youtube', vid: 'vid-a')
    // where worker answers GET_VIDEO_STATE with transcript: null
    activeTab = makeTab(2);
    currentVideoState = {
      video: makeVideo('youtube', 'vid-a', 'Video A'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      await hook.current.refresh();
    });

    // TabId updates to Tab 2
    expect(hook.current.tabId).toBe(2);
    // Committed transcript belongs to full video key and survives refresh from Tab 2
    expect(hook.current.state.transcript).toEqual(sampleTranscriptA);
  });

  it('auto-fetch attempt key includes tabId + full video key and is not suppressed across new tabs', async () => {
    const attempts: string[] = [];
    runtimeSendHandler = async (message: any) => {
      if (message.type === 'GET_VIDEO_STATE') return currentVideoState;
      if (message.type === 'FETCH_TRANSCRIPT') return { ok: false, reason: 'network-error' };
      return {};
    };

    function AutoFetchHarness({ autoFetch }: { autoFetch: boolean }) {
      const { tabId, state, loading, failure, fetchTranscript } = useVideoState();
      const attempted = useRef<string | null>(null);
      const vKey = state.video ? videoKey(state.video) : null;

      useEffect(() => {
        if (!autoFetch || !vKey || tabId == null || state.transcript || loading || failure) return;
        const attemptKey = `${tabId}:${vKey}`;
        if (attempted.current === attemptKey) return;
        attempted.current = attemptKey;
        attempts.push(attemptKey);
        void fetchTranscript();
      }, [autoFetch, failure, fetchTranscript, loading, state.transcript, tabId, vKey]);

      return null;
    }

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<AutoFetchHarness autoFetch={true} />);
    });
    await act(async () => {});

    // Initial mount triggers auto-fetch for Tab 1 + Video A
    expect(attempts).toEqual(['1:youtube:vid-a']);

    // Now switch to Tab 2 with the exact same Video A
    activeTab = makeTab(2);
    // Reset transcript in worker response to simulate opening the video anew on Tab 2
    currentVideoState = {
      video: makeVideo('youtube', 'vid-a', 'Video A'),
      transcript: null,
      currentMs: 0,
    };
    await act(async () => {
      activatedListeners.forEach((fn) => fn());
    });

    // Auto-fetch MUST run for Tab 2 + Video A and NOT be suppressed!
    expect(attempts).toEqual(['1:youtube:vid-a', '2:youtube:vid-a']);
  });
});
