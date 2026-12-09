// 機場與水面船隻：小港機場的跑道、滑行道、航廈與循環起降的小飛機；各港口的漁船、渡輪、海巡艇、小貨輪與遊艇。
// 資料與路徑計算在 vessel-data.js；這裡負責黏土風造型（程式生成）、共用材質、逐幀擺位與點選。
// 效能：所有動態物件共用一支材質（頂點色＋夜間發光＋浮島高度），每種船型與飛機各一個 InstancedMesh，不投影；
// 夜間的燈暈是一個 Points。tick 由 main.js 在動畫節流（RENDER.animFps）內呼叫，靜止時沒有任何額外 render。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { VESSELS, TERRAIN, SEA, DECOR } from "./config.js";
import { CITY } from "./city.js";
import { applyFloat, MAX_ISLANDS } from "./engine/float.js";
import { tr, EN } from "./i18n.js";
import { airportConfigs, airportLayouts, buildPlanePath, buildRoutes, buildBoats, makeLand } from "./vessel-data.js";

const PI = Math.PI;
// 不浮動的物件（海上的船、空中的飛機）指到最後一個島編號：islandY 陣列裡沒用到的格子永遠是 0
const NO_FLOAT = MAX_ISLANDS - 1;
const UP = new THREE.Vector3(0, 1, 0);
const C_CONT = DECOR.fixed.containers.concat(DECOR.fixed.containers);
const HULLS = [0xff8a7a, 0x63c7b2, 0x7fb2e5, 0xffd36e, 0xff9fb5, 0xa8e6cf];
const C = {
  cream: 0xfffaf3, white: 0xffffff, glass: 0x8fcdee, pink: 0xff8fab, coral: 0xff8a7a, teal: 0x63c7b2, navy: 0x5b7fb8, grey: 0xc9ced8,
  dark: 0x4a4350, brown: 0xa77a5a, yellow: 0xffd36e, red: 0xff5a5f, green: 0x4fd38a, asphalt: 0x8d90a3, apron: 0xa6a9ba, mark: 0xfff7e8,
};

// ── 零件：幾何加變換、頂點色、發光旗標（0 無、1 夜間常亮、2 夜間閃爍）、染色旗標（1 取實例色當船身色） ──
const BOX = new THREE.BoxGeometry(1, 1, 1);
const CAP = new THREE.CapsuleGeometry(0.5, 1, 4, 10);
const BALL = new THREE.SphereGeometry(0.5, 12, 9);
const CYL = new THREE.CylinderGeometry(0.5, 0.5, 1, 12);
const m4 = new THREE.Matrix4();
const qq = new THREE.Quaternion();
const eu = new THREE.Euler();
const v3 = new THREE.Vector3();
const v3s = new THREE.Vector3();

function part(shape, t, color, glow = 0, tint = 0) {
  const g = shape.clone();
  g.deleteAttribute("uv");
  eu.set(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0);
  g.applyMatrix4(m4.compose(v3.set(t.x ?? 0, t.y ?? 0, t.z ?? 0), qq.setFromEuler(eu), v3s.set(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1)));
  const out = g.index ? g.toNonIndexed() : g;
  const n = out.getAttribute("position").count;
  const c = new THREE.Color(color);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  out.setAttribute("color", new THREE.BufferAttribute(col, 3));
  out.setAttribute("aGlow", new THREE.BufferAttribute(new Float32Array(n).fill(glow), 1));
  out.setAttribute("aTint", new THREE.BufferAttribute(new Float32Array(n).fill(tint), 1));
  return out;
}
// 沿 z 躺著的膠囊（船身、機身）：寬 w、高 h、總長 len
const hullZ = (w, h, len, t = {}) => ({ rx: PI / 2, sx: w, sy: len / 2, sz: h, ...t });
const box = (x, y, z, sx, sy, sz, extra = {}) => ({ x, y, z, sx, sy, sz, ...extra });
const ball = (x, y, z, d, extra = {}) => ({ x, y, z, sx: d, sy: d, sz: d, ...extra });

function finish(parts, isl = NO_FLOAT) {
  const g = mergeGeometries(parts, false);
  const n = g.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = isl;
    a[i * 3 + 1] = isl;
  }
  g.setAttribute("aFloat", new THREE.BufferAttribute(a, 3));
  g.setAttribute("aBoat", new THREE.BufferAttribute(new Float32Array(n), 1));
  return g;
}

