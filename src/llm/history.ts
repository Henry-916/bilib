import { estimateTokens } from '@/core/transcript';
import type { ChatMessage } from './openai-compat';

/** Conversation-history hygiene for the model's context window. */

/** Token budget for everything except the system prompt. */
export const HISTORY_TOKEN_BUDGET = 6_000;

/**
 * Drop a trailing assistant tool round that has not received every result.
 * Gateways commonly reject the next request when such a dangling round is
 * retained, so cut back to just before the incomplete assistant message.
 */
export function repairHistory(history: ChatMessage[]): ChatMessage[] {
  const index = lastToolCallIndex(history);
  if (index < 0) return history;

  const asked = history[index]!.tool_calls ?? [];
  const answered = new Set(
    history
      .slice(index + 1)
      .filter((message) => message.role === 'tool')
      .map((message) => message.tool_call_id),
  );

  return asked.every((call) => answered.has(call.id)) ? history : history.slice(0, index);
}

/** Keep whole user turns under `budget`, always retaining the newest turn. */
export function trimHistory(
  history: ChatMessage[],
  budget: number = HISTORY_TOKEN_BUDGET,
): ChatMessage[] {
  const turns = splitTurns(history);
  if (turns.length <= 1) return history;

  const kept: ChatMessage[][] = [];
  let total = 0;

  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!;
    const cost = turn.reduce((sum, message) => sum + messageTokens(message), 0);
    if (kept.length > 0 && total + cost > budget) break;
    kept.unshift(turn);
    total += cost;
  }

  return kept.flat();
}

function lastToolCallIndex(history: ChatMessage[]): number {
  for (let index = history.length - 1; index >= 0; index--) {
    const message = history[index]!;
    if (message.role === 'assistant' && (message.tool_calls?.length ?? 0) > 0) return index;
  }
  return -1;
}

/** Split at user messages so assistant/tool traffic stays with its turn. */
function splitTurns(history: ChatMessage[]): ChatMessage[][] {
  const turns: ChatMessage[][] = [];
  for (const message of history) {
    if (message.role === 'user' || turns.length === 0) turns.push([message]);
    else turns[turns.length - 1]!.push(message);
  }
  return turns;
}

/** Tool-call names and arguments are billed too; image parts get a rough cost. */
function messageTokens(message: ChatMessage): number {
  let text = '';
  let imageCount = 0;

  if (typeof message.content === 'string') {
    text = message.content;
  } else if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part.type === 'text') text += part.text;
      else if (part.type === 'image_url') imageCount++;
    }
  }

  for (const call of message.tool_calls ?? []) {
    text += call.function.name + call.function.arguments;
  }

  return estimateTokens(text) + imageCount * 1_000;
}
