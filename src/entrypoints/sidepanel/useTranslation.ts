import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  send,
  TRANSLATE_PORT,
  viewModeStorageKey,
  type TranslatePortCommand,
  type TranslatePortEvent,
} from '@/core/messaging';
import {
  alignCues,
  computeTranscriptFingerprint,
  videoKey,
  type Cue,
  type CueAlignment,
  type Transcript,
  type VideoInfo,
} from '@/core/transcript';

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

export interface UseTranslationOptions {
  targetLang?: string;
  bilingual?: boolean;
  sourceLang?: string;
}

export function useTranslation(
  video: VideoInfo | null,
  cues: Cue[],
  options?: UseTranslationOptions,
): UseTranslationReturn {
  const targetLang = options?.targetLang || 'zh-CN';
  const bilingualPref = options?.bilingual ?? false;

  const [viewMode, setViewModeState] = useState<SubtitleViewMode>('original');
  const [translating, setTranslating] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [translatedTranscript, setTranslatedTranscript] = useState<Transcript | null>(null);
  const currentVideoKey = video ? videoKey(video) : null;
  const currentVideoKeyRef = useRef<string | null>(currentVideoKey);
  const currentTargetLangRef = useRef<string>(targetLang);
  const manualModesRef = useRef<Map<string, SubtitleViewMode>>(new Map());
  const prevBilingualPrefRef = useRef<boolean>(bilingualPref);
  const bilingualPrefRef = useRef<boolean>(bilingualPref);
  const translatedTranscriptRef = useRef<Transcript | null>(translatedTranscript);
  const taskSequenceRef = useRef(0);
  const modeWriteCountRef = useRef(0);
  const userInteractedModeRef = useRef(false);
  const videoLifecycleGenRef = useRef(0);

  const fingerprint = useMemo(
    () => (cues.length > 0 ? computeTranscriptFingerprint(cues, options?.sourceLang ?? '') : null),
    [cues, options?.sourceLang],
  );
  const currentFingerprintRef = useRef<string | null>(fingerprint);

  const activeTaskRef = useRef<
    | {
        id: number;
        videoKey: string;
        targetLang: string;
        originalFingerprint: string | null;
        port: chrome.runtime.Port;
      }
    | null
  >(null);

  // Keep refs in render so callbacks and effects read latest values
  currentVideoKeyRef.current = currentVideoKey;
  currentTargetLangRef.current = targetLang;
  currentFingerprintRef.current = fingerprint;
  bilingualPrefRef.current = bilingualPref;
  translatedTranscriptRef.current = translatedTranscript;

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

  // When the bilingual setting itself changes, apply the new preference immediately
  useEffect(() => {
    if (prevBilingualPrefRef.current !== bilingualPref) {
      prevBilingualPrefRef.current = bilingualPref;
      const vKey = currentVideoKeyRef.current;
      const lang = currentTargetLangRef.current;
      if (vKey) {
        manualModesRef.current.delete(`${vKey}::${lang}`);
      }
      if (translatedTranscriptRef.current) {
        const nextMode: SubtitleViewMode = bilingualPref ? 'bilingual' : 'translation';
        setViewModeState(nextMode);
        modeWriteCountRef.current += 1;
        if (vKey && typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
          void chrome.storage.local.set({ [viewModeStorageKey(vKey)]: nextMode }).catch(() => {});
        }
      }
    }
  }, [bilingualPref]);

  // Check stored translation and persisted view mode when video, targetLang, or original content changes
  useEffect(() => {
    cancelActiveTranslation(false);
    setTranslatedTranscript(null);
    setError(null);
    setProgress(null);
    setTranslating(false);
    setViewModeState('original');

    if (!video || !fingerprint) {
      return;
    }

    let active = true;
    const lifecycleGen = ++videoLifecycleGenRef.current;
    const readGen = modeWriteCountRef.current;
    userInteractedModeRef.current = false;

    const vKey = currentVideoKey;
    const lang = targetLang;
    const fp = fingerprint;
    const storageKey = vKey ? viewModeStorageKey(vKey) : null;

    let translationResolved = false;
    let translationResult: Transcript | null = null;
    let storageResolved = false;
    let storageResult: SubtitleViewMode | null = null;

    const applyState = () => {
      if (!active || videoLifecycleGenRef.current !== lifecycleGen) return;
      if (
        currentVideoKeyRef.current !== vKey ||
        currentTargetLangRef.current !== lang ||
        currentFingerprintRef.current !== fp
      ) {
        return;
      }

      if (translationResolved) {
        setTranslatedTranscript(translationResult);
      }

      // Race-safety guard: if user switched mode or a write was initiated while GET was in flight, discard!
      if (modeWriteCountRef.current > readGen || userInteractedModeRef.current) {
        return;
      }

      // If translation check completed and there is no valid translation:
      // Must remain / fall back to original even if storage has 'translation'/'bilingual'.
      if (translationResolved && translationResult === null) {
        setViewModeState('original');
        return;
      }

      // If translation is valid:
      if (translationResolved && translationResult !== null) {
        if (storageResolved) {
          if (storageResult !== null) {
            setViewModeState(storageResult);
          } else {
            const manual = vKey ? manualModesRef.current.get(`${vKey}::${lang}`) : undefined;
            setViewModeState(manual ?? (bilingualPrefRef.current ? 'bilingual' : 'translation'));
          }
        } else {
          // Storage still in flight: apply manual or preference until storage resolves
          const manual = vKey ? manualModesRef.current.get(`${vKey}::${lang}`) : undefined;
          setViewModeState(manual ?? (bilingualPrefRef.current ? 'bilingual' : 'translation'));
        }
      }
    };

    void send({
      type: 'GET_TRANSLATION',
      videoRef: { tid: video.tid, vid: video.vid },
      targetLang: lang,
      originalFingerprint: fp,
    })
      .then((stored) => {
        translationResolved = true;
        translationResult = stored;
        applyState();
      })
      .catch(() => {
        translationResolved = true;
        translationResult = null;
        applyState();
      });

    void (async () => {
      try {
        if (typeof chrome !== 'undefined' && chrome.storage?.local?.get && storageKey) {
          const res = await chrome.storage.local.get(storageKey);
          const val = res?.[storageKey];
          if (val === 'original' || val === 'translation' || val === 'bilingual') {
            storageResult = val;
          } else {
            storageResult = null;
          }
        } else {
          storageResult = null;
        }
      } catch {
        storageResult = null;
      }
      storageResolved = true;
      applyState();
    })();

    return () => {
      active = false;
      cancelActiveTranslation(false);
    };
  }, [video?.tid, video?.vid, targetLang, cancelActiveTranslation, currentVideoKey, fingerprint]);

  const abortTranslate = useCallback(() => {
    cancelActiveTranslation(true);
  }, [cancelActiveTranslation]);

  const setViewMode = useCallback(
    (mode: SubtitleViewMode) => {
      userInteractedModeRef.current = true;
      modeWriteCountRef.current += 1;
      const vKey = currentVideoKeyRef.current;
      const lang = currentTargetLangRef.current;
      if (vKey) {
        manualModesRef.current.set(`${vKey}::${lang}`, mode);
        if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
          void chrome.storage.local.set({ [viewModeStorageKey(vKey)]: mode }).catch(() => {});
        }
      }
      setViewModeState(mode);
    },
    [],
  );

  const startTranslate = useCallback(
    (overrideTargetLang?: string) => {
      const activeLang = overrideTargetLang || currentTargetLangRef.current;
      const videoKey = currentVideoKey;
      const fp = currentFingerprintRef.current;
      if (!video || !videoKey || cues.length === 0 || translating) return;

      abortTranslate();
      setError(null);
      setTranslating(true);
      setProgress({ done: 0, total: cues.length });

      const port = chrome.runtime.connect({ name: TRANSLATE_PORT });
      const task = {
        id: ++taskSequenceRef.current,
        videoKey,
        targetLang: activeLang,
        originalFingerprint: fp,
        port,
      };
      activeTaskRef.current = task;

      const isCurrentTask = () =>
        activeTaskRef.current === task &&
        currentVideoKeyRef.current === task.videoKey &&
        currentTargetLangRef.current === task.targetLang &&
        currentFingerprintRef.current === task.originalFingerprint;

      port.onMessage.addListener((event: TranslatePortEvent) => {
        // A disconnect/abort can race with an already queued event.
        // Task sequence, video identity, target language, and original fingerprint must match.
        if (!isCurrentTask()) return;

        if (event.type === 'progress') {
          setProgress({ done: event.done, total: event.total });
        } else if (event.type === 'done') {
          activeTaskRef.current = null;
          setTranslatedTranscript(event.transcript);
          setTranslating(false);
          setProgress(null);
          const manual = manualModesRef.current.get(`${task.videoKey}::${task.targetLang}`);
          const targetMode = manual ?? (bilingualPrefRef.current ? 'bilingual' : 'translation');
          setViewModeState(targetMode);
          modeWriteCountRef.current += 1;
          if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
            void chrome.storage.local.set({ [viewModeStorageKey(task.videoKey)]: targetMode }).catch(() => {});
          }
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
          manualModesRef.current.delete(`${task.videoKey}::${task.targetLang}`);
          setViewModeState('original');
          modeWriteCountRef.current += 1;
          if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
            void chrome.storage.local.set({ [viewModeStorageKey(task.videoKey)]: 'original' }).catch(() => {});
          }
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
        targetLang: activeLang,
        originalFingerprint: fp ?? undefined,
        sourceLang: options?.sourceLang,
      };
      port.postMessage(startCmd);
    },
    [video, cues, translating, currentVideoKey, abortTranslate, options?.sourceLang],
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
