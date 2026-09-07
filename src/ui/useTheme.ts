import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_SETTINGS, send, type Settings, type Theme } from '@/core/messaging';

const SYSTEM_DARK = '(prefers-color-scheme: dark)';

/**
 * Applies the stored theme to the document root.
 *
 * Both entrypoints call this. It reads the setting through the worker (so the
 * merge with DEFAULT_SETTINGS happens in one place) but watches
 * chrome.storage directly, which is what makes a change on the options page
 * show up in an already-open side panel without a reload.
 */
export function useTheme(): [Theme, (next: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(DEFAULT_SETTINGS.theme);

  useEffect(() => {
    void send({ type: 'GET_SETTINGS' }).then((s) => setTheme(s.theme));

    const onStorage = (changes: Record<string, chrome.storage.StorageChange>) => {
      const next = changes['settings']?.newValue as Settings | undefined;
      if (next?.theme) setTheme(next.theme);
    };
    chrome.storage.local.onChanged.addListener(onStorage);
    return () => chrome.storage.local.onChanged.removeListener(onStorage);
  }, []);

  useEffect(() => {
    const media = window.matchMedia(SYSTEM_DARK);
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
      // Retires the pre-hydration fallback in tailwind.css.
      document.documentElement.setAttribute('data-theme-ready', '');
    };

    apply();
    if (theme !== 'system') return;
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  const persist = useCallback((next: Theme) => {
    setTheme(next);
    // Read-modify-write: the panel must not clobber the provider list it is
    // not showing.
    void send({ type: 'GET_SETTINGS' }).then((s) =>
      send({ type: 'SET_SETTINGS', settings: { ...s, theme: next } }),
    );
  }, []);

  return [theme, persist];
}
