/**
 * Renders the toolbar icons from SVG.
 *
 *   node scripts/make-icons.mjs
 *
 * `icon.svg` is the drawing; `icon-small.svg` is the same drawing with heavier
 * strokes for 16 and 32px, where the thin lines of the full-size version fall
 * below a pixel. Re-run only when either changes; the PNGs are committed.
 */
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, '..', 'src', 'public', 'icon');
const FULL = readFileSync(join(HERE, 'icon.svg'), 'utf8');
const SMALL = readFileSync(join(HERE, 'icon-small.svg'), 'utf8');

mkdirSync(OUT_DIR, { recursive: true });
for (const size of [16, 32, 48, 128]) {
  const svg = size <= 32 ? SMALL : FULL;
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
  writeFileSync(join(OUT_DIR, `${size}.png`), png);
  console.log(`icon/${size}.png`);
}
