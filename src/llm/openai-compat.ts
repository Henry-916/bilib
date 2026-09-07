import type { Provider } from '@/core/messaging';

/**
 * Minimal OpenAI-compatible `chat/completions` client.
 *
 * Written against `fetch` rather than a vendor SDK: the extension targets
 * whatever compatible endpoint the user configures, and an SDK would add
 * bundle weight plus assumptions (Node streams, its own retry policy) that do
 * not hold inside a service worker.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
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
  /** Chain-of-thought tokens, where the provider streams them separately. */
  onReasoning?: (text: string) => void;
  signal?: AbortSignal;
}

export interface Completion {
  content: string;
  /** Empty unless the model is a reasoning model and the gateway exposes it. */
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
}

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
  const res = await fetch(`${provider.baseURL.replace(/\/+$/, '')}/chat/completions`, {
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
    signal: handlers.signal,
  });

  if (!res.ok || !res.body) {
    throw new LlmError(await describeError(res), res.status);
  }

  return consumeStream(res.body, handlers);
}

async function describeError(res: globalThis.Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: { message?: string } };
    if (body.error?.message) return body.error.message;
  } catch {
    /* fall through to the raw body */
  }
  return text.slice(0, 300) || `HTTP ${res.status}`;
}

/**
 * Assembles one completion out of the SSE stream.
 *
 * The subtle part is `tool_calls`: they arrive as fragments keyed by `index`,
 * and `function.arguments` is a *string* delivered a few characters at a time.
 * Parsing before the stream ends yields malformed JSON, so fragments are
 * concatenated here and parsed only by the caller, once.
 */
/** Distinguishes synthetic tool-call ids between streams; see below. */
let streamCounter = 0;

async function consumeStream(
  body: ReadableStream<Uint8Array>,
  handlers: StreamHandlers,
): Promise<Completion> {
  const streamId = streamCounter++;
  const reader = body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  const partial = new Map<number, ToolCall>();

  const handleEvent = (event: string) => {
    for (const line of event.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;

      let parsed: StreamChunk;
      try {
        parsed = JSON.parse(data) as StreamChunk;
      } catch {
        continue; // keep-alive comment or a provider-specific stray line
      }

      const choice = parsed.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const text = choice.delta?.content;
      if (text) {
        content += text;
        handlers.onDelta?.(text);
      }

      // No standard field for this yet: DeepSeek and its clones use
      // `reasoning_content`, OpenRouter uses `reasoning`. Some gateways send an
      // object there rather than a string, so only strings are accepted.
      const thought = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
      if (typeof thought === 'string' && thought !== '') {
        reasoning += thought;
        handlers.onReasoning?.(thought);
      }

      for (const fragment of choice.delta?.tool_calls ?? []) {
        const slot = partial.get(fragment.index) ?? {
          id: '',
          type: 'function' as const,
          function: { name: '', arguments: '' },
        };
        if (fragment.id) slot.id = fragment.id;
        if (fragment.function?.name) slot.function.name = fragment.function.name;
        if (fragment.function?.arguments) slot.function.arguments += fragment.function.arguments;
        partial.set(fragment.index, slot);
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line; a chunk can split one in half.
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      for (const event of events) handleEvent(event);
    }

    // Flush. Not every provider terminates the last event with a blank line,
    // and that final event is the one carrying finish_reason and the tail of
    // the tool-call arguments — dropping it truncates the JSON.
    buffer += decoder.decode();
    if (buffer.trim() !== '') handleEvent(buffer);
  } finally {
    reader.releaseLock();
  }

  const toolCalls = [...partial.entries()]
    .sort(([a], [b]) => a - b)
    // Not every gateway sends an id. It is the only handle the agent loop and
    // the UI have on an individual call, so give the ones that lack it a
    // synthetic one rather than letting several share the empty string.
    //
    // The counter is per stream, not per call: a tool round is one request, so
    // an index alone would hand round two the same `call_0` as round one — the
    // panel would then key two steps alike and match the wrong one's result.
    .map(([index, call]) => (call.id === '' ? { ...call, id: `call_${streamId}_${index}` } : call))
    .filter((call) => call.function.name !== '');

  // Some gateways omit finish_reason entirely; infer it so the agent loop
  // does not stop with tool calls left unexecuted.
  if (!finishReason && toolCalls.length > 0) finishReason = 'tool_calls';

  return { content, reasoning, toolCalls, finishReason };
}

interface StreamChunk {
  choices?: Array<{
    finish_reason?: string | null;
    delta?: {
      content?: string;
      reasoning_content?: unknown;
      reasoning?: unknown;
      tool_calls?: Array<{
        index: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}
