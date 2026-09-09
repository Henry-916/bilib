import type { Provider } from '@/core/messaging';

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

export interface Completion {
  content: string;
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
  const response = await fetch(`${provider.baseURL.replace(/\/+$/, '')}/chat/completions`, {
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

  if (!response.ok || !response.body) {
    throw new LlmError(await describeError(response), response.status);
  }

  return consumeStream(response.body, handlers);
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
): Promise<Completion> {
  const streamId = streamCounter++;
  const reader = body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  const partial = new Map<number, ToolCall>();

  const handleEvent = (event: string): void => {
    for (const line of event.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;

      let parsed: StreamChunk;
      try {
        parsed = JSON.parse(data) as StreamChunk;
      } catch {
        continue;
      }

      const choice = parsed.choices?.[0];
      if (!choice) continue;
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
        const call = partial.get(fragment.index) ?? {
          id: '',
          type: 'function' as const,
          function: { name: '', arguments: '' },
        };
        if (fragment.id) call.id = fragment.id;
        if (fragment.function?.name) call.function.name = fragment.function.name;
        if (fragment.function?.arguments) call.function.arguments += fragment.function.arguments;
        partial.set(fragment.index, call);
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line; a network chunk may split one.
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      for (const event of events) handleEvent(event);
    }

    buffer += decoder.decode();
    if (buffer.trim() !== '') handleEvent(buffer);
  } finally {
    reader.releaseLock();
  }

  const toolCalls = [...partial.entries()]
    .sort(([left], [right]) => left - right)
    .map(([index, call]) =>
      call.id === '' ? { ...call, id: `call_${streamId}_${index}` } : call,
    )
    .filter((call) => call.function.name !== '');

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
