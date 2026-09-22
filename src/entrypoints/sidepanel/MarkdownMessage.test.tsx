import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { MessageReference } from '@/core/references';
import { MarkdownMessage, getCodeLanguage } from './MarkdownMessage';

const mockRef = (overrides: Partial<MessageReference> = {}): MessageReference => ({
  id: 'knowledge:chunk-1',
  chunkId: 'chunk-1',
  kind: 'video',
  sourceId: 'source-1',
  title: 'P3 · 架构设计',
  url: 'https://example.com/video',
  fromMs: 252000,
  toMs: 270000,
  ...overrides,
});

describe('getCodeLanguage', () => {
  it('extracts the language from a fenced code class', () => {
    expect(getCodeLanguage('language-typescript')).toBe('typescript');
  });

  it('handles extra classes and untagged code blocks', () => {
    expect(getCodeLanguage('foo language-python bar')).toBe('python');
    expect(getCodeLanguage()).toBe('code');
  });
});

describe('MarkdownMessage timestamps and seeking', () => {
  it('renders interactive TimestampButton when onSeek is provided and seeks on click', () => {
    const onSeek = vi.fn();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<MarkdownMessage content="视频在 [01:23] 处讨论了架构" onSeek={onSeek} />);
    });

    const buttons = renderer.root.findAllByType('button');
    const timestampBtn = buttons.find((b) => b.props.title === '点击跳转至 01:23');
    expect(timestampBtn).toBeDefined();

    act(() => {
      timestampBtn!.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });

    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenCalledWith(83000);
  });

  it('renders non-interactive span without clickable action when onSeek is omitted', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<MarkdownMessage content="视频在 [01:23] 处讨论了架构" />);
    });

    const buttons = renderer.root.findAllByType('button');
    const timestampBtn = buttons.find((b) => b.props.title === '点击跳转至 01:23');
    expect(timestampBtn).toBeUndefined();

    const span = renderer.root.findByProps({ 'data-testid': 'non-interactive-timestamp' });
    expect(span).toBeDefined();
    expect(span.children).toContain('01:23');
    expect(span.props.onClick).toBeUndefined();
  });
});

describe('MarkdownMessage inline citations', () => {
  it('renders CitationPill when model outputs [[cite:<id>]] matching a trusted reference', () => {
    const ref = mockRef({ chunkId: 'chunk-1', title: 'P3 · 核心概念', fromMs: 252000 });
    const onReferenceClick = vi.fn();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="这是架构核心 [[cite:chunk-1]] 说明。"
          references={[ref]}
          onReferenceClick={onReferenceClick}
        />,
      );
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    expect(pill).toBeDefined();
    expect(pill.props.children).toBe('P3 · 04:12');

    act(() => {
      pill.props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() });
    });
    expect(onReferenceClick).toHaveBeenCalledTimes(1);
    expect(onReferenceClick).toHaveBeenCalledWith(ref);
  });

  it('silently drops citations whose id is not in the trusted references set', () => {
    const trustedRef = mockRef({ chunkId: 'chunk-real' });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="尝试引用未授权的 chunk [[cite:chunk-untrusted]] 内容。"
          references={[trustedRef]}
        />,
      );
    });

    const pills = renderer.root.findAllByProps({ 'data-testid': 'citation-pill' });
    expect(pills).toHaveLength(0);
  });

  it('silently drops citations when references array is empty or undefined', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="这是伪造的标记 [[cite:forged-id]] 句子。"
          references={[]}
        />,
      );
    });

    const pills = renderer.root.findAllByProps({ 'data-testid': 'citation-pill' });
    expect(pills).toHaveLength(0);
  });

  it('renders multiple inline citations in the same sentence', () => {
    const ref1 = mockRef({ id: 'ref-1', chunkId: 'c1', title: 'P1 · 基础', fromMs: 60000 });
    const ref2 = mockRef({ id: 'ref-2', chunkId: 'c2', title: 'P2 · 进阶', fromMs: 120000 });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="第一部分 [[cite:c1]] 与第二部分 [[cite:c2]] 相结合。"
          references={[ref1, ref2]}
        />,
      );
    });

    const pills = renderer.root.findAllByProps({ 'data-testid': 'citation-pill' });
    expect(pills).toHaveLength(2);
    expect(pills[0]!.props.children).toBe('P1 · 01:00');
    expect(pills[1]!.props.children).toBe('P2 · 02:00');
  });

  it('renders both timestamp button and citation pill when mixed in content', () => {
    const onSeek = vi.fn();
    const ref = mockRef({ chunkId: 'chunk-1', title: 'P3', fromMs: 252000 });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="视频在 [01:23] 讨论了该功能，背景知识见 [[cite:chunk-1]]。"
          references={[ref]}
          onSeek={onSeek}
        />,
      );
    });

    const timestampBtn = renderer.root.findAllByType('button').find((b) => b.props.title === '点击跳转至 01:23');
    expect(timestampBtn).toBeDefined();

    const citationPill = renderer.root.findByProps({ 'data-testid': 'citation-pill' });
    expect(citationPill).toBeDefined();
    expect(citationPill.props.children).toBe('P3 · 04:12');
  });

  it('drops forged markdown link targeting #cite: without plugin attribute', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <MarkdownMessage
          content="这是伪造的普通 Markdown 链接 [点击](#cite:fake)。"
          references={[]}
        />,
      );
    });

    const pills = renderer.root.findAllByProps({ 'data-testid': 'citation-pill' });
    expect(pills).toHaveLength(0);
    // Does not render as a functional link either
    const links = renderer.root.findAllByType('a');
    expect(links).toHaveLength(0);
  });
});

