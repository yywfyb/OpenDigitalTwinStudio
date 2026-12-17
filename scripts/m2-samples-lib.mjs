// M2 模型格式样例生成库（纯 JS、零依赖、确定性种子）：
// 自造 OBJ / STL / ASCII FBX / PLY / PCD / LAS 样例，供 viewer/public/models 与 E2E 使用。
// 坐标约定：Y 轴向上，单位为米（与场景一致）；几何均由程序化基元（柱/盒/环）组合而成。
import { Buffer } from 'node:buffer';

// ---------------- 随机数（mulberry32，确定性） ----------------
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------- 三角网格几何（非索引、每面独立顶点，便于扁平法线/STL/FBX） ----------------
function makeGeo() {
  return { positions: [], triangles: [] };
}

function pushTri(geo, a, b, c) {
  const i = geo.positions.length / 3;
  geo.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  geo.triangles.push([i, i + 1, i + 2]);
}

function pushQuad(geo, a, b, c, d) {
  const i = geo.positions.length / 3;
  geo.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  geo.triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
}

function mergeGeo(out, g) {
  const base = out.positions.length / 3;
  for (const v of g.positions) out.positions.push(v);
  for (const [a, b, c] of g.triangles) out.triangles.push([a + base, b + base, c + base]);
  return out;
}

function mapGeo(geo, fn) {
  const p = geo.positions;
  for (let i = 0; i < p.length; i += 3) {
    const q = fn(p[i], p[i + 1], p[i + 2]);
    p[i] = q[0]; p[i + 1] = q[1]; p[i + 2] = q[2];
  }
  return geo;
}

function rotateGeo(geo, { x = 0, y = 0, z = 0 } = {}) {
  // 依次绕 X、Z、Y 旋转（弧度）
  if (x) {
    const c = Math.cos(x), s = Math.sin(x);
    mapGeo(geo, (px, py, pz) => [px, py * c - pz * s, py * s + pz * c]);
  }
  if (z) {
    const c = Math.cos(z), s = Math.sin(z);
    mapGeo(geo, (px, py, pz) => [px * c - py * s, px * s + py * c, pz]);
  }
  if (y) {
    const c = Math.cos(y), s = Math.sin(y);
    mapGeo(geo, (px, py, pz) => [px * c + pz * s, py, -px * s + pz * c]);
  }
  return geo;
}

function translateGeo(geo, dx, dy, dz) {
  return mapGeo(geo, (x, y, z) => [x + dx, y + dy, z + dz]);
}

function cylinderGeo(r, h, seg = 28, { rTop = r, y0 = 0, capBottom = true, capTop = true } = {}) {
  const g = makeGeo();
  const y1 = y0 + h;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2;
    const a1 = ((i + 1) / seg) * Math.PI * 2;
    const b0 = [r * Math.cos(a0), y0, r * Math.sin(a0)];
    const b1 = [r * Math.cos(a1), y0, r * Math.sin(a1)];
    const t0 = [rTop * Math.cos(a0), y1, rTop * Math.sin(a0)];
    const t1 = [rTop * Math.cos(a1), y1, rTop * Math.sin(a1)];
    pushQuad(g, b0, t0, t1, b1);
    if (capTop) pushTri(g, [0, y1, 0], t1, t0);
    if (capBottom) pushTri(g, [0, y0, 0], b0, b1);
  }
  return g;
}

// 沿 X 轴横放的圆柱（x0→x0+len；y0 端映射到 x0 端）
function cylinderXGeo(r, len, seg = 24, { x0 = 0, rEnd = r } = {}) {
  const g = cylinderGeo(r, len, seg, { rTop: rEnd, capBottom: true, capTop: true });
  // 把 Y 轴柱体旋转到 X 轴：绕 Z 轴 -90°，y→x
  rotateGeo(g, { z: -Math.PI / 2 });
  return translateGeo(g, x0, 0, 0);
}

function boxGeo(w, h, d) {
  const g = makeGeo();
  const x = w / 2, y = h / 2, z = d / 2;
  pushQuad(g, [x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]); // +X
  pushQuad(g, [-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]); // -X
  pushQuad(g, [-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z]); // +Y
  pushQuad(g, [-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z]); // -Y
  pushQuad(g, [-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]); // +Z
  pushQuad(g, [x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z]); // -Z
  return g;
}

