/**
 * Pure ranking logic for Hybrid retrieval: the lexical relevance signal,
 * the relevance gate, and Reciprocal Rank Fusion. No storage, no network,
 * fully deterministic.
 */

/** RRF damping constant from Cormack et al.; large k flattens rank differences. */
export const RRF_K = 60;

export interface RelevanceGateOptions {
  /** A semantic candidate must reach this cosine similarity. */
  minSimilarity: number;
  /** A lexical candidate must match this share of the query's informative terms. */
  minLexicalCoverage: number;
}

export const DEFAULT_MIN_LEXICAL_COVERAGE = 0.5;

/**
 * Function words that say nothing about topic. Kept deliberately short: it
 * only needs to stop "how does X work" from matching every chunk with "does".
 */
const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'do', 'does', 'for', 'from', 'how', 'i', 'in',
  'into', 'is', 'it', 'its', 'me', 'my', 'of', 'on', 'or', 'so', 'that', 'the', 'their', 'then', 'there',
  'these', 'this', 'to', 'up', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with',
  'you', 'your',
]);

/** CJK function characters that never carry topic on their own. */
const CJK_STOP_CHARS = new Set(['的', '了', '和', '与', '是', '在', '吗', '呢', '吧', '啊', '么', '把', '被', '就', '都', '也']);

/** CJK question and filler words; removed before bigrams are formed. Longest first. */
const CJK_STOP_WORDS = [
  '为什么', '怎么样', '有没有', '怎么', '什么', '如何', '为何', '哪些', '哪个', '是否', '能否', '可以',
  '一下', '一个', '这个', '那个', '这些', '那些', '我们', '你们', '他们', '请问', '应该', '需要',
];

/** One topic unit of a query: an ASCII word, or one CJK character with the bigrams that contain it. */
interface QueryUnit {
  alternatives: string[];
  /** ASCII words match whole words only, so "react" does not match "reactivity". */
  word?: boolean;
}

/**
 * Splits a query into topic units. CJK runs are cut at function words and
 * characters into segments; inside a segment every character is one unit,
 * matched through its neighbouring bigrams (a lone character through itself).
 * Without a dictionary a query cannot be segmented into words, so a bigram
 * spanning two words ("习中") must not count against the chunk on its own:
 * a character is covered as soon as any bigram it belongs to matches.
 */
function queryUnits(query: string): QueryUnit[] {
  const lower = query.toLowerCase();
  const units: QueryUnit[] = [];
  const seenWords = new Set<string>();
  for (const word of lower.match(/[a-z0-9_]+/g) ?? []) {
    if (ENGLISH_STOPWORDS.has(word) || seenWords.has(word)) continue;
    seenWords.add(word);
    units.push({ alternatives: [word], word: true });
  }
  for (let run of lower.match(/[一-龥]+/g) ?? []) {
    for (const word of CJK_STOP_WORDS) run = run.split(word).join(' ');
    const segments = [...run].map((char) => (CJK_STOP_CHARS.has(char) ? ' ' : char)).join('').split(' ');
    for (const segment of segments) {
      if (!segment) continue;
      if (segment.length === 1) {
        units.push({ alternatives: [segment] });
        continue;
      }
      for (let i = 0; i < segment.length; i++) {
        const alternatives: string[] = [];
        if (i > 0) alternatives.push(segment.slice(i - 1, i + 1));
        if (i < segment.length - 1) alternatives.push(segment.slice(i, i + 2));
        units.push({ alternatives });
      }
    }
  }
  return units;
}

