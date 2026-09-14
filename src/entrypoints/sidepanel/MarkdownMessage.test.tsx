import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownMessage, getCodeLanguage } from './MarkdownMessage';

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