function torusGeo(R, r, seg = 32, tube = 10) {
  const g = makeGeo();
  const pt = (i, j) => {
    const th = (i / seg) * Math.PI * 2;
    const ph = (j / tube) * Math.PI * 2;
    const rr = R + r * Math.cos(ph);
    return [rr * Math.cos(th), r * Math.sin(ph), rr * Math.sin(th)];
  };
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < tube; j++) {
      pushQuad(g, pt(i, j), pt(i, j + 1), pt(i + 1, j + 1), pt(i + 1, j));
    }
  }
  return g;
}

function triNormal(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  return [nx, ny, nz];
}

function geoBounds(geo) {
  const mn = [Infinity, Infinity, Infinity];
  const mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < geo.positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = geo.positions[i + k];
      if (v < mn[k]) mn[k] = v;
      if (v > mx[k]) mx[k] = v;
    }
  }
  return { min: mn, max: mx };
}

// ---------------- 1) OBJ：手轮闸阀 ----------------
export function buildValveGeo() {
  const g = makeGeo();
  mergeGeo(g, translateGeo(cylinderGeo(0.85, 0.14, 32), 0, 0, 0)); // 底部法兰
  mergeGeo(g, translateGeo(cylinderGeo(0.5, 0.95, 32), 0, 0.14, 0)); // 阀体
  mergeGeo(g, translateGeo(cylinderGeo(0.62, 0.12, 32), 0, 1.09, 0)); // 阀盖
  mergeGeo(g, translateGeo(cylinderGeo(0.07, 0.95, 14), 0, 1.21, 0)); // 阀杆
  mergeGeo(g, translateGeo(cylinderGeo(0.12, 0.16, 18), 0, 2.02, 0)); // 手轮轮毂
  mergeGeo(g, translateGeo(torusGeo(0.58, 0.06, 36, 10), 0, 2.1, 0)); // 手轮轮缘
  for (let k = 0; k < 4; k++) {
    const spoke = boxGeo(0.52, 0.055, 0.075);
    translateGeo(spoke, 0.3, 0, 0);
    rotateGeo(spoke, { y: (k * Math.PI) / 4 });
    translateGeo(spoke, 0, 2.1, 0);
    mergeGeo(g, spoke);
  }
  // 两侧法兰/接管（沿 X 轴），中心高度 0.62，外端略收口
  for (const dir of [-1, 1]) {
    const fl = cylinderXGeo(0.34, 0.22, 24, { x0: dir > 0 ? 0.48 : -0.7, rEnd: 0.28 });
    translateGeo(fl, 0, 0.62, 0);
    mergeGeo(g, fl);
  }
  return g;
}

export function makeObjSample() {
  const geo = buildValveGeo();
  const lines = [
    '# digital-twin-mvp M2 sample: gate valve (self-made, generated by scripts/gen-m2-samples.mjs)',
    '# units: meters, Y-up; faces are triangles (1-based indices)',
    'o m2-valve',
  ];
  const f = (n) => Number(n.toFixed(4)).toString();
  for (let i = 0; i < geo.positions.length; i += 3) {
    lines.push(`v ${f(geo.positions[i])} ${f(geo.positions[i + 1])} ${f(geo.positions[i + 2])}`);
  }
  for (const [a, b, c] of geo.triangles) lines.push(`f ${a + 1} ${b + 1} ${c + 1}`);
  return lines.join('\n') + '\n';
}

// ---------------- 2) STL（二进制）：离心叶轮 ----------------
export function buildImpellerGeo() {
  const g = makeGeo();
  mergeGeo(g, translateGeo(cylinderGeo(0.32, 0.72, 32), 0, 0, 0)); // 轮毂
  mergeGeo(g, translateGeo(cylinderGeo(0.16, 0.16, 20), 0, 0.72, 0)); // 轮毂顶凸台
  for (let k = 0; k < 6; k++) {
    const blade = boxGeo(0.95, 0.58, 0.05); // 径向长 X、高 Y、厚 Z
    rotateGeo(blade, { x: 0.5 }); // 叶片扭转 ~28.6°
    translateGeo(blade, 0.78, 0.36, 0); // 沿 +X 外移（半径 0.3..1.25）
    rotateGeo(blade, { y: (k * Math.PI * 2) / 6 });
    mergeGeo(g, blade);
  }
  return g;
}

