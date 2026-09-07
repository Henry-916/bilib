import { cuesToText, estimateTokens, formatTimestamp, type Transcript } from '@/core/transcript';

/**
 * Above this, the transcript stops being inlined and the model retrieves it
 * through tools instead. Chosen to stay comfortably inside a 32k-context
 * gateway once the reply and tool traffic are accounted for.
 */
export const INLINE_TOKEN_BUDGET = 12_000;

export interface PromptContext {
  title: string;
  url: string;
  durationMs: number;
  transcript: Transcript | null;
}

export function shouldInline(transcript: Transcript | null): boolean {
  if (!transcript) return false;
  return estimateTokens(cuesToText(transcript.cues)) <= INLINE_TOKEN_BUDGET;
}

export function buildSystemPrompt(ctx: PromptContext): string {
  const header = [
    'You are an assistant embedded in a browser extension, helping the user with the video they are watching.',
    '',
    `Video: ${ctx.title}`,
    `URL: ${ctx.url}`,
    `Duration: ${formatTimestamp(ctx.durationMs)}`,
  ].join('\n');

  const rules = [
    '',
    'Guidelines:',
    '- Answer from the transcript. If it does not cover something, say so rather than guessing.',
    '- Cite moments as bare timestamps in square brackets, e.g. [12:34]. The UI turns those into buttons that jump the player, so use the exact [mm:ss] or [hh:mm:ss] form and nothing else inside the brackets.',
    '- Match the language the user writes in.',
    '- Be concise. Prefer a short answer with two or three timestamps over an exhaustive one.',
  ].join('\n');

  if (!ctx.transcript) {
    return `${header}\n\nNo transcript could be loaded for this video. Tell the user that, and answer only what you can from the title and their own messages.${rules}`;
  }

  if (shouldInline(ctx.transcript)) {
    return [
      header,
      '',
      'Full transcript (timestamped):',
      cuesToText(ctx.transcript.cues),
      rules,
    ].join('\n');
  }

  return [
    header,
    `Transcript: ${ctx.transcript.cues.length} lines — too long to include here.`,
    'Use search_transcript to locate topics and get_transcript to read a time range. Look things up before answering; do not rely on the title alone.',
    rules,
  ].join('\n');
}

/** Map step: ask for the key points of one window. */
export function buildChapterMapPrompt(windowText: string): string {
  return [
    'Below is one section of a video transcript, with timestamps.',
    'List its distinct topics. For each, give the timestamp where it starts and a short title (at most 8 words).',
    'Reply as one topic per line, in the form: [mm:ss] Title',
    'No preamble, no numbering, no extra commentary.',
    '',
    windowText,
  ].join('\n');
}

/** Reduce step: merge per-window topics into a chapter list. */
export function buildChapterReducePrompt(mapped: string, language: string): string {
  return [
    'Below are topics extracted from consecutive sections of one video.',
    'Merge them into a clean chapter list for the whole video:',
    '- Drop duplicates and near-duplicates.',
    '- Keep chapters in chronological order.',
    '- Aim for 5 to 12 chapters total; merge trivial adjacent ones.',
    `- Write the titles in ${language}.`,
    '',
    'Reply with one chapter per line, in the form: [mm:ss] Title',
    'Then, after a blank line, write a 2-3 sentence summary of the whole video.',
    '',
    mapped,
  ].join('\n');
}

/** Parses the `[mm:ss] Title` lines the two prompts above ask for. */
export function parseChapterLines(text: string): Array<{ ms: number; title: string }> {
  const out: Array<{ ms: number; title: string }> = [];
  for (const line of text.split('\n')) {
    const m = /^\s*\[((?:\d+:)?\d{1,2}:\d{2})\]\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const parts = m[1]!.split(':').map(Number);
    const ms =
      parts.length === 3
        ? ((parts[0]! * 60 + parts[1]!) * 60 + parts[2]!) * 1000
        : (parts[0]! * 60 + parts[1]!) * 1000;
    out.push({ ms, title: m[2]! });
  }
  return out;
}
