// 点云轻量解析器（纯 JS、零依赖；浏览器与 Node 均可直接运行 / 单测）
// 支持格式：
//   PLY  ascii / binary_little_endian / binary_big_endian（vertex 元素：x y z + red green blue / r g b；无 RGB 时按高程着色）
//   PCD  ascii / binary（FIELDS 含 x y z，可选 rgb / rgba 打包色；binary_compressed 不支持并给出明确报错）
//   LAS  1.0–1.4，点格式 0/1/2/3/6/7/8（RGB：格式 2/3/7/8；LAZ 压缩不支持）
// 轻量策略：
//   - 抽样：stride = ceil(total / maxPoints)，解析阶段只读取被抽中的点，内存与渲染顶点数都受 maxPoints（默认 15 万，硬上限 200 万）约束
//   - 坐标按文件原样读取（不做 Z-up→Y-up 自动旋转；真实 CAD/GIS 点云可在节点 transform.rotation 里旋转 -90°）
//   - 返回 positions（Float32Array，3/点）与 colors（Float32Array RGBA，4/点，0..1）

export const POINTCLOUD_FORMATS = ['ply', 'pcd', 'las'];
export const DEFAULT_MAX_POINTS = 150000;
export const HARD_MAX_POINTS = 2000000;

export function normalizeMaxPoints(v) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_POINTS;
  return Math.min(n, HARD_MAX_POINTS);
}

function latin1(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return s;
}

export function detectPointCloudFormat(urlOrName = '', bytes = null) {
  let sniff = '';
  if (bytes && bytes.length >= 4) {
    if (bytes[0] === 0x4c && bytes[1] === 0x41 && bytes[2] === 0x53 && bytes[3] === 0x46) sniff = 'las';
    if (!sniff) {
      const head = latin1(bytes.subarray(0, Math.min(96, bytes.length)));
      if (/^ply\r?\n/.test(head)) sniff = 'ply';
      else if (/^#\s*\.?PCD/i.test(head) || (/^VERSION\b/m.test(head) && /^FIELDS\b/m.test(head))) sniff = 'pcd';
    }
  }
  if (sniff) return sniff;
  const m = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(String(urlOrName || ''));
  const ext = m ? m[1].toLowerCase() : '';
  return POINTCLOUD_FORMATS.includes(ext) ? ext : null;
}

function planSample(total, maxPoints) {
  const cap = normalizeMaxPoints(maxPoints);
  const stride = total > cap ? Math.ceil(total / cap) : 1;
  const slots = total > cap ? Math.min(cap, Math.ceil(total / stride)) : total;
  return { cap, stride, slots };
}

// ---------------- 高程色带（无 RGB 点云的兜底配色） ----------------
const RAMP = [
  [0.0, [0.16, 0.42, 0.95]],
  [0.35, [0.1, 0.74, 0.86]],
  [0.6, [0.36, 0.9, 0.5]],
  [0.82, [1.0, 0.82, 0.3]],
  [1.0, [1.0, 0.42, 0.24]],
];

function rampColor(t) {
  const k = Math.min(1, Math.max(0, t));
  for (let i = 1; i < RAMP.length; i++) {
    if (k <= RAMP[i][0]) {
      const [t0, c0] = RAMP[i - 1];
      const [t1, c1] = RAMP[i];
      const f = (k - t0) / (t1 - t0 || 1);
      return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
    }
  }
  return RAMP[RAMP.length - 1][1];
}

function clampByte(v) {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(v) ? v : 0)));
}

// ---------------- PLY ----------------
const PLY_TYPES = {
  char: [1, 'i8'], int8: [1, 'i8'], uchar: [1, 'u8'], uint8: [1, 'u8'],
  short: [2, 'i16'], int16: [2, 'i16'], ushort: [2, 'u16'], uint16: [2, 'u16'],
  int: [4, 'i32'], int32: [4, 'i32'], uint: [4, 'u32'], uint32: [4, 'u32'],
  float: [4, 'f32'], float32: [4, 'f32'], double: [8, 'f64'], float64: [8, 'f64'],
};

function readPlyValue(dv, off, t, le) {
  switch (t[1]) {
    case 'i8': return dv.getInt8(off);
    case 'u8': return dv.getUint8(off);
    case 'i16': return dv.getInt16(off, le);
    case 'u16': return dv.getUint16(off, le);
    case 'i32': return dv.getInt32(off, le);
    case 'u32': return dv.getUint32(off, le);
    case 'f32': return dv.getFloat32(off, le);
    case 'f64': return dv.getFloat64(off, le);
    default: return NaN;
  }
}

