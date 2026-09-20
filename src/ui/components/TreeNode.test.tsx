import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { TreeNode } from './TreeNode';

describe('TreeNode', () => {
  it('renders parent hierarchy visual tokens: text-sm, font-bold, neutral dark/light theme', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<TreeNode level="parent" label="项目 Alpha" testId="parent-node" />);
    });

    const button = renderer.root.findByProps({ 'data-testid': 'parent-node' });
    expect(button).toBeDefined();
    expect(button.props.className).toContain('text-sm');
    expect(button.props.className).toContain('font-bold');
    expect(button.props.className).toContain('text-neutral-900');
    expect(button.props.className).toContain('dark:text-neutral-100');
  });

  it('renders parent badge only when count != null, and ignores count on child level', () => {
    let parentWithCount!: ReactTestRenderer;
    let parentWithZero!: ReactTestRenderer;
    let parentNoCount!: ReactTestRenderer;
    let childWithCount!: ReactTestRenderer;

    act(() => {
      parentWithCount = create(<TreeNode level="parent" label="项目 1" count={5} testId="p1" />);
      parentWithZero = create(<TreeNode level="parent" label="项目 0" count={0} testId="p0" />);
      parentNoCount = create(<TreeNode level="parent" label="项目 无计数" testId="p-none" />);
      childWithCount = create(<TreeNode level="child" label="子节点" count={3} testId="c1" />);
    });

    const p1Btn = parentWithCount.root.findByProps({ 'data-testid': 'p1' });
    const badgeSpan = p1Btn.findByProps({ children: 5 });
    expect(badgeSpan).toBeDefined();
    expect(badgeSpan.props.className).toContain('py-0.5');
    expect(badgeSpan.props.className).not.toContain('py-0.2');

    const p0Btn = parentZeroBadge(parentWithZero);
    expect(p0Btn.findByProps({ children: 0 })).toBeDefined();

    const pNoneBtn = parentNoCount.root.findByProps({ 'data-testid': 'p-none' });
    expect(pNoneBtn.findAll((node) => node.type === 'span' && typeof node.props.children === 'number')).toHaveLength(0);

    const c1Btn = childWithCount.root.findByProps({ 'data-testid': 'c1' });
    expect(c1Btn.findAll((node) => node.type === 'span' && typeof node.props.children === 'number')).toHaveLength(0);
  });

  function parentZeroBadge(renderer: ReactTestRenderer) {
    return renderer.root.findByProps({ 'data-testid': 'p0' });
  }

  it('renders child hierarchy visual tokens: text-xs, font-normal, neutral-500 when not selected', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<TreeNode level="child" label="普通会话" testId="child-node" />);
    });

    const button = renderer.root.findByProps({ 'data-testid': 'child-node' });
    expect(button.props.className).toContain('text-xs');
    expect(button.props.className).toContain('font-normal');
    expect(button.props.className).toContain('text-neutral-500');
    expect(button.props.className).toContain('dark:text-neutral-400');
    expect(button.props.className).not.toContain('bg-blue-50');
  });

  it('renders child selected state: text-xs, font-semibold, text-blue-700, bg-blue-50 with dark pairs', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<TreeNode level="child" label="选中会话" selected={true} testId="selected-child" />);
    });

    const button = renderer.root.findByProps({ 'data-testid': 'selected-child' });
    expect(button.props.className).toContain('text-xs');
    expect(button.props.className).toContain('font-semibold');
    expect(button.props.className).toContain('text-blue-700');
    expect(button.props.className).toContain('bg-blue-50');
    expect(button.props.className).toContain('dark:text-blue-300');
    expect(button.props.className).toContain('dark:bg-blue-950/40');
  });

  it('renders nested children wrapper with exact ml-[19px] pl-[11px] border-l-2 neutral-200/dark neutral-800', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <TreeNode level="parent" label="父项目" testId="parent-p" childrenTestId="child-container" expanded={true}>
          <div data-testid="nested-item">子会话行</div>
        </TreeNode>
      );
    });

    const wrapper = renderer.root.findByProps({ 'data-testid': 'child-container' });
    expect(wrapper).toBeDefined();
    expect(wrapper.props.className).toContain('ml-[19px]');
    expect(wrapper.props.className).toContain('pl-[11px]');
    expect(wrapper.props.className).toContain('border-l-2');
    expect(wrapper.props.className).toContain('border-neutral-200');
    expect(wrapper.props.className).toContain('dark:border-neutral-800');
    expect(renderer.root.findByProps({ 'data-testid': 'nested-item' })).toBeDefined();
  });

  it('hides children when expanded is false', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <TreeNode level="parent" label="折叠项目" testId="parent-p" childrenTestId="child-container" expanded={false}>
          <div data-testid="nested-item">隐藏内容</div>
        </TreeNode>
      );
    });

    expect(renderer.root.findAllByProps({ 'data-testid': 'child-container' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'nested-item' })).toHaveLength(0);
  });

  it('preserves component-owned expansion toggle button while keeping main semantic element intact', () => {
    const handleToggle = vi.fn();
    const handleClick = vi.fn();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <TreeNode
          level="parent"
          label="项目"
          testId="project-nav-item-p-1"
          expanded={true}
          onToggle={handleToggle}
          toggleTestId="project-nav-toggle-p-1"
          onClick={handleClick}
        />
      );
    });

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'project-nav-toggle-p-1' });
    const navBtn = renderer.root.findByProps({ 'data-testid': 'project-nav-item-p-1' });

    expect(toggleBtn).toBeDefined();
    expect(navBtn).toBeDefined();
    expect(toggleBtn.findByProps({ children: '▾' })).toBeDefined();

    act(() => {
      toggleBtn.props.onClick({ stopPropagation: vi.fn() });
    });
    expect(handleToggle).toHaveBeenCalledTimes(1);
    expect(handleClick).not.toHaveBeenCalled();

    act(() => {
      navBtn.props.onClick();
    });
    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('passes data-* attributes to the semantic element for test selectors', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <TreeNode
          level="child"
          label="投影会话"
          testId="conversation-nav-item-c-1"
          data-project-id="p-1"
          data-project-conversation-id="p-1-c-1"
        />
      );
    });

    const button = renderer.root.findByProps({ 'data-testid': 'conversation-nav-item-c-1' });
    expect(button.props['data-project-id']).toBe('p-1');
    expect(button.props['data-project-conversation-id']).toBe('p-1-c-1');
  });
});