export function makeStlSample() {
  const geo = buildImpellerGeo();
  const n = geo.triangles.length;
  const buf = Buffer.alloc(84 + 50 * n);
  buf.write('digital-twin-mvp M2 sample: impeller (self-made, binary STL, units=meters)'.slice(0, 79), 0, 'ascii');
  buf.writeUInt32LE(n, 80);
  let off = 84;
  for (const [ia, ib, ic] of geo.triangles) {
    const a = geo.positions.slice(ia * 3, ia * 3 + 3);
    const b = geo.positions.slice(ib * 3, ib * 3 + 3);
    const c = geo.positions.slice(ic * 3, ic * 3 + 3);
    const nrm = triNormal(a, b, c);
    for (const v of [...nrm, ...a, ...b, ...c]) {
      buf.writeFloatLE(v, off);
      off += 4;
    }
    buf.writeUInt16LE(0, off);
    off += 2;
  }
  return buf;
}

// ---------------- 3) FBX（ASCII 7.4）：控制柜 ----------------
export function buildCabinetGeo() {
  const g = makeGeo();
  mergeGeo(g, translateGeo(boxGeo(1.3, 2.0, 0.7), 0, 1.12, 0)); // 柜体（离地 0.12）
  // 四个支脚
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      mergeGeo(g, translateGeo(boxGeo(0.14, 0.12, 0.14), sx * 0.52, 0.06, sz * 0.25));
    }
  }
  mergeGeo(g, translateGeo(boxGeo(1.06, 1.5, 0.05), 0, 1.12, 0.365)); // 前门板
  mergeGeo(g, translateGeo(boxGeo(0.06, 0.22, 0.06), 0.42, 1.12, 0.41)); // 门把手
  mergeGeo(g, translateGeo(boxGeo(0.5, 0.32, 0.04), -0.16, 1.72, 0.405)); // 屏幕面板
  mergeGeo(g, translateGeo(cylinderGeo(0.1, 0.16, 18), 0.45, 2.12, 0)); // 顶部指示灯柱
  mergeGeo(g, translateGeo(boxGeo(0.24, 0.05, 0.24), 0.45, 2.3, 0)); // 指示灯顶盖
  return g;
}

function fmtFbx(n) {
  if (Object.is(n, -0) || n === 0) return '0';
  return Number(n.toFixed(5)).toString();
}

