// 動物旅客的步行模擬（純函式，不依賴 Three.js；前端 animals.js 與 tools/geo/sample_walkers.mjs 共用）。
// 路網來自 data/geo/walknet.json（tools/geo/build_walknet.py）：道路、格點小徑、跨島道路拱橋。
// 旅客在景點之間走動：A* 尋路（小徑權重較高，優先走道路），到達景點停 2 至 4 秒，再挑下一個景點出發。
import { mulberry32 } from "./rand.js";

export const PATH_COST = 1.6;

// 格點小徑的相鄰方向（位元遮罩）：1 = (+1, 0)、2 = (0, +1)、4 = (+1, +1)、8 = (+1, -1)
const GRID_DIRS = [[1, 1, 0], [2, 0, 1], [4, 1, 1], [8, 1, -1]];

export function createNet(json) {
  const ne = json.nodes.length / 3;
  const n = ne + json.grids.reduce((k, g) => k + g.cells.length / 3, 0);
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const isl = new Int16Array(n);
  for (let i = 0; i < ne; i++) {
    x[i] = json.nodes[i * 3];
    z[i] = json.nodes[i * 3 + 1];
    isl[i] = json.nodes[i * 3 + 2];
  }
  // 格點：依序展開成節點，遮罩展開成小徑邊（-2）
  const edges = json.edges.slice();
  let next = ne;
  for (const g of json.grids) {
    const at = new Map();
    const base = next;
    for (let c = 0; c < g.cells.length; c += 3) {
      const id = next++;
      x[id] = Math.round(g.cells[c] * g.step * 100) / 100;
      z[id] = Math.round(g.cells[c + 1] * g.step * 100) / 100;
      isl[id] = g.isl;
      at.set(g.cells[c] * 100000 + g.cells[c + 1], id);
    }
    for (let c = 0, id = base; c < g.cells.length; c += 3, id++) {
      const mask = g.cells[c + 2];
      for (const [bit, di, dj] of GRID_DIRS) {
        if (mask & bit) edges.push(id, at.get((g.cells[c] + di) * 100000 + g.cells[c + 1] + dj), -2);
      }
    }
  }
  const m = edges.length / 3;
  const deg = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) {
    deg[edges[e * 3] + 1]++;
    deg[edges[e * 3 + 1] + 1]++;
  }
  for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
  const nbr = new Int32Array(m * 2);
  const kind = new Int16Array(m * 2);
  const fill = deg.slice(0, n);
  for (let e = 0; e < m; e++) {
    const a = edges[e * 3];
    const b = edges[e * 3 + 1];
    const k = edges[e * 3 + 2];
    nbr[fill[a]] = b;
    kind[fill[a]++] = k;
    nbr[fill[b]] = a;
    kind[fill[b]++] = k;
  }
  // 連通區編號：旅客只挑同一區內的目的地
  const comp = new Int32Array(n).fill(-1);
  let nc = 0;
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0 || deg[s + 1] === deg[s]) continue;
    const stack = [s];
    comp[s] = nc;
    while (stack.length) {
      const u = stack.pop();
      for (let j = deg[u]; j < deg[u + 1]; j++) {
        if (comp[nbr[j]] < 0) {
          comp[nbr[j]] = nc;
          stack.push(nbr[j]);
        }
      }
    }
    nc++;
  }
  const bridges = json.bridges.map(([ax, az, bx, bz, ia, ib]) => ({ a: [ax, az], b: [bx, bz], ia, ib, len: Math.hypot(bx - ax, bz - az) }));
  return { n, x, z, isl, start: deg, nbr, kind, comp, bridges, stops: json.stops };
}

// 兩節點之間那條邊的種類（-1 道路、-2 小徑、0 以上為橋）
export function edgeKind(net, a, b) {
  for (let j = net.start[a]; j < net.start[a + 1]; j++) if (net.nbr[j] === b) return net.kind[j];
  return -1;
}

// 二元堆積
export function heapPush(h, item) {
  h.push(item);
  let i = h.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (h[p][0] <= h[i][0]) break;
    [h[p], h[i]] = [h[i], h[p]];
    i = p;
  }
}
export function heapPop(h) {
  const top = h[0];
  const last = h.pop();
  if (h.length) {
    h[0] = last;
    let i = 0;
    for (;;) {
      const l = i * 2 + 1;
      const r = l + 1;
      let s = i;
      if (l < h.length && h[l][0] < h[s][0]) s = l;
      if (r < h.length && h[r][0] < h[s][0]) s = r;
      if (s === i) break;
      [h[s], h[i]] = [h[i], h[s]];
      i = s;
    }
  }
  return top;
}

