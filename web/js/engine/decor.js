// 島面裝飾（docs/VISUAL-SPEC.md 第二節）：小房子、樹、島緣路燈與花圃、港口船隻。
// 位置全部由 tools/geo/build_decor.py 預先算好（data/geo/decor.json），這裡只建 InstancedMesh：
// 每種造型一個 InstancedMesh，零件以頂點屬性 aPart 分色：0 = 實例主色（牆面、樹冠）、1 = 實例副色（屋頂、花）、
// 2 = 固定色（門、樹幹）、3 = 窗與燈泡（固定色，夜晚依 night 發暖光）。同一個 mesh 內有多種變體時以 aVar 區分，
// 與實例的 aVarI 不同的零件在 vertex shader 收成一點（不畫）。裝飾不加進點選用的 proxy，不影響內容項目的 raycast。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { DECOR, TERRAIN, SEA, SEED } from "./params.js";
import { mulberry32 } from "./geo.js";
import { applyFloat } from "./float.js";

// ── 幾何零件：每個零件帶 aPart、aVar 與固定色，最後合併成一個帶索引的幾何 ──
function piece(geo, { x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, ry = 0, rx = 0, rz = 0 }, part, color = 0xffffff, variant = 0) {
  const g = geo.clone();
  g.deleteAttribute("uv");
  if (!g.index) g.setIndex([...Array(g.getAttribute("position").count).keys()]);
  const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "YXZ")), new THREE.Vector3(sx, sy, sz));
  g.applyMatrix4(m);
  const n = g.getAttribute("position").count;
  const c = new THREE.Color(color);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setAttribute("aPart", new THREE.BufferAttribute(new Float32Array(n).fill(part), 1));
  g.setAttribute("aVar", new THREE.BufferAttribute(new Float32Array(n).fill(variant), 1));
  return g;
}

const BOX = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 8).translate(0, 0.5, 0);
const CONE = new THREE.ConeGeometry(0.5, 1, 9).translate(0, 0.5, 0);
const BALL = new THREE.SphereGeometry(0.5, 10, 7);
const SMALL = new THREE.SphereGeometry(0.5, 6, 4);
// 三角柱（船頭）：頂點朝 +z，半徑 0.5 時後緣寬 0.866、後緣在 z = -0.25
const WEDGE = new THREE.CylinderGeometry(0.5, 0.5, 1, 3).translate(0, 0.5, 0);
const bow = (w, h, y, z, part, color, variant) => piece(WEDGE, { y, z: z + (w / 0.866) * 0.25, sx: w / 0.866, sy: h, sz: w / 0.866 }, part, color, variant);

// 人字屋頂三角柱（帶索引、平面法線）：底面 y=0、屋脊 y=1，屋脊沿 x 軸，寬（z）與長（x）皆 1
function gable() {
  const p = [];
  const n = [];
  const idx = [];
  const quad = (a, b, c, d, nx, ny, nz) => {
    const o = p.length / 3;
    p.push(...a, ...b, ...c, ...d);
    for (let i = 0; i < 4; i++) n.push(nx, ny, nz);
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  const tri = (a, b, c, nx, ny, nz) => {
    const o = p.length / 3;
    p.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) n.push(nx, ny, nz);
    idx.push(o, o + 1, o + 2);
  };
  const s = Math.SQRT1_2;
  quad([-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0], [-0.5, 1, 0], 0, s, s);
  quad([0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, 0], [0.5, 1, 0], 0, s, -s);
  tri([0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, 0], 1, 0, 0);
  tri([-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0], -1, 0, 0);
  quad([-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5], 0, -1, 0);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(new Array((p.length / 3) * 2).fill(0), 2));
  g.setIndex(idx);
  return g;
}
const GABLE = gable();

const C = DECOR.fixed;

