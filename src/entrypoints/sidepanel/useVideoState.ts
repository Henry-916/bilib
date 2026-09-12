import { useCallback, useEffect, useRef, useState } from 'react';
import { send, type FetchFailure, type VideoState } from '@/core/messaging';
import { videoKey, type Tid } from '@/core/transcript';

interface FetchRequestIdentity {
  tabId: number;
  key: string;
  seq: number;
}

interface FailedIdentity {
  tabId: number;
  key: string;
}

/**
 * Tracks the active tab's video, transcript, and playback position.
 *
 * Playback position is polled from the content script directly rather than
 * pushed through the background worker, which would keep the worker awake for
 * as long as the panel is open.
 */
export function useVideoState() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [state, setState] = useState<VideoState>({ video: null, transcript: null, currentMs: 0 });
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<FetchFailure | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      activeFetchRef.current = null;
    };
  }, []);

  // Refreshes and transcript fetches race: a refresh started before a fetch
  // completed would otherwise resolve afterwards and overwrite the transcript
  // it knows nothing about with a stale null. Only the newest refresh wins.
  const refreshSeq = useRef(0);

  // Transcript fetch requests sequence and active identity tracking.
  const fetchSeq = useRef(0);
  const activeFetchRef = useRef<FetchRequestIdentity | null>(null);

  // Incremented on every committed tab or full-video identity change.
  // Pending probes checking this generation will safely drop stale results.
  const pollGenerationRef = useRef(0);

  // Lets async callbacks read the current video without taking it as a
  // dependency, which would rebuild them on every playback tick.
  const stateRef = useRef(state);
  stateRef.current = state;

  // Same trick for `refresh`: the poll below must be able to call it without
  // listing it as a dependency and restarting the interval every second.
  const refreshRef = useRef<() => Promise<void>>(async () => {});

  // Guards the poll below against livelocking. `refresh` invalidates itself
  // through `refreshSeq`, so if a round trip outlasts the one-second tick
  // every refresh is cancelled by the next, `state.video` never updates, the
  // mismatch never clears, and the poll re-fires forever — waking the worker
  // and writing storage once a second, which is what polling the content
  // script directly exists to avoid.
  const promotingRef = useRef(false);

  // And a cap per video key. If the worker's own `probe` keeps answering null
  // for a page where the content script does see a video, the ids never agree
  // and the guard above alone would still allow one refresh per second for as
  // long as the panel is open. A few attempts is enough to cover a slow start;
  // after that, wait for a real tab event.
  const promotionAttemptsRef = useRef<{ key: string | null; count: number }>({
    key: null,
    count: 0,
  });
  const MAX_PROMOTION_ATTEMPTS = 3;

  // The onUpdated listener is registered once; a ref keeps it looking at the
  // current tab without re-subscribing on every tab change.
  const tabIdRef = useRef<number | null>(null);
  tabIdRef.current = tabId;

  // Which tab and video the current `failure` describes, so it is strictly bound
  // to its identity and cleared on any tab or video crossing.
  const failedIdentity = useRef<FailedIdentity | null>(null);

  const isRequestCurrent = (req: FetchRequestIdentity): boolean => {
    if (!mountedRef.current) return false;
    if (tabIdRef.current !== req.tabId) return false;
    const currentKey = stateRef.current.video ? videoKey(stateRef.current.video) : null;
    if (currentKey !== req.key) return false;
    if (activeFetchRef.current?.seq !== req.seq) return false;
    return true;
  };

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;

    // Every caller invokes this as `void refresh()`, so a throw here is an
    // unhandled rejection that also skips `setTabId` — leaving the panel
    // pinned to whatever it last saw. The worker being asleep or a handler
    // failing is ordinary, not fatal.
    let tab: chrome.tabs.Tab | undefined;
    let next: VideoState;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      next = await send({ type: 'GET_VIDEO_STATE', tabId: tab?.id });
    } catch (error) {
      console.error('[vsub] could not read the video state', error);
      return;
    }
    if (!mountedRef.current || seq !== refreshSeq.current) return;

    const nextTabId = tab?.id ?? null;
    const prevTabId = tabIdRef.current;
    const prevKey = stateRef.current.video ? videoKey(stateRef.current.video) : null;
    const nextKey = next.video ? videoKey(next.video) : null;
    const identityChanged = prevTabId !== nextTabId || prevKey !== nextKey;

    setTabId(nextTabId);
    tabIdRef.current = nextTabId;

    if (identityChanged) {
      pollGenerationRef.current++;
      fetchSeq.current++;
      activeFetchRef.current = null;
      setLoading(false);
      failedIdentity.current = null;
      setFailure(null);
    } else if (
      !nextKey ||
      failedIdentity.current?.tabId !== nextTabId ||
      failedIdentity.current?.key !== nextKey
    ) {
      failedIdentity.current = null;
      setFailure(null);
    }

    const sameVideo = prevKey !== null && prevKey === nextKey;
    const resolvedState: VideoState = {
      ...next,
      transcript: next.transcript ?? (sameVideo ? stateRef.current.transcript : null),
    };
    stateRef.current = resolvedState;
    setState(resolvedState);
  }, []);
  refreshRef.current = refresh;

  const fetchTranscript = useCallback(
    async (force = false) => {
      const currentTab = tabIdRef.current;
      const currentVideo = stateRef.current.video;
      if (currentTab == null || !currentVideo) return;
      const currentKey = videoKey(currentVideo);

      const seq = ++fetchSeq.current;
      const reqId: FetchRequestIdentity = { tabId: currentTab, key: currentKey, seq };
      activeFetchRef.current = reqId;

      setLoading(true);
      setFailure(null);
      try {
        const result = await send({ type: 'FETCH_TRANSCRIPT', tabId: currentTab, force });
        if (!isRequestCurrent(reqId)) return;

        if (result.ok) {
          if (result.transcript && videoKey(result.transcript) === reqId.key) {
            setState((prev) => ({ ...prev, transcript: result.transcript }));
          }
        } else {
          failedIdentity.current = { tabId: reqId.tabId, key: reqId.key };
          // A handler that threw answers without a reason. Treat that as a
          // network error rather than `undefined`, which rendered an empty
          // warning box and told the user nothing at all.
          setFailure(result.reason ?? 'network-error');
        }
      } catch (error) {
        if (!isRequestCurrent(reqId)) return;
        failedIdentity.current = { tabId: reqId.tabId, key: reqId.key };
        setFailure('network-error');
        console.error('[vsub] fetching the transcript failed', error);
      } finally {
        if (isRequestCurrent(reqId)) {
          setLoading(false);
          activeFetchRef.current = null;
        }
      }
    },
    [],
  );

  const seek = useCallback(
    (ms: number) => {
      if (tabId == null) return;
      void send({ type: 'SEEK', tabId, ms });
      // Optimistic: the next poll confirms it, but the highlight should move now.
      setState((prev) => ({ ...prev, currentMs: ms }));
    },
    [tabId],
  );

  useEffect(() => {
    void refresh();

    const onActivated = () => void refresh();

    // onUpdated fires for *every* tab and every change kind — status, title,
    // favicon, audible. Refreshing on all of them wakes the service worker and
    // writes to storage dozens of times a second while other tabs load, so
    // narrow it to a real navigation in the tab we are actually showing.
    const onUpdated = (
      updatedTabId: number,
      changeInfo: chrome.tabs.TabChangeInfo,
    ) => {
      if (updatedTabId !== tabIdRef.current) return;
      if (!changeInfo.url && changeInfo.status !== 'complete') return;
      void refresh();
    };

    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [refresh]);

  // Poll the content script directly for the playback position. Routing this
  // through the background worker would wake it every second for as long as
  // the panel is open, and re-run the (storage-writing) video-state handler on
  // every tick.
  useEffect(() => {
    if (tabId == null) return;
    let active = true;
    const timer = setInterval(async () => {
      const probeGen = pollGenerationRef.current;
      const probeTabId = tabId;
      try {
        const page = (await chrome.tabs.sendMessage(probeTabId, { type: 'CS_PROBE_VIDEO' })) as
          | { vid: string; currentMs: number; tid?: Tid }
          | null;
        if (!active || !mountedRef.current) return;
        if (tabIdRef.current !== probeTabId) return;
        if (pollGenerationRef.current !== probeGen) return;
        if (!page) return;

        // Position first, and unconditionally. Both guards below `return`, so
        // doing this afterwards froze `currentMs` — and with it the cue
        // highlight and follow-playback — for the rest of the panel's life as
        // soon as the promotion attempts ran out.
        setState((prev) => (prev.currentMs === page.currentMs ? prev : { ...prev, currentMs: page.currentMs }));

        // A video the panel has not seen yet. `probeVideo` returns null until
        // the element has metadata, and on YouTube `status: 'complete'` often
        // fires before that — with no later event, the header sat on
        // "此标签页没有视频" and auto-fetch never armed until the user
        // switched tabs and back. This poll is already making the call that
        // settles it, so use the answer.
        const currentVideo = stateRef.current.video;
        const pageKey = page.tid ? videoKey(page.tid, page.vid) : page.vid;
        const currentKey = currentVideo ? (page.tid ? videoKey(currentVideo) : currentVideo.vid) : null;

        if (currentKey !== pageKey) {
          if (promotingRef.current) return;

          const attempts = promotionAttemptsRef.current;
          if (attempts.key !== pageKey) {
            attempts.key = pageKey;
            attempts.count = 0;
          }
          if (attempts.count >= MAX_PROMOTION_ATTEMPTS) return;
          attempts.count += 1;

          promotingRef.current = true;
          void refreshRef.current()
            .catch((error: unknown) => {
              // `refresh` has no catch of its own; without this every failed
              // promotion is an unhandled rejection.
              console.error('[vsub] refreshing the video state failed', error);
            })
            .finally(() => {
              promotingRef.current = false;
            });
          return;
        }

        // The ids agree, so a later mismatch is a genuinely new video.
        promotionAttemptsRef.current = { key: null, count: 0 };
      } catch {
        // Tab navigated away or has no content script; `refresh` recovers.
      }
    }, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [tabId]);

  return { tabId, state, loading, failure, refresh, fetchTranscript, seek };
}
