// 推薦路線的路網串接（純函式，不依賴 Three.js；前端 routes.js 與 tools/routes/check_routes.mjs 共用）。
// 底層路網是 walknet（動物路網：道路、格點小徑、道路拱橋；高架軌道只在指定的穿越點讓動物從下方走過）。walknet 在景點佔地圍住的區塊、
// 沒有橋的陸塊與沒有道路橋的水道處仍分成多個連通區，動物旅客只在連通區內走；路線要串起不同區的景點，所以另加兩種「連接邊」（後備）：
//   1. 島內連接（link）：同一座島上兩個連通區之間，每個 LINK_MAX 見方的空間格取最近的一對節點，距離 LINK_MAX 以內。
//   2. 跨水道橋（xbridge）：scene.json 的道路拱橋與軌道拱橋（含 walknet 沒採用的橋），兩端各接附近的節點；
//      走在軌道橋上時沿捷運、輕軌高架橋的橋面。
// 相鄰兩站之間用 Dijkstra 找最短路（格點小徑、連接邊權重較高，優先走 walknet 道路）；
// 起訖點是景點本身（虛擬節點）：有 walknet 停靠點（stops，沿保留走廊接到橋頭）時從停靠點進出路網，
// 另外只接「不比停靠點遠 ENTRY_SLACK 以上」的其他連通區節點（大型地標佔地常跨在兩塊之間）；
// 沒有停靠點時（渡輪岸點）連到附近每個連通區最近的節點。同島且很近時也可直接走過去。大型地標（夜市、車站）另從各方位最近的節點進出。
// {ferry} 航段走渡輪航線：id 在 walknet.ferries（多條航線，每條有端點與沿航線的 pts）找，找不到時用單一航段 walknet.ferry（鼓山與旗津之間，直線 12 段）。輸出折線點 {x, z, a, b, t, kind, deck, span, bt}：
//   (a, b, t) 為浮島高度插值（島 a、島 b、權重），橋上的點另有 deck（road、rail）、span（橋長）、bt（沿橋比例）。
import { heapPush, heapPop, PATH_COST } from "./walk-core.js";

const BRIDGE_STEPS = 10;
const FERRY_STEPS = 12;
const SIMPLIFY = 0.12;
// 島內連接的最大距離；跨水道橋兩端找節點的半徑；景點吸附半徑
const LINK_MAX = 3;
const BRIDGE_REACH = 8;
const SNAP_R = 8;
const ENTRY_SLACK = 0.5;
// 大型地標的進出：佔地半徑（footprint × LANDMARK_K，與 build_walknet.py 相同）外 LANDMARK_ENTRY 以內、每個方位扇區最近的節點
const LANDMARK_K = 0.525;
const LANDMARK_ENTRY = 1.5;
const ENTRY_SECTORS = 8;
// 權重：島內連接、橋、景點與節點之間直走的每單位成本
const LINK_COST = 1.8;
const BRIDGE_COST = 1.15;
const SPUR_COST = 2.2;
// 同島兩點距離 DIRECT_MAX 以內才可不經路網直接走過去
const DIRECT_MAX = 2.5;

// 路線的停靠點正規化：{type: "poi", id, road}、{type: "ferry", id}、{type: "pass", road, note}
export function routeStops(route) {
  return route.stops.map((s) => {
    if (s.poi) return { type: "poi", id: s.poi, road: s.road || null };
    if (s.ferry) return { type: "ferry", id: s.ferry };
    return { type: "pass", road: s.pass, note: s.note || "" };
  });
}

const d2 = (net, i, x, z) => (net.x[i] - x) ** 2 + (net.z[i] - z) ** 2;

// 有連通的節點中，在 isl 島上、離 (x, z) 半徑 r 以內，每個連通區最近的一個：[{node, d}]
function nearestPerComp(net, x, z, isl, r) {
  const best = new Map();
  for (let i = 0; i < net.n; i++) {
    if (net.isl[i] !== isl || net.comp[i] < 0) continue;
    const dd = d2(net, i, x, z);
    if (dd > r * r) continue;
    const c = net.comp[i];
    if (!best.has(c) || dd < best.get(c).dd) best.set(c, { node: i, dd });
  }
  return [...best.values()].map((b) => ({ node: b.node, d: Math.sqrt(b.dd) }));
}