// 房子在單位空間設計：佔地 ±0.5、牆身高 0 至 1（實例縮放：x = 寬、y = 樓層數 × 層高、z = 深），正面朝 +z
function houseGable() {
  const g = [];
  g.push(piece(BOX, { sx: 0.9, sz: 0.84 }, 0));
  g.push(piece(GABLE, { y: 0.98, sx: 1.04, sy: 0.5, sz: 1.06 }, 1));
  g.push(piece(BOX, { x: 0.27, y: 1.05, z: -0.16, sx: 0.12, sy: 0.32, sz: 0.12 }, 1));
  g.push(piece(BOX, { x: -0.18, z: 0.42, sx: 0.2, sy: 0.4, sz: 0.04 }, 2, C.door));
  for (const x of [-0.22, 0.22]) {
    g.push(piece(BOX, { x, y: 0.56, z: 0.42, sx: 0.18, sy: 0.22, sz: 0.04 }, 3, C.window));
    g.push(piece(BOX, { x, y: 0.56, z: -0.42, sx: 0.18, sy: 0.22, sz: 0.04 }, 3, C.window));
  }
  g.push(piece(BOX, { x: 0.2, y: 0.12, z: 0.42, sx: 0.2, sy: 0.18, sz: 0.04 }, 3, C.window));
  for (const x of [-0.45, 0.45]) g.push(piece(BOX, { x, y: 0.5, sx: 0.04, sy: 0.22, sz: 0.2 }, 3, C.window));
  return mergeGeometries(g, false);
}

function houseFlat() {
  const g = [];
  g.push(piece(BOX, { sx: 0.92, sz: 0.88 }, 0));
  g.push(piece(BOX, { y: 0.98, sx: 0.98, sy: 0.07, sz: 0.94 }, 1));
  g.push(piece(CYL, { x: 0.22, y: 1.04, z: -0.18, sx: 0.2, sy: 0.16, sz: 0.2 }, 2, C.tank));
  g.push(piece(BOX, { z: 0.44, sx: 0.22, sy: 0.24, sz: 0.04 }, 2, C.door));
  for (const y of [0.36, 0.66]) {
    g.push(piece(BOX, { y, z: 0.44, sx: 0.78, sy: 0.12, sz: 0.04 }, 3, C.window));
    g.push(piece(BOX, { y, z: -0.44, sx: 0.78, sy: 0.12, sz: 0.04 }, 3, C.window));
    g.push(piece(BOX, { x: 0.46, y, sx: 0.04, sy: 0.12, sz: 0.66 }, 3, C.window));
    g.push(piece(BOX, { x: -0.46, y, sx: 0.04, sy: 0.12, sz: 0.66 }, 3, C.window));
  }
  return mergeGeometries(g, false);
}

// 石屋色盤（純數值）：花崗石牆四色（青白、黃褐、磚紅、灰）、紅瓦、壓瓦石
const STONE = {
  body: [0xcfd8d4, 0xc8a878, 0xb4604c, 0x9d9d98],
  roof: [0xc2513d, 0xb04a38, 0xcc5c46],
  stone: 0x8a8a85,
  win: 0x4a3f3a,
  door: 0x6b4a36,
  floorMax: 2,
};

// 屋面上的壓瓦石：小盒貼在斜面上，cx、cz 為斜面位置，a 為斜面傾角，axis 為傾斜方向
function stoneRoofRocks(list, y0, rise, half, axis, sign, a) {
  const g = [];
  for (const [u, v] of list) {
    // u：沿屋脊方向的位置；v：離屋脊的水平距離（0 在屋脊、half 在屋簷）
    const y = y0 + rise * (1 - v / half) + 0.012;
    if (axis === "z") g.push(piece(BOX, { x: u, y, z: sign * v, sx: 0.09, sy: 0.05, sz: 0.07, rx: sign * a }, 2, STONE.stone));
    else g.push(piece(BOX, { x: sign * v, y, z: u, sx: 0.07, sy: 0.05, sz: 0.09, rz: -sign * a }, 2, STONE.stone));
  }
  return g;
}

// 石屋牆身：花崗石砌牆，正面一門兩小窗，山牆各一小窗
function stoneBody(g) {
  g.push(piece(BOX, { sx: 0.9, sz: 0.84 }, 0));
  g.push(piece(BOX, { x: -0.2, z: 0.42, sx: 0.16, sy: 0.4, sz: 0.04 }, 2, STONE.door));
  for (const x of [0.12, 0.3]) g.push(piece(BOX, { x, y: 0.5, z: 0.42, sx: 0.1, sy: 0.18, sz: 0.04 }, 3, STONE.win));
  for (const x of [-0.45, 0.45]) g.push(piece(BOX, { x, y: 0.5, sx: 0.04, sy: 0.18, sz: 0.1 }, 3, STONE.win));
}

// 石屋甲：兩坡（二落水）紅瓦屋頂，屋面壓石
function stoneGable() {
  const g = [];
  stoneBody(g);
  g.push(piece(GABLE, { y: 0.98, sx: 1.04, sy: 0.5, sz: 1.06 }, 1));
  const a = Math.atan2(0.5, 0.53);
  const rocks = [[-0.3, 0.14], [0.0, 0.3], [0.3, 0.14], [-0.15, 0.42], [0.18, 0.42]];
  for (const sign of [1, -1]) g.push(...stoneRoofRocks(rocks, 0.98, 0.5, 0.53, "z", sign, a));
  return mergeGeometries(g, false);
}

