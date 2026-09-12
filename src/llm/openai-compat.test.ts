import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LlmError,
  hasValidTerminalReason,
  isNormalTerminalReason,
  streamChat,
  type ChatMessage,
  type ToolSchema,
} from './openai-compat';
import type { Provider } from '@/core/messaging';

const tool = (name: string): ToolSchema => ({
  type: 'function',
  function: { name, description: '', parameters: {} },
});

const provider: Provider = {
  id: 'p',
  name: 'test',
  baseURL: 'https://example.test/v1',
  apiKey: 'sk-test',
  model: 'test-model',
};

const messages: ChatMessage[] = [{ role: 'user', content: 'hi' }];

/** Build a Response whose body streams `chunks` verbatim, split as given. */
function sseResponse(chunks: string[], init: ResponseInit = {}): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, ...init });
}

const data = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response) {
  const fetchMock = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('streamChat', () => {
  it('merges continuation fragments that repeat the same id without an index', () => {
    // Several gateways that omit `index` echo the id on every fragment.
    // Allocating a new bucket per fragment split the arguments in half and
    // handed the model a truncated, unparseable object.
    return (async () => {
      stubFetch(
        sseResponse([
          data({
            choices: [
              { delta: { tool_calls: [{ id: 'a', function: { name: 'only', arguments: '{"x":' } }] } },
            ],
          }),
          data({ choices: [{ delta: { tool_calls: [{ id: 'a', function: { arguments: '1}' } }] } }] }),
          data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        ]),
      );

      const result = await streamChat(provider, messages, [tool('only')]);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0]?.function.arguments).toBe('{"x":1}');
    })();
  });

  it('recovers two chunks packed into one event without a blank line', async () => {
    // Not spec-legal, but gateways do it. Joining the lines yields invalid
    // JSON, and before the per-line fallback both chunks were discarded.
    const a = JSON.stringify({ choices: [{ delta: { content: 'one' } }] });
    const b = JSON.stringify({ choices: [{ delta: { content: 'two' } }] });
    stubFetch(sseResponse([`data: ${a}\ndata: ${b}\n\n`]));

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('onetwo');
  });

  it('merges continuation fragments of one tool call when `index` is absent', () => {
    // A continuation fragment carries neither id nor name. Giving each one a
    // fresh bucket splits a single call's arguments into truncated pieces.
    return (async () => {
      stubFetch(
        sseResponse([
          data({
            choices: [
              { delta: { tool_calls: [{ id: 'a', function: { name: 'only', arguments: '{"x":' } }] } },
            ],
          }),
          data({ choices: [{ delta: { tool_calls: [{ function: { arguments: '1}' } }] } }] }),
          data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
        ]),
      );

      const result = await streamChat(provider, messages, [tool('only')]);
      expect(result.toolCalls).toHaveLength(1);
      expect(result.toolCalls[0]?.function.arguments).toBe('{"x":1}');
    })();
  });

  it('stops reading the body when the caller aborts mid-stream', async () => {
    // The fetch signal keeps new bytes from arriving but never settles a read
    // that is already pending, so abort has to reject the read directly.
    const controller = new AbortController();
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'hi' } }] })));
        // Deliberately never closed: this is a stream still in flight.
      },
      cancel() {
        cancelled = true;
      },
    });
    stubFetch(new Response(stream, { status: 200 }));

    const pending = streamChat(provider, messages, [], {
      signal: controller.signal,
      onDelta: () => controller.abort(),
    });

    await expect(pending).rejects.toThrow();
    expect(cancelled).toBe(true);
  });

  it('rejects a 200 whose body is not an SSE stream', async () => {
    // A gateway that ignores `stream: true` answers with a plain completion
    // object. Nothing here starts with `data:`, so the parser collects
    // nothing — which must not read as "the model replied with silence".
    // A Response body is single-use, so each attempt needs its own.
    const body = '{"choices":[{"message":{"content":"hi"}}]}';
    stubFetch(sseResponse([body]));

    const error = await streamChat(provider, messages, []).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LlmError);
    expect((error as LlmError).message).toContain('非流式响应');
    expect((error as LlmError).message).toContain('"choices"');
  });

  it('rejects a 200 with an entirely empty body', async () => {
    stubFetch(sseResponse(['']));
    await expect(streamChat(provider, messages, [])).rejects.toThrow(/空响应/);
  });

  it('reassembles a data field split across several lines', async () => {
    // The SSE spec allows one event to carry several `data:` lines; the
    // payload is their concatenation. Parsing each line alone finds nothing.
    const pretty = JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }, null, 2);
    const event = pretty
      .split('\n')
      .map((line) => `data: ${line}`)
      .join('\n');
    stubFetch(sseResponse([`${event}\n\n`, data({ choices: [{ delta: {}, finish_reason: 'stop' }] })]));

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('ok');
  });

  it('keeps parallel tool calls apart when the provider omits `index`', async () => {
    // Several gateways drop `index` entirely. Without a fallback key every
    // fragment lands in one bucket and the two argument strings are
    // concatenated into invalid JSON.
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { id: 'a', function: { name: 'first', arguments: '{"x":1}' } },
                ],
              },
            },
          ],
        }),
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { id: 'b', function: { name: 'second', arguments: '{"y":2}' } },
                ],
              },
            },
          ],
        }),
        data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('first'), tool('second')]);
    expect(result.toolCalls.map((call) => call.function.name)).toEqual(['first', 'second']);
    expect(result.toolCalls.map((call) => call.function.arguments)).toEqual([
      '{"x":1}',
      '{"y":2}',
    ]);
  });

  it('accumulates text deltas and reports them incrementally', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Hel' } }] }),
        data({ choices: [{ delta: { content: 'lo' } }] }),
        data({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        'data: [DONE]\n\n',
      ]),
    );

    const seen: string[] = [];
    const result = await streamChat(provider, messages, [], { onDelta: (t) => seen.push(t) });

    expect(result.content).toBe('Hello');
    expect(seen).toEqual(['Hel', 'lo']);
    expect(result.finishReason).toBe('stop');
    expect(result.toolCalls).toEqual([]);
  });

  it('reassembles tool-call arguments split across chunks', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            { delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms"' } }] } },
          ],
        }),
        data({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ': 1234}' } }] } }] }),
        data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('seek_video')]);

    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.id).toBe('call_1');
    expect(result.toolCalls[0]!.function.name).toBe('seek_video');
    expect(JSON.parse(result.toolCalls[0]!.function.arguments)).toEqual({ ms: 1234 });
  });

  it('keeps parallel tool calls separate and ordered by index', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 1, id: 'b', function: { name: 'second', arguments: '{}' } },
                  { index: 0, id: 'a', function: { name: 'first', arguments: '{}' } },
                ],
              },
            },
          ],
        }),
        data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('first'), tool('second')]);
    expect(result.toolCalls.map((c) => c.function.name)).toEqual(['first', 'second']);
  });

  it('handles an SSE event split across two network chunks', async () => {
    const payload = data({ choices: [{ delta: { content: 'split' }, finish_reason: 'stop' }] });
    const cut = Math.floor(payload.length / 2);
    stubFetch(sseResponse([payload.slice(0, cut), payload.slice(cut)]));

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('split');
  });

  it('flushes a final event that is not terminated by a blank line', async () => {
    // Some gateways end the stream right after the last event. That event
    // carries finish_reason and the tail of the tool-call arguments, so
    // dropping it truncates the JSON.
    stubFetch(
      sseResponse([
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'f', arguments: '{"a":1}' } }] },
                finish_reason: 'tool_calls',
              },
            ],
          }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('f')]);
    expect(result.finishReason).toBe('tool_calls');
    expect(JSON.parse(result.toolCalls[0]!.function.arguments)).toEqual({ a: 1 });
  });

  it('does not double-process the last event when it is properly terminated', async () => {
    stubFetch(sseResponse([data({ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] })]));
    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('x');
  });

  it('ignores keep-alive comments and unparseable lines', async () => {
    stubFetch(
      sseResponse([
        ': ping\n\n',
        'data: not json\n\n',
        data({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('ok');
  });

  it('infers tool_calls when the gateway omits finish_reason but provides [DONE] and valid args', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'f', arguments: '{}' } }] } }] }),
        'data: [DONE]\n\n',
      ]),
    );

    const result = await streamChat(provider, messages, [tool('f')]);
    expect(result.finishReason).toBe('tool_calls');
    expect(result.termination.ok).toBe(true);
    expect(result.termination.reason).toBe('tool_calls');
  });

  it('does not infer tool_calls on bare EOF without finish_reason or [DONE]', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'f', arguments: '{}' } }] } }] }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('f')]);
    expect(result.finishReason).toBeNull();
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('incomplete');
  });

  it('sends tools and auth headers, and omits the tools field when there are none', async () => {
    const fetchMock = stubFetch(sseResponse([data({ choices: [{ delta: {}, finish_reason: 'stop' }] })]));
    await streamChat(provider, messages, []);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://example.test/v1/chat/completions');
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer sk-test');
    const body = JSON.parse((init as RequestInit).body as string) as Record<string, unknown>;
    expect(body['stream']).toBe(true);
    expect(body).not.toHaveProperty('tools');
  });

  it('strips a trailing slash from baseURL', async () => {
    const fetchMock = stubFetch(sseResponse([data({ choices: [{ delta: {}, finish_reason: 'stop' }] })]));
    await streamChat({ ...provider, baseURL: 'https://example.test/v1/' }, messages, []);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://example.test/v1/chat/completions');
  });

  it('gives tool calls a synthetic id when the gateway omits one', async () => {
    // The id pairs a start with its end in the UI and becomes tool_call_id in
    // the follow-up request; two calls sharing '' would collide in both.
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, function: { name: 'first', arguments: '{}' } },
                  { index: 1, function: { name: 'second', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('first'), tool('second')]);
    const ids = result.toolCalls.map((c) => c.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => id !== '')).toBe(true);
  });

  it('does not repeat a synthetic id across two streams', async () => {
    // Two tool rounds are two requests. Ids built from the index alone would
    // collide, and the panel would pair round two's result with round one's step.
    const event = data({
      choices: [
        {
          delta: { tool_calls: [{ index: 0, function: { name: 'f', arguments: '{}' } }] },
          finish_reason: 'tool_calls',
        },
      ],
    });

    stubFetch(sseResponse([event]));
    const first = await streamChat(provider, messages, [tool('f')]);
    stubFetch(sseResponse([event]));
    const second = await streamChat(provider, messages, [tool('f')]);

    expect(first.toolCalls[0]!.id).not.toBe(second.toolCalls[0]!.id);
  });
  it('keeps the gateway id when there is one', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: { tool_calls: [{ index: 0, id: 'call_abc', function: { name: 'f', arguments: '{}' } }] },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );
    const result = await streamChat(provider, messages, [tool('f')]);
    expect(result.toolCalls[0]!.id).toBe('call_abc');
  });

  it('collects reasoning_content separately from content', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { reasoning_content: 'let me ' } }] }),
        data({ choices: [{ delta: { reasoning_content: 'check' } }] }),
        data({ choices: [{ delta: { content: 'Answer.' }, finish_reason: 'stop' }] }),
      ]),
    );

    const thoughts: string[] = [];
    const result = await streamChat(provider, messages, [], {
      onReasoning: (t) => thoughts.push(t),
    });

    expect(result.reasoning).toBe('let me check');
    expect(result.content).toBe('Answer.');
    expect(thoughts).toEqual(['let me ', 'check']);
  });

  it('accepts the `reasoning` spelling some gateways use instead', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { reasoning: 'hmm' } }] }),
        data({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.reasoning).toBe('hmm');
  });

  it('ignores a non-string reasoning field', async () => {
    // Some gateways put a structured object there; concatenating it would
    // paint "[object Object]" across the panel.
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { reasoning: { blocks: ['x'] } } }] }),
        data({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.reasoning).toBe('');
    expect(result.content).toBe('ok');
  });

  it('leaves reasoning empty for a model that emits none', async () => {
    stubFetch(sseResponse([data({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })]));
    const result = await streamChat(provider, messages, []);
    expect(result.reasoning).toBe('');
  });

  it('surfaces the provider error message on a non-2xx response', async () => {
    stubFetch(
      new Response(JSON.stringify({ error: { message: 'Incorrect API key provided' } }), { status: 401 }),
    );

    await expect(streamChat(provider, messages, [])).rejects.toMatchObject({
      name: 'LlmError',
      status: 401,
      message: 'Incorrect API key provided',
    });
  });

  it('falls back to the raw body when the error is not JSON', async () => {
    stubFetch(new Response('upstream unavailable', { status: 502 }));
    await expect(streamChat(provider, messages, [])).rejects.toBeInstanceOf(LlmError);
  });

  it('succeeds on legal finish_reason=stop followed by EOF without [DONE]', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'hello' } }] }),
        data({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('hello');
    expect(result.finishReason).toBe('stop');
    expect(result.sawDone).toBe(false);
    expect(result.termination.ok).toBe(true);
    expect(result.termination.reason).toBe('stop');
  });

  it('succeeds as compatible completion when ended in [DONE] without finish_reason', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'hello from done' } }] }),
        'data: [DONE]\n\n',
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('hello from done');
    expect(result.finishReason).toBeNull();
    expect(result.sawDone).toBe(true);
    expect(result.termination.ok).toBe(true);
    expect(result.termination.reason).toBe('done');
  });

  it('classifies bare text EOF without stop or DONE as incomplete non-success', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'partial text' } }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('partial text');
    expect(result.finishReason).toBeNull();
    expect(result.sawDone).toBe(false);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('incomplete');
  });

  it('classifies finish_reason=length as non-success with explicit reason', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'too long' }, finish_reason: 'length' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('too long');
    expect(result.finishReason).toBe('length');
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('length');
  });

  it('classifies finish_reason=content_filter as non-success with explicit reason', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'blocked' }, finish_reason: 'content_filter' }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('blocked');
    expect(result.finishReason).toBe('content_filter');
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('content_filter');
  });

  it('fails clearly on streamed error object even with prior text', async () => {
    const seenDeltas: string[] = [];
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'started ok, then ' } }] }),
        'data: {"error":{"message":"Rate limit exceeded in stream","type":"requests","code":429}}\n\n',
      ]),
    );

    await expect(
      streamChat(provider, messages, [], {
        onDelta: (text) => seenDeltas.push(text),
      }),
    ).rejects.toThrow(/Rate limit exceeded in stream/);

    expect(seenDeltas).toEqual(['started ok, then ']);
  });

  it('rejects partial/invalid tool args as incomplete non-success', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_x', function: { name: 'seek_video', arguments: '{"ms":' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('incomplete');
    expect(result.termination.message).toContain('参数不完整或格式错误');
  });

  it('promptly stops reading and releases connection on [DONE] even if stream stays open', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(data({ choices: [{ delta: { content: 'early complete' } }] })),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        // Intentionally never controller.close(): stream remains open!
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('early complete');
    expect(result.sawDone).toBe(true);
    expect(result.termination.ok).toBe(true);
    expect(cancelled).toBe(true);
  });

  it('promptly stops reading and releases connection on finish_reason=stop even if stream stays open', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(data({ choices: [{ delta: { content: 'hello stop' }, finish_reason: 'stop' }] })),
        );
        // Deliberately never controller.close(): body remains open!
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const result = await streamChat(provider, messages, []);
    expect(result.content).toBe('hello stop');
    expect(result.finishReason).toBe('stop');
    expect(result.termination.ok).toBe(true);
    expect(result.termination.reason).toBe('stop');
    expect(cancelled).toBe(true);
  });

  it('preserves earlier events and same-event text before stop when body never closes', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            data({ choices: [{ delta: { content: 'chunk 1 ' } }] }) +
              data({ choices: [{ delta: { content: 'chunk 2' }, finish_reason: 'stop' }] }),
          ),
        );
        // Body never closes
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const seen: string[] = [];
    const result = await streamChat(provider, messages, [], { onDelta: (t) => seen.push(t) });
    expect(result.content).toBe('chunk 1 chunk 2');
    expect(seen).toEqual(['chunk 1 ', 'chunk 2']);
    expect(result.finishReason).toBe('stop');
    expect(result.termination.ok).toBe(true);
    expect(cancelled).toBe(true);
  });

  it('promptly stops reading, releases connection, and classifies tool_calls even if stream stays open without [DONE]', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            data({ choices: [{ delta: { content: 'Thinking about tools... ' } }] }) +
              data({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms":' } },
                      ],
                    },
                  },
                ],
              }) +
              data({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, function: { arguments: '4200}' } },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
          ),
        );
        // Deliberately never controller.close(): body remains open!
        // Never sends [DONE]!
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const seenDeltas: string[] = [];
    const result = await streamChat(provider, messages, [tool('seek_video')], {
      onDelta: (t) => seenDeltas.push(t),
    });

    expect(result.content).toBe('Thinking about tools... ');
    expect(seenDeltas).toEqual(['Thinking about tools... ']);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolCalls[0]!.id).toBe('call_1');
    expect(result.toolCalls[0]!.function.name).toBe('seek_video');
    expect(result.toolCalls[0]!.function.arguments).toBe('{"ms":4200}');
    expect(result.finishReason).toBe('tool_calls');
    expect(result.sawDone).toBe(false);
    expect(result.termination.ok).toBe(true);
    expect(result.termination.reason).toBe('tool_calls');
    expect(cancelled).toBe(true);
  });

  it('retains nameless tool bucket alongside valid call and marks round as incomplete', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms":1}' } },
                  { index: 1, id: 'call_2', function: { name: '', arguments: '{"x":2}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const result = await streamChat(provider, messages, [tool('seek_video')]);
    expect(result.toolCalls).toHaveLength(2);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('incomplete');
    expect(result.termination.message).toContain('未命名或声明不完整');
  });

  it('fails as unknown non-success when nonblank valid-JSON tool call arrives with tools=[]', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms":100}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('unknown');
    expect(result.finishReason).not.toBe('tool_calls');
  });

  it('marks tool round as non-success when explicit finish_reason is stop even with [DONE]', async () => {
    const schemas = [tool('seek_video')];
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms":100}' } },
                ],
              },
              finish_reason: 'stop',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const result = await streamChat(provider, messages, schemas);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('unknown');
    expect(result.finishReason).not.toBe('tool_calls');
  });

  it('marks tool round as non-success when explicit finish_reason is unknown even with [DONE]', async () => {
    const schemas = [tool('seek_video')];
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'seek_video', arguments: '{"ms":100}' } },
                ],
              },
              finish_reason: 'custom_vendor_reason',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const result = await streamChat(provider, messages, schemas);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('unknown');
    expect(result.finishReason).not.toBe('tool_calls');
  });

  it('marks round as unknown non-success when tool name is not in advertised schemas', async () => {
    const schemas = [
      {
        type: 'function' as const,
        function: { name: 'allowed_tool', description: 'desc', parameters: {} },
      },
    ];

    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'disallowed_tool', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const result = await streamChat(provider, messages, schemas);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('unknown');
    expect(result.termination.message).toContain('disallowed_tool');
  });

  describe('valid terminal-reason policy', () => {
    it('classifies only stop and tool_calls as normal terminal reasons', () => {
      expect(isNormalTerminalReason('stop')).toBe(true);
      expect(isNormalTerminalReason('tool_calls')).toBe(true);
      expect(isNormalTerminalReason('length')).toBe(false);
      expect(isNormalTerminalReason('content_filter')).toBe(false);
      expect(isNormalTerminalReason('custom_vendor')).toBe(false);
      expect(isNormalTerminalReason(null)).toBe(false);
      expect(isNormalTerminalReason(undefined as unknown as string)).toBe(false);
    });

    it('requires sawDone or a normal terminal reason to trigger early termination', () => {
      expect(hasValidTerminalReason('stop', false)).toBe(true);
      expect(hasValidTerminalReason('tool_calls', false)).toBe(true);
      expect(hasValidTerminalReason(null, true)).toBe(true);
      expect(hasValidTerminalReason('length', false)).toBe(false);
      expect(hasValidTerminalReason('content_filter', false)).toBe(false);
      expect(hasValidTerminalReason('unknown_reason', false)).toBe(false);
      expect(hasValidTerminalReason(null, false)).toBe(false);
    });
  });

  it('promptly stops reading and rejects invalid tool args on open stream without executing', async () => {
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            data({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call_x', function: { name: 'seek_video', arguments: '{"ms":' } },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            }),
          ),
        );
        // open stream!
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const result = await streamChat(provider, messages, [tool('seek_video')]);
    expect(result.toolCalls).toHaveLength(1);
    expect(result.finishReason).toBeNull();
    expect(result.termination.ok).toBe(false);
    expect(result.termination.reason).toBe('incomplete');
    expect(result.termination.message).toContain('参数不完整或格式错误');
    expect(cancelled).toBe(true);
  });

  it('does not early-terminate or treat length as normal on open stream until aborted', async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(data({ choices: [{ delta: { content: 'partial text' }, finish_reason: 'length' }] })),
        );
        // deliberately stays open, not closed
      },
      cancel() {
        cancelled = true;
      },
    });

    stubFetch(new Response(stream, { status: 200 }));

    const pending = streamChat(provider, messages, [], {
      signal: controller.signal,
      onDelta: () => {
        // Since length does not trigger early termination, the stream reader loop keeps reading,
        // so an external abort rejects the read promptly.
        controller.abort();
      },
    });

    await expect(pending).rejects.toThrow();
    expect(cancelled).toBe(true);
  });
});
