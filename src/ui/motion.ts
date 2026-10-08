import { useEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * Small, one-shot feedback animations run through the Web Animations API, so a
 * repeat click restarts them without remounting anything. They are skipped
 * where there is no real element (tests) or when reduced motion is preferred.
 */

export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
    );
  } catch {
    return false;
  }
}

function animatable(target: unknown): target is HTMLElement {
  return (
    typeof target === 'object' &&
    target !== null &&
    typeof (target as HTMLElement).animate === 'function' &&
    !prefersReducedMotion()
  );
}

/** The theme accent as "r g b", read from the element so light and dark both work. */
function accentRgb(el: HTMLElement): string {
  try {
    return getComputedStyle(el).getPropertyValue('--vsub-accent-rgb').trim() || '160 112 63';
  } catch {
    return '160 112 63';
  }
}

/** A copper ring that spreads from a clicked citation chip and fades. */
export function rippleFrom(target: unknown): void {
  if (!animatable(target)) return;
  const rgb = accentRgb(target);
  target.animate(
    [
      { boxShadow: `0 0 0 0 rgb(${rgb} / 0.5)` },
      { boxShadow: `0 0 0 9px rgb(${rgb} / 0)` },
    ],
    { duration: 650, easing: 'cubic-bezier(.2, .8, .2, 1)' },
  );
}

/** A transcript row lights up copper and fades back, marking where a jump landed. */
export function flashRow(target: unknown): void {
  if (!animatable(target)) return;
  const rgb = accentRgb(target);
  target.animate(
    [
      { backgroundColor: `rgb(${rgb} / 0.3)` },
      { backgroundColor: `rgb(${rgb} / 0.3)`, offset: 0.25 },
      { backgroundColor: `rgb(${rgb} / 0)` },
    ],
    { duration: 1400, easing: 'ease-out' },
  );
}

/**
 * Ids that appeared after the list first loaded, each held for `holdMs` so its
 * row can play an arrival animation. Nothing counts as an arrival until `ready`
 * — the first loaded list is the baseline, not a burst of new items.
 */
export function useArrivals(ids: readonly string[], ready: boolean, holdMs = 1800): ReadonlySet<string> {
  const seenRef = useRef<Set<string> | null>(null);
  const timersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const key = ids.join('\u0000');

  useEffect(() => {
    if (!ready) return;
    if (seenRef.current === null) {
      seenRef.current = new Set(ids);
      return;
    }
    const seen = seenRef.current;
    const arrivals = ids.filter((id) => !seen.has(id));
    for (const id of ids) seen.add(id);
    if (arrivals.length === 0) return;
    setFresh((previous) => new Set([...previous, ...arrivals]));
    timersRef.current.push(
      setTimeout(() => {
        setFresh((previous) => {
          const next = new Set(previous);
          for (const id of arrivals) next.delete(id);
          return next;
        });
      }, holdMs),
    );
  }, [key, ready, holdMs]);

  useEffect(
    () => () => {
      for (const timer of timersRef.current) clearTimeout(timer);
    },
    [],
  );

  return fresh;
}

/**
 * True for a moment after `conversation` stops being a draft — its first
 * answer landed and the worker named it — so its title can be revealed.
 */
export function useJustPromoted(
  conversation: { id: string; draft?: boolean } | null | undefined,
  holdMs = 1000,
): boolean {
  const previousRef = useRef<{ id: string; draft: boolean } | null>(null);
  const [on, setOn] = useState(false);
  const id = conversation?.id ?? null;
  const draft = conversation?.draft === true;

  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = id ? { id, draft } : null;
    if (id && previous && previous.id === id && previous.draft && !draft) {
      setOn(true);
      const timer = setTimeout(() => setOn(false), holdMs);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [id, draft, holdMs]);

  return on;
}

/**
 * Page turn for the transcript: each time `mode` changes (原文 / 译文 / 双语),
 * `key` bumps so the rows' text remounts and turns in like a page, and
 * `turning` stays on for `windowMs` so only this change animates — rows that
 * mount later (a search cleared, say) just appear. Detected during render, not
 * in an effect, so the new text never shows for a frame before it turns in —
 * and kept in a ref, not state: a state update mid-render re-runs the
 * component, which breaks hook order when `mode` comes from another hook.
 */
export function usePageTurn(mode: string, windowMs = 900): { key: number; turning: boolean } {
  const turnRef = useRef({ mode, key: 0, settled: true });
  if (turnRef.current.mode !== mode) {
    turnRef.current = { mode, key: turnRef.current.key + 1, settled: false };
  }
  const { key, settled } = turnRef.current;
  const [, rerender] = useState(0);

  useEffect(() => {
    if (key === 0) return undefined;
    const timer = setTimeout(() => {
      if (turnRef.current.key === key) turnRef.current = { ...turnRef.current, settled: true };
      rerender(key);
    }, windowMs);
    return () => clearTimeout(timer);
  }, [key, windowMs]);

  return { key, turning: !settled };
}

/** Per-row stagger for a page turn: rows nearest the reader's line turn first. */
export function pageTurnStyle(distance: number): CSSProperties {
  return { ['--turn-i' as string]: Math.min(Math.max(distance, 0), 12) } as CSSProperties;
}
