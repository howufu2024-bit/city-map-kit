// 多條渡輪航線測試（web/js/route-core.js、web/js/itinerary-core.js）。D8 步驟 8。
// 1. 恆等：只有單一航段 walknet.ferry 的城市（專案根目錄的 data/），routes.json 全部路線、itineraries.json 全部行程、
//    stamp-routes.json 全部集章路線的 routeStops、itineraryToRoute、buildRoute 結果與 D8 起點（START）的舊版逐欄 deepEqual。
// 2. 合成 walknet：ferries 的 pts 全部入折線、出發端在 b 時反轉、t 依累積長度比例、ferry 點的 a、b 為兩端浮島、
//    沒有 pts 時沿用 12 段直線、找不到航線時不丟錯並標為不連通、ferries 沒有該 id 時退回 walknet.ferry。
// 3. 馬祖 walknet：福澳港 mz-0097 → nb → 白沙港 mz-0056 的渡輪段 leg.ferry 與 ok 為 true，折線含 nb 全部 pts。
// 用法：node tools/routes/test_route_ferries.mjs（KHMAP_REQUIRE_EXTERNAL=1 時 START 不在 repo 內視為失敗）
import test from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createNet } from "../../web/js/walk-core.js";
import * as NEW_RC from "../../web/js/route-core.js";
import * as NEW_IC from "../../web/js/itinerary-core.js";
import { requireExternal } from "../platform/local_paths.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const D8_START = "1edc1718d4ce1d59f18be2b8bc6ea8c0b5d99bc0";
const load = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const norm = (v) => JSON.parse(JSON.stringify(v ?? null));

// ── 舊版（START）的 web/js ──
const hasStart = spawnSync("git", ["cat-file", "-e", `${D8_START}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
const tmp = mkdtempSync(join(tmpdir(), "route-ferries-"));
let OLD_RC = null;
let OLD_IC = null;
if (hasStart) {
  const old = join(tmp, "old");
  mkdirSync(old);
  execSync(`git archive --format=tar ${D8_START} web/js | tar -x -C "${old.replace(/\\/g, "/")}"`, { cwd: ROOT, stdio: "pipe" });
  writeFileSync(join(old, "package.json"), JSON.stringify({ type: "module" }));
  OLD_RC = await import(pathToFileURL(join(old, "web/js/route-core.js")).href);
  OLD_IC = await import(pathToFileURL(join(old, "web/js/itinerary-core.js")).href);
} else {
  const msg = `D8 起點 commit ${D8_START} 不存在於此 repo，恆等案例略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg);
}
test.after(() => rmSync(tmp, { recursive: true, force: true }));
const idTest = hasStart ? test : test.skip;

// ── 高雄（專案根目錄 data/）──
const KH = {
  walk: load("data/geo/walknet.json"),
  geo: load("data/geo/scene.json"),
  pois: new Map(load("data/poi/poi-scene.json").pois.map((p) => [p.id, p])),
  routes: load("data/routes.json").routes,
  itineraries: load("data/itineraries.json").itineraries,
  stampRoutes: load("data/stamp-routes.json").routes,
};
const graphOf = (RC, walk, geo) => RC.createRouteGraph(createNet(walk), geo.bridges);

idTest("高雄：沒有 ferries 鍵，只有單一航段 walknet.ferry", () => {
  assert.equal(KH.walk.ferries, undefined);
  assert.ok(KH.walk.ferry?.a && KH.walk.ferry?.b);
});

idTest("高雄：routes.json 全部路線的 routeStops 與 buildRoute 與舊版逐欄相同", () => {
  const Go = graphOf(OLD_RC, KH.walk, KH.geo);
  const Gn = graphOf(NEW_RC, KH.walk, KH.geo);
  assert.equal(KH.routes.length, 5);
  let ferrySegs = 0;
  for (const r of KH.routes) {
    assert.deepEqual(norm(NEW_RC.routeStops(r)), norm(OLD_RC.routeStops(r)), r.id);
    const o = OLD_RC.buildRoute(Go, KH.walk, KH.pois, r);
    const n = NEW_RC.buildRoute(Gn, KH.walk, KH.pois, r);
    assert.deepEqual(norm(n), norm(o), r.id);
    assert.ok(n.pts.length >= 2, r.id);
    ferrySegs += n.legs.filter((l) => l.ferry).length;
  }
  assert.ok(ferrySegs >= 1, "routes.json 至少一條含渡輪段");
});

