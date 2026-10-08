import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  createConversation,
  getConversation,
  listConversations,
  updateConversation,
  updateConversationTitleIfDefault,
  deleteConversation,
  deleteUnansweredConversations,
  deleteStaleDraftConversations,
  promoteDraftConversation,
  saveMessage,
  saveSummaryTurn,
  listMessages,
  getConversationMessageTexts,
  updateMessage,
  getConversationStats,
  normalizeConversationProjectIds,
  setConversationProjects,
  addConversationProject,
  removeConversationProject,
} from './conversations';
import { createProject } from './projects';
import {
  saveTranscriptToDB,
  loadTranscriptFromDB,
  getTranscriptsStats,
  purgeLegacyTranscriptRecords,
} from './transcripts';
import { dbGet, dbPut, dbTransaction, STORES } from '../db';
import type { ConversationMessage } from '../messaging';
import { computeTranscriptFingerprint, type Transcript } from '../transcript';

describe('IndexedDB repositories', () => {
  describe('conversations repository', () => {
    it('creates, retrieves, updates and lists conversations', async () => {
      const conv = await createConversation({
        video: { tid: 'youtube', vid: 'abc1234' },
        title: '测试视频问答',
      });

      expect(conv.id).toBeDefined();
      expect(conv.title).toBe('测试视频问答');
      expect(conv.videoKey).toBe('youtube:abc1234');

      const fetched = await getConversation(conv.id);
      expect(fetched?.id).toBe(conv.id);
      expect(fetched?.title).toBe('测试视频问答');

      const updated = await updateConversation(conv.id, { title: '修改后的标题' });
      expect(updated?.title).toBe('修改后的标题');

      const list = await listConversations('youtube:abc1234');
      expect(list.some((c) => c.id === conv.id)).toBe(true);

      const allList = await listConversations();
      expect(allList.length).toBeGreaterThan(0);
      expect(conv.projectIds).toEqual([]);
    });

    it('normalizes project IDs and manages validated conversation project scope atomically', async () => {
      const projectA = await createProject('Conversation A');
      const projectB = await createProject('Conversation B');
      const projectC = await createProject('Conversation C');
      expect(normalizeConversationProjectIds([projectA.id, projectA.id])).toEqual([projectA.id]);
      // A conversation belongs to at most one Project: a stored multi-Project
      // scope fails closed instead of picking one.
      expect(normalizeConversationProjectIds([projectA.id, projectB.id])).toEqual([]);
      // A corrupt entry fails the whole scope closed rather than repairing it.
      expect(normalizeConversationProjectIds([projectA.id, '  '])).toEqual([]);
      expect(normalizeConversationProjectIds([projectA.id, null])).toEqual([]);
      expect(normalizeConversationProjectIds([projectA.id, 4])).toEqual([]);
      expect(normalizeConversationProjectIds('project-a')).toEqual([]);

      const conversation = await createConversation({ projectIds: [projectA.id, projectA.id] });
      expect(conversation.projectIds).toEqual([projectA.id]);
      await expect(createConversation({ projectIds: [projectA.id, projectB.id] }))
        .rejects.toThrow('A conversation can belong to at most one project');
      expect((await setConversationProjects(conversation.id, [projectB.id]))?.projectIds).toEqual([projectB.id]);
      await expect(setConversationProjects(conversation.id, [projectB.id, projectA.id]))
        .rejects.toThrow('A conversation can belong to at most one project');
      // Joining another Project moves the conversation there.
      expect((await addConversationProject(conversation.id, projectC.id))?.projectIds).toEqual([projectC.id]);
      expect((await removeConversationProject(conversation.id, projectB.id))?.projectIds).toEqual([projectC.id]);
      await expect(createConversation({ projectIds: ['missing-project'] })).rejects.toThrow('Project not found');
      expect((await listConversations()).some((item) => item.projectIds?.includes('missing-project'))).toBe(false);
      await expect(setConversationProjects(conversation.id, ['missing-project'])).rejects.toThrow('Project not found');
      await expect(addConversationProject(conversation.id, 'missing-project')).rejects.toThrow('Project not found');
      expect((await getConversation(conversation.id))?.projectIds).toEqual([projectC.id]);
      expect((await removeConversationProject(conversation.id, projectC.id))?.projectIds).toEqual([]);
      expect(await setConversationProjects('missing-conversation', [projectA.id])).toBeNull();
      expect(await addConversationProject('missing-conversation', projectA.id)).toBeNull();
      expect(await removeConversationProject('missing-conversation', projectA.id)).toBeNull();
    });

    it('rejects malformed project IDs before creating a conversation', async () => {
      const countBefore = (await listConversations()).length;
      await expect(createConversation({ projectIds: null as unknown as string[] })).rejects.toThrow(
        'Project IDs must be an array of non-empty strings',
      );
      const sparseProjectIds = new Array<string>(1);
      await expect(createConversation({ projectIds: sparseProjectIds })).rejects.toThrow(
        'Project IDs must be an array of non-empty strings',
      );
      expect((await listConversations()).length).toBe(countBefore);
    });

    it('ignores runtime patch properties outside the conversation update allowlist', async () => {
      const project = await createProject('Patch project');
      const conversation = await createConversation({ title: 'Original title' });
      const unsafePatch = {
        title: 'Updated title',
        projectIds: [project.id],
        unexpected: 'must not persist',
      } as unknown as Parameters<typeof updateConversation>[1];

      const updated = await updateConversation(conversation.id, unsafePatch);

      expect(updated?.title).toBe('Updated title');
      expect(updated?.projectIds).toEqual([]);
      expect(await dbGet<{ projectIds?: unknown; unexpected?: unknown }>(STORES.conversations, conversation.id)).toEqual(
        expect.objectContaining({ projectIds: [], title: 'Updated title' }),
      );
      expect((await dbGet<{ unexpected?: unknown }>(STORES.conversations, conversation.id))?.unexpected).toBeUndefined();
    });

    it('atomically applies metadata and validated project scope updates', async () => {
      const project = await createProject('Atomic patch project');
      const conversation = await createConversation({ title: 'Original title' });

      const updated = await setConversationProjects(conversation.id, [project.id], { title: 'Updated title' });

      expect(updated).toMatchObject({ title: 'Updated title', projectIds: [project.id] });
      expect(await getConversation(conversation.id)).toMatchObject({ title: 'Updated title', projectIds: [project.id] });

      await expect(
        setConversationProjects(conversation.id, ['missing-project'], { title: 'Must not persist' }),
      ).rejects.toThrow('Project not found');
      expect(await getConversation(conversation.id)).toMatchObject({ title: 'Updated title', projectIds: [project.id] });

      await expect(
        setConversationProjects(
          conversation.id,
          [project.id, '  '] as string[],
          { title: 'Malformed project IDs' },
        ),
      ).rejects.toThrow('Project IDs must be an array of non-empty strings');
      expect(await getConversation(conversation.id)).toMatchObject({ title: 'Updated title', projectIds: [project.id] });

      const sparseProjectIds = new Array<string>(1);
      await expect(
        setConversationProjects(conversation.id, sparseProjectIds, { title: 'Sparse IDs must not persist' }),
      ).rejects.toThrow('Project IDs must be an array of non-empty strings');
      expect(await getConversation(conversation.id)).toMatchObject({ title: 'Updated title', projectIds: [project.id] });
    });

    it('ignores malformed patch values and preserves coherent video identity', async () => {
      const conversation = await createConversation({
        title: 'Original title',
        video: { tid: 'youtube', vid: 'original-video' },
      });
      const unsafePatch = {
        title: 123,
        scope: 'unsupported',
        video: { tid: 'unsupported', vid: '' },
        videoKey: 'youtube:another-video',
      } as unknown as Parameters<typeof updateConversation>[1];

      const updated = await updateConversation(conversation.id, unsafePatch);

      expect(updated).toMatchObject({
        title: 'Original title',
        scope: 'video',
        video: { tid: 'youtube', vid: 'original-video' },
        videoKey: 'youtube:original-video',
      });
      expect(await dbGet(STORES.conversations, conversation.id)).toEqual(
        expect.objectContaining({
          title: 'Original title',
          scope: 'video',
          video: { tid: 'youtube', vid: 'original-video' },
          videoKey: 'youtube:original-video',
        }),
      );
    });

    it('derives a matching video key for a valid video patch', async () => {
      const conversation = await createConversation({ video: { tid: 'youtube', vid: 'before' } });

      const updated = await updateConversation(conversation.id, {
        video: { tid: 'bilibili', vid: 'after' },
      });

      expect(updated?.video).toEqual({ tid: 'bilibili', vid: 'after' });
      expect(updated?.videoKey).toBe('bilibili:after');
    });

    it('does not update a soft-deleted conversation', async () => {
      const conversation = await createConversation({ title: 'Deleted title' });
      const deleted = { ...conversation, status: 'deleted' as const };
      await dbPut(STORES.conversations, deleted);

      expect(await updateConversation(conversation.id, { title: 'Should not persist' })).toBeNull();
      expect(await dbGet(STORES.conversations, conversation.id)).toEqual(deleted);
    });

    it('fails a corrupt durable project scope closed while keeping the record readable', async () => {
      const legacy = {
        id: 'legacy-conversation', title: 'Legacy', scope: 'video' as const,
        video: { tid: 'youtube' as const, vid: 'legacy-video' }, videoKey: 'youtube:legacy-video',
        createdAt: 1, updatedAt: 1, status: 'active' as const,
        projectIds: [ 'project-a', 'project-a', ' ', null, 3 ],
      };
      await dbPut(STORES.conversations, legacy);

      // A single malformed entry wipes the effective scope instead of yielding
      // the partially-valid list the writer could never have produced, and the
      // rest of the conversation stays readable.
      expect(await getConversation(legacy.id)).toMatchObject({
        id: legacy.id,
        title: 'Legacy',
        scope: 'video',
        video: { tid: 'youtube', vid: 'legacy-video' },
        videoKey: 'youtube:legacy-video',
        projectIds: [],
      });
      // Reading alone must not migrate or rewrite the stored record.
      expect((await dbGet<{ projectIds?: unknown }>(STORES.conversations, legacy.id))?.projectIds)
        .toEqual(['project-a', 'project-a', ' ', null, 3]);

      const message: ConversationMessage = {
        id: 'legacy-message', conversationId: legacy.id, turnId: 'legacy-turn', role: 'user',
        content: 'repair', status: 'complete', createdAt: 2,
      };
      await expect(saveMessage(message)).resolves.toBe(true);
      // An unrelated write reputs the record, so the corrupt scope is replaced by
      // the fail-closed empty scope rather than a partial repair.
      expect((await dbGet<{ projectIds?: unknown }>(STORES.conversations, legacy.id))?.projectIds).toEqual([]);
    });

    it('resolves missing or non-array durable project scope to an empty scope', async () => {
      const base = {
        title: 'Legacy shape', scope: 'global' as const, video: null, videoKey: null,
        createdAt: 1, updatedAt: 1, status: 'active' as const,
      };
      await dbPut(STORES.conversations, { ...base, id: 'legacy-null-projects', projectIds: null });
      await dbPut(STORES.conversations, { ...base, id: 'legacy-string-projects', projectIds: 'project-a' });
      await dbPut(STORES.conversations, { ...base, id: 'legacy-object-projects', projectIds: { 0: 'project-a' } });
      await dbPut(STORES.conversations, { ...base, id: 'legacy-missing-projects' });

      for (const id of [
        'legacy-null-projects',
        'legacy-string-projects',
        'legacy-object-projects',
        'legacy-missing-projects',
      ]) {
        expect(await getConversation(id)).toMatchObject({ id, title: 'Legacy shape', projectIds: [] });
        expect((await listConversations()).find((item) => item.id === id)?.projectIds).toEqual([]);
      }
    });

    it('fails closed for a single corrupt persisted item and deduplicates valid durable IDs', async () => {
      const base = {
        title: 'Durable scope', scope: 'global' as const, video: null, videoKey: null,
        createdAt: 1, updatedAt: 1, status: 'active' as const,
      };
      const sparse = new Array<unknown>(2);
      sparse[0] = 'project-a';
      const cases: Array<[string, unknown]> = [
        ['corrupt-number-item', ['valid-project', 42]],
        ['corrupt-null-item', ['valid-project', null]],
        ['corrupt-blank-item', ['valid-project', '   ']],
        ['corrupt-nested-item', [['valid-project']]],
        ['corrupt-sparse-array', sparse],
      ];
      for (const [id, projectIds] of cases) {
        await dbPut(STORES.conversations, { ...base, id, projectIds });
      }

      for (const [id] of cases) {
        // The valid entry is never exposed on its own.
        expect((await getConversation(id))?.projectIds).toEqual([]);
        expect((await listConversations()).find((item) => item.id === id)?.projectIds).toEqual([]);
      }

      await dbPut(STORES.conversations, {
        ...base, id: 'valid-duplicates', projectIds: ['project-a', 'project-a'],
      });
      expect((await getConversation('valid-duplicates'))?.projectIds).toEqual(['project-a']);
      expect((await listConversations()).find((item) => item.id === 'valid-duplicates')?.projectIds)
        .toEqual(['project-a']);

      // An unmigrated multi-Project scope is never narrowed on read.
      await dbPut(STORES.conversations, {
        ...base, id: 'legacy-multi-project', projectIds: ['project-a', 'project-b'],
      });
      expect((await getConversation('legacy-multi-project'))?.projectIds).toEqual([]);
      expect((await listConversations()).find((item) => item.id === 'legacy-multi-project')?.projectIds)
        .toEqual([]);
    });

    it('retains project scope across a fresh repository module load', async () => {
      const projectA = await createProject('Restart A');
      const conversation = await createConversation({ title: 'Restart scope' });
      const updated = await setConversationProjects(conversation.id, [projectA.id]);
      expect(updated).not.toBeNull();
      expect(updated!.projectIds).toEqual([projectA.id]);

      vi.resetModules();
      const freshConversations = await import('./conversations');
      const restored = await freshConversations.getConversation(conversation.id);
      expect(restored).not.toBeNull();
      expect(restored!.projectIds).toEqual([projectA.id]);
    });

    it('only auto-titles a conversation that still has the default title', async () => {
      const defaultConversation = await createConversation({});
      const titled = await updateConversationTitleIfDefault(defaultConversation.id, '自动标题');

      expect(titled?.title).toBe('自动标题');
      expect(await updateConversationTitleIfDefault(defaultConversation.id, '不应覆盖')).toBeNull();

      const manualConversation = await createConversation({ title: '手动标题' });
      expect(await updateConversationTitleIfDefault(manualConversation.id, '自动标题')).toBeNull();
      expect((await getConversation(manualConversation.id))?.title).toBe('手动标题');
    });

    it('promotes a draft once, naming it in the same write', async () => {
      const draft = await createConversation({ title: '新会话', draft: true });
      expect(draft.draft).toBe(true);

      const promoted = await promoteDraftConversation(draft.id, '模型起的标题');
      expect(promoted?.title).toBe('模型起的标题');
      expect(promoted?.draft).toBeUndefined();
      expect((await getConversation(draft.id))?.draft).toBeUndefined();

      // Already promoted: a second turn's promotion is a no-op.
      expect(await promoteDraftConversation(draft.id, '另一个标题')).toBeNull();
      expect((await getConversation(draft.id))?.title).toBe('模型起的标题');
    });

    it('promotes without renaming when no title is given', async () => {
      const draft = await createConversation({ title: '新会话', draft: true });
      const promoted = await promoteDraftConversation(draft.id, null);
      expect(promoted?.title).toBe('新会话');
      expect(promoted?.draft).toBeUndefined();
    });

    it('drops abandoned drafts with their messages, keeping recent drafts and real conversations', async () => {
      const abandoned = await createConversation({ title: '新会话', draft: true });
      const recent = await createConversation({ title: '新会话', draft: true });
      const real = await createConversation({ title: '真会话' });
      await saveMessage({
        id: 'draft-msg-1',
        conversationId: abandoned.id,
        turnId: 'turn-1',
        role: 'user',
        content: '你好',
        status: 'complete',
        createdAt: 1000,
      });
      const now = Date.now() + 2 * 60 * 60_000;
      await dbPut(STORES.conversations, { ...(await getConversation(recent.id))!, updatedAt: now - 1000 });

      const removed = await deleteStaleDraftConversations(60 * 60_000, now);

      expect(removed).toEqual([abandoned.id]);
      expect(await getConversation(abandoned.id)).toBeNull();
      expect(await listMessages(abandoned.id)).toHaveLength(0);
      expect(await getConversation(recent.id)).not.toBeNull();
      expect(await getConversation(real.id)).not.toBeNull();
    });

    it('sweeps conversations that never got an answer, sparing answered and recent ones', async () => {
      const empty = await createConversation({ title: '新会话' });
      const failedOnly = await createConversation({ title: '新会话' });
      const answered = await createConversation({ title: '有内容' });
      const interrupted = await createConversation({ title: '答了一半' });
      const fresh = await createConversation({ title: '刚建的' });
      const msg = (id: string, conversationId: string, role: 'user' | 'assistant', status: 'complete' | 'failed' | 'interrupted', content: string) =>
        saveMessage({ id, conversationId, turnId: `${id}-turn`, role, content, status, createdAt: 1000 });
      await msg('f-1', failedOnly.id, 'user', 'complete', '你好');
      await msg('f-2', failedOnly.id, 'assistant', 'failed', '');
      await msg('a-1', answered.id, 'user', 'complete', '问题');
      await msg('a-2', answered.id, 'assistant', 'complete', '回答');
      await msg('i-1', interrupted.id, 'user', 'complete', '问题');
      await msg('i-2', interrupted.id, 'assistant', 'interrupted', '答了一半');
      // Everything is an hour old except `fresh`, which stays inside the grace window.
      const now = Date.now() + 60 * 60_000;
      await dbPut(STORES.conversations, { ...(await getConversation(fresh.id))!, createdAt: now - 1000 });

      const removed = await deleteUnansweredConversations(10 * 60_000, now);

      expect(removed).toEqual(expect.arrayContaining([empty.id, failedOnly.id]));
      for (const kept of [answered.id, interrupted.id, fresh.id]) expect(removed).not.toContain(kept);
      expect(await getConversation(empty.id)).toBeNull();
      expect(await getConversation(failedOnly.id)).toBeNull();
      expect(await listMessages(failedOnly.id)).toHaveLength(0);
      expect(await getConversation(answered.id)).not.toBeNull();
      expect(await getConversation(interrupted.id)).not.toBeNull();
      expect(await getConversation(fresh.id)).not.toBeNull();
    });

    it('saves and lists messages with cascading delete', async () => {
      const conv = await createConversation({ title: '消息测试会话' });

      const msg1: ConversationMessage = {
        id: 'msg-1',
        conversationId: conv.id,
        turnId: 'turn-1',
        role: 'user',
        content: '你好，请总结这个视频',
        status: 'complete',
        createdAt: 1000,
      };

      const msg2: ConversationMessage = {
        id: 'msg-2',
        conversationId: conv.id,
        turnId: 'turn-1',
        role: 'assistant',
        content: '这是总结内容',
        status: 'complete',
        createdAt: 2000,
      };

      await saveMessage(msg1);
      await saveMessage(msg2);

      let messages = await listMessages(conv.id);
      expect(messages).toHaveLength(2);
      expect(messages[0]?.id).toBe('msg-1');
      expect(messages[1]?.id).toBe('msg-2');

      await updateMessage('msg-2', { content: '更新后的总结内容' });
      messages = await listMessages(conv.id);
      expect(messages[1]?.content).toBe('更新后的总结内容');

      const stats = await getConversationStats();
      expect(stats.conversationsCount).toBeGreaterThan(0);
      expect(stats.messagesCount).toBeGreaterThan(0);

      await deleteConversation(conv.id);
      const afterDel = await getConversation(conv.id);
      expect(afterDel).toBeNull();

      const messagesAfterDel = await listMessages(conv.id);
      expect(messagesAfterDel).toHaveLength(0);
    });

    it('saveSummaryTurn atomically saves user and assistant summary messages in a single transaction', async () => {
      const conv = await createConversation({ title: '总结原子保存' });

      const userMsg: ConversationMessage = {
        id: 'sum-user-1',
        conversationId: conv.id,
        turnId: 'turn-sum-1',
        role: 'user',
        kind: 'summary',
        content: '把这个视频总结成章节。',
        status: 'complete',
        createdAt: 1000,
      };

      const assistantMsg: ConversationMessage = {
        id: 'sum-asst-1',
        conversationId: conv.id,
        turnId: 'turn-sum-1',
        role: 'assistant',
        kind: 'summary',
        content: '## 章节 1\n## 章节 2',
        status: 'complete',
        createdAt: 2000,
      };

      const saved = await saveSummaryTurn(userMsg, assistantMsg);
      expect(saved).toBe(true);

      const messages = await listMessages(conv.id);
      expect(messages).toHaveLength(2);
      expect(messages[0]?.id).toBe('sum-user-1');
      expect(messages[0]?.kind).toBe('summary');
      expect(messages[1]?.id).toBe('sum-asst-1');
      expect(messages[1]?.kind).toBe('summary');
    });

    it('saveSummaryTurn aborts and writes zero messages if AbortSignal is already aborted', async () => {
      const conv = await createConversation({ title: '已取消总结' });
      const controller = new AbortController();
      controller.abort();

      const userMsg: ConversationMessage = {
        id: 'sum-user-aborted',
        conversationId: conv.id,
        turnId: 'turn-aborted',
        role: 'user',
        kind: 'summary',
        content: '把这个视频总结成章节。',
        status: 'complete',
        createdAt: 1000,
      };

      const assistantMsg: ConversationMessage = {
        id: 'sum-asst-aborted',
        conversationId: conv.id,
        turnId: 'turn-aborted',
        role: 'assistant',
        kind: 'summary',
        content: '## 章节',
        status: 'complete',
        createdAt: 2000,
      };

      const saved = await saveSummaryTurn(userMsg, assistantMsg, { signal: controller.signal });
      expect(saved).toBe(false);

      const messages = await listMessages(conv.id);
      expect(messages).toHaveLength(0);
    });

    it('saveSummaryTurn aborts and writes zero messages if ownership guard returns false', async () => {
      const conv = await createConversation({ title: '失去所有权总结' });

      const userMsg: ConversationMessage = {
        id: 'sum-user-disowned',
        conversationId: conv.id,
        turnId: 'turn-disowned',
        role: 'user',
        kind: 'summary',
        content: '把这个视频总结成章节。',
        status: 'complete',
        createdAt: 1000,
      };

      const assistantMsg: ConversationMessage = {
        id: 'sum-asst-disowned',
        conversationId: conv.id,
        turnId: 'turn-disowned',
        role: 'assistant',
        kind: 'summary',
        content: '## 章节',
        status: 'complete',
        createdAt: 2000,
      };

      const saved = await saveSummaryTurn(userMsg, assistantMsg, { owns: () => false });
      expect(saved).toBe(false);

      const messages = await listMessages(conv.id);
      expect(messages).toHaveLength(0);
    });

    it('saveSummaryTurn returns false and writes nothing if conversation does not exist', async () => {
      const userMsg: ConversationMessage = {
        id: 'sum-user-nonexistent',
        conversationId: 'non-existent-conv',
        turnId: 'turn-nonexistent',
        role: 'user',
        kind: 'summary',
        content: '把这个视频总结成章节。',
        status: 'complete',
        createdAt: 1000,
      };

      const assistantMsg: ConversationMessage = {
        id: 'sum-asst-nonexistent',
        conversationId: 'non-existent-conv',
        turnId: 'turn-nonexistent',
        role: 'assistant',
        kind: 'summary',
        content: '## 章节',
        status: 'complete',
        createdAt: 2000,
      };

      const saved = await saveSummaryTurn(userMsg, assistantMsg);
      expect(saved).toBe(false);
    });

    it('does not save a message for an unknown or temporary conversation id', async () => {
      const conversationId = 'temporary-conversation-id';
      const message: ConversationMessage = {
        id: 'orphan-message',
        conversationId,
        turnId: 'turn-orphan',
        role: 'user',
        content: '不应保存',
        status: 'complete',
        createdAt: Date.now(),
      };

      await expect(saveMessage(message)).resolves.toBe(false);
      expect(await listMessages(conversationId)).toEqual([]);
    });

    it('does not save a message after its conversation is deleted', async () => {
      const conversation = await createConversation({ title: '已删除会话' });
      await deleteConversation(conversation.id);

      const message: ConversationMessage = {
        id: 'deleted-conversation-message',
        conversationId: conversation.id,
        turnId: 'turn-deleted',
        role: 'assistant',
        content: '不应保存',
        status: 'failed',
        createdAt: Date.now(),
      };

      await expect(saveMessage(message)).resolves.toBe(false);
      expect(await listMessages(conversation.id)).toEqual([]);
    });

    it('saveMessage with an already-aborted guard never opens a write', async () => {
      const conversation = await createConversation({ title: '守卫预检会话' });
      const controller = new AbortController();
      controller.abort();

      const message: ConversationMessage = {
        id: 'guarded-preflight-assistant',
        conversationId: conversation.id,
        turnId: 'turn-guarded-preflight',
        role: 'assistant',
        content: '撤销已生效，不应保存',
        status: 'complete',
        createdAt: 1000,
      };

      await expect(saveMessage(message, { signal: controller.signal })).resolves.toBe(false);
      expect(await listMessages(conversation.id)).toEqual([]);
    });

    it('saveMessage with a never-aborted guard persists normally', async () => {
      const conversation = await createConversation({ title: '守卫在握会话' });
      const controller = new AbortController();

      const message: ConversationMessage = {
        id: 'guarded-live-assistant',
        conversationId: conversation.id,
        turnId: 'turn-guarded-live',
        role: 'assistant',
        content: '普通中断后的 terminal，照常保存',
        status: 'interrupted',
        createdAt: 1000,
      };

      await expect(saveMessage(message, { signal: controller.signal })).resolves.toBe(true);
      expect((await listMessages(conversation.id)).map((m) => m.id)).toEqual([
        'guarded-live-assistant',
      ]);
    });

    it('saveMessage whose guard aborts while its transaction is open persists nothing', async () => {
      // A conversation with an old `updatedAt` so a suppressed write is
      // detectable independently of clock resolution.
      const stale = {
        id: 'guard-race-conversation',
        title: '守卫竞态会话',
        scope: 'global' as const,
        video: null,
        videoKey: null,
        createdAt: 1,
        updatedAt: 1,
        status: 'active' as const,
        projectIds: [],
      };
      await dbPut(STORES.conversations, stale);

      const message: ConversationMessage = {
        id: 'guard-race-assistant',
        conversationId: stale.id,
        turnId: 'turn-guard-race',
        role: 'assistant',
        content: '撤销在提交前赢得事务',
        status: 'complete',
        createdAt: 1000,
      };

      // The deliberately delayed transaction: this never-idle cursor scan
      // holds the conversations store lock, so the guarded saveMessage parks
      // with a real IndexedDB transaction open and its lookup request
      // un-fired. Release is flag-controlled, never sleep-timed.
      let hold = true;
      let acquired: () => void = () => {};
      const lockHeld = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      const gate = dbTransaction<undefined>(
        [STORES.conversations],
        'readonly',
        (transaction, complete, fail) => {
          const store = transaction.objectStore(STORES.conversations);
          const scan = (): void => {
            const request = store.openCursor();
            request.onsuccess = () => {
              // Any cursor success means the gate transaction is active and
              // holds the store lock.
              acquired();
              const cursor = request.result;
              if (cursor) {
                if (hold) cursor.continue();
                else complete(undefined);
                return;
              }
              // End of store: keep re-opening so the transaction never goes
              // idle — and never commits its lock — while held.
              if (hold) scan();
              else complete(undefined);
            };
            request.onerror = () => fail(request.error ?? new Error('guard gate scan failed'));
          };
          scan();
        },
      );

      const controller = new AbortController();
      await lockHeld;
      const writing = saveMessage(message, { signal: controller.signal });
      // The revocation lands while the write is open but uncommitted — the
      // gate is still holding the lock, so the stalled lookup can never
      // complete first, and settling `writing` here proves the guard aborted
      // the blocked transaction itself, not some post-release path.
      controller.abort();
      await expect(writing).resolves.toBe(false);
      // Drain the gate only now that the guarded write has settled.
      hold = false;
      await gate;

      // Neither the message nor the conversation touch survives the abort.
      expect(await listMessages(stale.id)).toEqual([]);
      const stored = await dbGet<{ updatedAt?: number }>(STORES.conversations, stale.id);
      expect(stored?.updatedAt).toBe(1);
    });

    it('saveMessage whose guard aborts after the writes queue but before the commit persists nothing', async () => {
      // Same old-`updatedAt` probe shape: a rolled-back bump is detectable
      // independently of clock resolution.
      const stale = {
        id: 'guard-commit-window',
        title: '提交窗口会话',
        scope: 'global' as const,
        video: null,
        videoKey: null,
        createdAt: 1,
        updatedAt: 1,
        status: 'active' as const,
        projectIds: [],
      };
      await dbPut(STORES.conversations, stale);

      const message: ConversationMessage = {
        id: 'guard-window-assistant',
        conversationId: stale.id,
        turnId: 'turn-guard-window',
        role: 'assistant',
        content: '写入已排队，提交前被撤销',
        status: 'complete',
        createdAt: 1000,
      };

      const controller = new AbortController();
      let windowHits = 0;
      // Minimal test-only hook over the real IndexedDB objects: observe the
      // transaction's *last* queued write (the conversation bump). When that
      // request succeeds, `complete(true)` has already run and both puts are
      // in flight, but the physical commit has not happened yet — exactly
      // the window where a revocation must still win. saveMessage never
      // assigns onsuccess to its puts, so this observer owns a free request
      // slot without altering any production behavior.
      const originalPut = IDBObjectStore.prototype.put;
      const putSpy = vi
        .spyOn(IDBObjectStore.prototype, 'put')
        .mockImplementation(function (
          this: IDBObjectStore,
          value: unknown,
          key?: IDBValidKey,
        ) {
          const request = originalPut.call(this, value, key);
          if (
            this.name === STORES.conversations &&
            value !== null &&
            typeof value === 'object' &&
            (value as { id?: unknown }).id === stale.id
          ) {
            windowHits += 1;
            request.onsuccess = () => {
              controller.abort();
            };
          }
          return request;
        });

      let persisted: boolean;
      try {
        persisted = await saveMessage(message, { signal: controller.signal });
      } finally {
        putSpy.mockRestore();
      }

      // The hook fired exactly once (the writes were genuinely queued), the
      // guard stayed armed past the callback's complete(true), and the
      // revocation won the commit window: nothing persisted.
      expect(windowHits).toBe(1);
      expect(persisted).toBe(false);
      expect(await listMessages(stale.id)).toEqual([]);
      const stored = await dbGet<{ updatedAt?: number }>(STORES.conversations, stale.id);
      expect(stored?.updatedAt).toBe(1);
    });

    it('projects only message content for requested conversation IDs', async () => {
      expect(await getConversationMessageTexts([])).toEqual(new Map());

      const c1 = await createConversation({ title: '会话 1' });
      const c2 = await createConversation({ title: '会话 2' });
      const c3 = await createConversation({ title: '会话 3' });

      await saveMessage({
        id: 'msg-proj-1',
        conversationId: c1.id,
        turnId: 't1',
        role: 'user',
        content: '第一条消息内容',
        status: 'complete',
        createdAt: 10,
      });
      await saveMessage({
        id: 'msg-proj-2',
        conversationId: c1.id,
        turnId: 't2',
        role: 'assistant',
        content: '第二条回复内容',
        status: 'complete',
        createdAt: 20,
      });
      await saveMessage({
        id: 'msg-proj-3',
        conversationId: c2.id,
        turnId: 't3',
        role: 'user',
        content: '会话2的内容',
        status: 'complete',
        createdAt: 30,
      });

      const map = await getConversationMessageTexts([c1.id, c2.id, c3.id, 'non-existent-id']);
      expect(map.get(c1.id)).toEqual(['第一条消息内容', '第二条回复内容']);
      expect(map.get(c2.id)).toEqual(['会话2的内容']);
      expect(map.get(c3.id)).toEqual([]);
      expect(map.get('non-existent-id')).toEqual([]);

      // Deduplication of requested IDs works cleanly
      const dedupMap = await getConversationMessageTexts([c1.id, c1.id]);
      expect(dedupMap.get(c1.id)).toEqual(['第一条消息内容', '第二条回复内容']);
    });
  });

  describe('transcripts repository', () => {
    it('saves and loads transcripts in DB', async () => {
      const t: Transcript = {
        tid: 'youtube',
        vid: 'vid-999',
        lang: 'zh-CN',
        source: 'native',
        fetchedAt: Date.now(),
        cues: [
          { idx: 0, fromMs: 0, toMs: 1000, content: '第一句字幕' },
          { idx: 1, fromMs: 1000, toMs: 3000, content: '第二句字幕' },
        ],
      };

      await saveTranscriptToDB(t);
      const loaded = await loadTranscriptFromDB('youtube', 'vid-999', 'zh-CN');
      expect(loaded).not.toBeNull();
      expect(loaded?.cues).toHaveLength(2);
      expect(loaded?.cues[0]?.content).toBe('第一句字幕');

      const stats = await getTranscriptsStats();
      expect(stats.transcriptsCount).toBeGreaterThan(0);
    });

    it('keeps a zh-CN original and a zh-CN translation as separate records', async () => {
      // The two used to share the key `${videoKey}:${lang}`. On any Chinese
      // video that meant the captured original was served as the translation,
      // and translating one overwrote the original outright.
      const video = { tid: 'bilibili' as const, vid: 'BV1collide' };
      const original: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'native',
        fetchedAt: 1,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '原文' }],
      };
      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: 2,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '译文' }],
      };

      await saveTranscriptToDB(original);
      await saveTranscriptToDB(translated);

      expect((await loadTranscriptFromDB(video, undefined, 'zh-CN'))?.cues[0]?.content).toBe('原文');
      expect(
        (await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated'))?.cues[0]?.content,
      ).toBe('译文');
      // And without a language, the two kinds still do not bleed into each other.
      expect((await loadTranscriptFromDB(video))?.source).toBe('native');
      expect((await loadTranscriptFromDB(video, undefined, undefined, 'translated'))?.source).toBe(
        'translated',
      );
    });

    it('drops records written before the kind was part of the key', async () => {
      // Legacy rows are `${videoKey}:${lang}` with no `kind`. Translations used
      // to be stored with source 'native', so they cannot be told apart after
      // the fact — re-keying by `source` would present an old machine
      // translation as the publisher's own subtitles. They are dropped, and
      // nothing may resolve through them.
      const video = { tid: 'youtube' as const, vid: 'legacy-row' };
      await dbPut(STORES.transcripts, {
        id: 'youtube:legacy-row:zh-CN',
        videoKey: 'youtube:legacy-row',
        lang: 'zh-CN',
        transcript: {
          ...video,
          lang: 'zh-CN',
          source: 'native',
          fetchedAt: 1,
          cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '旧数据' }],
        },
        updatedAt: 1,
      });

      // Driven directly: in a real worker the purge runs on first access,
      // before any legacy row could be written after it.
      await purgeLegacyTranscriptRecords();

      expect(await dbGet(STORES.transcripts, 'youtube:legacy-row:zh-CN')).toBeNull();
      expect(await loadTranscriptFromDB(video, undefined, 'zh-CN')).toBeNull();
    });

    it('reports no translation when only an original was ever stored', async () => {
      const video = { tid: 'youtube' as const, vid: 'only-original' };
      await saveTranscriptToDB({
        ...video,
        lang: 'zh-CN',
        source: 'native',
        fetchedAt: 1,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '原文' }],
      });

      expect(await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated')).toBeNull();
    });

    it('loads translation when originalFingerprint matches expected fingerprint', async () => {
      const video = { tid: 'youtube' as const, vid: 'fp-match' };
      const sourceCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Original text' }];
      const fp = computeTranscriptFingerprint(sourceCues, 'en');

      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: Date.now(),
        originalFingerprint: fp,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '译文' }],
      };

      await saveTranscriptToDB(translated);

      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', fp);
      expect(loaded).not.toBeNull();
      expect(loaded?.cues[0]?.content).toBe('译文');
    });

    it('invalidates translation when source content or timing change produces different fingerprint', async () => {
      const video = { tid: 'youtube' as const, vid: 'fp-mismatch' };
      const oldCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Original text v1' }];
      const oldFp = computeTranscriptFingerprint(oldCues, 'en');

      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: Date.now(),
        originalFingerprint: oldFp,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '旧译文' }],
      };

      await saveTranscriptToDB(translated);

      // Modified cue content or timing produces a new fingerprint
      const updatedCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Original text v2 (edited)' }];
      const newFp = computeTranscriptFingerprint(updatedCues, 'en');
      expect(newFp).not.toBe(oldFp);

      // Loading with new fingerprint must return null (invalidated)
      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', newFp);
      expect(loaded).toBeNull();
    });

    it('treats legacy translation without fingerprint as untrusted and returns null without deleting storage', async () => {
      const video = { tid: 'youtube' as const, vid: 'legacy-translation' };
      const legacyId = 'youtube:legacy-translation:translated:zh-CN';

      await dbPut(STORES.transcripts, {
        id: legacyId,
        videoKey: 'youtube:legacy-translation',
        lang: 'zh-CN',
        kind: 'translated',
        transcript: {
          ...video,
          lang: 'zh-CN',
          source: 'translated',
          fetchedAt: 1,
          cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '无指纹旧译文' }],
        },
        updatedAt: 1,
      });

      const currentFp = computeTranscriptFingerprint([{ idx: 0, fromMs: 0, toMs: 1000, content: 'Hello' }], 'en');

      // Query with expected fingerprint must reject untrusted legacy row
      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', currentFp);
      expect(loaded).toBeNull();

      // Legacy row must NOT be deleted from storage
      const stillInDb = await dbGet(STORES.transcripts, legacyId);
      expect(stillInDb).not.toBeNull();
    });

    it('retains translation on identical refetch of same video and same cues', async () => {
      const video = { tid: 'youtube' as const, vid: 'reload-identical' };
      const cues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Identical cues' }];
      const fp1 = computeTranscriptFingerprint(cues, 'en');

      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: 100,
        originalFingerprint: fp1,
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '译文保持' }],
      };
      await saveTranscriptToDB(translated);

      // Reloading / refetching identical cues generates identical fingerprint
      const reloadedCues = [{ idx: 0, fromMs: 0, toMs: 1000, content: 'Identical cues' }];
      const fp2 = computeTranscriptFingerprint(reloadedCues, 'en');
      expect(fp2).toBe(fp1);

      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', fp2);
      expect(loaded).not.toBeNull();
      expect(loaded?.cues[0]?.content).toBe('译文保持');
    });

    it('saveTranscriptToDB commits and returns true when isCurrentOwner returns true', async () => {
      const video = { tid: 'youtube' as const, vid: 'owner-true' };
      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: Date.now(),
        originalFingerprint: 'fp-true',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '成功保存' }],
      };

      const committed = await saveTranscriptToDB(translated, () => true);
      expect(committed).toBe(true);

      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', 'fp-true');
      expect(loaded).not.toBeNull();
      expect(loaded?.cues[0]?.content).toBe('成功保存');
    });

    it('saveTranscriptToDB aborts and performs no committed write when isCurrentOwner returns false', async () => {
      const video = { tid: 'youtube' as const, vid: 'owner-false' };
      const translated: Transcript = {
        ...video,
        lang: 'zh-CN',
        source: 'translated',
        fetchedAt: Date.now(),
        originalFingerprint: 'fp-stale',
        cues: [{ idx: 0, fromMs: 0, toMs: 1000, content: '不应写入' }],
      };

      const committed = await saveTranscriptToDB(translated, () => false);
      expect(committed).toBe(false);

      const loaded = await loadTranscriptFromDB(video, undefined, 'zh-CN', 'translated', 'fp-stale');
      expect(loaded).toBeNull();
    });
  });
});
