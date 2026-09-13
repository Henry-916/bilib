import { describe, it, expect } from 'vitest';
import {
  exportToSrt,
  exportToVtt,
  exportToTxt,
  exportToMarkdown,
  exportToJson,
  exportBilingualToSrt,
  exportBilingualToMarkdown,
  exportBilingualToTxt,
  formatSrtTimestamp,
  formatVttTimestamp,
} from './transcript';
import { exportConversationMarkdown, exportConversationJson } from './conversation';
import type { Cue, Transcript, CueAlignment, TranscriptBundle } from '../transcript';
import type { Conversation, ConversationMessage } from '../messaging';

describe('export formatters', () => {
  const cues: Cue[] = [
    { idx: 0, fromMs: 1234, toMs: 5678, content: 'First subtitle' },
    { idx: 1, fromMs: 3661005, toMs: 3664500, content: 'Over an hour later' },
  ];

  it('formats SRT timestamp with comma and padded components', () => {
    expect(formatSrtTimestamp(1234)).toBe('00:00:01,234');
    expect(formatSrtTimestamp(3661005)).toBe('01:01:01,005');
  });

  it('formats WebVTT timestamp with dot', () => {
    expect(formatVttTimestamp(1234)).toBe('00:00:01.234');
    expect(formatVttTimestamp(3661005)).toBe('01:01:01.005');
  });

  it('exports valid SRT structure', () => {
    const srt = exportToSrt(cues);
    expect(srt).toContain('1\n00:00:01,234 --> 00:00:05,678\nFirst subtitle');
    expect(srt).toContain('2\n01:01:01,005 --> 01:01:04,500\nOver an hour later');
  });

  it('exports valid WebVTT structure', () => {
    const vtt = exportToVtt(cues);
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);
    expect(vtt).toContain('00:00:01.234 --> 00:00:05.678\nFirst subtitle');
  });

  it('exports TXT with and without timestamps', () => {
    const withTs = exportToTxt(cues, true);
    expect(withTs).toContain('[00:01] First subtitle');

    const withoutTs = exportToTxt(cues, false);
    expect(withoutTs).toBe('First subtitle\nOver an hour later');
  });

  it('exports transcript to Markdown', () => {
    const transcript: Transcript = {
      tid: 'youtube',
      vid: 'test-123',
      source: 'native',
      lang: 'en',
      fetchedAt: 1700000000000,
      cues,
    };

    const md = exportToMarkdown(transcript, { title: 'Test Video', url: 'https://youtube.com/watch?v=test-123' });
    expect(md).toContain('# Test Video');
    expect(md).toContain('https://youtube.com/watch?v=test-123');
    expect(md).toContain('- **`00:01`** First subtitle');

    const mdNoTs = exportToMarkdown(transcript, { title: 'Test Video', url: 'https://youtube.com/watch?v=test-123' }, false);
    expect(mdNoTs).toContain('- First subtitle');
    expect(mdNoTs).not.toContain('**`00:01`**');
  });

  it('exports conversation to Markdown and JSON', () => {
    const conversation: Conversation = {
      id: 'c-1',
      title: '关于架构的探讨',
      scope: 'video',
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
      status: 'active',
      projectIds: [],
    };

    const messages: ConversationMessage[] = [
      {
        id: 'm-1',
        conversationId: 'c-1',
        turnId: 't-1',
        role: 'user',
        content: '解释一下架构设计',
        status: 'complete',
        createdAt: 1700000000000,
      },
      {
        id: 'm-2',
        conversationId: 'c-1',
        turnId: 't-1',
        role: 'assistant',
        content: '这是分层架构...',
        status: 'complete',
        createdAt: 1700000001000,
      },
    ];

    const md = exportConversationMarkdown(conversation, messages, { title: '系统设计教程' });
    expect(md).toContain('# 会话记录: 关于架构的探讨');
    expect(md).toContain('### 👤 用户\n解释一下架构设计');
    expect(md).toContain('### 🤖 vSub Agent\n这是分层架构...');

    const json = exportConversationJson(conversation, messages);
    const parsed = JSON.parse(json);
    expect(parsed.conversation.id).toBe('c-1');
    expect(parsed.messages).toHaveLength(2);
  });

  it('preserves timing structure in SRT, VTT, and JSON regardless of timestamp settings', () => {
    const srt = exportToSrt(cues);
    expect(srt).toMatch(/\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}/);

    const vtt = exportToVtt(cues);
    expect(vtt).toMatch(/\d{2}:\d{2}:\d{2}\.\d{3} --> \d{2}:\d{2}:\d{2}\.\d{3}/);

    const transcriptObj: Transcript = {
      tid: 'youtube',
      vid: 'test-123',
      source: 'native',
      lang: 'en',
      cues,
      fetchedAt: 1700000000000,
    };
    const jsonStr = exportToJson(transcriptObj);
    const parsed = JSON.parse(jsonStr);
    expect(parsed.cues[0].fromMs).toBe(1234);
    expect(parsed.cues[0].toMs).toBe(5678);
  });

  it('exports bilingual subtitles to SRT and Markdown', () => {
    const alignments: CueAlignment[] = [
      {
        cueIdx: 0,
        originalCue: { idx: 0, fromMs: 0, toMs: 2000, content: 'Hello' },
        translatedCue: { idx: 0, fromMs: 0, toMs: 2000, content: '你好' },
      },
    ];

    const srt = exportBilingualToSrt(alignments);
    expect(srt).toContain('1\n00:00:00,000 --> 00:00:02,000\nHello\n你好');

    const txt = exportBilingualToTxt(alignments, false);
    expect(txt).toBe('Hello / 你好');

    const bundle: TranscriptBundle = {
      primary: {
        tid: 'youtube',
        vid: 'test',
        source: 'native',
        lang: 'en',
        cues: [alignments[0]!.originalCue],
        fetchedAt: 1700000000000,
      },
      targetLang: 'zh-CN',
      alignments,
    };

    const md = exportBilingualToMarkdown(bundle, { title: 'Bilingual Video' });
    expect(md).toContain('# Bilingual Video');
    expect(md).toContain('原语言: en · 目标语言: zh-CN');
    expect(md).toContain('- **`00:00`**');
    expect(md).toContain('**[en]** Hello');
    expect(md).toContain('**[zh-CN]** 你好');

    const mdNoTs = exportBilingualToMarkdown(bundle, { title: 'Bilingual Video' }, false);
    expect(mdNoTs).not.toContain('**`00:00`**');
    expect(mdNoTs).toContain('- **[en]** Hello');
    expect(mdNoTs).toContain('  - **[zh-CN]** 你好');

    const txtWithTs = exportBilingualToTxt(alignments, true);
    expect(txtWithTs).toBe('[00:00] Hello / 你好');
  });
});
