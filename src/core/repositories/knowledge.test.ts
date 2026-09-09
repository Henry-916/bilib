import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  chunkTranscript,
  tokenizeText,
  scoreChunk,
  indexVideoTranscript,
  searchKnowledgeChunks,
  deleteKnowledgeDocument,
  getKnowledgeStats,
  clearKnowledgeBase,
  getKnowledgeDocument,
  getKnowledgeChunk,
} from './knowledge';
import type { Cue, Transcript, VideoRef } from '../transcript';

describe('knowledge repository', () => {
  const sampleCues: Cue[] = [
    { idx: 0, fromMs: 0, toMs: 3000, content: 'Welcome to Rust and WebAssembly tutorial.' },
    { idx: 1, fromMs: 3000, toMs: 6000, content: 'Rust memory safety without garbage collection.' },
    { idx: 2, fromMs: 6000, toMs: 9000, content: 'WebAssembly runs at near-native speed in the browser.' },
  ];

  const video: VideoRef = { tid: 'youtube', vid: 'rust101' };
  const transcript: Transcript = {
    tid: 'youtube',
    vid: 'rust101',
    source: 'native',
    lang: 'en',
    cues: sampleCues,
    fetchedAt: Date.now(),
  };

  beforeEach(async () => {
    await clearKnowledgeBase();
  });

  it('chunks transcript according to target size', () => {
    const chunks = chunkTranscript('doc_1', 'youtube:rust101', 'Rust Tutorial', sampleCues, 50);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]!.documentId).toBe('doc_1');
    expect(chunks[0]!.videoTitle).toBe('Rust Tutorial');
    expect(chunks[0]!.fromMs).toBe(0);
  });

  it('tokenizes latin words and CJK characters', () => {
    const tokens = tokenizeText('Rust 编程语言 WebAssembly');
    expect(tokens).toContain('rust');
    expect(tokens).toContain('webassembly');
    expect(tokens).toContain('编');
    expect(tokens).toContain('程');
    expect(tokens).toContain('编程');
  });

  it('indexes video transcript and performs lexical search', async () => {
    const doc = await indexVideoTranscript(video, 'Rust & WASM 指南', transcript, 'https://youtube.com/watch?v=rust101');
    expect(doc.id).toBe('doc_youtube:rust101');
    expect(doc.cuesCount).toBe(3);

    const stats = await getKnowledgeStats();
    expect(stats.documentsCount).toBe(1);
    expect(stats.chunksCount).toBeGreaterThan(0);

    const searchHits = await searchKnowledgeChunks('memory safety');
    expect(searchHits.length).toBeGreaterThan(0);
    expect(searchHits[0]!.content).toContain('memory safety');
    expect(searchHits[0]!.videoTitle).toBe('Rust & WASM 指南');

    const titleHits = await searchKnowledgeChunks('WASM');
    expect(titleHits.length).toBeGreaterThan(0);
  });

  it('deletes document and its chunks', async () => {
    const doc = await indexVideoTranscript(video, 'Rust Tutorial', transcript);
    await deleteKnowledgeDocument(doc.id);

    const stats = await getKnowledgeStats();
    expect(stats.documentsCount).toBe(0);
    expect(stats.chunksCount).toBe(0);

    const searchHits = await searchKnowledgeChunks('Rust');
    expect(searchHits).toHaveLength(0);
  });

  it('replaces stale chunks, preserves createdAt, and supports zero chunks', async () => {
    const first = await indexVideoTranscript(video, 'First title', transcript);
    const firstChunk = await getKnowledgeChunk(`${first.id}_chunk_0`);
    expect(firstChunk).not.toBeNull();

    const emptyTranscript: Transcript = { ...transcript, cues: [] };
    const second = await indexVideoTranscript(video, 'Empty title', emptyTranscript);

    expect(second.createdAt).toBe(first.createdAt);
    expect(second.chunksCount).toBe(0);
    expect(await getKnowledgeChunk(`${first.id}_chunk_0`)).toBeNull();
    expect(await getKnowledgeDocument(first.id)).toEqual(second);
    expect(await getKnowledgeStats()).toEqual({ documentsCount: 1, chunksCount: 0 });
  });

  it('serializes concurrent rebuild and clear operations', async () => {
    const first = await indexVideoTranscript(video, 'Initial', transcript);
    const rebuild = indexVideoTranscript(video, 'Rebuilt', {
      ...transcript,
      cues: [{ idx: 9, fromMs: 0, toMs: 1000, content: 'rebuilt marker' }],
    });
    const clear = clearKnowledgeBase();
    await Promise.all([rebuild, clear]);

    expect(await getKnowledgeDocument(first.id)).toBeNull();
    expect(await getKnowledgeStats()).toEqual({ documentsCount: 0, chunksCount: 0 });
  });
});
