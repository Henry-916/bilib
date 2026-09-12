import { computeTranscriptFingerprint, type Cue, type Transcript, type VideoRef } from './transcript';
import type { Provider } from './messaging';
import { streamChat, type ChatMessage, LlmError } from '@/llm/openai-compat';

export const MAX_TRANSLATION_RETRIES = 2;

export interface BatchTranslateOptions {
  batchSize?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
  sourceLang?: string;
  originalFingerprint?: string;
}

export function buildTranslationPrompt(
  cuesChunk: Cue[],
  targetLang: string,
  contextCues: Cue[] = [],
): ChatMessage[] {
  const linesToTranslate = cuesChunk.map((c) => `[${c.idx}] ${c.content}`).join('\n');
  const userContent =
    contextCues.length > 0
      ? `Context lines (reference only, do not translate):\n` +
        contextCues.map((c) => `[CONTEXT] [${c.idx}] ${c.content}`).join('\n') +
        `\n\nLines to translate:\n` +
        linesToTranslate
      : linesToTranslate;

  const systemPrompt =
    `You are an expert subtitle translator. Translate the following video subtitle lines into ${targetLang}.\n` +
    `Preserve the exact line numbering format: [ID] Translated text\n` +
    `Do not merge, skip, or split lines. Provide natural, idiomatic translations matching the video context. Output only the numbered lines, no commentary.` +
    (contextCues.length > 0
      ? `\nLines marked as [CONTEXT] are for reference only. Do not translate or output [CONTEXT] lines; translate only the requested numbered lines.`
      : '');

  return [
    {
      role: 'system',
      content: systemPrompt,
    },
    {
      role: 'user',
      content: userContent,
    },
  ];
}

/**
 * Finds bounded immediate neighboring source cues from the batch for context reference.
 * The missing cues themselves are not included in the context set.
 */
export function findNeighborContextCues(missingCues: Cue[], batchCues: Cue[]): Cue[] {
  const missingIdxSet = new Set<number>(missingCues.map((c) => c.idx));
  const contextMap = new Map<number, Cue>();

  for (let i = 0; i < batchCues.length; i++) {
    const cue = batchCues[i]!;
    if (missingIdxSet.has(cue.idx)) {
      if (i > 0) {
        const prev = batchCues[i - 1]!;
        if (!missingIdxSet.has(prev.idx)) {
          contextMap.set(prev.idx, prev);
        }
      }
      if (i < batchCues.length - 1) {
        const next = batchCues[i + 1]!;
        if (!missingIdxSet.has(next.idx)) {
          contextMap.set(next.idx, next);
        }
      }
    }
  }

  return [...contextMap.values()].sort((a, b) => a.idx - b.idx);
}

export interface ParsedLine {
  idx: number;
  text: string;
}

export function parseTranslationLines(response: string): ParsedLine[] {
  const result: ParsedLine[] = [];
  const lines = response.split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*\[?(\d+)\]?[\.\:\s\-]+(.*)$/.exec(line);
    if (m && m[1]) {
      const idx = parseInt(m[1], 10);
      const text = (m[2] ?? '').trim();
      result.push({ idx, text });
    } else {
      const emptyMatch = /^\s*\[?(\d+)\]?\s*$/.exec(line);
      if (emptyMatch && emptyMatch[1]) {
        result.push({ idx: parseInt(emptyMatch[1], 10), text: '' });
      }
    }
  }
  return result;
}

export function parseTranslationResponse(response: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const item of parseTranslationLines(response)) {
    if (item.text) {
      map.set(item.idx, item.text);
    }
  }
  return map;
}

export function validateBatchResponse(
  requestedCues: Cue[],
  response: string,
): {
  valid: Map<number, string>;
  invalidCues: Cue[];
} {
  const requestedSet = new Set<number>(requestedCues.map((c) => c.idx));
  const parsedLines = parseTranslationLines(response);

  const entriesByIdx = new Map<number, string[]>();
  for (const item of parsedLines) {
    if (!requestedSet.has(item.idx)) {
      // Unknown ID: ignored, does not fulfill any requested cue
      continue;
    }
    const list = entriesByIdx.get(item.idx) ?? [];
    list.push(item.text);
    entriesByIdx.set(item.idx, list);
  }

  const valid = new Map<number, string>();
  const invalidCues: Cue[] = [];

  for (const cue of requestedCues) {
    const entries = entriesByIdx.get(cue.idx);
    if (!entries || entries.length === 0) {
      // Missing
      invalidCues.push(cue);
      continue;
    }
    if (entries.length > 1) {
      // Duplicate ID in response: ambiguous/invalid
      invalidCues.push(cue);
      continue;
    }
    const text = entries[0]!;
    if (text === '') {
      // Empty text
      invalidCues.push(cue);
      continue;
    }
    // Valid translation (even if identical to source text)
    valid.set(cue.idx, text);
  }

  return { valid, invalidCues };
}

