import type { Provider } from '@/core/messaging';
import {
  deadline,
  RESPONSE_HEADER_TIMEOUT_MS,
  STREAM_IDLE_TIMEOUT_MS,
} from '@/core/net';

/** Minimal OpenAI-compatible `chat/completions` client. */

export type ChatMessageContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatMessageContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface StreamHandlers {
  onDelta?: (text: string) => void;
  /** Reasoning tokens, where the provider streams them separately. */
  onReasoning?: (text: string) => void;
  signal?: AbortSignal;
}

export type CompletionTerminationReason =
  | 'stop'
  | 'done'
  | 'tool_calls'
  | 'length'
  | 'content_filter'
  | 'incomplete'
  | 'error'
  | 'unknown';

export interface CompletionTermination {
  reason: CompletionTerminationReason;
  ok: boolean;
  message?: string;
}

export interface Completion {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  /** True if the SSE stream explicitly received [DONE]. */
  sawDone?: boolean;
  /** Structured termination classification. */
  termination: CompletionTermination;
  /**
   * A bounded prefix of the raw body, kept only so a response that parsed to
   * nothing can say what it actually was. Not part of the model's output.
   */
  raw?: string;
}

export function isCompletionSuccessful(completion: Completion): boolean {
  return completion.termination.ok;
}

/**
 * Normal terminal reasons that indicate the model has cleanly concluded its turn
 * or tool-call generation, allowing the SSE stream reading loop to exit early
 * and release the underlying connection even if the server keeps the HTTP body open.
 * Abnormal reasons such as length, content_filter, or unknown reasons must not
 * trigger early successful completion.
 */
export function isNormalTerminalReason(finishReason: string | null): boolean {
  return finishReason === 'stop' || finishReason === 'tool_calls';
}

export function hasValidTerminalReason(finishReason: string | null, sawDone: boolean): boolean {
  return sawDone || isNormalTerminalReason(finishReason);
}