idTest("高雄：itineraries.json 全部行程的 itineraryToRoute 與 buildRoute 與舊版逐欄相同", () => {
  const Go = graphOf(OLD_RC, KH.walk, KH.geo);
  const Gn = graphOf(NEW_RC, KH.walk, KH.geo);
  assert.equal(KH.itineraries.length, 9);
  let ferrySegs = 0;
  for (const it of KH.itineraries) {
    const ro = OLD_IC.itineraryToRoute(it);
    const rn = NEW_IC.itineraryToRoute(it);
    assert.deepEqual(norm(rn), norm(ro), it.id);
    const o = OLD_RC.buildRoute(Go, KH.walk, KH.pois, ro);
    const n = NEW_RC.buildRoute(Gn, KH.walk, KH.pois, rn);
    assert.deepEqual(norm(n), norm(o), it.id);
    ferrySegs += n.legs.filter((l) => l.ferry).length;
  }
  assert.equal(ferrySegs, 1, "9 條行程共 1 個渡輪路段（day-qijin 第一站的 from 不產生渡輪節點）");
});

idTest("高雄：stamp-routes.json 全部集章路線（以 schedule 景點轉路線）的 buildRoute 與舊版逐欄相同", () => {
  const Go = graphOf(OLD_RC, KH.walk, KH.geo);
  const Gn = graphOf(NEW_RC, KH.walk, KH.geo);
  assert.equal(KH.stampRoutes.length, 7);
  for (const sr of KH.stampRoutes) {
    const route = { id: sr.id, stops: sr.schedule.map((s) => ({ poi: s.poi })) };
    const o = OLD_RC.buildRoute(Go, KH.walk, KH.pois, route);
    const n = NEW_RC.buildRoute(Gn, KH.walk, KH.pois, route);
    assert.deepEqual(norm(n), norm(o), sr.id);
  }
});

idTest("高雄：FERRY_ID 與無 route 的渡輪段沿用 gushan-qijin", () => {
  assert.equal(NEW_IC.FERRY_ID, OLD_IC.FERRY_ID);
  const it = { schedule: [{ poi: "a" }, { poi: "b", from: { mode: "ferry", min: 5 } }, { poi: "c", from: { mode: "walk", min: 5 } }] };
  assert.deepEqual(NEW_IC.itineraryToRoute(it).stops, [{ poi: "a" }, { ferry: "gushan-qijin" }, { poi: "b" }, { poi: "c" }]);
});

// ── itineraryToRoute：from.route 選線 ──
test("itineraryToRoute：渡輪段有 from.route 時用該航線，第一站的 from 不產生渡輪節點", () => {
  const it = {
    id: "x",
    schedule: [
      { poi: "mz-0097", from: { mode: "ferry", min: 20, route: "nj" } },
      { poi: "mz-0056", from: { mode: "ferry", min: 20, route: "nb" } },
      { poi: "mz-0006", from: { mode: "walk", min: 5 } },
    ],
  };
  const r = NEW_IC.itineraryToRoute(it);
  assert.deepEqual(r.stops, [{ poi: "mz-0097" }, { ferry: "nb" }, { poi: "mz-0056" }, { poi: "mz-0006" }]);
  assert.equal(r.day, true);
});

// ── 合成 walknet：以馬祖路網為底，換成自訂的 ferries ──
const MZ = {
  walk: load("cities/matsu/data/geo/walknet.json"),
  geo: load("cities/matsu/data/geo/scene.json"),
  pois: new Map(load("cities/matsu/data/poi/poi-scene.json").pois.map((p) => [p.id, p])),
};
const mzIt = (route) => ({
  id: "syn",
  schedule: [
    { poi: "mz-0097", arrive: "09:00", stay: 20 },
    { poi: "mz-0056", arrive: "09:50", stay: 20, from: { mode: "ferry", min: 20, route } },
    { poi: "mz-0006", arrive: "10:30", stay: 40, from: { mode: "walk", min: 10 } },
  ],
});
const buildMz = (walk, route) => NEW_RC.buildRoute(graphOf(NEW_RC, walk, MZ.geo), walk, MZ.pois, NEW_IC.itineraryToRoute(mzIt(route)));
const ferryPts = (res) => res.pts.filter((p) => p.kind === "ferry");
const withFerries = (ferries, ferry = {}) => ({ ...MZ.walk, ferry, ferries });

