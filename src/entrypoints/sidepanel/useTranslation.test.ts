import React, { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRANSLATE_PORT, type TranslatePortCommand, type TranslatePortEvent } from '@/core/messaging';
import type { Cue, Transcript, VideoInfo } from '@/core/transcript';
import { useTranslation, type UseTranslationReturn } from './useTranslation';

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
  onValue,
}: {
  videoInfo: VideoInfo | null;
  cues: Cue[];
  onValue: (value: UseTranslationReturn) => void;
}) {
  const value = useTranslation(videoInfo, cues);
  onValue(value);
  return null;
}

describe('useTranslation message-port lifecycle', () => {
  let root: Root;
  let container: HTMLElement;
  let current: UseTranslationReturn | undefined;
  let ports: FakePort[];

  beforeEach(() => {
    const { document, window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('navigator', window.navigator);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    ports = [];
    vi.stubGlobal('chrome', {
      runtime: {
        connect: vi.fn(() => {
          const port = makePort();
          ports.push(port);
          return port;
        }),
        sendMessage: vi.fn(async () => null),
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

  async function render(videoInfo: VideoInfo | null) {
    await act(async () => {
      root.render(
        createElement(HookHarness, {
          videoInfo,
          cues: [cue],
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
    expect(portA.postMessage).toHaveBeenCalledWith({
      type: 'start',
      videoRef: { tid: 'youtube', vid: 'A' },
      cues: [cue],
      targetLang: 'zh-CN',
    });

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
});
