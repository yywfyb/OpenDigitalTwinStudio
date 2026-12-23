// 视觉轨 ⑤ 桌面端图标源图：纯 Node（zlib）生成 1024×1024 RGBA PNG（深蓝渐变圆角底 + 白色等轴测立方体）。
// 生成后用 `npx tauri icon src-tauri/icons/source.png` 派生全套平台图标（含 icon.ico）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '../src-tauri/icons');
const SIZE = 1024;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

// 点到线段距离
function distSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const t = clamp01(((px - ax) * abx + (py - ay) * aby) / (abx * abx + aby * aby));
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  return Math.hypot(dx, dy);
}

// 圆角矩形内部判定（<0 在内）
function roundRectDist(px, py, cx, cy, halfW, halfH, r) {
  const qx = Math.abs(px - cx) - halfW + r;
  const qy = Math.abs(py - cy) - halfH + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// 等轴测立方体：外六边形 + 内部 Y 形棱线
const CX = 512;
const CY = 512;
const R = 250;
const HX = R * Math.cos(Math.PI / 6);
const HY = R / 2;
const TOP = [CX, CY - R];
const UR = [CX + HX, CY - HY];
const LR = [CX + HX, CY + HY];
const BOT = [CX, CY + R];
const LL = [CX - HX, CY + HY];
const UL = [CX - HX, CY - HY];
const HEX = [TOP, UR, LR, BOT, LL, UL];
const Y_LINES = [
  [CX, CY, TOP[0], TOP[1]],
  [CX, CY, LR[0], LR[1]],
  [CX, CY, LL[0], LL[1]],
];
const STROKE = 34;

const rgba = Buffer.alloc(SIZE * SIZE * 4);
const c1 = [8, 47, 107]; // 深蓝
const c2 = [14, 165, 233]; // 天蓝

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const px = x + 0.5;
    const py = y + 0.5;
    const i = (y * SIZE + x) * 4;

    // 圆角方形底：margin 56，圆角半径 210
    const dBg = roundRectDist(px, py, SIZE / 2, SIZE / 2, SIZE / 2 - 56, SIZE / 2 - 56, 210);
    const aBg = clamp01(0.5 - dBg);
    if (aBg <= 0) continue;

    const t = clamp01((px + py) / (2 * SIZE));
    let r = mix(c1[0], c2[0], t);
    let g = mix(c1[1], c2[1], t);
    let b = mix(c1[2], c2[2], t);

    // 高光：左上角柔光
    const glow = Math.max(0, 1 - Math.hypot(px - 300, py - 240) / 520);
    r += 34 * glow;
    g += 46 * glow;
    b += 60 * glow;

    // 立方体棱线（外六边形 + Y 形）
    let dMin = Infinity;
    for (let k = 0; k < HEX.length; k++) {
      const a = HEX[k];
      const b2 = HEX[(k + 1) % HEX.length];
      dMin = Math.min(dMin, distSegment(px, py, a[0], a[1], b2[0], b2[1]));
    }
    for (const l of Y_LINES) dMin = Math.min(dMin, distSegment(px, py, l[0], l[1], l[2], l[3]));
    const aLine = clamp01(STROKE / 2 + 0.5 - dMin) * 0.96;
    r = mix(r, 248, aLine);
    g = mix(g, 250, aLine);
    b = mix(b, 255, aLine);

    rgba[i] = Math.round(clamp01(r / 255) * 255);
    rgba[i + 1] = Math.round(clamp01(g / 255) * 255);
    rgba[i + 2] = Math.round(clamp01(b / 255) * 255);
    rgba[i + 3] = Math.round(aBg * 255);
  }
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, 'source.png');
fs.writeFileSync(outFile, encodePng(SIZE, SIZE, rgba));
console.log(`[desktop] 图标源图已生成：${outFile}（${SIZE}×${SIZE}）`);
