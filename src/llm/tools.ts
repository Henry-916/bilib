import {
  cuesInRange,
  cuesToText,
  formatTimestamp,
  parseTimestamp,
  type Tid,
  type Transcript,
} from '@/core/transcript';
import { sendToTab } from '@/core/messaging';
import { searchKnowledge, getKnowledgeChunkWithReferenceInScope } from '@/core/repositories/knowledge';
import type { MessageReference } from '@/core/references';
import type { KnowledgeSearchFn } from '@/core/retrieval/knowledge-search';
import type { ToolSchema } from './openai-compat';

/**
 * Tool surface for the agent.
 *
 * The design goal is that the model never needs the whole transcript in
 * context: it locates what it needs with `search_transcript`, then pulls only
 * the surrounding window. That keeps long videos affordable without relying on
 * any particular gateway's prompt-caching behaviour.
 *
 * Scope model (P4-1): the tool context optionally carries an active video and
 * a set of authorized project ids. Video tools only work when an active video
 * is present; knowledge tools are authorized strictly against the context's
 * projectIds. The model never supplies scope — project ids are not in any
 * schema and raw args carrying them are ignored — and the legacy unscoped
 * repository entry points are not reachable from this module at all.
 */

/** The video the conversation is anchored to; mirrors the resolver's activeVideo shape. */
export interface ActiveVideoContext {
  tabId: number;
  title: string;
  url: string;
  durationMs: number;
  currentMs: number;
  transcript: Transcript | null;
  /**
   * Optional video identity from the turn snapshot. Never trusted for scope
   * or read from model args; `seek_video` forwards it to the content script
   * as the identity the page is re-checked against before the playhead moves.
   */
  tid?: Tid;
  vid?: string;
}

/**
 * Structurally compatible with the resolver's `AgentExecutionContext`
 * (`{conversationId?, projectIds, activeVideo?}`). The resolver lane owns the
 * canonical type; this module only consumes the fields it needs.
 */
export interface ToolContext {
  /** Present → video tools are advertised and executable; absent → safely rejected. */
  activeVideo?: ActiveVideoContext | null;
  /** Projects the conversation may read; empty/absent → knowledge is not authorized. */
  projectIds?: string[];
  /** Accepted for AgentExecutionContext compatibility; unused by tool execution. */
  conversationId?: string;
  /**
   * Retrieval behind `search_knowledge`, chosen by the worker from settings
   * (Hybrid). Absent means the production lexical `searchKnowledge`. It only
   * ever receives the trusted `projectIds` above, and the tool output and
   * references it produces keep the exact lexical shape.
   */
  knowledgeSearch?: KnowledgeSearchFn;

  /**
   * @deprecated Flat single-video fields kept only so pre-migration callers
   * still resolve an active video. Prefer `activeVideo`. Slated for removal
   * once the background lane migrates.
   */
  tabId?: number;
  /** @deprecated see `tabId`. */
  transcript?: Transcript | null;
  /** @deprecated see `tabId`. */
  title?: string;
  /** @deprecated see `tabId`. */
  durationMs?: number;
  /** @deprecated see `tabId`. */
  url?: string;
  /** @deprecated see `tabId`. */
  currentMs?: number;
}

const NO_VIDEO_ERROR = 'Error: no active video is available for this conversation.';
const NO_KNOWLEDGE_SCOPE_ERROR =
  'Error: no knowledge base projects are authorized for this conversation.';

function resolveActiveVideo(ctx: ToolContext): ActiveVideoContext | null {
  if (ctx.activeVideo) return ctx.activeVideo;
  // Deprecated compatibility path: a fully populated flat context from
  // pre-migration callers is treated as the active video. A partial flat
  // context is not — video execution requires every field it reads.
  if (
    ctx.tabId !== undefined &&
    ctx.transcript !== undefined &&
    ctx.title !== undefined &&
    ctx.durationMs !== undefined &&
    ctx.url !== undefined &&
    ctx.currentMs !== undefined
  ) {
    return {
      tabId: ctx.tabId,
      transcript: ctx.transcript,
      title: ctx.title,
      durationMs: ctx.durationMs,
      url: ctx.url,
      currentMs: ctx.currentMs,
    };
  }
  return null;
}

function resolveProjectIds(ctx: ToolContext): string[] {
  return Array.isArray(ctx.projectIds) ? ctx.projectIds : [];
}

export const VIDEO_TOOL_SCHEMAS: ToolSchema[] = [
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
];

