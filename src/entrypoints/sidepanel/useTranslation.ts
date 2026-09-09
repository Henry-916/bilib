import { useCallback, useEffect, useRef, useState } from 'react';
import {
  send,
  TRANSLATE_PORT,
  type TranslatePortCommand,
  type TranslatePortEvent,
} from '@/core/messaging';
import { alignCues, type Cue, type CueAlignment, type Transcript, type VideoInfo } from '@/core/transcript';

export type SubtitleViewMode = 'original' | 'translation' | 'bilingual';

export interface UseTranslationReturn {
  viewMode: SubtitleViewMode;
  setViewMode: (mode: SubtitleViewMode) => void;
  translating: boolean;
  progress: { done: number; total: number } | null;
  error: string | null;
  translatedTranscript: Transcript | null;
  alignments: CueAlignment[];
  startTranslate: (targetLang?: string) => void;
  abortTranslate: () => void;
}

export function useTranslation(
  video: VideoInfo | null,
  cues: Cue[],
): UseTranslationReturn {
  const [viewMode, setViewMode] = useState<SubtitleViewMode>('original');
  const [translating, setTranslating] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [translatedTranscript, setTranslatedTranscript] = useState<Transcript | null>(null);
  const currentVideoKey = video ? `${video.tid}\u0000${video.vid}` : null;
  const currentVideoKeyRef = useRef<string | null>(currentVideoKey);
  const taskSequenceRef = useRef(0);
  const activeTaskRef = useRef<
    | {
        id: number;
        videoKey: string;
        port: chrome.runtime.Port;
      }
    | null
  >(null);

  // Keep this in render so a queued event cannot update the old task after a
  // new video has rendered but before React runs the effect cleanup.
  currentVideoKeyRef.current = currentVideoKey;

  const cancelActiveTranslation = useCallback((resetState: boolean) => {
    const task = activeTaskRef.current;
    activeTaskRef.current = null;
    taskSequenceRef.current += 1;

    if (task) {
      try {
        const cmd: TranslatePortCommand = { type: 'abort' };
        task.port.postMessage(cmd);
        task.port.disconnect();
      } catch {
        // Ignored
      }
    }

    if (resetState) {
      setTranslating(false);
      setProgress(null);
    }
  }, []);

  // Check stored translation when video changes
  useEffect(() => {
    cancelActiveTranslation(false);
    setTranslatedTranscript(null);
    setError(null);
    setProgress(null);
    setTranslating(false);

    if (!video) {
      return;
    }

    let active = true;
    const videoKey = currentVideoKey;
    void send({
      type: 'GET_TRANSLATION',
      videoRef: { tid: video.tid, vid: video.vid },
      targetLang: 'zh-CN',
    }).then((stored) => {
      if (!active || currentVideoKeyRef.current !== videoKey) return;
      if (stored) {
        setTranslatedTranscript(stored);
      } else {
        setTranslatedTranscript(null);
      }
    });

    return () => {
      active = false;
      cancelActiveTranslation(false);
    };
  }, [video?.tid, video?.vid, cancelActiveTranslation]);

  const abortTranslate = useCallback(() => {
    cancelActiveTranslation(true);
  }, [cancelActiveTranslation]);

  const startTranslate = useCallback(
    (targetLang = 'zh-CN') => {
      const videoKey = currentVideoKey;
      if (!video || !videoKey || cues.length === 0 || translating) return;

      abortTranslate();
      setError(null);
      setTranslating(true);
      setProgress({ done: 0, total: cues.length });

      const port = chrome.runtime.connect({ name: TRANSLATE_PORT });
      const task = {
        id: ++taskSequenceRef.current,
        videoKey,
        port,
      };
      activeTaskRef.current = task;

      const isCurrentTask = () =>
        activeTaskRef.current === task && currentVideoKeyRef.current === task.videoKey;

      port.onMessage.addListener((event: TranslatePortEvent) => {
        // A disconnect/abort can race with an already queued event. Both the
        // task identity and the video identity must still match before any
        // callback is allowed to touch state.
        if (!isCurrentTask()) return;

        if (event.type === 'progress') {
          setProgress({ done: event.done, total: event.total });
        } else if (event.type === 'done') {
          activeTaskRef.current = null;
          setTranslatedTranscript(event.transcript);
          setTranslating(false);
          setProgress(null);
          setViewMode('bilingual');
          try {
            port.disconnect();
          } catch {
            // Ignored
          }
        } else if (event.type === 'error') {
          activeTaskRef.current = null;
          setError(event.message);
          setTranslating(false);
          setProgress(null);
          try {
            port.disconnect();
          } catch {
            // Ignored
          }
        }
      });

      port.onDisconnect.addListener(() => {
        if (isCurrentTask()) {
          activeTaskRef.current = null;
          setTranslating(false);
        }
      });

      const startCmd: TranslatePortCommand = {
        type: 'start',
        videoRef: { tid: video.tid, vid: video.vid },
        cues,
        targetLang,
      };
      port.postMessage(startCmd);
    },
    [video, cues, translating, currentVideoKey, abortTranslate],
  );

  const alignments = alignCues(cues, translatedTranscript?.cues);

  return {
    viewMode,
    setViewMode,
    translating,
    progress,
    error,
    translatedTranscript,
    alignments,
    startTranslate,
    abortTranslate,
  };
}