// ── 飛機：機頭朝 +z，輪底 y = 0，翼展約 2.4、機身長約 2.5；機頭有圓眼睛與腮紅 ──
function planeGeometry() {
  const p = [];
  p.push(part(CAP, hullZ(0.5, 0.52, 2.5, { y: 0.66 }), C.cream));
  p.push(part(CYL, { y: 0.66, z: -0.2, rx: PI / 2, sx: 0.54, sy: 0.32, sz: 0.56 }, C.pink));
  p.push(part(BALL, box(0, 0.87, 0.55, 0.3, 0.13, 0.46), C.glass));
  for (const s of [-1, 1]) {
    p.push(part(BALL, ball(s * 0.097, 0.731, 1.224, 0.09), C.dark));
    p.push(part(BALL, box(s * 0.204, 0.622, 1.148, 0.1, 0.08, 0.06), C.pink));
    for (let i = 0; i < 5; i++) p.push(part(BALL, box(s * 0.245, 0.7, -0.75 + i * 0.27, 0.03, 0.075, 0.1), C.glass, 1));
  }
  // 主翼（低翼）：翼尖青綠，翼尖燈左紅右綠（機頭朝 +z 時 +x 為左）
  p.push(part(CAP, { y: 0.56, z: -0.05, rz: PI / 2, sx: 0.1, sy: 1.1, sz: 0.58 }, C.cream));
  for (const [s, light] of [[1, C.red], [-1, C.green]]) {
    p.push(part(BALL, box(s * 1.14, 0.56, -0.05, 0.16, 0.1, 0.46), C.teal));
    p.push(part(BALL, ball(s * 1.24, 0.58, -0.05, 0.12), light, 1));
    p.push(part(CAP, hullZ(0.2, 0.2, 0.56, { x: s * 0.62, y: 0.36, z: 0.12 }), C.grey));
    p.push(part(BALL, ball(s * 0.62, 0.36, 0.4, 0.13), C.dark));
    p.push(part(CYL, { x: s * 0.34, y: 0.16, z: -0.15, sx: 0.04, sy: 0.3, sz: 0.04 }, C.grey));
    p.push(part(BALL, box(s * 0.34, 0.08, -0.15, 0.08, 0.16, 0.16), C.dark));
  }
  // 尾翼：垂直尾翼粉紅、水平尾翼奶油色
  p.push(part(BOX, box(0, 1.06, -1.08, 0.07, 0.6, 0.42, { rx: -0.35 }), C.pink));
  p.push(part(CAP, { y: 0.82, z: -1.14, rz: PI / 2, sx: 0.07, sy: 0.5, sz: 0.3 }, C.cream));
  p.push(part(BALL, ball(0, 1.38, -1.22, 0.1), C.red, 2));
  // 前輪
  p.push(part(CYL, { y: 0.16, z: 0.78, sx: 0.04, sy: 0.3, sz: 0.04 }, C.grey));
  p.push(part(BALL, box(0, 0.08, 0.78, 0.08, 0.16, 0.16), C.dark));
  return finish(p);
}
// 機翼燈與尾燈（模型座標，夜間的燈暈位置）
const PLANE_LIGHTS = [[1.24, 0.58, -0.05, 0, C.red], [-1.24, 0.58, -0.05, 0, C.green], [0, 1.38, -1.22, 1, 0xffffff]];

// ── 船：船頭朝 +z，水線 y = 0 ──
const foam = (w, len) => part(BALL, box(0, -0.12, 0, w * 1.18, 0.05, len * 1.08), C.white);

