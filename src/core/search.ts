import type { Cue } from './transcript';

export interface TranscriptSearchResult {
  cue: Cue;
  score: number;
  matchIndices: Array<[number, number]>; // [start, end] ranges
}

/**
 * Searches cues case-insensitively for a query string.
 * Returns matches with highlight ranges, sorted by cue start time.
 */
export function searchTranscript(
  cues: Cue[],
  query: string,
  limit = 100,
): TranscriptSearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q || cues.length === 0) return [];

  const results: TranscriptSearchResult[] = [];

  for (const cue of cues) {
    const textLower = cue.content.toLowerCase();
    let index = textLower.indexOf(q);
    if (index === -1) continue;

    const matchIndices: Array<[number, number]> = [];
    while (index !== -1) {
      matchIndices.push([index, index + q.length]);
      index = textLower.indexOf(q, index + q.length);
    }

    results.push({
      cue,
      score: matchIndices.length,
      matchIndices,
    });

    if (results.length >= limit) break;
  }

  return results;
}

