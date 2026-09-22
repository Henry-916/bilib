import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import type { Cue, VideoInfo } from '@/core/transcript';
import { computeTranscriptFingerprint } from '@/core/transcript';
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

    it('Fix 5: Reasoning body retains border-t border-subtle in default skin and removes it in exlibris', () => {
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '',
        reasoning: '思考中',
      };

      // 1. Default skin: exact string equality check
      let rDefault!: ReactTestRenderer;
      act(() => {
        rDefault = create(<ChatMessageBubble entry={entry} skin="default" />);
      });
      const bodyDefault = rDefault.root.findByProps({ 'data-testid': 'reasoning-body' });
      expect(bodyDefault.props.className).toBe(
        'max-h-40 overflow-y-auto whitespace-pre-wrap border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all text-fg-body',
      );

      // 2. Ex Libris skin: exact string equality check
      let rExlibris!: ReactTestRenderer;
      act(() => {
        rExlibris = create(<ChatMessageBubble entry={entry} skin="exlibris" />);
      });
      const bodyExlibris = rExlibris.root.findByProps({ 'data-testid': 'reasoning-body' });
      expect(bodyExlibris.props.className).toBe(
        'max-h-40 overflow-y-auto whitespace-pre-wrap px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all text-fg-body',
      );
      expect(bodyExlibris.props.className).not.toContain('border-t');
      expect(bodyExlibris.props.className).not.toContain('border-subtle');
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

    it('Fix 5: ToolStep details and confirm-section retain exact classes in default skin and removes top border in exlibris', () => {
      const toolWaiting: ToolRunDisplay = {
        id: 'tool-call-1',
        name: 'test_tool',
        args: '{"foo":"bar"}',
        status: 'confirm',
        display: '测试工具',
      };
      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '',
        tools: [toolWaiting],
      };

      // 1. Default skin: exact string equality checks
      let rDefault!: ReactTestRenderer;
      act(() => {
        rDefault = create(<ChatMessageBubble entry={entry} skin="default" />);
      });
      // status='confirm' sets waiting=true which auto-opens details via useEffect
      const detailsDefault = rDefault.root.findByProps({ 'data-testid': 'tool-step-details' });
      expect(detailsDefault.props.className).toBe(
        'space-y-1.5 border-t border-subtle px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all',
      );
      const confirmDefault = rDefault.root.findByProps({ 'data-testid': 'tool-confirm-section' });
      expect(confirmDefault.props.className).toBe(
        'border-t border-amber-200/80 p-2 dark:border-amber-800/80',
      );

      // 2. Ex Libris skin: exact string equality check
      let rExlibris!: ReactTestRenderer;
      act(() => {
        rExlibris = create(<ChatMessageBubble entry={entry} skin="exlibris" />);
      });
      const detailsExlibris = rExlibris.root.findByProps({ 'data-testid': 'tool-step-details' });
      expect(detailsExlibris.props.className).toBe(
        'space-y-1.5 px-3 pb-2 pt-1.5 font-mono text-meta leading-normal break-all',
      );
      expect(detailsExlibris.props.className).not.toContain('border-t');
      expect(detailsExlibris.props.className).not.toContain('border-subtle');

      const confirmExlibris = rExlibris.root.findByProps({ 'data-testid': 'tool-confirm-section' });
      expect(confirmExlibris.props.className).toBe('p-2');
      expect(confirmExlibris.props.className).not.toContain('border-t');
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

      // 1. One PlateCard rendered with reference-time-chip
      const plate = renderer.root.findByProps({ 'data-testid': 'plate-card' });
      expect(plate).toBeDefined();

      // Quote in PlateCard equals joined cue contents: "First line. Second line."
      const blockquote = plate.findByType('blockquote');
      expect(blockquote.props.children.join('')).toBe('“First line. Second line.”');

      // 2. Exactly 3 time chips in total (1 in PlateCard, 2 in Also footnote row)
      const allChips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(allChips).toHaveLength(3);

      // Footnote pills in Also row
      const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
      expect(alsoRow).toBeDefined();
      const footnoteChips = alsoRow.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(footnoteChips).toHaveLength(2);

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

      // Footnote pill for ref2 (PlateCard has ref1, Also row has ref2)
      const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
      const chip = alsoRow.findByProps({ 'data-testid': 'reference-time-chip' });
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

      // refNoOverlap becomes footnote pill in footnote-cites-row
      const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
      const chip = alsoRow.findByProps({ 'data-testid': 'reference-time-chip' });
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

    it('Fix 1 (P0): missing-ref.video URL-only and canonical-sourceId-only refs render clickable pills but no PlateCard or tip', async () => {
      const onRefTime = vi.fn();
      // URL-only matching ref (lacks ref.video)
      const urlOnlyRef: MessageReference = {
        id: 'url-only-ref',
        sourceId: 'custom-src',
        kind: 'video',
        title: 'URL Only Ref',
        url: 'https://example.com/v1',
        fromMs: 1000,
        toMs: 3000,
      };
      // Canonical-sourceId-only ref (lacks ref.video)
      const sourceIdOnlyRef: MessageReference = {
        id: 'source-id-only-ref',
        sourceId: 'source:video:generic:video-1',
        kind: 'video',
        title: 'Source ID Only Ref',
        url: 'https://example.com/other',
        fromMs: 3000,
        toMs: 6000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '严格身份来源测试',
        references: [urlOnlyRef, sourceIdOnlyRef],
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

      // Both render clickable chips
      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(chips).toHaveLength(2);

      // No hover card on focus
      act(() => {
        chips[0]!.props.onFocus();
      });
      expect(renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' })).toHaveLength(0);

      // Clicking works
      act(() => {
        chips[0]!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onRefTime).toHaveBeenCalledWith(urlOnlyRef);
    });

    it('Fix 2 (P0): passes sourceLang="en" and asserts GET_TRANSLATION includes exact nonempty-language fingerprint', async () => {
      const sendMock = vi.fn(async () => null);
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
        text: '测试 sourceLang 透传',
        references: [ref1],
      };

      await act(async () => {
        create(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
            sourceLang="en"
            targetLang="zh-CN"
          />
        );
      });

      const getCalls = (sendMock.mock.calls as unknown as Array<[{ type: string; [key: string]: unknown }]>).filter(
        (args) => args[0]?.type === 'GET_TRANSLATION',
      );
      expect(getCalls).toHaveLength(1);
      const query = getCalls[0]![0];
      const expectedFingerprint = computeTranscriptFingerprint(cuesSample, 'en');
      expect(query?.originalFingerprint).toBe(expectedFingerprint);
      expect(query?.targetLang).toBe('zh-CN');
    });

    it('Fix 3 (P1): quotation translation read clears translatedCues immediately when targetLang changes, preventing stale translation', async () => {
      let resolveSecondTranslation!: (val: any) => void;
      const secondTranslationPromise = new Promise((res) => {
        resolveSecondTranslation = res;
      });

      const sendMock = vi.fn(async (msg: { type: string; targetLang?: string }) => {
        if (msg.type === 'GET_TRANSLATION') {
          if (msg.targetLang === 'zh-CN') {
            return {
              tid: 'generic',
              vid: 'video-1',
              lang: 'zh-CN',
              cues: [{ idx: 0, fromMs: 1000, toMs: 3000, content: '中文译文一' }],
            };
          }
          if (msg.targetLang === 'ja') {
            return secondTranslationPromise;
          }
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
        text: '测试切语言无旧译文残留',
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
            sourceLang="en"
            targetLang="zh-CN"
          />
        );
        await Promise.resolve();
      });

      // Initial zh-CN translation is shown
      expect(renderer.root.findAllByType('p').some((p) => p.children?.includes('中文译文一'))).toBe(true);

      // Re-render with targetLang="ja" while second translation is pending
      act(() => {
        renderer.update(
          <ChatMessageBubble
            entry={entry}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
            sourceLang="en"
            targetLang="ja"
          />
        );
      });

      // Crucial assertion: prior zh-CN translation MUST NOT appear while ja request is in-flight
      expect(renderer.root.findAllByType('p').some((p) => p.children?.includes('中文译文一'))).toBe(false);

      // Now resolve ja
      await act(async () => {
        resolveSecondTranslation({
          tid: 'generic',
          vid: 'video-1',
          lang: 'ja',
          cues: [{ idx: 0, fromMs: 1000, toMs: 3000, content: '日本語訳' }],
        });
        await Promise.resolve();
      });

      expect(renderer.root.findAllByType('p').some((p) => p.children?.includes('日本語訳'))).toBe(true);
    });

    it('Fix 4 (P1): if references[0] is cross-video / non-quotable and a later ref is eligible, render ZERO PlateCards and all as pills', async () => {
      // First ref is cross-video (not quotable)
      const refCross: MessageReference = {
        id: 'ref-cross',
        sourceId: 'source-cross',
        kind: 'video',
        title: 'Cross Video',
        url: 'https://example.com/v-cross',
        video: { tid: 'generic', vid: 'other-video' },
        fromMs: 1000,
        toMs: 3000,
      };
      // Second ref is strictly quotable
      const refQuotable: MessageReference = {
        id: 'ref-quotable',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Quotable Video',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 3000,
        toMs: 6000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '首个引用不可引用测试',
        references: [refCross, refQuotable],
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

      // MUST render ZERO PlateCards per §3.3 primary hierarchy rule
      expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(0);

      // ALL references render as clickable pills
      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' });
      expect(chips).toHaveLength(2);
    });

    it('Fix 6 (P1) & Fix 7 (P1): semantic testids are on real visible elements, and focus-visible/aria-describedby accessibility are enforced', async () => {
      const refWithUrl: MessageReference = {
        id: 'ref-url',
        sourceId: 'source-1',
        kind: 'video',
        title: '带链接引用',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };
      const refWithoutUrl: MessageReference = {
        id: 'ref-nourl',
        sourceId: 'source-1',
        kind: 'video',
        title: '无链接引用',
        url: '',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 10000,
        toMs: 15000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '语义宿主与无障碍测试',
        references: [refWithUrl, refWithoutUrl],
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

      // Semantic testid check: PlateCard has real visible reference-title-link
      const plateTitleLink = renderer.root.findByProps({ 'data-testid': 'reference-title-link' });
      expect(plateTitleLink.type).toBe('a');
      expect(plateTitleLink.props.href).toBe('https://example.com/v1');

      // Footnote item carries reference-item and reference-title-text (since refWithoutUrl has no URL)
      const items = renderer.root.findAllByProps({ 'data-testid': 'reference-item' });
      expect(items.length).toBeGreaterThanOrEqual(2);

      const titleText = renderer.root.findByProps({ 'data-testid': 'reference-title-text' });
      expect(titleText.type).toBe('span');
      expect(titleText.props.children).toBe('无链接引用');

      // Accessibility: button has focus-visible styling
      const alsoRow = renderer.root.findByProps({ 'data-testid': 'footnote-cites-row' });
      const chip = alsoRow.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(chip.props.className).toContain('focus-visible:ring-1');

      // While not focused, aria-describedby is undefined
      expect(chip.props['aria-describedby']).toBeUndefined();

      // Focus -> aria-describedby connects to tooltip id
      act(() => {
        chip.props.onFocus();
      });
      const updatedChip = alsoRow.findByProps({ 'data-testid': 'reference-time-chip' });
      const tipCard = renderer.root.findByProps({ 'data-testid': 'cite-hover-card' });
      expect(updatedChip.props['aria-describedby']).toBe(tipCard.props.id);
      expect(tipCard.props.id).toMatch(/^cite-tip-.*-ref-nourl$/);
    });

    it('Fix 1 (Final): one-reference PlateCard exposes both reference-time-chip and plate-jump-button, and click invokes handler', async () => {
      const onRefTime = vi.fn();
      const ref1: MessageReference = {
        id: 'ref-single',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref Single',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };

      const entry: ChatEntryDisplay = {
        role: 'assistant',
        text: '单条可引用测试',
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
            onReferenceTime={onRefTime}
          />
        );
      });

      // Query BOTH contracts on visible elements
      const jumpWrapper = renderer.root.findByProps({ 'data-testid': 'plate-jump-button' });
      expect(jumpWrapper).toBeDefined();

      const timeChip = renderer.root.findByProps({ 'data-testid': 'reference-time-chip' });
      expect(timeChip).toBeDefined();
      expect(timeChip.type).toBe('button');
      expect(timeChip.props.children).toContain('00:01 - 00:03');

      // Click the real action
      act(() => {
        timeChip.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
      });
      expect(onRefTime).toHaveBeenCalledTimes(1);
      expect(onRefTime).toHaveBeenCalledWith(ref1);
    });

    it('Fix 2 (Final): tooltip DOM IDs are unique across multiple bubbles with identical reference ID, each aria-describedby points to own tooltip', async () => {
      const sharedRef: MessageReference = {
        id: 'identical-ref-id',
        sourceId: 'source-shared',
        kind: 'video',
        title: 'Shared Reference',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };

      // To make them render footnote pills, prepend a dummy ref to make sharedRef a second ref,
      // or supply a non-quotable first ref
      const nonQuotableRef: MessageReference = {
        id: 'non-quotable-ref',
        sourceId: 'source-other',
        kind: 'video',
        title: 'Other',
        url: 'https://example.com/other',
        video: { tid: 'generic', vid: 'other-video' },
        fromMs: 1000,
        toMs: 3000,
      };

      const entry1: ChatEntryDisplay = {
        role: 'assistant',
        text: '消息一',
        references: [nonQuotableRef, sharedRef],
      };
      const entry2: ChatEntryDisplay = {
        role: 'assistant',
        text: '消息二',
        references: [nonQuotableRef, sharedRef],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <div>
            <ChatMessageBubble
              entry={entry1}
              skin="exlibris"
              currentVideo={videoCurrent}
              currentCues={cuesSample}
            />
            <ChatMessageBubble
              entry={entry2}
              skin="exlibris"
              currentVideo={videoCurrent}
              currentCues={cuesSample}
            />
          </div>
        );
      });

      // Find the two chips corresponding to sharedRef
      const chips = renderer.root.findAllByProps({ 'data-testid': 'reference-time-chip' })
        .filter((c) => c.props.title === 'Shared Reference');
      expect(chips).toHaveLength(2);

      const chip1 = chips[0]!;
      const chip2 = chips[1]!;

      // Focus chip1
      act(() => {
        chip1.props.onFocus();
      });
      const tip1 = renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' });
      expect(tip1).toHaveLength(1);
      const tip1Id = tip1[0]!.props.id;
      expect(chip1.props['aria-describedby']).toBe(tip1Id);

      // Focus chip2
      act(() => {
        chip2.props.onFocus();
      });
      const tipsBoth = renderer.root.findAllByProps({ 'data-testid': 'cite-hover-card' });
      expect(tipsBoth).toHaveLength(2);
      const tip2Id = tipsBoth[1]!.props.id;
      expect(chip2.props['aria-describedby']).toBe(tip2Id);

      // Distinct IDs
      expect(tip1Id).not.toBe(tip2Id);
    });

    it('Fix 8 (P2): Ex Libris skin renders trusted reference hierarchy independently of raw cite markers (valid or forged)', async () => {
      const ref1: MessageReference = {
        id: 'ref-1',
        chunkId: 'c1',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref 1',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };

      // 1. Text with forged cite marker [[cite:forged-marker]]
      const entryForged: ChatEntryDisplay = {
        role: 'assistant',
        text: '包含伪造标记 [[cite:forged-marker]] 的文本',
        references: [ref1],
      };

      let renderer!: ReactTestRenderer;
      await act(async () => {
        renderer = create(
          <ChatMessageBubble
            entry={entryForged}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });

      // PlateCard MUST STILL render on Ex Libris skin!
      expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(1);

      // 2. Text with valid cite marker [[cite:c1]]
      const entryValid: ChatEntryDisplay = {
        role: 'assistant',
        text: '包含有效标记 [[cite:c1]] 的文本',
        references: [ref1],
      };

      await act(async () => {
        renderer.update(
          <ChatMessageBubble
            entry={entryValid}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });

      // PlateCard is still rendered
      expect(renderer.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(1);
    });

    it('Fix 9: concrete split cases for non-quotable references', async () => {
      const refBase: MessageReference = {
        id: 'ref-base',
        sourceId: 'source-1',
        kind: 'video',
        title: 'Ref Base',
        url: 'https://example.com/v1',
        video: { tid: 'generic', vid: 'video-1' },
        fromMs: 1000,
        toMs: 3000,
      };

      // Case A: cross-video (video tid/vid does not match)
      const refCross: MessageReference = {
        ...refBase,
        video: { tid: 'generic', vid: 'other-vid' },
      };
      let rA!: ReactTestRenderer;
      await act(async () => {
        rA = create(
          <ChatMessageBubble
            entry={{ role: 'assistant', text: 'A', references: [refCross] }}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });
      expect(rA.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(0);

      // Case B: no loaded transcript cues
      let rB!: ReactTestRenderer;
      await act(async () => {
        rB = create(
          <ChatMessageBubble
            entry={{ role: 'assistant', text: 'B', references: [refBase] }}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={[]}
          />
        );
      });
      expect(rB.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(0);

      // Case C: no overlapping cue in the specified time range
      const refNoOverlap: MessageReference = {
        ...refBase,
        fromMs: 90000,
        toMs: 99000,
      };
      let rC!: ReactTestRenderer;
      await act(async () => {
        rC = create(
          <ChatMessageBubble
            entry={{ role: 'assistant', text: 'C', references: [refNoOverlap] }}
            skin="exlibris"
            currentVideo={videoCurrent}
            currentCues={cuesSample}
          />
        );
      });
      expect(rC.root.findAllByProps({ 'data-testid': 'plate-card' })).toHaveLength(0);
    });
  });
});