function fishingGeometry() {
  const p = [foam(0.8, 2.3)];
  p.push(part(CAP, hullZ(0.8, 0.5, 2.3, { y: 0.02 }), C.coral, 0, 1));
  p.push(part(CAP, hullZ(0.7, 0.14, 2.0, { y: 0.24 }), C.cream));
  p.push(part(BOX, box(0, 0.5, -0.55, 0.46, 0.4, 0.55), C.cream));
  p.push(part(BOX, box(0, 0.72, -0.55, 0.56, 0.07, 0.66), C.coral));
  p.push(part(BOX, box(0, 0.55, -0.26, 0.34, 0.14, 0.03), C.glass, 1));
  p.push(part(CYL, { y: 0.9, z: 0.4, sx: 0.045, sy: 1.0, sz: 0.045 }, C.brown));
  p.push(part(CYL, { y: 1.18, z: 0.4, rz: PI / 2, sx: 0.04, sy: 0.9, sz: 0.04 }, C.brown));
  p.push(part(BALL, ball(0, 1.42, 0.4, 0.14), C.yellow, 1));
  for (const s of [-1, 1]) p.push(part(BALL, ball(s * 0.27, 0.36, 0.68, 0.18), C.yellow));
  p.push(part(BALL, box(0, 0.36, 0.2, 0.34, 0.14, 0.4), C.teal));
  return finish(p);
}
function ferryGeometry() {
  const p = [foam(1.3, 3.3)];
  p.push(part(CAP, hullZ(1.3, 0.56, 3.3, { y: 0.0 }), C.teal, 0, 1));
  p.push(part(BOX, box(0, 0.48, -0.1, 1.0, 0.42, 2.1), C.cream));
  p.push(part(BOX, box(0, 0.8, -0.25, 0.84, 0.3, 1.3), C.cream));
  p.push(part(BOX, box(0, 0.98, -0.25, 0.96, 0.06, 1.45), C.pink));
  for (const s of [-1, 1]) {
    p.push(part(BOX, box(s * 0.505, 0.5, -0.1, 0.03, 0.15, 1.8), C.glass, 1));
    p.push(part(BOX, box(s * 0.425, 0.82, -0.25, 0.03, 0.14, 1.0), C.glass, 1));
  }
  p.push(part(BOX, box(0, 0.82, 0.4, 0.5, 0.14, 0.03), C.glass, 1));
  p.push(part(CYL, { y: 1.25, z: -0.55, sx: 0.26, sy: 0.5, sz: 0.26 }, C.cream));
  p.push(part(CYL, { y: 1.45, z: -0.55, sx: 0.27, sy: 0.12, sz: 0.27 }, C.coral));
  p.push(part(BALL, ball(0, 1.3, 0.2, 0.12), C.yellow, 1));
  return finish(p);
}
function patrolGeometry() {
  const p = [foam(0.72, 2.6)];
  p.push(part(CAP, hullZ(0.72, 0.42, 2.6, { y: 0.02 }), C.cream));
  p.push(part(CAP, hullZ(0.74, 0.1, 2.5, { y: 0.05 }), C.navy, 0, 1));
  p.push(part(BOX, box(0, 0.42, -0.1, 0.44, 0.34, 0.7), C.cream));
  p.push(part(BOX, box(0, 0.62, -0.1, 0.5, 0.06, 0.78), C.navy));
  p.push(part(BOX, box(0, 0.46, 0.27, 0.36, 0.14, 0.03), C.glass, 1));
  p.push(part(CYL, { y: 0.9, z: -0.2, sx: 0.04, sy: 0.55, sz: 0.04 }, C.grey));
  p.push(part(BALL, box(0, 1.17, -0.2, 0.34, 0.05, 0.2), C.grey));
  p.push(part(BALL, ball(0, 0.3, 0.85, 0.16), C.grey));
  p.push(part(BALL, ball(-0.12, 0.7, 0.1, 0.08), C.red, 2));
  p.push(part(BALL, ball(0.12, 0.7, 0.1, 0.08), 0x6fa8ff, 2));
  return finish(p);
}
function cargoGeometry() {
  const p = [foam(1.1, 3.6)];
  p.push(part(CAP, hullZ(1.1, 0.62, 3.6, { y: 0.0 }), C.coral, 0, 1));
  p.push(part(BOX, box(0, 0.32, 0.3, 0.96, 0.06, 2.4), C.grey));
  C_CONT.forEach((col, i) => {
    const side = i % 2 ? 1 : -1;
    const row = Math.floor(i / 2) % 3;
    const lvl = Math.floor(i / 6);
    p.push(part(BOX, box(side * 0.24, 0.48 + lvl * 0.27, 0.05 + row * 0.62, 0.4, 0.26, 0.52), col));
  });
  p.push(part(BOX, box(0, 0.64, -1.3, 0.82, 0.6, 0.55), C.cream));
  p.push(part(BOX, box(0, 0.98, -1.3, 0.9, 0.06, 0.62), C.navy));
  p.push(part(BOX, box(0, 0.7, -1.01, 0.62, 0.16, 0.03), C.glass, 1));
  p.push(part(CYL, { y: 1.15, z: -1.45, sx: 0.22, sy: 0.4, sz: 0.22 }, C.red));
  p.push(part(BALL, ball(0, 1.32, -1.45, 0.1), C.yellow, 1));
  return finish(p);
}
function yachtGeometry() {
  const p = [foam(0.8, 2.2)];
  p.push(part(CAP, hullZ(0.8, 0.4, 2.2, { y: 0.02 }), C.cream));
  p.push(part(CAP, hullZ(0.82, 0.08, 2.1, { y: 0.08 }), C.pink, 0, 1));
  p.push(part(BOX, box(0, 0.4, -0.12, 0.6, 0.22, 1.1), C.cream));
  p.push(part(BOX, box(0, 0.62, -0.2, 0.46, 0.18, 0.6), C.cream));
  p.push(part(BOX, box(0, 0.74, -0.2, 0.54, 0.05, 0.7), C.pink, 0, 1));
  for (const s of [-1, 1]) p.push(part(BOX, box(s * 0.305, 0.42, -0.12, 0.03, 0.1, 0.9), C.glass, 1));
  p.push(part(BOX, box(0, 0.64, 0.12, 0.34, 0.1, 0.03), C.glass, 1));
  p.push(part(BOX, box(0, 0.3, 0.7, 0.5, 0.05, 0.5), C.yellow));
  p.push(part(CYL, { y: 0.98, z: -0.2, sx: 0.035, sy: 0.4, sz: 0.035 }, C.grey));
  p.push(part(BALL, ball(0, 1.18, -0.2, 0.09), C.yellow, 1));
  return finish(p);
}
// kind → {geometry, 燈暈的模型座標}
const KINDS = {
  fishing: { make: fishingGeometry, light: [0, 1.42, 0.4] },
  ferry: { make: ferryGeometry, light: [0, 1.3, 0.2] },
  patrol: { make: patrolGeometry, light: [0, 1.2, -0.2] },
  cargo: { make: cargoGeometry, light: [0, 1.33, -1.45] },
  yacht: { make: yachtGeometry, light: [0, 1.18, -0.2] },
};