export function makeFbxSample() {
  const geo = buildCabinetGeo();
  const verts = geo.positions;
  const vertexCount = verts.length / 3;
  const idxParts = [];
  const normalParts = [];
  for (const [ia, ib, ic] of geo.triangles) {
    const a = verts.slice(ia * 3, ia * 3 + 3);
    const b = verts.slice(ib * 3, ib * 3 + 3);
    const c = verts.slice(ic * 3, ic * 3 + 3);
    const nrm = triNormal(a, b, c);
    idxParts.push(String(ia), String(ib), String(-(ic + 1))); // FBX：负值 = -(idx+1) 表示多边形结束
    normalParts.push(...nrm.map(fmtFbx));
  }
  const vertexText = verts.map(fmtFbx).join(',');
  const idxText = idxParts.join(',');
  const normalText = normalParts.join(',');
  return `; FBX 7.4.0 project file
; digital-twin-mvp M2 sample: control cabinet (self-made, generated by scripts/gen-m2-samples.mjs)
; units: meters (UnitScaleFactor=100 => 1 unit = 100 cm), Y-up
FBXHeaderExtension:  {
    FBXHeaderVersion: 1003
    FBXVersion: 7400
    Creator: "digital-twin-mvp m2 sample generator"
}
GlobalSettings:  {
    Version: 1000
    Properties70:  {
        P: "UpAxis", "int", "Integer", "",1
        P: "UpAxisSign", "int", "Integer", "",1
        P: "FrontAxis", "int", "Integer", "",2
        P: "FrontAxisSign", "int", "Integer", "",1
        P: "CoordAxis", "int", "Integer", "",0
        P: "CoordAxisSign", "int", "Integer", "",1
        P: "UnitScaleFactor", "double", "Number", "",100
    }
}
Objects:  {
    Geometry: 1001, "Geometry::Cabinet", "Mesh" {
        GeometryVersion: 124
        Vertices: *${vertexCount * 3} {
            a: ${vertexText}
        }
        PolygonVertexIndex: *${idxParts.length} {
            a: ${idxText}
        }
        LayerElementNormal: 0 {
            Version: 101
            Name: ""
            MappingInformationType: "ByPolygonVertex"
            ReferenceInformationType: "Direct"
            Normals: *${normalParts.length} {
                a: ${normalText}
            }
        }
    }
    Model: 2001, "Model::Cabinet", "Mesh" {
        Version: 232
        Properties70:  {
            P: "Lcl Translation", "Lcl Translation", "", "A",0,0,0
            P: "Lcl Rotation", "Lcl Rotation", "", "A",0,0,0
            P: "Lcl Scaling", "Lcl Scaling", "", "A",1,1,1
        }
        Shading: T
        Culling: "CullingOff"
    }
    Material: 3001, "Material::CabinetPaint", "" {
        Version: 102
        ShadingModel: "lambert"
        MultiLayer: 0
        Properties70:  {
            P: "DiffuseColor", "Color", "", "A",0.13,0.42,0.5
            P: "SpecularColor", "Color", "", "A",0.2,0.24,0.26
        }
    }
}
Connections:  {
    C: "OO",1001,2001
    C: "OO",3001,2001
    C: "OO",2001,0
}
`;
}

// ---------------- 高程色带（无 RGB 点云兜底 / 生成用） ----------------
const RAMP = [
  [0.0, [0.16, 0.42, 0.95]],
  [0.35, [0.1, 0.74, 0.86]],
  [0.6, [0.36, 0.9, 0.5]],
  [0.82, [1.0, 0.82, 0.3]],
  [1.0, [1.0, 0.42, 0.24]],
];

export function rampColor(t) {
  const k = Math.min(1, Math.max(0, t));
  for (let i = 1; i < RAMP.length; i++) {
    if (k <= RAMP[i][0]) {
      const [t0, c0] = RAMP[i - 1];
      const [t1, c1] = RAMP[i];
      const f = (k - t0) / (t1 - t0 || 1);
      return [0, 1, 2].map((j) => Math.round((c0[j] + (c1[j] - c0[j]) * f) * 255));
    }
  }
  return RAMP[RAMP.length - 1][1].map((v) => Math.round(v * 255));
}

const clamp255 = (v) => Math.max(0, Math.min(255, Math.round(v)));

// ---------------- 4) PLY（ASCII）：储罐外壁 + 拱顶扫描 ----------------
export function buildTankScanPoints(count = 18000, seed = 11) {
  const rnd = mulberry32(seed);
  const pts = [];
  const R = 1.8, H = 3.2, DOME = 0.78;
  for (let i = 0; i < count; i++) {
    let x, y, z, t;
    if (rnd() < 0.7) {
      // 罐壁
      const th = rnd() * Math.PI * 2;
      y = rnd() * H;
      const rr = R + (rnd() - 0.5) * 0.03;
      x = rr * Math.cos(th);
      z = rr * Math.sin(th);
    } else {
      // 拱顶（半椭球）
      const th = rnd() * Math.PI * 2;
      const ph = Math.acos(1 - rnd()); // 0..π/2 偏均匀
      const rr = R * Math.cos(ph) + (rnd() - 0.5) * 0.03;
      x = rr * Math.cos(th);
      z = rr * Math.sin(th);
      y = H + DOME * Math.sin(ph);
    }
    t = y / (H + DOME);
    const c = rampColor(t);
    const n = () => (rnd() - 0.5) * 26;
    pts.push([x, y, z, clamp255(c[0] + n()), clamp255(c[1] + n()), clamp255(c[2] + n())]);
  }
  return pts;
}

