// 第二型抽象群島：路網 walknet.json 與協作線路徑 links.json（純函式）。
// 節點編號：每島 13 個（中心 1 加步道環 12，依角度 0、30、…、330 度）、其後每個項目 1 個、最後每座橋 2 個端點。
import { findPath } from "../../web/js/walk-core.js";
import { hexOpts } from "./hex.mjs";
import { r3 } from "./scene.mjs";
import { EVIDENCE } from "./place.mjs";

export const RING_NODES = 12;
export const PER_ISLAND = RING_NODES + 1;

export const LEVELS = {
  official: { zh: "官方資料", en: "Official", dash: null },
  thematic: { zh: "主題關聯", en: "Thematic", dash: 0.6 },
  pending: { zh: "待查證", en: "Pending", dash: 0.3 },
};

// 自中心沿角度 theta 射線與外環的交點距離（外環為星形，必有交點）
function rayRadius(center, ring, theta) {
  const dx = Math.cos(theta);
  const dz = Math.sin(theta);
  let best = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const ex = bx - ax;
    const ez = bz - az;
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((ax - center[0]) * ez - (az - center[1]) * ex) / den;
    const u = ((ax - center[0]) * dz - (az - center[1]) * dx) / den;
    if (t > 0 && u >= -1e-9 && u <= 1 + 1e-9 && t > best) best = t;
  }
  return best;
}

// 一座島的 12 個步道環節點座標。hex：六角形頂點（奇數序）與邊中點（偶數序）；free：0.8 × r(θ)
function ringPoints(sat, layout) {
  const pts = [];
  const [cx, cz] = sat.center;
  const o = layout.preset === "hex" ? hexOpts(layout) : null;
  for (let k = 0; k < RING_NODES; k++) {
    const t = (k * 30 * Math.PI) / 180;
    const r = o ? (k % 2 === 0 ? (o.path * Math.sqrt(3)) / 2 : o.path) : 0.8 * rayRadius(sat.center, sat.rings[0], t);
    pts.push([cx + r * Math.cos(t), cz + r * Math.sin(t)]);
  }
  return pts;
}

// 建立路網。items 為 items.json 的 items 陣列（含 place）。layout 供步道環半徑使用
export function buildWalknet(scene, items, layout) {
  const nodes = [];
  const edges = [];
  const sats = scene.satellites;
  const ringIdx = (isl, k) => isl * PER_ISLAND + 1 + k;
  const nearestRing = (isl, x, z) => {
    let best = 0;
    let bd = Infinity;
    for (let k = 0; k < RING_NODES; k++) {
      const n = ringIdx(isl, k) * 3;
      const d = Math.hypot(nodes[n] - x, nodes[n + 1] - z);
      if (d < bd - 1e-9) {
        bd = d;
        best = ringIdx(isl, k);
      }
    }
    return best;
  };
  sats.forEach((sat, i) => {
    nodes.push(sat.center[0], sat.center[1], i);
    for (const [x, z] of ringPoints(sat, layout)) nodes.push(r3(x), r3(z), i);
  });
  sats.forEach((_, i) => {
    for (let k = 0; k < RING_NODES; k++) {
      edges.push(ringIdx(i, k), ringIdx(i, (k + 1) % RING_NODES), -1);
      edges.push(i * PER_ISLAND, ringIdx(i, k), -2);
    }
  });
  items.forEach((it) => {
    const id = nodes.length / 3;
    nodes.push(it.place.x, it.place.z, it.place.isl);
    edges.push(id, nearestRing(it.place.isl, it.place.x, it.place.z), -2);
  });
  const bridges = [];
  scene.bridges.forEach((b, k) => {
    const ida = nodes.length / 3;
    nodes.push(b.a[0], b.a[1], b.ia);
    const idb = ida + 1;
    nodes.push(b.b[0], b.b[1], b.ib);
    edges.push(ida, nearestRing(b.ia, b.a[0], b.a[1]), -1);
    edges.push(idb, nearestRing(b.ib, b.b[0], b.b[1]), -1);
    edges.push(ida, idb, k);
    bridges.push([b.a[0], b.a[1], b.b[0], b.b[1], b.ia, b.ib]);
  });
  return { generated_by: "tools/layout/abstract.mjs", nodes, grids: [], edges, bridges, stops: [] };
}

// 協作線路徑。ctx = { islandIds, itemIds }（與 buildWalknet 的島序、項目序相同）。
// 回傳 { links: [...], errors }
export function routeLinks(net, links, ctx) {
  const errors = [];
  const out = [];
  const islandIdx = new Map(ctx.islandIds.map((id, i) => [id, i]));
  const itemIdx = new Map(ctx.itemIds.map((id, i) => [id, i]));
  const base = ctx.islandIds.length * PER_ISLAND;
  const resolve = (ep) => {
    const m = /^(island|item):(.+)$/.exec(ep);
    if (!m) return null;
    if (m[1] === "island") return islandIdx.has(m[2]) ? { node: islandIdx.get(m[2]) * PER_ISLAND, island: m[2] } : null;
    if (!itemIdx.has(m[2])) return null;
    const node = base + itemIdx.get(m[2]);
    return { node, island: ctx.islandIds[net.isl[node]] };
  };
  for (const l of links) {
    if (!EVIDENCE.includes(l.evidence)) {
      errors.push(`links：${l.id}：evidence「${l.evidence}」不在 official、thematic、pending 內`);
      continue;
    }
    const a = resolve(l.from);
    const b = resolve(l.to);
    if (!a || !b) {
      errors.push(`links：${l.id}：端點「${a ? l.to : l.from}」不存在`);
      continue;
    }
    const nodes = findPath(net, a.node, b.node);
    if (!nodes) {
      errors.push(`links：${l.id}：兩端不連通`);
      continue;
    }
    const path = nodes.map((n) => [r3(net.x[n]), r3(net.z[n]), net.isl[n]]);
    let length = 0;
    for (let i = 1; i < nodes.length; i++) length += Math.hypot(net.x[nodes[i]] - net.x[nodes[i - 1]], net.z[nodes[i]] - net.z[nodes[i - 1]]);
    const o = { id: l.id, from: l.from, to: l.to, fromIsland: a.island, toIsland: b.island };
    if (l.carry !== undefined) o.carry = l.carry;
    o.evidence = l.evidence;
    o.path = path;
    o.length = r3(length);
    out.push(o);
  }
  return { links: out, errors };
}

// 組出 links.json 內容
export function buildLinksJson(links) {
  return { version: 1, levels: LEVELS, links };
}
