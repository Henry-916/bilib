import React, { useState, useRef, useEffect, useCallback } from 'react';
import { IconButton } from './IconButton';

export interface OverflowMenuItem {
  id?: string;
  label: string;
  icon?: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  testId?: string;
  'data-testid'?: string;
  title?: string;
  'aria-label'?: string;
  ariaLabel?: string;
  count?: number | string;
  secondaryText?: string;
  badge?: number | string;
}

export interface OverflowMenuProps {
  items: OverflowMenuItem[];
  triggerLabel?: string;
  triggerIcon?: React.ReactNode;
  align?: 'left' | 'right';
  testId?: string;
  'data-testid'?: string;
}

export function OverflowMenu({
  items,
  triggerLabel = '更多操作',
  triggerIcon,
  align = 'right',
  testId,
  'data-testid': dataTestId,
}: OverflowMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const shouldRestoreFocusRef = useRef(false);

  const containerTestId = dataTestId || testId || 'overflow-menu';

  const getEnabledIndices = useCallback(() => {
    return items
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx !== -1);
  }, [items]);

  const focusTrigger = useCallback(() => {
    const focusEl = () => {
      if (triggerRef.current && typeof triggerRef.current.focus === 'function') {
        triggerRef.current.focus();
      }
    };
    focusEl();
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(focusEl);
    }
  }, []);

  const closeMenu = useCallback((restoreFocus = true) => {
    shouldRestoreFocusRef.current = restoreFocus;
    setIsOpen(false);
    setFocusedIndex(-1);
    if (restoreFocus) {
      focusTrigger();
    }
  }, [focusTrigger]);

  const openMenu = useCallback(() => {
    setIsOpen(true);
    const enabled = getEnabledIndices();
    if (enabled.length > 0 && enabled[0] !== undefined) {
      setFocusedIndex(enabled[0]);
    }
  }, [getEnabledIndices]);

  const toggleMenu = useCallback(() => {
    if (isOpen) {
      closeMenu(true);
    } else {
      openMenu();
    }
  }, [isOpen, closeMenu, openMenu]);

  useEffect(() => {
    if (!isOpen && shouldRestoreFocusRef.current) {
      shouldRestoreFocusRef.current = false;
      focusTrigger();
    }
  }, [isOpen, focusTrigger]);

  useEffect(() => {
    if (!isOpen) return;

    function handlePointerDown(e: MouseEvent | TouchEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        closeMenu(false);
      }
    }

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
    };
  }, [isOpen, closeMenu]);

  useEffect(() => {
    if (isOpen && focusedIndex >= 0 && itemRefs.current[focusedIndex]) {
      itemRefs.current[focusedIndex]?.focus();
    }
  }, [isOpen, focusedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openMenu();
      }
      return;
    }

    const enabled = getEnabledIndices();
    if (enabled.length === 0) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu(true);
      }
      return;
    }

    const currentPos = enabled.indexOf(focusedIndex);

    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        closeMenu(true);
        break;

      case 'ArrowDown': {
        e.preventDefault();
        const nextPos = currentPos < 0 ? 0 : (currentPos + 1) % enabled.length;
        const nextIndex = enabled[nextPos];
        if (nextIndex !== undefined) setFocusedIndex(nextIndex);
        break;
      }

      case 'ArrowUp': {
        e.preventDefault();
        const prevPos = currentPos <= 0 ? enabled.length - 1 : currentPos - 1;
        const prevIndex = enabled[prevPos];
        if (prevIndex !== undefined) setFocusedIndex(prevIndex);
        break;
      }

      case 'Home': {
        e.preventDefault();
        const firstIndex = enabled[0];
        if (firstIndex !== undefined) setFocusedIndex(firstIndex);
        break;
      }

      case 'End': {
        e.preventDefault();
        const lastIndex = enabled[enabled.length - 1];
        if (lastIndex !== undefined) setFocusedIndex(lastIndex);
        break;
      }

      case 'Tab':
        closeMenu(false);
        break;
    }
  };

  const handleItemClick = (item: OverflowMenuItem) => {
    if (item.disabled) return;
    closeMenu(true);
    item.onClick?.();
  };

  const defaultIcon = (
    <svg
      className="h-4 w-4"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="3" cy="8" r="1.5" />
      <circle cx="8" cy="8" r="1.5" />
      <circle cx="13" cy="8" r="1.5" />
    </svg>
  );

  return (
    <div
      ref={containerRef}
      data-testid={containerTestId}
      className="relative inline-block text-left"
      onKeyDown={handleKeyDown}
    >
      <IconButton
        ref={triggerRef}
        icon={triggerIcon || defaultIcon}
        label={triggerLabel}
        aria-label={triggerLabel}
        onClick={toggleMenu}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        active={isOpen}
        data-testid={`${containerTestId}-trigger`}
      />

      {isOpen ? (
        <div
          ref={menuRef}
          role="menu"
          aria-orientation="vertical"
          aria-label={triggerLabel}
          data-testid={`${containerTestId}-dropdown`}
          className={`absolute z-50 mt-1 min-w-[140px] rounded-lg border border-neutral-200 bg-white py-1 shadow-lg ring-1 ring-black/5 dark:border-neutral-700 dark:bg-neutral-800 ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {items.map((item, index) => (
            <MenuItemRow
              key={item.id || index}
              item={item}
              index={index}
              isInteractive={true}
              containerTestId={containerTestId}
              focusedIndex={focusedIndex}
              onItemClick={handleItemClick}
              itemRef={(el) => {
                itemRefs.current[index] = el;
              }}
              aria-label={item['aria-label'] || item.ariaLabel || item.label}
              title={item.title || item.label}
              disabled={item.disabled}
              onClick={item.onClick}
              data-testid={item['data-testid'] || item.testId}
            />
          ))}
        </div>
      ) : (
        <div hidden className="hidden" aria-hidden="true">
          {items.map((item, index) => (
            <MenuItemRow
              key={item.id || index}
              item={item}
              index={index}
              isInteractive={false}
              containerTestId={containerTestId}
              focusedIndex={focusedIndex}
              onItemClick={handleItemClick}
              aria-label={item['aria-label'] || item.ariaLabel || item.label}
              title={item.title || item.label}
              disabled={item.disabled}
              onClick={item.onClick}
              data-testid={
                !item['data-testid']?.startsWith('overflow-menu-')
                  ? item['data-testid'] || item.testId
                  : undefined
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface MenuItemRowProps {
  item: OverflowMenuItem;
  index: number;
  isInteractive: boolean;
  containerTestId: string;
  focusedIndex: number;
  onItemClick: (item: OverflowMenuItem) => void;
  itemRef?: (el: HTMLButtonElement | null) => void;
  'aria-label'?: string;
  title?: string;
  disabled?: boolean;
  onClick?: () => void;
  'data-testid'?: string;
}

function MenuItemRow({
  item,
  index,
  isInteractive,
  containerTestId,
  focusedIndex,
  onItemClick,
  itemRef,
}: MenuItemRowProps) {
  const itemTestId =
    item['data-testid'] ||
    item.testId ||
    `${containerTestId}-item-${index}`;
  const resolvedTestId =
    isInteractive || !itemTestId?.startsWith('overflow-menu-')
      ? itemTestId
      : undefined;
  const isDanger = item.danger;
  const resolvedAriaLabel = item['aria-label'] || item.ariaLabel || item.label;
  const resolvedTitle = item.title || item.label;
  const secondaryContent = item.count ?? item.secondaryText ?? item.badge;

  return (
    <button
      ref={itemRef}
      type="button"
      role="menuitem"
      disabled={item.disabled}
      tabIndex={isInteractive && focusedIndex === index ? 0 : -1}
      title={resolvedTitle}
      aria-label={resolvedAriaLabel}
      data-testid={resolvedTestId}
      onClick={() => {
        if (item.disabled) return;
        onItemClick(item);
      }}
      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
        item.disabled
          ? 'cursor-not-allowed opacity-40 text-neutral-400 dark:text-neutral-500'
          : isDanger
          ? 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40'
          : 'text-neutral-700 hover:bg-neutral-100 dark:text-neutral-200 dark:hover:bg-neutral-700/60'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {item.icon && (
          <span className="inline-flex shrink-0 items-center">
            {item.icon}
          </span>
        )}
        <span className="truncate">{item.label}</span>
      </div>
      {secondaryContent !== undefined && secondaryContent !== null && (
        <span
          data-testid="icon-button-badge"
          className="shrink-0 font-mono text-[10px] text-fg-subtle"
        >
          {secondaryContent}
        </span>
      )}
    </button>
  );
}
