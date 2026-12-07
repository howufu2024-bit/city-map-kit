// 第二型抽象群島：自由島形外框、重疊檢查、橋端點（純函式）。
import { mulberry32 } from "../../web/js/rand.js";
import { FREE_DEFAULTS } from "./hex.mjs";

const AMP_NORM = 13 / 12; // Σ_{m=2..4} 1/m，使 |r / R − 1| ≤ noise

// 合併預設值，長度類（baseRadius、perItem、gap）乘以 scale
export function freeOpts(layout = {}) {
  const scale = layout.scale ?? 10;
  const f = { ...FREE_DEFAULTS, ...(layout.free || {}) };
  return { scale, baseRadius: f.baseRadius * scale, perItem: f.perItem * scale, noise: f.noise, points: f.points, gap: f.gap * scale };
}

// 外框起伏的三個相位（m = 2、3、4），由固定種子產生
function phases(seed) {
  const rnd = mulberry32(seed);
  return [2, 3, 4].map((m) => [m, rnd() * Math.PI * 2]);
}

// 角度 θ 處的外框半徑 r(θ)
export function freeRadiusAt(theta, R, opts, seed) {
  let s = 0;
  for (const [m, phi] of phases(seed)) s += Math.sin(m * theta + phi) / m;
  return R * (1 + (opts.noise * s) / AMP_NORM);
}

// 自由島形外框：以原點為中心，第 k 點角度 2πk / points；首尾不重複，帶號面積為正
export function freeRing(R, opts, seed) {
  const ring = [];
  for (let k = 0; k < opts.points; k++) {
    const t = (2 * Math.PI * k) / opts.points;
    const r = freeRadiusAt(t, R, opts, seed);
    ring.push([r * Math.cos(t), r * Math.sin(t)]);
  }
  return ring;
}

// 由版型與各島項目數算出每座島的自由島形參數。counts 為依 layout.islands 順序的項目數
export function freeIslands(layout, counts) {
  const o = freeOpts(layout);
  const seed = layout.seed ?? 20261129;
  return layout.islands.map((isl, i) => ({
    id: isl.id,
    index: i,
    center: [isl.pos[0] * o.scale, isl.pos[1] * o.scale],
    R: o.baseRadius + o.perItem * (counts[i] ?? 0),
    noise: o.noise,
    points: o.points,
    gap: o.gap,
    seed: seed + i,
  }));
}

// 重疊檢查：任兩島中心距離須 ≥ R_a(1 + noise) + R_b(1 + noise) + gap。回傳錯誤字串陣列
export function freeOverlaps(islands) {
  const errs = [];
  for (let i = 0; i < islands.length; i++) {
    for (let j = i + 1; j < islands.length; j++) {
      const a = islands[i];
      const b = islands[j];
      const d = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
      const need = a.R * (1 + a.noise) + b.R * (1 + b.noise) + Math.max(a.gap, b.gap);
      if (d < need) errs.push(`layout：islands[${i}]：與 islands[${j}]（${a.id}、${b.id}）重疊，中心距離 ${d.toFixed(3)} 小於所需 ${need.toFixed(3)}`);
    }
  }
  return errs;
}

// 橋：pairs 為 [[idA, idB], ...]。端點為沿兩島中心連線、從各自中心走 r(θ) 到外框上的點。
// 回傳 { bridges: [{ kind, ia, ib, a, b }], errors }
export function freeBridges(islands, pairs) {
  const at = new Map(islands.map((s, i) => [s.id, i]));
  const bridges = [];
  const errors = [];
  pairs.forEach(([ida, idb], k) => {
    const ia = at.get(ida);
    const ib = at.get(idb);
    if (ia === undefined) errors.push(`layout：bridges[${k}]：找不到島 id「${ida}」`);
    if (ib === undefined) errors.push(`layout：bridges[${k}]：找不到島 id「${idb}」`);
    if (ia === undefined || ib === undefined) return;
    if (ia === ib) {
      errors.push(`layout：bridges[${k}]：兩端是同一座島「${ida}」`);
      return;
    }
    const A = islands[ia];
    const B = islands[ib];
    const dx = B.center[0] - A.center[0];
    const dz = B.center[1] - A.center[1];
    const d = Math.hypot(dx, dz);
    if (d === 0) {
      errors.push(`layout：bridges[${k}]：兩島中心相同`);
      return;
    }
    const ta = Math.atan2(dz, dx);
    const tb = Math.atan2(-dz, -dx);
    const ra = freeRadiusAt(ta, A.R, A, A.seed);
    const rb = freeRadiusAt(tb, B.R, B, B.seed);
    const ux = dx / d;
    const uz = dz / d;
    bridges.push({
      kind: "bridge",
      ia,
      ib,
      a: [A.center[0] + ux * ra, A.center[1] + uz * ra],
      b: [B.center[0] - ux * rb, B.center[1] - uz * rb],
    });
  });
  return { bridges, errors };
}
