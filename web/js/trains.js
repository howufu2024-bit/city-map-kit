// 捷運紅線、橘線與環狀輕軌的可愛短列車：依官方班表推算（transit-core.js，經 transit-source.js）每班車的位置，
// 沿高架軌道（與 rail.js 相同的 CatmullRom 曲線）與軌道拱橋移動、到站停靠；首班前與末班後沒有車。
// 全部車廂一個 InstancedMesh（車頭與中間車廂兩種變體，線色由實例色決定；車頭有圓眼睛與腮紅，夜晚車窗發光）。
// 地圖外的路段（紅線 R23 至 RK1 在岡山外圍島上，場景沒有這段軌道）以官方站間距離延伸成虛擬路段，列車在那段時不顯示。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { RAIL, TRAINS } from "./config.js";
import { CITY } from "./city.js";
import { buildTimetable, taipeiClock, clockText, waitText } from "./transit-core.js";
import { createTransitSource } from "./transit-source.js";
import { tr as say, EN, TRANSIT_TXT } from "./i18n.js";
import { SP, SPECIES, ACC, HAT, HAT_OK, PIVOTS, buildAnimalGeometry, animalMaterial } from "./engine/animal-models.js";

const SAMPLE = 0.2;
// 車頂甲板頂面高度（車廂座標，底部 y = 0）；車頂乘客含帽子約再高 TRAINS.riders.scale × 1.25
const DECK_TOP = TRAINS.height * TRAINS.roof.top;
const TOP_H = DECK_TOP + Math.max(TRAINS.roof.railH, TRAINS.riders.scale * 1.25);
const WEEK = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];
const WEEK_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ── 路徑：把一條線的島上軌道段與拱橋依端點串起來，取樣成折線，每點記住高度怎麼算 ──
function buildPath(data, line) {
  const pieces = data.rail.filter((r) => r.line === line && r.coords.length >= 2).map((r) => ({ kind: "piece", r, a: r.coords[0], b: r.coords[r.coords.length - 1] }));
  const bridges = data.bridges.filter((b) => b.kind === "rail" && b.line === line).map((b) => ({ kind: "bridge", br: b, a: b.a, b: b.b }));
  const els = [...pieces, ...bridges];
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05;
  const linked = (el, end) => els.find((o) => o !== el && (near(o.a, end) || near(o.b, end)));
  // 起點：直線取沒有接續的一端；環狀任選
  let start = els.find((el) => !linked(el, el.a)) ? { el: els.find((el) => !linked(el, el.a)), from: "a" } : null;
  if (!start) {
    const e = els.find((el) => !linked(el, el.b));
    start = e ? { el: e, from: "b" } : { el: els[0], from: "a" };
  }
  const order = [];
  const used = new Set();
  let cur = start.el;
  let from = start.from;
  while (cur && !used.has(cur)) {
    used.add(cur);
    order.push({ el: cur, rev: from === "b" });
    const exit = from === "a" ? cur.b : cur.a;
    const nx = els.find((o) => !used.has(o) && (near(o.a, exit) || near(o.b, exit)));
    if (!nx) break;
    from = near(nx.a, exit) ? "a" : "b";
    cur = nx;
  }
  const loop = order.length === els.length && near(order[0].rev ? order[0].el.b : order[0].el.a, order.at(-1).rev ? order.at(-1).el.a : order.at(-1).el.b);
  const X = [];
  const Z = [];
  const A = [];
  const B = [];
  const T = [];
  const RISE = [];
  const push = (x, z, a, b, t, rise) => {
    const n = X.length;
    if (n && Math.hypot(X[n - 1] - x, Z[n - 1] - z) < 1e-4) return;
    X.push(x);
    Z.push(z);
    A.push(a);
    B.push(b);
    T.push(t);
    RISE.push(rise);
  };
  for (const { el, rev } of order) {
    if (el.kind === "piece") {
      const curve = new THREE.CatmullRomCurve3(el.r.coords.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, "centripetal");
      const len = curve.getLength();
      const n = Math.max(2, Math.ceil(len / SAMPLE));
      for (let i = 0; i <= n; i++) {
        const p = curve.getPointAt(rev ? 1 - i / n : i / n);
        push(p.x, p.z, el.r.isl, el.r.isl, 0, -1);
      }
    } else {
      const b = el.br;
      const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      const n = Math.max(2, Math.ceil(len / SAMPLE));
      const rise = Math.min(0.9, 0.18 + len * 0.06);
      for (let i = 0; i <= n; i++) {
        const t = rev ? 1 - i / n : i / n;
        push(b.a[0] + (b.b[0] - b.a[0]) * t, b.a[1] + (b.b[1] - b.a[1]) * t, b.ia, b.ib, t, rise);
      }
    }
  }
  if (loop) push(X[0], Z[0], A[0], B[0], T[0], RISE[0]);
  const S = [0];
  for (let i = 1; i < X.length; i++) S.push(S[i - 1] + Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]));
  return { X, Z, A, B, T, RISE, S, L: S[S.length - 1], loop, complete: used.size === els.length };
}

// 點投影到路徑：回傳沿線距離
function project(path, x, z) {
  let best = Infinity;
  let bs = 0;
  for (let i = 1; i < path.X.length; i++) {
    const ax = path.X[i - 1];
    const az = path.Z[i - 1];
    const dx = path.X[i] - ax;
    const dz = path.Z[i] - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2));
    const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
    if (d < best) {
      best = d;
      bs = path.S[i - 1] + Math.sqrt(l2) * t;
    }
  }
  return bs;
}

