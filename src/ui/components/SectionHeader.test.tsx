import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import React from 'react';
import { SectionHeader } from './SectionHeader';

describe('SectionHeader', () => {
  it('renders title with default h3', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<SectionHeader title="最近会话" />);
    });

    const header = renderer.root.findByProps({ 'data-testid': 'section-header' });
    expect(header).toBeDefined();
    const titleEl = renderer.root.findByProps({ 'data-testid': 'section-header-title' });
    expect(titleEl.type).toBe('h3');
    expect(titleEl.findAll((n) => n.children?.includes('最近会话')).length).toBeGreaterThan(0);
  });

  it('renders count badge when count is provided', () => {
    let rendererWithCount!: ReactTestRenderer;
    let rendererWithoutCount!: ReactTestRenderer;

    act(() => {
      rendererWithCount = create(<SectionHeader title="全部项目" count={12} />);
      rendererWithoutCount = create(<SectionHeader title="全部项目" />);
    });

    const count = rendererWithCount.root.findByProps({ 'data-testid': 'section-header-count' });
    expect(count.children).toContain('12');
    expect(count.props.className).toContain('py-0.5');
    expect(count.props.className).not.toContain('py-0.2');

    expect(
      rendererWithoutCount.root.findAllByProps({ 'data-testid': 'section-header-count' })
    ).toHaveLength(0);
  });

  it('renders right-side action area', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <SectionHeader
          title="知识片段"
          action={<button type="button" data-testid="refresh-btn">刷新</button>}
        />
      );
    });

    const action = renderer.root.findByProps({ 'data-testid': 'section-header-action' });
    expect(action).toBeDefined();
    expect(renderer.root.findByProps({ 'data-testid': 'refresh-btn' })).toBeDefined();
  });

  it('renders description and respects custom level and testId', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <SectionHeader
          title="高级选项"
          level={2}
          description="在此配置高级知识检索参数"
          testId="custom-section"
        />
      );
    });

    const titleEl = renderer.root.findByProps({ 'data-testid': 'custom-section-title' });
    expect(titleEl.type).toBe('h2');
    const desc = renderer.root.findByProps({ 'data-testid': 'custom-section-description' });
    expect(desc.children).toContain('在此配置高级知识检索参数');
  });
});
