import { TOOL_PREVIEW_CHARS, type ChatPortEvent, type Provider } from '@/core/messaging';
import { windowCues, cuesToText, type Transcript } from '@/core/transcript';
import { streamChat, type ChatMessage, type ToolCall, type ToolSchema } from './openai-compat';
import {
  buildChapterMapPrompt,
  buildChapterReducePrompt,
  buildSystemPrompt,
  type PromptContext,
} from './prompts';
import { TOOL_SCHEMAS, runTool, type ToolContext } from './tools';

/** Stops a runaway loop from burning the user's credits on a stuck model. */
const MAX_TOOL_ROUNDS = 6;

/**
 * Everything MCP, behind an interface.
 *
 * The agent loop should not know how an MCP server is reached, and keeping the
 * dependency this way round means the loop stays testable without one.
 */
export interface McpBridge {
  /** Schemas to offer alongside the built-in tools. */
  schemas: ToolSchema[];
  owns: (name: string) => boolean;
  /** True when this call has to be shown to the user first. */
  needsConfirm: (name: string) => boolean;
  describe: (name: string) => { display: string; write: boolean };
  call: (name: string, args: string) => Promise<string>;
}

export interface AgentDeps {
  provider: Provider;
  prompt: PromptContext;
  tools: ToolContext;
  emit: (event: ChatPortEvent) => void;
  signal: AbortSignal;
  mcp?: McpBridge;
  /** Asks the user about one call. Resolving false means they said no. */
  confirm?: (call: {
    id: string;
    name: string;
    display: string;
    args: string;
    write: boolean;
  }) => Promise<boolean>;
}

/**
 * One user turn: stream a reply, execute any tool calls, repeat until the
 * model stops asking for tools. `history` is mutated in place so the caller
 * keeps the full conversation including tool traffic.
 */
export async function runTurn(
  history: ChatMessage[],
  userText: string,
  deps: AgentDeps,
): Promise<void> {
  const { provider, prompt, tools, emit, signal, mcp } = deps;
  const schemas = mcp ? [...TOOL_SCHEMAS, ...mcp.schemas] : TOOL_SCHEMAS;

  history.push({ role: 'user', content: userText });

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(prompt) },
      ...history,
    ];

    const completion = await streamChat(provider, messages, schemas, {
      onDelta: (text) => emit({ type: 'delta', text }),
      onReasoning: (text) => emit({ type: 'reasoning', text }),
      signal,
    });

    history.push({
      role: 'assistant',
      content: completion.content || null,
      ...(completion.toolCalls.length > 0 ? { tool_calls: completion.toolCalls } : {}),
    });

    if (completion.toolCalls.length === 0) {
      emit({ type: 'done' });
      return;
    }

    // Run them in parallel and append every result in order — a dropped
    // tool_result leaves the conversation in a state most gateways reject.
    const results = await Promise.all(
      completion.toolCalls.map(async (call) => {
        emit({
          type: 'tool-start',
          id: call.id,
          name: call.function.name,
          args: call.function.arguments,
        });
        try {
          const output = await execute(call, deps);
          // Tools report their own failures as an `Error: ...` string so the
          // model can recover; surface that as a failed step rather than a
          // green tick the user has to read to distrust.
          const ok = !output.startsWith('Error:');
          emit({ type: 'tool-end', id: call.id, ok, preview: preview(output) });
          return { call, output };
        } catch (error) {
          const output = `Error: ${(error as Error).message}`;
          emit({ type: 'tool-end', id: call.id, ok: false, preview: output });
          return { call, output };
        }
      }),
    );

    for (const { call, output } of results) {
      history.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: output,
      });
    }
  }

  emit({
    type: 'error',
    message: `Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls without a final answer.`,
  });
}

/** Window size for the map step — long enough to hold a topic, short enough
 * that a slow gateway still returns each one promptly. */
const CHAPTER_WINDOW_MS = 8 * 60 * 1000;

/** How many map calls to have in flight at once. */
const MAP_CONCURRENCY = 3;

export interface ChapterResult {
  raw: string;
}

/**
 * Map-reduce over the transcript to produce chapters plus a summary.
 * Separate from the chat loop: it is a one-shot command, and running it as a
 * chat turn would bury the transcript windows in the conversation history.
 */
export async function summarize(
  transcript: Transcript,
  deps: Omit<AgentDeps, 'tools' | 'prompt'> & { language: string },
): Promise<ChapterResult> {
  const { provider, emit, signal, language } = deps;
  const windows = windowCues(transcript.cues, CHAPTER_WINDOW_MS);

  const mapped: string[] = new Array(windows.length).fill('');
  let next = 0;
  let finished = 0;

  emit({ type: 'progress', done: 0, total: windows.length });

  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= windows.length) return;
      if (signal.aborted) return;

      const completion = await streamChat(
        provider,
        [{ role: 'user', content: buildChapterMapPrompt(cuesToText(windows[i]!)) }],
        [],
        { signal },
      );
      mapped[i] = completion.content;
      emit({ type: 'progress', done: ++finished, total: windows.length });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(MAP_CONCURRENCY, windows.length) }, worker),
  );

  const completion = await streamChat(
    provider,
    [{ role: 'user', content: buildChapterReducePrompt(mapped.join('\n'), language) }],
    [],
    { onDelta: (text) => emit({ type: 'delta', text }), signal },
  );

  emit({ type: 'done' });
  return { raw: completion.content };
}

/**
 * Routes one call: built-in tools run directly, MCP tools may need a yes first.
 */
async function execute(call: ToolCall, deps: AgentDeps): Promise<string> {
  const { mcp, confirm, tools } = deps;
  const { name, arguments: args } = call.function;
  if (!mcp?.owns(name)) return runTool(name, args, tools);

  if (mcp.needsConfirm(name)) {
    // No way to ask means no consent, so the call does not happen.
    const approved = confirm
      ? await confirm({ id: call.id, name, args, ...mcp.describe(name) })
      : false;
    if (!approved) {
      // Say plainly that the *user* refused. Left to guess, the model treats it
      // as a transient fault and tries again with different arguments, and the
      // user has to refuse the same thing several times over.
      return (
        `Error: 用户拒绝了这次「${mcp.describe(name).display}」调用。` +
        '不要重试，也不要换个写法再来一次；把你打算做的事说给用户听，等他明确同意后再调用。'
      );
    }
  }

  return mcp.call(name, args);
}

function preview(output: string): string {
  return output.length > TOOL_PREVIEW_CHARS
    ? `${output.slice(0, TOOL_PREVIEW_CHARS)}…`
    : output;
}
