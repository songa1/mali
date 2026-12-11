#!/usr/bin/env node
/**
 * Generates PWA PNG icons (192x192, 512x512, maskable 512x512, apple-touch-icon 180x180)
 * from public/icon.svg. Uses sharp if installed, otherwise falls back to a built-in
 * zero-dependency anti-aliased PNG rasterizer matching the Mali "M" mark.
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

function extractPrimaryColor(svg) {
  const fillMatch = svg.match(/<rect[^>]*fill="(#?[0-9a-fA-F]{6})"/);
  if (!fillMatch) return [13, 122, 95];
  const hex = fillMatch[1].replace('#', '');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter none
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

function pointInM(nx, ny) {
  // Normalized [0, 1] coordinates matching the "M" path inside viewBox 512x512
  // Left stem: x in [0.25, 0.34375], y in [0.28125, 0.71875]
  // Right stem: x in [0.65625, 0.75], y in [0.28125, 0.71875]
  if (ny < 0.28125 || ny > 0.71875) return false;
  if (nx >= 0.25 && nx <= 0.34375) return true;
  if (nx >= 0.65625 && nx <= 0.75) return true;

  // Left diagonal: from (0.25..0.3515, 0.28125) down to (0.4726..0.5273, 0.6445)
  if (nx >= 0.25 && nx <= 0.5 && ny >= 0.28125 && ny <= 0.6445) {
    const t = (ny - 0.28125) / (0.6445 - 0.28125);
    const center = 0.30 + t * (0.5 - 0.30);
    if (Math.abs(nx - center) <= 0.052) return true;
  }
  // Right diagonal: symmetric
  if (nx >= 0.5 && nx <= 0.75 && ny >= 0.28125 && ny <= 0.6445) {
    const t = (ny - 0.28125) / (0.6445 - 0.28125);
    const center = 0.70 - t * (0.70 - 0.5);
    if (Math.abs(nx - center) <= 0.052) return true;
  }
  return false;
}

function renderIcon(size, { maskable = false, bgRgb }) {
  const rgba = Buffer.alloc(size * size * 4);
  const cornerRadius = maskable ? 0 : size * (112 / 512);
  // Maskable icons keep logo within central 72% safe zone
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

      // 2x2 supersampling for crisp edges
      let hits = 0;
      for (let sy = 0; sy < 2; sy++) {
        for (let sx = 0; sx < 2; sx++) {
          const px = (x + 0.25 + sx * 0.5) / size;
          const py = (y + 0.25 + sy * 0.5) / size;
          const nx = (px - pad) / (1 - 2 * pad);
          const ny = (py - pad) / (1 - 2 * pad);
          if (nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1 && pointInM(nx, ny)) {
            hits++;
          }
        }
      }

      const alphaM = hits / 4;
      rgba[idx] = Math.round(bgRgb[0] * (1 - alphaM) + 255 * alphaM);
      rgba[idx + 1] = Math.round(bgRgb[1] * (1 - alphaM) + 255 * alphaM);
      rgba[idx + 2] = Math.round(bgRgb[2] * (1 - alphaM) + 255 * alphaM);
      rgba[idx + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

async function main() {
  fs.mkdirSync(publicDir, { recursive: true });
  const bgRgb = extractPrimaryColor(svgContent);

  const targets = [
    { file: 'pwa-192x192.png', size: 192, maskable: false },
    { file: 'pwa-512x512.png', size: 512, maskable: false },
    { file: 'pwa-maskable-512x512.png', size: 512, maskable: true },
    { file: 'apple-touch-icon.png', size: 180, maskable: false },
  ];

  // Try sharp if available (e.g. if user swaps SVG with complex paths)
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
            background: { r: bgRgb[0], g: bgRgb[1], b: bgRgb[2], alpha: 1 },
          },
        })
          .composite([{ input: logoBuf, gravity: 'center' }])
          .png()
          .toFile(outPath);
      } else {
        await sharp(Buffer.from(svgContent)).resize(t.size, t.size).png().toFile(outPath);
      }
    } else {
      const buf = renderIcon(t.size, { maskable: t.maskable, bgRgb });
      fs.writeFileSync(outPath, buf);
    }
    console.log(`Generated ${t.file} (${t.size}x${t.size}${t.maskable ? ', maskable' : ''})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