export function makePlySample(count = 18000) {
  const pts = buildTankScanPoints(count);
  const head = [
    'ply',
    'format ascii 1.0',
    'comment digital-twin-mvp M2 sample: storage tank shell + dome scan (self-made, meters, Y-up)',
    `element vertex ${pts.length}`,
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header',
  ];
  const rows = pts.map((p) => `${p[0].toFixed(3)} ${p[1].toFixed(3)} ${p[2].toFixed(3)} ${p[3]} ${p[4]} ${p[5]}`);
  return head.join('\n') + '\n' + rows.join('\n') + '\n';
}

// ---------------- 5) PCD（binary，x y z rgb）：螺旋盘管扫描 ----------------
export function buildCoilScanPoints(count = 12000, seed = 23) {
  const rnd = mulberry32(seed);
  const pts = [];
  const R = 1.05, TURNS = 4.2, H = 2.7, TUBE = 0.085;
  for (let i = 0; i < count; i++) {
    const t = rnd(); // 沿螺旋 0..1
    const th = t * TURNS * Math.PI * 2;
    const cy = 0.25 + t * H;
    const cx = R * Math.cos(th);
    const cz = R * Math.sin(th);
    // 盘管截面圆
    const ph = rnd() * Math.PI * 2;
    const rr = TUBE * (0.75 + 0.25 * rnd());
    // 局部基：主法线（径向）+ 副法线（向上近似）
    const nx = Math.cos(th), nz = Math.sin(th);
    const x = cx + rr * Math.cos(ph) * nx;
    const z = cz + rr * Math.cos(ph) * nz;
    const y = cy + rr * Math.sin(ph);
    // 铜色渐变 + 噪声
    const c = rampColor(0.72 + 0.28 * Math.sin(th * 0.35));
    const n = () => (rnd() - 0.5) * 18;
    pts.push([x, y, z, clamp255(70 + c[0] * 0.85 + n()), clamp255(58 + c[1] * 0.72 + n()), clamp255(40 + c[2] * 0.6 + n())]);
  }
  return pts;
}

export function makePcdSample(count = 12000) {
  const pts = buildCoilScanPoints(count);
  const header = [
    '# .PCD v0.7 - Point Cloud Data file format',
    '# digital-twin-mvp M2 sample: helical coil scan (self-made, meters, Y-up)',
    'VERSION 0.7',
    'FIELDS x y z rgb',
    'SIZE 4 4 4 4',
    'TYPE F F F F',
    'COUNT 1 1 1 1',
    `WIDTH ${pts.length}`,
    'HEIGHT 1',
    'VIEWPOINT 0 0 0 1 0 0 0',
    `POINTS ${pts.length}`,
    'DATA binary',
    '',
  ].join('\n');
  const head = Buffer.from(header, 'ascii');
  const body = Buffer.alloc(pts.length * 16);
  let off = 0;
  for (const p of pts) {
    body.writeFloatLE(p[0], off);
    body.writeFloatLE(p[1], off + 4);
    body.writeFloatLE(p[2], off + 8);
    const rgb = ((p[3] & 255) << 16) | ((p[4] & 255) << 8) | (p[5] & 255);
    body.writeUInt32LE(rgb >>> 0, off + 12); // F 字段内的打包 RGB 位模式
    off += 16;
  }
  return Buffer.concat([head, body]);
}