/** Enough of a non-SSE body to identify it; never the whole stream. */
const RAW_HEAD_CHARS = 600;

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export async function streamChat(
  provider: Provider,
  messages: ChatMessage[],
  tools: ToolSchema[],
  handlers: StreamHandlers = {},
): Promise<Completion> {
  // The deadline covers reaching the response *headers* only. A long answer
  // may legitimately stream for minutes, so the body gets its own idle timer
  // inside `consumeStream` rather than one deadline over the whole thing.
  const opening = deadline(RESPONSE_HEADER_TIMEOUT_MS, handlers.signal);
  let response: globalThis.Response;
  try {
    response = await fetch(`${provider.baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model: provider.model,
        messages,
        stream: true,
        ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
      }),
      signal: opening.signal,
    });
  } catch (error: unknown) {
    if (opening.timedOut()) {
      opening.dispose();
      throw new LlmError(
        `接口 ${RESPONSE_HEADER_TIMEOUT_MS / 1000} 秒内没有响应，检查 Base URL 和网络连接。`,
      );
    }
    opening.dispose();
    throw error;
  }
  // Only the clock stops here. `opening.signal` stays linked to the caller's
  // signal so Stop still reaches the response body — disposing it outright
  // left an aborted turn streaming (and billing) to completion.
  opening.clearTimer();

  try {
    if (!response.ok || !response.body) {
      throw new LlmError(await describeError(response), response.status);
    }

    const completion = await consumeStream(response.body, handlers, opening.signal, tools);

    // A 200 that is not an SSE stream yields no `data:` lines at all, so the
    // loop above collects nothing and the agent would read that as "the model
    // finished with an empty answer". Gateways that ignore `stream: true`,
    // proxy interstitials, and self-hosted endpoints that return `{"error":…}`
    // with a 200 all land here. `raw` carries whatever the body actually was.
    if (
      completion.content === '' &&
      completion.reasoning === '' &&
      completion.toolCalls.length === 0 &&
      completion.finishReason === null
    ) {
      const hint = (completion.raw ?? '').trim().slice(0, 300);
      throw new LlmError(
        hint
          ? `接口返回了非流式响应，内容：${hint}`
          : '接口返回了空响应，检查 Base URL 和模型名是否正确。',
        response.status,
      );
    }

    return completion;
  } finally {
    opening.dispose();
  }
}

async function describeError(response: globalThis.Response): Promise<string> {
  const text = await response.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: { message?: string } };
    if (body.error?.message) return body.error.message;
  } catch {
    // Fall through to the raw response body.
  }
  return text.slice(0, 300) || `HTTP ${response.status}`;
}

/** Distinguishes synthetic tool-call ids between separate streams. */
let streamCounter = 0;

async function consumeStream(
  body: ReadableStream<Uint8Array>,
  handlers: StreamHandlers,
  signal?: AbortSignal,
  tools?: ToolSchema[],
): Promise<Completion> {
  const streamId = streamCounter++;
  const reader = body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let rawHead = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let sawDone = false;
  // Keyed by the delta's `index`. Some gateways omit it entirely, so a
  // fallback is needed — but it cannot simply be "the next free slot": a
  // continuation fragment carries neither `id` nor `name`, and giving it a
  // fresh bucket splits one call's arguments across several truncated,
  // unparseable pieces. A fragment that names a call starts a new bucket;
  // one that does not continues the last.
  const partial = new Map<number, ToolCall>();
  let lastToolIndex = -1;

  const processDataLines = (dataLines: string[]): void => {
    let chunks: StreamChunk[];
    try {
      chunks = [JSON.parse(dataLines.join('\n')) as StreamChunk];
    } catch {
      chunks = [];
      for (const line of dataLines) {
        try {
          chunks.push(JSON.parse(line) as StreamChunk);
        } catch {
          // Not a complete object on its own either; nothing to recover.
        }
      }
      if (chunks.length === 0) return;
    }

    for (const parsed of chunks) applyChunk(parsed);
  };

  const handleEvent = (event: string): void => {
    // One SSE event may carry several `data:` lines, and the payload is their
    // concatenation — a provider that pretty-prints its JSON chunks is legal
    // and would otherwise fail to parse on every single line. (The MCP
    // transport in this repo already reassembles them this way.)
    const dataLines: string[] = [];
    for (const line of event.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const value = line.slice(5).replace(/^ /, '');
      if (value.trim() === '[DONE]') {
        if (dataLines.length > 0) {
          processDataLines(dataLines);
          dataLines.length = 0;
        }
        sawDone = true;
        continue;
      }
      dataLines.push(value);
    }
    if (dataLines.length > 0) {
      processDataLines(dataLines);
    }
  };

  const applyChunk = (parsed: StreamChunk): void => {
    if (parsed.error) {
      const err = parsed.error;
      const msg =
        typeof err === 'string'
          ? err
          : (err as { message?: string }).message || '流式传输返回错误';
      throw new LlmError(msg);
    }

    const choice = parsed.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const text = choice.delta?.content;
    if (text) {
      content += text;
      handlers.onDelta?.(text);
    }

    const thought = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
    if (typeof thought === 'string' && thought !== '') {
      reasoning += thought;
      handlers.onReasoning?.(thought);
    }

    for (const fragment of choice.delta?.tool_calls ?? []) {
      let index: number;
      if (typeof fragment.index === 'number') {
        index = fragment.index;
      } else {
        // No `index` at all. An id, when present, is the reliable identity —
        // and several of these gateways repeat it on every fragment of the
        // same call, so matching it first is what keeps a continuation from
        // opening a second bucket and splitting the arguments in half.
        const byId = fragment.id
          ? [...partial.entries()].find(([, call]) => call.id === fragment.id)?.[0]
          : undefined;
        if (byId !== undefined) index = byId;
        else if (fragment.id || fragment.function?.name || lastToolIndex === -1) index = partial.size;
        else index = lastToolIndex;
      }
      lastToolIndex = index;

      const call = partial.get(index) ?? {
        id: '',
        type: 'function' as const,
        function: { name: '', arguments: '' },
      };
      if (fragment.id) call.id = fragment.id;
      if (fragment.function?.name) call.function.name = fragment.function.name;
      if (fragment.function?.arguments) call.function.arguments += fragment.function.arguments;
      partial.set(index, call);
    }
  };

  // A connection that stays open but stops producing bytes is the failure the
  // header deadline cannot see. Race each read against an idle timer rather
  // than capping the whole stream, which a long answer would legitimately hit.
  const readWithIdleTimeout = async () => {
    let idle: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        reader.read(),
        // The fetch signal stops new bytes arriving but does not settle a read
        // that is already pending, so abort has to reject this race directly
        // or Stop appears to do nothing until the server hangs up.
        new Promise<never>((_resolve, reject) => {
          if (!signal) return;
          if (signal.aborted) {
            reject(signal.reason ?? new DOMException('已中止', 'AbortError'));
            return;
          }
          onAbort = () => reject(signal.reason ?? new DOMException('已中止', 'AbortError'));
          signal.addEventListener('abort', onAbort, { once: true });
        }),
        new Promise<never>((_resolve, reject) => {
          idle = setTimeout(
            () => reject(new LlmError(`响应中断：${STREAM_IDLE_TIMEOUT_MS / 1000} 秒没有收到新内容。`)),
            STREAM_IDLE_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(idle);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    }
  };

  try {
    for (;;) {
      const { done, value } = await readWithIdleTimeout();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (rawHead.length < RAW_HEAD_CHARS) rawHead += chunk.slice(0, RAW_HEAD_CHARS);
      buffer += chunk;

      // SSE events are separated by a blank line; a network chunk may split one.
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      for (const event of events) {
        handleEvent(event);
        if (hasValidTerminalReason(finishReason, sawDone)) break;
      }
      if (hasValidTerminalReason(finishReason, sawDone)) break;
    }

    if (!hasValidTerminalReason(finishReason, sawDone)) {
      const tail = decoder.decode();
      if (rawHead.length < RAW_HEAD_CHARS) rawHead += tail.slice(0, RAW_HEAD_CHARS);
      buffer += tail;
      if (buffer.trim() !== '') handleEvent(buffer);
    }
  } catch (error: unknown) {
    // Drop the connection rather than leaving it draining in the background.
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    if (hasValidTerminalReason(finishReason, sawDone)) {
      void reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }

  const toolCalls = [...partial.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, call]) =>
      call.id === '' ? { ...call, id: `call_${streamId}_${index}` } : call,
    );

  const allowedToolNames = new Set((tools ?? []).map((t) => t.function.name));

  const termination = classifyTermination(finishReason, sawDone, toolCalls, allowedToolNames);
  if (termination.reason === 'tool_calls') {
    finishReason = 'tool_calls';
  } else if (toolCalls.length > 0 && !termination.ok) {
    if (finishReason === 'tool_calls') finishReason = null;
  }

  return {
    content,
    reasoning,
    toolCalls,
    finishReason,
    sawDone,
    termination,
    raw: rawHead.slice(0, RAW_HEAD_CHARS),
  };
}

function classifyTermination(
  finishReason: string | null,
  sawDone: boolean,
  toolCalls: ToolCall[],
  allowedToolNames: Set<string>,
): CompletionTermination {
  if (toolCalls.length > 0) {
    if (finishReason === 'length') {
      return {
        reason: 'length',
        ok: false,
        message: '模型输出达到最大长度限制，工具调用未完成。',
      };
    }
    if (finishReason === 'content_filter') {
      return {
        reason: 'content_filter',
        ok: false,
        message: '模型输出触发内容安全策略，未执行工具调用。',
      };
    }
    if (finishReason !== null && finishReason !== 'tool_calls') {
      return {
        reason: 'unknown',
        ok: false,
        message: `模型以未预期的原因结束（${finishReason}），未执行工具调用。`,
      };
    }

    const hasTerminationEvidence =
      finishReason === 'tool_calls' || (finishReason === null && sawDone);
    if (!hasTerminationEvidence) {
      return {
        reason: 'incomplete',
        ok: false,
        message: '模型输出异常中断（缺少终止标记），未执行工具调用。',
      };
    }

    const hasBlankName = toolCalls.some(
      (call) => !call.function.name || call.function.name.trim() === '',
    );
    if (hasBlankName) {
      return {
        reason: 'incomplete',
        ok: false,
        message: '存在未命名或声明不完整的工具调用，未执行工具调用。',
      };
    }

    const hasInvalidArgs = toolCalls.some(
      (call) => !isValidJson(call.function.arguments),
    );
    if (hasInvalidArgs) {
      return {
        reason: 'incomplete',
        ok: false,
        message: '工具调用参数不完整或格式错误，未执行工具调用。',
      };
    }

    const hasUnknownTool = toolCalls.some((call) => !allowedToolNames.has(call.function.name));
    if (hasUnknownTool) {
      const unknownCall = toolCalls.find((call) => !allowedToolNames.has(call.function.name));
      return {
        reason: 'unknown',
        ok: false,
        message: `模型尝试调用未声明的工具「${unknownCall?.function.name || 'unknown'}」，未执行工具调用。`,
      };
    }

    return {
      reason: 'tool_calls',
      ok: true,
    };
  }

  if (finishReason === 'stop') {
    return { reason: 'stop', ok: true };
  }

  if (sawDone && !finishReason) {
    return { reason: 'done', ok: true };
  }

  if (finishReason === 'length') {
    return {
      reason: 'length',
      ok: false,
      message: '回答因达到最大长度限制而中断。',
    };
  }

  if (finishReason === 'content_filter') {
    return {
      reason: 'content_filter',
      ok: false,
      message: '回答因触发内容安全策略而中断。',
    };
  }

  if (finishReason !== null) {
    return {
      reason: 'unknown',
      ok: false,
      message: `模型以未预期的原因结束：${finishReason}`,
    };
  }

  return {
    reason: 'incomplete',
    ok: false,
    message: '响应流异常中断，未收到结束标记。',
  };
}

export function isValidJson(value: string): boolean {
  if (!value || value.trim() === '') return false;
  try {
    JSON.parse(value);
    return true;
  } catch {
    return false;
  }
}

interface StreamChunk {
  error?: { message?: string; type?: string; code?: unknown } | string;
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}
