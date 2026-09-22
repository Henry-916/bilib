import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import type { Cue, VideoInfo } from '@/core/transcript';
import { MarkdownMessage } from '@/entrypoints/sidepanel/MarkdownMessage';
import {
  ChatMessageBubble,
  ChatMessageList,
  Progress,
  Reasoning,
  ToolStep,
  Waiting,
  type ChatEntryDisplay,
  type ToolRunDisplay,
} from './ChatMessageBubble';

describe('ChatMessageBubble & display helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('User message rendering', () => {
    it('renders user text with user-message-bubble testid', () => {
      const entry: ChatEntryDisplay = {
        role: 'user',
        text: '你好，请帮我分析架构',
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      const bubble = renderer.root.findByProps({ 'data-testid': 'user-message-bubble' });
      expect(bubble).toBeDefined();
      expect(bubble.children.some((n: any) => n.props?.children === '你好，请帮我分析架构')).toBe(true);
    });

    it('renders user bubble with bg-surface-hover and rounded-[4px] without bg-accent when skin="exlibris"', () => {
      const entry: ChatEntryDisplay = {
        role: 'user',
        text: '这是中古藏书票风格的用户提问',
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} skin="exlibris" />);
      });

      const bubble = renderer.root.findByProps({ 'data-testid': 'user-message-bubble' });
      const inner = bubble.children[0] as any;
      expect(inner.props.className).toContain('rounded-[4px]');
      expect(inner.props.className).toContain('bg-surface-hover');
      expect(inner.props.className).not.toContain('bg-accent');
    });

    it('renders user attachments when present', () => {
      const entry: ChatEntryDisplay = {
        role: 'user',
        text: '这是截图',
        attachments: [
          { type: 'image', dataUrl: 'data:image/png;base64,123' },
        ],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      const img = renderer.root.findByType('img');
      expect(img.props.src).toBe('data:image/png;base64,123');
      expect(img.props.alt).toBe('截图');
    });
  });

  describe('Assistant message pending and waiting', () => {
    it('renders waiting indicator when entry is pending and idle', () => {
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '',
        pending: true,
        tools: [],
        references: [],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      const waiting = renderer.root.findByProps({ 'data-testid': 'waiting-indicator' });
      expect(waiting).toBeDefined();
      expect(waiting.findAll((n) => n.children?.includes('正在思考…')).length).toBeGreaterThan(0);
    });

    it('does not render waiting indicator when text has begun streaming', () => {
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '正在生成回答…',
        pending: true,
        tools: [],
        references: [],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'waiting-indicator' })).toHaveLength(0);
      const assistantBubble = renderer.root.findByProps({ 'data-testid': 'assistant-message-bubble' });
      expect(assistantBubble.findAll((n) => n.children?.includes('正在生成回答…')).length).toBeGreaterThan(0);
    });
  });

  describe('Reasoning display & toggle', () => {
    it('toggles reasoning body visibility on click when answering', () => {
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '最终回答',
        reasoning: '第一步思考，第二步思考',
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      // Answering is true, so initially collapsed
      expect(renderer.root.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(0);

      const toggle = renderer.root.findByProps({ 'data-testid': 'reasoning-toggle' });
      act(() => {
        toggle.props.onClick();
      });

      // Now open
      const body = renderer.root.findByProps({ 'data-testid': 'reasoning-body' });
      expect(body).toBeDefined();
      expect(body.children).toContain('第一步思考，第二步思考');

      // Click again to collapse
      act(() => {
        toggle.props.onClick();
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'reasoning-body' })).toHaveLength(0);
    });
  });

  describe('ToolStep & Confirm interaction', () => {
    it('renders tool step and invokes onConfirm with true on allow, false on reject', () => {
      const onConfirm = vi.fn();
      const tool: ToolRunDisplay = {
        id: 'tool-call-1',
        name: 'write_file',
        args: '{"path":"/foo.txt"}',
        status: 'confirm',
        display: '写入文件',
        write: true,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '',
        tools: [tool],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} onConfirm={onConfirm} />);
      });

      const toolStep = renderer.root.findByProps({ 'data-testid': 'tool-step' });
      expect(toolStep).toBeDefined();

      const allowBtn = renderer.root.findByProps({ 'data-testid': 'tool-confirm-allow' });
      const rejectBtn = renderer.root.findByProps({ 'data-testid': 'tool-confirm-reject' });

      act(() => {
        allowBtn.props.onClick();
      });
      expect(onConfirm).toHaveBeenCalledWith('tool-call-1', true);

      act(() => {
        rejectBtn.props.onClick();
      });
      expect(onConfirm).toHaveBeenCalledWith('tool-call-1', false);
    });
  });

  describe('Progress display', () => {
    it('renders progress bar when progress and pending are present', () => {
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '',
        pending: true,
        progress: { done: 2, total: 5 },
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      const progress = renderer.root.findByProps({ 'data-testid': 'progress-step' });
      expect(progress).toBeDefined();
      expect(progress.findAll((n) => n.children?.includes(' 段，共 ')).length).toBeGreaterThan(0);
    });
  });

  describe('References and default URL opening fallback', () => {
    it('renders references and clicking timestamp chip opens external URL when onReferenceTime is omitted', () => {
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const ref: MessageReference = {
        id: 'ref-1',
        sourceId: 'source:video:youtube:1',
        kind: 'video',
        title: '参考视频教程',
        url: 'https://example.com/watch?v=1',
        fromMs: 65000,
        toMs: 120000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '请参考此内容',
        references: [ref],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      const refSection = renderer.root.findByProps({ 'data-testid': 'reference-section' });
      expect(refSection).toBeDefined();

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      act(() => {
        chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });

      expect(tabsCreate).toHaveBeenCalledWith({ url: 'https://example.com/watch?v=1' });
    });

    it('Workspace mode: clicking Bilibili P2 timestamp chip opens canonical timestamped URL without seek', () => {
      const tabsCreate = vi.fn();
      const onSeek = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const refP2 = {
        id: 'ref-p2',
        sourceId: 'source:video:bilibili:BV1xx411c7mD_2',
        kind: 'video' as const,
        title: 'Bilibili P2',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        fromMs: 95500, // 95.5s -> 95s
        toMs: 150000,
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD_2' },
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '参考分P内容',
        references: [refP2],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            currentVideo={null}
            onSeek={onSeek}
          />,
        );
      });

      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      act(() => {
        chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });

      expect(onSeek).not.toHaveBeenCalled();
      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=95',
      });
    });

    it('Sidepanel mode: exact current P seeks while non-current P2 opens timestamped URL', () => {
      const tabsCreate = vi.fn();
      const onSeek = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const currentBiliP1 = {
        tid: 'bilibili' as const,
        vid: 'BV1xx411c7mD',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        title: 'P1 Active',
        durationMs: 600000,
      };

      const refP1 = {
        id: 'ref-p1',
        sourceId: 'source:video:bilibili:BV1xx411c7mD',
        kind: 'video' as const,
        title: 'Bilibili P1',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
        fromMs: 35000,
        toMs: 60000,
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD' },
      };

      const refP2 = {
        id: 'ref-p2',
        sourceId: 'source:video:bilibili:BV1xx411c7mD_2',
        kind: 'video' as const,
        title: 'Bilibili P2',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        fromMs: 82000,
        toMs: 120000,
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD_2' },
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '跨分P内容',
        references: [refP1, refP2],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            currentVideo={currentBiliP1}
            onSeek={onSeek}
          />,
        );
      });

      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(chips).toHaveLength(2);

      // Click P1 chip -> seek
      act(() => {
        chips[0]!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onSeek).toHaveBeenCalledWith(35000);
      expect(tabsCreate).not.toHaveBeenCalled();

      // Click P2 chip -> opens timestamped URL without seek
      onSeek.mockClear();
      act(() => {
        chips[1]!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onSeek).not.toHaveBeenCalled();
      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2&t=82',
      });
    });

    it('reference title link retains raw source URL without forced timestamp', () => {
      const tabsCreate = vi.fn();
      vi.stubGlobal('chrome', { tabs: { create: tabsCreate } });

      const refP2 = {
        id: 'ref-p2-title',
        sourceId: 'source:video:bilibili:BV1xx411c7mD_2',
        kind: 'video' as const,
        title: 'Bilibili P2 Title',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        fromMs: 82000,
        toMs: 120000,
        video: { tid: 'bilibili' as const, vid: 'BV1xx411c7mD_2' },
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '回答',
        references: [refP2],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} currentVideo={null} />);
      });

      const link = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
      expect(link.props.href).toBe('https://www.bilibili.com/video/BV1xx411c7mD?p=2');

      act(() => {
        link.props.onClick({ preventDefault: vi.fn() });
      });

      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      });
    });

    it('renders inline citation pill and hides legacy ReferenceList when [[cite:...]] is present in text', () => {
      const onReferenceTime = vi.fn();
      const ref: MessageReference = {
        id: 'knowledge:chunk-inline',
        chunkId: 'chunk-inline',
        sourceId: 'source:video:bilibili:BV1xx411c7mD',
        kind: 'video',
        title: 'P3 · 核心解析',
        url: 'https://example.com/watch?v=1',
        fromMs: 252000,
        toMs: 270000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '这是关于架构的讨论 [[cite:chunk-inline]]。',
        references: [ref],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            onReferenceTime={onReferenceTime}
          />,
        );
      });

      // Inline CitationPill is rendered
      const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
      expect(pill).toBeDefined();
      expect(pill.props.children).toBe('P3 · 04:12');

      // Legacy standalone ReferenceList is NOT rendered
      const refSection = renderer.root.findAllByProps({ 'data-testid': 'reference-section' });
      expect(refSection).toHaveLength(0);

      // Clicking pill invokes onReferenceTime
      act(() => {
        pill.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onReferenceTime).toHaveBeenCalledWith(ref);
    });

    it('renders legacy ReferenceList fallback when references exist but text has no [[cite:...]] markers', () => {
      const ref: MessageReference = {
        id: 'legacy-ref',
        sourceId: 'source:video:legacy',
        kind: 'video',
        title: '旧会话视频来源',
        url: 'https://example.com/legacy',
        fromMs: 10000,
        toMs: 20000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '这是旧会话回复，没有任何行内标记。',
        references: [ref],
      };

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageBubble entry={entry} />);
      });

      // Legacy reference-section MUST be rendered for backward compatibility
      const refSection = renderer.root.findByProps({ 'data-testid': 'reference-section' });
      expect(refSection).toBeDefined();

      // No inline citation pills rendered
      const pills = renderer.root.findAllByProps({ 'data-testid': 'citation-pill' });
      expect(pills).toHaveLength(0);
    });
  });

  describe('ChatMessageList', () => {
    it('renders multiple entries correctly', () => {
      const entries: ChatEntryDisplay[] = [
        { role: 'user', text: '问题一' },
        { role: 'assistant', text: '回答一' },
      ];

      let renderer!: ReactTestRenderer;
      act(() => {
        renderer = create(<ChatMessageList entries={entries} />);
      });

      expect(renderer.root.findAllByProps({ 'data-testid': 'user-message-bubble' })).toHaveLength(1);
      expect(renderer.root.findAllByProps({ 'data-testid': 'assistant-message-bubble' })).toHaveLength(1);
    });

    it('threads skin prop from ChatMessageList and ChatMessageBubble to MarkdownMessage', () => {
      const entries: ChatEntryDisplay[] = [
        { role: 'assistant', text: '回答内容' },
      ];

      let rendererDefault!: ReactTestRenderer;
      act(() => {
        rendererDefault = create(<ChatMessageBubble entry={entries[0]!} />);
      });
      const mdDefault = rendererDefault.root.findByType(MarkdownMessage);
      expect(mdDefault.props.skin).toBe('default');

      let rendererExlibris!: ReactTestRenderer;
      act(() => {
        rendererExlibris = create(<ChatMessageBubble entry={entries[0]!} skin="exlibris" />);
      });
      const mdExlibris = rendererExlibris.root.findByType(MarkdownMessage);
      expect(mdExlibris.props.skin).toBe('exlibris');

      let listRenderer!: ReactTestRenderer;
      act(() => {
        listRenderer = create(<ChatMessageList entries={entries} skin="exlibris" />);
      });
      const mdList = listRenderer.root.findByType(MarkdownMessage);
      expect(mdList.props.skin).toBe('exlibris');
    });
  });

  describe('Group 3 Ex Libris citation hierarchy & §3.3 / §3.3.1 contracts', () => {
    const videoCurrent: VideoInfo = {
      tid: 'generic',
      vid: 'video-1',
      title: 'Current Video',
      url: 'https://example.com/v1',
      durationMs: 300000,
    };

    const cuesSample: Cue[] = [
      { idx: 0, fromMs: 1000, toMs: 3000, content: 'First line.' },
      { idx: 1, fromMs: 3000, toMs: 6000, content: 'Second line.' },
      { idx: 2, fromMs: 10000, toMs: 15000, content: 'Third line.' },
      { idx: 3, fromMs: 20000, toMs: 25000, content: 'Fourth line.' },
    ];

    it('3.3.1 (a): 3 current-video refs with cues yields 1 PlateCard, 2 pills, and exact joined cue text', async () => {
      const ref1: MessageReference = {
        id: 'ref-1',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 1',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 6000,
      };
      const ref2: MessageReference = {
        id: 'ref-2',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 2',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 10000,
        toMs: 15000,
      };
      const ref3: MessageReference = {
        id: 'ref-3',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 3',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 20000,
        toMs: 25000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '这是关于视频的回答',
        references: [ref1, ref2, ref3],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });

      // 1. One PlateCard rendered
      const plate = renderer.root.findByProps({ 'data-testid': 'plate-card' });
      expect(plate).toBeDefined();

      // Quote in PlateCard equals joined cue contents: "First line. Second line."
      const blockquote = plate.findByType('blockquote');
      expect(blockquote.props.children.join('')).toBe('“First line. Second line.”');

      // 2. Exactly 2 footnote pills rendered in Also row
      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(chips).toHaveLength(2);

      // Also row header exists
      const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
      expect(alsoRow).toBeDefined();

      // Annotation line shows genuine cue count (cues 0, 1, 2, 3 = 4 cues)
      const annotation = renderer.root.findByProps({ 'data-testid': 'assistant-annotation-count' });
      expect(annotation.props.children.join('')).toBe('ANNOTATION · 4 CUES READ');
    });

    it('3.3.1 (b): cross-video / no transcript / no overlap yields no PlateCard or tip, but pills remain clickable', async () => {
      const onRefTime = vi.fn();
      const crossVideoRef: MessageReference = {
        id: 'cross-ref',
        sourceId: 'source-cross',
        kind: 'video',
        title: 'Cross Video',
        url: 'https://example.com/v-other',
        video: { tid: 'generic', vid: 'video-other' },
        fromMs: 50000,
        toMs: 60000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '来自跨视频引用的内容',
        references: [crossVideoRef],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
            onReferenceTime={onRefTime}
          />
        );
      });

      // No PlateCard
      expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(0);
      // No annotation count
      expect(renderer.root.findAllByProps({ 'data-testid': 'assistant-annotation-count' })).toHaveLength(0);

      // Footnote pill exists and is clickable
      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip).toBeDefined();

      act(() => {
        chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onRefTime).toHaveBeenCalledWith(crossVideoRef);

      // Hover / focus does not create tooltip
      act(() => {
        chip.props.onFocus();
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' })).toHaveLength(0);
    });

    it('3.3 (c): focus shows and blur hides hover/focus tooltip card for safely sourced footnote pill', async () => {
      const ref1: MessageReference = {
        id: 'ref-1',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 1',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };
      const ref2: MessageReference = {
        id: 'ref-2',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 2',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 10000,
        toMs: 15000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '两条引用',
        references: [ref1, ref2],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });

      // Footnote pill for ref2
      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' })).toHaveLength(0);

      // Focus -> tooltip card appears
      act(() => {
        chip.props.onFocus();
      });
      const tipCard = renderer.root.findByProps({ 'data-testid': 'cite-hover-card' });
      expect(tipCard).toBeDefined();
      expect(tipCard.props.className).toContain('backdrop-blur-[14px]');
      expect(tipCard.props.className).toContain('tip-in');
      expect(tipCard.findAll((n) => n.children?.includes('Third line.')).length).toBeGreaterThan(0);

      // Blur -> tooltip card vanishes
      act(() => {
        chip.props.onBlur();
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' })).toHaveLength(0);
    });

    it('3.5 (4): lack of source text leaves footnote pill clickable and tooltip card absent', async () => {
      const onRefTime = vi.fn();
      const ref1: MessageReference = {
        id: 'ref-1',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 1',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };
      // refNoOverlap has no overlapping cues in cuesSample
      const refNoOverlap: MessageReference = {
        id: 'ref-no-overlap',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref No Overlap',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 90000,
        toMs: 95000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '一条有原文一条无原文',
        references: [ref1, refNoOverlap],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
            onReferenceTime={onRefTime}
          />
        );
      });

      // ref1 becomes PlateCard
      expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(1);

      // refNoOverlap becomes footnote pill
      const chip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip).toBeDefined();

      // Focusing or hovering it produces no tooltip
      act(() => {
        chip.props.onFocus();
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' })).toHaveLength(0);

      // But it is clickable
      act(() => {
        chip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onRefTime).toHaveBeenCalledWith(refNoOverlap);
    });

    it('loads translated cues via GET_TRANSLATION and renders Chinese text in PlateCard', async () => {
      const sendMock = vi.fn(async (msg: { type: string; [key: string]: unknown }) => {
        if (msg.type === 'GET_TRANSLATION') {
          return {
            tid: 'generic',
            vid: 'video-1',
            lang: 'zh-CN',
            cues: [
              { idx: 0, fromMs: 1000, toMs: 3000, content: '第一行中文翻译。' },
            ],
          };
        }
        return null;
      });
      vi.stubGlobal('chrome', { runtime: { sendMessage: sendMock } });

      const ref1: MessageReference = {
        id: 'ref-1',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 1',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '带翻译的引用',
        references: [ref1],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
            targetLang="zh-CN"
          />
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      const plate = renderer.root.findByProps({ 'data-testid': 'plate-card' });
      expect(plate).toBeDefined();

      // Original English quote
      expect(plate.findByType('blockquote').props.children.join('')).toBe('“First line.”');

      // Translated Chinese quote rendered
      const zhParagraph = plate.findAllByType('p').find((p) => p.children?.includes('第一行中文翻译。'));
      expect(zhParagraph).toBeDefined();
    });
  });
});
