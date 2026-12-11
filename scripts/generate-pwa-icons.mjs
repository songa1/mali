#!/usr/bin/env node
/**
 * Generates PWA PNG icons (192x192, 512x512, maskable 512x512, apple-touch-icon 180x180)
 * from public/icon.svg. Uses sharp if installed, otherwise falls back to a built-in
 * zero-dependency anti-aliased PNG rasterizer matching the refined Mali emblem.
 *
 * Usage: node scripts/generate-pwa-icons.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const publicDir = path.join(rootDir, 'public');
const svgPath = path.join(publicDir, 'icon.svg');

if (!fs.existsSync(svgPath)) {
  console.error('Missing public/icon.svg');
  process.exit(1);
}

const svgContent = fs.readFileSync(svgPath, 'utf8');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pointInRoundedRect(x, y, size, radius) {
  if (radius <= 0) return true;
  const cx = Math.min(Math.max(x, radius), size - radius);
  const cy = Math.min(Math.max(y, radius), size - radius);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const LEFT_WING = [
  [118, 368],
  [118, 152],
  [126, 144],
  [174, 144],
  [256, 258],
  [256, 332],
  [168, 208],
  [168, 368],
];

const RIGHT_WING = [
  [394, 368],
  [394, 152],
  [386, 144],
  [338, 144],
  [256, 258],
  [256, 332],
  [344, 208],
  [344, 368],
];

const CREST_DIAMOND = [
  [256, 122],
  [284, 150],
  [256, 178],
  [228, 150],
];

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function bgGradientColor(px, py) {
  const t = Math.min(1, Math.max(0, (px * 0.45 + py * 0.55)));
  const stops = [
    { t: 0, rgb: [18, 153, 119] },   // #129977
    { t: 0.55, rgb: [13, 122, 95] }, // #0D7A5F
    { t: 1, rgb: [6, 78, 59] },      // #064E3B
  ];
  const s0 = t <= 0.55 ? stops[0] : stops[1];
  const s1 = t <= 0.55 ? stops[1] : stops[2];
  const localT = (t - s0.t) / (s1.t - s0.t);
  return [
    lerp(s0.rgb[0], s1.rgb[0], localT),
    lerp(s0.rgb[1], s1.rgb[1], localT),
    lerp(s0.rgb[2], s1.rgb[2], localT),
  ];
}

function sampleForeground(vx, vy) {
  if (pointInPolygon(vx, vy, CREST_DIAMOND)) return [110, 231, 183]; // #6EE7B7
  if (pointInPolygon(vx, vy, LEFT_WING)) return [255, 255, 255];     // #FFFFFF
  if (pointInPolygon(vx, vy, RIGHT_WING)) return [209, 250, 229];    // #D1FAE5
  return null;
}

function renderIcon(size, { maskable = false }) {
  const rgba = Buffer.alloc(size * size * 4);
  const cornerRadius = maskable ? 0 : size * (120 / 512);
  const pad = maskable ? 0.14 : 0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inRect = pointInRoundedRect(x + 0.5, y + 0.5, size, cornerRadius);
      if (!inRect) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
        continue;
      }

      const bg = bgGradientColor((x + 0.5) / size, (y + 0.5) / size);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;

      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const px = (x + 0.25 + sx * 0.5) / size;
          const py = (y + 0.25 + sy * 0.5) / size;
          const nx = (px - pad) / (1 - 2 * pad);
          const ny = (py - pad) / (1 - 2 * pad);

          const fg = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 ? sampleForeground(nx * 512, ny * 512) : null;
          if (fg) {
            rSum += fg[0];
            gSum += fg[1];
            bSum += fg[2];
          } else {
            rSum += bg[0];
            gSum += bg[1];
            bSum += bg[2];
          }
        }
      }

      rgba[idx] = Math.round(rSum / 4);
      rgba[idx + 1] = Math.round(gSum / 4);
      rgba[idx + 2] = Math.round(bSum / 4);
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

async function main() {
  fs.mkdirSync(publicDir, { recursive: true });

  const targets = [
    { file: 'pwa-192x192.png', size: 192, maskable: false },
    { file: 'pwa-512x512.png', size: 512, maskable: false },
    { file: 'pwa-maskable-512x512.png', size: 512, maskable: true },
    { file: 'apple-touch-icon.png', size: 180, maskable: false },
  ];

  let sharp = null;
  try {
    const mod = await import('sharp');
    sharp = mod.default;
  } catch {
    sharp = null;
  }

  for (const t of targets) {
    const outPath = path.join(publicDir, t.file);
    if (sharp) {
      if (t.maskable) {
        const inner = Math.round(t.size * 0.72);
        const logoBuf = await sharp(Buffer.from(svgContent)).resize(inner, inner).png().toBuffer();
        await sharp({
          create: {
            width: t.size,
            height: t.size,
            channels: 4,
            background: { r: 13, g: 122, b: 95, alpha: 1 },
          },
        })
          .composite([{ input: logoBuf, gravity: 'center' }])
          .png()
          .toFile(outPath);
      } else {
        await sharp(Buffer.from(svgContent)).resize(t.size, t.size).png().toFile(outPath);
      }
    } else {
      const buf = renderIcon(t.size, { maskable: t.maskable });
      fs.writeFileSync(outPath, buf);
    }
    console.log(`Generated ${t.file} (${t.size}x${t.size}${t.maskable ? ', maskable' : ''})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
