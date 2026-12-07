// 推薦路線檢查（docs/STAGE4-SPEC.md 第二節、第七節驗收 4）：
// 1. 每條路線的停靠點都存在於 data/poi/seed.json，且已放上地圖（data/poi/poi-scene.json 有）。
// 2. 數字路巡禮：一心至十全依序，每條路至少一個地址在該路上的景點；沒有景點的路要有「路過」節點。
// 3. 路線折線：相鄰兩站在路線路網（walknet 加連接邊，見 web/js/route-core.js）上連通，跨島走橋，旗津路線含渡輪。
// 4. 順路：相鄰兩站沿路網的長度不超過直線距離的 DETOUR_MAX 倍（跨島 DETOUR_CROSS 倍）；景點進出路網的直線距離不超過 SNAP_MAX。
// 用法：node tools/routes/check_routes.mjs（全部通過 exit 0，否則 exit 1）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createNet } from "../../web/js/walk-core.js";
import { buildRoute, routeStops, createRouteGraph } from "../../web/js/route-core.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (p) => JSON.parse(readFileSync(root + p, "utf8"));
const seed = load("data/poi/seed.json");
const scene = load("data/poi/poi-scene.json");
const walk = load("data/geo/walknet.json");
const geo = load("data/geo/scene.json");
const { routes } = load("data/routes.json");

const NUM_ROADS = ["一心", "二聖", "三多", "四維", "五福", "六合", "七賢", "八德", "九如", "十全"];
const REQUIRED = ["number-roads", "old-town", "late-night", "qijin", "lrt-loop"];
// 繞路比上限：同島路段、跨島路段（必須繞到有橋的地方）
const DETOUR_MAX = 4;
const DETOUR_CROSS = 5;
const SNAP_MAX = 8;

const seedById = new Map(seed.map((d) => [d.id, d]));
const sceneById = new Map(scene.pois.map((p) => [p.id, p]));
const net = createNet(walk);
const G = createRouteGraph(net, geo.bridges);
const errors = [];
const fail = (msg) => errors.push(msg);
const f1 = (v) => v.toFixed(1);
const say = (s) => process.stdout.write(s + "\n");

say(`路線 ${routes.length} 條；seed ${seed.length} 筆；地圖上 ${scene.pois.length} 筆；walknet 節點 ${net.n}`);
say(`路線路網：walknet 加島內連接 ${G.links} 條、跨水道橋連接 ${G.xbridges} 條（scene.json 道路與軌道拱橋）`);
for (const id of REQUIRED) if (!routes.some((r) => r.id === id)) fail(`缺少路線 ${id}`);
if (routes.length < 5) fail(`路線少於 5 條（${routes.length}）`);