export const KNOWLEDGE_TOOL_SCHEMAS: ToolSchema[] = [
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        'Search saved video transcripts within the knowledge projects authorized for this conversation. Returns relevant chunks with video title, timestamps and text. Use this for cross-video questions that the current video does not answer.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Keywords or concept to search for.' },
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
      description:
        'Get the full content of a knowledge chunk by its chunk ID. Only chunks inside the authorized projects are readable.',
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

/**
 * Dynamic built-in schema surface for one execution context: video schemas
 * only with an active video, knowledge schemas only with a non-empty project
 * scope. Nothing here ever exposes scope identifiers as model parameters.
 */
export function selectToolSchemas(ctx: ToolContext): ToolSchema[] {
  const schemas: ToolSchema[] = [];
  if (resolveActiveVideo(ctx)) schemas.push(...VIDEO_TOOL_SCHEMAS);
  if (resolveProjectIds(ctx).length > 0) schemas.push(...KNOWLEDGE_TOOL_SCHEMAS);
  return schemas;
}

/**
 * Internal structured built-in tool result for the agent runtime: the exact
 * model-facing text plus any trusted `MessageReference`s collected from the
 * repository. References are never accepted from model args or tool output
 * text, and `output` itself must never embed them — the citation flow keeps
 * them on the structured channel only.
 */
export interface BuiltInToolResult {
  output: string;
  references: MessageReference[];
}

/**
 * Behavior-compatible string wrapper for existing direct callers: returns only
 * the model-facing output, dropping the internal structured references.
 */
export async function runTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<string> {
  const result = await runToolWithReferences(name, rawArgs, ctx);
  return result.output;
}

