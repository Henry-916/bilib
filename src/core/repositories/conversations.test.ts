import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  createConversation,
  getConversation,
  listConversations,
  updateConversation,
  updateConversationTitleIfDefault,
  deleteConversation,
  saveMessage,
  listMessages,
  updateMessage,
  getConversationStats,
} from './conversations';
import {
  saveTranscriptToDB,
  loadTranscriptFromDB,
  getTranscriptsStats,
  purgeLegacyTranscriptRecords,
} from './transcripts';
import { dbGet, dbPut, STORES } from '../db';
import type { ConversationMessage } from '../messaging';
import type { Transcript } from '../transcript';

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
  });
});
