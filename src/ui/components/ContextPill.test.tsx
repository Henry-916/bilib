import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { ContextPill } from './ContextPill';

describe('ContextPill', () => {
  it('renders label with default neutral tone and supports shrinking in narrow flex containers', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="测试项目" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'context-pill' });
    expect(pill).toBeDefined();
    expect(pill.props.title).toBe('测试项目');
    expect(pill.props.className).toContain('bg-accent-soft-hover');
    expect(pill.props.className).toContain('text-accent-text');
    // Flex shrinking classes
    expect(pill.props.className).toContain('min-w-0');
    expect(pill.props.className).toContain('max-w-full');

    const textSpan = pill.findByProps({ children: '测试项目' });
    expect(textSpan.props.className).toContain('truncate');
    expect(textSpan.props.className).toContain('min-w-0');
    expect(textSpan.props.className).toContain('max-w-full');
  });

  it('applies tone classes correctly', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="主要项目" tone="primary" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'context-pill' });
    expect(pill.props.className).toContain('bg-accent-soft-hover');
    expect(pill.props.className).toContain('text-accent-text');
  });

  it('renders custom icon if provided', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ContextPill
          label="带图标"
          icon={<span data-testid="custom-icon">★</span>}
        />
      );
    });

    expect(renderer.root.findByProps({ 'data-testid': 'custom-icon' })).toBeDefined();
    expect(renderer.root.findByProps({ 'data-testid': 'context-pill-icon' })).toBeDefined();
  });

  it('renders remove button when onRemove is provided and triggers callback', () => {
    const handleRemove = vi.fn();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="可删除" onRemove={handleRemove} />);
    });

    const removeBtn = renderer.root.findByProps({ 'data-testid': 'context-pill-remove' });
    expect(removeBtn).toBeDefined();
    expect(removeBtn.props['aria-label']).toBe('移除 可删除');

    const stopPropagation = vi.fn();
    act(() => {
      removeBtn.props.onClick({ stopPropagation });
    });

    expect(stopPropagation).toHaveBeenCalled();
    expect(handleRemove).toHaveBeenCalledTimes(1);
  });

  it('does not render remove button when onRemove is undefined', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="不可删除" />);
    });

    expect(renderer.root.findAllByProps({ 'data-testid': 'context-pill-remove' })).toHaveLength(0);
  });

  it('supports custom testId', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="自定义" testId="my-pill" />);
    });

    expect(renderer.root.findByProps({ 'data-testid': 'my-pill' })).toBeDefined();
  });

  it('supports size="sm" with compact 11px normal styling', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<ContextPill label="小尺寸" size="sm" className="custom-class" />);
    });

    const pill = renderer.root.findByProps({ 'data-testid': 'context-pill' });
    expect(pill.props.className).toContain('text-[11px]');
    expect(pill.props.className).toContain('font-normal');
    expect(pill.props.className).toContain('px-1.5');
    expect(pill.props.className).toContain('custom-class');
  });
});
