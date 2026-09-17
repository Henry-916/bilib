import type { EmbeddingSettings } from '@/core/messaging';
import { withResponseDeadline } from '@/core/net';
import { embeddingProfileKey, normalizeEmbeddingSettings } from '@/core/retrieval/embedding-profile';

/**
 * Anything that turns texts into comparable vectors. The production client
 * talks to an OpenAI-compatible `/embeddings` endpoint; evaluation and tests
 * use deterministic in-process implementations of the same interface.
 */
export interface EmbeddingClient {
  /** Identity of the vector space; stored with every vector. */
  readonly profileKey: string;
  /** One unit-length vector per input, in input order. */
  embed(texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]>;
}

export const EMBEDDING_REQUEST_TIMEOUT_MS = 30_000;

export class EmbeddingError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'EmbeddingError';
  }
}

/** An L2-normalized copy; a zero or non-finite vector is rejected. */
export function normalizeVector(values: ArrayLike<number>): Float32Array {
  const vector = new Float32Array(values.length);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new EmbeddingError('Embedding contains a non-numeric value');
    }
    vector[i] = value;
    sum += value * value;
  }
  const norm = Math.sqrt(sum);
  if (!(norm > 0)) throw new EmbeddingError('Embedding is a zero vector');
  for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
  return vector;
}

type EmbeddingResponse = {
  data?: Array<{ index?: unknown; embedding?: unknown }>;
};

export interface OpenAiEmbeddingClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * OpenAI-compatible embedding client. Inputs are split into sequential
 * batches of `batchSize`; each batch is validated (count, index coverage,
 * consistent dimensions, numeric values) before anything is returned, so a
 * partial or malformed response fails the call instead of misaligning
 * vectors with chunks.
 */
export function createOpenAiEmbeddingClient(
  settings: EmbeddingSettings,
  options: OpenAiEmbeddingClientOptions = {},
): EmbeddingClient {
  const config = normalizeEmbeddingSettings(settings);
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? EMBEDDING_REQUEST_TIMEOUT_MS;
  const url = `${config.baseURL}/embeddings`;

  const embedBatch = async (texts: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> => {
    const body: Record<string, unknown> = { model: config.model, input: texts, encoding_format: 'float' };
    if (config.dimensions > 0) body.dimensions = config.dimensions;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

    return withResponseDeadline(
      timeoutMs,
      signal,
      (deadlineSignal) =>
        fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: deadlineSignal }),
      async (response) => {
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          throw new EmbeddingError(
            `Embedding request failed: HTTP ${response.status}${text ? ` ${text.slice(0, 160)}` : ''}`,
            response.status,
          );
        }
        let payload: EmbeddingResponse;
        try {
          payload = (await response.json()) as EmbeddingResponse;
        } catch {
          throw new EmbeddingError('Embedding response is not JSON');
        }
        const rows = Array.isArray(payload?.data) ? payload.data : null;
        if (!rows || rows.length !== texts.length) {
          throw new EmbeddingError(
            `Embedding response has ${rows?.length ?? 0} vectors for ${texts.length} inputs`,
          );
        }
        const vectors: Array<Float32Array | undefined> = new Array(texts.length);
        rows.forEach((row, position) => {
          const index = typeof row?.index === 'number' ? row.index : position;
          if (!Number.isInteger(index) || index < 0 || index >= texts.length || vectors[index]) {
            throw new EmbeddingError('Embedding response has an invalid index');
          }
          if (!Array.isArray(row.embedding) || row.embedding.length === 0) {
            throw new EmbeddingError('Embedding response row has no vector');
          }
          vectors[index] = normalizeVector(row.embedding as number[]);
        });
        const dimensions = vectors[0]!.length;
        for (const vector of vectors) {
          if (!vector || vector.length !== dimensions) {
            throw new EmbeddingError('Embedding response has inconsistent dimensions');
          }
        }
        if (config.dimensions > 0 && dimensions !== config.dimensions) {
          throw new EmbeddingError(
            `Embedding dimensions ${dimensions} do not match the configured ${config.dimensions}`,
          );
        }
        return vectors as Float32Array[];
      },
      () => `Embedding request timed out after ${Math.round(timeoutMs / 1000)}s`,
    );
  };

  return {
    profileKey: embeddingProfileKey(config),
    async embed(texts, signal) {
      if (texts.length === 0) return [];
      const results: Float32Array[] = [];
      let dimensions: number | null = null;
      for (let start = 0; start < texts.length; start += config.batchSize) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        const batch = await embedBatch(texts.slice(start, start + config.batchSize), signal);
        for (const vector of batch) {
          if (dimensions === null) dimensions = vector.length;
          if (vector.length !== dimensions) {
            throw new EmbeddingError('Embedding batches returned inconsistent dimensions');
          }
          results.push(vector);
        }
      }
      return results;
    },
  };
}