let total = { len: 0, walknet: 0 };
for (const r of routes) {
  say(`\n== ${r.id} ${r.name}（${r.name_en}）`);
  for (const k of ["id", "name", "name_en", "intro", "intro_en", "time", "minutes", "color", "stops"]) if (r[k] === undefined) fail(`${r.id}: 缺欄位 ${k}`);
  const stops = routeStops(r);
  for (const s of stops) {
    if (s.type !== "poi") continue;
    if (!seedById.has(s.id)) fail(`${r.id}: ${s.id} 不在 seed.json`);
    else if (!sceneById.has(s.id)) fail(`${r.id}: ${s.id}（${seedById.get(s.id).name}）不在 poi-scene.json（未放上地圖）`);
  }
  const res = buildRoute(G, walk, sceneById, r);
  let n = 0;
  for (const s of res.stops) {
    if (s.type === "ferry") {
      say(`   --  渡輪 ${s.id}（鼓山輪渡站 ⇄ 旗津輪渡站）`);
      continue;
    }
    if (s.type === "pass") {
      say(`   --  路過 ${s.road}：${s.note}`);
      continue;
    }
    n++;
    const d = seedById.get(s.id);
    const p = sceneById.get(s.id);
    say(`   ${String(n).padStart(2)}. ${s.id} ${d?.name ?? "?"}｜${d?.district ?? "?"}｜${d?.address ?? ""}｜地圖 (${p ? f1(p.wx) : "?"}, ${p ? f1(p.wz) : "?"}) 島 ${p?.isl}｜折線第 ${s.pt} 點`);
  }
  for (const leg of res.legs) {
    const a = sceneById.get(leg.from);
    const b = sceneById.get(leg.to);
    const straight = a && b ? Math.hypot(a.wx - b.wx, a.wz - b.wz) : 0;
    const ratio = straight > 0.5 ? leg.len / straight : 1;
    total.len += leg.len;
    total.walknet += leg.walknet;
    say(`   路段 ${leg.from} → ${leg.to}：${leg.ok ? "連通" : "不連通"}，長 ${f1(leg.len)}（walknet ${f1(leg.walknet)}），直線 ${f1(straight)}，比 ${ratio.toFixed(2)}，橋 ${leg.bridges}（軌道橋 ${leg.rail}），島內連接 ${leg.links}，進出路網 ${f1(leg.snapFrom)}／${f1(leg.snapTo)}${leg.ferry ? "，渡輪" : ""}`);
    if (!leg.ok) fail(`${r.id}: ${leg.from} → ${leg.to} 不連通`);
    const limit = a && b && a.isl !== b.isl ? DETOUR_CROSS : DETOUR_MAX;
    if (leg.ok && ratio > limit && straight > 3) fail(`${r.id}: ${leg.from} → ${leg.to} 繞路比 ${ratio.toFixed(2)} 超過 ${limit}`);
    if (Math.max(leg.snapFrom, leg.snapTo) > SNAP_MAX) fail(`${r.id}: ${leg.from} → ${leg.to} 進出路網距離超過 ${SNAP_MAX}`);
  }
  if (r.stops.some((s) => s.ferry) && !res.legs.some((l) => l.ferry)) fail(`${r.id}: 有渡輪節點但折線沒有渡輪航段`);
  say(`   折線 ${res.pts.length} 點，總長 ${f1(res.length)} 單位（約 ${(res.length / 10).toFixed(1)} 公里），結果 ${res.ok ? "OK" : "失敗"}`);
  if (!res.ok) fail(`${r.id}: 折線建立失敗`);
}
say(`\n全部路段合計 ${f1(total.len)} 單位，其中走 walknet 邊 ${f1(total.walknet)}（${((total.walknet / total.len) * 100).toFixed(0)}%），其餘為景點進出路網、島內連接、跨水道橋與渡輪`);

// ── 數字路巡禮：十條路的覆蓋 ──
const num = routes.find((r) => r.id === "number-roads");
if (num) {
  say("\n== 數字路覆蓋（依 seed address 判斷）");
  const stops = routeStops(num);
  let last = -1;
  for (const [i, road] of NUM_ROADS.entries()) {
    const re = new RegExp(`${road}[一二三四五六七八九十]*路`);
    const onRoad = (s) => s.type === "poi" && re.test(seedById.get(s.id)?.address ?? "");
    const hits = stops.filter(onRoad);
    const pass = stops.find((s) => s.type === "pass" && s.road.startsWith(road));
    const avail = seed.filter((d) => re.test(d.address ?? "") && sceneById.has(d.id)).length;
    const pos = stops.findIndex((s) => onRoad(s) || (s.type === "pass" && s.road.startsWith(road)));
    if (hits.length) say(`   ${road}路：${hits.map((s) => `${s.id} ${seedById.get(s.id).name}（${seedById.get(s.id).address}）`).join("、")}｜seed 中已上地圖的共 ${avail} 筆`);
    else if (pass) say(`   ${road}路：路過節點「${pass.note}」｜seed 中已上地圖的共 ${avail} 筆`);
    else fail(`數字路巡禮缺少 ${road}路（沒有景點也沒有路過節點）`);
    if (!hits.length && avail > 0) fail(`數字路巡禮：${road}路在 seed 有 ${avail} 筆可用景點，卻沒有選`);
    if (pos >= 0 && pos < last) fail(`數字路巡禮：${road}路順序錯誤`);
    if (pos >= 0) last = pos;
    if (i === 0 && pos !== 0) fail("數字路巡禮應從一心路開始");
  }
  for (const s of stops) {
    if (s.type === "poi" && s.road && !(seedById.get(s.id)?.address ?? "").includes(s.road.replace(/路$/, ""))) fail(`數字路巡禮：${s.id} 標示 ${s.road}，但地址是 ${seedById.get(s.id)?.address}`);
  }
  const passCount = stops.filter((s) => s.type === "pass").length;
  say(`   十條路都有景點：${NUM_ROADS.every((road) => stops.some((s) => s.type === "poi" && new RegExp(`${road}[一二三四五六七八九十]*路`).test(seedById.get(s.id)?.address ?? ""))) ? "是" : "否"}；路過節點 ${passCount} 個`);
}

say(errors.length ? `\n失敗 ${errors.length} 項：\n- ${errors.join("\n- ")}` : "\n全部通過");
process.exit(errors.length ? 1 : 0);
