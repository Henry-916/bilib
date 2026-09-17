import { describe, expect, it } from 'vitest';
import {
  applyRelevanceGate,
  DEFAULT_MIN_LEXICAL_COVERAGE,
  informativeTerms,
  lexicalCoverage,
  reciprocalRankFusion,
  RRF_K,
} from './fusion';
import {
  chunkEmbeddingHash,
  DEFAULT_EMBEDDING_SETTINGS,
  isEmbeddingConfigured,
  normalizeEmbeddingSettings,
  resolveKnowledgeRetrievalSettings,
} from './embedding-profile';

describe('retrieval settings resolution', () => {
  it('defaults to lexical with an empty endpoint for settings written before Hybrid', () => {
    expect(resolveKnowledgeRetrievalSettings(undefined)).toEqual({ mode: 'lexical', embedding: DEFAULT_EMBEDDING_SETTINGS });
    expect(resolveKnowledgeRetrievalSettings({ autoIndex: true })).toEqual({ mode: 'lexical', embedding: DEFAULT_EMBEDDING_SETTINGS });
    expect(resolveKnowledgeRetrievalSettings({ autoIndex: false, retrievalMode: 'semantic' as never }).mode).toBe('lexical');
    expect(resolveKnowledgeRetrievalSettings({ autoIndex: false, retrievalMode: 'hybrid' }).mode).toBe('hybrid');
  });

  it('normalizes malformed embedding fields', () => {
    expect(
      normalizeEmbeddingSettings({
        baseURL: '  https://x.test/v1///  ',
        apiKey: ' k ',
        model: ' m ',
        dimensions: -5,
        batchSize: 0,
        minSimilarity: 7,
      }),
    ).toEqual({ baseURL: 'https://x.test/v1', apiKey: 'k', model: 'm', dimensions: 0, batchSize: 10, minSimilarity: 1 });
    expect(normalizeEmbeddingSettings({ dimensions: Number.NaN, batchSize: 1e9 } as never)).toMatchObject({
      dimensions: 0,
      batchSize: 256,
      minSimilarity: DEFAULT_EMBEDDING_SETTINGS.minSimilarity,
    });
  });

  it('treats an endpoint as configured only with an http(s) URL and a model', () => {
    const base = { ...DEFAULT_EMBEDDING_SETTINGS, baseURL: 'https://x.test/v1', model: 'm' };
    expect(isEmbeddingConfigured(base)).toBe(true);
    expect(isEmbeddingConfigured({ ...base, model: '' })).toBe(false);
    expect(isEmbeddingConfigured({ ...base, baseURL: 'file:///etc' })).toBe(false);
    expect(isEmbeddingConfigured({ ...base, baseURL: 'not a url' })).toBe(false);
  });

  it('fingerprints the embedded text, so a content or title change makes a vector stale', () => {
    const chunk = { videoTitle: 'Title', content: '[00:01] hello' };
    expect(chunkEmbeddingHash(chunk)).toBe(chunkEmbeddingHash({ ...chunk }));
    expect(chunkEmbeddingHash({ ...chunk, content: '[00:01] hello!' })).not.toBe(chunkEmbeddingHash(chunk));
    expect(chunkEmbeddingHash({ ...chunk, videoTitle: 'Renamed' })).not.toBe(chunkEmbeddingHash(chunk));
  });
});

describe('lexical coverage', () => {
  it('extracts topic terms: English words without stopwords, CJK bigrams without function characters', () => {
    expect(informativeTerms('how does garbage collection work in Java')).toEqual(['garbage', 'collection', 'work', 'java']);
    expect(informativeTerms('卷积神经网络的池化层')).toEqual(['卷积', '积神', '神经', '经网', '网络', '池化', '化层']);
    expect(informativeTerms('HTTP 与 HTTPS')).toEqual(['http', 'https']);
    expect(informativeTerms('的 了')).toEqual([]);
    expect(informativeTerms('奖励函数怎么设计')).toEqual(['奖励', '励函', '函数', '设计']);
  });

  it('is the bounded share of query units found in the chunk or its title', () => {
    const chunk = { content: '[00:05] 梯度下降沿着梯度的反方向更新参数', videoTitle: 'Gradient descent' };
    expect(lexicalCoverage('梯度下降', chunk)).toBe(1);
    // Units: gradient, 学, 习, 率 — only the title word matches.
    expect(lexicalCoverage('gradient 学习率', chunk)).toBeCloseTo(1 / 4, 5);
    expect(lexicalCoverage('区块链', chunk)).toBe(0);
  });

  it('does not let bigrams spanning two words sink an ordinary Chinese question', () => {
    const chunk = { content: '[03:10] 设计奖励函数时要避免奖励稀疏', videoTitle: 'Reinforcement learning' };
    // 强化学习中 | 奖励函数 | 设计: 6 of 11 characters are covered.
    expect(lexicalCoverage('强化学习中的奖励函数怎么设计', chunk)).toBeCloseTo(6 / 11, 5);
    expect(lexicalCoverage('强化学习中的奖励函数怎么设计', chunk)).toBeGreaterThanOrEqual(DEFAULT_MIN_LEXICAL_COVERAGE);
  });

  it('scores 1 when the query has no topic units, so the gate cannot drop every hit', () => {
    const chunk = { content: '트랜스포머 어텐션', videoTitle: '' };
    expect(lexicalCoverage('的', chunk)).toBe(1);
    expect(lexicalCoverage('트랜스포머', chunk)).toBe(1);
  });
});