// 石屋乙：四坡（四落水）紅瓦屋頂，屋面壓石
function stoneHip() {
  const g = [];
  stoneBody(g);
  // 四邊錐體轉 45 度：底面為正方形，半邊長 = 半徑 × 0.7071
  const hip = new THREE.CylinderGeometry(0, 0.5, 1, 4, 1).translate(0, 0.5, 0);
  g.push(piece(hip, { y: 0.98, sx: 1.5, sy: 0.46, sz: 1.5, ry: Math.PI / 4 }, 1));
  const a = Math.atan2(0.46, 0.53);
  const rocks = [[-0.2, 0.18], [0.2, 0.18], [-0.2, 0.36], [0.2, 0.36]];
  for (const axis of ["z", "x"]) for (const sign of [1, -1]) g.push(...stoneRoofRocks(rocks, 0.98, 0.46, 0.53, axis, sign, a));
  return mergeGeometries(g, false);
}

// 石屋丙：兩坡屋，兩側山牆砌高出屋面成階梯狀
function stoneWall() {
  const g = [];
  stoneBody(g);
  g.push(piece(GABLE, { y: 0.98, sx: 0.96, sy: 0.5, sz: 1.04 }, 1));
  for (const x of [-0.46, 0.46]) {
    g.push(piece(BOX, { x, y: 0.98, sx: 0.08, sy: 0.22, sz: 0.9 }, 0));
    g.push(piece(BOX, { x, y: 1.2, sx: 0.08, sy: 0.22, sz: 0.5 }, 0));
  }
  const a = Math.atan2(0.5, 0.52);
  const rocks = [[-0.25, 0.14], [0.0, 0.3], [0.25, 0.14], [-0.15, 0.42], [0.15, 0.42]];
  for (const sign of [1, -1]) g.push(...stoneRoofRocks(rocks, 0.98, 0.5, 0.52, "z", sign, a));
  return mergeGeometries(g, false);
}

// 街屋：一樓騎樓（深色內凹）加遮雨棚，上層兩扇窗，頂上招牌
function houseShop() {
  const g = [];
  g.push(piece(BOX, { y: 0.3, sx: 0.9, sy: 0.7, sz: 0.9 }, 0));
  g.push(piece(BOX, { z: -0.08, sx: 0.9, sy: 0.3, sz: 0.74 }, 2, C.arcade));
  for (const x of [-0.41, 0.41]) g.push(piece(BOX, { x, z: 0.38, sx: 0.08, sy: 0.3, sz: 0.08 }, 0));
  g.push(piece(BOX, { y: 0.3, z: 0.44, sx: 0.96, sy: 0.05, sz: 0.14 }, 1));
  for (const x of [-0.2, 0.2]) g.push(piece(BOX, { x, y: 0.56, z: 0.45, sx: 0.22, sy: 0.2, sz: 0.04 }, 3, C.window));
  g.push(piece(BOX, { y: 0.98, sx: 0.94, sy: 0.05, sz: 0.94 }, 2, C.roofTop));
  g.push(piece(BOX, { y: 0.82, z: 0.46, sx: 0.6, sy: 0.12, sz: 0.04 }, 1));
  return mergeGeometries(g, false);
}

// 樹在單位空間設計：高約 1；實例等比縮放 scale
function treeRound() {
  return mergeGeometries([
    piece(CYL, { sx: 0.1, sy: 0.42, sz: 0.1 }, 2, C.trunk),
    piece(BALL, { y: 0.58, sx: 0.56, sy: 0.52, sz: 0.56 }, 0),
    piece(BALL, { x: 0.1, y: 0.8, z: -0.06, sx: 0.34, sy: 0.32, sz: 0.34 }, 0),
  ], false);
}
function treeCone() {
  return mergeGeometries([
    piece(CYL, { sx: 0.09, sy: 0.25, sz: 0.09 }, 2, C.trunk),
    piece(CONE, { y: 0.16, sx: 0.56, sy: 0.5, sz: 0.56 }, 0),
    piece(CONE, { y: 0.44, sx: 0.42, sy: 0.5, sz: 0.42 }, 0),
  ], false);
}
function treePalm() {
  const g = [];
  // 微彎的樹幹：三節往同一側傾斜
  let x = 0;
  let y = 0;
  for (let i = 0; i < 3; i++) {
    const tilt = 0.08 + i * 0.07;
    g.push(piece(CYL, { x, y, sx: 0.08 - i * 0.012, sy: 0.32, sz: 0.08 - i * 0.012, rz: -tilt }, 2, C.palmTrunk));
    x += Math.sin(tilt) * 0.32;
    y += Math.cos(tilt) * 0.32;
  }
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    g.push(piece(BALL, { x: x + Math.cos(a) * 0.2, y: y - 0.02, z: Math.sin(a) * 0.2, sx: 0.44, sy: 0.07, sz: 0.14, ry: -a, rz: -0.35 }, 0));
  }
  g.push(piece(SMALL, { x, y: y - 0.06, sx: 0.1, sy: 0.1, sz: 0.1 }, 2, C.coconut));
  return mergeGeometries(g, false);
}

