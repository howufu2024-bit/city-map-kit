// 選配模組空物件（web/js/stubs.js）的方法齊全檢查：以正規式從 travel.js 取出 rail、trains、vessels 的全部呼叫名稱，
// 斷言對應空物件都有該屬性；另檢查 exposeDebug 含 vessels、config.js 的 DATA_FILES 依 features.transit 決定是否含 schedule。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
globalThis.location ??= { search: "", hostname: "localhost", href: "http://localhost/" };
const src = fs.readFileSync(path.join(here, "../../web/js/modules/travel.js"), "utf8");
const { noRail, noTrains, noVessels } = await import("../../web/js/stubs.js");

// 略過 import 行（"../trains.js" 之類的檔名）與以點接在別的物件之後的同名屬性（scene0.rail）
function usedNames(obj) {
  const re = new RegExp(String.raw`(?<![\w.])${obj}\.(\w+)`, "g");
  const names = new Set();
  for (const line of src.split(/\r?\n/)) {
    if (/^\s*import\s/.test(line)) continue;
    for (const m of line.matchAll(re)) names.add(m[1]);
  }
  return [...names];
}

for (const [obj, make] of [["rail", noRail], ["trains", noTrains], ["vessels", noVessels]]) {
  test(`${obj} 空物件含 travel.js 呼叫的每個名稱`, () => {
    const names = usedNames(obj);
    assert.ok(names.length >= 1, `travel.js 找不到 ${obj} 的呼叫`);
    const stub = make();
    assert.equal(stub.stub, true);
    for (const n of names) assert.ok(n in stub, `${obj} 空物件少了 ${n}`);
  });
}

test("空物件的回傳值與不做事行為", () => {
  const t = noTrains();
  assert.equal(t.pick(), null);
  assert.equal(t.stationByName("x"), null);
  assert.equal(t.stationPick({}), null);
  assert.equal(t.update(true), false);
  assert.doesNotThrow(() => { t.setNight(0.5); t.setMode("live", 720); t.refresh(); t.setScale(1); t.setDistance(10); });
  const r = noRail();
  assert.deepEqual(r.labels, []);
  assert.doesNotThrow(() => { r.setNight(0.5, 1); r.setScale(1); r.setDistance(10); });
  const v = noVessels();
  assert.equal(v.pick(), null);
  assert.deepEqual(v.layout, { cx: 0, cz: 0, keepout: [] });
  assert.deepEqual(v.routes, {});
  assert.deepEqual(Object.values(v.routes).flatMap((x) => x.pts), []);
  assert.doesNotThrow(() => { v.setNight(0.5); v.tick(1); });
  // 每次呼叫回傳新物件，layout.keepout 不共用
  assert.notStrictEqual(noVessels().layout, v.layout);
});

test("travel.js 的 exposeDebug 物件字面含 vessels，且空物件以 features 選擇", () => {
  const m = src.match(/ctx\.exposeDebug = \(b\) => \(\{([^\n]*)\}\);/);
  assert.ok(m, "找不到 exposeDebug 物件字面");
  assert.match(m[1], /(^|[\s,])vessels(,|\s|$)/, "exposeDebug 沒有 vessels");
  assert.match(m[1], /(^|[\s,])trains(,|\s|$)/);
  assert.match(m[1], /(^|[\s,])rail(,|\s|$)/);
  assert.match(src, /CITY\.features\?\.transit \? buildRail/);
  assert.match(src, /CITY\.features\?\.transit \? buildTrains/);
  assert.match(src, /CITY\.features\?\.vessels \? buildVessels/);
  assert.match(src, /if \(CITY\.features\?\.vessels\) ctx\.views\.airport/);
});

test("高雄 DATA_FILES 含 schedule 且鍵順序不變", async () => {
  const cfg = await import("../../web/js/config.js");
  assert.deepEqual(Object.keys(cfg.DATA_FILES), ["scene", "roads", "meta", "items", "decor", "walknet", "schedule"]);
  assert.equal(cfg.DATA_FILES.schedule, "../data/transit/schedule.json");
});

