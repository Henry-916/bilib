import { useCallback, useEffect, useRef, useState } from 'react';
import { ASR_PORT, type AsrPortCommand, type AsrPortEvent } from '@/core/messaging';
import type { Cue } from '@/core/transcript';

export type ExtendedAsrPortEvent = AsrPortEvent | { type: 'armed'; text: string };

export interface UseAsrReturn {
  running: boolean;
  armed: boolean;
  stage: string | null;
  error: string | null;
  cues: Cue[];
  start: (tabId: number) => void;
  stop: () => void;
}

/**
 * Speech recognition, over its own port.
 *
 * The port is opened lazily — unlike chat, which needs one the moment the
 * panel appears. Holding an idle port here would keep the service worker alive
 * for nothing, and closing it is how a run is cancelled.
 */
export function useAsr(onFinished: () => void): UseAsrReturn {
  const portRef = useRef<chrome.runtime.Port | null>(null);
  const [running, setRunning] = useState(false);
  const [armed, setArmed] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Cues recognised in this run, shown live before the transcript is saved. */
  const [cues, setCues] = useState<Cue[]>([]);

  const armedRef = useRef(false);
  const mountedRef = useRef(true);

  // The callback must not re-open the port every time the caller re-renders.
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  const close = useCallback(() => {
    const port = portRef.current;
    portRef.current = null;
    port?.disconnect();
    if (mountedRef.current) {
      setRunning(false);
      setArmed(false);
    }
    armedRef.current = false;
  }, []);

  // Nothing should keep recording after the panel is gone.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      close();
    };
  }, [close]);

  const start = useCallback(
    (tabId: number) => {
      if (portRef.current) {
        const prevPort = portRef.current;
        portRef.current = null;
        prevPort.disconnect();
      }

      setError(null);
      setCues([]);
      setStage('正在准备…');
      setRunning(true);
      setArmed(false);
      armedRef.current = false;

      const port = chrome.runtime.connect({ name: ASR_PORT });
      portRef.current = port;

      port.onMessage.addListener((event: ExtendedAsrPortEvent) => {
        if (!mountedRef.current || portRef.current !== port) return;
        switch (event.type) {
          case 'armed':
            setArmed(true);
            armedRef.current = true;
            setStage(event.text);
            break;
          case 'stage':
            setArmed(false);
            armedRef.current = false;
            setStage(event.text);
            break;
          case 'cues':
            setArmed(false);
            armedRef.current = false;
            // The worker sends the whole list, already sorted and re-indexed —
            // appending would duplicate every earlier cue.
            setCues(event.cues);
            break;
          case 'done':
            setArmed(false);
            armedRef.current = false;
            setStage(`识别完成，共 ${event.transcript.cues.length} 行。`);
            // The worker has already saved it; this pulls it into the panel.
            finishedRef.current();
            // Closing matters: an open port keeps the service worker alive, so
            // leaving it connected after the run would pin the worker for as
            // long as the panel stays open.
            close();
            break;
          case 'error':
            setArmed(false);
            armedRef.current = false;
            setError(event.message);
            setStage(null);
            close();
            break;
        }
      });

      port.onDisconnect.addListener(() => {
        if (!mountedRef.current || portRef.current !== port) return;
        portRef.current = null;
        const wasArmed = armedRef.current;
        setArmed(false);
        armedRef.current = false;
        setRunning(false);
        if (wasArmed) {
          setStage(null);
        }
      });

      const command: AsrPortCommand = { type: 'start', tabId };
      port.postMessage(command);
    },
    [close],
  );

  const stop = useCallback(() => {
    portRef.current?.postMessage({ type: 'stop' } satisfies AsrPortCommand);
    // Left connected on purpose: the worker still has to save what it heard
    // and send back `done`.
  }, []);

  return { running, armed, stage, error, cues, start, stop };
}
