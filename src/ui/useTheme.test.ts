import { describe, it, expect, vi, beforeEach } from 'vitest';
import React, { act } from 'react';
import TestRenderer from 'react-test-renderer';
import { useTheme } from './useTheme';
import { send } from '@/core/messaging';

vi.mock('@/core/messaging', async () => {
  const actual = await vi.importActual<typeof import('@/core/messaging')>('@/core/messaging');
  return {
    ...actual,
    send: vi.fn().mockImplementation(async (msg: { type: string }) => {
      if (msg.type === 'GET_SETTINGS') {
        return { theme: 'system' };
      }
      return { ok: true };
    }),
  };
});

function TestThemeConsumer({ onHook }: { onHook: (hook: ReturnType<typeof useTheme>) => void }) {
  const hook = useTheme();
  onHook(hook);
  return null;
}

describe('useTheme hook contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('window', {
      matchMedia: () => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    vi.stubGlobal('document', {
      documentElement: {
        classList: { toggle: vi.fn() },
        setAttribute: vi.fn(),
      },
    });
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          onChanged: {
            addListener: vi.fn(),
            removeListener: vi.fn(),
          },
        },
      },
    };
  });

  it('persists theme directly via UPDATE_SETTINGS patch without full GET/SET flow', async () => {
    let hook!: ReturnType<typeof useTheme>;
    await act(async () => {
      TestRenderer.create(
        React.createElement(TestThemeConsumer, {
          onHook: (h) => {
            hook = h;
          },
        }),
      );
    });

    vi.mocked(send).mockClear();

    await act(async () => {
      hook[1]('dark');
    });

    expect(send).toHaveBeenCalledWith({
      type: 'UPDATE_SETTINGS',
      patch: { theme: 'dark' },
    });
    expect(send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'SET_SETTINGS' }),
    );
  });
});
