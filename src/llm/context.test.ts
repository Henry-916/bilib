import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@/core/messaging';
import type { Transcript, VideoInfo } from '@/core/transcript';

const getConversation = vi.fn();

vi.mock('@/core/repositories/conversations', async (importOriginal) => {
  // Keep the real `normalizeConversationProjectIds` so the resolver is tested
  // against the canonical scope semantics it delegates to, not a stub copy.
  const actual = await importOriginal<typeof import('@/core/repositories/conversations')>();
  return {
    ...actual,
    getConversation: (...args: unknown[]) => getConversation(...args),
    listConversations: vi.fn(),
    createConversation: vi.fn(),
    setConversationProjects: vi.fn(),
  };
});

import { resolveAgentExecutionContext } from './context';
import * as conversationRepository from '@/core/repositories/conversations';

const video: VideoInfo = {
  tid: 'bilibili',
  vid: '1_1',
  url: 'https://www.bilibili.com/video/BV1',
  title: 'A video',
  durationMs: 60_000,
};

const transcript: Transcript = {
  tid: 'bilibili',
  vid: '1_1',
  source: 'native',
  lang: 'zh-CN',
  fetchedAt: 0,
  cues: [{ idx: 0, fromMs: 0, toMs: 2_000, content: 'alpha one' }],
};

const activeVideo = { tabId: 7, video, transcript, currentMs: 5_000 };

const durable = (projectIds: unknown): Conversation =>
  ({
    id: 'conv-1',
    title: 'Conversation',
    scope: 'global',
    video: null,
    videoKey: null,
    createdAt: 1,
    updatedAt: 2,
    status: 'active',
    projectIds,
  }) as unknown as Conversation;

beforeEach(() => getConversation.mockReset());

describe('resolveAgentExecutionContext', () => {
  it('derives a single project from the durable conversation', async () => {
    getConversation.mockResolvedValue(durable(['p1']));
    await expect(resolveAgentExecutionContext({ conversationId: 'conv-1' })).resolves.toEqual({
      conversationId: 'conv-1',
      projectIds: ['p1'],
    });
    expect(getConversation).toHaveBeenCalledTimes(1);
    expect(getConversation).toHaveBeenCalledWith('conv-1');
  });

  it('derives the single project and drops duplicates', async () => {
    getConversation.mockResolvedValue(durable(['p2', 'p2']));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual(['p2']);
  });

  it('fails closed for a stored scope that names more than one project', async () => {
    getConversation.mockResolvedValue(durable(['p2', 'p1']));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual([]);
  });

  it('returns an empty scope for a durable conversation with no projects', async () => {
    getConversation.mockResolvedValue(durable([]));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual([]);
  });

  it('fails closed when the record is legacy and has no projectIds field', async () => {
    const legacy = { ...durable(['never-read']) } as Record<string, unknown>;
    delete legacy['projectIds'];
    getConversation.mockResolvedValue(legacy as unknown as Conversation);
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual([]);
  });

  it.each([
    ['null', null],
    ['a string', 'p1'],
    ['an object', { 0: 'p1' }],
    ['an array containing a non-string', ['p1', 42]],
    ['an array containing null', ['p1', null]],
    ['an array containing an empty string', ['p1', '   ']],
    ['a sparse array', (() => { const sparse = new Array<unknown>(2); sparse[0] = 'p1'; return sparse; })()],
    ['an array containing a nested array', [['p1']]],
  ])('fails closed for corrupt projectIds (%s)', async (_label, projectIds) => {
    getConversation.mockResolvedValue(durable(projectIds));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual([]);
  });

  it('fails a corrupt scope closed without discarding the rest of the context', async () => {
    getConversation.mockResolvedValue(durable(['valid-project', 42]));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1', activeVideo });
    expect(ctx).toEqual({ conversationId: 'conv-1', projectIds: [], activeVideo });
    // Resolving a corrupt scope must not migrate or rewrite the durable record.
    expect(vi.mocked(conversationRepository.setConversationProjects)).not.toHaveBeenCalled();
    expect(vi.mocked(conversationRepository.createConversation)).not.toHaveBeenCalled();
  });

  it('delegates scope resolution to the repository canonical normalizer', async () => {
    const canonical = vi.spyOn(conversationRepository, 'normalizeConversationProjectIds');
    getConversation.mockResolvedValue(durable(['p2', 'p2']));
    const ctx = await resolveAgentExecutionContext({ conversationId: 'conv-1' });
    expect(ctx.projectIds).toEqual(['p2']);
    expect(canonical).toHaveBeenCalledWith(['p2', 'p2']);
    canonical.mockRestore();
  });

  it('fails closed when the conversation is missing or deleted', async () => {
    getConversation.mockResolvedValue(null);
    const ctx = await resolveAgentExecutionContext({ conversationId: 'gone' });
    expect(ctx).toEqual({ conversationId: 'gone', projectIds: [] });
    expect(getConversation).toHaveBeenCalledWith('gone');
  });

  it('preserves activeVideo even when the conversation is missing', async () => {
    getConversation.mockResolvedValue(null);
    const ctx = await resolveAgentExecutionContext({ conversationId: 'gone', activeVideo });
    expect(ctx).toEqual({ conversationId: 'gone', projectIds: [], activeVideo });
  });

  it('preserves a null transcript inside activeVideo', async () => {
    getConversation.mockResolvedValue(durable(['p1']));
    const ctx = await resolveAgentExecutionContext({
      conversationId: 'conv-1',
      activeVideo: { ...activeVideo, transcript: null },
    });
    expect(ctx.activeVideo).toEqual({ ...activeVideo, transcript: null });
    expect(ctx.projectIds).toEqual(['p1']);
  });

  it('carries activeVideo without any conversationId and never touches the repository', async () => {
    const ctx = await resolveAgentExecutionContext({ activeVideo });
    expect(ctx).toEqual({ projectIds: [], activeVideo });
    expect(getConversation).not.toHaveBeenCalled();
  });

  it('ignores a blank conversationId instead of resolving the whole store', async () => {
    const ctx = await resolveAgentExecutionContext({ conversationId: '' });
    expect(ctx).toEqual({ projectIds: [] });
    expect('conversationId' in ctx).toBe(false);
    expect(getConversation).not.toHaveBeenCalled();
  });

  it('never accepts caller-supplied project IDs', async () => {
    getConversation.mockResolvedValue(durable(['durable-only']));
    const caller = {
      conversationId: 'conv-1',
      projectIds: ['injected'],
      activeVideo,
    } as Parameters<typeof resolveAgentExecutionContext>[0] & { projectIds: string[] };
    const ctx = await resolveAgentExecutionContext(caller);
    expect(ctx.projectIds).toEqual(['durable-only']);
    expect('projectIds' in caller).toBe(true);
  });
});