/** Folds common English inflections so "tree" matches "trees" without matching "treehouse". */
function stemWord(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/**
 * Topic-bearing terms of a query: ASCII words minus stopwords, CJK bigrams
 * within each segment between function words (a lone CJK character counts as
 * itself), so "的池" and "怎么" never count.
 */
export function informativeTerms(query: string): string[] {
  return [...new Set(queryUnits(query).flatMap((unit) => unit.alternatives))];
}

/**
 * Share of the query's topic units found in the chunk text or its video
 * title. Unlike the lexical score it is bounded and length-independent, so it
 * can serve as a relevance threshold. A query with no topic units gives the
 * gate nothing to judge by and scores 1, leaving the lexical hit untouched.
 */
export function lexicalCoverage(query: string, chunk: { content: string; videoTitle: string }): number {
  const units = queryUnits(query);
  if (units.length === 0) return 1;
  const haystack = `${chunk.content}\n${chunk.videoTitle}`.toLowerCase();
  const words = new Set((haystack.match(/[a-z0-9_]+/g) ?? []).map(stemWord));
  let covered = 0;
  for (const unit of units) {
    const matched = unit.word
      ? words.has(stemWord(unit.alternatives[0]!))
      : unit.alternatives.some((term) => haystack.includes(term));
    if (matched) covered += 1;
  }
  return covered / units.length;
}

export interface LexicalCandidate {
  id: string;
  /** Production lexical score; only its order is used. */
  score: number;
  coverage: number;
  /**
   * False when the chunk has no fresh vector yet. The semantic side cannot
   * vouch for or against such a chunk, so the gate keeps it as lexical would.
   */
  semanticallyIndexed?: boolean;
}

export interface SemanticCandidate {
  id: string;
  similarity: number;
}

export interface FusedCandidate {
  id: string;
  rrf: number;
  lexicalRank: number | null;
  semanticRank: number | null;
  similarity: number | null;
  coverage: number | null;
}

/**
 * Relevance gate. Each list keeps only candidates that are relevant on its
 * own terms; a query where neither list keeps anything has no answer in
 * scope, and the caller returns nothing rather than the nearest chunks.
 */
export function applyRelevanceGate(
  lexical: readonly LexicalCandidate[],
  semantic: readonly SemanticCandidate[],
  options: RelevanceGateOptions,
): { lexical: LexicalCandidate[]; semantic: SemanticCandidate[] } {
  return {
    lexical: lexical.filter(
      (candidate) => candidate.semanticallyIndexed === false || candidate.coverage >= options.minLexicalCoverage,
    ),
    semantic: semantic.filter((candidate) => candidate.similarity >= options.minSimilarity),
  };
}

/**
 * Reciprocal Rank Fusion over two ranked lists (input order is the rank),
 * deduplicated by id. Ties break on the best individual rank, then on
 * similarity, then on lexical coverage, then on id, so the output order is a
 * pure function of the inputs.
 */
export function reciprocalRankFusion(
  lexical: readonly LexicalCandidate[],
  semantic: readonly SemanticCandidate[],
  k: number = RRF_K,
): FusedCandidate[] {
  const fused = new Map<string, FusedCandidate>();
  const entry = (id: string): FusedCandidate => {
    let current = fused.get(id);
    if (!current) {
      current = { id, rrf: 0, lexicalRank: null, semanticRank: null, similarity: null, coverage: null };
      fused.set(id, current);
    }
    return current;
  };
  lexical.forEach((candidate, index) => {
    const current = entry(candidate.id);
    if (current.lexicalRank !== null) return;
    current.lexicalRank = index + 1;
    current.coverage = candidate.coverage;
    current.rrf += 1 / (k + index + 1);
  });
  semantic.forEach((candidate, index) => {
    const current = entry(candidate.id);
    if (current.semanticRank !== null) return;
    current.semanticRank = index + 1;
    current.similarity = candidate.similarity;
    current.rrf += 1 / (k + index + 1);
  });
  const bestRank = (candidate: FusedCandidate) =>
    Math.min(candidate.lexicalRank ?? Number.POSITIVE_INFINITY, candidate.semanticRank ?? Number.POSITIVE_INFINITY);
  return [...fused.values()].sort(
    (a, b) =>
      b.rrf - a.rrf ||
      bestRank(a) - bestRank(b) ||
      (b.similarity ?? -2) - (a.similarity ?? -2) ||
      (b.coverage ?? -1) - (a.coverage ?? -1) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
