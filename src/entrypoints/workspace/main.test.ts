import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
// @ts-expect-error tailwind.config is a js module without declaration file
import tailwindConfig from '../../../tailwind.config';

describe('Workspace skin foundation and theme toggle removal', () => {
  describe('workspace main entrypoint', () => {
    beforeEach(() => {
      vi.resetModules();
      const { document, window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
      vi.stubGlobal('window', window);
      vi.stubGlobal('document', document);
      vi.stubGlobal('navigator', window.navigator);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    it('sets document.documentElement.dataset.skin to exlibris and does not force dark class before rendering', async () => {
      const renderMock = vi.fn();
      vi.doMock('react-dom/client', () => ({
        default: {
          createRoot: vi.fn(() => ({
            render: renderMock,
          })),
        },
      }));
      vi.doMock('./Workspace', () => ({
        Workspace: () => null,
      }));

      await import('./main');

      expect(document.documentElement.dataset.skin).toBe('exlibris');
      expect(document.documentElement.classList.contains('dark')).toBe(false);
      expect(renderMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('workspace additive status tokens in tailwind', () => {
    it('defines ok, warn, danger colors in tailwind config', () => {
      const { colors } = tailwindConfig.theme.extend;
      expect(colors.ok).toBe('var(--vsub-ok)');
      expect(colors.warn).toBe('var(--vsub-warn)');
      expect(colors.danger).toBe('var(--vsub-danger)');
    });

    it('defines status tokens in tailwind.css for :root, html.dark, prefers-color-scheme, and exlibris skin', () => {
      const cssContent = readFileSync(resolve(__dirname, '../../assets/tailwind.css'), 'utf-8');

      // :root contains standard status tokens
      const rootBlock = cssContent.slice(cssContent.indexOf(':root {'), cssContent.indexOf('html.dark {'));
      expect(rootBlock).toContain('--vsub-ok: #059669;');
      expect(rootBlock).toContain('--vsub-warn: #d97706;');
      expect(rootBlock).toContain('--vsub-danger: #dc2626;');

      // html.dark contains dark status tokens
      const darkBlock = cssContent.slice(cssContent.indexOf('html.dark {'), cssContent.indexOf('@media (prefers-color-scheme: dark)'));
      expect(darkBlock).toContain('--vsub-ok: #34d399;');
      expect(darkBlock).toContain('--vsub-warn: #fbbf24;');
      expect(darkBlock).toContain('--vsub-danger: #f87171;');

      // prefers-color-scheme dark fallback contains dark status tokens
      const mediaBlock = cssContent.slice(cssContent.indexOf('@media (prefers-color-scheme: dark)'), cssContent.indexOf(":root[data-palette='emerald']"));
      expect(mediaBlock).toContain('--vsub-ok: #34d399;');
      expect(mediaBlock).toContain('--vsub-warn: #fbbf24;');
      expect(mediaBlock).toContain('--vsub-danger: #f87171;');

      // exlibris skin contains exlibris status tokens
      const exlibrisBlock = cssContent.slice(cssContent.indexOf("html[data-skin='exlibris']"));
      expect(exlibrisBlock).toContain('--vsub-ok: #9aae84;');
      expect(exlibrisBlock).toContain('--vsub-warn: #d0a45a;');
      expect(exlibrisBlock).toContain('--vsub-danger: #cf8472;');
    });
  });
});
