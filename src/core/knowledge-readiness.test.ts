import { describe, expect, it } from 'vitest';
import {
  resolveKnowledgeReadiness,
  summarizeKnowledgeReadiness,
  type SourceKnowledgeFacts,
} from './knowledge-readiness';

function facts(overrides: Partial<SourceKnowledgeFacts> = {}): SourceKnowledgeFacts {
  return {
    sourceId: 's',
    document: null,
    storedChunks: 0,
    hasOriginalTranscript: false,
    canFetchTranscript: true,
    inFlight: false,
    ...overrides,
  };
}

describe('resolveKnowledgeReadiness', () => {
  it('membership without Knowledge is pending, never ready', () => {
    expect(resolveKnowledgeReadiness(facts())).toEqual({ readiness: 'pending' });
    expect(resolveKnowledgeReadiness(facts({ hasOriginalTranscript: true, canFetchTranscript: false }))).toEqual({
      readiness: 'pending',
    });
  });

  it('reports missing source content only when no transcript exists and none can be fetched', () => {
    expect(resolveKnowledgeReadiness(facts({ canFetchTranscript: false }))).toEqual({
      readiness: 'needs-source-content',
    });
  });

  it('indexed document with stored chunks is ready', () => {
    expect(
      resolveKnowledgeReadiness(facts({ document: { status: 'indexed', updatedAt: 1 }, storedChunks: 3 })),
    ).toEqual({ readiness: 'ready' });
  });

  it('indexed document without stored chunks is not ready', () => {
    expect(
      resolveKnowledgeReadiness(facts({ document: { status: 'indexed', updatedAt: 1 }, storedChunks: 0 })).readiness,
    ).toBe('failed');
  });

  it('failed document is failed and carries its error', () => {
    expect(
      resolveKnowledgeReadiness(
        facts({ document: { status: 'failed', errorMessage: 'quota', updatedAt: 1 }, storedChunks: 0 }),
      ),
    ).toEqual({ readiness: 'failed', error: 'quota' });
  });

  it('a failed refresh over a still-indexed document stays ready with the error attached', () => {
    expect(
      resolveKnowledgeReadiness(
        facts({ document: { status: 'indexed', errorMessage: 'refresh failed', updatedAt: 1 }, storedChunks: 2 }),
      ),
    ).toEqual({ readiness: 'ready', error: 'refresh failed' });
  });

  it('in-flight work wins over every durable state, including failed', () => {
    expect(
      resolveKnowledgeReadiness(
        facts({ inFlight: true, document: { status: 'failed', errorMessage: 'x', updatedAt: 1 } }),
      ),
    ).toEqual({ readiness: 'indexing' });
  });
});

describe('summarizeKnowledgeReadiness', () => {
  it('counts every row exactly once', () => {
    expect(
      summarizeKnowledgeReadiness([
        { readiness: 'ready' },
        { readiness: 'ready' },
        { readiness: 'pending' },
        { readiness: 'needs-source-content' },
        { readiness: 'indexing' },
        { readiness: 'failed' },
      ]),
    ).toEqual({ total: 6, ready: 2, indexing: 1, pending: 2, failed: 1 });
  });
});
