import { useCallback, useEffect, useState } from 'react';
import { send, type FetchFailure, type VideoState } from '@/core/messaging';

/**
 * Tracks the active tab's video, transcript, and playback position.
 *
 * Playback position is polled rather than pushed: the content script reports
 * it to the background worker, and the panel reads the latest value. Pushing
 * straight to the panel would need a second port and would wake the panel on
 * every tick even when it is showing the chat tab.
 */
export function useVideoState() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [state, setState] = useState<VideoState>({ video: null, transcript: null, currentMs: 0 });
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<FetchFailure | null>(null);

  const refresh = useCallback(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    setTabId(tab?.id ?? null);
    setState(await send({ type: 'GET_VIDEO_STATE', tabId: tab?.id }));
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
          setFailure(result.reason);
        }
      } finally {
        setLoading(false);
      }
    },
    [tabId],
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
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onActivated);
    return () => {
      chrome.tabs.onActivated.removeListener(onActivated);
      chrome.tabs.onUpdated.removeListener(onActivated);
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
