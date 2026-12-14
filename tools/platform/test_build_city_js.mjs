// build_city_js.mjs 與 cities/kaohsiung/city.config.json 的驗收：設定值與快照、改前原始碼逐項相同，必填檢查與推導規則。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCityJs, renderCityJs, renderWorkerCityJs, validateCity, validateStamps, resolveCity, stampIconCodes } from "./build_city_js.mjs";
import { requireExternal } from "./local_paths.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = "544f554";
const CITY_DIR = join(ROOT, "cities", "kaohsiung");
const cfg = JSON.parse(readFileSync(join(CITY_DIR, "city.config.json"), "utf8"));
const snap = JSON.parse(readFileSync(join(ROOT, "tools", "platform", "fixtures", "params-snapshot.json"), "utf8")).config;
// 改前基準 commit 只存在於私人維護 repo；公開 repo 缺它時，兩個比對改前原始碼的測試略過（KHMAP_REQUIRE_EXTERNAL=1 時改為失敗）
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
const baseSkip = hasBase ? false : `改前基準 commit ${BASE} 不存在於此 repo（公開 repo 不含私人歷史）`;
if (baseSkip && requireExternal()) throw new Error(baseSkip + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
const gitShow = (p) => execFileSync("git", ["show", `${BASE}:${p}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });

async function loadCity() {
  const { web } = buildCityJs({ cityDir: CITY_DIR, sitePath: join(ROOT, "site.config.json") });
  const dir = mkdtempSync(join(tmpdir(), "city-js-"));
  const f = join(dir, "city.mjs");
  writeFileSync(f, web);
  const m = await import(pathToFileURL(f).href);
  rmSync(dir, { recursive: true, force: true });
  return m.CITY;
}

test("高雄設定與快照的常數相同", async () => {
  const C = await loadCity();
  assert.deepStrictEqual(C.order.districts, snap.DISTRICT_ORDER);
  assert.deepStrictEqual(C.order.islands, snap.ISLAND_ORDER);
  assert.deepStrictEqual(C.names_en.islands_short, snap.LABELS.islandShortEn);
  assert.deepStrictEqual({ lat: C.origin[0], lng: C.origin[1] }, snap.GEO_ORIGIN);
  assert.deepStrictEqual(C.vessels.airport, snap.VESSELS.airport);
  assert.equal(C.weather.default_district, snap.WEATHER.district);
});

test("names_en.districts 與改前 i18n.js 的 DISTRICT_EN 相同", { skip: baseSkip }, async () => {
  const C = await loadCity();
  const src = gitShow("web/js/i18n.js");
  const body = src.match(/const DISTRICT_EN = \{(.*?)\};/s)[1];
  const table = Object.fromEntries([...body.matchAll(/(\S+?區):\s*"([A-Za-z]+)"/g)].map((m) => [m[1], m[2]]));
  assert.equal(Object.keys(table).length, 38);
  assert.deepStrictEqual(C.names_en.districts, table);
});

test("admin.districts 與改前 worker/src/weather.js 的 DISTRICTS 相同", { skip: baseSkip }, () => {
  const src = gitShow("worker/src/weather.js");
  const arr = [...src.match(/export const DISTRICTS = \[(.*?)\];/s)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(arr.length, 38);
  assert.deepStrictEqual(cfg.admin.districts, arr);
});

test("缺 id 時 exit 1 且訊息含「city.config：id」", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-bad-"));
  try {
    const bad = JSON.parse(JSON.stringify(cfg)); delete bad.id;
    mkdirSync(join(dir, "c"));
    writeFileSync(join(dir, "c", "city.config.json"), JSON.stringify(bad));
    const r = spawnSync(process.execPath, [join(ROOT, "tools", "platform", "build_city_js.mjs"), "--city", join(dir, "c"), "--web-out", join(dir, "w.js"), "--worker-out", join(dir, "k.js")], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /city\.config：id/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("features.transit 為 true 但無 transit 區段時丟錯", () => {
  const bad = JSON.parse(JSON.stringify(cfg)); delete bad.transit;
  assert.throws(() => validateCity(bad), /city\.config：transit/);
});

test("features 其他區段缺少時丟錯（weather、theme_roads、vessels、archipelago）", () => {
  for (const k of ["weather", "theme_roads", "vessels"]) {
    const bad = JSON.parse(JSON.stringify(cfg)); delete bad[k];
    assert.throws(() => validateCity(bad), new RegExp(`city\.config：${k}`));
  }
  const arch = JSON.parse(JSON.stringify(cfg)); arch.layout = { mode: "archipelago" };
  assert.throws(() => validateCity(arch), /city\.config：layout\.anchor/);
});

test("vessels：airport 與 airports[] 擇一即可，缺欄位或型別錯誤時丟錯", () => {
  const one = { lat: 26.16, lng: 119.95, district: "南竿", runwayLen: 15.8, runwayWidth: 0.9, taxiOffset: 1, keepoutPad: 1, heading_deg: 30, planes: 1 };
  const withAirports = (arr) => { const c = JSON.parse(JSON.stringify(cfg)); c.vessels = { names: {}, airports: arr }; return c; };
  validateCity(withAirports([one, { ...one, district: "北竿" }]));
  const noOld = JSON.parse(JSON.stringify(cfg)); noOld.vessels = { airport: one }; validateCity(noOld);
  assert.throws(() => validateCity(withAirports([])), /vessels\.airports/);
  assert.throws(() => validateCity(withAirports("x")), /vessels\.airports/);
  const none = JSON.parse(JSON.stringify(cfg)); none.vessels = { names: {} };
  assert.throws(() => validateCity(none), /vessels\.airport/);
  const miss = { ...one }; delete miss.runwayLen;
  assert.throws(() => validateCity(withAirports([one, miss])), /airports\[1\]\.runwayLen/);
  assert.throws(() => validateCity(withAirports([{ ...one, lat: "26" }])), /airports\[0\]\.lat/);
  assert.throws(() => validateCity(withAirports([{ ...one, heading_deg: "30" }])), /heading_deg/);
  assert.throws(() => validateCity(withAirports([{ ...one, planes: -1 }])), /planes/);
  assert.throws(() => validateCity(withAirports([{ ...one, district: "" }])), /district/);
  const badOld = JSON.parse(JSON.stringify(cfg)); badOld.vessels = { airport: { lat: 1 } };
  assert.throws(() => validateCity(badOld), /vessels\.airport\.district/);
});

test("features 全部關閉時不需要選配區段", () => {
  const lite = JSON.parse(JSON.stringify(cfg));
  for (const k of Object.keys(lite.features)) lite.features[k] = false;
  for (const k of ["transit", "weather", "theme_roads", "vessels"]) delete lite[k];
  validateCity(lite);
});

test("archipelago：order 與 names_en 由 groups.json 推得，islands 依 groups 順序", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-arch-"));
  try {
    mkdirSync(join(dir, "data", "geo"), { recursive: true });
    writeFileSync(join(dir, "data", "geo", "groups.json"), JSON.stringify({
      mode: "archipelago",
      groups: [{ name: "乙鄉", en: "Yi Township", members: ["乙甲", "乙乙"] }, { name: "甲鄉", en: "Jia Township", members: ["甲島"] }],
      pieces: [{ name: "乙甲", en: "YiJia" }, { name: "乙乙", en: "YiYi" }, { name: "甲島", en: "JiaDao" }],
    }));
    const c = {
      version: 1, id: "t", name: "測試", name_en: "Test", data_dir: "data", timezone: "Asia/Taipei", address_prefix: "測試",
      osm: { area: "測試", city_level: 4, district_level: 8, bbox: [1, 2, 3, 4] }, origin: [1, 2], bounds: [0, 0, 5, 5],
      admin: { district_suffix: "鄉", district_suffix_en: "", districts: ["乙鄉", "甲鄉"] },
      layout: { mode: "archipelago", anchor: "乙鄉", sea_gap: 4, min_ratio: 0.15, min_piece_km2: 0.3 },
      features: Object.fromEntries(Object.keys(cfg.features).map((k) => [k, false])),
    };
    const text = renderCityJs(c, dir);
    const CITY = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    assert.deepStrictEqual(CITY.order.islands, ["乙鄉", "甲鄉"]);
    assert.deepStrictEqual(CITY.order.districts, ["乙甲", "乙乙", "甲島"]);
    assert.deepStrictEqual(CITY.names_en.districts, { 乙甲: "YiJia", 乙乙: "YiYi", 甲島: "JiaDao" });
    assert.equal(CITY.data_dir, undefined);
    assert.equal(CITY.osm, undefined);
    assert.ok(!text.includes("generated"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("worker/src/city.js 可匯入且含 38 區、不含 station_en", async () => {
  const m = await import(pathToFileURL(join(ROOT, "worker", "src", "city.js")).href);
  assert.equal(m.CITY.admin.districts.length, 38);
  assert.equal(m.CITY.weather.station_en, undefined);
  assert.deepStrictEqual(m.CITY.transit.systems, ["KRTC", "KLRT"]);
  assert.equal(m.SITE.visit.directory, "https://directory.08009527.xyz");
});

test("worker/src/city.js 含步驟 9 新增的 CITY.features、SITE.name、SITE.modules，且與設定相符", async () => {
  const m = await import(pathToFileURL(join(ROOT, "worker", "src", "city.js")).href);
  const site = JSON.parse(readFileSync(join(ROOT, "site.config.json"), "utf8"));
  assert.deepStrictEqual(m.CITY.features, cfg.features);
  assert.deepStrictEqual(m.SITE.name, site.name);
  assert.deepStrictEqual(m.SITE.modules, site.modules);
  const web = await import(pathToFileURL(join(ROOT, "web", "js", "city.js")).href);
  assert.equal(web.SITE, undefined); // 瀏覽器版不受影響
});

test("stamps 區段檢查：高雄無此區段通過；districts 子集、unit、icons 的正反例", () => {
  const base = resolveCity(cfg, CITY_DIR);
  validateStamps(base);
  const withSt = (st) => ({ ...base, stamps: st });
  const D = base.order.districts;
  validateStamps(withSt({ districts: D.slice(0, 5), unit: { zh: "島", en: "island" }, icons: { [D[0]]: "temple" } }));
  validateStamps(withSt({}));
  assert.throws(() => validateStamps(withSt([])), /city\.config：stamps：必須是物件/);
  assert.throws(() => validateStamps(withSt({ districts: [] })), /stamps\.districts/);
  assert.throws(() => validateStamps(withSt({ districts: ["不存在"] })), /子集/);
  assert.throws(() => validateStamps(withSt({ districts: [D[0], D[0]] })), /重複/);
  assert.throws(() => validateStamps(withSt({ unit: { zh: "島" } })), /stamps\.unit\.en/);
  assert.throws(() => validateStamps(withSt({ unit: "島" })), /stamps\.unit/);
  assert.throws(() => validateStamps(withSt({ icons: { 不存在: "temple" } })), /stamps\.icons/);
  assert.throws(() => validateStamps(withSt({ districts: D.slice(0, 2), icons: { [D[5]]: "temple" } })), /鍵必須是集章單位/);
  assert.throws(() => validateStamps(withSt({ icons: { [D[0]]: "nosuchicon" } })), /圖示代號/);
  assert.ok(stampIconCodes().includes("lighthouse") && stampIconCodes().includes("star") && stampIconCodes().length === 32);
});

test("stamps 區段錯誤時 renderCityJs 與 renderWorkerCityJs 都丟錯；馬祖設定通過並進前端 city.js，Worker city.js 只多 stamp_districts", () => {
  const bad = JSON.parse(JSON.stringify(cfg)); bad.stamps = { districts: ["不存在"] };
  assert.throws(() => renderCityJs(bad, CITY_DIR), /stamps\.districts/);
  assert.throws(() => renderWorkerCityJs(bad, { url: "x" }, CITY_DIR), /stamps\.districts/);
  const mz = join(ROOT, "cities", "matsu");
  const { web, worker } = buildCityJs({ cityDir: mz, sitePath: join(mz, "site.config.json") });
  assert.match(web, /"stamps": \{/);
  assert.match(web, /"unit": \{\s*"zh": "島"/);
  assert.ok(!worker.includes("\"unit\"") && !worker.includes("\"icons\""));
  assert.equal(worker.split("stamp_districts").length - 1, 1);
  assert.match(worker, /"stamp_districts": \[\s*"南竿",\s*"北竿",\s*"高登",\s*"大坵",\s*"亮島",\s*"東莒",\s*"西莒",\s*"東引"\s*\]/);
});

test("Worker city.js 的 stamp_districts：集章單位集合與行政區集合（排序後）相同不寫，不同才寫，不看 features.stamps", () => {
  const site = { url: "x" };
  // 高雄：兩集合相同，不加鍵
  assert.ok(!renderWorkerCityJs(cfg, site, CITY_DIR).includes("stamp_districts"));
  // 行政區順序不同、集合相同：不加鍵
  const rev = JSON.parse(JSON.stringify(cfg)); rev.admin.districts = [...cfg.admin.districts].reverse();
  assert.ok(!renderWorkerCityJs(rev, site, CITY_DIR).includes("stamp_districts"));
  // 集章單位是行政區的真子集：加鍵，內容為 stamps.districts 原順序
  const sub = JSON.parse(JSON.stringify(cfg)); sub.stamps = { districts: ["鼓山區", "新興區"] };
  const w = renderWorkerCityJs(sub, site, CITY_DIR);
  assert.equal(w.split("stamp_districts").length - 1, 1);
  assert.match(w, /"stamp_districts": \[\s*"鼓山區",\s*"新興區"\s*\]/);
  // features.stamps 為 false 時照樣依集合判斷
  const off = JSON.parse(JSON.stringify(sub)); off.features.stamps = false;
  assert.ok(renderWorkerCityJs(off, site, CITY_DIR).includes("stamp_districts"));
  // 高雄產生的 Worker city.js 與 repo 內檔案（以 LF 比對）一致
  const kh = buildCityJs({ cityDir: CITY_DIR, sitePath: join(ROOT, "site.config.json") }).worker;
  assert.equal(kh, readFileSync(join(ROOT, "worker", "src", "city.js"), "utf8").replace(/\r\n/g, "\n"));
});

test("labels 區段（選填）：高雄無此區段；poi_offsets 必須是布林、不認得的鍵與非物件丟錯；馬祖開啟並進前端 city.js，不進 Worker city.js", () => {
  assert.equal(cfg.labels, undefined);
  const ok = (labels) => validateCity({ ...cfg, labels });
  ok({ poi_offsets: true });
  ok({ poi_offsets: false });
  ok({});
  assert.throws(() => ok({ poi_offsets: "yes" }), /city\.config：labels\.poi_offsets/);
  assert.throws(() => ok({ poi_offsets: 1 }), /city\.config：labels\.poi_offsets/);
  assert.throws(() => ok({ poi_offset: true }), /city\.config：labels\.poi_offset/);
  assert.throws(() => ok([]), /city\.config：labels/);
  assert.throws(() => ok(null), /city\.config：labels/);
  const mcfg = JSON.parse(readFileSync(join(ROOT, "cities", "matsu", "city.config.json"), "utf8"));
  assert.deepStrictEqual(mcfg.labels, { poi_offsets: true });
  const mdir = join(ROOT, "cities", "matsu");
  const web = renderCityJs(mcfg, mdir);
  assert.match(web, /"labels": \{\s+"poi_offsets": true\s+\}/);
  assert.ok(!renderWorkerCityJs(mcfg, JSON.parse(readFileSync(join(ROOT, "cities", "matsu", "site.config.json"), "utf8")), mdir).includes("poi_offsets"));
  assert.ok(!renderCityJs(cfg, CITY_DIR).includes("labels"));
});

test("decor 區段（選填）：高雄無此鍵；有 decor 鍵時前端 city.js 與 Worker city.js 都不含它", () => {
  assert.equal(cfg.decor, undefined);
  const withDecor = { ...cfg, decor: { house_style: "stone" } };
  const site = JSON.parse(readFileSync(join(ROOT, "site.config.json"), "utf8"));
  assert.ok(!renderCityJs(withDecor, CITY_DIR).includes("decor"));
  assert.ok(!renderWorkerCityJs(withDecor, site, CITY_DIR).includes("house_style"));
  assert.equal(renderCityJs(withDecor, CITY_DIR), renderCityJs(cfg, CITY_DIR));
  const mcfg = JSON.parse(readFileSync(join(ROOT, "cities", "matsu", "city.config.json"), "utf8"));
  assert.deepStrictEqual(mcfg.decor, { house_style: "stone" });
  assert.ok(!renderCityJs(mcfg, join(ROOT, "cities", "matsu")).includes("decor"));
});

test("產生檔 --check 通過", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "tools", "platform", "build_city_js.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
