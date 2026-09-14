import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTurn, summarize, type AgentDeps } from './agent';
import type { ChatMessage } from './openai-compat';
import type { ChatPortEvent, Provider } from '@/core/messaging';
import type { Transcript } from '@/core/transcript';

const provider: Provider = {
  id: 'test-p',
  name: 'Test Provider',
  baseURL: 'https://example.test/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o',
};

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

function stubFetch(response: Response | (() => Promise<Response>)) {
  const fetchMock = vi.fn().mockImplementation(typeof response === 'function' ? response : () => Promise.resolve(response));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeDeps(emit: (event: ChatPortEvent) => void, signal = new AbortController().signal): AgentDeps {
  return {
    provider,
    prompt: {
      title: 'Video Title',
      url: 'https://youtube.com/watch?v=123',
      durationMs: 60000,
      transcript: null,
    },
    tools: {
      tabId: 1,
      transcript: null,
      title: 'Video Title',
      durationMs: 60000,
      url: 'https://youtube.com/watch?v=123',
      currentMs: 0,
    },
    emit,
    signal,
  };
}

describe('Agent runTurn with real ReadableStreams', () => {
  it('completes normally when stream terminates with finish_reason=stop', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Paris is ' } }] }),
        data({ choices: [{ delta: { content: 'the capital.' }, finish_reason: 'stop' }] }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'What is the capital?', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('complete');
    expect(events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('')).toBe(
      'Paris is the capital.',
    );
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(history).toEqual([
      { role: 'user', content: 'What is the capital?' },
      { role: 'assistant', content: 'Paris is the capital.' },
    ]);
  });

  it('completes compatibly when stream terminates with DONE-only', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Berlin.' } }] }),
        'data: [DONE]\n\n',
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'What is the capital?', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('complete');
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(history[1]).toEqual({ role: 'assistant', content: 'Berlin.' });
  });

  it('fails and preserves partial text on bare EOF truncation (no stop/DONE)', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Half an answer...' } }] }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Tell me more', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('')).toBe(
      'Half an answer...',
    );
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent).toBeDefined();
    expect(errorEvent.message).toContain('异常中断');
    expect(history[1]).toEqual({ role: 'assistant', content: 'Half an answer...' });
  });

  it('fails and does not emit done when finish_reason is length', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Truncated due to max' }, finish_reason: 'length' }] }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Generate essay', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent).toBeDefined();
    expect(errorEvent.message).toContain('最大长度限制');
  });

  it('fails and does not emit done when finish_reason is content_filter', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Filtered' }, finish_reason: 'content_filter' }] }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Unsafe prompt', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent).toBeDefined();
    expect(errorEvent.message).toContain('内容安全策略');
  });

  it('fails clearly on streamed error object and preserves prior deltas', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Partial output before crash. ' } }] }),
        'data: {"error":{"message":"Mid-stream model failure"}}\n\n',
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Hello', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('')).toBe(
      'Partial output before crash. ',
    );
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent).toBeDefined();
    expect(errorEvent.message).toContain('Mid-stream model failure');
  });

  it('does not execute tools and fails on truncated tool arguments', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'search_transcript', arguments: '{"query":' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Search something', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(errorEvent).toBeDefined();
    expect(errorEvent.message).toContain('未执行工具调用');
  });

  it('does not execute tools and fails on bare EOF without termination evidence', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'search_transcript', arguments: '{"query":"test"}' } },
                ],
              },
            },
          ],
        }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Search something', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('executes tools when termination evidence and valid arguments exist', async () => {
    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: 'The video is Video Title.' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'What is the video title?', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('complete');
    expect(events.some((e) => e.type === 'tool-start')).toBe(true);
    expect(events.some((e) => e.type === 'tool-end')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });

  it('permits valid Agent tool execution when round 1 stream stays open with finish_reason=tool_calls and no DONE', async () => {
    let callCount = 0;
    let round1Cancelled = false;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                data({ choices: [{ delta: { content: 'Looking up video info... ' } }] }) +
                  data({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                          ],
                        },
                        finish_reason: 'tool_calls',
                      },
                    ],
                  }),
              ),
            );
            // Deliberately never closed, never sends [DONE]
          },
          cancel() {
            round1Cancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      }
      return sseResponse([
        data({ choices: [{ delta: { content: 'Video Title confirmed.' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'What is the video title?', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('complete');
    expect(round1Cancelled).toBe(true);
    expect(events.some((e) => e.type === 'tool-start')).toBe(true);
    expect(events.some((e) => e.type === 'tool-end')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('')).toContain(
      'Looking up video info... ',
    );
  });

  it('fails and does not execute tools when open stream terminates with finish_reason=tool_calls but invalid JSON args', async () => {
    let round1Cancelled = false;
    stubFetch(async () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              data({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: 'call_bad', function: { name: 'get_video_info', arguments: '{"bad":' } },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
            ),
          );
          // stays open!
        },
        cancel() {
          round1Cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    });

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Get info', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(round1Cancelled).toBe(true);
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err).toBeDefined();
    expect(err.message).toContain('参数不完整或格式错误');
  });

  it('fails and does not execute tools when open stream terminates with finish_reason=tool_calls but unadvertised tool', async () => {
    let round1Cancelled = false;
    stubFetch(async () => {
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              data({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: 'call_unadv', function: { name: 'non_existent_tool', arguments: '{}' } },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              }),
            ),
          );
          // stays open!
        },
        cancel() {
          round1Cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    });

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Do unknown', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(round1Cancelled).toBe(true);
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err).toBeDefined();
    expect(err.message).toContain('未声明的工具');
  });

  it('fails with no tool-start and no execute when valid call is alongside nameless call', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                  { index: 1, id: 'call_2', function: { name: '', arguments: '{"x":1}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Action', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error');
    expect(err).toBeDefined();
  });

  it('fails with no tool-start and no execute when valid call is alongside truncated call', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                  { index: 1, id: 'call_2', function: { name: 'search_transcript', arguments: '{"bad":' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Action', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('fails with no tool-start and no execute on valid JSON unknown tool name', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'non_existent_tool', arguments: '{"param": 123}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Action', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err).toBeDefined();
    expect(err.message).toContain('non_existent_tool');
  });

  it('executes valid no-index tools successfully', async () => {
    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { id: 'call_no_idx', function: { name: 'get_video_info', arguments: '{}' } },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: 'Info retrieved.' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Get info', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('complete');
    expect(events.some((e) => e.type === 'tool-start')).toBe(true);
    expect(events.some((e) => e.type === 'done')).toBe(true);
  });

  it('does not execute tools and fails when nonblank valid-JSON tool call arrives with tools=[]', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.schemas = [];

    const result = await runTurn(history, 'Info', deps);

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err).toBeDefined();
    expect(err.message).toContain('未声明的工具');
  });

  it('does not execute tools and fails for unknown finish_reason + DONE in tool round', async () => {
    stubFetch(
      sseResponse([
        data({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'get_video_info', arguments: '{}' } },
                ],
              },
              finish_reason: 'custom_unknown_vendor',
            },
          ],
        }),
        'data: [DONE]\n\n',
      ]),
    );

    const events: ChatPortEvent[] = [];
    const history: ChatMessage[] = [];
    const result = await runTurn(history, 'Info', makeDeps((e) => events.push(e)));

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    expect(events.some((e) => e.type === 'done')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err).toBeDefined();
    expect(err.message).toContain('custom_unknown_vendor');
  });
});

