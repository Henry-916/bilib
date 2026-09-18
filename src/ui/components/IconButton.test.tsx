import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import { IconButton } from './IconButton';

describe('IconButton', () => {
  it('renders with label as aria-label and title', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<IconButton icon={<span>⚙</span>} label="设置" />);
    });

    const btn = renderer.root.findByProps({ 'data-testid': 'icon-button' });
    expect(btn).toBeDefined();
    expect(btn.props['aria-label']).toBe('设置');
    expect(btn.props.title).toBe('设置');
    expect(btn.props.className).toContain('h-8 w-8'); // md default
  });

  it('supports sizes sm and lg', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <div>
          <IconButton icon={<span>+</span>} label="添加小" size="sm" testId="btn-sm" />
          <IconButton icon={<span>+</span>} label="添加大" size="lg" testId="btn-lg" />
        </div>
      );
    });

    const btnSm = renderer.root.findByProps({ 'data-testid': 'btn-sm' });
    expect(btnSm.props.className).toContain('h-7 w-7');

    const btnLg = renderer.root.findByProps({ 'data-testid': 'btn-lg' });
    expect(btnLg.props.className).toContain('h-9 w-9');
  });

  it('renders numeric badge count', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<IconButton icon={<span>📁</span>} label="项目" badge={3} />);
    });

    const badge = renderer.root.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(badge).toBeDefined();
    expect(badge.children).toContain('3');
  });

  it('renders dot badge when badge is true', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<IconButton icon={<span>🔔</span>} label="通知" badge={true} />);
    });

    const badge = renderer.root.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(badge).toBeDefined();
    expect(badge.props.className).toContain('rounded-full');
  });

  it('handles click when enabled and asserts real disabled semantics and non-activation when disabled', () => {
    const handleEnabledClick = vi.fn();
    const handleDisabledClick = vi.fn();

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <div>
          <IconButton
            icon={<span>▶</span>}
            label="播放"
            onClick={handleEnabledClick}
            testId="btn-enabled"
          />
          <IconButton
            icon={<span>⏸</span>}
            label="暂停"
            onClick={handleDisabledClick}
            disabled
            testId="btn-disabled"
          />
        </div>
      );
    });

    const enabledBtn = renderer.root.findByProps({ 'data-testid': 'btn-enabled' });
    const disabledBtn = renderer.root.findByProps({ 'data-testid': 'btn-disabled' });

    // 1. User-level disabled semantics (disabled props)
    expect(enabledBtn.props.disabled).toBe(false);
    expect(disabledBtn.props.disabled).toBe(true);

    // 2. Click on enabled button invokes onClick
    const enabledEvent = { preventDefault: vi.fn() } as unknown as React.MouseEvent<HTMLButtonElement>;
    act(() => {
      enabledBtn.props.onClick(enabledEvent);
    });
    expect(handleEnabledClick).toHaveBeenCalledTimes(1);

    // 3. Click on disabled button triggers handler guard and does not invoke onClick
    const disabledEvent = { preventDefault: vi.fn() } as unknown as React.MouseEvent<HTMLButtonElement>;
    act(() => {
      disabledBtn.props.onClick(disabledEvent);
    });
    expect(disabledEvent.preventDefault).toHaveBeenCalledTimes(1);
    expect(handleDisabledClick).not.toHaveBeenCalled();
  });

  it('applies active styles when active is true', () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<IconButton icon={<span>★</span>} label="收藏" active />);
    });

    const btn = renderer.root.findByProps({ 'data-testid': 'icon-button' });
    expect(btn.props.className).toContain('bg-neutral-100');
    expect(btn.props.className).toContain('dark:bg-neutral-800');
  });

  it('forwards ref correctly to the HTMLButtonElement', () => {
    const ref = React.createRef<HTMLButtonElement>();
    const mockButton = {
      tagName: 'BUTTON',
      focus: vi.fn(),
    };

    act(() => {
      create(
        <IconButton ref={ref} icon={<span>👁</span>} label="查看" />,
        {
          createNodeMock: (element) => {
            if (element.type === 'button') {
              return mockButton;
            }
            return null;
          },
        }
      );
    });

    expect(ref.current).toBe(mockButton);
    expect(ref.current?.tagName).toBe('BUTTON');
  });
});
