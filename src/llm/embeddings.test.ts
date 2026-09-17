import { describe, expect, it, vi } from 'vitest';
import type { EmbeddingSettings } from '@/core/messaging';
import { embeddingProfileKey } from '@/core/retrieval/embedding-profile';
import { createOpenAiEmbeddingClient, EmbeddingError, normalizeVector } from './embeddings';

const settings: EmbeddingSettings = {
  baseURL: 'https://embed.example.test/v1/',
  apiKey: 'sk-embed',
  model: 'text-embedding-test',
  dimensions: 0,
  batchSize: 2,
  minSimilarity: 0.4,
};

type Body = { model: string; input: string[]; dimensions?: number; encoding_format?: string };

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Echo server: vector for input "t<n>" is [n, 1, 0]. */
function echoFetch(options: { reverse?: boolean; dims?: number } = {}) {
  const calls: Array<{ url: string; init: RequestInit; body: Body }> = [];
  const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body)) as Body;
    calls.push({ url: String(url), init: init!, body });
    const rows = body.input.map((text, index) => ({
      index,
      embedding: [Number(text.slice(1)) || 0, 1, ...new Array(Math.max(0, (options.dims ?? 3) - 2)).fill(0)],
    }));
    return jsonResponse({ data: options.reverse ? rows.reverse() : rows });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

describe('OpenAI-compatible embedding client', () => {
  it('splits inputs into sequential batches and keeps input order', async () => {
    const { fetchImpl, calls } = echoFetch();
    const client = createOpenAiEmbeddingClient(settings, { fetchImpl });
    const vectors = await client.embed(['t1', 't2', 't3', 't4', 't5']);

    expect(calls.map((call) => call.body.input)).toEqual([['t1', 't2'], ['t3', 't4'], ['t5']]);
    expect(calls[0]!.url).toBe('https://embed.example.test/v1/embeddings');
    expect(calls[0]!.body).toMatchObject({ model: 'text-embedding-test', encoding_format: 'float' });
    expect(calls[0]!.body).not.toHaveProperty('dimensions');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer sk-embed');
    expect(vectors).toHaveLength(5);
    vectors.forEach((vector, index) => {
      const n = index + 1;
      const norm = Math.hypot(n, 1);
      expect(vector[0]).toBeCloseTo(n / norm, 5);
      expect(vector[1]).toBeCloseTo(1 / norm, 5);
    });
  });

  it('reorders rows by index, sends requested dimensions, and omits auth without a key', async () => {
    const { fetchImpl, calls } = echoFetch({ reverse: true, dims: 4 });
    const client = createOpenAiEmbeddingClient({ ...settings, apiKey: '', dimensions: 4, batchSize: 10 }, { fetchImpl });
    const [a, b] = await client.embed(['t3', 't7']);
    expect(calls[0]!.body.dimensions).toBe(4);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(a![0]! / a![1]!).toBeCloseTo(3, 4);
    expect(b![0]! / b![1]!).toBeCloseTo(7, 4);
  });

  it('returns nothing and makes no request for no input', async () => {
    const { fetchImpl, calls } = echoFetch();
    expect(await createOpenAiEmbeddingClient(settings, { fetchImpl }).embed([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('rejects malformed or partial responses instead of misaligning vectors', async () => {
    const respond = (payload: unknown, status = 200) =>
      createOpenAiEmbeddingClient({ ...settings, batchSize: 10 }, {
        fetchImpl: (async () => jsonResponse(payload, status)) as unknown as typeof fetch,
      });

    await expect(respond({ error: 'quota' }, 429).embed(['a'])).rejects.toThrow(/HTTP 429/);
    await expect(respond({ data: [{ index: 0, embedding: [1, 0] }] }).embed(['a', 'b'])).rejects.toThrow(/1 vectors for 2 inputs/);
    await expect(
      respond({ data: [{ index: 0, embedding: [1, 0] }, { index: 0, embedding: [0, 1] }] }).embed(['a', 'b']),
    ).rejects.toThrow(/invalid index/);
    await expect(
      respond({ data: [{ index: 0, embedding: [1, 0] }, { index: 1, embedding: [0, 1, 0] }] }).embed(['a', 'b']),
    ).rejects.toThrow(/inconsistent dimensions/);
    await expect(respond({ data: [{ index: 0, embedding: ['x', 1] }] }).embed(['a'])).rejects.toThrow(EmbeddingError);
    await expect(respond({ data: [{ index: 0, embedding: [0, 0] }] }).embed(['a'])).rejects.toThrow(/zero vector/);
    await expect(
      createOpenAiEmbeddingClient({ ...settings, dimensions: 3 }, {
        fetchImpl: (async () => jsonResponse({ data: [{ index: 0, embedding: [1, 0] }] })) as unknown as typeof fetch,
      }).embed(['a']),
    ).rejects.toThrow(/do not match the configured 3/);
  });

  it('fails a later batch whose dimensions differ from the first', async () => {
    let call = 0;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      call += 1;
      const body = JSON.parse(String(init!.body)) as Body;
      return jsonResponse({ data: body.input.map((_, index) => ({ index, embedding: call === 1 ? [1, 0] : [1, 0, 0] })) });
    }) as unknown as typeof fetch;
    await expect(createOpenAiEmbeddingClient(settings, { fetchImpl }).embed(['a', 'b', 'c'])).rejects.toThrow(
      /batches returned inconsistent dimensions/,
    );
  });

  it('times out a stalled request and honours the caller abort', async () => {
    const hanging = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      })) as unknown as typeof fetch;
    await expect(
      createOpenAiEmbeddingClient(settings, { fetchImpl: hanging, timeoutMs: 20 }).embed(['a']),
    ).rejects.toThrow(/timed out/);

    const controller = new AbortController();
    const pending = createOpenAiEmbeddingClient(settings, { fetchImpl: hanging, timeoutMs: 10_000 }).embed(['a'], controller.signal);
    controller.abort(new DOMException('stop', 'AbortError'));
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('derives the profile from endpoint, model and dimensions but not the api key', () => {
    const base = embeddingProfileKey(settings);
    expect(createOpenAiEmbeddingClient(settings).profileKey).toBe(base);
    expect(embeddingProfileKey({ ...settings, apiKey: 'rotated' })).toBe(base);
    expect(embeddingProfileKey({ ...settings, baseURL: 'https://embed.example.test/v1' })).toBe(base);
    expect(embeddingProfileKey({ ...settings, batchSize: 64, minSimilarity: 0.9 })).toBe(base);
    expect(embeddingProfileKey({ ...settings, model: 'other-model' })).not.toBe(base);
    expect(embeddingProfileKey({ ...settings, dimensions: 256 })).not.toBe(base);
    expect(embeddingProfileKey({ ...settings, baseURL: 'https://other.example.test/v1' })).not.toBe(base);
  });

  it('normalizes vectors to unit length', () => {
    const vector = normalizeVector([3, 4]);
    expect(vector[0]).toBeCloseTo(0.6, 6);
    expect(vector[1]).toBeCloseTo(0.8, 6);
    expect(() => normalizeVector([Number.NaN, 1])).toThrow(EmbeddingError);
  });
});
