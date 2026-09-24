import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Every colour in the UI comes from the Ex Libris tokens in tailwind.css, so
 * light and dark stay in step. Earlier reskins only grepped for hex and rgba()
 * and missed Tailwind's own palette names (`text-amber-500`), which survived
 * unthemed for three rounds. This fails the build instead.
 */
const SRC = resolve(__dirname, '..');
// Theme-tile previews draw a fixed theme on purpose; they must not follow the page.
const ALLOWED = new Set(['entrypoints/options/themePreview.ts']);

const PALETTE =
  /\b(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
const PLAIN = /\b(?:bg|text|border|ring|from|to|via)-(?:white|black)\b/;
const DARK_VARIANT = /\bdark:[a-z]/;
const LITERAL = /#[0-9a-fA-F]{6}\b|rgba?\(\s*\d/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('UI colours come only from tokens', () => {
  const files = [...sources(join(SRC, 'entrypoints')), ...sources(join(SRC, 'ui'))]
    .map((path) => relative(SRC, path).replace(/\\/g, '/'))
    .filter((path) => !ALLOWED.has(path));

  it('finds the UI sources', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('uses no Tailwind palette colours, dark: variants or colour literals in components', () => {
    const offenders: string[] = [];
    for (const file of files) {
      const lines = readFileSync(join(SRC, file), 'utf8').split(/\r?\n/);
      lines.forEach((line, index) => {
        const tsx = file.endsWith('.tsx');
        if (
          PALETTE.test(line) ||
          PLAIN.test(line) ||
          DARK_VARIANT.test(line) ||
          (tsx && LITERAL.test(line))
        ) {
          offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 120)}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });
});