// ── 跑道、滑行道、停機坪、航廈與塔台（隨小港所在的浮島一起浮動） ──
function airportGeometry(L) {
  const top = TERRAIN.top;
  const [cx, cz] = [L.cx, L.cz];
  // k：跑道長度與設計尺寸（28）的比值，滑行道、停機坪與航廈等建物依它等比縮放（基準城市 k 為 1，數值不變）
  const k = L.k;
  const slab = (u0, u1, v0, v1, h, y, color) => part(BOX, box(cx + (u0 + u1) / 2, top + y + h / 2, cz + (v0 + v1) / 2, u1 - u0, h, v1 - v0), color);
  const hw = L.width / 2;
  const p = [];
  // 跑道、滑行道、停機坪與兩端的迴轉圈
  p.push(slab(-L.half, L.half, -hw, hw, 0.06, 0.0, C.asphalt));
  p.push(slab(-13.6 * k, 9.2 * k, L.lane - 0.3, L.lane + 0.3, 0.05, 0.0, C.asphalt));
  p.push(slab(-12 * k, -4 * k, L.lane - 0.7, L.lane + 1.5, 0.045, 0.0, C.apron));
  for (const u of [-13.6, 9.2]) p.push(part(CYL, { x: cx + u * k, y: top + 0.0225, z: cz + L.lane / 2, sx: 2.3 * k, sy: 0.045, sz: 2.3 * k }, C.asphalt));
  // 標線：中線虛線、兩端的白色門檻條、邊線
  for (let u = -L.half + 2.2; u < L.half - 1.6; u += 2) p.push(slab(u, u + 1, -0.05, 0.05, 0.012, 0.06, C.mark));
  for (const s of [-1, 1]) {
    for (let k2 = -3; k2 <= 3; k2 += 1) p.push(slab(s * (L.half - 0.9) - 0.4, s * (L.half - 0.9) + 0.4, k2 * 0.2 - 0.04, k2 * 0.2 + 0.04, 0.012, 0.06, C.mark));
    p.push(slab(-L.half, L.half, s * (hw - 0.07) - 0.025, s * (hw - 0.07) + 0.025, 0.012, 0.06, C.mark));
  }
  // 跑道邊燈：夜間發光
  for (let u = -L.half + 1; u < L.half; u += 2) for (const s of [-1, 1]) p.push(part(BALL, ball(cx + u, top + 0.09, cz + s * (hw + 0.1), 0.11), 0xfff0b0, 1));
  // 航廈（兩層、粉紅屋頂、整排窗）與塔台
  const tz = cz + L.lane + 1.9 * k;
  const tx = cx - 8 * k;
  p.push(part(BOX, box(tx, top + 0.3 * k, tz, 5 * k, 0.6 * k, 1.1 * k), C.cream));
  p.push(part(BOX, box(tx, top + 0.64 * k, tz, 5.3 * k, 0.08 * k, 1.3 * k), C.pink));
  p.push(part(BOX, box(tx, top + 0.33 * k, tz - 0.56 * k, 4.4 * k, 0.2 * k, 0.03 * k), C.glass, 1));
  p.push(part(BOX, box(tx + 3.2 * k, top + 0.45 * k, tz, 1.4 * k, 0.9 * k, 0.9 * k), C.cream));
  p.push(part(BOX, box(tx + 3.2 * k, top + 0.94 * k, tz, 1.6 * k, 0.07 * k, 1.1 * k), C.coral));
  p.push(part(CYL, { x: tx + 5.2 * k, y: top + 0.0, z: tz, sx: 0.34 * k, sy: 1.5 * k, sz: 0.34 * k }, C.cream));
  p.push(part(CYL, { x: tx + 5.2 * k, y: top + 1.5 * k, z: tz, sx: 0.62 * k, sy: 0.3 * k, sz: 0.62 * k }, C.glass, 1));
  p.push(part(CYL, { x: tx + 5.2 * k, y: top + 1.8 * k, z: tz, sx: 0.74 * k, sy: 0.07 * k, sz: 0.74 * k }, C.pink));
  // 跑道不是東西向時，整組繞跑道中心旋轉（方位 90 度的 yawOff 為 0，不做任何變換）
  if (L.yawOff !== 0) for (const g of p) g.translate(-cx, 0, -cz).rotateY(L.yawOff).translate(cx, 0, cz);
  return finish(p, L.isl);
}

