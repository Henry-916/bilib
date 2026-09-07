import { estimateTokens } from '@/core/transcript';
import type { ChatMessage } from './openai-compat';

/**
 * Conversation-history hygiene.
 *
 * The history lives in the service worker for as long as the panel's port is
 * open, and everything the agent does goes into it — including tool results,
 * which `get_transcript` can make 12k characters long. Left alone it grows
 * without bound and every one of those characters is re-sent on every
 * subsequent turn.
 *
 * Both functions here are pure so they can be tested without a browser.
 */

/**
 * Token budget for everything except the system prompt.
 *
 * Deliberately well under `INLINE_TOKEN_BUDGET` (12k, the inlined transcript):
 * on a short video both share the same request, and the transcript is the part
 * that must not be squeezed out.
 */
export const HISTORY_TOKEN_BUDGET = 6_000;

/**
 * Drops a trailing tool round that never completed.
 *
 * An aborted turn — the user hit Stop, or the panel sent a new message while
 * tools were still running — leaves an assistant message carrying `tool_calls`
 * with no matching `tool` replies after it. That is the exact shape most
 * gateways reject with a 400 on the *next* request, so the conversation would
 * be dead from then on. Cutting back to just before that assistant message
 * loses the abandoned round and nothing else.
 */
export function repairHistory(history: ChatMessage[]): ChatMessage[] {
  const idx = lastToolCallIndex(history);
  if (idx < 0) return history;

  const asked = history[idx]!.tool_calls ?? [];
  const answered = new Set(
    history
      .slice(idx + 1)
      .filter((m) => m.role === 'tool')
      .map((m) => m.tool_call_id),
  );

  return asked.every((call) => answered.has(call.id)) ? history : history.slice(0, idx);
}

/**
 * Keeps the history under `budget`, dropping whole turns from the oldest end.
 *
 * Turns, not messages: an assistant message with `tool_calls` and its `tool`
 * replies must leave together, or the survivors reference a call that is no
 * longer there — the same 400 `repairHistory` guards against. The most recent
 * turn is always kept whatever it costs; the alternative is answering with no
 * idea what was just asked.
 */
export function trimHistory(
  history: ChatMessage[],
  budget: number = HISTORY_TOKEN_BUDGET,
): ChatMessage[] {
  const turns = splitTurns(history);
  if (turns.length <= 1) return history;

  const kept: ChatMessage[][] = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const cost = turns[i]!.reduce((sum, m) => sum + messageTokens(m), 0);
    if (kept.length > 0 && total + cost > budget) break;
    kept.unshift(turns[i]!);
    total += cost;
  }

  return kept.flat();
}

/** Index of the last assistant message that asked for tools, or -1. */
function lastToolCallIndex(history: ChatMessage[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0) return i;
  }
  return -1;
}

/**
 * Splits into turns: each starts at a user message and runs to the next one.
 * Anything before the first user message (there should be nothing) rides along
 * with the first turn rather than being silently dropped.
 */
function splitTurns(history: ChatMessage[]): ChatMessage[][] {
  const turns: ChatMessage[][] = [];
  for (const message of history) {
    if (message.role === 'user' || turns.length === 0) turns.push([message]);
    else turns[turns.length - 1]!.push(message);
  }
  return turns;
}

/** Tool call arguments are billed too, so they are counted here. */
function messageTokens(message: ChatMessage): number {
  let text = message.content ?? '';
  for (const call of message.tool_calls ?? []) {
    text += call.function.name + call.function.arguments;
  }
  return estimateTokens(text);
}
