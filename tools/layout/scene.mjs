// 第二型抽象群島：由版型組出引擎 scene.json（每座島一個 satellite）。
// 座標取小數 3 位；不寫時間戳，同一輸入輸出逐位元組相同。
import { hexOpts, hexUnits, hexCenter, hexRing, hexBridges } from "./hex.mjs";
import { freeIslands, freeRing, freeOverlaps, freeBridges } from "./free.mjs";

export const r3 = (v) => Math.round(v * 1000) / 1000;
const pt = (p) => [r3(p[0]), r3(p[1])];

// 引擎的全景構圖每 6 點取 1 點取樣外框（boot.js outlinePoints）：六角外框只有 6 點時只會取到 1 個頂點，
// 所以把每條邊切成 6 段（共 36 點），取樣剛好落在 6 個頂點上
const HEX_EDGE_SEGMENTS = 6;
export function densifyRing(ring, segments = HEX_EDGE_SEGMENTS) {
  const out = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    for (let k = 0; k < segments; k++) out.push([a[0] + ((b[0] - a[0]) * k) / segments, a[1] + ((b[1] - a[1]) * k) / segments]);
  });
  return out;
}

// 依 layout.islands 順序統計項目數
export function countByIsland(layout, content) {
  const idx = new Map(layout.islands.map((i, k) => [i.id, k]));
  const counts = layout.islands.map(() => 0);
  for (const it of content.items || []) {
    const k = idx.get(it.island);
    if (k !== undefined) counts[k]++;
  }
  return counts;
}

// 回傳 { scene, errors }；errors 非空時 scene 仍會盡量組出，呼叫端須先檢查 errors
export function buildScene(layout, content) {
  const counts = countByIsland(layout, content);
  const scale = layout.scale ?? 10;
  const seed = layout.seed ?? 20261129;
  const errors = [];
  let centers;
  let rings;
  let bridges;
  if (layout.preset === "hex") {
    const o = hexOpts(layout);
    const u = hexUnits(layout);
    centers = layout.islands.map((i) => hexCenter(i.hex[0], i.hex[1], u));
    rings = centers.map((c) => densifyRing(hexRing(c, o.radius)));
    bridges = hexBridges(layout.islands, u);
  } else {
    const fi = freeIslands(layout, counts);
    errors.push(...freeOverlaps(fi));
    centers = fi.map((s) => s.center);
    rings = fi.map((s) => freeRing(s.R, s, s.seed).map(([x, z]) => [x + s.center[0], z + s.center[1]]));
    const fb = freeBridges(fi, layout.bridges || []);
    errors.push(...fb.errors);
    bridges = fb.bridges;
  }
  const satellites = layout.islands.map((isl, i) => {
    const ring = rings[i].map(pt);
    const c = pt(centers[i]);
    return {
      id: isl.id,
      name: isl.name,
      en: isl.en ?? isl.name,
      isl: i,
      color: isl.color,
      rings: [ring],
      center: c,
      label: [...c],
      radius: r3(Math.max(...ring.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1])))),
      mountain: false,
      count: counts[i],
    };
  });
  const all = satellites.flatMap((s) => s.rings[0]);
  const bounds = [Math.min(...all.map((p) => p[0])), Math.min(...all.map((p) => p[1])), Math.max(...all.map((p) => p[0])), Math.max(...all.map((p) => p[1]))].map(r3);
  const mean = pt([satellites.reduce((s, a) => s + a.center[0], 0) / satellites.length, satellites.reduce((s, a) => s + a.center[1], 0) / satellites.length]);
  const scene = {
    generated_by: "tools/layout/abstract.mjs",
    layout: { preset: layout.preset, scale, seed },
    unit_m: 100,
    core: { center: mean, bounds, bbox: [...bounds], center0: [...mean] },
    islands: [],
    districts: [],
    seams: [],
    water: [],
    satellites,
    bridges: bridges.map((b) => ({ kind: "bridge", ia: b.ia, ib: b.ib, a: pt(b.a), b: pt(b.b) })),
    rail: [],
    stations: [],
    palette_size: 6,
  };
  return { scene, errors };
}