function normColorByte(v, t) {
  if (!Number.isFinite(v)) return 0;
  let b;
  if (t[1] === 'f32' || t[1] === 'f64') b = v * 255;
  else if (t[0] === 1) b = v;
  else if (t[0] === 2) b = v / 257;
  else b = v / 65537;
  return clampByte(b);
}

function findHeaderEnd(text) {
  const m = /(^|\r?\n)end_header[ \t]*\r?\n/.exec(text);
  if (!m) return -1;
  return m.index + m[0].length;
}

function parsePly(buf, maxPoints) {
  const scanLen = Math.min(buf.length, 65536);
  const headEnd = findHeaderEnd(latin1(buf.subarray(0, scanLen)));
  if (headEnd < 0) throw new Error('PLY 文件缺少 end_header 或文件过短');
  const header = latin1(buf.subarray(0, headEnd));
  const lines = header.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!/^ply$/i.test(lines[0] || '')) throw new Error('不是合法 PLY（缺少 ply 魔数）');
  let format = null;
  const elements = [];
  let cur = null;
  for (const line of lines.slice(1)) {
    const parts = line.split(/\s+/);
    const key = parts[0].toLowerCase();
    if (key === 'format') format = (parts[1] || '').toLowerCase();
    else if (key === 'element') {
      cur = { name: parts[1], count: parseInt(parts[2], 10) || 0, props: [] };
      elements.push(cur);
    } else if (key === 'property' && cur) {
      if (parts[1] === 'list') {
        cur.props.push({ name: parts[4], list: true, countType: parts[2], type: parts[3] });
      } else {
        const t = PLY_TYPES[parts[1]];
        if (!t) throw new Error(`PLY 属性类型不支持：${parts[1]}（${cur.name}.${parts[2]}）`);
        cur.props.push({ name: parts[2], type: t, size: t[0] });
      }
    }
  }
  const vertexIdx = elements.findIndex((e) => e.name === 'vertex');
  if (vertexIdx < 0) throw new Error('PLY 缺少 vertex 元素');
  const vertex = elements[vertexIdx];
  const total = vertex.count;
  if (!total) throw new Error('PLY vertex 数量为 0');
  const props = vertex.props;
  if (props.some((p) => p.list)) throw new Error('PLY vertex 含列表属性，暂不支持');
  const lower = props.map((p) => String(p.name).toLowerCase());
  const ix = lower.indexOf('x');
  const iy = lower.indexOf('y');
  const iz = lower.indexOf('z');
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('PLY vertex 缺少 x/y/z 属性');
  const ir = Math.max(lower.indexOf('red'), lower.indexOf('r'));
  const ig = Math.max(lower.indexOf('green'), lower.indexOf('g'));
  const ib = Math.max(lower.indexOf('blue'), lower.indexOf('b'));
  const hasRgb = ir >= 0 && ig >= 0 && ib >= 0;
  const { cap, stride, slots } = planSample(total, maxPoints);
  const positions = new Float32Array(slots * 3);
  const rgb = hasRgb ? new Uint8Array(slots * 3) : null;
  let count = 0;
  const push = (x, y, z, r, g, b) => {
    if (count >= slots || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    positions[count * 3] = x;
    positions[count * 3 + 1] = y;
    positions[count * 3 + 2] = z;
    if (hasRgb) {
      rgb[count * 3] = r;
      rgb[count * 3 + 1] = g;
      rgb[count * 3 + 2] = b;
    }
    count++;
  };

  if (format === 'ascii') {
    const text = latin1(buf.subarray(headEnd));
    const allLines = text.split(/\r?\n/);
    let skipLines = 0;
    for (let i = 0; i < vertexIdx; i++) skipLines += elements[i].count;
    let skipped = 0;
    let k = 0;
    for (const raw of allLines) {
      const ln = raw.trim();
      if (!ln) continue;
      if (skipped < skipLines) { skipped++; continue; }
      if (k >= total) break;
      const row = k++;
      if (row % stride !== 0) continue;
      const tok = ln.split(/\s+/);
      const x = parseFloat(tok[ix]);
      const y = parseFloat(tok[iy]);
      const z = parseFloat(tok[iz]);
      if (hasRgb) {
        push(x, y, z,
          normColorByte(parseFloat(tok[ir]), props[ir].type),
          normColorByte(parseFloat(tok[ig]), props[ig].type),
          normColorByte(parseFloat(tok[ib]), props[ib].type));
      } else {
        push(x, y, z, 0, 0, 0);
      }
    }
    if (k < total) throw new Error(`PLY ASCII 数据行不足（声明 ${total}，实际 ${k}）`);
  } else if (format === 'binary_little_endian' || format === 'binary_big_endian') {
    const le = format === 'binary_little_endian';
    let offset = headEnd;
    for (let i = 0; i < vertexIdx; i++) {
      const e = elements[i];
      if (e.props.some((p) => p.list)) throw new Error('PLY 头部含列表属性元素，二进制解析暂不支持');
      offset += e.count * e.props.reduce((s, p) => s + p.size, 0);
    }
    const recSize = props.reduce((s, p) => s + p.size, 0);
    if (offset + recSize * total > buf.length) throw new Error('PLY 二进制数据长度不足（文件被截断）');
    const propOff = [];
    let po = 0;
    for (const p of props) { propOff.push(po); po += p.size; }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    for (let i = 0; i < total; i += stride) {
      const base = offset + i * recSize;
      const x = readPlyValue(dv, base + propOff[ix], props[ix].type, le);
      const y = readPlyValue(dv, base + propOff[iy], props[iy].type, le);
      const z = readPlyValue(dv, base + propOff[iz], props[iz].type, le);
      if (hasRgb) {
        push(x, y, z,
          normColorByte(readPlyValue(dv, base + propOff[ir], props[ir].type, le), props[ir].type),
          normColorByte(readPlyValue(dv, base + propOff[ig], props[ig].type, le), props[ig].type),
          normColorByte(readPlyValue(dv, base + propOff[ib], props[ib].type, le), props[ib].type));
      } else {
        push(x, y, z, 0, 0, 0);
      }
    }
  } else {
    throw new Error(`PLY 不支持的 format：${format || '(缺失)'}`);
  }
  return { format: 'ply', total, stride, count, positions, rgb, hasRgb, maxPoints: cap };
}