// ── 車廂幾何：長 carLen（沿 +z，車頭在 +z）、寬 width、高 height，底部 y = 0 ──
// aPart：0 = 線色（實例色）、1 = 固定色、2 = 車窗（夜晚發光）；aVar：0 = 車頭、1 = 中間車廂
function carGeometry() {
  const { carLen: L, width: W, height: H } = TRAINS;
  const parts = [];
  const add = (geo, t, part, color, variant = -1) => {
    const g = geo.clone();
    g.deleteAttribute("uv");
    if (!g.index) g.setIndex([...Array(g.getAttribute("position").count).keys()]);
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(t.x ?? 0, t.y ?? 0, t.z ?? 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0)), new THREE.Vector3(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1)));
    const n = g.getAttribute("position").count;
    const c = new THREE.Color(color);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setAttribute("aPart", new THREE.BufferAttribute(new Float32Array(n).fill(part), 1));
    g.setAttribute("aVar", new THREE.BufferAttribute(new Float32Array(n).fill(variant), 1));
    parts.push(g);
  };
  const capsule = new THREE.CapsuleGeometry(0.5, 1, 6, 16).rotateX(Math.PI / 2);
  const box = new THREE.BoxGeometry(1, 1, 1);
  const ball = new THREE.SphereGeometry(1, 10, 8);
  add(capsule, { y: H / 2, sx: W, sy: H, sz: L / 2 }, 0, 0xffffff);
  // 車頂觀光層：甲板、座墊、欄杆（頂面高度 DECK_TOP 與乘客站位共用）
  const R = TRAINS.roof;
  add(box, { y: DECK_TOP - 0.03, sx: W * R.deckW, sy: 0.06, sz: L * R.deckL }, 1, R.deckColor);
  const cyl = new THREE.CylinderGeometry(1, 1, 1, 14);
  for (const z of R.seatZ) add(cyl, { y: DECK_TOP + R.cushionH / 2, z: z * L, sx: R.cushionR, sy: R.cushionH, sz: R.cushionR }, 1, R.cushion);
  const rx = W * R.railX;
  const postZ = [-0.34, -0.115, 0.115, 0.34].map((k) => k * L);
  for (const s of [1, -1]) {
    for (const z of postZ) add(box, { x: s * rx, y: DECK_TOP + R.railH / 2, z, sx: 0.028, sy: R.railH, sz: 0.028 }, 0, 0xffffff);
    add(box, { x: s * rx, y: DECK_TOP + R.railH, sx: 0.022, sy: 0.022, sz: L * 0.7 }, 0, 0xffffff);
    add(box, { x: s * rx, y: DECK_TOP + R.railH * 0.5, sx: 0.016, sy: 0.016, sz: L * 0.7 }, 1, 0xfffaf3);
    add(box, { y: DECK_TOP + R.railH, z: s * L * 0.34, sx: rx * 2, sy: 0.022, sz: 0.022 }, 0, 0xffffff);
  }
  add(box, { y: H * 0.07, sx: W * 0.74, sy: H * 0.14, sz: L * 0.8 }, 1, 0x8d8a96);
  for (const s of [1, -1]) {
    add(box, { x: s * W * 0.492, y: H * 0.6, sx: 0.012, sy: H * 0.24, sz: L * 0.5 }, 2, 0xcfe9f4);
    add(box, { x: s * W * 0.493, y: H * 0.6, z: 0, sx: 0.014, sy: H * 0.26, sz: 0.012 }, 0, 0xffffff);
  }
  // 車頭：擋風玻璃、圓眼睛（白色反光）、腮紅、微笑
  const fz = (dx, dy) => L / 4 + (L / 4) * Math.sqrt(Math.max(0, 1 - (dx / (W / 2)) ** 2 - (dy / (H / 2)) ** 2));
  add(box, { y: H * 0.72, z: fz(0, H * 0.22) - 0.004, rx: -0.55, sx: W * 0.56, sy: H * 0.2, sz: 0.012 }, 2, 0xcfe9f4, 0);
  for (const s of [1, -1]) {
    const ex = s * W * 0.2;
    const ey = H * 0.42;
    add(ball, { x: ex, y: ey, z: fz(ex, ey - H / 2), sx: W * 0.1, sy: W * 0.1, sz: W * 0.06 }, 1, 0x2f2624, 0);
    add(ball, { x: ex + W * 0.03, y: ey + W * 0.035, z: fz(ex, ey - H / 2) + W * 0.05, sx: W * 0.035, sy: W * 0.035, sz: W * 0.02 }, 1, 0xffffff, 0);
    const bx = s * W * 0.34;
    const by = H * 0.3;
    add(ball, { x: bx, y: by, z: fz(bx, by - H / 2) - 0.004, sx: W * 0.08, sy: W * 0.05, sz: W * 0.03 }, 1, 0xff9db0, 0);
  }
  add(new THREE.TorusGeometry(W * 0.07, W * 0.016, 5, 10, Math.PI), { y: H * 0.3, z: fz(0, -H * 0.2) + 0.004, rz: Math.PI }, 1, 0x6b4a40, 0);
  return mergeGeometries(parts, false);
}

function carMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(1.04), roughness: 0.5, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aPart;\nattribute float aVar;\nattribute float aVarI;\nvarying float vGlow;")
      .replace("#include <begin_vertex>", "vec3 transformed = (aVar > -0.5 && abs(aVar - aVarI) > 0.5) ? vec3(0.0) : vec3(position);")
      .replace("#include <color_vertex>", "vColor = aPart < 0.5 ? instanceColor.rgb : color.rgb;\nvGlow = step(1.5, aPart);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;\nuniform float uGlow;\nvarying float vGlow;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.86, 0.55) * vGlow * uNight * uGlow + vColor * 0.06;");
  };
  m.customProgramCacheKey = () => "train-car";
  return m;
}

// 車頂乘客的幾何：沿用 animal-models.js 的合併動物幾何，依物種拆開，每種物種一個幾何（共用頂點緩衝，各自的索引只含
// 共用零件與該物種的三角形，以及相機、遮陽帽配件；其餘物種、珍奶、冰淇淋、雨傘、背包不進索引）
function riderGeometries(speciesList) {
  const base = buildAnimalGeometry(TRAINS.riders.detail);
  const aPart = base.getAttribute("aPart");
  const src = base.index.array;
  const out = new Map();
  for (const sp of speciesList) {
    const keep = [];
    for (let i = 0; i < src.length; i += 3) {
      const v = src[i];
      if (!(aPart.getY(v) & (1 << sp))) continue;
      const acc = aPart.getZ(v);
      if (acc >= 0 && acc !== ACC.camera && acc !== 8 + HAT.sunhat) continue;
      keep.push(src[i], src[i + 1], src[i + 2]);
    }
    const g = new THREE.BufferGeometry();
    for (const name of Object.keys(base.attributes)) g.setAttribute(name, base.getAttribute(name));
    g.setIndex(keep);
    out.set(sp, g);
  }
  return out;
}

const hash = (str) => {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
};

