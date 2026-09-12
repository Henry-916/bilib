import type { Cue, Transcript, VideoRef } from './transcript';
import type { Provider } from './messaging';
import { streamChat, type ChatMessage, LlmError } from '@/llm/openai-compat';

export interface BatchTranslateOptions {
  batchSize?: number;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export function buildTranslationPrompt(cuesChunk: Cue[], targetLang: string): ChatMessage[] {
  const lines = cuesChunk.map((c) => `[${c.idx}] ${c.content}`).join('\n');
  return [
    {
      role: 'system',
      content:
        `You are an expert subtitle translator. Translate the following video subtitle lines into ${targetLang}.\n` +
        `Preserve the exact line numbering format: [ID] Translated text\n` +
        `Do not merge, skip, or split lines. Provide natural, idiomatic translations matching the video context. Output only the numbered lines, no commentary.`,
    },
    {
      role: 'user',
      content: lines,
    },
  ];
}

export function parseTranslationResponse(response: string): Map<number, string> {
  const map = new Map<number, string>();
  const lines = response.split('\n');
  for (const line of lines) {
    const m = /^\s*\[?(\d+)\]?[\.\:\s\-]+(.*)$/.exec(line);
    if (m && m[1] && m[2]) {
      const idx = parseInt(m[1], 10);
      const text = m[2].trim();
      if (text) {
        map.set(idx, text);
      }
    }
  }
  return map;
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

  if (total === 0) {
    return {
      tid: videoRef.tid,
      vid: videoRef.vid,
      source: 'translated',
      lang: targetLang,
      cues: [],
      fetchedAt: Date.now(),
    };
  }

  for (let i = 0; i < total; i += batchSize) {
    if (options.signal?.aborted) {
      throw new Error('Translation aborted');
    }

    const chunk = cues.slice(i, i + batchSize);
    const messages = buildTranslationPrompt(chunk, targetLang);

    const completion = await streamChat(provider, messages, [], {
      signal: options.signal,
    });

    if (!completion.termination.ok) {
      throw new LlmError(
        `字幕翻译未完整完成（${completion.termination.message || completion.termination.reason}），已终止翻译。`,
      );
    }

    const parsedMap = parseTranslationResponse(completion.content);

    for (const cue of chunk) {
      const content = parsedMap.get(cue.idx) || cue.content;
      translatedCues.push({
        idx: cue.idx,
        fromMs: cue.fromMs,
        toMs: cue.toMs,
        content,
      });
    }

    options.onProgress?.(translatedCues.length, total);
  }

  return {
    tid: videoRef.tid,
    vid: videoRef.vid,
    source: 'translated',
    lang: targetLang,
    cues: translatedCues,
    fetchedAt: Date.now(),
  };
}