// ---------------- PCD ----------------
function parsePcd(buf, maxPoints) {
  const scan = latin1(buf.subarray(0, Math.min(buf.length, 65536)));
  const m = /(^|\r?\n)[ \t]*DATA[ \t]+(\S+)[ \t]*\r?\n/.exec(scan);
  if (!m) throw new Error('PCD 文件缺少 DATA 行或文件过短');
  const dataMode = m[2].toLowerCase();
  const dataStart = m.index + m[0].length;
  const meta = {};
  for (const raw of scan.slice(0, m.index).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const sp = line.search(/\s/);
    const key = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
    meta[key] = sp < 0 ? '' : line.slice(sp + 1).trim();
  }
  const fields = (meta.FIELDS || '').split(/\s+/).filter(Boolean);
  if (!fields.length) throw new Error('PCD 缺少 FIELDS');
  const sizes = (meta.SIZE || '').split(/\s+/).filter(Boolean).map(Number);
  const types = (meta.TYPE || '').split(/\s+/).filter(Boolean).map((s) => s.toUpperCase());
  const counts = meta.COUNT ? meta.COUNT.split(/\s+/).filter(Boolean).map(Number) : fields.map(() => 1);
  if (sizes.length !== fields.length || types.length !== fields.length || counts.length !== fields.length) {
    throw new Error('PCD 头部 FIELDS/SIZE/TYPE/COUNT 数量不一致');
  }
  const offs = [];
  const tokIdx = [];
  let pointSize = 0;
  let tok = 0;
  for (let i = 0; i < fields.length; i++) {
    offs.push(pointSize);
    tokIdx.push(tok);
    pointSize += sizes[i] * (counts[i] || 1);
    tok += counts[i] || 1;
  }
  const total = parseInt(meta.POINTS, 10) || (parseInt(meta.WIDTH, 10) || 0) * (parseInt(meta.HEIGHT, 10) || 1);
  if (!total) throw new Error('PCD POINTS 为 0 或缺失');
  const lower = fields.map((f) => f.toLowerCase());
  const ix = lower.indexOf('x');
  const iy = lower.indexOf('y');
  const iz = lower.indexOf('z');
  if (ix < 0 || iy < 0 || iz < 0) throw new Error('PCD 缺少 x/y/z 字段');
  const icolor = Math.max(lower.indexOf('rgb'), lower.indexOf('rgba'));
  const { cap, stride, slots } = planSample(total, maxPoints);
  const positions = new Float32Array(slots * 3);
  const rgb = new Uint8Array(slots * 3);
  let count = 0;
  const push = (x, y, z, r, g, b) => {
    if (count >= slots || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    positions[count * 3] = x;
    positions[count * 3 + 1] = y;
    positions[count * 3 + 2] = z;
    rgb[count * 3] = r;
    rgb[count * 3 + 1] = g;
    rgb[count * 3 + 2] = b;
    count++;
  };
  const hasColorField = icolor >= 0;

  if (dataMode === 'ascii') {
    const text = latin1(buf.subarray(dataStart));
    let valid = 0;
    for (const raw of text.split(/\r?\n/)) {
      if (count >= slots) break;
      const ln = raw.trim();
      if (!ln) continue;
      const k = valid++;
      if (k % stride !== 0) continue;
      const t = ln.split(/\s+/);
      const x = parseFloat(t[tokIdx[ix]]);
      const y = parseFloat(t[tokIdx[iy]]);
      const z = parseFloat(t[tokIdx[iz]]);
      let r = 0, g = 0, b = 0;
      if (hasColorField) {
        const cv = Number(t[tokIdx[icolor]]);
        if (Number.isFinite(cv)) {
          const u = Math.round(cv) >>> 0;
          if (Number.isFinite(u) && (u > 0xffff || (u & 0xff) + ((u >> 8) & 0xff) + ((u >> 16) & 0xff) > 0)) {
            r = (u >>> 16) & 255;
            g = (u >>> 8) & 255;
            b = u & 255;
          }
        }
      }
      push(x, y, z, r, g, b);
    }
  } else if (dataMode === 'binary') {
    if (dataStart + pointSize * total > buf.length) throw new Error('PCD 二进制数据长度不足（文件被截断）');
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const readField = (base, i) => {
      const t = types[i], sz = sizes[i], off = base + offs[i];
      if (t === 'F') return sz === 8 ? dv.getFloat64(off, true) : dv.getFloat32(off, true);
      if (t === 'U') return sz === 1 ? dv.getUint8(off) : sz === 2 ? dv.getUint16(off, true) : dv.getUint32(off, true);
      if (t === 'I') return sz === 1 ? dv.getInt8(off) : sz === 2 ? dv.getInt16(off, true) : dv.getInt32(off, true);
      return NaN;
    };
    let valid = 0;
    for (let i = 0; i < total; i++) {
      const base = dataStart + i * pointSize;
      const x = readField(base, ix);
      const y = readField(base, iy);
      const z = readField(base, iz);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const k = valid++;
      if (k % stride !== 0) continue;
      let r = 0, g = 0, b = 0;
      if (hasColorField) {
        const csz = sizes[icolor];
        const ctype = types[icolor];
        let u = null;
        if (csz === 4 && (ctype === 'F' || ctype === 'U' || ctype === 'I')) u = dv.getUint32(base + offs[icolor], true);
        else if (csz === 1 && ctype === 'U') {
          // FIELDS rgb 拆成 3 个 U1 的少见写法：rgb 单字段对应不到，忽略
          u = null;
        }
        if (u !== null) {
          u = u >>> 0;
          r = (u >>> 16) & 255;
          g = (u >>> 8) & 255;
          b = u & 255;
        }
      }
      push(x, y, z, r, g, b);
    }
  } else {
    throw new Error(`PCD DATA=${dataMode} 不支持（binary_compressed 请另存为 ascii 或 binary）`);
  }
  const useRgb = hasColorField && count > 0 && rgb.some((v) => v !== 0);
  return {
    format: 'pcd',
    total,
    stride,
    count,
    positions,
    rgb: useRgb ? rgb : null,
    hasRgb: useRgb,
    maxPoints: cap,
  };
}

// ---------------- LAS ----------------
function parseLas(buf, maxPoints) {
  if (buf.length < 227) throw new Error('LAS 文件过短（< 227 字节）');
  if (buf[0] !== 0x4c || buf[1] !== 0x41 || buf[2] !== 0x53 || buf[3] !== 0x46) {
    throw new Error('不是合法 LAS（缺少 LASF 魔数）');
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const headerSize = dv.getUint16(94, true);
  const offsetToPoints = dv.getUint32(96, true);
  const fmtByte = buf[104];
  const format = fmtByte & 0x3f;
  if ((fmtByte & 0xc0) !== 0) throw new Error('LAS 为压缩变体（LAZ），请先解压为标准 .las');
  if (![0, 1, 2, 3, 6, 7, 8].includes(format)) {
    throw new Error(`LAS 点格式 ${format} 暂不支持（支持 0–3、6–8）`);
  }
  const recordLength = dv.getUint16(105, true);
  let total = dv.getUint32(107, true);
  if (!total && headerSize >= 375 && buf.length >= 255) {
    total = Number(dv.getBigUint64(247, true));
  }
  if (!total) throw new Error('LAS 点数为 0');
  if (recordLength < 12) throw new Error(`LAS 点记录长度异常：${recordLength}`);
  if (offsetToPoints < 100 || offsetToPoints >= buf.length) throw new Error('LAS 点数据偏移异常');
  const sx = dv.getFloat64(131, true), sy = dv.getFloat64(139, true), sz = dv.getFloat64(147, true);
  const ox = dv.getFloat64(155, true), oy = dv.getFloat64(163, true), oz = dv.getFloat64(171, true);
  if (![sx, sy, sz, ox, oy, oz].every(Number.isFinite)) throw new Error('LAS 头部 scale/offset 非法');
  const rgbOffset = format === 2 ? 20 : format === 3 ? 28 : (format === 7 || format === 8) ? 30 : -1;
  const hasRgb = rgbOffset > 0 && recordLength >= rgbOffset + 6;
  const { cap, stride, slots } = planSample(total, maxPoints);
  const readable = Math.min(total, Math.floor((buf.length - offsetToPoints) / recordLength));
  if (readable <= 0) throw new Error('LAS 点数据区为空或文件被截断');
  const positions = new Float32Array(slots * 3);
  const rgb = hasRgb ? new Uint8Array(slots * 3) : null;
  let count = 0;
  for (let i = 0; i < readable; i += stride) {
    if (count >= slots) break;
    const off = offsetToPoints + i * recordLength;
    const x = dv.getInt32(off, true) * sx + ox;
    const y = dv.getInt32(off + 4, true) * sy + oy;
    const z = dv.getInt32(off + 8, true) * sz + oz;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    positions[count * 3] = x;
    positions[count * 3 + 1] = y;
    positions[count * 3 + 2] = z;
    if (hasRgb) {
      rgb[count * 3] = dv.getUint16(off + rgbOffset, true) >> 8;
      rgb[count * 3 + 1] = dv.getUint16(off + rgbOffset + 2, true) >> 8;
      rgb[count * 3 + 2] = dv.getUint16(off + rgbOffset + 4, true) >> 8;
    }
    count++;
  }
  return { format: 'las', total, stride, count, positions, rgb, hasRgb, maxPoints: cap };
}

// ---------------- 收尾：截断到实际点数 + 生成 RGBA 颜色 ----------------
function finalize(raw) {
  const n = raw.count;
  const positions = raw.positions.length === n * 3 ? raw.positions : raw.positions.slice(0, n * 3);
  const colors = new Float32Array(n * 4);
  const useRgb = raw.hasRgb && raw.rgb;
  if (useRgb) {
    for (let i = 0; i < n; i++) {
      colors[i * 4] = raw.rgb[i * 3] / 255;
      colors[i * 4 + 1] = raw.rgb[i * 3 + 1] / 255;
      colors[i * 4 + 2] = raw.rgb[i * 3 + 2] / 255;
      colors[i * 4 + 3] = 1;
    }
  } else {
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < positions.length; i += 3) {
      if (positions[i] < minY) minY = positions[i];
      if (positions[i] > maxY) maxY = positions[i];
    }
    const span = maxY - minY || 1;
    for (let i = 0; i < n; i++) {
      const c = rampColor((positions[i * 3 + 1] - minY) / span);
      colors[i * 4] = c[0];
      colors[i * 4 + 1] = c[1];
      colors[i * 4 + 2] = c[2];
      colors[i * 4 + 3] = 1;
    }
  }
  return {
    format: raw.format,
    total: raw.total,
    stride: raw.stride,
    sampled: n,
    maxPoints: raw.maxPoints,
    hasRgb: !!useRgb,
    positions,
    colors,
  };
}

// 解析入口：bytes=Uint8Array/ArrayBuffer；format 缺省时按内容魔数/URL 扩展名自动识别
export function parsePointCloud(input, { format = '', url = '', maxPoints = DEFAULT_MAX_POINTS } = {}) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!buf.length) throw new Error('点云文件为空');
  const explicit = POINTCLOUD_FORMATS.includes(String(format || '').toLowerCase())
    ? String(format).toLowerCase()
    : '';
  const fmt = explicit || detectPointCloudFormat(url, buf);
  if (!fmt) throw new Error('无法识别点云格式（支持 .ply / .pcd / .las）');
  const cap = normalizeMaxPoints(maxPoints);
  let raw;
  if (fmt === 'ply') raw = parsePly(buf, cap);
  else if (fmt === 'pcd') raw = parsePcd(buf, cap);
  else raw = parseLas(buf, cap);
  return finalize(raw);
}