export function buildTrains({ scene, data, float }) {
  const scene0 = data.scene;
  const tt = buildTimetable(data.schedule);
  const source = createTransitSource(tt, TRAINS);
  const sch = data.schedule.lines;
  const segOrder = { R: sch.R.segments.order_down, O: sch.O.segments.order_up, C: sch.C.segments.order_cw };
  const segDist = { R: sch.R.segments.dist_m, O: sch.O.segments.dist_m, C: sch.C.segments.dist_m };

  // 每條線：路徑、各站沿線距離（缺的站依官方站間距離往外延伸）
  const lines = {};
  for (const id of ["R", "O", "C"]) {
    const path = buildPath(scene0, id);
    const st = new Map();
    for (const s of scene0.stations) if (s.line === id) st.set(s.ref, project(path, s.pos[0], s.pos[1]));
    const order = segOrder[id];
    const dist = segDist[id];
    // 缺的站（地圖外路段）：依 order 方向在路徑上的增減，用官方站間距離（公尺 ÷ 100）往外延伸
    let k = 0;
    while (k < order.length - 1 && !(st.has(order[k]) && st.has(order[k + 1]))) k++;
    const inc = Math.sign(st.get(order[k + 1]) - st.get(order[k])) || 1;
    for (let i = 1; i < order.length; i++) if (!st.has(order[i]) && st.has(order[i - 1])) st.set(order[i], st.get(order[i - 1]) + (inc * dist[i - 1]) / 100);
    for (let i = order.length - 2; i >= 0; i--) if (!st.has(order[i]) && st.has(order[i + 1])) st.set(order[i], st.get(order[i + 1]) - (inc * dist[i]) / 100);
    lines[id] = { path, st };
  }

  // 每個行駛方向：沿 dir.order 的各站沿線距離（環狀依行駛方向展開成單調數列）
  for (const id of ["R", "O", "C"]) {
    const { path, st } = lines[id];
    lines[id].dirs = {};
    for (const dir of tt.lines[id].dirs) {
      const n = dir.arrive.length;
      const S = [];
      for (let k = 0; k < n; k++) S.push(st.get(dir.order[k % dir.order.length]));
      let sign = Math.sign(S[n - 1] - S[0]) || 1;
      if (dir.loop) {
        // 環狀：看第一段往哪邊走比較短
        const d = S[1] - S[0];
        const L = path.L;
        sign = Math.abs(d) < L / 2 ? Math.sign(d) : -Math.sign(d);
        for (let k = 1; k < n; k++) {
          let v = S[k];
          while (sign > 0 ? v <= S[k - 1] : v >= S[k - 1]) v += sign * L;
          S[k] = v;
        }
      }
      lines[id].dirs[dir.id] = { S, sign };
    }
  }

  // ── 高度：島上軌道頂、拱橋橋面（兩端與島上軌道頂接齊），加浮島高度 ──
  let railScale = 1;
  function heightAt(path, i) {
    const top = RAIL.y + RAIL.radius * railScale;
    if (path.RISE[i] < 0) return top + float.Y[path.A[i]];
    const t = path.T[i];
    const k = Math.sin(Math.PI * t);
    const base = RAIL.y - RAIL.radius + RAIL.bridge.thick / 2;
    return base + k * path.RISE[i] + (top - base) * (1 - k) + float.Y[path.A[i]] + (float.Y[path.B[i]] - float.Y[path.A[i]]) * t;
  }
  // 沿線距離 s 的位置（超出直線兩端回傳 false）
  function pointAt(line, s, out) {
    const p = line.path;
    if (p.loop) s = ((s % p.L) + p.L) % p.L;
    else if (s < 0 || s > p.L) return false;
    let lo = 0;
    let hi = p.S.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (p.S[m] <= s) lo = m;
      else hi = m;
    }
    const seg = p.S[hi] - p.S[lo] || 1e-9;
    const k = (s - p.S[lo]) / seg;
    out.set(p.X[lo] + (p.X[hi] - p.X[lo]) * k, heightAt(p, lo) + (heightAt(p, hi) - heightAt(p, lo)) * k, p.Z[lo] + (p.Z[hi] - p.Z[lo]) * k);
    return true;
  }

  // ── InstancedMesh ──
  const uniforms = { uNight: { value: 0 }, uGlow: { value: TRAINS.windowGlow } };
  const geo = carGeometry();
  const cap = 260;
  const mesh = new THREE.InstancedMesh(geo, carMaterial(uniforms), cap);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const varI = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aVarI", varI);
  mesh.setColorAt(0, new THREE.Color(0xffffff));
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  mesh.name = "trains";
  scene.add(mesh);
  const lineColor = Object.fromEntries(Object.entries(RAIL.colors).map(([k, v]) => [k, new THREE.Color(v)]));

  // ── 車頂乘客：動物造型的 InstancedMesh（1 個 draw call）；點選用的隱形盒子涵蓋車廂與乘客 ──
  const RD = TRAINS.riders;
  const riderCap = cap * 2;
  const riderUniforms = { uNight: { value: 0 }, uPivot: { value: PIVOTS.map((p) => new THREE.Vector3(...p)) } };
  const riderMat = animalMaterial(riderUniforms);
  const usedSp = [...new Set(Object.values(RD.species).flat().map((k) => SP[k]))];
  const rGeos = riderGeometries(usedSp);
  const riderGroup = new THREE.Group();
  riderGroup.name = "train-riders";
  scene.add(riderGroup);
  // 每種物種一個 InstancedMesh（各自的實例屬性）；place() 依物種分堆填入
  const bucket = new Map();
  for (const sp of usedSp) {
    const geo = rGeos.get(sp);
    const mesh = new THREE.InstancedMesh(geo, riderMat, riderCap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col2 = new Float32Array(riderCap * 3);
    const col3 = new Float32Array(riderCap * 3);
    const kind = new Float32Array(riderCap * 2);
    const anim = new Float32Array(riderCap * 4);
    const attrs = [
      geo.setAttribute("aColor2", new THREE.InstancedBufferAttribute(col2, 3).setUsage(THREE.DynamicDrawUsage)).getAttribute("aColor2"),
      geo.setAttribute("aColor3", new THREE.InstancedBufferAttribute(col3, 3).setUsage(THREE.DynamicDrawUsage)).getAttribute("aColor3"),
      geo.setAttribute("aKind", new THREE.InstancedBufferAttribute(kind, 2).setUsage(THREE.DynamicDrawUsage)).getAttribute("aKind"),
      geo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(anim, 4).setUsage(THREE.DynamicDrawUsage)).getAttribute("aAnim"),
    ];
    mesh.setColorAt(0, new THREE.Color(0xffffff));
    mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.name = `train-riders-${SPECIES[sp].key}`;
    riderGroup.add(mesh);
    bucket.set(sp, { mesh, col2, col3, kind, anim, attrs, n: 0 });
  }
  const pickBox = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial(), cap);
  pickBox.count = 0;
  const speciesIdx = Object.fromEntries(Object.entries(RD.species).map(([k, list]) => [k, list.map((key) => SP[key])]));
  const rc = new THREE.Color();
  const rq = new THREE.Quaternion();
  const re = new THREE.Euler(0, 0, 0, "YXZ");
  const rpos = new THREE.Vector3();
  const rsc = new THREE.Vector3(RD.scale, RD.scale, RD.scale);
  const rm = new THREE.Matrix4();
  const bsc = new THREE.Vector3();

  // ── 時間：即時用台北現在時間；非即時以場景時刻起算、跟著真實秒數往前走（平日班表） ──
  let live = true;
  let base = 0;
  let t0 = 0;
  function clock() {
    if (live) return taipeiClock(new Date());
    const sec = base + (performance.now() - t0) / 1000;
    return { sec: ((sec % 86400) + 86400) % 86400, dow: TRAINS.sceneDow };
  }

  const ease = (k) => k - Math.sin(2 * Math.PI * k) / (2 * Math.PI);
  const m4 = new THREE.Matrix4();
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const upv = new THREE.Vector3();
  const right = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  const sc = new THREE.Vector3();
  let cars = [];
  let trains = [];
  let lastStep = -Infinity;
  let lastClock = clock();

  function trainS(tr) {
    const d = lines[tr.line].dirs[tr.dir];
    const a = d.S[tr.fromIndex];
    const b = d.S[tr.toIndex];
    return tr.state === "run" ? a + (b - a) * ease(tr.k) : a;
  }

  let still = false;
  // 車廂位置與方向（前後轉向架兩點的中點與連線），結果在 pc、fwd；超出直線兩端回傳 false
  function carPose(line, sj, sign, bogie) {
    if (!pointAt(line, sj, pc)) return false;
    const okF = pointAt(line, sj + sign * bogie, p1);
    const okB = pointAt(line, sj - sign * bogie, p0);
    if (!okF) p1.copy(pc);
    if (!okB) p0.copy(pc);
    fwd.subVectors(p1, p0);
    if (fwd.lengthSq() < 1e-10) return false;
    fwd.normalize();
    if (okF && okB) {
      pc.x = (p0.x + p1.x) / 2;
      pc.z = (p0.z + p1.z) / 2;
      pc.y = Math.max(pc.y, (p0.y + p1.y) / 2);
    }
    return true;
  }
  function scan(lineId, scale, step) {
    const line = lines[lineId];
    const sign = 1;
    const count = TRAINS.cars[lineId];
    const pitch = (TRAINS.carLen + TRAINS.gap) * scale;
    const bogie = TRAINS.carLen * TRAINS.bogie * scale;
    const L = line.path.L;
    let maxOverlap = 0;
    let maxOut = 0;
    const track = [];
    const tp = new THREE.Vector3();
    for (let sN = 6; sN < L - 6; sN += step) {
      prev.ok = false;
      for (let j = 0; j < count; j++) {
        const sj0 = sN - j * pitch;
        let ok = false;
        for (let extra = 0, k = 0; k < 16; k++, extra += 0.05 * scale) {
          ok = carPose(line, sj0 - extra, sign, bogie);
          if (!ok || j === 0 || footOverlap(prev, pc, fwd, scale) <= TRAINS.overlapTol * scale) break;
        }
        if (!ok) continue;
        if (j > 0) maxOverlap = Math.max(maxOverlap, footOverlap(prev, pc, fwd, scale));
        // 四角離軌道中心線：對路徑取樣找最近點
        const hl = (TRAINS.carLen / 2) * scale;
        const hw = (TRAINS.width / 2) * scale;
        const fl = Math.hypot(fwd.x, fwd.z) || 1;
        const fx = fwd.x / fl;
        const fz = fwd.z / fl;
        for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const cx = pc.x + fx * hl * a - fz * hw * b;
          const cz = pc.z + fz * hl * a + fx * hw * b;
          let best = Infinity;
          const lo = Math.max(0, line.path.S.findIndex((v) => v >= sj0 - 2));
          for (let i = lo; i < line.path.X.length && line.path.S[i] <= sj0 + 2; i++) best = Math.min(best, Math.hypot(line.path.X[i] - cx, line.path.Z[i] - cz));
          if (best < Infinity) maxOut = Math.max(maxOut, best);
        }
        prev.x = pc.x;
        prev.z = pc.z;
        prev.fx = fwd.x;
        prev.fz = fwd.z;
      }
    }
    return { maxOverlap, maxOut };
  }
  // 兩個車廂足跡（水平面矩形，車長 × 車寬）的穿插深度（分離軸法，沒穿插為 0）
  const prev = { x: 0, z: 0, fx: 0, fz: 1, ok: false };
  function footOverlap(a, c, f, scale) {
    const hl = (TRAINS.carLen / 2) * scale;
    const hw = (TRAINS.width / 2) * scale;
    const fl = Math.hypot(f.x, f.z) || 1;
    const bx = f.x / fl;
    const bz = f.z / fl;
    const al = Math.hypot(a.fx, a.fz) || 1;
    const ax = a.fx / al;
    const az = a.fz / al;
    const dx = c.x - a.x;
    const dz = c.z - a.z;
    let depth = Infinity;
    for (const [ux, uz] of [[ax, az], [-az, ax], [bx, bz], [-bz, bx]]) {
      const ra = hl * Math.abs(ax * ux + az * uz) + hw * Math.abs(-az * ux + ax * uz);
      const rb = hl * Math.abs(bx * ux + bz * uz) + hw * Math.abs(-bz * ux + bx * uz);
      depth = Math.min(depth, ra + rb - Math.abs(dx * ux + dz * uz));
    }
    return Math.max(0, depth);
  }

  function place() {
    const scale = railScale > 1 ? Math.min(TRAINS.scaleMax, railScale) : 1;
    const pitch = (TRAINS.carLen + TRAINS.gap) * scale;
    // 車廂前後轉向架：位置取兩點中點、方向取兩點連線，彎道與拱橋上車廂銜接不裂開
    const bogie = TRAINS.carLen * TRAINS.bogie * scale;
    const now = still ? 0 : (performance.now() / 1000) % 1000;
    let n = 0;
    for (const b of bucket.values()) b.n = 0;
    cars = [];
    for (const tr of trains) {
      prev.ok = false;
      const line = lines[tr.line];
      const d = line.dirs[tr.dir];
      const s = trainS(tr);
      tr.s = s;
      const count = TRAINS.cars[tr.line];
      // 乘客隱藏（遠景）時不算乘客矩陣與屬性；下一次 update 拉近後重算
      const per = riderGroup.visible ? Math.min(RD.perCar[tr.line] ?? 0, TRAINS.roof.seatZ.length) : 0;
      for (let j = 0; j < count && n < cap; j++) {
        // 相鄰車廂足跡（矩形）穿插超過 overlapTol 時，把這節往後多退一點，急彎處車廂不互相穿插
        const sj0 = s + d.sign * ((count - 1) / 2 - j) * pitch;
        let ok = false;
        for (let extra = 0, k = 0; k < 16; k++, extra += 0.05 * scale) {
          ok = carPose(line, sj0 - d.sign * extra, d.sign, bogie);
          if (!ok || j === 0 || footOverlap(prev, pc, fwd, scale) <= TRAINS.overlapTol * scale) break;
        }
        if (!ok) continue;
        prev.x = pc.x;
        prev.z = pc.z;
        prev.fx = fwd.x;
        prev.fz = fwd.z;
        prev.ok = true;
        const tail = j === count - 1;
        if (tail) fwd.negate();
        right.crossVectors(Y, fwd).normalize();
        upv.crossVectors(fwd, right).normalize();
        m4.makeBasis(right, upv, fwd);
        m4.scale(sc.setScalar(scale));
        m4.setPosition(pc);
        mesh.setMatrixAt(n, m4);
        mesh.setColorAt(n, lineColor[tr.line]);
        varI.array[n] = j === 0 || tail ? 0 : 1;
        // 點選盒子：車廂加車頂乘客
        rm.copy(m4).scale(bsc.set(TRAINS.width, TOP_H, TRAINS.carLen));
        pickBox.setMatrixAt(n, rm);
        // 車頂乘客：位置在車廂座標（含車廂放大），面向行進方向或側面
        for (let q = 0; q < per; q++) {
          const h0 = hash(`${tr.key}:${j}:${q}`);
          const h1 = hash(`${tr.key}:${j}:${q}:b`);
          const h2 = hash(`${tr.key}:${j}:${q}:c`);
          const h3 = hash(`${tr.key}:${j}:${q}:d`);
          const list = speciesIdx[tr.line];
          const sp = list[Math.floor(h0 * list.length) % list.length];
          const bk = bucket.get(sp);
          const nr = bk.n;
          if (nr >= riderCap) continue;
          const clothes = RD.clothes[tr.line];
          const side = (j + q) % 2 ? 1 : -1;
          const yaw = q === 0 ? (tail ? Math.PI : 0) : (side * Math.PI) / 2;
          const wob = still ? 0 : Math.sin(now * RD.swaySpeed + h1 * 6.283);
          re.set(wob * RD.sway * 0.4, yaw, wob * RD.sway);
          rq.setFromEuler(re);
          rpos.set(0, DECK_TOP + TRAINS.roof.cushionH - 0.02, TRAINS.roof.seatZ[q] * TRAINS.carLen);
          rm.compose(rpos, rq, rsc).premultiply(m4);
          bk.mesh.setMatrixAt(nr, rm);
          bk.mesh.setColorAt(nr, rc.set(SPECIES[sp].main));
          rc.set(SPECIES[sp].second).toArray(bk.col2, nr * 3);
          rc.set(clothes[Math.floor(h2 * clothes.length) % clothes.length]).toArray(bk.col3, nr * 3);
          bk.kind[nr * 2] = sp;
          bk.kind[nr * 2 + 1] = (h3 < RD.camera ? ACC.camera : ACC.none) + 8 * ((HAT_OK >> sp) & 1 && h1 < RD.hat ? HAT.sunhat : HAT.none);
          const wv = still || h0 > RD.wave ? 0 : Math.min(1, Math.max(0, 1.6 * Math.sin(now * 0.9 + h2 * 6.283) + 0.3));
          bk.anim[nr * 4] = 0;
          bk.anim[nr * 4 + 1] = 0;
          bk.anim[nr * 4 + 2] = wv;
          bk.anim[nr * 4 + 3] = now + h1 * 10;
          bk.n++;
        }
        cars.push(tr);
        n++;
      }
    }
    mesh.count = n;
    pickBox.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor.needsUpdate = true;
    varI.needsUpdate = true;
    pickBox.instanceMatrix.needsUpdate = true;
    if (riderGroup.visible) for (const b of bucket.values()) {
      b.mesh.count = b.n;
      b.mesh.instanceMatrix.needsUpdate = true;
      b.mesh.instanceColor.needsUpdate = true;
      for (const at of b.attrs) at.needsUpdate = true;
    }
    // raycast 會先用 boundingSphere 篩選；車廂位置每次更新都變，需重算，否則點不到列車
    mesh.computeBoundingSphere();
    pickBox.computeBoundingSphere();
  }

  // still：reduced-motion，每 stillStep 秒才重算一次位置（跳位，不連續移動）
  function update(isStill) {
    still = isStill;
    const now = performance.now() / 1000;
    if (still && now - lastStep < TRAINS.stillStep) return false;
    lastStep = now;
    lastClock = clock();
    trains = source.getTrains(lastClock);
    place();
    return true;
  }

  // ── 車站：同名站合併（美麗島紅橘兩線）；點選用的隱形圓柱 ──
  const byName = new Map();
  for (const s of scene0.stations) {
    const e = byName.get(s.name);
    if (e) {
      e.refs.push(s.ref);
      e.lines.push(s.line);
      e.pos = [(e.pos[0] + s.pos[0]) / 2, (e.pos[1] + s.pos[1]) / 2];
    } else byName.set(s.name, { name: s.name, refs: [s.ref], lines: [s.line], pos: s.pos.slice(), isl: s.isl });
  }
  const stations = [...byName.values()];
  const proxy = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 10), new THREE.MeshBasicMaterial(), stations.length);
  function updateProxy() {
    const s = Math.max(1, railScale);
    stations.forEach((st, i) => {
      m4.makeScale(RAIL.platform.radius * 1.6 * s, 1.6 * s, RAIL.platform.radius * 1.6 * s).setPosition(st.pos[0], RAIL.y + float.Y[st.isl], st.pos[1]);
      proxy.setMatrixAt(i, m4);
    });
    proxy.instanceMatrix.needsUpdate = true;
    proxy.computeBoundingSphere();
  }

  const officialName = (ref) => {
    for (const l of Object.values(tt.lines)) if (l.names[ref]) return l.names[ref];
    return ref;
  };
  const lineShort = EN ? { R: "Red Line", O: "Orange Line", C: "Light Rail" } : { R: "紅線", O: "橘線", C: "輕軌" };
  // 英文版：站名用 scene.json 的英文站名（依中文名或站碼對照）；環狀輕軌沒有終點站，用順行、逆行
  const enByName = new Map(scene0.stations.map((s) => [s.name, s.en]));
  const enByRef = new Map(scene0.stations.map((s) => [s.ref, s.en]));
  // 場景沒有英文名的站（基準城市有三站，岡山高醫為 OSM name:en；表在 CITY.transit.station_en_fallback，與 modules/travel.js 的 stationEn 補充一致）：同時補到站碼與官方中文站名的對照
  for (const [ref, en] of Object.entries(CITY.transit?.station_en_fallback ?? {})) {
    if (!enByRef.get(ref)) enByRef.set(ref, en);
    for (const l of Object.values(tt.lines)) if (l.names[ref] && !enByName.get(l.names[ref])) enByName.set(l.names[ref], en);
  }
  const stName = (name, ref) => (EN ? enByRef.get(ref) || enByName.get(name) || name : name);
  // 即時資料的輕軌沒有方向（toward、label 皆空）：只寫「下一班」
  const dirText = (toward, dir, label) => (toward ? say(`往${toward}`, `to ${stName(toward)}`) : !dir && !label ? TRANSIT_TXT.next : EN ? (dir === "cw" ? "clockwise" : "counterclockwise") : label);
  // 環狀輕軌站內的方向：該方向的下一站加順行、逆行（例：往凱旋瑞田（順行））。即時資料與班表同一寫法
  const loopDirText = (dir, ref) => {
    const order = tt.lines.C.dirs.find((d) => d.id === dir)?.order;
    const i = order ? order.indexOf(ref) : -1;
    if (i < 0) return "";
    const next = order[(i + 1) % order.length];
    const nm = stName(officialName(next), next);
    return say(`往${nm}（${dir === "cw" ? "順行" : "逆行"}）`, `to ${nm} (${dir === "cw" ? "clockwise" : "counterclockwise"})`);
  };
  // 站內每列的左側文字：輕軌有方向寫「往下一站（順行）」；沒有方向（資料無法判定）中文「輕軌 下一班」、英文「Light Rail: next train」
  const rowLabel = (a, ref) => {
    const loop = a.line === "C" && !a.toward && a.dir ? loopDirText(a.dir, ref) : "";
    if (loop) return `${lineShort[a.line]} ${loop}`;
    const d = dirText(a.toward, a.dir, a.label);
    return EN && d === TRANSIT_TXT.next ? `${lineShort[a.line]}: ${d}` : `${lineShort[a.line]} ${d}`;
  };
  const waitSay = (a) => {
    if (!EN) return waitText(a);
    if (a.dwelling) return "at platform";
    const m = Math.max(1, Math.ceil(a.wait / 60));
    return m > 60 ? `at ${clockText(a.at)}` : `in ${m} min`;
  };
  function clockNote(c) {
    if (EN) return live ? `Taipei time ${WEEK_EN[c.dow]} ${clockText(c.sec)}` : `Weekday timetable, scene time ${clockText(c.sec)}`;
    return live ? `台北時間 ${WEEK[c.dow]} ${clockText(c.sec)}` : `平日班表・場景時間 ${clockText(c.sec)}`;
  }
  function stationContent(st) {
    const c = clock();
    const rows = [];
    // 即時資料只在「台北現在」模式採用；模擬時刻一律用班表。同站多條線時（美麗島）各線分別判斷，有即時有班表時在班表那幾列加註
    const flags = st.refs.map((ref) => source.isLive(ref, live));
    const mixed = flags.some(Boolean) && !flags.every(Boolean);
    st.refs.forEach((ref, i) => {
      for (const a of source.getArrivals(ref, c, live)) {
        rows.push({ label: rowLabel(a, ref), value: waitSay(a) + (mixed && !flags[i] ? TRANSIT_TXT.scheduleTag : "") });
      }
    });
    const name = officialName(st.refs[0]);
    const note = flags.every(Boolean) ? TRANSIT_TXT.live : mixed ? TRANSIT_TXT.mixed : TRANSIT_TXT.schedule;
    return { title: EN ? `${stName(name, st.refs[0])} Station` : `${name}站`, lines: rows.length ? rows : [say("今日已無班次", "No more trains today")], note: `${note}・${clockNote(c)}`, live: flags.some(Boolean) };
  }
  function trainContent(tr) {
    const names = tt.lines[tr.line].names;
    const where = dirText(tr.toward, tr.dir, tr.dirLabel);
    const nm = (ref) => stName(names[ref] ?? ref, ref);
    const now = tr.state === "dwell" ? say(`停靠 ${nm(tr.from)}`, `Stopped at ${nm(tr.from)}`) : say(`下一站 ${nm(tr.next)}`, `Next stop: ${nm(tr.next)}`);
    return { title: `${lineShort[tr.line]}・${where}`, lines: [now], note: `${TRANSIT_TXT.positions}・${clockNote(lastClock)}` };
  }
  function trainAnchor(key, out) {
    const tr = trains.find((t) => t.key === key);
    if (!tr) return null;
    if (!pointAt(lines[tr.line], tr.s, out)) return null;
    out.y += TOP_H * Math.max(1, Math.min(TRAINS.scaleMax, railScale)) + 0.15;
    return out;
  }
  function stationAnchor(st, out) {
    return out.set(st.pos[0], RAIL.y + RAIL.platform.height + TOP_H * 0.8 + float.Y[st.isl], st.pos[1]);
  }

  // 點選：先列車、再車站；回傳 {kind, content, anchor, key}，車站另帶 depth
  function pick(raycaster) {
    if (pickBox.count) {
      const hit = raycaster.intersectObject(pickBox, false)[0];
      if (hit && hit.instanceId !== undefined && cars[hit.instanceId]) {
        const tr = cars[hit.instanceId];
        const key = tr.key;
        return { kind: "train", key: `train:${key}`, content: () => trainContent(trains.find((t) => t.key === key) ?? tr), anchor: (out) => trainAnchor(key, out) };
      }
    }
    updateProxy();
    const hit = raycaster.intersectObject(proxy, false)[0];
    if (hit && hit.instanceId !== undefined) {
      // depth：射線穿過月台的深淺，量到月台頂面中心、以月台直徑為 1（0 為正中心，0.5 約為月台邊緣；選取柱比月台寬又高，用柱子本身會太寬鬆）。
      // main 用來和同一射線命中的景點比較（transit-core.js 的 yieldsToPoi）。列車不帶：選取盒與車身同大，停在景點上方時畫面上本來就是列車在前
      const st = stations[hit.instanceId];
      const s = Math.max(1, railScale);
      pickC.set(st.pos[0], RAIL.y + RAIL.radius * s + float.Y[st.isl], st.pos[1]);
      const out = stationPick(st);
      out.depth = raycaster.ray.distanceToPoint(pickC) / (2 * RAIL.platform.radius * s);
      return out;
    }
    return null;
  }
  const pickC = new THREE.Vector3();
  // 即時資料按需讀取（F40）：只有車站泡泡開著、且在「台北現在」模式時，才讀該站所屬系統（站號 C 開頭為輕軌，其餘為捷運；哈瑪星同站兩者都有）。
  // main.js 的 openTalk 呼叫 onOpen、closeTalk 呼叫 onClose；模擬時刻模式（live 為 false）不讀。泡泡內容每秒重算，資料回來後自然換成即時
  let openSt = null;
  const syncWatch = () => source.watch(openSt && live ? source.systemsOf(openSt.refs) : []);
  function stationPick(st) {
    return {
      kind: "station",
      key: `station:${st.name}`,
      content: () => stationContent(st),
      anchor: (out) => stationAnchor(st, out),
      onOpen: () => {
        openSt = st;
        syncWatch();
      },
      onClose: () => {
        if (openSt !== st) return;
        openSt = null;
        syncWatch();
      },
    };
  }

  return {
    mesh,
    // 除錯與驗收：逐節車廂足跡的穿插深度與四角離軌道中心線的最大距離（世界單位，縮放 1）
    // 驗收：所有列車與車站的說明文字（含英文模式）
    contents: (tr) => (tr ? trainContent(tr) : null),
    stationContents: () => stations.map((st) => stationContent(st)),
    scanCars(lineId, scale = 1, step = 0.1) {
      return scan(lineId, scale, step);
    },
    lines,
    stations,
    source,
    update,
    pick,
    stationPick,
    stationByName: (name) => stations.find((s) => s.name === name),
    get count() {
      return trains.length;
    },
    get visibleCars() {
      return mesh.count;
    },
    // mode：live 或分鐘數；切換時重新起算
    setMode(mode, minute) {
      live = mode === "live";
      syncWatch();
      base = minute * 60;
      t0 = performance.now();
      lastStep = -Infinity;
    },
    // reduced-motion 的節流重置：島下沉或恢復後，下一次 update 立刻重算位置，列車才不會停在舊高度
    refresh() {
      lastStep = -Infinity;
    },
    // 鏡頭距離改變時車廂跟著軌道加粗放大，位置重新擺
    setScale(s) {
      if (Math.abs(s - railScale) < 1e-3) return;
      railScale = s;
      place();
    },
    // 鏡頭太遠時車頂乘客小到看不見，整批不畫（省三角形）
    setDistance(dist) {
      const show = dist < RD.maxDist;
      if (show === riderGroup.visible) return;
      riderGroup.visible = show;
      // 隱藏期間沒有更新乘客位置：拉近時立刻重算，避免停在舊位置一幀
      if (show && trains.length) place();
    },
    setNight(night) {
      uniforms.uNight.value = night;
      riderUniforms.uNight.value = night;
    },
  };
}
