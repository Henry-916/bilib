import { useCallback, useEffect, useRef, useState } from 'react';
import { send, type FetchFailure, type VideoState } from '@/core/messaging';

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

  // Refreshes and transcript fetches race: a refresh started before a fetch
  // completed would otherwise resolve afterwards and overwrite the transcript
  // it knows nothing about with a stale null. Only the newest refresh wins.
  const refreshSeq = useRef(0);

  // The onUpdated listener is registered once; a ref keeps it looking at the
  // current tab without re-subscribing on every tab change.
  const tabIdRef = useRef<number | null>(null);
  tabIdRef.current = tabId;

  // Which video the current `failure` describes, so it can be retired when we
  // move to a different one.
  const failedVid = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const next = await send({ type: 'GET_VIDEO_STATE', tabId: tab?.id });
    if (seq !== refreshSeq.current) return;

    setTabId(tab?.id ?? null);

    // A failure belongs to the video that produced it. Carrying it across a
    // navigation shows a warning about the wrong video, and — because the
    // auto-fetch effect bails while a failure is set — silently disables
    // auto-fetch for the rest of the session.
    const nextVid = next.video?.vid ?? null;
    if (nextVid !== failedVid.current) {
      failedVid.current = null;
      setFailure(null);
    }

    setState((prev) => {
      // A transcript already in hand beats a null from the worker: the fetch
      // that produced it may not have been persisted when this call was made.
      const sameVideo = prev.video?.vid === next.video?.vid;
      return {
        ...next,
        transcript: next.transcript ?? (sameVideo ? prev.transcript : null),
      };
    });
  }, []);

  const fetchTranscript = useCallback(
    async (force = false) => {
      if (tabId == null) return;
      setLoading(true);
      setFailure(null);
      try {
        const result = await send({ type: 'FETCH_TRANSCRIPT', tabId, force });
        if (result.ok) {
          setState((prev) => ({ ...prev, transcript: result.transcript }));
        } else {
          failedVid.current = state.video?.vid ?? null;
          setFailure(result.reason);
        }
      } finally {
        setLoading(false);
      }
    },
    [tabId, state.video?.vid],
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
    const timer = setInterval(async () => {
      try {
        const page = (await chrome.tabs.sendMessage(tabId, { type: 'CS_PROBE_VIDEO' })) as
          | { currentMs: number }
          | null;
        if (page) setState((prev) => ({ ...prev, currentMs: page.currentMs }));
      } catch {
        // Tab navigated away or has no content script; `refresh` recovers.
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [tabId]);

  return { tabId, state, loading, failure, refresh, fetchTranscript, seek };
}
