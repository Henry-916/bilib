import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createPortal = vi.fn((node: React.ReactNode, _container: unknown) => node);
vi.mock('react-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-dom')>()),
  createPortal: (node: React.ReactNode, container: unknown) => createPortal(node, container),
}));

const { ConversationRowMenu } = await import('./ConversationRowMenu');

const body = { tag: 'body' };

function renderMenu(triggerRect: { top: number; bottom: number; right: number }) {
  let renderer!: ReactTestRenderer;
  act(() => {
    renderer = create(
      <ConversationRowMenu
        conversationId="c-1"
        title="询问模型类型"
        alwaysVisible
        onRename={vi.fn()}
        onDelete={vi.fn()}
      />,
      {
        // The ⋯ trigger measures like a real element; nothing else is needed.
        createNodeMock: (element) =>
          element.type === 'button' ? { getBoundingClientRect: () => ({ ...triggerRect, left: triggerRect.right - 24 }) } : {},
      },
    );
  });
  return renderer;
}

describe('ConversationRowMenu', () => {
  beforeEach(() => {
    createPortal.mockClear();
    vi.stubGlobal('document', { body, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal('window', { innerHeight: 800, innerWidth: 1000, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('never wraps the trigger in a transform, which would re-anchor a fixed menu', () => {
    const renderer = renderMenu({ top: 200, bottom: 224, right: 240 });
    const wrapper = renderer.root.findByProps({ 'data-testid': 'conversation-menu-btn-c-1' }).parent!;
    expect(wrapper.props.className).not.toMatch(/translate/);
  });

  it('opens in <body>, pinned just under the trigger, so no nav scroll box can clip it', () => {
    const renderer = renderMenu({ top: 200, bottom: 224, right: 240 });
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'conversation-menu-btn-c-1' }).props.onClick();
    });

    expect(createPortal).toHaveBeenCalled();
    expect(createPortal.mock.calls.at(-1)![1]).toBe(body);
    const menu = renderer.root.findByProps({ role: 'menu' });
    expect(menu.props.className).toContain('fixed');
    // Hangs off the ⋯'s lower-right corner (right 240 - 4), width following the content.
    expect(menu.props.style).toEqual({ top: 228, left: 236 });
    expect(menu.props.className).toContain('w-max');
    expect(menu.findByProps({ 'data-testid': 'rename-conversation-btn' })).toBeDefined();
  });

  it('opens upward when the row is near the bottom of the window', () => {
    const renderer = renderMenu({ top: 740, bottom: 764, right: 240 });
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'conversation-menu-btn-c-1' }).props.onClick();
    });
    // Anchored by its foot 4px above the ⋯ (800 - 740 + 4), still off its right side.
    expect(renderer.root.findByProps({ role: 'menu' }).props.style).toEqual({ bottom: 64, left: 236 });
  });

  it('stays on screen when the ⋯ is near the right edge of the window', () => {
    const renderer = renderMenu({ top: 200, bottom: 224, right: 990 });
    act(() => {
      renderer.root.findByProps({ 'data-testid': 'conversation-menu-btn-c-1' }).props.onClick();
    });
    // 1000 wide window: pulled back to 1000 - 112 - 8.
    expect(renderer.root.findByProps({ role: 'menu' }).props.style).toEqual({ top: 228, left: 880 });
  });
});
