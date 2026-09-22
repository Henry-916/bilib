import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
// @ts-expect-error tailwind.config is a js module without declaration file
import tailwindConfig from '../../../tailwind.config';

describe('Group 1: Ex Libris Skin Foundation', () => {
  describe('sidepanel main entrypoint', () => {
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

    it('sets document.documentElement.dataset.skin to exlibris before rendering', async () => {
      const renderMock = vi.fn();
      vi.doMock('react-dom/client', () => ({
        default: {
          createRoot: vi.fn(() => ({
            render: renderMock,
          })),
        },
      }));
      vi.doMock('./App', () => ({
        App: () => null,
      }));

      await import('./main');

      expect(document.documentElement.dataset.skin).toBe('exlibris');
      expect(renderMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('tailwind design tokens and config', () => {
    it('defines fontFamily.serif stack preserving existing mono stack', () => {
      const { fontFamily } = tailwindConfig.theme.extend;
      expect(fontFamily.serif).toEqual([
        'Newsreader',
        'Georgia',
        'Songti SC',
        'Source Han Serif SC',
        'Noto Serif SC',
        'STSong',
        'SimSun',
        'serif',
      ]);
      expect(fontFamily.mono).toEqual([
        'JetBrains Mono',
        'ui-monospace',
        'SFMono-Regular',
        'Menlo',
        'Consolas',
        'Liberation Mono',
        'monospace',
      ]);
    });

    it('defines fontSize with read, quote, and stamp while retaining body 13.5px', () => {
      const { fontSize } = tailwindConfig.theme.extend;
      expect(fontSize.body).toEqual(['13.5px', { lineHeight: '1.65' }]);
      expect(fontSize.read).toEqual(['14px', { lineHeight: '1.78' }]);
      expect(fontSize.quote).toEqual(['18px', { lineHeight: '1.6' }]);
      expect(fontSize.stamp).toEqual(['9.5px', { lineHeight: '1.4', letterSpacing: '0.1em' }]);
    });
  });

  describe('tailwind.css exlibris rules and animations', () => {
    const cssContent = readFileSync(resolve(__dirname, '../../assets/tailwind.css'), 'utf-8');

    it('contains exlibris tokens scoped to html[data-skin="exlibris"] after html.dark', () => {
      const htmlDarkIndex = cssContent.indexOf('html.dark {');
      const exlibrisIndex = cssContent.indexOf("html[data-skin='exlibris']");
      expect(htmlDarkIndex).toBeGreaterThan(-1);
      expect(exlibrisIndex).toBeGreaterThan(htmlDarkIndex);

      expect(cssContent).toContain('--vsub-accent: #c49a6c;');
      expect(cssContent).toContain('--vsub-accent-hover: #ddb98e;');
      expect(cssContent).toContain('--vsub-accent-fg: #161514;');
      expect(cssContent).toContain('--vsub-accent-soft: rgba(196, 154, 108, 0.08);');
      expect(cssContent).toContain('--vsub-accent-soft-hover: rgba(196, 154, 108, 0.12);');
      expect(cssContent).toContain('--vsub-accent-border: rgba(196, 154, 108, 0.22);');
      expect(cssContent).toContain('--vsub-accent-text: #d3a978;');
      expect(cssContent).toContain('--vsub-panel: #161514;');
      expect(cssContent).toContain('--vsub-surface: #1b1a18;');
      expect(cssContent).toContain('--vsub-surface-hover: #1f1d1b;');
      expect(cssContent).toContain('--vsub-surface-strong: #252220;');
      expect(cssContent).toContain('--vsub-raised: rgba(25, 24, 22, 0.7);');
      expect(cssContent).toContain('--vsub-border: rgba(196, 154, 108, 0.12);');
      expect(cssContent).toContain('--vsub-border-strong: rgba(196, 154, 108, 0.2);');
      expect(cssContent).toContain('--vsub-fg: #f0e9df;');
      expect(cssContent).toContain('--vsub-fg-body: #d6cec2;');
      expect(cssContent).toContain('--vsub-fg-muted: #a29889;');
      expect(cssContent).toContain('--vsub-fg-subtle: #8a8073;');
      expect(cssContent).toContain('--vsub-cue-bg: rgba(196, 154, 108, 0.07);');
      expect(cssContent).toContain('--vsub-cue-border: rgba(196, 154, 108, 0.35);');
      expect(cssContent).toContain('--vsub-cue-text: #f0e9df;');
      expect(cssContent).toContain('color-scheme: dark;');
    });

    it('contains chip-in and tip-in animations and binds them to reduced-motion', () => {
      expect(cssContent).toContain('@keyframes chip-in');
      expect(cssContent).toContain('.chip-in { animation: chip-in .16s cubic-bezier(.2, 0, 0, 1) both; }');
      expect(cssContent).toContain('@keyframes tip-in');
      expect(cssContent).toContain('.tip-in { animation: tip-in .14s cubic-bezier(.2, 0, 0, 1) both; }');

      const reducedMotionBlock = cssContent.slice(cssContent.indexOf('@media (prefers-reduced-motion: reduce)'));
      expect(reducedMotionBlock).toContain('.chip-in');
      expect(reducedMotionBlock).toContain('.tip-in');
      expect(reducedMotionBlock).toContain('animation: none;');
    });
  });
});