// ── 共用材質：頂點色＋染色＋夜間發光＋浮島高度 ──
function vesselMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(DECOR.brightness), roughness: 0.78, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aGlow;\nattribute float aTint;\nattribute float aBoat;\nuniform vec2 uFar;\nvarying float vGlow;")
      // 遠景放大：船依「鏡頭到船」的距離放大（距離 / uFar.x，夾在 1 到 uFar.y），近景維持原尺寸
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n#ifdef USE_INSTANCING\n  if (aBoat > 0.5) transformed *= clamp(distance(cameraPosition, vec3(instanceMatrix[3])) / uFar.x, 1.0, uFar.y);\n#endif")
      .replace("#include <color_vertex>", "#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n  vColor = aTint > 0.5 ? instanceColor.rgb : color.rgb;\n#endif\n  vGlow = aGlow;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;\nuniform float uTime;\nuniform float uGlowK;\nvarying float vGlow;")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n  float gl = vGlow < 0.5 ? 0.0 : (vGlow < 1.5 ? 1.0 : step(0.0, sin(uTime * 6.0)));\n  totalEmissiveRadiance += diffuseColor.rgb * (gl * uNight * uGlowK);"
      );
  };
  m.customProgramCacheKey = () => "vessels";
  return applyFloat(m);
}

// ── 燈暈：夜間機翼燈、尾燈與船桅燈的發光光點（Points，加色混合；大小隨距離縮放並夾在上下限內） ──
function haloPoints(max, uniforms) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(max * 3), 3));
  geo.setAttribute("aColor", new THREE.BufferAttribute(new Float32Array(max * 3), 3));
  geo.setAttribute("aBlink", new THREE.BufferAttribute(new Float32Array(max), 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uPR: { value: 1 }, uSize: { value: VESSELS.night.halo }, uAlpha: { value: VESSELS.night.haloAlpha } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aColor; attribute float aBlink; uniform float uPR; uniform float uSize; uniform float uTime; varying vec3 vC; varying float vB;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        mv.z += 0.9;
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uSize * 60.0 / -mv.z, 7.0, 46.0) * uPR;
        vC = aColor;
        vB = aBlink > 0.5 ? step(0.0, sin(uTime * 6.0)) : 1.0;
      }`,
    fragmentShader: `uniform float uNight; uniform float uAlpha; varying vec3 vC; varying float vB;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float a = pow(max(0.0, 1.0 - d), 1.2) * uAlpha * uNight * vB;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vC * a, a);
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.name = "vessel-halo";
  pts.onBeforeRender = (renderer) => {
    mat.uniforms.uPR.value = renderer.getPixelRatio();
  };
  return pts;
}

// 目前這次建好的實例（驗算與測試腳本匯入同一個模組即可讀取）
export const live = { vessels: null };

const PLANE_PHASE = {
  parked: ["停機坪等候", "Waiting at the gate"],
  taxi: ["滑行中", "Taxiing"],
  takeoff: ["起飛滾行", "Takeoff roll"],
  climb: ["爬升離場", "Climbing out"],
  cruise: ["繞行小港上空", "Circling over Siaogang"],
  approach: ["進場中", "On final approach"],
  landing: ["降落滾行", "Landing roll"],
};

