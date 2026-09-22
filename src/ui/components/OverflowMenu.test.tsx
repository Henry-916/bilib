/**
 * @file OverflowMenu.test.tsx
 *
 * NOTE ON TESTING ENVIRONMENT & FOCUS VERIFICATION:
 * Tests in this repository run under Vitest's Node.js environment where a real browser
 * DOM engine (such as Chromium) is not available. Previous test versions relied on `linkedom`,
 * which is an undeclared transitive dependency violating Phase 0 stability constraints.
 *
 * To provide credible, deterministic verification of accessible focus management without
 * introducing unlisted dependencies or modifying package.json:
 * 1. `react-test-renderer` with `createNodeMock` attaches mock DOM nodes for the container,
 *    trigger button, dropdown container, and individual menu item buttons.
 * 2. Each mock node implements strict `focus()` and `blur()` spies that record the exact
 *    invocation sequence and maintain a simulated `activeElement`.
 * 3. The container mock implements `.contains()` to test outside click dismissal via document
 *    event listener stubs.
 *
 * Limitation note: Because Node has no native layout or activeElement tracking, focus state
 * is verified through spy call order and simulated active element transitions rather than a
 * browser layout engine.
 */

import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { OverflowMenu, type OverflowMenuItem } from './OverflowMenu';

interface MockDOMElement {
  testId?: string;
  tagName: string;
  focus: ReturnType<typeof vi.fn>;
  blur: ReturnType<typeof vi.fn>;
  contains?: (target: unknown) => boolean;
}

