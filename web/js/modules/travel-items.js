// 旅遊包：把通用的 items.json 還原成 poi-scene.json 的舊結構（data.poi），讓既有旅遊程式不用改。
// 對應規則見 doc/plan-phase2-engine-split-20261127.md 第五節；tools/platform/test_items.mjs 斷言還原結果與 poi-scene.json 完全相等。
// 原檔沒有的鍵不補；鍵序不保證（前端沒有依鍵序走訪的程式）。

const PLACE_KEYS = [
  ["island_id", "island_id"], ["isl", "isl"], ["x", "wx"], ["z", "wz"], ["rx", "rx"], ["rz", "rz"],
  ["snapped", "snapped"], ["moved_m", "moved_m"], ["scale", "scale"], ["rot", "rot"], ["footprint", "footprint"], ["alt", "alt"],
  ["cls", "cls"], ["road", "road"], ["chain", "chain"], ["side", "side"], ["pin", "pin"], ["group", "group"],
];
const CONTENT_KEYS = ["category", "featured", "landmark_key"];

export function toPoiScene(items) {
  const meta = items.meta ?? {};
  const out = {
    generated_at: meta.generated_at,
    source: meta.source,
    unit_m: meta.unit_m,
    counts: meta.counts,
    districts: (items.regions ?? []).map((r) => {
      const { countByType, ...rest } = r;
      const d = { ...rest };
      if (countByType) {
        if ("food" in countByType) d.food = countByType.food;
        if ("spot" in countByType) d.spot = countByType.spot;
      }
      return d;
    }),
    groups: items.groups,
    pois: (items.items ?? []).map((it) => {
      const p = { id: it.id, name: it.title, kind: it.type };
      if ("model" in it) p.model = it.model;
      const place = it.place ?? {};
      if ("region" in place) p.district = place.region;
      for (const [to, from] of PLACE_KEYS) if (to in place) p[from] = place[to];
      const content = it.content ?? {};
      for (const k of CONTENT_KEYS) if (k in content) p[k] = content[k];
      return p;
    }),
    unplaced: meta.unplaced,
  };
  return out;
}
