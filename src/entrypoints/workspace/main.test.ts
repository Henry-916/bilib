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

    it('does not force the dark class or a skin attribute before rendering', async () => {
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

      expect(document.documentElement.dataset.skin).toBeUndefined();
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

    it('defines status tokens in tailwind.css for :root, html.dark and the first-frame fallback', () => {
      const cssContent = readFileSync(resolve(__dirname, '../../assets/tailwind.css'), 'utf-8');
      const darkStart = cssContent.indexOf('html.dark {');
      const mediaStart = cssContent.indexOf('@media (prefers-color-scheme: dark)');

      const rootBlock = cssContent.slice(cssContent.indexOf(':root {'), darkStart);
      expect(rootBlock).toContain('--vsub-ok: #546d3d;');
      expect(rootBlock).toContain('--vsub-warn: #7d5410;');
      expect(rootBlock).toContain('--vsub-danger: #a8452f;');

      for (const block of [cssContent.slice(darkStart, mediaStart), cssContent.slice(mediaStart)]) {
        expect(block).toContain('--vsub-ok: #9aae84;');
        expect(block).toContain('--vsub-warn: #d0a45a;');
        expect(block).toContain('--vsub-danger: #cf8472;');
      }
    });
  });
});