// 路線用路網：walknet 加上連接邊。bridges：scene.json 的 bridges（道路與軌道拱橋）
export function createRouteGraph(net, bridges) {
  const extra = new Map();
  const add = (u, v, e) => {
    if (!extra.has(u)) extra.set(u, []);
    extra.get(u).push({ v, ...e });
  };
  // 島內連接：以 LINK_MAX 為格寬的空間格，找每格每對（島、連通區 A、連通區 B）最近的節點對
  const cell = LINK_MAX;
  const grid = new Map();
  const key = (i, j) => i * 100003 + j;
  for (let i = 0; i < net.n; i++) {
    if (net.comp[i] < 0) continue;
    const k = key(Math.floor(net.x[i] / cell), Math.floor(net.z[i] / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  const pairs = new Map();
  for (let i = 0; i < net.n; i++) {
    if (net.comp[i] < 0) continue;
    const ci = Math.floor(net.x[i] / cell);
    const cj = Math.floor(net.z[i] / cell);
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (const j of grid.get(key(ci + di, cj + dj)) || []) {
          if (j <= i || net.isl[j] !== net.isl[i] || net.comp[j] === net.comp[i]) continue;
          const dd = (net.x[i] - net.x[j]) ** 2 + (net.z[i] - net.z[j]) ** 2;
          if (dd > LINK_MAX * LINK_MAX) continue;
          const a = Math.min(net.comp[i], net.comp[j]);
          const b = Math.max(net.comp[i], net.comp[j]);
          const pk = `${net.isl[i]}:${a}:${b}:${ci}:${cj}`;
          if (!pairs.has(pk) || dd < pairs.get(pk).dd) pairs.set(pk, { i, j, dd });
        }
      }
    }
  }
  let links = 0;
  for (const { i, j, dd } of pairs.values()) {
    const len = Math.sqrt(dd);
    add(i, j, { len, cost: len * LINK_COST, kind: "link" });
    add(j, i, { len, cost: len * LINK_COST, kind: "link" });
    links++;
  }
  // 跨水道橋：兩端各取附近每個連通區最近的節點，兩兩相接
  let xbridges = 0;
  bridges.forEach((br, idx) => {
    const span = Math.hypot(br.b[0] - br.a[0], br.b[1] - br.a[1]);
    if (span < 0.3) return;
    const A = nearestPerComp(net, br.a[0], br.a[1], br.ia, BRIDGE_REACH);
    const B = nearestPerComp(net, br.b[0], br.b[1], br.ib, BRIDGE_REACH);
    for (const pa of A) {
      for (const pb of B) {
        if (net.comp[pa.node] === net.comp[pb.node] && br.kind === "rail") continue;
        const len = pa.d + span + pb.d;
        const cost = (pa.d + pb.d) * SPUR_COST + span * BRIDGE_COST;
        add(pa.node, pb.node, { len, cost, kind: "xbridge", br: idx, fwd: true });
        add(pb.node, pa.node, { len, cost, kind: "xbridge", br: idx, fwd: false });
        xbridges++;
      }
    }
  });
  return { net, bridges, extra, links, xbridges };
}

// 起訖點的進出節點：有停靠點 node 時用它，加上其他連通區中不比它遠 ENTRY_SLACK 以上的最近節點；否則取附近每個連通區最近的節點
function entries(net, p) {
  if (p.node === undefined || p.node === null || net.comp[p.node] < 0) return nearestPerComp(net, p.x, p.z, p.isl, SNAP_R);
  const d0 = Math.hypot(net.x[p.node] - p.x, net.z[p.node] - p.z);
  const others = nearestPerComp(net, p.x, p.z, p.isl, d0 + ENTRY_SLACK).filter((e) => net.comp[e.node] !== net.comp[p.node]);
  return [{ node: p.node, d: d0 }, ...others, ...aroundLandmark(net, p)];
}

// 大型地標（夜市、車站）從四面八方都進得去：佔地外 LANDMARK_ENTRY 以內，每個方位扇區（ENTRY_SECTORS 等分）取最近的一個節點
function aroundLandmark(net, p) {
  if (!p.reach) return [];
  const best = new Map();
  const r2 = p.reach * p.reach;
  for (let i = 0; i < net.n; i++) {
    if (net.isl[i] !== p.isl || net.comp[i] < 0 || i === p.node) continue;
    const dd = d2(net, i, p.x, p.z);
    if (dd > r2) continue;
    const s = Math.floor(((Math.atan2(net.z[i] - p.z, net.x[i] - p.x) + Math.PI) / (2 * Math.PI)) * ENTRY_SECTORS) % ENTRY_SECTORS;
    if (!best.has(s) || dd < best.get(s).dd) best.set(s, { node: i, dd });
  }
  return [...best.keys()].sort((a, b) => a - b).map((s) => ({ node: best.get(s).node, d: Math.sqrt(best.get(s).dd) }));
}

// Dijkstra（多起點、多終點）：from、to 為 {x, z, isl, node?}，各自連到停靠點或附近每個連通區最近的節點（成本為直線距離乘 SPUR_COST），
// 同一座島時起點也可直接走到終點。回傳 { steps, cost, direct }，steps 為節點序列與每一步走的邊；找不到回傳 null
export function searchLeg(G, from, to) {
  const { net, extra } = G;
  const S = entries(net, from);
  const T = new Map(entries(net, to).map((t) => [t.node, t.d]));
  const direct = Math.hypot(to.x - from.x, to.z - from.z);
  let best = from.isl === to.isl && direct <= DIRECT_MAX ? { cost: direct * SPUR_COST, end: -1 } : { cost: Infinity, end: -1 };
  const dist = new Map();
  const prev = new Map();
  const open = [];
  for (const s of S) {
    const c = s.d * SPUR_COST;
    if (c < (dist.get(s.node) ?? Infinity)) {
      dist.set(s.node, c);
      heapPush(open, [c, s.node]);
    }
  }
  const done = new Set();
  while (open.length) {
    const [du, u] = heapPop(open);
    if (du >= best.cost) break;
    if (done.has(u)) continue;
    done.add(u);
    if (T.has(u)) {
      const total = du + T.get(u) * SPUR_COST;
      if (total < best.cost) best = { cost: total, end: u };
    }
    const relax = (v, cost, edge) => {
      if (done.has(v)) return;
      const d = du + cost;
      if (d < (dist.get(v) ?? Infinity)) {
        dist.set(v, d);
        prev.set(v, { u, edge });
        heapPush(open, [d, v]);
      }
    };
    for (let j = net.start[u]; j < net.start[u + 1]; j++) {
      const v = net.nbr[j];
      const len = Math.hypot(net.x[v] - net.x[u], net.z[v] - net.z[u]);
      relax(v, len * (net.kind[j] === -2 ? PATH_COST : 1), { kind: net.kind[j] >= 0 ? "wbridge" : "walk", br: net.kind[j] });
    }
    for (const e of extra.get(u) || []) relax(e.v, e.cost, e);
  }
  // 路網稀疏的島（例如旗津、鹽埕）附近沒有節點時，同一座島上直接走過去
  if (best.cost === Infinity) return from.isl === to.isl ? { steps: [], cost: direct * SPUR_COST, direct: true } : null;
  if (best.end < 0) return { steps: [], cost: best.cost, direct: true };
  const steps = [{ node: best.end, edge: null }];
  for (let v = best.end; prev.has(v); v = prev.get(v).u) {
    steps[steps.length - 1].edge = prev.get(v).edge;
    steps.push({ node: prev.get(v).u, edge: null });
  }
  steps.reverse();
  // steps[k].edge：從 steps[k] 走到 steps[k + 1] 的邊
  for (let k = 0; k < steps.length - 1; k++) steps[k].edge = steps[k + 1].edge;
  steps[steps.length - 1].edge = null;
  return { steps, cost: best.cost, direct: false, snapFrom: Math.hypot(net.x[steps[0].node] - from.x, net.z[steps[0].node] - from.z), snapTo: Math.hypot(net.x[best.end] - to.x, net.z[best.end] - to.z) };
}

// Ramer–Douglas–Peucker：保留頭尾，回傳要保留的索引
function simplify(pts, tol) {
  if (pts.length < 3) return pts.map((_, i) => i);
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const ax = pts[i0].x;
    const az = pts[i0].z;
    const dx = pts[i1].x - ax;
    const dz = pts[i1].z - az;
    const l2 = dx * dx + dz * dz || 1e-9;
    let far = -1;
    let fd = tol;
    for (let i = i0 + 1; i < i1; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i].x - ax) * dx + (pts[i].z - az) * dz) / l2));
      const d = Math.hypot(pts[i].x - ax - dx * t, pts[i].z - az - dz * t);
      if (d > fd) {
        fd = d;
        far = i;
      }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([i0, far], [far, i1]);
    }
  }
  return [...keep.keys()].filter((i) => keep[i]);
}

