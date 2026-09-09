import {
  cuesInRange,
  cuesToText,
  formatTimestamp,
  parseTimestamp,
  type Transcript,
} from '@/core/transcript';
import { sendToTab } from '@/core/messaging';
import { searchKnowledgeChunks, getKnowledgeChunk } from '@/core/repositories/knowledge';
import type { ToolSchema } from './openai-compat';

/**
 * Tool surface for the agent.
 *
 * The design goal is that the model never needs the whole transcript in
 * context: it locates what it needs with `search_transcript`, then pulls only
 * the surrounding window. That keeps long videos affordable without relying on
 * any particular gateway's prompt-caching behaviour.
 */

export interface ToolContext {
  tabId: number;
  transcript: Transcript | null;
  title: string;
  durationMs: number;
  url: string;
  currentMs: number;
}

export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'get_video_info',
      description:
        'Get the current video title, URL, total duration, playback position, and whether a transcript is available.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_transcript',
      description:
        'Find where something is said in the video. Returns matching lines with their timestamps. Use this first to locate a topic, then get_transcript to read around it.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words or phrase to look for.' },
          limit: { type: 'integer', description: 'Maximum matches to return (default 8).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_transcript',
      description:
        'Read the transcript between two timestamps. Timestamps are "mm:ss" or "hh:mm:ss". Keep windows under ~10 minutes.',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: 'Start timestamp, e.g. "12:30".' },
          to: { type: 'string', description: 'End timestamp, e.g. "18:00".' },
        },
        required: ['from', 'to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'seek_video',
      description: 'Jump the video player to a timestamp ("mm:ss" or "hh:mm:ss").',
      parameters: {
        type: 'object',
        properties: { to: { type: 'string', description: 'Timestamp to jump to.' } },
        required: ['to'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        'Search across all saved video transcripts in the user personal knowledge base. Returns relevant chunks with video title, timestamps and text. Use this for cross-video questions or questions not answered by the current video.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords or concept to search for across videos.' },
          limit: { type: 'integer', description: 'Maximum chunks to return (default 5).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_knowledge_chunk',
      description: 'Get the full content of a specific knowledge chunk by its chunk ID.',
      parameters: {
        type: 'object',
        properties: {
          chunk_id: { type: 'string', description: 'The unique ID of the chunk.' },
        },
        required: ['chunk_id'],
        additionalProperties: false,
      },
    },
  },
];

export async function runTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<string> {
  let args: Record<string, unknown>;
  try {
    // Never string-match the raw arguments — providers differ in how they
    // escape unicode and slashes.
    args = rawArgs.trim() === '' ? {} : (JSON.parse(rawArgs) as Record<string, unknown>);
  } catch {
    return `Error: could not parse arguments for ${name}.`;
  }

  switch (name) {
    case 'get_video_info':
      return JSON.stringify({
        title: ctx.title,
        url: ctx.url,
        duration: formatTimestamp(ctx.durationMs),
        current_position: formatTimestamp(ctx.currentMs),
        transcript_available: ctx.transcript != null,
        transcript_lines: ctx.transcript?.cues.length ?? 0,
      });

    case 'search_transcript': {
      if (!ctx.transcript) return 'Error: no transcript is loaded for this video.';
      const query = String(args['query'] ?? '').trim();
      if (!query) return 'Error: query is required.';
      // A negative limit used to survive as-is and turn `slice(0, limit)`
      // into "drop the last N matches" — the opposite of what was asked.
      // Anything not a positive integer falls back to the default.
      const asked = Math.floor(Number(args['limit']));
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 30) : 8;

      const needle = query.toLowerCase();
      const hits = ctx.transcript.cues
        .filter((c) => c.content.toLowerCase().includes(needle))
        .slice(0, limit)
        .map((c) => ({ at: formatTimestamp(c.fromMs), text: c.content }));

      if (hits.length === 0) {
        return `No lines matched "${query}". Try a shorter or more general phrase.`;
      }
      return JSON.stringify(hits);
    }

    case 'get_transcript': {
      if (!ctx.transcript) return 'Error: no transcript is loaded for this video.';
      const from = parseTimestamp(String(args['from'] ?? ''));
      const to = parseTimestamp(String(args['to'] ?? ''));
      if (from == null || to == null) {
        return 'Error: from and to must look like "mm:ss" or "hh:mm:ss".';
      }
      // Models do occasionally hand these over backwards. Reading the range
      // they clearly meant beats an empty answer they cannot diagnose.
      const [start, end] = from <= to ? [from, to] : [to, from];
      const cues = cuesInRange(ctx.transcript.cues, start, end);
      if (cues.length === 0) {
        return `No transcript lines between ${formatTimestamp(start)} and ${formatTimestamp(end)}.`;
      }

      const text = cuesToText(cues);
      // Guard the context window: a model asking for a huge range gets a
      // truncated answer plus an explicit nudge, not a silently clipped one.
      const LIMIT = 12_000;
      return text.length > LIMIT
        ? `${text.slice(0, LIMIT)}\n\n[truncated — request a narrower time range]`
        : text;
    }

    case 'seek_video': {
      const ms = parseTimestamp(String(args['to'] ?? ''));
      if (ms == null) return 'Error: "to" must look like "mm:ss" or "hh:mm:ss".';
      await sendToTab(ctx.tabId, { type: 'CS_SEEK', ms });
      return `Jumped to ${formatTimestamp(ms)}.`;
    }

    case 'search_knowledge': {
      const query = String(args['query'] ?? '').trim();
      if (!query) return 'Error: query is required.';
      const asked = Math.floor(Number(args['limit']));
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 15) : 5;
      const hits = await searchKnowledgeChunks(query, limit);
      if (hits.length === 0) {
        return `No knowledge base chunks matched "${query}".`;
      }
      return JSON.stringify(
        hits.map((h) => ({
          chunk_id: h.id,
          video_title: h.videoTitle,
          time_range: `${formatTimestamp(h.fromMs)} - ${formatTimestamp(h.toMs)}`,
          content: h.content,
        })),
      );
    }

    case 'get_knowledge_chunk': {
      const chunkId = String(args['chunk_id'] ?? '').trim();
      if (!chunkId) return 'Error: chunk_id is required.';
      const chunk = await getKnowledgeChunk(chunkId);
      if (!chunk) return `Error: chunk "${chunkId}" not found.`;
      return JSON.stringify({
        chunk_id: chunk.id,
        video_title: chunk.videoTitle,
        time_range: `${formatTimestamp(chunk.fromMs)} - ${formatTimestamp(chunk.toMs)}`,
        content: chunk.content,
      });
    }

    default:
      return `Error: unknown tool ${name}.`;
  }
}
