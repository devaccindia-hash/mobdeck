// Generates the PWA icons (PNG) with no dependencies: a mini 3x2 deck of colored keys.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');
fs.mkdirSync(OUT, { recursive: true });

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

function png(size, pixel) {
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      raw.set([r, g, b, a], y * stride + 1 + x * 4);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const BG = hex('#0a0a0a');
const KEYS = ['#f5f5f5', '#2e2e2e', '#2e2e2e', '#2e2e2e', '#2e2e2e', '#2e2e2e'].map(hex);

// Is point (px,py) inside a rounded rectangle?
const inRRect = (px, py, x, y, w, h, r) => {
  const cx = Math.min(Math.max(px, x + r), x + w - r);
  const cy = Math.min(Math.max(py, y + r), y + h - r);
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
};

/** Samples the icon at unit coordinates (u, v) in 0..1. `scale` shrinks the keys for maskable icons. */
function sample(u, v, rounded, scale) {
  if (rounded && !inRRect(u, v, 0, 0, 1, 1, 0.22)) return null; // transparent corner
  const gap = 0.05 * scale, k = 0.2 * scale;
  const w = 3 * k + 2 * gap, h = 2 * k + gap;
  const x0 = 0.5 - w / 2, y0 = 0.5 - h / 2;
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      const x = x0 + col * (k + gap), y = y0 + row * (k + gap);
      if (inRRect(u, v, x, y, k, k, k * 0.22)) {
        const c = KEYS[row * 3 + col];
        const shine = 1;
        return c.map((ch) => Math.min(255, Math.round(ch * shine)));
      }
    }
  }
  return BG;
}

function render(size, rounded, scale) {
  const SS = 4; // 4x4 supersampling for smooth edges
  return png(size, (x, y) => {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const c = sample((x + (sx + 0.5) / SS) / size, (y + (sy + 0.5) / SS) / size, rounded, scale);
        if (!c) continue;
        r += c[0]; g += c[1]; b += c[2]; a += 255;
      }
    }
    const n = SS * SS, cov = a / 255;
    return cov ? [r / cov, g / cov, b / cov, a / n].map(Math.round) : [0, 0, 0, 0];
  });
}

fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, true, 1));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, true, 1));
fs.writeFileSync(path.join(OUT, 'icon-maskable-512.png'), render(512, false, 0.8));
console.log('Icons written to', OUT);
