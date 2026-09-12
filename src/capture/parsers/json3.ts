import { normalizeCues, type Cue } from '@/core/transcript';

/**
 * YouTube's `timedtext?fmt=json3` payload.
 *
 * Two shapes matter: `dDurationMs` may be absent (auto-generated tracks near
 * the end of a video), in which case the next event's start is the only
 * available end boundary; and `segs` entries may carry `utf8: "\n"` fillers
 * that must be joined, not treated as separate cues.
 */
interface Json3Event {
  tStartMs?: number;
  dDurationMs?: number;
  segs?: Array<{ utf8?: string }>;
}

export function parseJson3(input: string): Cue[] {
  const data = JSON.parse(input) as { events?: Json3Event[] };
  const events = data.events ?? [];
  const raw: Array<Omit<Cue, 'idx'>> = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i]!;
    if (ev.tStartMs == null || !ev.segs) continue;
    const content = ev.segs
      .map((s) => s.utf8 ?? '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!content) continue;

    const fromMs = ev.tStartMs;
    // A zero duration is not an end time. Auto-generated tracks emit
    // zero-length segment boundaries, and treating one as explicit made the
    // cue end where it began, so `normalizeCues` discarded the line entirely.
    const explicitEnd =
      ev.dDurationMs != null && ev.dDurationMs > 0 ? fromMs + ev.dDurationMs : undefined;
    const nextStart = events[i + 1]?.tStartMs;
    const toMs = explicitEnd ?? nextStart ?? fromMs + 3000;
    raw.push({ fromMs, toMs, content });
  }
  return normalizeCues(raw);
}