export async function batchTranslate(
  provider: Provider,
  videoRef: VideoRef,
  cues: Cue[],
  targetLang: string,
  options: BatchTranslateOptions = {},
): Promise<Transcript> {
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const translatedCues: Cue[] = [];
  const total = cues.length;
  const fingerprint =
    options.originalFingerprint ?? computeTranscriptFingerprint(cues, options.sourceLang ?? '');

  if (total === 0) {
    return {
      tid: videoRef.tid,
      vid: videoRef.vid,
      source: 'translated',
      lang: targetLang,
      cues: [],
      fetchedAt: Date.now(),
      originalFingerprint: fingerprint,
    };
  }

  let totalValidatedUnique = 0;

  for (let i = 0; i < total; i += batchSize) {
    if (options.signal?.aborted) {
      throw new Error('Translation aborted');
    }

    const chunk = cues.slice(i, i + batchSize);
    const validatedInChunk = new Map<number, string>();
    let remainingToTranslate = [...chunk];

    const initialMessages = buildTranslationPrompt(remainingToTranslate, targetLang);
    const initialCompletion = await streamChat(provider, initialMessages, [], {
      signal: options.signal,
    });

    if (!initialCompletion.termination.ok) {
      throw new LlmError(
        `字幕翻译未完整完成（${initialCompletion.termination.message || initialCompletion.termination.reason}），已终止翻译。`,
      );
    }

    const initialResult = validateBatchResponse(remainingToTranslate, initialCompletion.content);
    for (const [idx, text] of initialResult.valid) {
      validatedInChunk.set(idx, text);
    }
    remainingToTranslate = initialResult.invalidCues;
    totalValidatedUnique += initialResult.valid.size;
    options.onProgress?.(totalValidatedUnique, total);

    let retryRound = 0;
    while (remainingToTranslate.length > 0 && retryRound < MAX_TRANSLATION_RETRIES) {
      if (options.signal?.aborted) {
        throw new Error('Translation aborted');
      }
      retryRound++;

      const contextCues = findNeighborContextCues(remainingToTranslate, chunk);
      const retryMessages = buildTranslationPrompt(remainingToTranslate, targetLang, contextCues);
      const retryCompletion = await streamChat(provider, retryMessages, [], {
        signal: options.signal,
      });

      if (!retryCompletion.termination.ok) {
        throw new LlmError(
          `字幕翻译重试未完整完成（${retryCompletion.termination.message || retryCompletion.termination.reason}），已终止翻译。`,
        );
      }

      const retryResult = validateBatchResponse(remainingToTranslate, retryCompletion.content);
      for (const [idx, text] of retryResult.valid) {
        validatedInChunk.set(idx, text);
      }
      remainingToTranslate = retryResult.invalidCues;
      totalValidatedUnique += retryResult.valid.size;
      options.onProgress?.(totalValidatedUnique, total);
    }

    if (remainingToTranslate.length > 0) {
      throw new LlmError(
        `字幕翻译重试耗尽，仍有 ${remainingToTranslate.length} 行字幕未成功翻译。`,
      );
    }

    for (const cue of chunk) {
      const content = validatedInChunk.get(cue.idx);
      if (!content) {
        throw new LlmError(`字幕翻译内部错误：缺少行 [${cue.idx}] 译文。`);
      }
      translatedCues.push({
        idx: cue.idx,
        fromMs: cue.fromMs,
        toMs: cue.toMs,
        content,
      });
    }
  }

  return {
    tid: videoRef.tid,
    vid: videoRef.vid,
    source: 'translated',
    lang: targetLang,
    cues: translatedCues,
    fetchedAt: Date.now(),
    originalFingerprint: fingerprint,
  };
}