// G：createRouteGraph 的路網；walk：walknet.json 原始資料（ferry）；pois：id → {wx, wz, isl}
// 回傳 { pts, stops, legs, length, ok }：
//   pts：折線點；stops：每個停靠點 {type, id, road, note, pt（在 pts 的索引；ferry、pass 為 -1）}；
//   legs：相鄰兩站的路段 {from, to, ok, len, walknet（走 walknet 邊的長度）, links, bridges, rail, ferry, snapFrom, snapTo}
export function buildRoute(G, walk, pois, route) {
  const { net, bridges } = G;
  const stops = routeStops(route).map((s) => ({ ...s, pt: -1 }));
  const ferryOf = (id) => walk.ferries?.[id] ?? walk.ferry;
  const raw = [];
  const push = (p) => raw.push(p);
  const ground = (x, z, isl, kind = "walk") => push({ x, z, a: isl, b: isl, t: 0, kind });
  const nodePt = (i) => ground(net.x[i], net.z[i], net.isl[i]);
  // 一步一步展開成折線點（leg 統計走過的邊）
  function expand(steps, leg) {
    for (let k = 0; k < steps.length; k++) {
      const { node, edge } = steps[k];
      nodePt(node);
      if (!edge || k === steps.length - 1) continue;
      const v = steps[k + 1].node;
      const len = Math.hypot(net.x[v] - net.x[node], net.z[v] - net.z[node]);
      if (edge.kind === "walk") leg.walknet += len;
      else if (edge.kind === "link") {
        leg.links++;
        leg.linkLen += len;
      } else if (edge.kind === "wbridge") {
        // walknet 自己的道路拱橋：沿橋 a→b 細分
        leg.walknet += len;
        leg.bridges++;
        const br = net.bridges[edge.br];
        for (let s = 1; s < BRIDGE_STEPS; s++) {
          const f = s / BRIDGE_STEPS;
          const x = net.x[node] + (net.x[v] - net.x[node]) * f;
          const z = net.z[node] + (net.z[v] - net.z[node]) * f;
          const dx = br.b[0] - br.a[0];
          const dz = br.b[1] - br.a[1];
          const t = Math.min(1, Math.max(0, ((x - br.a[0]) * dx + (z - br.a[1]) * dz) / (br.len * br.len || 1)));
          push({ x, z, a: br.ia, b: br.ib, t, kind: "bridge", deck: "road", span: br.len, bt: t });
        }
      } else if (edge.kind === "xbridge") {
        // scene.json 的拱橋：節點、橋頭、沿橋細分、橋尾、節點
        const br = bridges[edge.br];
        const span = Math.hypot(br.b[0] - br.a[0], br.b[1] - br.a[1]);
        leg.bridges++;
        if (br.kind === "rail") leg.rail++;
        for (let s = 0; s <= BRIDGE_STEPS; s++) {
          const f = s / BRIDGE_STEPS;
          const t = edge.fwd ? f : 1 - f;
          push({ x: br.a[0] + (br.b[0] - br.a[0]) * t, z: br.a[1] + (br.b[1] - br.a[1]) * t, a: br.ia, b: br.ib, t, kind: "bridge", deck: br.kind === "rail" ? "rail" : "road", span, bt: t });
        }
      }
    }
  }
  const legs = [];
  let prev = null;
  let pendingFerry = null;
  const run = (from, to, leg) => {
    const r = searchLeg(G, from, to);
    if (!r) {
      leg.ok = false;
      return;
    }
    if (!r.direct) {
      leg.snapFrom = Math.max(leg.snapFrom, r.snapFrom);
      leg.snapTo = Math.max(leg.snapTo, r.snapTo);
      expand(r.steps, leg);
    }
  };
  for (const s of stops) {
    if (s.type === "pass") continue;
    if (s.type === "ferry") {
      pendingFerry = s;
      continue;
    }
    const p = pois.get(s.id);
    if (!p) {
      legs.push({ from: prev?.id ?? null, to: s.id, ok: false, len: 0, walknet: 0, links: 0, linkLen: 0, bridges: 0, rail: 0, ferry: false, snapFrom: 0, snapTo: 0 });
      continue;
    }
    const here = { x: p.wx, z: p.wz, isl: p.isl, node: net.stops?.[s.id], reach: p.featured ? p.footprint * LANDMARK_K + LANDMARK_ENTRY : 0 };
    if (prev) {
      const leg = { from: prev.id, to: s.id, ok: true, len: 0, walknet: 0, links: 0, linkLen: 0, bridges: 0, rail: 0, ferry: !!pendingFerry, snapFrom: 0, snapTo: 0 };
      const start = raw.length - 1;
      const ferry = pendingFerry ? ferryOf(pendingFerry.id) : null;
      if (pendingFerry && !(ferry?.a && ferry?.b)) {
        // 找不到這條航線：路段標為不連通，折線直接連到下一站
        leg.ok = false;
        pendingFerry = null;
      } else if (pendingFerry) {
        // 渡輪：走到出發岸邊，岸邊、碼頭、對岸碼頭、對岸岸邊，再走到下一站
        const reversed = prev.at.isl === ferry.b.isl;
        const [A, B] = reversed ? [ferry.b, ferry.a] : [ferry.a, ferry.b];
        run(prev.at, { x: A.shore[0], z: A.shore[1], isl: A.isl }, leg);
        ground(A.shore[0], A.shore[1], A.isl);
        if (Array.isArray(ferry.pts) && ferry.pts.length >= 2) {
          // 沿航線 pts 推點（出發端在 b 時反轉），t 依累積長度比例
          const line = reversed ? [...ferry.pts].reverse() : ferry.pts;
          const cum = [0];
          for (let k = 1; k < line.length; k++) cum.push(cum[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
          const total = cum[cum.length - 1];
          line.forEach((q, k) => push({ x: q[0], z: q[1], a: A.isl, b: B.isl, t: total > 0 ? cum[k] / total : k / (line.length - 1), kind: "ferry" }));
        } else {
          for (let k = 0; k <= FERRY_STEPS; k++) {
            const f = k / FERRY_STEPS;
            push({ x: A.dock[0] + (B.dock[0] - A.dock[0]) * f, z: A.dock[1] + (B.dock[1] - A.dock[1]) * f, a: A.isl, b: B.isl, t: f, kind: "ferry" });
          }
        }
        ground(B.shore[0], B.shore[1], B.isl);
        run({ x: B.shore[0], z: B.shore[1], isl: B.isl }, here, leg);
        pendingFerry = null;
      } else run(prev.at, here, leg);
      ground(p.wx, p.wz, p.isl, "stop");
      for (let k = start + 1; k < raw.length; k++) leg.len += Math.hypot(raw[k].x - raw[k - 1].x, raw[k].z - raw[k - 1].z);
      legs.push(leg);
    } else ground(p.wx, p.wz, p.isl, "stop");
    raw[raw.length - 1].stop = s;
    prev = { id: s.id, at: here };
  }

  // ── 簡化：同一座島上連續的步行點用 RDP 簡化；停靠點、橋、渡輪點保留 ──
  const pts = [];
  let seg = [];
  const flush = () => {
    for (const i of simplify(seg, SIMPLIFY)) pts.push(seg[i]);
    seg = [];
  };
  for (const p of raw) {
    const fixed = p.kind !== "walk";
    if (fixed || (seg.length && seg[seg.length - 1].a !== p.a)) flush();
    if (fixed) pts.push(p);
    else seg.push(p);
  }
  flush();
  const out = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.z - pts[i - 1].z) > 1e-4 || p.stop);
  out.forEach((p, i) => {
    if (p.stop) {
      p.stop.pt = i;
      delete p.stop;
    }
  });
  let length = 0;
  for (let i = 1; i < out.length; i++) length += Math.hypot(out[i].x - out[i - 1].x, out[i].z - out[i - 1].z);
  return { pts: out, stops, legs, length, ok: legs.every((l) => l.ok) && stops.every((s) => s.type !== "poi" || s.pt >= 0) };
}