// ---------------- 6) LAS 1.2（点格式 2，RGB）：堆场地形 + 立式储罐扫描 ----------------
export function buildLasScanPoints(count = 14000, seed = 37) {
  const rnd = mulberry32(seed);
  const pts = [];
  for (let i = 0; i < count; i++) {
    if (rnd() < 0.62) {
      // 起伏地面
      const x = (rnd() - 0.5) * 16;
      const z = (rnd() - 0.5) * 12;
      const y = 0.55 * Math.sin(x * 0.42) * Math.cos(z * 0.5) + 0.28 * Math.sin(x * 0.9 + 1.2) + 0.5;
      const t = (y - 0.0) / 1.6;
      const g = rampColor(0.1 + 0.45 * Math.min(1, Math.max(0, t)));
      const gr = (rnd() - 0.5) * 20;
      pts.push([x, y, z, clamp255(g[0] * 0.55 + 70 + gr), clamp255(g[1] * 0.6 + 84 + gr), clamp255(g[2] * 0.45 + 60 + gr), Math.floor(rnd() * 255)]);
    } else {
      // 立式储罐（圆柱外壁）
      const th = rnd() * Math.PI * 2;
      const y = rnd() * 6.2;
      const rr = 2.1 + (rnd() - 0.5) * 0.02;
      const x = 3.6 + rr * Math.cos(th);
      const z = -1.2 + rr * Math.sin(th);
      const band = Math.abs((y % 2.07) - 0.1) < 0.12; // 加强圈暗带
      const base = band ? 118 : 196;
      const tint = (rnd() - 0.5) * 18 + (y / 6.2) * 26;
      pts.push([x, y, z, clamp255(base - 22 + tint * 0.4), clamp255(base + tint * 0.5), clamp255(base + 16 + tint * 0.6), Math.floor(rnd() * 255)]);
    }
  }
  return pts;
}

export function makeLasSample({ points: count = 14000, seed = 37 } = {}) {
  const pts = buildLasScanPoints(count, seed);
  const headerSize = 227;
  const recLen = 26;
  const buf = Buffer.alloc(headerSize + pts.length * recLen);
  buf.write('LASF', 0, 'ascii');
  buf.writeUInt16LE(0, 4); // file source id
  buf.writeUInt16LE(0, 6); // global encoding
  buf.writeUInt8(1, 24); // version major
  buf.writeUInt8(2, 25); // version minor
  buf.write('digital-twin-mvp M2 sample'.slice(0, 31), 26, 'ascii');
  buf.write('m2-sample-gen'.slice(0, 31), 58, 'ascii');
  buf.writeUInt16LE(0, 90); // creation day
  buf.writeUInt16LE(2026, 92); // creation year
  buf.writeUInt16LE(headerSize, 94);
  buf.writeUInt32LE(headerSize, 96);
  buf.writeUInt32LE(0, 100);
  buf.writeUInt8(2, 104); // point data format 2 (XYZ + RGB)
  buf.writeUInt16LE(recLen, 105);
  buf.writeUInt32LE(pts.length, 107);
  buf.writeUInt32LE(pts.length, 111); // points by return[0]
  const SCALE = 0.001; // 1 mm 精度
  buf.writeDoubleLE(SCALE, 131);
  buf.writeDoubleLE(SCALE, 139);
  buf.writeDoubleLE(SCALE, 147);
  // 偏移量取整（X/Y/Z 均从 0 开始）
  buf.writeDoubleLE(0, 155);
  buf.writeDoubleLE(0, 163);
  buf.writeDoubleLE(0, 171);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  let off = headerSize;
  for (const p of pts) {
    const [x, y, z, r, g, b, inten] = p;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    buf.writeInt32LE(Math.round(x / SCALE), off);
    buf.writeInt32LE(Math.round(y / SCALE), off + 4);
    buf.writeInt32LE(Math.round(z / SCALE), off + 8);
    buf.writeUInt16LE(inten & 0xffff, off + 12);
    buf.writeUInt8(0x09, off + 14); // return 1 of 1
    buf.writeUInt8(2, off + 15); // classification: ground
    buf.writeInt8(0, off + 16);
    buf.writeUInt8(0, off + 17);
    buf.writeUInt16LE(0, off + 18);
    buf.writeUInt16LE((r & 255) * 257, off + 20);
    buf.writeUInt16LE((g & 255) * 257, off + 22);
    buf.writeUInt16LE((b & 255) * 257, off + 24);
    off += recLen;
  }
  buf.writeDoubleLE(maxX, 179);
  buf.writeDoubleLE(minX, 187);
  buf.writeDoubleLE(maxY, 195);
  buf.writeDoubleLE(minY, 203);
  buf.writeDoubleLE(maxZ, 211);
  buf.writeDoubleLE(minZ, 219);
  return buf;
}

export { geoBounds };