// A*：回傳節點序列（含起訖），找不到回傳 null
export function findPath(net, src, dst) {
  if (src === dst) return [src];
  if (net.comp[src] < 0 || net.comp[src] !== net.comp[dst]) return null;
  const g = new Map([[src, 0]]);
  const prev = new Map();
  const tx = net.x[dst];
  const tz = net.z[dst];
  const h = (i) => Math.hypot(net.x[i] - tx, net.z[i] - tz);
  const open = [[h(src), src]];
  const done = new Set();
  while (open.length) {
    const [, u] = heapPop(open);
    if (u === dst) break;
    if (done.has(u)) continue;
    done.add(u);
    const gu = g.get(u);
    for (let j = net.start[u]; j < net.start[u + 1]; j++) {
      const v = net.nbr[j];
      if (done.has(v)) continue;
      const len = Math.hypot(net.x[v] - net.x[u], net.z[v] - net.z[u]);
      const cost = gu + len * (net.kind[j] === -2 ? PATH_COST : 1);
      if (cost < (g.get(v) ?? Infinity)) {
        g.set(v, cost);
        prev.set(v, u);
        heapPush(open, [cost + h(v), v]);
      }
    }
  }
  if (!prev.has(dst)) return null;
  const path = [dst];
  for (let u = dst; prev.has(u); u = prev.get(u)) path.push(prev.get(u));
  return path.reverse();
}

// ── 旅客 ──
// 每島人數：clamp(round(1 + 景點數 / 4), 範圍)
export function travelerCount(poiCount, [lo, hi]) {
  return Math.min(hi, Math.max(lo, Math.round(1 + poiCount / 4)));
}

// 每座浮島的旅客數：島上各區（poi-scene.json 的 districts，核心島含多個區）依景點數各自計算再加總；回傳 isl → 人數的函式
export function islandTravelers(districts, range) {
  const per = new Map();
  for (const d of districts) per.set(d.isl, (per.get(d.isl) ?? 0) + travelerCount(d.count, range));
  return (isl) => per.get(isl) ?? 0;
}

// pois：[{id, isl, node, x, z, cat}]（node 為停靠節點）；perIsland(isl) 決定每島人數（可走的節點太少的島再減少）；opts：上限、速度、停留秒數、跨島比例
export function createTravelers(net, pois, perIsland, opts = {}) {
  const o = { cap: 120, speed: [0.36, 0.5], stay: [2, 4], away: 0.3, maxPath: 70, seed: 1, ...opts };
  const rand = mulberry32(o.seed);
  const byIsl = new Map();
  for (const p of pois) {
    if (p.node === undefined || net.comp[p.node] < 0) continue;
    if (!byIsl.has(p.isl)) byIsl.set(p.isl, []);
    byIsl.get(p.isl).push(p);
  }
  const nodesByIsl = new Map();
  for (let i = 0; i < net.n; i++) {
    if (net.comp[i] < 0) continue;
    if (!nodesByIsl.has(net.isl[i])) nodesByIsl.set(net.isl[i], []);
    nodesByIsl.get(net.isl[i]).push(i);
  }
  // 每島人數：perIsland 給的值，總數超過上限時，從人數最多的島逐一減少（每島至少保留 2）
  const want = new Map();
  for (const [isl, nodes] of nodesByIsl) want.set(isl, Math.min(perIsland(isl), Math.max(2, Math.floor(nodes.length / 8))));
  let total = [...want.values()].reduce((a, b) => a + b, 0);
  while (total > o.cap) {
    let best = -1;
    for (const [isl, n] of want) if (n > 2 && (best < 0 || n > want.get(best))) best = isl;
    if (best < 0) break;
    want.set(best, want.get(best) - 1);
    total--;
  }
  const walkers = [];
  const islList = [...want.keys()].sort((a, b) => a - b);
  for (const isl of islList) {
    const nodes = nodesByIsl.get(isl);
    const stops = byIsl.get(isl) || [];
    for (let k = 0; k < want.get(isl); k++) {
      const start = stops.length ? stops[Math.floor(rand() * stops.length)].node : nodes[Math.floor(rand() * nodes.length)];
      walkers.push({
        id: walkers.length,
        home: isl,
        node: start,
        path: [start],
        seg: 0,
        d: 0,
        speed: o.speed[0] + rand() * (o.speed[1] - o.speed[0]),
        // 一開始先錯開：停一下再出發
        wait: rand() * 3,
        poi: null,
        heading: rand() * Math.PI * 2,
        phase: rand() * Math.PI * 2,
        rand: mulberry32(o.seed * 31 + walkers.length * 7919),
      });
    }
  }
  return { net, walkers, byIsl, nodesByIsl, pois: [...byIsl.values()].flat(), opts: o, crossings: 0 };
}

