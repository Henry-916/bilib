import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flashRow, pageTurnStyle, rippleFrom, useArrivals, useJustPromoted, usePageTurn } from './motion';

function PageTurnHarness({
  mode,
  onValue,
}: {
  mode: string;
  onValue: (value: { key: number; turning: boolean }) => void;
}) {
  onValue(usePageTurn(mode));
  return null;
}

function ArrivalsHarness({
  ids,
  ready,
  onValue,
}: {
  ids: string[];
  ready: boolean;
  onValue: (value: ReadonlySet<string>) => void;
}) {
  onValue(useArrivals(ids, ready, 1000));
  return null;
}

function PromotedHarness({
  conversation,
  onValue,
}: {
  conversation: { id: string; draft?: boolean } | null;
  onValue: (value: boolean) => void;
}) {
  onValue(useJustPromoted(conversation, 1000));
  return null;
}

describe('motion helpers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('treats the first loaded list as the baseline and marks later ids as arrivals for a while', () => {
    let fresh: ReadonlySet<string> = new Set();
    let renderer!: ReactTestRenderer;
    const render = (ids: string[], ready: boolean) => {
      act(() => {
        const element = <ArrivalsHarness ids={ids} ready={ready} onValue={(v) => (fresh = v)} />;
        if (renderer) renderer.update(element);
        else renderer = create(element);
      });
    };

    render([], false);
    render(['a', 'b'], true);
    expect([...fresh]).toEqual([]);

    render(['c', 'a', 'b'], true);
    expect([...fresh]).toEqual(['c']);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect([...fresh]).toEqual([]);
  });

  it('reports a promotion only when the same conversation stops being a draft', () => {
    let on = false;
    let renderer!: ReactTestRenderer;
    const render = (conversation: { id: string; draft?: boolean } | null) => {
      act(() => {
        const element = <PromotedHarness conversation={conversation} onValue={(v) => (on = v)} />;
        if (renderer) renderer.update(element);
        else renderer = create(element);
      });
    };

    render({ id: 'c1', draft: true });
    expect(on).toBe(false);
    render({ id: 'c2' }); // switching conversations is not a promotion
    expect(on).toBe(false);
    render({ id: 'c3', draft: true });
    render({ id: 'c3' });
    expect(on).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(on).toBe(false);
  });

  it('turns the page only when the mode changes, and only for that moment', () => {
    let turn = { key: 0, turning: false };
    let renderer!: ReactTestRenderer;
    const render = (mode: string) => {
      act(() => {
        const element = <PageTurnHarness mode={mode} onValue={(v) => (turn = v)} />;
        if (renderer) renderer.update(element);
        else renderer = create(element);
      });
    };

    render('original');
    expect(turn).toEqual({ key: 0, turning: false });
    render('original');
    expect(turn).toEqual({ key: 0, turning: false });

    render('translation');
    expect(turn).toEqual({ key: 1, turning: true });
    act(() => {
      vi.advanceTimersByTime(900);
    });
    // Settled: the key stays (no remount), the animation class goes.
    expect(turn).toEqual({ key: 1, turning: false });

    render('bilingual');
    expect(turn).toEqual({ key: 2, turning: true });
  });

  it('staggers rows by distance from the reader, capped', () => {
    expect(pageTurnStyle(3)).toEqual({ '--turn-i': 3 });
    expect(pageTurnStyle(40)).toEqual({ '--turn-i': 12 });
    expect(pageTurnStyle(-1)).toEqual({ '--turn-i': 0 });
  });

  it('runs one-shot ripples and row flashes on real elements, skipping reduced motion and non-elements', () => {
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '1 2 3' }));
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
    const animate = vi.fn();
    const el = { animate } as unknown as HTMLElement;

    rippleFrom(el);
    flashRow(el);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(animate.mock.calls[0]![0])).toContain('rgb(1 2 3 / 0.5)');

    rippleFrom(undefined);
    rippleFrom({});
    expect(animate).toHaveBeenCalledTimes(2);

    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    rippleFrom(el);
    flashRow(el);
    expect(animate).toHaveBeenCalledTimes(2);
  });
});