describe('OverflowMenu DOM focus and keyboard interactions', () => {
  let renderer: ReactTestRenderer;
  let activeElement: MockDOMElement | null = null;
  let nodeMocks: Map<string, MockDOMElement>;
  let focusCallHistory: { target: string; seq: number }[];
  let callSeq = 0;

  // Document event listeners mock for outside click tests
  type EventListener = (e: { target: unknown }) => void;
  let documentListeners: Record<string, Set<EventListener>>;
  let mockDocument: {
    body: MockDOMElement;
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };

  function getOrCreateMockNode(testId: string, tagName: string): MockDOMElement {
    let mock = nodeMocks.get(testId);
    if (!mock) {
      mock = {
        testId,
        tagName: tagName.toUpperCase(),
        focus: vi.fn(function (this: MockDOMElement) {
          activeElement = this;
          focusCallHistory.push({ target: testId, seq: ++callSeq });
        }),
        blur: vi.fn(function (this: MockDOMElement) {
          if (activeElement === this) {
            activeElement = null;
          }
        }),
      };
      nodeMocks.set(testId, mock);
    }
    return mock;
  }

  function getTextContent(node: any): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(getTextContent).join('');
    if (node.children && Array.isArray(node.children)) {
      return node.children.map(getTextContent).join('');
    }
    return '';
  }

  function dispatchKey(r: ReactTestRenderer, key: string, containerTestId = 'overflow-menu') {
    const container = r.root.findByProps({ 'data-testid': containerTestId });
    act(() => {
      container.props.onKeyDown({
        key,
        preventDefault: vi.fn(),
      });
    });
  }

  function dispatchMouseDown(target: unknown) {
    const listeners = documentListeners['mousedown'];
    if (listeners) {
      for (const listener of [...listeners]) {
        listener({ target });
      }
    }
  }

  beforeEach(() => {
    activeElement = null;
    nodeMocks = new Map();
    focusCallHistory = [];
    callSeq = 0;
    documentListeners = {
      mousedown: new Set(),
      touchstart: new Set(),
    };

    const mockBody: MockDOMElement = {
      testId: 'document-body',
      tagName: 'BODY',
      focus: vi.fn(),
      blur: vi.fn(),
    };

    mockDocument = {
      body: mockBody,
      addEventListener: vi.fn((event: string, handler: EventListener) => {
        if (!documentListeners[event]) {
          documentListeners[event] = new Set();
        }
        documentListeners[event].add(handler);
      }),
      removeEventListener: vi.fn((event: string, handler: EventListener) => {
        documentListeners[event]?.delete(handler);
      }),
    };

    vi.stubGlobal('document', mockDocument);
  });

  afterEach(() => {
    if (renderer) {
      act(() => {
        renderer.unmount();
      });
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const mockItems: OverflowMenuItem[] = [
    { label: '重新抓取', onClick: vi.fn() },
    { label: '语音识别', onClick: vi.fn(), disabled: true },
    { label: '设置', onClick: vi.fn() },
  ];

  function renderMenu(props: Partial<React.ComponentProps<typeof OverflowMenu>> = {}) {
    act(() => {
      renderer = create(<OverflowMenu items={mockItems} {...props} />, {
        createNodeMock: (element) => {
          const testId =
            (element.props && (element.props['data-testid'] || element.props.testId)) ||
            (typeof element.type === 'string' ? element.type : 'node');
          const tagName = typeof element.type === 'string' ? element.type : 'div';
          const mock = getOrCreateMockNode(testId, tagName);

          // Configure container mock's contains() to recognize all its children
          if (testId === (props['data-testid'] || props.testId || 'overflow-menu')) {
            mock.contains = (target: unknown) => {
              if (target === mock) return true;
              for (const node of nodeMocks.values()) {
                if (target === node) return true;
              }
              return false;
            };
          }

          return mock;
        },
      });
    });
    return renderer;
  }

  it('renders trigger with accessible attributes and closed menu initially', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    expect(trigger).toBeDefined();
    expect(trigger.props['aria-haspopup']).toBe('menu');
    expect(trigger.props['aria-expanded']).toBe(false);
    expect(trigger.props['aria-label']).toBe('更多操作');

    // Menu dropdown and menu items should not exist when closed
    const dropdowns = renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' });
    expect(dropdowns).toHaveLength(0);
    const menuRoles = renderer.root.findAllByProps({ role: 'menu' });
    expect(menuRoles).toHaveLength(0);
    const menuItems = renderer.root.findAllByProps({ role: 'menuitem' });
    expect(menuItems).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-item-0' })).toHaveLength(0);
  });

  it('opens menu on trigger click and really focuses the first enabled item', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });

    focusCallHistory = [];
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    expect(trigger.props['aria-expanded']).toBe(true);
    const dropdown = renderer.root.findByProps({ 'data-testid': 'overflow-menu-dropdown' });
    expect(dropdown).toBeDefined();
    expect(dropdown.props.role).toBe('menu');

    const item0 = dropdown.findByProps({ 'data-testid': 'overflow-menu-item-0' });
    expect(item0).toBeDefined();
    expect(item0.props.role).toBe('menuitem');
    expect(getTextContent(item0)).toContain('重新抓取');

    const item1 = dropdown.findByProps({ 'data-testid': 'overflow-menu-item-1' });
    expect(item1.props.disabled).toBe(true);

    const item0Mock = nodeMocks.get('overflow-menu-item-0');
    expect(item0Mock).toBeDefined();
    expect(item0Mock!.focus).toHaveBeenCalled();
    expect(activeElement).toBe(item0Mock);
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-item-0');
  });

  it('opens menu with Enter, Space, and ArrowDown keys and focuses first item', () => {
    renderMenu();

    // 1. Enter key opens menu and focuses item 0
    focusCallHistory = [];
    dispatchKey(renderer, 'Enter');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(1);
    const item0Mock = nodeMocks.get('overflow-menu-item-0')!;
    expect(item0Mock.focus).toHaveBeenCalled();
    expect(activeElement).toBe(item0Mock);
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-item-0');

    // Close via Escape key: restores focus to trigger
    focusCallHistory = [];
    dispatchKey(renderer, 'Escape');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);
    const triggerMock = nodeMocks.get('overflow-menu-trigger')!;
    expect(triggerMock.focus).toHaveBeenCalled();
    expect(activeElement).toBe(triggerMock);
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-trigger');

    // 2. Space key opens menu and focuses item 0
    focusCallHistory = [];
    dispatchKey(renderer, ' ');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(1);
    expect(activeElement).toBe(nodeMocks.get('overflow-menu-item-0'));
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-item-0');

    // Close via Escape key: restores focus to trigger
    dispatchKey(renderer, 'Escape');
    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);

    // 3. ArrowDown key opens menu and focuses item 0
    focusCallHistory = [];
    dispatchKey(renderer, 'ArrowDown');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(1);
    expect(activeElement).toBe(nodeMocks.get('overflow-menu-item-0'));
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-item-0');
  });

  it('navigates with ArrowUp/Down skipping disabled items, and supports Home/End', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const item0Mock = nodeMocks.get('overflow-menu-item-0')!;
    const item2Mock = nodeMocks.get('overflow-menu-item-2')!;

    expect(activeElement).toBe(item0Mock);

    // Reset sequence tracking for navigation transitions
    focusCallHistory = [];

    // ArrowDown skips disabled item-1 -> focuses item-2
    dispatchKey(renderer, 'ArrowDown');
    expect(activeElement).toBe(item2Mock);

    // ArrowDown wraps back to item-0
    dispatchKey(renderer, 'ArrowDown');
    expect(activeElement).toBe(item0Mock);

    // ArrowUp wraps back to item-2
    dispatchKey(renderer, 'ArrowUp');
    expect(activeElement).toBe(item2Mock);

    // Home jumps to first enabled item (item-0)
    dispatchKey(renderer, 'Home');
    expect(activeElement).toBe(item0Mock);

    // End jumps to last enabled item (item-2)
    dispatchKey(renderer, 'End');
    expect(activeElement).toBe(item2Mock);

    // Verify exact sequential focus history of navigation
    expect(focusCallHistory.map((h) => h.target)).toEqual([
      'overflow-menu-item-2',
      'overflow-menu-item-0',
      'overflow-menu-item-2',
      'overflow-menu-item-0',
      'overflow-menu-item-2',
    ]);
  });

  it('restores focus to trigger on Escape key', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const triggerMock = nodeMocks.get('overflow-menu-trigger')!;
    focusCallHistory = [];

    dispatchKey(renderer, 'Escape');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);
    expect(triggerMock.focus).toHaveBeenCalled();
    expect(activeElement).toBe(triggerMock);
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-trigger');
  });

  it('invokes onClick and restores focus to trigger on item click, even with asynchronous state change', () => {
    const handleAction = vi.fn();
    renderMenu({
      items: [{ label: '操作一', onClick: handleAction }],
    });

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const item = renderer.root.findByProps({ 'data-testid': 'overflow-menu-item-0' });
    const triggerMock = nodeMocks.get('overflow-menu-trigger')!;
    focusCallHistory = [];

    act(() => {
      item.props.onClick();
    });

    expect(handleAction).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);
    expect(triggerMock.focus).toHaveBeenCalled();
    expect(activeElement).toBe(triggerMock);
    expect(focusCallHistory.map((h) => h.target)).toContain('overflow-menu-trigger');
  });

  it('does not invoke onClick or close when disabled item is clicked', () => {
    const handleDisabled = vi.fn();
    renderMenu({
      items: [{ label: '禁用操作', onClick: handleDisabled, disabled: true }],
    });

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const item = renderer.root.findByProps({ 'data-testid': 'overflow-menu-item-0' });
    act(() => {
      item.props.onClick();
    });

    expect(handleDisabled).not.toHaveBeenCalled();
    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(1);
  });

  it('closes menu on click outside without refocusing trigger', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(1);

    const triggerMock = nodeMocks.get('overflow-menu-trigger')!;
    focusCallHistory = [];

    // Click outside target
    act(() => {
      dispatchMouseDown(mockDocument.body);
    });

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);
    // Outside click should not force trigger focus
    expect(activeElement).not.toBe(triggerMock);
    expect(focusCallHistory.map((h) => h.target)).not.toContain('overflow-menu-trigger');
  });

  it('closes menu on Tab without restoring focus to trigger', () => {
    renderMenu();

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const triggerMock = nodeMocks.get('overflow-menu-trigger')!;
    focusCallHistory = [];

    dispatchKey(renderer, 'Tab');

    expect(renderer.root.findAllByProps({ 'data-testid': 'overflow-menu-dropdown' })).toHaveLength(0);
    expect(activeElement).not.toBe(triggerMock);
    expect(focusCallHistory.map((h) => h.target)).not.toContain('overflow-menu-trigger');
  });

  it('supports item-level aria-label, title, and count/secondary text', () => {
    const itemsWithAttrs: OverflowMenuItem[] = [
      {
        label: '加入项目',
        'aria-label': '加入项目',
        title: '将当前视频加入项目',
        count: 5,
        testId: 'custom-join-item',
      },
    ];
    act(() => {
      renderer = create(<OverflowMenu items={itemsWithAttrs} />);
    });

    // When closed, item does not exist in DOM
    expect(renderer.root.findAllByProps({ 'data-testid': 'custom-join-item' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ role: 'menu' })).toHaveLength(0);

    const trigger = renderer.root.findByProps({ 'data-testid': 'overflow-menu-trigger' });
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });

    const menu = renderer.root.findByProps({ role: 'menu' });
    expect(menu).toBeDefined();

    const item = menu.findByProps({ 'data-testid': 'custom-join-item' });
    expect(item.props['aria-label']).toBe('加入项目');
    expect(item.props.title).toBe('将当前视频加入项目');
    const countBadge = item.findByProps({ 'data-testid': 'icon-button-badge' });
    expect(getTextContent(countBadge)).toBe('5');

    // Close menu again and confirm item disappears
    act(() => {
      trigger.props.onClick({ preventDefault: vi.fn() });
    });
    expect(renderer.root.findAllByProps({ role: 'menu' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-testid': 'custom-join-item' })).toHaveLength(0);
  });
});
