import { cuesToText, estimateTokens, formatTimestamp, type Transcript } from '@/core/transcript';

/**
 * Above this, the transcript stops being inlined and the model retrieves it
 * through tools instead. Chosen to stay comfortably inside a 32k-context
 * gateway once the reply and tool traffic are accounted for.
 */
export const INLINE_TOKEN_BUDGET = 12_000;

/** Context for a turn anchored to the video open in the active tab. */
export interface VideoPromptContext {
  /**
   * Optional so pre-migration callers keep compiling: a context without a
   * discriminator is treated as video mode, exactly as before.
   */
  kind?: 'video';
  title: string;
  url: string;
  durationMs: number;
  transcript: Transcript | null;
  /**
   * True when the conversation also authorizes knowledge projects alongside
   * the active video. Non-sensitive: a bare flag, never project names or ids.
   * Omitted or false keeps the prompt text byte-identical for current callers.
   */
  hasKnowledgeScope?: boolean;
}

/**
 * Context for a project-only execution with no active video. The caller
 * resolves whether the conversation has authorized knowledge projects; this
 * module never derives scope and never carries project ids into the prompt.
 */
export interface ProjectPromptContext {
  kind: 'project';
  /** True when the conversation grants at least one authorized knowledge project. */
  hasKnowledgeScope: boolean;
}

export type PromptContext = VideoPromptContext | ProjectPromptContext;

export function shouldInline(transcript: Transcript | null): boolean {
  if (!transcript) return false;
  return estimateTokens(cuesToText(transcript.cues)) <= INLINE_TOKEN_BUDGET;
}

/**
 * Appended to the video guidelines only when the conversation also has
 * authorized knowledge projects. Scope is resolved by the caller from durable
 * state; the model is told ids are never its argument to make.
 */
const VIDEO_KNOWLEDGE_GUIDE = [
  '- Besides this video, you may use the advertised project knowledge tools: search_knowledge to find chunks in the knowledge projects authorized for this conversation, and get_knowledge_chunk to read one in full.',
  '- Reach for them on cross-video questions this video does not answer. Keep the two evidence kinds distinct: [mm:ss] timestamps cite the current video, while knowledge hits are saved material from the authorized projects, not something this video said.',
  '- When citing project knowledge, write [[cite:<chunk_id>]] at the end of the sentence it supports, using the raw chunk_id returned by search_knowledge or get_knowledge_chunk. Do not use any other format, invent ids, or write titles or timestamps inside the cite brackets.',
  '- Project scope is enforced by the system; never pass, guess, or ask for project ids in tool arguments.',
  '- Do not claim knowledge beyond this video transcript and the authorized projects.',
];

export function buildSystemPrompt(ctx: PromptContext): string {
  if (ctx.kind === 'project') return buildProjectSystemPrompt(ctx);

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
    ...(ctx.hasKnowledgeScope ? VIDEO_KNOWLEDGE_GUIDE : []),
  ].join('\n');

  if (!ctx.transcript) {
    // With an authorized project scope, "title and messages only" would
    // contradict the tool guidance appended below, so name the third source.
    const note = ctx.hasKnowledgeScope
      ? 'No transcript could be loaded for this video. Tell the user that, and answer from the title, their own messages, and the authorized project knowledge tools.'
      : 'No transcript could be loaded for this video. Tell the user that, and answer only what you can from the title and their own messages.';
    return `${header}\n\n${note}${rules}`;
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

/**
 * System prompt for a project-only execution: no active video exists, so
 * nothing here may claim or imply one. Tool guidance follows the resolved
 * conversation scope — project ids are never taken from the model.
 */
export function buildProjectSystemPrompt(ctx: ProjectPromptContext): string {
  const header = [
    ctx.hasKnowledgeScope
      ? 'You are an assistant embedded in a browser extension, answering inside a project knowledge conversation.'
      : 'You are an assistant embedded in a browser extension, in a free-standing conversation that belongs to no project.',
    '',
    'There is no active video in this conversation. Never claim, summarize, or answer as if a current video existed, and do not invent a title, URL, or duration.',
  ].join('\n');

  const rules = ctx.hasKnowledgeScope
    ? [
        '',
        'Guidelines:',
        '- Answer from this conversation plus the knowledge projects the user authorized for it. Use search_knowledge to locate relevant chunks and get_knowledge_chunk to read one in full.',
        '- Those tools are already scoped by the system to the authorized projects. Never pass, guess, or ask for project ids in tool arguments; the model cannot widen or change the scope that way.',
        '- When citing project knowledge, write [[cite:<chunk_id>]] at the end of the sentence it supports, using the raw chunk_id returned by search_knowledge or get_knowledge_chunk. Do not use any other format, invent ids, or write titles or timestamps inside the cite brackets.',
        '- Do not claim knowledge beyond the conversation and those authorized projects. If they do not cover something, say so rather than guessing.',
        '- Match the language the user writes in.',
        '- Be concise.',
      ].join('\n')
    : [
        '',
        'Guidelines:',
        '- No knowledge projects are authorized for this conversation, so no project tools are available. Answer as a general assistant, from your own knowledge and what the user provides in their messages.',
        '- You cannot see the user\'s saved videos or projects here. If they ask about them, say this conversation is not in a project and suggest asking from inside one.',
        '- If you are unsure of something, say so rather than guessing.',
        '- Match the language the user writes in.',
        '- Be concise.',
      ].join('\n');

  return `${header}\n${rules}`;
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