// 路燈（變體 0）與花圃（變體 1）合在同一個 mesh
function props() {
  return mergeGeometries([
    piece(CYL, { sx: 0.035, sy: 0.6, sz: 0.035 }, 2, C.lampPost, 0),
    piece(BOX, { y: 0.58, sx: 0.12, sy: 0.04, sz: 0.12 }, 2, C.lampPost, 0),
    piece(SMALL, { y: 0.67, sx: 0.17, sy: 0.17, sz: 0.17 }, 3, C.bulb, 0),
    piece(BOX, { sx: 0.4, sy: 0.07, sz: 0.24 }, 2, C.planter, 1),
    piece(BALL, { y: 0.1, sx: 0.36, sy: 0.14, sz: 0.2 }, 0, 0xffffff, 1),
    ...[[-0.12, 0.04], [0.02, -0.05], [0.13, 0.05], [-0.02, 0.07]].map(([x, z]) => piece(SMALL, { x, y: 0.17, z, sx: 0.07, sy: 0.07, sz: 0.07 }, 1, 0xffffff, 1)),
  ], false);
}

// 船（在海面上，不浮動）：貨櫃船（變體 0）與小遊艇（變體 1），船頭朝 +z
function boats() {
  const g = [];
  g.push(piece(BOX, { y: -0.08, sx: 0.62, sy: 0.3, sz: 2.2 }, 0, 0xffffff, 0));
  g.push(bow(0.62, 0.3, -0.08, 1.1, 0, 0xffffff, 0));
  g.push(piece(BOX, { y: 0.21, z: -0.82, sx: 0.5, sy: 0.36, sz: 0.34 }, 2, C.cabin, 0));
  g.push(piece(BOX, { y: 0.5, z: -0.82, sx: 0.4, sy: 0.08, sz: 0.24 }, 3, C.window, 0));
  C.containers.forEach((col, i) => {
    const row = Math.floor(i / 2);
    g.push(piece(BOX, { x: (i % 2 ? 0.13 : -0.13), y: 0.21, z: -0.4 + row * 0.42, sx: 0.24, sy: 0.2, sz: 0.38 }, 2, col, 0));
  });
  g.push(piece(BOX, { y: -0.06, sx: 0.36, sy: 0.18, sz: 0.9 }, 2, C.hullWhite, 1));
  g.push(bow(0.36, 0.18, -0.06, 0.45, 2, C.hullWhite, 1));
  g.push(piece(BOX, { y: 0.12, z: -0.12, sx: 0.26, sy: 0.14, sz: 0.36 }, 0, 0xffffff, 1));
  g.push(piece(CYL, { y: 0.12, z: 0.1, sx: 0.025, sy: 0.6, sz: 0.025 }, 2, C.lampPost, 1));
  return mergeGeometries(g, false);
}

// ── 材質：MeshStandard 加零件分色、變體收合、窗光 ──
// uScale：鏡頭拉遠時裝飾物以底面中心等比放大（像道路加寬），全景仍看得出小房子與樹
const decorUniforms = { uNight: { value: 0 }, uScale: { value: 1 }, uGlow: { value: new THREE.Color(DECOR.glow.color) }, uGlowK: { value: DECOR.glow.intensity } };
const VARIANT = "vec3 transformed = abs(aVar - aVarI) > 0.5 ? vec3(0.0) : vec3(position) * uScale;";
const ATTRS = "attribute float aVar;\nattribute float aVarI;\nuniform float uScale;";
function decorMaterial(key, float = true) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(DECOR.brightness), roughness: 0.82, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, decorUniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${ATTRS}\nattribute float aPart;\nattribute vec3 aColor2;\nvarying float vGlow;`)
      .replace("#include <begin_vertex>", VARIANT)
      .replace(
        "#include <color_vertex>",
        `vColor = aPart < 0.5 ? instanceColor.rgb : (aPart < 1.5 ? aColor2 : color.rgb);
        vGlow = step(2.5, aPart);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;\nuniform vec3 uGlow;\nuniform float uGlowK;\nvarying float vGlow;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += uGlow * (vGlow * uNight * uGlowK);");
  };
  m.customProgramCacheKey = () => `decor-${key}`;
  return float ? applyFloat(m) : m;
}