// decor：城市裝飾資料（decor.json）；有 vessel_routes、vessel_boats 時航線與船隻讀資料，沒有時用 vessel-data.js 的內建清單
export function buildVessels({ scene, data, float, decor = null }) {
  const group = new THREE.Group();
  group.name = "vessels";
  scene.add(group);
  const uniforms = { uNight: { value: 0 }, uTime: { value: 0 }, uGlowK: { value: VESSELS.night.glow }, uFar: { value: new THREE.Vector2(VESSELS.boat.far.ref, VESSELS.boat.far.max) } };
  const mat = vesselMaterial(uniforms);
  const cfgs = airportConfigs();
  const layouts = airportLayouts(data, cfgs);
  const layout = layouts[0];
  const land = makeLand(data);
  const routes = buildRoutes(decor?.vessel_routes);
  // 舊格式（單座機場、設定 vessels.airport）沿用原本的提示文字；新格式（airports 陣列）用不含地名的文字
  const legacyAirport = !(Array.isArray(CITY.vessels?.airports) && CITY.vessels.airports.length);
  const phaseText = legacyAirport ? PLANE_PHASE : { ...PLANE_PHASE, cruise: ["繞行機場上空", "Circling above the airport"] };

  // 機場（靜態，每座一個）
  const airportMeshes = layouts.map((L, a) => {
    const m = new THREE.Mesh(airportGeometry(L), mat);
    m.name = a === 0 ? "airport" : `airport-${a}`;
    m.receiveShadow = true;
    m.frustumCulled = false;
    group.add(m);
    return m;
  });

  // 飛機：每座機場各有一條路徑與自己的架數；全部飛機共用一個 InstancedMesh（編號依機場順序連續）
  const P = VESSELS.plane;
  const paths = layouts.map((L, a) => buildPlanePath(18, cfgs[a]));
  const path = paths[0];
  const totalPlanes = layouts.reduce((n, L) => n + L.planes, 0);
  const planeMesh = new THREE.InstancedMesh(planeGeometry(), mat, totalPlanes);
  planeMesh.name = "planes";
  planeMesh.frustumCulled = false;
  for (let i = 0; i < totalPlanes; i++) planeMesh.setColorAt(i, new THREE.Color(1, 1, 1));
  group.add(planeMesh);
  // 飛機在島面上的影子（飛到海上時縮到 0）；每座機場一個，因為浮島高度依機場所在的島而定
  const shadowMat = () => new THREE.MeshBasicMaterial({ color: 0x3a2e40, transparent: true, opacity: 0.26, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const shadowMeshes = layouts.map((L, a) => {
    const m = new THREE.InstancedMesh(new THREE.CircleGeometry(0.5, 16).rotateX(-PI / 2), applyFloat(shadowMat()), L.planes);
    m.geometry.setAttribute("aFloat", new THREE.BufferAttribute(new Float32Array(m.geometry.getAttribute("position").count * 3).fill(L.isl), 3));
    m.frustumCulled = false;
    m.name = a === 0 ? "plane-shadows" : `plane-shadows-${a}`;
    group.add(m);
    return m;
  });
  const onLands = layouts.map((L, a) => paths[a].rows.map((r) => land.isLand(L.rel(r.x, r.z))));

  const planes = [];
  layouts.forEach((L, a) => {
    const stagger = pickStagger(paths[a], L.planes, P.stagger);
    for (let li = 0; li < L.planes; li++) planes.push({ i: planes.length, ap: a, li, offset: li * stagger * paths[a].cycle, pos: new THREE.Vector3(), phase: "parked", row: 0, alt: 0 });
  });

  // 船
  const boatList = buildBoats(decor?.vessel_boats).filter((b) => routes[b.route]);
  const kinds = Object.keys(KINDS);
  const boatMeshes = {};
  const boatsByKind = {};
  for (const k of kinds) {
    const list = boatList.filter((b) => b.kind === k);
    boatsByKind[k] = list;
    if (!list.length) continue;
    const geo = KINDS[k].make();
    geo.setAttribute("aBoat", new THREE.BufferAttribute(new Float32Array(geo.getAttribute("position").count).fill(1), 1));
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    mesh.name = `boats-${k}`;
    mesh.frustumCulled = false;
    list.forEach((b, i) => mesh.setColorAt(i, new THREE.Color(HULLS[(boatList.indexOf(b) * 5) % HULLS.length])));
    boatMeshes[k] = mesh;
    group.add(mesh);
  }
  const boats = boatList.map((b, idx) => {
    const r = routes[b.route];
    const list = boatsByKind[b.kind];
    return { ...b, r, idx, slot: list.indexOf(b), mesh: boatMeshes[b.kind], scale: VESSELS.boat.scale[b.kind] ?? 1, pos: new THREE.Vector3(), yaw: 0, shuttleT: r.loop ? 0 : (2 * r.len) / b.speed + 2 * VESSELS.boat.dwell };
  });

  const maxHalo = totalPlanes * PLANE_LIGHTS.length + boats.length;
  const halo = haloPoints(maxHalo, uniforms);
  group.add(halo);

  const quat = new THREE.Quaternion();
  const eul = new THREE.Euler();
  const scl = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const lp = new THREE.Vector3();
  const groundY = (isl) => TERRAIN.top + VESSELS.plane.groundLift + float.Y[isl];

  function placePlane(pl, time) {
    const path = paths[pl.ap];
    const layout = layouts[pl.ap];
    const shadowMesh = shadowMeshes[pl.ap];
    const onLand = onLands[pl.ap];
    let tau = (time + pl.offset) % path.cycle;
    let row;
    let phase;
    if (tau < P.dwell) {
      row = path.rows[0];
      phase = "parked";
      pl.row = 0;
    } else {
      tau -= P.dwell;
      const rows = path.rows;
      let lo = 0;
      let hi = rows.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (rows[mid].t <= tau) lo = mid;
        else hi = mid - 1;
      }
      const a = rows[lo];
      const b = rows[(lo + 1) % rows.length];
      const tb = lo + 1 < rows.length ? b.t : path.travel;
      const f = Math.min(1, Math.max(0, (tau - a.t) / Math.max(1e-6, tb - a.t)));
      let dyaw = b.yaw - a.yaw;
      while (dyaw > PI) dyaw -= 2 * PI;
      while (dyaw < -PI) dyaw += 2 * PI;
      row = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f, yaw: a.yaw + dyaw * f, pitch: a.pitch + (b.pitch - a.pitch) * f, bank: a.bank + (b.bank - a.bank) * f };
      phase = a.phase;
      pl.row = lo;
    }
    const [wx, wz] = layout.rel(row.x, row.z);
    const y = groundY(layout.isl) + row.y;
    const yaw = row.yaw + layout.yawOff;
    eul.set(-row.pitch, yaw, row.bank, "YXZ");
    quat.setFromEuler(eul);
    planeMesh.setMatrixAt(pl.i, m4.compose(pos.set(wx, y, wz), quat, scl.setScalar(P.scale)));
    pl.pos.set(wx, y, wz);
    pl.phase = phase;
    pl.alt = row.y;
    // 影子貼在島面（只在陸地上方顯示），高度越高越小越淡的效果以縮放表示
    const s = onLand[pl.row] ? P.scale * 1.7 * Math.max(0.45, 1 - row.y * 0.06) : 0;
    shadowMesh.setMatrixAt(pl.li, m4.compose(pos.set(wx, groundY(layout.isl) - VESSELS.plane.groundLift + 0.02, wz), quat.setFromAxisAngle(UP, yaw), scl.set(s * 0.9, 1, s * 1.5)));
  }

  // 船在航線上的位置與船頭方向
  function sampleRoute(r, d) {
    const n = r.pts.length;
    const cnt = r.loop ? n : n - 1;
    const f = (d / r.len) * cnt;
    const i = Math.min(cnt - 1, Math.floor(f));
    const t = f - i;
    const a = r.pts[i % n];
    const b = r.pts[(i + 1) % n];
    const c = r.pts[(i + 2) % n];
    const z = r.pts[(i - 1 + n) % n];
    // 方向取前後各一點的割線，沿路徑連續變化
    const x0 = r.loop || i > 0 ? z : a;
    const x1 = r.loop || i + 2 < n ? c : b;
    const yaw0 = Math.atan2(b[0] - x0[0], b[1] - x0[1]);
    const yaw1 = Math.atan2(x1[0] - a[0], x1[1] - a[1]);
    let dy = yaw1 - yaw0;
    while (dy > PI) dy -= 2 * PI;
    while (dy < -PI) dy += 2 * PI;
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, yaw: yaw0 + dy * t };
  }

  const turn = (f) => f * f * (3 - 2 * f);
  function placeBoat(b, time) {
    const r = b.r;
    let s;
    if (r.loop) {
      s = sampleRoute(r, (((b.phase * r.len + time * b.speed) % r.len) + r.len) % r.len);
    } else {
      // 來回：端點停靠 dwell 秒並用 turnSec 掉頭
      const T = b.shuttleT;
      const dwell = VESSELS.boat.dwell;
      const run = r.len / b.speed;
      const tau = (((b.phase * T + time) % T) + T) % T;
      if (tau < dwell) {
        const e = sampleRoute(r, 0);
        s = { x: e.x, z: e.z, yaw: e.yaw + PI + PI * turn(Math.min(1, tau / VESSELS.boat.turnSec)) };
      } else if (tau < dwell + run) {
        s = sampleRoute(r, (tau - dwell) * b.speed);
      } else if (tau < 2 * dwell + run) {
        const e = sampleRoute(r, r.len);
        s = { x: e.x, z: e.z, yaw: e.yaw + PI * turn(Math.min(1, (tau - dwell - run) / VESSELS.boat.turnSec)) };
      } else {
        const e = sampleRoute(r, r.len - (tau - 2 * dwell - run) * b.speed);
        s = { x: e.x, z: e.z, yaw: e.yaw + PI };
      }
    }
    const bob = Math.sin(time * 1.3 + b.idx) * VESSELS.boat.bob;
    const roll = Math.sin(time * 1.1 + b.idx * 2) * 0.035;
    b.pos.set(s.x, SEA.level + VESSELS.boat.lift + bob, s.z);
    b.yaw = s.yaw;
    eul.set(Math.sin(time * 0.9 + b.idx * 3) * 0.02, s.yaw, roll, "YXZ");
    b.mesh.setMatrixAt(b.slot, m4.compose(b.pos, quat.setFromEuler(eul), scl.setScalar(b.scale)));
  }

  // 燈暈：飛機的翼尖與尾燈、船桅燈
  const hp = halo.geometry.getAttribute("position");
  const hc = halo.geometry.getAttribute("aColor");
  const hb = halo.geometry.getAttribute("aBlink");
  const col = new THREE.Color();
  function placeHalo() {
    let k = 0;
    for (const pl of planes) {
      planeMesh.getMatrixAt(pl.i, m4);
      for (const [x, y, z, blink, color] of PLANE_LIGHTS) {
        lp.set(x, y, z).applyMatrix4(m4);
        hp.setXYZ(k, lp.x, lp.y, lp.z);
        col.set(color);
        hc.setXYZ(k, col.r, col.g, col.b);
        hb.setX(k, blink);
        k++;
      }
    }
    for (const b of boats) {
      b.mesh.getMatrixAt(b.slot, m4);
      lp.set(...KINDS[b.kind].light).applyMatrix4(m4);
      hp.setXYZ(k, lp.x, lp.y, lp.z);
      col.set(0xffe2a0);
      hc.setXYZ(k, col.r, col.g, col.b);
      hb.setX(k, 0);
      k++;
    }
    halo.geometry.setDrawRange(0, k);
    hp.needsUpdate = true;
    hc.needsUpdate = true;
    hb.needsUpdate = true;
  }

  function tick(time) {
    uniforms.uTime.value = time;
    for (const pl of planes) placePlane(pl, time);
    for (const b of boats) placeBoat(b, time);
    planeMesh.instanceMatrix.needsUpdate = true;
    for (const m of shadowMeshes) m.instanceMatrix.needsUpdate = true;
    for (const m of Object.values(boatMeshes)) m.instanceMatrix.needsUpdate = true;
    if (halo.visible) placeHalo();
  }
  tick(0);

  // ── 點選：射線到各飛機與船的距離小於命中半徑 ──
  // 船的遠景放大倍率（與頂點著色器同一算式），點選半徑與標籤錨點跟著放大
  const farK = (it, cam) => (it.kind && cam ? Math.min(VESSELS.boat.far.max, Math.max(1, cam.position.distanceTo(it.pos) / VESSELS.boat.far.ref)) : 1);
  const nearest = (raycaster, items, radius) => {
    let best = null;
    let bd = Infinity;
    for (const it of items) {
      const r = radius * (it.scale ?? 1) * farK(it, raycaster.camera);
      if (raycaster.ray.distanceSqToPoint(it.pos) > r * r) continue;
      const d = raycaster.ray.origin.distanceToSquared(it.pos);
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    return best;
  };
  const airportNames = layouts.map((L) => tr(...(L.name ?? CITY.vessels?.names?.airport ?? ["", ""])));
  function planeContent(pl) {
    const ph = phaseText[pl.phase];
    return {
      title: tr(`粉彩航空 PA0${pl.i + 1}`, `Pastel Air PA0${pl.i + 1}`),
      lines: [{ label: tr("狀態", "Status"), value: EN ? ph[1] : ph[0] }, { label: tr("機場", "Airport"), value: airportNames[pl.ap] }],
      note: tr("黏土風示意動畫，不是實際班機", "A clay-toy animation, not a real flight"),
    };
  }
  function boatContent(b) {
    const name = tr(b.name[0], b.name[1]);
    const status = b.r.loop ? tr("沿岸巡航中", "Cruising along the coast") : tr("往返航行中", "Shuttling back and forth");
    return { title: name, lines: [{ label: tr("港口", "Port"), value: tr(b.r.port, b.r.portEn) }, { label: tr("狀態", "Status"), value: status }], note: tr("黏土風示意動畫，不是實際船班", "A clay-toy animation, not a real sailing") };
  }
  function pick(raycaster) {
    const pl = nearest(raycaster, planes, P.hit);
    const b = nearest(raycaster, boats, VESSELS.boat.hit);
    const hitPlane = pl && (!b || raycaster.ray.origin.distanceToSquared(pl.pos) <= raycaster.ray.origin.distanceToSquared(b.pos));
    if (hitPlane) return { kind: "vessel", key: `plane:${pl.i}`, content: () => planeContent(pl), anchor: (out) => out.set(pl.pos.x, pl.pos.y + 1.6 * P.scale, pl.pos.z) };
    if (b) return { kind: "vessel", key: `boat:${b.id}`, content: () => boatContent(b), anchor: (out) => out.set(b.pos.x, b.pos.y + 1.7 * b.scale * farK(b, raycaster.camera), b.pos.z) };
    return null;
  }

  const api = {
    group,
    layout,
    layouts,
    path,
    paths,
    routes,
    planes,
    boats,
    meshes: [...airportMeshes, planeMesh, ...shadowMeshes, ...Object.values(boatMeshes), halo],
    counts: { planes: planes.length, boats: boats.length, kinds: Object.keys(boatMeshes).length },
    tick,
    pick,
    setNight(night) {
      uniforms.uNight.value = night;
      halo.visible = night > 0.03;
      if (halo.visible) placeHalo();
    },
    // 驗算用：每艘船與每架飛機目前的世界座標
    positions() {
      return { boats: boats.map((b) => ({ id: b.id, kind: b.kind, route: b.route, x: Number(b.pos.x.toFixed(2)), z: Number(b.pos.z.toFixed(2)) })), planes: planes.map((p) => ({ i: p.i, phase: p.phase, x: Number(p.pos.x.toFixed(2)), y: Number(p.pos.y.toFixed(2)), z: Number(p.pos.z.toFixed(2)) })) };
    },
  };
  live.vessels = api;
  return api;
}

// 兩架以上時，找一個週期錯開量，使各架占用跑道的時間區間彼此至少隔 2 秒；找不到就用設定值
function pickStagger(path, count, fallback) {
  if (count < 2) return 0;
  const T = path.cycle;
  const spans = path.runway.map(([a, b]) => [a + VESSELS.plane.dwell, b + VESSELS.plane.dwell]);
  const clash = (off) => {
    for (const [a, b] of spans) {
      for (const [c, d] of spans) {
        for (const k of [-1, 0, 1]) {
          const c2 = c + off + k * T;
          const d2 = d + off + k * T;
          if (a - 2 < d2 && c2 < b + 2) return true;
        }
      }
    }
    return false;
  };
  for (let f = fallback; f < 1 - fallback + 1e-9; f += 0.01) if (!clash(f * T)) return f;
  for (let f = fallback; f > 0.05; f -= 0.01) if (!clash(f * T)) return f;
  return fallback;
}

// 串門子小島（visit-islands.js）重用同一批零件、共用材質與船、飛機造型
export { part, finish, box, ball, BOX, CYL, BALL, C, planeGeometry, vesselMaterial, KINDS };
