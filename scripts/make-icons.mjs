/**
 * Generates the toolbar icons.
 *
 * Hand-rolled PNG encoding rather than a dependency: the shape is four
 * rectangles and a rounded square, and pulling in an image library (or a
 * headless browser) to draw that would cost more than it saves. Node's zlib is
 * the only thing needed — a PNG is a header, one deflated block of RGBA rows
 * with a filter byte each, and a CRC per chunk.
 *
 *   node scripts/make-icons.mjs
 *
 * Re-run it only when the design changes; the output is committed.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'public', 'icon');
const SIZES = [16, 32, 48, 128];

/** Deep indigo plate, near-white subtitle lines — legible on either toolbar. */
const PLATE = [37, 42, 71, 255];
const INK = [244, 245, 250, 255];
const ACCENT = [96, 133, 255, 255];

/**
 * The subtitle lines, as fractions of the icon: [x, y, width, height].
 * Fractions rather than pixels so 16px and 128px are the same picture.
 */
const LINES = [
  [0.2, 0.34, 0.6, 0.1, INK],
  [0.2, 0.5, 0.42, 0.1, INK],
  [0.66, 0.5, 0.14, 0.1, ACCENT],
  [0.2, 0.66, 0.32, 0.1, INK],
];

function render(size) {
  const px = new Uint8Array(size * size * 4);
  const radius = size * 0.22;

  const put = (x, y, [r, g, b, a]) => {
    const i = (y * size + x) * 4;
    // Straight source-over, which for these opaque colours is just a copy.
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  };

  // Rounded square: inside everywhere except the four corner quadrants, and
  // there only within `radius` of the corner's centre.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = x < radius ? radius : x > size - radius ? size - radius : x;
      const cy = y < radius ? radius : y > size - radius ? size - radius : y;
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius + 0.5 || (cx === x && cy === y)) {
        put(x, y, PLATE);
      }
    }
  }

  for (const [fx, fy, fw, fh, colour] of LINES) {
    // At 16px a 0.1-high bar rounds to 1.6 — round up so no line disappears.
    const h = Math.max(1, Math.round(fh * size));
    const w = Math.max(1, Math.round(fw * size));
    const x0 = Math.round(fx * size);
    const y0 = Math.round(fy * size);
    for (let y = y0; y < Math.min(y0 + h, size); y++) {
      for (let x = x0; x < Math.min(x0 + w, size); x++) put(x, y, colour);
    }
  }

  return px;
}

function png(size, rgba) {
  const stride = size * 4;
  // Filter byte 0 (None) in front of every row.
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  // 10-12 stay zero: deflate, adaptive filtering, no interlacing.

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, body) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([head, typed, crc]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

mkdirSync(OUT_DIR, { recursive: true });
for (const size of SIZES) {
  const file = join(OUT_DIR, `${size}.png`);
  writeFileSync(file, png(size, render(size)));
  console.log('wrote', file);
}