// 投影用的深度材質：同樣做變體收合與放大，再抬到浮島高度
let depthMat = null;
function decorDepth() {
  if (depthMat) return depthMat;
  depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uScale = decorUniforms.uScale;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${ATTRS}`).replace("#include <begin_vertex>", VARIANT);
  };
  depthMat.customProgramCacheKey = () => "decor-depth";
  return applyFloat(depthMat);
}

// 依資料陣列建一個 InstancedMesh：fill(i, item) 回傳 {pos, ry, scale, c1, c2, variant, isl}
function instanced(name, geo, mat, items, fill, shadow) {
  const n = Math.max(1, items.length);
  const g = geo.clone();
  const mesh = new THREE.InstancedMesh(g, mat, n);
  const varI = new Float32Array(n);
  const col2 = new Float32Array(n * 3);
  const flt = new Float32Array(n * 3);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color();
  items.forEach((it, i) => {
    const f = fill(it);
    q.setFromAxisAngle(up, f.ry);
    mesh.setMatrixAt(i, m4.compose(f.pos, q, f.scale));
    mesh.setColorAt(i, c.set(f.c1));
    c.set(f.c2).toArray(col2, i * 3);
    varI[i] = f.variant ?? 0;
    flt[i * 3] = flt[i * 3 + 1] = f.isl ?? 0;
  });
  if (!items.length) mesh.setColorAt(0, c.set(0xffffff));
  g.setAttribute("aVarI", new THREE.InstancedBufferAttribute(varI, 1));
  g.setAttribute("aColor2", new THREE.InstancedBufferAttribute(col2, 3));
  g.setAttribute("aFloat", new THREE.InstancedBufferAttribute(flt, 3));
  mesh.count = items.length;
  mesh.castShadow = shadow;
  if (shadow) mesh.customDepthMaterial = decorDepth();
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  mesh.name = name;
  mesh.userData.total = items.length;
  return mesh;
}

// 固定種子洗牌：遠景只畫前一半時，留下的是均勻分布的一半
function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// keepout：{x0, x1, z0, z1} 範圍內不放建築、樹與路燈（小港機場的跑道與航廈）
export function buildDecor(scene, srcData, keepout = null) {
  const out = keepout ? ([x, z]) => x >= keepout.x0 && x <= keepout.x1 && z >= keepout.z0 && z <= keepout.z1 : () => false;
  const data = { ...srcData, houses: srcData.houses.filter((h) => !out(h)), trees: srcData.trees.filter((t) => !out(t)), props: srcData.props.filter((q) => !out(q)) };
  const group = new THREE.Group();
  group.name = "decor";
  scene.add(group);
  const rand = mulberry32(SEED + 41);
  const top = TERRAIN.top;
  const mat = decorMaterial("land");
  const v = (x, y, z) => new THREE.Vector3(x, y, z);

  // 建築：三種造型各一個 InstancedMesh（資料 house_style 為 stone 時改用石屋三型）
  const stone = srcData.house_style === "stone";
  const houseGeos = stone ? [stoneGable(), stoneHip(), stoneWall()] : [houseGable(), houseFlat(), houseShop()];
  const houses = shuffle(data.houses.slice(), rand);
  const houseMeshes = houseGeos.map((geo, t) =>
    instanced(`decor-house-${t}`, geo, mat, houses.filter((h) => h[3] === t), (h) => ({
      pos: v(h[0], top, h[1]),
      ry: h[2],
      scale: v(h[4], (stone ? Math.min(h[6], STONE.floorMax) : h[6]) * DECOR.floorH, h[5]),
      c1: stone ? STONE.body[h[7] % STONE.body.length] : DECOR.body[h[7] % DECOR.body.length],
      c2: stone ? STONE.roof[h[8] % STONE.roof.length] : DECOR.roof[h[8] % DECOR.roof.length],
      isl: h[9],
    }), true)
  );

  // 樹：球形、錐形、椰子各一個 InstancedMesh
  const treeGeos = [treeRound(), treeCone(), treePalm()];
  const trees = shuffle(data.trees.slice(), rand);
  const treeMeshes = treeGeos.map((geo, k) =>
    instanced(`decor-tree-${k}`, geo, mat, trees.filter((t) => t[2] === k), (t) => ({
      pos: v(t[0], top, t[1]),
      ry: rand() * Math.PI * 2,
      scale: v(t[3], t[3] * (0.9 + rand() * 0.2), t[3]),
      c1: DECOR.leaf[t[4] % DECOR.leaf.length],
      c2: 0xffffff,
      isl: t[5],
    }), true)
  );

  // 路燈與花圃
  const propMesh = instanced("decor-props", props(), mat, data.props, (p) => ({
    pos: v(p[0], top, p[1]),
    ry: p[3],
    scale: v(DECOR.propScale, DECOR.propScale, DECOR.propScale),
    c1: DECOR.leaf[p[4] % DECOR.leaf.length],
    c2: DECOR.flower[p[4] % DECOR.flower.length],
    variant: p[2],
    isl: p[5],
  }), false);

  // 船：沿航線往返（海面高度，不跟著浮島浮動）
  const routes = (data.routes || []).map((pts) => {
    const seg = [0];
    for (let i = 1; i < pts.length; i++) seg.push(seg[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    return { pts, seg, len: seg[seg.length - 1] };
  });
  const boatList = routes.length ? data.boats.filter((b) => routes[b.route]) : [];
  const boatMat = decorMaterial("sea", false);
  const boatMesh = instanced("decor-boats", boats(), boatMat, boatList, (b) => ({
    pos: v(0, SEA.level, 0),
    ry: 0,
    scale: v(DECOR.boatScale, DECOR.boatScale, DECOR.boatScale),
    c1: DECOR.hull[b.kind % DECOR.hull.length],
    c2: 0xffffff,
    variant: b.kind,
  }), false);
  boatMesh.receiveShadow = false;

  const all = [...houseMeshes, ...treeMeshes, propMesh, boatMesh];
  group.add(...all);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const sc = new THREE.Vector3().setScalar(DECOR.boatScale);
  // 往返：t 走過 0 到 2 倍航線長，超過一倍時倒著走
  function placeBoats(time) {
    boatList.forEach((b, i) => {
      const r = routes[b.route];
      const L = r.len;
      let d = (time * b.speed + b.phase * 2 * L) % (2 * L);
      const back = d > L;
      if (back) d = 2 * L - d;
      let k = 1;
      while (k < r.seg.length - 1 && r.seg[k] < d) k++;
      const [ax, az] = r.pts[k - 1];
      const [bx, bz] = r.pts[k];
      const t = (d - r.seg[k - 1]) / Math.max(1e-6, r.seg[k] - r.seg[k - 1]);
      pos.set(ax + (bx - ax) * t, SEA.level + DECOR.boatLift + Math.sin(time * 1.3 + i) * 0.03, az + (bz - az) * t);
      const dx = (bx - ax) * (back ? -1 : 1);
      const dz = (bz - az) * (back ? -1 : 1);
      q.setFromAxisAngle(up, Math.atan2(dx, dz));
      boatMesh.setMatrixAt(i, m4.compose(pos, q, sc));
    });
    if (boatList.length) boatMesh.instanceMatrix.needsUpdate = true;
  }
  placeBoats(0);

  let lod = "";
  return {
    group,
    counts: { houses: data.houses.length, trees: data.trees.length, props: data.props.length, boats: boatList.length },
    meshes: all,
    // 遠景：建築與樹只畫一半，路燈花圃隱藏；中、近景全部顯示
    setLod(layer) {
      if (layer === lod) return;
      lod = layer;
      const far = layer === "far";
      for (const m of [...houseMeshes, ...treeMeshes]) m.count = far ? Math.ceil(m.userData.total * DECOR.farKeep) : m.userData.total;
      propMesh.visible = !far;
    },
    // 依鏡頭距離放大（距離 scaleFrom 以內為 1）
    setDistance(dist) {
      decorUniforms.uScale.value = Math.min(DECOR.scaleMax, Math.max(1, dist / DECOR.scaleFrom));
    },
    tick(time) {
      placeBoats(time);
    },
    setNight(night) {
      decorUniforms.uNight.value = night;
    },
  };
}
