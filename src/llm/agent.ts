import { TOOL_PREVIEW_CHARS, type ChatAttachment, type ChatPortEvent, type Provider } from '@/core/messaging';
import type { MessageReference } from '@/core/references';
import { cuesToText, type Transcript, windowCues } from '@/core/transcript';
import {
  streamChat,
  type ChatMessage,
  type ChatMessageContentPart,
  type Completion,
  type ToolCall,
  type ToolSchema,
  LlmError,
  isValidJson,
} from './openai-compat';
import {
  buildChapterMapPrompt,
  buildChapterReducePrompt,
  buildSystemPrompt,
  type PromptContext,
} from './prompts';
import {
  runToolWithReferences,
  selectToolSchemas,
  type BuiltInToolResult,
  type ToolContext,
} from './tools';

/** Stops a runaway loop from burning the user's credits on a stuck model. */
const MAX_TOOL_ROUNDS = 6;

/**
 * Built-in knowledge tools whose successful results may carry trusted
 * references. Only these names are ever allowed to feed the collector, so a
 * non-knowledge built-in, an MCP tool, or a model-invented tool name cannot
 * report references even if their execution result somehow carries some.
 */
const TRUSTED_REFERENCE_TOOLS: ReadonlySet<string> = new Set([
  'search_knowledge',
  'get_knowledge_chunk',
]);

export interface McpBridge {
  schemas: ToolSchema[];
  owns: (name: string) => boolean;
  needsConfirm: (name: string) => boolean;
  describe: (name: string) => { display: string; write: boolean };
  call: (name: string, args: string, signal?: AbortSignal) => Promise<string>;
}

export interface AgentDeps {
  provider: Provider;
  prompt: PromptContext;
  tools: ToolContext;
  emit: (event: ChatPortEvent) => void;
  signal: AbortSignal;
  mcp?: McpBridge;
  schemas?: ToolSchema[];
  /** Asks the user about one call. Resolving false means they said no. */
  confirm?: (call: {
    id: string;
    name: string;
    display: string;
    args: string;
    write: boolean;
  }) => Promise<boolean>;
  /**
   * Receives trusted `MessageReference`s produced only by successful built-in
   * knowledge tool calls, reported once per such call, in provider tool-call
   * order, after all parallel calls in the round settle. References reach the
   * agent exclusively through `runToolWithReferences`' structured channel —
   * never from model text, tool arguments, or MCP output — and each report is
   * a fresh copy, so neither the collector nor a tool can mutate references
   * owned elsewhere. The same reference may be reported by several calls; the
   * receiver owns dedupe (e.g. by `id`).
   */
  onTrustedReferences?: (references: MessageReference[]) => void;
}

export type RunTurnResult = { status: 'complete' } | { status: 'failed' };

/**
 * Stream one user turn, execute tool calls, and repeat until the model gives a
 * final answer. The user message is appended exactly once, even for image
 * attachments; multimodal content is represented by one content-part array.
 */