describe('MarkdownMessage skin and border-b boundary regression', () => {
  const sampleMarkdown = [
    '# 一级标题',
    '',
    '| 表头 1 | 表头 2 |',
    '| --- | --- |',
    '| 单元格 1 | 单元格 2 |',
    '',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');

  it('renders h1, th, td, and code-card header containing border-b when skin is omitted (default)', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<MarkdownMessage content={sampleMarkdown} />);
    });

    const h1 = renderer.root.findByType('h1');
    expect(h1.props.className).toContain('border-b');

    const ths = renderer.root.findAllByType('th');
    expect(ths.length).toBeGreaterThan(0);
    for (const th of ths) {
      expect(th.props.className).toContain('border-b');
    }

    const tds = renderer.root.findAllByType('td');
    expect(tds.length).toBeGreaterThan(0);
    for (const td of tds) {
      expect(td.props.className).toContain('border-b');
    }

    const copyBtn = renderer.root.findByProps({ 'aria-label': '复制代码' });
    const codeCardHeader = copyBtn.parent!;
    expect(codeCardHeader.props.className).toContain('border-b');
  });

  it('omits border-b from h1, th, td, and code-card header when skin is "exlibris"', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<MarkdownMessage content={sampleMarkdown} skin="exlibris" />);
    });

    const h1 = renderer.root.findByType('h1');
    expect(h1.props.className).not.toContain('border-b');

    const ths = renderer.root.findAllByType('th');
    expect(ths.length).toBeGreaterThan(0);
    for (const th of ths) {
      expect(th.props.className).not.toContain('border-b');
    }

    const tds = renderer.root.findAllByType('td');
    expect(tds.length).toBeGreaterThan(0);
    for (const td of tds) {
      expect(td.props.className).not.toContain('border-b');
    }

    const copyBtn = renderer.root.findByProps({ 'aria-label': '复制代码' });
    const codeCardHeader = copyBtn.parent!;
    expect(codeCardHeader.props.className).not.toContain('border-b');
  });

  it('renders default vs exlibris classes for inline code, paragraphs, and tables', () => {
    const md = '`inline_code`\n\n| H |\n| --- |\n| D |';

    let rDefault!: ReactTestRenderer;
    act(() => {
      rDefault = create(<MarkdownMessage content={md} />);
    });
    const codeDefault = rDefault.root.findByType('code');
    expect(codeDefault.props.className).toContain('rounded-md');
    expect(codeDefault.props.className).toContain('bg-accent-soft');

    let rExlibris!: ReactTestRenderer;
    act(() => {
      rExlibris = create(<MarkdownMessage content={md} skin="exlibris" />);
    });
    const codeExlibris = rExlibris.root.findByType('code');
    expect(codeExlibris.props.className).toContain('rounded-[4px]');
    expect(codeExlibris.props.className).toContain('bg-surface');
  });
});
