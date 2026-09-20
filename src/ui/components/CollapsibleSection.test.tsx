import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { CollapsibleSection } from './CollapsibleSection';

describe('CollapsibleSection', () => {
  it('renders section title with 11px/700/tracking-wider/neutral-400 tokens', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <CollapsibleSection
          title="最近"
          open={false}
          onToggle={vi.fn()}
          testId="nav-recent-section"
          toggleTestId="nav-recent-toggle"
        />
      );
    });

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'nav-recent-toggle' });
    expect(toggleBtn).toBeDefined();
    expect(toggleBtn.props.className).toContain('text-[11px]');
    expect(toggleBtn.props.className).toContain('font-bold');
    expect(toggleBtn.props.className).toContain('tracking-wider');
    expect(toggleBtn.props.className).toContain('text-neutral-400');
    expect(toggleBtn.props.className).toContain('dark:text-neutral-500');
  });

  it('renders ▸ when collapsed and does not show children', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <CollapsibleSection
          title="最近"
          open={false}
          onToggle={vi.fn()}
          testId="nav-recent-section"
          toggleTestId="nav-recent-toggle"
        >
          <div data-testid="recent-content">最近项目列表</div>
        </CollapsibleSection>
      );
    });

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'nav-recent-toggle' });
    expect(toggleBtn.findByProps({ children: '▸' })).toBeDefined();
    expect(renderer.root.findAllByProps({ 'data-testid': 'recent-content' })).toHaveLength(0);
  });

  it('renders ▾ when open and shows children', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <CollapsibleSection
          title="最近"
          open={true}
          onToggle={vi.fn()}
          testId="nav-recent-section"
          toggleTestId="nav-recent-toggle"
        >
          <div data-testid="recent-content">最近项目列表</div>
        </CollapsibleSection>
      );
    });

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'nav-recent-toggle' });
    expect(toggleBtn.findByProps({ children: '▾' })).toBeDefined();
    expect(renderer.root.findByProps({ 'data-testid': 'recent-content' })).toBeDefined();
  });

  it('triggers onToggle callback when clicked', () => {
    const handleToggle = vi.fn();
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <CollapsibleSection
          title="最近"
          open={false}
          onToggle={handleToggle}
          testId="nav-recent-section"
          toggleTestId="nav-recent-toggle"
        />
      );
    });

    const toggleBtn = renderer.root.findByProps({ 'data-testid': 'nav-recent-toggle' });
    act(() => {
      toggleBtn.props.onClick();
    });

    expect(handleToggle).toHaveBeenCalledTimes(1);
  });
});