describe('Agent tool-surface scoping (P4-1)', () => {
  const agentTranscript: Transcript = {
    tid: 'bilibili',
    vid: '1',
    source: 'native',
    lang: 'en',
    fetchedAt: 0,
    cues: [{ idx: 0, fromMs: 0, toMs: 1_000, content: 'beta rules' }],
  };

  const activeVideo = {
    tabId: 1,
    transcript: agentTranscript,
    title: 'Video Title',
    durationMs: 60_000,
    url: 'https://youtube.com/watch?v=123',
    currentMs: 0,
  };

  function advertisedTools(fetchMock: ReturnType<typeof stubFetch>, callIndex = 0): string[] {
    const init = fetchMock.mock.calls[callIndex]?.[1] as { body?: string } | undefined;
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      tools?: { function?: { name?: string } }[];
    };
    return (body.tools ?? []).map((t) => t.function?.name ?? '');
  }

  function bodyMessages(fetchMock: ReturnType<typeof stubFetch>, callIndex: number): ChatMessage[] {
    const init = fetchMock.mock.calls[callIndex]?.[1] as { body?: string } | undefined;
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: ChatMessage[] };
    return body.messages ?? [];
  }

  function toolCallResponse(name: string, args: string, id = 'call_1'): Response {
    return sseResponse([
      data({
        choices: [
          {
            delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] },
            finish_reason: 'tool_calls',
          },
        ],
      }),
      'data: [DONE]\n\n',
    ]);
  }

  it('advertisements follow the context: knowledge-only omits every video schema', async () => {
    const fetchMock = stubFetch(toolCallResponse('get_video_info', '{}'));
    const events: ChatPortEvent[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.tools = { conversationId: 'conv-1', projectIds: ['p1'] };

    const result = await runTurn([], 'answered by saved videos?', deps);

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(events.some((e) => e.type === 'tool-end')).toBe(false);
    const err = events.find((e) => e.type === 'error') as { type: 'error'; message: string };
    expect(err.message).toContain('未声明的工具');
    expect(advertisedTools(fetchMock)).toEqual(['search_knowledge', 'get_knowledge_chunk']);
  });

  it('advertisements follow the context: video-only omits knowledge schemas', async () => {
    const fetchMock = stubFetch(
      sseResponse([data({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })]),
    );
    const events: ChatPortEvent[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.tools = { activeVideo, conversationId: 'conv-1', projectIds: [] };

    const result = await runTurn([], 'about this video', deps);

    expect(result.status).toBe('complete');
    expect(advertisedTools(fetchMock)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
    ]);
  });

  it('with no active video and no scope nothing is advertised and video calls are rejected', async () => {
    const fetchMock = stubFetch(toolCallResponse('search_transcript', '{"query":"beta"}'));
    const events: ChatPortEvent[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.tools = { conversationId: 'conv-loose' };

    const result = await runTurn([], 'search it', deps);

    expect(result.status).toBe('failed');
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
    expect(advertisedTools(fetchMock)).toEqual([]);
  });

  it('video tools execute when an active video and project scope coexist', async () => {
    let callCount = 0;
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) return toolCallResponse('search_transcript', '{"query":"beta"}');
      return sseResponse([
        data({ choices: [{ delta: { content: 'Found it.' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.tools = { activeVideo, projectIds: ['p1', 'p2'] };

    const result = await runTurn([], 'beta what?', deps);

    expect(result.status).toBe('complete');
    const start = events.find((e) => e.type === 'tool-start') as { type: 'tool-start'; name: string };
    expect(start.name).toBe('search_transcript');
    const end = events.find((e) => e.type === 'tool-end') as { type: 'tool-end'; ok: boolean };
    expect(end.ok).toBe(true);
    // Knowledge is advertised alongside video, and the tool result round-trips.
    expect(advertisedTools(fetchMock, 0)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
      'search_knowledge',
      'get_knowledge_chunk',
    ]);
    const toolMessage = bodyMessages(fetchMock, 1).find((m) => m.role === 'tool');
    expect(JSON.stringify(toolMessage)).toContain('beta rules');
  });

  it('merges MCP schemas after the context-selected built-ins and routes MCP calls to the bridge', async () => {
    let callCount = 0;
    const mcpCall = vi.fn().mockResolvedValue('mcp ok');
    const fetchMock = stubFetch(async () => {
      callCount++;
      if (callCount === 1) return toolCallResponse('ext_tool', '{"a":1}', 'call_ext');
      return sseResponse([
        data({ choices: [{ delta: { content: 'MCP done.' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const deps = makeDeps((e) => events.push(e));
    deps.tools = { activeVideo };
    deps.mcp = {
      schemas: [
        { type: 'function', function: { name: 'ext_tool', description: 'ext', parameters: {} } },
      ],
      owns: (name) => name === 'ext_tool',
      needsConfirm: () => false,
      describe: (name) => ({ display: name, write: false }),
      call: mcpCall,
    };

    const result = await runTurn([], 'use ext tool', deps);

    expect(result.status).toBe('complete');
    expect(advertisedTools(fetchMock, 0)).toEqual([
      'get_video_info',
      'search_transcript',
      'get_transcript',
      'seek_video',
      'ext_tool',
    ]);
    expect(mcpCall).toHaveBeenCalledWith('ext_tool', '{"a":1}', expect.anything());
    const end = events.find((e) => e.type === 'tool-end') as { type: 'tool-end'; ok: boolean };
    expect(end.ok).toBe(true);
  });
});

describe('Agent summarize with real ReadableStreams', () => {
  const dummyTranscript: Transcript = {
    tid: 'youtube',
    vid: '123',
    source: 'native',
    lang: 'en',
    cues: [
      { idx: 0, fromMs: 0, toMs: 1000, content: 'First segment' },
      { idx: 1, fromMs: 1000, toMs: 2000, content: 'Second segment' },
    ],
    fetchedAt: Date.now(),
  };

  it('throws error and does not emit done when map step receives truncated bare EOF', async () => {
    stubFetch(
      sseResponse([
        data({ choices: [{ delta: { content: 'Truncated map analysis...' } }] }),
      ]),
    );

    const events: ChatPortEvent[] = [];
    await expect(
      summarize(dummyTranscript, {
        provider,
        emit: (e) => events.push(e),
        signal: new AbortController().signal,
        language: 'Chinese',
      }),
    ).rejects.toThrow(/未完整完成/);

    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('throws error and does not emit done when reduce step receives truncated bare EOF', async () => {
    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        // Map step succeeds with stop
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map chunk summary' }, finish_reason: 'stop' }] }),
        ]);
      }
      // Reduce step truncates with bare EOF
      return sseResponse([
        data({ choices: [{ delta: { content: 'Reduce truncated...' } }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    await expect(
      summarize(dummyTranscript, {
        provider,
        emit: (e) => events.push(e),
        signal: new AbortController().signal,
        language: 'Chinese',
      }),
    ).rejects.toThrow(/未完整完成/);

    expect(events.some((e) => e.type === 'done')).toBe(false);
  });

  it('succeeds and emits done when map and reduce both terminate cleanly', async () => {
    let callCount = 0;
    stubFetch(async () => {
      callCount++;
      if (callCount === 1) {
        return sseResponse([
          data({ choices: [{ delta: { content: 'Map summary' }, finish_reason: 'stop' }] }),
        ]);
      }
      return sseResponse([
        data({ choices: [{ delta: { content: 'Final summary chapters' }, finish_reason: 'stop' }] }),
      ]);
    });

    const events: ChatPortEvent[] = [];
    const result = await summarize(dummyTranscript, {
      provider,
      emit: (e) => events.push(e),
      signal: new AbortController().signal,
      language: 'Chinese',
    });

    expect(result.raw).toBe('Final summary chapters');
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
  });
});