// 挑下一個目的地：多半是同島的景點，跨島比例 away（必須連通、路徑不超過 maxPath）；島上沒有景點時在附近節點散步
function plan(state, w) {
  const { net, byIsl, nodesByIsl, opts } = state;
  const r = w.rand;
  const here = w.path[w.path.length - 1];
  // 跨島候選：同一連通區、別座島、直線距離在 maxPath 的 0.6 倍以內的景點
  const away = r() < opts.away ? state.pois.filter((p) => net.comp[p.node] === net.comp[here] && p.isl !== net.isl[here] && Math.hypot(p.x - net.x[here], p.z - net.z[here]) < opts.maxPath * 0.6) : [];
  for (let attempt = 0; attempt < 6; attempt++) {
    let target = null;
    let poi = null;
    if (away.length && attempt < 3) {
      poi = away[Math.floor(r() * away.length)];
      target = poi.node;
    }
    if (target === null) {
      // 同島、同一連通區（高架軌道會把島切成幾塊）的景點；沒有時在附近節點散步
      const comp = net.comp[here];
      const list = (byIsl.get(net.isl[here]) || []).filter((p) => net.comp[p.node] === comp && p.node !== here);
      if (list.length) {
        poi = list[Math.floor(r() * list.length)];
        target = poi.node;
      } else {
        const nodes = nodesByIsl.get(net.isl[here]);
        const near = nodes.filter((i) => net.comp[i] === comp && i !== here && Math.hypot(net.x[i] - net.x[here], net.z[i] - net.z[here]) < 9);
        poi = null;
        target = near.length ? near[Math.floor(r() * near.length)] : null;
      }
    }
    if (target === null || target === here) continue;
    const path = findPath(net, here, target);
    if (!path) continue;
    let len = 0;
    for (let i = 1; i < path.length; i++) len += Math.hypot(net.x[path[i]] - net.x[path[i - 1]], net.z[path[i]] - net.z[path[i - 1]]);
    if (len > opts.maxPath) continue;
    w.path = path;
    w.seg = 0;
    w.d = 0;
    w.poi = poi;
    return true;
  }
  w.wait = 1 + r() * 2;
  return false;
}

// 前進 dt 秒。回傳到達景點的旅客清單（給前端冒泡泡）
export function stepTravelers(state, dt) {
  const { net } = state;
  const arrived = [];
  for (const w of state.walkers) {
    if (w.wait > 0) {
      w.wait -= dt;
      if (w.wait <= 0) plan(state, w);
      continue;
    }
    let move = w.speed * dt;
    while (move > 0 && w.seg < w.path.length - 1) {
      const a = w.path[w.seg];
      const b = w.path[w.seg + 1];
      const len = Math.hypot(net.x[b] - net.x[a], net.z[b] - net.z[a]);
      const left = len - w.d;
      if (move < left) {
        w.d += move;
        move = 0;
      } else {
        move -= left;
        if (edgeKind(net, a, b) >= 0 && net.isl[a] !== net.isl[b]) state.crossings++;
        w.seg++;
        w.d = 0;
      }
    }
    if (w.seg >= w.path.length - 1) {
      const o = state.opts;
      w.wait = o.stay[0] + w.rand() * (o.stay[1] - o.stay[0]);
      if (w.poi) arrived.push(w);
    }
  }
  return arrived;
}

// 旅客目前位置：x、z、所在島、是否在橋上（bridge 索引與沿橋比例 t，t = 0 在橋的 a 端）、面向、是否在走
export function walkerPose(state, w, out = {}) {
  const { net } = state;
  const a = w.path[Math.min(w.seg, w.path.length - 1)];
  const b = w.path[Math.min(w.seg + 1, w.path.length - 1)];
  const len = Math.hypot(net.x[b] - net.x[a], net.z[b] - net.z[a]);
  const k = len > 1e-6 ? w.d / len : 0;
  out.x = net.x[a] + (net.x[b] - net.x[a]) * k;
  out.z = net.z[a] + (net.z[b] - net.z[a]) * k;
  out.isl = net.isl[k < 0.5 ? a : b];
  out.bridge = -1;
  out.t = 0;
  out.moving = w.wait <= 0 && a !== b;
  if (a !== b) {
    const kd = edgeKind(net, a, b);
    if (kd >= 0) {
      const br = net.bridges[kd];
      out.bridge = kd;
      // 沿橋比例：投影到橋的 a→b
      const dx = br.b[0] - br.a[0];
      const dz = br.b[1] - br.a[1];
      out.t = Math.min(1, Math.max(0, ((out.x - br.a[0]) * dx + (out.z - br.a[1]) * dz) / (br.len * br.len || 1)));
    }
    if (out.moving) w.heading = Math.atan2(net.x[b] - net.x[a], net.z[b] - net.z[a]);
  }
  if (!out.moving && w.poi && w.seg >= w.path.length - 1) w.heading = Math.atan2(w.poi.x - out.x, w.poi.z - out.z);
  out.heading = w.heading;
  return out;
}

// 道路拱橋的橋面高度（與 geo.js archBridgeGeometry 相同的弧線，加上橋面半厚）：base 為橋頭高度
export function archTop(br, t, { base, thick, maxRise }) {
  const rise = Math.min(maxRise, 0.18 + br.len * 0.06);
  return base + Math.sin(Math.PI * t) * rise + thick / 2;
}