export async function runToolWithReferences(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
): Promise<BuiltInToolResult> {
  let args: Record<string, unknown>;
  try {
    // Never string-match the raw arguments — providers differ in how they
    // escape unicode and slashes.
    args = rawArgs.trim() === '' ? {} : (JSON.parse(rawArgs) as Record<string, unknown>);
  } catch {
    return { output: `Error: could not parse arguments for ${name}.`, references: [] };
  }

  // `args` is model-controlled. Only the fields read below ever matter; any
  // extra key (projectIds included) has no authorization effect because scope
  // is taken exclusively from the trusted execution context.
  switch (name) {
    case 'get_video_info': {
      const video = resolveActiveVideo(ctx);
      if (!video) return { output: NO_VIDEO_ERROR, references: [] };
      return {
        output: JSON.stringify({
          title: video.title,
          url: video.url,
          duration: formatTimestamp(video.durationMs),
          current_position: formatTimestamp(video.currentMs),
          transcript_available: video.transcript != null,
          transcript_lines: video.transcript?.cues.length ?? 0,
        }),
        references: [],
      };
    }

    case 'search_transcript': {
      const video = resolveActiveVideo(ctx);
      if (!video) return { output: NO_VIDEO_ERROR, references: [] };
      if (!video.transcript) return { output: 'Error: no transcript is loaded for this video.', references: [] };
      const query = String(args['query'] ?? '').trim();
      if (!query) return { output: 'Error: query is required.', references: [] };
      // A negative limit used to survive as-is and turn `slice(0, limit)`
      // into "drop the last N matches" — the opposite of what was asked.
      // Anything not a positive integer falls back to the default.
      const asked = Math.floor(Number(args['limit']));
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 30) : 8;

      const needle = query.toLowerCase();
      const hits = video.transcript.cues
        .filter((c) => c.content.toLowerCase().includes(needle))
        .slice(0, limit)
        .map((c) => ({ at: formatTimestamp(c.fromMs), text: c.content }));

      if (hits.length === 0) {
        return {
          output: `No lines matched "${query}". Try a shorter or more general phrase.`,
          references: [],
        };
      }
      return { output: JSON.stringify(hits), references: [] };
    }

    case 'get_transcript': {
      const video = resolveActiveVideo(ctx);
      if (!video) return { output: NO_VIDEO_ERROR, references: [] };
      if (!video.transcript) return { output: 'Error: no transcript is loaded for this video.', references: [] };
      const from = parseTimestamp(String(args['from'] ?? ''));
      const to = parseTimestamp(String(args['to'] ?? ''));
      if (from == null || to == null) {
        return { output: 'Error: from and to must look like "mm:ss" or "hh:mm:ss".', references: [] };
      }
      // Models do occasionally hand these over backwards. Reading the range
      // they clearly meant beats an empty answer they cannot diagnose.
      const [start, end] = from <= to ? [from, to] : [to, from];
      const cues = cuesInRange(video.transcript.cues, start, end);
      if (cues.length === 0) {
        return {
          output: `No transcript lines between ${formatTimestamp(start)} and ${formatTimestamp(end)}.`,
          references: [],
        };
      }

      const text = cuesToText(cues);
      // Guard the context window: a model asking for a huge range gets a
      // truncated answer plus an explicit nudge, not a silently clipped one.
      const LIMIT = 12_000;
      return {
        output: text.length > LIMIT
          ? `${text.slice(0, LIMIT)}\n\n[truncated — request a narrower time range]`
          : text,
        references: [],
      };
    }

    case 'seek_video': {
      const video = resolveActiveVideo(ctx);
      if (!video) return { output: NO_VIDEO_ERROR, references: [] };
      const ms = parseTimestamp(String(args['to'] ?? ''));
      if (ms == null) return { output: 'Error: "to" must look like "mm:ss" or "hh:mm:ss".', references: [] };
      // The identity guard is built exclusively from the trusted snapshot —
      // model-supplied tid/vid keys in `args` are read by nobody. A context
      // without a recorded identity (the deprecated flat shape) cannot say
      // *which* video it meant, so it gets an actionable refusal instead of a
      // jump that would land on whatever the tab shows now.
      if (!video.tid || !video.vid) {
        return {
          output:
            'Error: this conversation has no recorded video identity (tid/vid), so the jump was ' +
            'refused rather than risk scrubbing a different video. Ask the user to send a fresh ' +
            'message while the intended video tab is open.',
          references: [],
        };
      }
      const seeked = await sendToTab(video.tabId, {
        type: 'CS_SEEK',
        ms,
        expect: { tid: video.tid, vid: video.vid },
      });
      if (!seeked.ok) {
        return {
          output: seeked.error === 'identity-mismatch'
            ? 'Error: the video on the tab changed after this turn started, so the jump was refused. Do not retry; answer without scrubbing or wait for a new turn.'
            : 'Error: no playable video was found on the tab, so nothing was seeked.',
          references: [],
        };
      }
      return { output: `Jumped to ${formatTimestamp(ms)}.`, references: [] };
    }

    case 'search_knowledge': {
      const query = String(args['query'] ?? '').trim();
      if (!query) return { output: 'Error: query is required.', references: [] };
      const projectIds = resolveProjectIds(ctx);
      if (projectIds.length === 0) return { output: NO_KNOWLEDGE_SCOPE_ERROR, references: [] };
      const asked = Math.floor(Number(args['limit']));
      const limit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 15) : 5;
      const hits = await (ctx.knowledgeSearch ?? searchKnowledge)(query, { projectIds }, limit);
      if (hits.length === 0) {
        return { output: `No knowledge base chunks matched "${query}".`, references: [] };
      }
      return {
        // Model-facing payload stays exactly the chunk fields it always was;
        // no project ids or reference/provenance data may leak into it.
        output: JSON.stringify(
          hits.map((h) => ({
            chunk_id: h.chunk.id,
            video_title: h.chunk.videoTitle,
            time_range: `${formatTimestamp(h.chunk.fromMs)} - ${formatTimestamp(h.chunk.toMs)}`,
            content: h.chunk.content,
          })),
        ),
        // Trusted repository references in repository result order, shallow-
        // copied so callers cannot mutate the hits' own reference objects.
        references: hits.map((h) => ({ ...h.reference })),
      };
    }

    case 'get_knowledge_chunk': {
      const chunkId = String(args['chunk_id'] ?? '').trim();
      if (!chunkId) return { output: 'Error: chunk_id is required.', references: [] };
      const projectIds = resolveProjectIds(ctx);
      if (projectIds.length === 0) return { output: NO_KNOWLEDGE_SCOPE_ERROR, references: [] };
      // Missing and out-of-scope chunk ids resolve to the same null, so a
      // guessed id from another project leaks nothing. The reference comes
      // from the repository's scoped validation, never synthesized here.
      const found = await getKnowledgeChunkWithReferenceInScope(chunkId, { projectIds });
      if (!found) return { output: `Error: chunk "${chunkId}" not found.`, references: [] };
      return {
        output: JSON.stringify({
          chunk_id: found.chunk.id,
          video_title: found.chunk.videoTitle,
          time_range: `${formatTimestamp(found.chunk.fromMs)} - ${formatTimestamp(found.chunk.toMs)}`,
          content: found.chunk.content,
        }),
        references: [{ ...found.reference }],
      };
    }

    default:
      return { output: `Error: unknown tool ${name}.`, references: [] };
  }
}