const FA = { isl: 0, dock: [1.6, -35.67], shore: [4.2, -34.05] };
const FB = { isl: 1, dock: [6.83, -57.75], shore: [8.4, -57.75] };
const LINE = [[1.6, -35.67], [3, -40], [3, -50], [6.83, -57.75]];

test("合成 walknet：pts 全部入折線，順序與座標相同，t 依累積長度比例，a、b 為兩端浮島", () => {
  const res = buildMz(withFerries({ s1: { a: FA, b: FB, pts: LINE } }), "s1");
  const fp = ferryPts(res);
  assert.deepEqual(fp.map((p) => [p.x, p.z]), LINE);
  assert.ok(fp.every((p) => p.a === 0 && p.b === 1));
  const seg = LINE.slice(1).map((q, k) => Math.hypot(q[0] - LINE[k][0], q[1] - LINE[k][1]));
  const total = seg.reduce((s, v) => s + v, 0);
  let acc = 0;
  fp.forEach((p, k) => {
    if (k > 0) acc += seg[k - 1];
    assert.ok(Math.abs(p.t - acc / total) < 1e-12, `t[${k}]`);
  });
  assert.equal(fp[0].t, 0);
  assert.equal(fp.at(-1).t, 1);
  const legF = res.legs.find((l) => l.ferry);
  assert.equal(legF.ferry, true);
  assert.equal(legF.from, "mz-0097");
  assert.equal(legF.to, "mz-0056");
});

test("合成 walknet：出發端在 b 時 pts 反轉，a、b 互換，t 仍由 0 到 1", () => {
  const walk = withFerries({ s1: { a: FA, b: FB, pts: LINE } });
  const it = { id: "rev", schedule: [{ poi: "mz-0056", arrive: "09:00", stay: 20 }, { poi: "mz-0097", arrive: "09:50", stay: 20, from: { mode: "ferry", min: 20, route: "s1" } }] };
  const res = NEW_RC.buildRoute(graphOf(NEW_RC, walk, MZ.geo), walk, MZ.pois, NEW_IC.itineraryToRoute(it));
  const fp = ferryPts(res);
  assert.deepEqual(fp.map((p) => [p.x, p.z]), [...LINE].reverse());
  assert.ok(fp.every((p) => p.a === 1 && p.b === 0));
  assert.equal(fp[0].t, 0);
  assert.equal(fp.at(-1).t, 1);
  assert.ok(fp.every((p, k) => k === 0 || p.t > fp[k - 1].t));
});

test("合成 walknet：沒有 pts 時沿用 12 段直線（13 點）", () => {
  const res = buildMz(withFerries({ s2: { a: FA, b: FB } }), "s2");
  const fp = ferryPts(res);
  assert.equal(fp.length, 13);
  assert.deepEqual([fp[0].x, fp[0].z], FA.dock);
  assert.deepEqual([fp[12].x, fp[12].z], FB.dock);
  assert.ok(Math.abs(fp[6].t - 0.5) < 1e-12);
});

test("合成 walknet：ferries 沒有該 id 時退回 walknet.ferry", () => {
  const res = buildMz(withFerries({ other: { a: FA, b: FB, pts: LINE } }, { a: FA, b: FB }), "nb");
  assert.equal(ferryPts(res).length, 13);
  assert.ok(res.legs.find((l) => l.ferry));
});

test("合成 walknet：找不到航線（ferries 無該 id 且無 walknet.ferry）不丟錯，渡輪路段標為不連通", () => {
  const res = buildMz(withFerries({ other: { a: FA, b: FB, pts: LINE } }), "nb");
  const leg = res.legs[0];
  assert.equal(leg.ferry, true);
  assert.equal(leg.ok, false);
  assert.equal(res.ok, false);
  assert.equal(ferryPts(res).length, 0);
  assert.equal(res.legs.length, 2);
});

test("合成 walknet：walknet 完全沒有 ferries 鍵與 ferry 為空物件時不丟 TypeError", () => {
  const walk = { ...MZ.walk, ferry: {} };
  delete walk.ferries;
  const res = buildMz(walk, "nb");
  assert.equal(res.legs[0].ok, false);
});

