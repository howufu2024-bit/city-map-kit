// 由 data/poi/poi-scene.json 產生通用的 data/items.json（欄位對應見 doc/plan-phase2-engine-split-20261127.md 第 5.2 節）。
// 原檔沒有的鍵不補 null。poi-scene.json 仍是資料管線的輸出，不刪、不改。
// 用法：node tools/platform/build_items.mjs          寫出 data/items.json
//       node tools/platform/build_items.mjs --check  重算後與現檔比對，不一致 exit 1
//       --city <城市目錄>   指定城市包（讀其 city.config.json 的 data_dir）；未指定時依序取環境變數 CITY_DIR、site.config.json 的 id 對應的 cities/<id>、專案的 data/
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cityDataDir } from "./city_data_dir.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const dataDir = (argv) => cityDataDir(argv, ROOT);

const PLACE = [["island_id", "island_id"], ["isl", "isl"], ["wx", "x"], ["wz", "z"], ["rx", "rx"], ["rz", "rz"], ["snapped", "snapped"], ["moved_m", "moved_m"], ["scale", "scale"], ["rot", "rot"], ["footprint", "footprint"], ["alt", "alt"], ["cls", "cls"], ["road", "road"], ["chain", "chain"], ["side", "side"], ["pin", "pin"], ["group", "group"]];
const CONTENT = ["category", "featured", "landmark_key"];
const KNOWN = new Set(["id", "name", "kind", "model", "district", ...PLACE.map((p) => p[0]), ...CONTENT]);

export function buildItems(scene) {
  const meta = {};
  for (const k of ["generated_at", "source", "unit_m", "counts", "unplaced"]) if (k in scene) meta[k] = scene[k];
  const regions = scene.districts.map((d) => {
    const { food, spot, ...rest } = d;
    const r = { ...rest };
    const byType = {};
    if (food !== undefined) byType.food = food;
    if (spot !== undefined) byType.spot = spot;
    if (Object.keys(byType).length) r.countByType = byType;
    return r;
  });
  const items = scene.pois.map((p) => {
    for (const k of Object.keys(p)) if (!KNOWN.has(k)) throw new Error(`poi-scene.json 的 ${p.id} 有未對應的鍵 ${k}`);
    const it = { id: p.id, title: p.name, type: p.kind };
    if ("model" in p) it.model = p.model;
    const place = {};
    if ("district" in p) place.region = p.district;
    for (const [from, to] of PLACE) if (from in p) place[to] = p[from];
    it.place = place;
    const content = {};
    for (const k of CONTENT) if (k in p) content[k] = p[k];
    if (Object.keys(content).length) it.content = content;
    return it;
  });
  return { schema: "content-schema.json", version: 1, meta, regions, groups: scene.groups, items };
}

export const renderItems = (scene) => JSON.stringify(buildItems(scene), null, 1) + "\n";

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const DATA = dataDir(process.argv);
  const SRC = join(DATA, "poi", "poi-scene.json");
  const OUT = join(DATA, "items.json");
  const text = renderItems(JSON.parse(readFileSync(SRC, "utf8")));
  if (process.argv.includes("--check")) {
    const cur = existsSync(OUT) ? readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") : null; // 工作目錄可能被 git 換成 CRLF
    if (cur !== text) { console.error(`${OUT} 與 poi-scene.json 不一致，請執行 node tools/platform/build_items.mjs`); process.exit(1); }
    console.log("items.json 一致");
  } else {
    writeFileSync(OUT, text);
    console.log(`已寫出 ${OUT}（${JSON.parse(text).items.length} 筆）`);
  }
}
