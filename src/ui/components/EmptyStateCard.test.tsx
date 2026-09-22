import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { EmptyStateCard } from './EmptyStateCard';

describe('EmptyStateCard', () => {
  it('renders icon, title and description', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          icon={<span data-testid="test-icon">🔍</span>}
          title="暂无会话"
          description="从左侧选择或新建一个会话开始探索"
        />
      );
    });

    expect(renderer.root.findByProps({ 'data-testid': 'test-icon' })).toBeDefined();
    const title = renderer.root.findByProps({ 'data-testid': 'empty-state-card-title' });
    expect(title.children).toContain('暂无会话');
    const desc = renderer.root.findByProps({ 'data-testid': 'empty-state-card-description' });
    expect(desc.children).toContain('从左侧选择或新建一个会话开始探索');
  });

  it('renders with secondary action (有 secondary action 态)', () => {
    const handlePrimary = vi.fn();
    const handleSecondary = vi.fn();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          icon={<span>💡</span>}
          title="需要登录"
          description="请先登录 B 站以获取该视频的字幕"
          primaryAction={{
            label: '去登录 B 站',
            onClick: handlePrimary,
          }}
          secondaryAction={{
            label: '重试抓取',
            onClick: handleSecondary,
          }}
        />
      );
    });

    const primaryBtn = renderer.root.findByProps({
      'data-testid': 'empty-state-card-primary-action',
    });
    expect(primaryBtn).toBeDefined();
    expect(primaryBtn.children).toContain('去登录 B 站');

    const secondaryBtn = renderer.root.findByProps({
      'data-testid': 'empty-state-card-secondary-action',
    });
    expect(secondaryBtn).toBeDefined();
    expect(secondaryBtn.children).toContain('重试抓取');

    act(() => {
      primaryBtn.props.onClick();
    });
    expect(handlePrimary).toHaveBeenCalledTimes(1);

    act(() => {
      secondaryBtn.props.onClick();
    });
    expect(handleSecondary).toHaveBeenCalledTimes(1);
  });

  it('renders without secondary action (无 secondary action 态)', () => {
    const handlePrimary = vi.fn();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          icon={<span>🌐</span>}
          title="暂不支持此站点"
          description="您可以将其加入允许的自定义站点列表"
          primaryAction={{
            label: '添加此站点',
            onClick: handlePrimary,
          }}
        />
      );
    });

    const primaryBtn = renderer.root.findByProps({
      'data-testid': 'empty-state-card-primary-action',
    });
    expect(primaryBtn).toBeDefined();
    expect(primaryBtn.children).toContain('添加此站点');

    const secondaryBtns = renderer.root.findAllByProps({
      'data-testid': 'empty-state-card-secondary-action',
    });
    expect(secondaryBtns).toHaveLength(0);
  });

  it('supports semantic action config with href, target, and icon', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          icon={<span>⚙</span>}
          title="需要登录"
          primaryAction={{
            label: '访问帮助文档',
            href: 'https://example.com/help',
            target: '_blank',
            icon: <span data-testid="link-icon">📖</span>,
          }}
          secondaryAction={{
            label: '不可重试',
            disabled: true,
          }}
        />
      );
    });

    const primaryLink = renderer.root.findByProps({
      'data-testid': 'empty-state-card-primary-action',
    });
    expect(primaryLink.type).toBe('a');
    expect(primaryLink.props.href).toBe('https://example.com/help');
    expect(primaryLink.props.target).toBe('_blank');
    expect(primaryLink.props.rel).toBe('noopener noreferrer');
    expect(renderer.root.findByProps({ 'data-testid': 'link-icon' })).toBeDefined();

    const secondaryBtn = renderer.root.findByProps({
      'data-testid': 'empty-state-card-secondary-action',
    });
    expect(secondaryBtn.type).toBe('button');
    expect(secondaryBtn.props.disabled).toBe(true);
  });

  it('supports custom testId', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          testId="my-empty-state"
          icon={<span>📁</span>}
          title="自定义空态"
        />
      );
    });

    expect(renderer.root.findByProps({ 'data-testid': 'my-empty-state' })).toBeDefined();
    expect(renderer.root.findByProps({ 'data-testid': 'my-empty-state-title' })).toBeDefined();
  });

  it('renders kicker when provided', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <EmptyStateCard
          testId="empty-state-no-video"
          kicker="AWAITING A FOLIO"
          title="这一页还没有视频。"
        />
      );
    });

    const kickerEl = renderer.root.findByProps({ 'data-testid': 'empty-state-no-video-kicker' });
    expect(kickerEl.children).toContain('AWAITING A FOLIO');
  });
});