export async function runTurn(
  history: ChatMessage[],
  userText: string,
  deps: AgentDeps,
  attachments?: ChatAttachment[],
): Promise<RunTurnResult> {
  const { provider, prompt, tools, emit, signal, mcp } = deps;
  // Built-in schemas are derived from the execution context: an undeclared
  // tool never reaches runTool, so scope gating happens at advertisement too.
  const builtinSchemas = selectToolSchemas(tools);
  const schemas = deps.schemas ?? (mcp ? [...builtinSchemas, ...mcp.schemas] : builtinSchemas);

  if (attachments && attachments.length > 0) {
    const parts: ChatMessageContentPart[] = [{ type: 'text', text: userText }];
    for (const attachment of attachments) {
      if (attachment.type === 'image') {
        parts.push({
          type: 'image_url',
          image_url: { url: attachment.dataUrl, detail: 'auto' },
        });
      }
    }
    history.push({ role: 'user', content: parts });
  } else {
    history.push({ role: 'user', content: userText });
  }

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const messages: ChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(prompt) },
      ...history,
    ];

    let completion: Completion;
    try {
      completion = await streamChat(provider, messages, schemas, {
        onDelta: (text) => emit({ type: 'delta', text }),
        onReasoning: (text) => emit({ type: 'reasoning', text }),
        signal,
      });
    } catch (error: unknown) {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw error;
      }
      emit({
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
      return { status: 'failed' };
    }

    if (!completion.termination.ok) {
      if (completion.content) {
        history.push({
          role: 'assistant',
          content: completion.content,
        });
      }
      emit({
        type: 'error',
        message: completion.termination.message || '模型响应未完整结束。',
      });
      return { status: 'failed' };
    }

    if (completion.termination.reason === 'tool_calls') {
      const allowedNames = new Set(schemas.map((s) => s.function.name));
      const hasNameless = completion.toolCalls.some(
        (call) => !call.function.name || call.function.name.trim() === '',
      );
      const hasInvalidArgs = completion.toolCalls.some(
        (call) => !isValidJson(call.function.arguments),
      );
      const hasUnknownName = completion.toolCalls.some(
        (call) => !allowedNames.has(call.function.name),
      );

      if (hasNameless || hasInvalidArgs || hasUnknownName) {
        let message = '工具调用验证失败，未执行工具调用。';
        if (hasNameless) message = '存在未命名或声明不完整的工具调用，未执行工具调用。';
        else if (hasInvalidArgs) message = '工具调用参数不完整或格式错误，未执行工具调用。';
        else if (hasUnknownName) {
          const unknownCall = completion.toolCalls.find((call) => !allowedNames.has(call.function.name));
          message = `模型尝试调用未声明的工具「${unknownCall?.function.name}」，未执行工具调用。`;
        }

        emit({
          type: 'error',
          message,
        });
        return { status: 'failed' };
      }

      history.push({
        role: 'assistant',
        content: completion.content || null,
        tool_calls: completion.toolCalls,
      });

      // Run calls in parallel, then append every result in provider order.
      const results = await Promise.all(
        completion.toolCalls.map(async (call) => {
          emit({
            type: 'tool-start',
            id: call.id,
            name: call.function.name,
            args: call.function.arguments,
          });

          try {
            const executed = await execute(call, deps);
            emit({
              type: 'tool-end',
              id: call.id,
              ok: !executed.output.startsWith('Error:'),
              preview: preview(executed.output),
            });
            return { call, ...executed };
          } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            const output = `Error: ${message}`;
            emit({ type: 'tool-end', id: call.id, ok: false, preview: output });
            return { call, output, references: [] as MessageReference[] };
          }
        }),
      );

      for (const { call, output, references } of results) {
        history.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
        });
        // Trusted references ride the structured channel only: the model gets
        // the output text above and can never add to, or alter, what is
        // reported here. Success is gated exactly like the tool-end event,
        // the tool name must be one of the built-in knowledge tools, and
        // every reported value is a copy so the collector cannot mutate
        // references owned by the tools or repositories behind them.
        if (
          deps.onTrustedReferences &&
          references.length > 0 &&
          TRUSTED_REFERENCE_TOOLS.has(call.function.name) &&
          !output.startsWith('Error:')
        ) {
          deps.onTrustedReferences(references.map((reference) => ({ ...reference })));
        }
      }
      continue;
    }

    history.push({
      role: 'assistant',
      content: completion.content || null,
    });
    emit({ type: 'done' });
    return { status: 'complete' };
  }

  emit({
    type: 'error',
    message: `Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls without a final answer.`,
  });
  return { status: 'failed' };
}

/** Window size for the map step. */
const CHAPTER_WINDOW_MS = 8 * 60 * 1000;
/** How many map calls to have in flight at once. */
const MAP_CONCURRENCY = 3;

export interface ChapterResult {
  raw: string;
}

/** Map-reduce over the transcript to produce chapters plus a summary. */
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

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= windows.length || signal.aborted) return;

      const completion = await streamChat(
        provider,
        [{ role: 'user', content: buildChapterMapPrompt(cuesToText(windows[index]!)) }],
        [],
        { signal },
      );
      if (!completion.termination.ok) {
        throw new LlmError(
          `章节分段分析未完整完成（${completion.termination.message || completion.termination.reason}），已终止摘要生成。`,
        );
      }
      mapped[index] = completion.content;
      emit({ type: 'progress', done: ++finished, total: windows.length });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(MAP_CONCURRENCY, windows.length) }, () => worker()),
  );

  const completion = await streamChat(
    provider,
    [{ role: 'user', content: buildChapterReducePrompt(mapped.join('\n'), language) }],
    [],
    { onDelta: (text) => emit({ type: 'delta', text }), signal },
  );

  if (!completion.termination.ok) {
    throw new LlmError(
      `章节汇总未完整完成（${completion.termination.message || completion.termination.reason}），未生成最终摘要。`,
    );
  }

  emit({ type: 'done' });
  return { raw: completion.content };
}

/**
 * Route built-in tools directly and MCP tools through confirmation when
 * needed. Built-ins return the repository-trusted references alongside their
 * model-facing output; MCP is a string-only transport and always yields an
 * empty reference list.
 */
async function execute(call: ToolCall, deps: AgentDeps): Promise<BuiltInToolResult> {
  const { mcp, confirm, tools, signal } = deps;
  const { name, arguments: args } = call.function;
  if (!mcp?.owns(name)) return runToolWithReferences(name, args, tools);

  const description = mcp.describe(name);
  if (mcp.needsConfirm(name)) {
    const approved = confirm
      ? await confirm({ id: call.id, name, args, ...description })
      : false;
    if (!approved) {
      return {
        output:
          `Error: 用户拒绝了这次「${description.display}」调用。` +
          '不要重试，也不要换个写法再来一次；把你打算做的事说给用户听，等他明确同意后再调用。',
        references: [],
      };
    }
  }

  // Pass the turn's signal along: without it, pressing Stop left an
  // already-approved write running to completion against the server.
  const output = await mcp.call(name, args, signal);
  return { output, references: [] };
}

function preview(output: string): string {
  return output.length > TOOL_PREVIEW_CHARS
    ? `${output.slice(0, TOOL_PREVIEW_CHARS)}…`
    : output;
}