describe('relevance gate', () => {
  it('keeps only candidates relevant on their own terms and can reject everything', () => {
    const gate = { minSimilarity: 0.5, minLexicalCoverage: 0.6 };
    const lexical = [
      { id: 'a', score: 30, coverage: 0.2 },
      { id: 'b', score: 10, coverage: 0.8 },
    ];
    const semantic = [
      { id: 'c', similarity: 0.7 },
      { id: 'a', similarity: 0.49 },
    ];
    expect(applyRelevanceGate(lexical, semantic, gate)).toEqual({
      lexical: [{ id: 'b', score: 10, coverage: 0.8 }],
      semantic: [{ id: 'c', similarity: 0.7 }],
    });
    // A no-answer query: best lexical hits only share stray characters and
    // the nearest vectors are far away. Nothing survives.
    const noAnswer = applyRelevanceGate(
      [{ id: 'x', score: 12, coverage: 0.25 }],
      [{ id: 'x', similarity: 0.31 }, { id: 'y', similarity: 0.2 }],
      gate,
    );
    expect(reciprocalRankFusion(noAnswer.lexical, noAnswer.semantic)).toEqual([]);
  });

  it('keeps lexical candidates that have no fresh vector yet, whatever their coverage', () => {
    const gate = { minSimilarity: 0.5, minLexicalCoverage: 0.6 };
    const lexical = [
      { id: 'unindexed', score: 5, coverage: 0.1, semanticallyIndexed: false },
      { id: 'indexed', score: 4, coverage: 0.1, semanticallyIndexed: true },
    ];
    expect(applyRelevanceGate(lexical, [], gate).lexical.map((candidate) => candidate.id)).toEqual(['unindexed']);
  });
});

describe('reciprocal rank fusion', () => {
  it('sums 1/(k+rank) across lists and deduplicates by id', () => {
    const fused = reciprocalRankFusion(
      [
        { id: 'a', score: 9, coverage: 1 },
        { id: 'b', score: 5, coverage: 0.7 },
        { id: 'a', score: 1, coverage: 0.6 },
      ],
      [
        { id: 'b', similarity: 0.9 },
        { id: 'c', similarity: 0.8 },
      ],
    );
    expect(fused.map((item) => item.id)).toEqual(['b', 'a', 'c']);
    const b = fused[0]!;
    expect(b).toMatchObject({ lexicalRank: 2, semanticRank: 1, similarity: 0.9, coverage: 0.7 });
    expect(b.rrf).toBeCloseTo(1 / (RRF_K + 2) + 1 / (RRF_K + 1), 10);
    // The duplicate "a" in the lexical list does not count twice.
    expect(fused[1]!.rrf).toBeCloseTo(1 / (RRF_K + 1), 10);
  });

  it('breaks ties deterministically regardless of input identity', () => {
    // x and y each appear once at rank 1 → equal RRF and equal best rank.
    const run = () =>
      reciprocalRankFusion([{ id: 'y', score: 1, coverage: 1 }], [{ id: 'x', similarity: 0.6 }]).map((item) => item.id);
    expect(run()).toEqual(['x', 'y']);
    expect(run()).toEqual(run());
    // Ranks within one list always differ, so list order is preserved.
    expect(
      reciprocalRankFusion([{ id: 'n', score: 1, coverage: 0.5 }, { id: 'm', score: 1, coverage: 0.5 }], []).map((item) => item.id),
    ).toEqual(['n', 'm']);
  });
});
