import * as conversationRepository from '@/core/repositories/conversations';
import type { Transcript, VideoInfo } from '@/core/transcript';

/**
 * Durable context for one agent turn. Project scope is only ever read back from
 * the persisted conversation, never accepted from the caller or the model.
 */
export interface AgentExecutionContext {
  conversationId?: string;
  projectIds: string[];
  activeVideo?: {
    tabId: number;
    video: VideoInfo;
    transcript: Transcript | null;
    currentMs: number;
  };
}

export interface AgentExecutionContextInput {
  conversationId?: string;
  activeVideo?: AgentExecutionContext['activeVideo'];
}

/**
 * Reuse the repository's canonical fail-closed resolution instead of mirroring
 * its rules here. The durable read already applies it, so this is an
 * idempotent guard for any record that reaches the resolver unnormalized.
 */
function toProjectIds(value: unknown): string[] {
  return conversationRepository.normalizeConversationProjectIds(value);
}

/**
 * Resolve the durable execution context. The conversation is the single source
 * of truth for `projectIds`; a missing, deleted, or malformed record yields an
 * empty scope instead of a guessed one. A supplied `activeVideo` is always kept
 * because it describes the live tab, not persisted scope.
 */
export async function resolveAgentExecutionContext(
  input: AgentExecutionContextInput,
): Promise<AgentExecutionContext> {
  const context: AgentExecutionContext = { projectIds: [] };
  if (input.conversationId) context.conversationId = input.conversationId;
  if (input.activeVideo) context.activeVideo = input.activeVideo;
  if (!input.conversationId) return context;

  const conversation = await conversationRepository.getConversation(input.conversationId);
  context.projectIds = toProjectIds(conversation?.projectIds);
  return context;
}
