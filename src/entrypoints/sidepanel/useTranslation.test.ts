import React, { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TRANSLATE_PORT,
  VIEW_MODE_STORAGE_KEY_PREFIX,
  viewModeStorageKey,
  type TranslatePortCommand,
  type TranslatePortEvent,
} from '@/core/messaging';
import { computeTranscriptFingerprint, type Cue, type Transcript, type VideoInfo } from '@/core/transcript';
import { useTranslation, type UseTranslationOptions, type UseTranslationReturn } from './useTranslation';

interface FakePort {
  name: string;
  onMessage: { addListener(listener: (event: TranslatePortEvent) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: TranslatePortCommand): void;
  disconnect(): void;
  emit(event: TranslatePortEvent): void;
}

function makePort(): FakePort {
  let onMessage: ((event: TranslatePortEvent) => void) | undefined;
  let onDisconnect: (() => void) | undefined;

  return {
    name: TRANSLATE_PORT,
    onMessage: {
      addListener(listener) {
        onMessage = listener;
      },
    },
    onDisconnect: {
      addListener(listener) {
        onDisconnect = listener;
      },
    },
    postMessage: vi.fn(),
    disconnect: vi.fn(() => onDisconnect?.()),
    emit(event) {
      onMessage?.(event);
    },
  };
}

const cue: Cue = { idx: 0, fromMs: 0, toMs: 1_000, content: 'Hello' };

function video(vid: string): VideoInfo {
  return {
    tid: 'youtube',
    vid,
    url: `https://www.youtube.com/watch?v=${vid}`,
    title: vid,
    durationMs: 1_000,
  };
}

function transcript(vid: string, content: string): Transcript {
  return {
    tid: 'youtube',
    vid,
    source: 'native',
    lang: 'zh-CN',
    cues: [{ ...cue, content }],
    fetchedAt: 1,
  };
}

function HookHarness({
  videoInfo,
  cues,
  options,
  onValue,
}: {
  videoInfo: VideoInfo | null;
  cues: Cue[];
  options?: UseTranslationOptions;
  onValue: (value: UseTranslationReturn) => void;
}) {
  const value = useTranslation(videoInfo, cues, options);
  onValue(value);
  return null;
}

describe('useTranslation message-port lifecycle', () => {
  let root: Root;
  let container: HTMLElement;
  let current: UseTranslationReturn | undefined;
  let ports: FakePort[];
  let sendMessageMock: ReturnType<typeof vi.fn>;
  let localStorageData: Record<string, unknown>;
  let storageGetMock: ReturnType<typeof vi.fn>;
  let storageSetMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    const { document, window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', window.navigator);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    ports = [];
    sendMessageMock = vi.fn(async () => null);
    localStorageData = {};
    storageGetMock = vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
      if (typeof keys === 'string') {
        return keys in localStorageData ? { [keys]: localStorageData[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const result: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in localStorageData) result[k] = localStorageData[k];
        }
        return result;
      }
      return { ...localStorageData };
    });
    storageSetMock = vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(localStorageData, items);
    });

    vi.stubGlobal('chrome', {
      runtime: {
        connect: vi.fn(() => {
          const port = makePort();
          ports.push(port);
          return port;
        }),
        sendMessage: sendMessageMock,
      },
      storage: {
        local: {
          get: storageGetMock,
          set: storageSetMock,
        },
      },
    });

    container = document.getElementById('root') as HTMLElement;
    root = createRoot(container);
    current = undefined;
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.unstubAllGlobals();
  });

  async function render(
    videoInfo: VideoInfo | null,
    options: UseTranslationOptions = { bilingual: true },
    testCues: Cue[] = [cue],
  ) {
    await act(async () => {
      root.render(
        createElement(HookHarness, {
          videoInfo,
          cues: testCues,
          options,
          onValue: (value: UseTranslationReturn) => {
            current = value;
          },
        }) as ReactNode,
      );
    });
  }

  it('ignores delayed A events after switching to B while accepting current B events', async () => {
    await render(video('A'));

    await act(async () => {
      current!.startTranslate();
    });
    const portA = ports[0]!;
    expect(portA.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        videoRef: { tid: 'youtube', vid: 'A' },
        cues: [cue],
        targetLang: 'zh-CN',
      }),
    );

    await render(video('B'));
    expect(portA.postMessage).toHaveBeenCalledWith({ type: 'abort' });

    await act(async () => {
      portA.emit({ type: 'progress', done: 1, total: 1 });
      portA.emit({ type: 'done', transcript: transcript('A', 'stale A') });
    });
    expect(current!.translatedTranscript).toBeNull();
    expect(current!.translating).toBe(false);

    await act(async () => {
      current!.startTranslate();
    });
    const portB = ports[1]!;
    await act(async () => {
      portB.emit({ type: 'progress', done: 1, total: 1 });
    });
    expect(current!.progress).toEqual({ done: 1, total: 1 });

    await act(async () => {
      portB.emit({ type: 'done', transcript: transcript('B', 'valid B') });
    });
    expect(current!.translatedTranscript).toEqual(transcript('B', 'valid B'));
    expect(current!.viewMode).toBe('bilingual');
  });

  it('drives translation cache lookup and requests by subtitle.targetLang', async () => {
    await render(video('A'), { targetLang: 'en', bilingual: false });

    // Stored translation lookup should query 'en'
    expect(sendMessageMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'GET_TRANSLATION',
        videoRef: { tid: 'youtube', vid: 'A' },
        targetLang: 'en',
      }),
    );

    // Starting translation should send targetLang: 'en'
    await act(async () => {
      current!.startTranslate();
    });
    const port = ports[0]!;
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        videoRef: { tid: 'youtube', vid: 'A' },
        cues: [cue],
        targetLang: 'en',
      }),
    );
  });

  it('prevents old targetLang translation result from mixing after a language change', async () => {
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true });

    await act(async () => {
      current!.startTranslate();
    });
    const portZh = ports[0]!;
    expect(portZh.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        videoRef: { tid: 'youtube', vid: 'A' },
        cues: [cue],
        targetLang: 'zh-CN',
      }),
    );

    // Language switches to Japanese
    await render(video('A'), { targetLang: 'ja', bilingual: true });
    expect(portZh.postMessage).toHaveBeenCalledWith({ type: 'abort' });
    expect(current!.translatedTranscript).toBeNull();

    // Stale delayed event from zh port should be rejected
    await act(async () => {
      portZh.emit({ type: 'done', transcript: transcript('A', '旧中文译文') });
    });
    expect(current!.translatedTranscript).toBeNull();

    // New translation for ja completes
    await act(async () => {
      current!.startTranslate();
    });
    const portJa = ports[1]!;
    expect(portJa.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'start',
        videoRef: { tid: 'youtube', vid: 'A' },
        cues: [cue],
        targetLang: 'ja',
      }),
    );

    await act(async () => {
      portJa.emit({ type: 'done', transcript: transcript('A', '日本語訳') });
    });
    expect(current!.translatedTranscript).toEqual(transcript('A', '日本語訳'));
  });

  it('manages viewMode: defaults to original without translation, uses bilingual setting when translation exists, manual toggle wins per video+lang, setting change updates preference', async () => {
    // 1. Without translation: defaults to 'original', does NOT auto-start translation
    await render(video('A'), { bilingual: true });
    expect(current!.translatedTranscript).toBeNull();
    expect(current!.viewMode).toBe('original');
    expect(ports).toHaveLength(0); // no auto-translate port opened

    // 2. Complete translation when bilingual: true -> defaults to 'bilingual'
    await act(async () => {
      current!.startTranslate();
    });
    const port1 = ports[0]!;
    await act(async () => {
      port1.emit({ type: 'done', transcript: transcript('A', '译文 A') });
    });
    expect(current!.viewMode).toBe('bilingual');

    // 3. User manually toggles to 'original'
    await act(async () => {
      current!.setViewMode('original');
    });
    expect(current!.viewMode).toBe('original');

    // 4. Switch to video B: has translation, no manual toggle -> defaults to 'bilingual'
    await render(video('B'), { bilingual: true });
    await act(async () => {
      current!.startTranslate();
    });
    const portB = ports[1]!;
    await act(async () => {
      portB.emit({ type: 'done', transcript: transcript('B', '译文 B') });
    });
    expect(current!.viewMode).toBe('bilingual');

    // 5. Switch back to video A: manual toggle 'original' is preserved for (video A, zh-CN)
    // Mock stored translation return for video A
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION') return transcript('A', '译文 A');
      return null;
    });
    await render(video('A'), { bilingual: true });
    expect(current!.viewMode).toBe('original');

    // 6. Setting change: bilingual changes to false -> "设置本身变化时应用新偏好"
    await render(video('A'), { bilingual: false });
    expect(current!.viewMode).toBe('translation');

    // 7. Setting change back to true -> updates to 'bilingual'
    await render(video('A'), { bilingual: true });
    expect(current!.viewMode).toBe('bilingual');
  });

  it('cancels in-flight translation and ignores stale result when original cues change for the same video', async () => {
    const originalCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Version 1' }];
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true }, originalCues);

    await act(async () => {
      current!.startTranslate();
    });
    const portOld = ports[0]!;
    expect(portOld.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'start', targetLang: 'zh-CN' }),
    );

    // Original subtitle cues change for the same video A (e.g. ASR update or timing correction)
    const updatedCues = [{ idx: 0, fromMs: 500, toMs: 1500, content: 'Version 2' }];
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true }, updatedCues);

    // Old task must be aborted
    expect(portOld.postMessage).toHaveBeenCalledWith({ type: 'abort' });
    expect(current!.translatedTranscript).toBeNull();

    // Late arriving result from old port must be ignored
    await act(async () => {
      portOld.emit({ type: 'done', transcript: transcript('A', '旧版译文') });
    });
    expect(current!.translatedTranscript).toBeNull();
  });

  it('reuses cached translation on identical refetch of same video and same cues', async () => {
    const testCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Same content' }];
    const validTranslation = transcript('A', 'Cached translation');

    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION') return validTranslation;
      return null;
    });

    await render(video('A'), { targetLang: 'zh-CN', bilingual: true }, testCues);
    expect(current!.translatedTranscript).toEqual(validTranslation);

    // Refetch identical cues
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true }, [...testCues]);
    expect(current!.translatedTranscript).toEqual(validTranslation);
  });

  it('source language is included in fingerprint: language-only change creates distinct fingerprint, invalidates stale cache/task, while identical language reload remains valid', async () => {
    const testCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello' }];

    // 1. Initial render with sourceLang: 'en'
    await render(video('A'), { targetLang: 'zh-CN', sourceLang: 'en', bilingual: true }, testCues);

    const expectedFpEn = computeTranscriptFingerprint(testCues, 'en');
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'GET_TRANSLATION',
      videoRef: { tid: 'youtube', vid: 'A' },
      targetLang: 'zh-CN',
      originalFingerprint: expectedFpEn,
    });

    // Start translation for English source
    await act(async () => {
      current!.startTranslate();
    });
    const portEn = ports[0]!;
    expect(portEn.postMessage).toHaveBeenCalledWith({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'A' },
      cues: testCues,
      targetLang: 'zh-CN',
      originalFingerprint: expectedFpEn,
      sourceLang: 'en',
    });

    // 2. Change ONLY source language from 'en' to 'es' (same video, same cues, same times)
    const expectedFpEs = computeTranscriptFingerprint(testCues, 'es');
    expect(expectedFpEs).not.toBe(expectedFpEn);

    await render(video('A'), { targetLang: 'zh-CN', sourceLang: 'es', bilingual: true }, testCues);

    // Active English task should be aborted
    expect(portEn.postMessage).toHaveBeenCalledWith({ type: 'abort' });
    expect(current!.translatedTranscript).toBeNull();

    // Stale delayed event from English task must be rejected
    await act(async () => {
      portEn.emit({ type: 'done', transcript: transcript('A', 'Stale translation from English') });
    });
    expect(current!.translatedTranscript).toBeNull();

    // GET_TRANSLATION must query with the new Spanish fingerprint
    expect(sendMessageMock).toHaveBeenCalledWith({
      type: 'GET_TRANSLATION',
      videoRef: { tid: 'youtube', vid: 'A' },
      targetLang: 'zh-CN',
      originalFingerprint: expectedFpEs,
    });

    // 3. Complete Spanish translation
    await act(async () => {
      current!.startTranslate();
    });
    const portEs = ports[1]!;
    await act(async () => {
      portEs.emit({ type: 'done', transcript: transcript('A', 'Traducción válida') });
    });
    expect(current!.translatedTranscript).toEqual(transcript('A', 'Traducción válida'));

    // 4. Identical language and cue reload remains cache-valid
    sendMessageMock.mockImplementation(async (msg: { type: string; originalFingerprint?: string }) => {
      if (msg.type === 'GET_TRANSLATION' && msg.originalFingerprint === expectedFpEs) {
        return transcript('A', 'Traducción válida');
      }
      return null;
    });

    await render(video('A'), { targetLang: 'zh-CN', sourceLang: 'es', bilingual: true }, testCues);
    expect(current!.translatedTranscript).toEqual(transcript('A', 'Traducción válida'));
  });

  it('reproduction: toggling bilingual display preference while translation is in flight does not abort task and updates viewMode upon completion with new preference', async () => {
    // 1. Initial mount with bilingual: false
    await render(video('A'), { targetLang: 'zh-CN', bilingual: false });
    expect(current!.translating).toBe(false);

    // 2. Start translation
    await act(async () => {
      current!.startTranslate();
    });
    expect(ports).toHaveLength(1);
    const port = ports[0]!;
    expect(current!.translating).toBe(true);
    expect(port.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'start', targetLang: 'zh-CN' }),
    );

    // 3. Toggle only bilingual preference while in flight (false -> true)
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true });

    // Assert NO abort command sent, port was not disconnected, and translating stays true
    expect(port.postMessage).not.toHaveBeenCalledWith({ type: 'abort' });
    expect(port.disconnect).not.toHaveBeenCalled();
    expect(current!.translating).toBe(true);

    // 4. In-flight task completes with done event
    await act(async () => {
      port.emit({ type: 'done', transcript: transcript('A', '新译文') });
    });

    // Translation finishes successfully and viewMode reflects the new preference (bilingual)
    expect(current!.translating).toBe(false);
    expect(current!.translatedTranscript).toEqual(transcript('A', '新译文'));
    expect(current!.viewMode).toBe('bilingual');
  });

  it('toggling bilingual display preference (true -> false) in flight does not abort and updates viewMode to translation on completion', async () => {
    // 1. Initial mount with bilingual: true
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true });

    // 2. Start translation
    await act(async () => {
      current!.startTranslate();
    });
    const port = ports[0]!;
    expect(current!.translating).toBe(true);

    // 3. Toggle bilingual preference to false while in flight
    await render(video('A'), { targetLang: 'zh-CN', bilingual: false });
    expect(port.postMessage).not.toHaveBeenCalledWith({ type: 'abort' });
    expect(port.disconnect).not.toHaveBeenCalled();
    expect(current!.translating).toBe(true);

    // 4. Translation finishes
    await act(async () => {
      port.emit({ type: 'done', transcript: transcript('A', '译文单语') });
    });
    expect(current!.translating).toBe(false);
    expect(current!.translatedTranscript).toEqual(transcript('A', '译文单语'));
    expect(current!.viewMode).toBe('translation');
  });

  it('bilingual preference changes when existing translation is idle immediately affects default view, but respects manual override until preference changes', async () => {
    // Mount with existing idle translation and bilingual: false
    sendMessageMock.mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_TRANSLATION') return transcript('A', '已有译文');
      return null;
    });

    await render(video('A'), { targetLang: 'zh-CN', bilingual: false });
    expect(current!.translatedTranscript).toEqual(transcript('A', '已有译文'));
    expect(current!.viewMode).toBe('translation');

    // Toggle bilingual preference to true while idle -> immediately updates viewMode to 'bilingual'
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true });
    expect(current!.viewMode).toBe('bilingual');

    // Manually set viewMode to 'original'
    await act(async () => {
      current!.setViewMode('original');
    });
    expect(current!.viewMode).toBe('original');

    // Re-rendering with identical props keeps manual selection
    await render(video('A'), { targetLang: 'zh-CN', bilingual: true });
    expect(current!.viewMode).toBe('original');

    // When bilingual setting changes again to false -> manual override is cleared, new preference applies immediately
    await render(video('A'), { targetLang: 'zh-CN', bilingual: false });
    expect(current!.viewMode).toBe('translation');
  });

  describe('per-video view-mode persistence (Group 5)', () => {
    it('restores saved view mode from storage on translation cache hit', async () => {
      sendMessageMock.mockImplementation(async (msg: { type: string; videoRef?: { vid: string } }) => {
        if (msg.type === 'GET_TRANSLATION') return transcript(msg.videoRef?.vid ?? 'A', '已缓存译文');
        return null;
      });

      // 1. Storage has 'bilingual', cache has valid translation
      localStorageData[viewModeStorageKey('youtube:A')] = 'bilingual';
      await render(video('A'), { bilingual: false }); // setting says translation default, but saved bilingual wins
      expect(current!.translatedTranscript).toEqual(transcript('A', '已缓存译文'));
      expect(current!.viewMode).toBe('bilingual');

      // 2. Storage has 'original', cache has valid translation -> original is valid always
      localStorageData[viewModeStorageKey('youtube:B')] = 'original';
      await render(video('B'), { bilingual: false });
      expect(current!.translatedTranscript).toEqual(transcript('B', '已缓存译文'));
      expect(current!.viewMode).toBe('original');

      // 3. Storage has 'translation', cache has valid translation
      localStorageData[viewModeStorageKey('youtube:C')] = 'translation';
      await render(video('C'), { bilingual: false });
      expect(current!.translatedTranscript).toEqual(transcript('C', '已缓存译文'));
      expect(current!.viewMode).toBe('translation');
    });

    it('falls back to original when stored mode is translated/bilingual but there is no valid translation in cache', async () => {
      localStorageData[viewModeStorageKey('youtube:A')] = 'bilingual';
      sendMessageMock.mockResolvedValue(null);

      await render(video('A'), { bilingual: true });
      expect(current!.translatedTranscript).toBeNull();
      // Even though storage has 'bilingual', without a valid translation it must fall back to 'original'
      expect(current!.viewMode).toBe('original');

      localStorageData[viewModeStorageKey('youtube:A')] = 'translation';
      await render(video('A'), { bilingual: true });
      expect(current!.translatedTranscript).toBeNull();
      expect(current!.viewMode).toBe('original');
    });

    it('persists view mode per video across transitions (video A -> B -> A restores saved choice)', async () => {
      sendMessageMock.mockImplementation(async (msg: { type: string; videoRef?: { vid: string } }) => {
        if (msg.type === 'GET_TRANSLATION') {
          return transcript(msg.videoRef?.vid ?? 'unknown', `译文 ${msg.videoRef?.vid}`);
        }
        return null;
      });

      // 1. Video A: User chooses 'translation'
      await render(video('A'), { bilingual: true });
      await act(async () => {
        current!.setViewMode('translation');
      });
      expect(current!.viewMode).toBe('translation');
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('translation');

      // 2. Video B: User chooses 'original'
      await render(video('B'), { bilingual: true });
      await act(async () => {
        current!.setViewMode('original');
      });
      expect(current!.viewMode).toBe('original');
      expect(localStorageData[viewModeStorageKey('youtube:B')]).toBe('original');

      // 3. Switch back to Video A: restores 'translation'
      await render(video('A'), { bilingual: true });
      expect(current!.viewMode).toBe('translation');

      // 4. Switch back to Video B: restores 'original'
      await render(video('B'), { bilingual: true });
      expect(current!.viewMode).toBe('original');
    });

    it('race safety: deferred out-of-order storage get cannot overwrite later setViewMode', async () => {
      sendMessageMock.mockImplementation(async (msg: { type: string }) => {
        if (msg.type === 'GET_TRANSLATION') return transcript('A', '译文 A');
        return null;
      });

      let resolveGetStorage!: (val: Record<string, unknown>) => void;
      const deferredGet = new Promise<Record<string, unknown>>((resolve) => {
        resolveGetStorage = resolve;
      });

      storageGetMock.mockImplementationOnce(() => deferredGet);

      await render(video('A'), { bilingual: true });

      // User manually sets 'original' while storage GET is still in-flight
      await act(async () => {
        current!.setViewMode('original');
      });
      expect(current!.viewMode).toBe('original');
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('original');

      // Stale storage GET now resolves with 'bilingual'
      await act(async () => {
        resolveGetStorage({ [viewModeStorageKey('youtube:A')]: 'bilingual' });
        await Promise.resolve();
      });

      // Stale GET MUST NOT overwrite user's manual choice
      expect(current!.viewMode).toBe('original');
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('original');
    });

    it('records correct storage write keys and values on manual setViewMode and translation done', async () => {
      expect(VIEW_MODE_STORAGE_KEY_PREFIX).toBe('ui.sidepanel.viewMode.');
      expect(viewModeStorageKey('youtube:sample')).toBe('ui.sidepanel.viewMode.youtube:sample');

      await render(video('sample'));

      // Manual view mode writes
      await act(async () => {
        current!.setViewMode('translation');
      });
      expect(storageSetMock).toHaveBeenCalledWith({
        'ui.sidepanel.viewMode.youtube:sample': 'translation',
      });

      await act(async () => {
        current!.setViewMode('original');
      });
      expect(storageSetMock).toHaveBeenCalledWith({
        'ui.sidepanel.viewMode.youtube:sample': 'original',
      });

      // Translation completion writes
      await act(async () => {
        current!.startTranslate();
      });
      const port = ports[0]!;
      await act(async () => {
        port.emit({ type: 'done', transcript: transcript('sample', '完成译文') });
      });
      expect(storageSetMock).toHaveBeenCalledWith({
        'ui.sidepanel.viewMode.youtube:sample': expect.stringMatching(/^(original|translation|bilingual)$/),
      });
    });

    it('cancellation behavior remains suitable for UI setting original afterward', async () => {
      await render(video('A'));

      await act(async () => {
        current!.startTranslate();
      });
      expect(current!.translating).toBe(true);

      // User/UI aborts
      await act(async () => {
        current!.abortTranslate();
      });
      expect(current!.translating).toBe(false);

      // UI sets original afterward
      await act(async () => {
        current!.setViewMode('original');
      });
      expect(current!.viewMode).toBe('original');
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('original');
    });

    it('resilience: handles storage unavailable or thrown errors gracefully', async () => {
      storageGetMock.mockRejectedValueOnce(new Error('Storage unavailable'));
      sendMessageMock.mockImplementation(async (msg: { type: string }) => {
        if (msg.type === 'GET_TRANSLATION') return transcript('A', '译文');
        return null;
      });

      await render(video('A'), { bilingual: true });
      expect(current!.translatedTranscript).toEqual(transcript('A', '译文'));
      expect(current!.viewMode).toBe('bilingual');

      storageSetMock.mockRejectedValueOnce(new Error('QuotaExceeded'));
      await act(async () => {
        current!.setViewMode('original');
      });
      expect(current!.viewMode).toBe('original');
    });

    it('resets in-memory viewMode to original and persists original to storage when in-flight translation port emits error', async () => {
      await render(video('A'));

      // UI-like trigger: user clicks 'bilingual' tab which calls setViewMode('bilingual') and starts translation
      await act(async () => {
        current!.setViewMode('bilingual');
        current!.startTranslate();
      });

      expect(current!.translating).toBe(true);
      expect(current!.viewMode).toBe('bilingual');
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('bilingual');

      const port = ports[0]!;
      await act(async () => {
        port.emit({ type: 'error', message: 'Model rate limit exceeded' });
      });

      // After error, state is cleared: not translating, error set, viewMode falls back to original
      expect(current!.translating).toBe(false);
      expect(current!.error).toBe('Model rate limit exceeded');
      expect(current!.viewMode).toBe('original');

      // Storage and manual override are reset to 'original'
      expect(localStorageData[viewModeStorageKey('youtube:A')]).toBe('original');
      expect(storageSetMock).toHaveBeenCalledWith({
        [viewModeStorageKey('youtube:A')]: 'original',
      });
    });

    it('stale error from prior task or video does not reset current video viewMode', async () => {
      await render(video('A'));
      await act(async () => {
        current!.startTranslate();
      });
      const portA = ports[0]!;

      // Switch to video B
      await render(video('B'));
      await act(async () => {
        current!.setViewMode('bilingual');
      });
      expect(current!.viewMode).toBe('bilingual');

      // Stale error from portA arrives
      await act(async () => {
        portA.emit({ type: 'error', message: 'Delayed error from video A' });
      });

      // Current video B remains bilingual, not reset by stale task
      expect(current!.viewMode).toBe('bilingual');
    });
  });
});
