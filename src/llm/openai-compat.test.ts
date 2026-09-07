import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmError, streamChat, type ChatMessage } from './openai-compat';
import type { Provider } from '@/core/messaging';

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

    const result = await streamChat(provider, messages, []);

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

    const result = await streamChat(provider, messages, []);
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

    const result = await streamChat(provider, messages, []);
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

  it('infers tool_calls when the gateway omits finish_reason', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'x', function: { name: 'f', arguments: '{}' } }] } }] }),
      ]),
    );

    const result = await streamChat(provider, messages, []);
    expect(result.finishReason).toBe('tool_calls');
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

    const result = await streamChat(provider, messages, []);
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
    const first = await streamChat(provider, messages, []);
    stubFetch(sseResponse([event]));
    const second = await streamChat(provider, messages, []);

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
    const result = await streamChat(provider, messages, []);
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
});