// ── 步驟 13b：stamps 空物件與 SITE.api 為空字串時的來源選擇 ──
const { noStamps } = await import("../../web/js/stubs.js");
const authSrc = fs.readFileSync(path.join(here, "../../web/js/auth.js"), "utf8");

test("stamps 空物件含 travel.js、auth.js 呼叫的每個名稱", () => {
  const names = new Set();
  for (const s of [src, authSrc]) {
    for (const line of s.split(/\r?\n/)) {
      if (/^\s*(import\s|\/\/)/.test(line)) continue;
      for (const m of line.matchAll(/(?<![\w.])stamps\.(\w+)/g)) names.add(m[1]);
    }
  }
  assert.ok(names.size >= 5, `找不到 stamps 呼叫：${[...names]}`);
  const st = noStamps();
  assert.equal(st.stub, true);
  for (const n of names) assert.ok(n in st, `stamps 空物件少了 ${n}`);
  assert.equal(st.open, false);
  assert.deepEqual(st.getBook(), { v: 1, stamps: {} });
  assert.doesNotThrow(() => { st.show("x"); st.hide(); st.setBook({}); st.setOnAward(() => {}); st.openRoute("a"); st.openRouteCert("a"); });
});

test("travel.js 的 features 開關：stamps、quiz、routes、itineraries、stamp_routes、theme_roads、landmarks", () => {
  assert.match(src, /CITY\.features\?\.stamps \? createStamps/);
  assert.match(src, /routesP = CITY\.features\?\.routes/);
  assert.match(src, /itinP = CITY\.features\?\.itineraries/);
  assert.match(src, /stampRoutesP = CITY\.features\?\.stamp_routes/);
  assert.match(src, /CITY\.features\?\.theme_roads \|\| r\.id !== THEME_ROAD_ROUTE/);
  assert.match(src, /rails: CITY\.features\?\.transit \? scene0\.rail : \[\]/);
  assert.match(src, /if \(!CITY\.features\?\.stamps\) document\.getElementById\("btn-stamps"\)\.hidden = true/);
  const poiSrc = fs.readFileSync(path.join(here, "../../web/js/poi.js"), "utf8");
  assert.match(poiSrc, /if \(!CITY\.features\?\.landmarks\)/);
  const stSrc = fs.readFileSync(path.join(here, "../../web/js/stamps.js"), "utf8");
  assert.match(stSrc, /QUIZ_ON \? fetch\(QUIZ_FILE\)/);
});

test("高雄設定：天氣與即時看板仍連線；api 為空時不連線", async () => {
  const cfg = await import("../../web/js/config.js");
  assert.equal(cfg.WEATHER.cwa, true);
  assert.equal(cfg.WEATHER.url, "https://khmap-api.08009527.xyz/api/weather");
  assert.equal(cfg.TRAINS.live, true);
  assert.equal(cfg.TRAINS.liveUrl, "https://khmap-api.08009527.xyz/api/transit");
  const { resolveWeatherUrl } = await import("../../web/js/weather-source.js");
  assert.equal(resolveWeatherUrl({ cwa: true, url: "" }, { hostname: "example.com", search: "" }), null);
  assert.equal(resolveWeatherUrl({ cwa: true, url: "https://x/api/weather" }, { hostname: "example.com", search: "" }), "https://x/api/weather");
  const { createTransitSource } = await import("../../web/js/transit-source.js");
  const tsSrc = fs.readFileSync(path.join(here, "../../web/js/transit-source.js"), "utf8");
  assert.match(tsSrc, /if \(!cfg\.live \|\| !SITE\.api\) return schedule;/);
  assert.equal(createTransitSource({}, { live: true, liveUrl: "https://x/api/transit", liveRefresh: 30 }, { hostname: "example.com", search: "" }).kind, "live");
});