// ── 馬祖 walknet ──
test("馬祖：福澳港 mz-0097 → nb → 白沙港 mz-0056 渡輪段 leg.ferry 與 ok 為 true，折線含 nb 全部 pts", () => {
  assert.ok(MZ.walk.ferries?.nb?.pts?.length >= 2);
  const res = buildMz(MZ.walk, "nb");
  assert.equal(res.legs.length, 2);
  const [fer, walk] = res.legs;
  assert.equal(fer.from, "mz-0097");
  assert.equal(fer.to, "mz-0056");
  assert.equal(fer.ferry, true);
  assert.equal(fer.ok, true);
  assert.equal(walk.from, "mz-0056");
  assert.equal(walk.to, "mz-0006");
  assert.equal(walk.ferry, false);
  assert.deepEqual(ferryPts(res).map((p) => [p.x, p.z]), MZ.walk.ferries.nb.pts);
  assert.ok(res.stops.filter((s) => s.type === "poi").every((s) => s.pt >= 0));
  assert.ok(res.pts.length >= 2);
  assert.equal(res.stops.find((s) => s.type === "ferry").id, "nb");
});

test("馬祖：反方向 mz-0056 → nb → mz-0097 同樣連通", () => {
  const it = { id: "rev", schedule: [{ poi: "mz-0056", arrive: "09:00", stay: 20 }, { poi: "mz-0097", arrive: "09:50", stay: 20, from: { mode: "ferry", min: 20, route: "nb" } }] };
  const res = NEW_RC.buildRoute(graphOf(NEW_RC, MZ.walk, MZ.geo), MZ.walk, MZ.pois, NEW_IC.itineraryToRoute(it));
  assert.equal(res.legs[0].ok, true);
  assert.equal(res.legs[0].ferry, true);
  assert.deepEqual(ferryPts(res).map((p) => [p.x, p.z]), [...MZ.walk.ferries.nb.pts].reverse());
});

test("馬祖：nj、nd 航線的渡輪點與 pts 相同（不要求兩端港口在路網上連通）", () => {
  for (const [route, from, to] of [["nj", "mz-0097", "mz-0068"], ["nd", "mz-0097", "mz-0074"]]) {
    assert.ok(MZ.pois.has(from) && MZ.pois.has(to), route);
    const it = { id: route, schedule: [{ poi: from, arrive: "09:00", stay: 20 }, { poi: to, arrive: "10:00", stay: 20, from: { mode: "ferry", min: 50, route } }] };
    const res = NEW_RC.buildRoute(graphOf(NEW_RC, MZ.walk, MZ.geo), MZ.walk, MZ.pois, NEW_IC.itineraryToRoute(it));
    assert.deepEqual(ferryPts(res).map((p) => [p.x, p.z]), MZ.walk.ferries[route].pts, route);
    assert.equal(res.legs[0].ferry, true, route);
  }
});

test("check_itineraries 對馬祖合成行程不再略過折線（輸出沒有「地圖折線略過」）", { skip: !existsSync(join(ROOT, "tools/routes/check_itineraries.mjs")) }, () => {
  const dir = mkdtempSync(join(tmp, "itin-"));
  const file = join(dir, "itin.json");
  const it = {
    id: "syn-nb", name: "合成", name_en: "Synthetic", audience: "x", audience_en: "x", intro: "x", intro_en: "x", time: "全天", color: "#000000",
    weekdays: [0, 1, 2, 3, 4, 5, 6], weekdays_note: "", weekdays_note_en: "", sources: [], unmatched: [], unmatched_note: "", unmatched_note_en: "",
    schedule: mzIt("nb").schedule.map((s) => ({ ...s, name_en: s.poi, hours: "unconfirmed" })), minutes: 100,
  };
  writeFileSync(file, JSON.stringify({ itineraries: [it] }));
  const r = spawnSync(process.execPath, [join(ROOT, "tools/routes/check_itineraries.mjs"), "--city", "cities/matsu", "--file", file], { cwd: ROOT, encoding: "utf8" });
  assert.ok(!/地圖折線略過/.test(r.stdout), r.stdout);
  assert.ok(/路段 mz-0097 → mz-0056（ferry）：連通/.test(r.stdout), r.stdout);
});
