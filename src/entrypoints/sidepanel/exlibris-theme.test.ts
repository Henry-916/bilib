import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error tailwind.config is a js module without declaration file
import tailwindConfig from '../../../tailwind.config';

describe('Step 1: Ex Libris Light & Dark CSS Tokens and Order', () => {
  const cssPath = resolve(__dirname, '../../assets/tailwind.css');
  const cssContent = readFileSync(cssPath, 'utf-8');

  it('declares the three exlibris blocks after html.dark in the exact required order', () => {
    const htmlDarkIndex = cssContent.indexOf('html.dark {');
    expect(htmlDarkIndex).toBeGreaterThan(-1);

    const lightSelector = "html[data-skin='exlibris'] {";
    const darkSelector = "html[data-skin='exlibris'].dark {";
    const fallbackMedia = '@media (prefers-color-scheme: dark)';
    const fallbackSelector = "html[data-skin='exlibris']:not([data-theme-ready]) {";

    const lightIndex = cssContent.indexOf(lightSelector);
    const darkIndex = cssContent.indexOf(darkSelector);

    expect(lightIndex).toBeGreaterThan(htmlDarkIndex);
    expect(darkIndex).toBeGreaterThan(lightIndex);

    // Locate the first-frame fallback media query that wraps exlibris fallback
    const fallbackIndex = cssContent.indexOf(fallbackSelector, darkIndex);
    const fallbackMediaIndex = cssContent.lastIndexOf(fallbackMedia, fallbackIndex);

    expect(fallbackIndex).toBeGreaterThan(darkIndex);
    expect(fallbackMediaIndex).toBeGreaterThan(darkIndex);
    expect(fallbackMediaIndex).toBeLessThan(fallbackIndex);
  });

  it('sets appropriate color-scheme for each block', () => {
    const lightBlockStart = cssContent.indexOf("html[data-skin='exlibris'] {");
    const darkBlockStart = cssContent.indexOf("html[data-skin='exlibris'].dark {");
    const fallbackBlockStart = cssContent.indexOf("html[data-skin='exlibris']:not([data-theme-ready]) {");

    const lightBlock = cssContent.slice(lightBlockStart, darkBlockStart);
    const darkBlock = cssContent.slice(darkBlockStart, fallbackBlockStart);
    const fallbackBlockEnd = cssContent.indexOf('}\n  }', fallbackBlockStart);
    const fallbackBlock = cssContent.slice(fallbackBlockStart, fallbackBlockEnd !== -1 ? fallbackBlockEnd + 4 : undefined);

    expect(lightBlock).toContain('color-scheme: light;');
    expect(darkBlock).toContain('color-scheme: dark;');
    expect(fallbackBlock).toContain('color-scheme: dark;');
  });

  const expectedLightTokens: Record<string, string> = {
    '--vsub-panel': '#f9f7f3',
    '--vsub-surface': '#ffffff',
    '--vsub-surface-hover': '#eeeae3',
    '--vsub-surface-strong': '#e8e3da',
    '--vsub-raised': 'rgba(255, 255, 255, 0.92)',
    '--vsub-border': 'rgba(160, 112, 63, 0.12)',
    '--vsub-border-strong': 'rgba(160, 112, 63, 0.2)',
    '--vsub-accent': '#a0703f',
    '--vsub-accent-hover': '#8a5f33',
    '--vsub-accent-fg': '#ffffff',
    '--vsub-accent-soft': 'rgba(160, 112, 63, 0.08)',
    '--vsub-accent-soft-hover': 'rgba(160, 112, 63, 0.12)',
    '--vsub-accent-border': 'rgba(160, 112, 63, 0.22)',
    '--vsub-accent-text': '#7a4f25',
    '--vsub-fg': '#2b2620',
    '--vsub-fg-body': '#3d362e',
    '--vsub-fg-muted': '#5f564a',
    '--vsub-fg-subtle': '#6d6356',
    '--vsub-cue-bg': 'rgba(160, 112, 63, 0.14)',
    '--vsub-cue-border': 'rgba(160, 112, 63, 0.7)',
    '--vsub-cue-text': '#2b2620',
    '--vsub-ok': '#546d3d',
    '--vsub-warn': '#7d5410',
    '--vsub-danger': '#a8452f',
    '--vsub-accent-rgb': '160 112 63',
    '--vsub-danger-rgb': '168 69 47',
    '--vsub-warn-rgb': '125 84 16',
    '--vsub-shelf': '#f0ede7',
    '--vsub-rail': '#f4f1ec',
    '--vsub-popover': 'rgba(255, 255, 255, 0.98)',
    '--vsub-fg-strong': '#3a332b',
    '--vsub-fg-quiet': '#544b40',
    '--vsub-fg-faint': '#786d60',
    '--vsub-fg-disabled': '#b0a697',
    '--vsub-accent-label': '#6e5431',
    '--vsub-highlight': '#7a4f25',
    '--vsub-input-border': 'rgba(110, 84, 49, 0.32)',
    '--vsub-cue-bar': '#a0703f',
    '--vsub-shadow-pop': '0 14px 34px rgba(74, 56, 30, 0.14)',
    '--vsub-shadow-plate': '0 12px 28px rgba(74, 56, 30, 0.1)',
    '--vsub-shadow-dock': '0 1px 3px rgba(74, 56, 30, 0.06)',
  };

  const expectedDarkTokens: Record<string, string> = {
    '--vsub-panel': '#161514',
    '--vsub-surface': '#1b1a18',
    '--vsub-surface-hover': '#1f1d1b',
    '--vsub-surface-strong': '#252220',
    '--vsub-raised': 'rgba(25, 24, 22, 0.7)',
    '--vsub-border': 'rgba(196, 154, 108, 0.12)',
    '--vsub-border-strong': 'rgba(196, 154, 108, 0.2)',
    '--vsub-accent': '#c49a6c',
    '--vsub-accent-hover': '#ddb98e',
    '--vsub-accent-fg': '#161514',
    '--vsub-accent-soft': 'rgba(196, 154, 108, 0.08)',
    '--vsub-accent-soft-hover': 'rgba(196, 154, 108, 0.12)',
    '--vsub-accent-border': 'rgba(196, 154, 108, 0.22)',
    '--vsub-accent-text': '#d3a978',
    '--vsub-fg': '#f0e9df',
    '--vsub-fg-body': '#d6cec2',
    '--vsub-fg-muted': '#a29889',
    '--vsub-fg-subtle': '#8a8073',
    '--vsub-cue-bg': 'rgba(196, 154, 108, 0.07)',
    '--vsub-cue-border': 'rgba(196, 154, 108, 0.35)',
    '--vsub-cue-text': '#f0e9df',
    '--vsub-ok': '#9aae84',
    '--vsub-warn': '#d0a45a',
    '--vsub-danger': '#cf8472',
    '--vsub-accent-rgb': '196 154 108',
    '--vsub-danger-rgb': '207 132 114',
    '--vsub-warn-rgb': '208 164 90',
    '--vsub-shelf': '#121110',
    '--vsub-rail': '#1a1917',
    '--vsub-popover': 'rgba(28, 26, 24, 0.96)',
    '--vsub-fg-strong': '#e3d8c8',
    '--vsub-fg-quiet': '#b9b0a4',
    '--vsub-fg-faint': '#6e655a',
    '--vsub-fg-disabled': '#5a5249',
    '--vsub-accent-label': '#a08558',
    '--vsub-highlight': '#e8c79c',
    '--vsub-input-border': 'rgba(196, 154, 108, 0.2)',
    '--vsub-cue-bar': 'transparent',
    '--vsub-shadow-pop': '0 14px 34px rgba(0, 0, 0, 0.55)',
    '--vsub-shadow-plate': '0 18px 40px rgba(0, 0, 0, 0.45)',
    '--vsub-shadow-dock': 'none',
  };

  it('contains all 41 tokens with correct values in the light mode block', () => {
    const lightBlockStart = cssContent.indexOf("html[data-skin='exlibris'] {");
    const darkBlockStart = cssContent.indexOf("html[data-skin='exlibris'].dark {");
    const lightBlock = cssContent.slice(lightBlockStart, darkBlockStart);

    expect(Object.keys(expectedLightTokens)).toHaveLength(41);
    for (const [token, value] of Object.entries(expectedLightTokens)) {
      expect(lightBlock).toContain(`${token}: ${value};`);
    }
  });

  it('contains all 41 tokens with correct values in the dark mode block', () => {
    const darkBlockStart = cssContent.indexOf("html[data-skin='exlibris'].dark {");
    const fallbackBlockStart = cssContent.indexOf("html[data-skin='exlibris']:not([data-theme-ready]) {");
    const darkBlock = cssContent.slice(darkBlockStart, fallbackBlockStart);

    expect(Object.keys(expectedDarkTokens)).toHaveLength(41);
    for (const [token, value] of Object.entries(expectedDarkTokens)) {
      expect(darkBlock).toContain(`${token}: ${value};`);
    }
  });

  it('contains all 41 tokens with correct dark values in the first-frame fallback block', () => {
    const fallbackBlockStart = cssContent.indexOf("html[data-skin='exlibris']:not([data-theme-ready]) {");
    const fallbackBlock = cssContent.slice(fallbackBlockStart);

    for (const [token, value] of Object.entries(expectedDarkTokens)) {
      expect(fallbackBlock).toContain(`${token}: ${value};`);
    }
  });

  it('maps the new tokens in tailwind.config.js correctly', () => {
    const { colors, borderColor, boxShadow } = tailwindConfig.theme.extend;

    expect(colors.shelf).toBe('var(--vsub-shelf)');
    expect(colors.rail).toBe('var(--vsub-rail)');
    expect(colors.popover).toBe('var(--vsub-popover)');
    expect(colors.highlight).toBe('var(--vsub-highlight)');

    expect(colors.accent.label).toBe('var(--vsub-accent-label)');

    expect(colors.fg.strong).toBe('var(--vsub-fg-strong)');
    expect(colors.fg.quiet).toBe('var(--vsub-fg-quiet)');
    expect(colors.fg.faint).toBe('var(--vsub-fg-faint)');
    expect(colors.fg.disabled).toBe('var(--vsub-fg-disabled)');

    expect(borderColor.input).toBe('var(--vsub-input-border)');
    expect(borderColor['input-border']).toBe('var(--vsub-input-border)');

    expect(boxShadow.pop).toBe('var(--vsub-shadow-pop)');
    expect(boxShadow.plate).toBe('var(--vsub-shadow-plate)');
  });
});
