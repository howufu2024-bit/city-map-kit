// 第 5 階段步驟 6：Worker 改讀 CITY 後，高雄的行為必須與改前（commit 544f554）完全相同。
// 做法：把 544f554 的 worker/src 解出到暫存目錄，與工作目錄的 worker/src 各在子行程載入，
// 對相同輸入（publish 驗證、天氣、捷運系統代碼、輕軌位置預設系統、串門子預設網址、舊名冊轉送訊息）比對輸出。
import realTest from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = "544f554";
import { requireExternal } from "./local_paths.mjs";
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
if (!hasBase) {
  const msg = `改前基準 commit ${BASE} 不存在於此 repo（公開 repo 不含私人歷史），整檔略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg + "（設 KHMAP_REQUIRE_EXTERNAL=1 可改為失敗）");
}
const test = hasBase ? realTest : () => {};
const tmp = mkdtempSync(join(tmpdir(), "city-worker-"));
const oldTree = join(tmp, "old");
if (hasBase) {
  mkdirSync(oldTree);
  execSync(`git archive --format=tar ${BASE} worker/src | tar -x -C "${oldTree}"`, { cwd: ROOT, stdio: "pipe" });
}

const DUMP = String.raw`
const [tree] = process.argv.slice(2);
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const url = (f) => pathToFileURL(join(tree, "worker", "src", f)).href;
const W = await import(url("weather.js"));
const T = await import(url("transit.js"));
const P = await import(url("position.js"));
const V = await import(url("visit.js"));
const PU = await import(url("publish.js"));
const IDX = await import(url("index.js"));
const out = {};
const run = async (fn) => {
  try { return { ok: await fn() }; } catch (e) { return { err: String(e.message), status: e.status ?? null }; }
};
out.consts = {
  FORECAST_ID: W.FORECAST_ID, DISTRICTS: W.DISTRICTS, centers: Object.keys(W.DISTRICT_CENTERS),
  SYSTEMS: T.SYSTEMS, POSITION_SYSTEMS: P.POSITION_SYSTEMS, DEFAULT_DIRECTORY: V.DEFAULT_DIRECTORY,
};
// publish 驗證：地址、區、座標範圍（含邊界）
const sub = { category: "park", name: "測試公園", address: "高雄市新興區中山一路 1 號" };
const base = { category: "park", district: "新興區", address: "高雄市新興區中山一路 1 號", name: "測試公園", name_en: "Test Park", name_src: "translit", summary: "測試摘要測試摘要", highlights: ["步道", "草地"], indoor: false, best_time: ["afternoon"] };
const pubCases = [
  {}, { district: "不存在區" }, { district: "前金區" }, { address: "台北市新興區某路 1 號" }, { address: "新興區某路 1 號" },
  { lat: 22.4, lng: 120.1 }, { lat: 23.5, lng: 121.1 }, { lat: 22.3999, lng: 120.5 }, { lat: 22.6, lng: 121.1001 },
  { lat: 22.6, lng: 120.3 }, { lat: 22.6 }, { lat: "x", lng: 1 }, { lat: 25.03, lng: 121.56 },
];
out.publish = [];
for (const c of pubCases) out.publish.push(await run(() => PU.validatePublish({ ...base, ...c }, sub)));
// 天氣：錯誤訊息與預設區
const calls = [];
const deps = { fetchImpl: async (u) => { calls.push(String(u)); return new Response("{}", { status: 500 }); }, now: () => 1700000000000 };
out.weatherBad = await run(() => W.handleWeather(new URL("https://x/api/weather?district=XX"), { CACHE: null, CWA_API_KEY: "k" }, deps));
out.weatherDefault = await run(() => W.handleWeather(new URL("https://x/api/weather"), { CACHE: null, CWA_API_KEY: "k" }, deps));
out.weatherUrl = calls[0] ?? null;
// 天氣測站對應：縣市過濾、離島測站、本島範圍
const st = (name, county, lat, lon, t = 25) => ({ StationName: name, GeoInfo: { CountyName: county, TownName: "x", Coordinates: [{ CoordinateName: "WGS84", StationLatitude: String(lat), StationLongitude: String(lon) }] }, WeatherElement: { AirTemperature: String(t), Weather: "晴" }, ObsTime: { DateTime: "2026-11-30T10:00:00+08:00" } });
const obs = { records: { Station: [st("高雄", "高雄市", 22.631, 120.302, 24), st("左營", "高雄市", 22.676, 120.295, 23), st("東沙島", "高雄市", 20.7, 116.7, 30), st("遠方", "高雄市", 22.0, 119.0, 31), st("台南", "臺南市", 22.99, 120.2, 22)] } };
out.obs = [];
for (const d of ["新興區", "左營區", "旗津區", "桃源區", "那瑪夏區", "不存在區"]) out.obs.push(W.parseObservation(obs, d));
// 捷運：看板轉換、錯誤訊息
out.liveView = T.toLiveView({ KRTC: [{ station: "R10", min: 3, status: 0, destName: "小港", line: "R" }, { station: "O5", min: 0, status: 0, destName: "大寮", line: "O" }], KLRT: [{ station: "C1", min: 2, status: 0, destName: "x", line: "?" }] }, 1);
out.transitBad = await run(() => T.handleTransit(new URL("https://x/api/transit?system=ZZ"), {}, { now: () => 1 }));
out.transitNoCache = await run(() => T.handleTransit(new URL("https://x/api/transit"), { CACHE: { get: async () => null, put: async () => {}, delete: async () => {} } }, { now: () => 1 }));
// 輕軌位置：錯誤訊息與預設系統
const pc = [];
out.posBad = await run(() => P.handlePosition(new URL("https://x/api/transit/position?system=ZZ"), {}, { now: () => 1 }));
out.posDefault = await run(() => P.handlePosition(new URL("https://x/api/transit/position"), { TDX_CLIENT_ID: "a", TDX_CLIENT_SECRET: "b" }, { now: () => 1, fetchImpl: async (u) => { pc.push(String(u)); return String(u).includes("openid-connect/token") ? new Response(JSON.stringify({ access_token: "t", expires_in: 86400 }), { status: 200 }) : new Response("{}", { status: 500 }); } }));
out.posCalls = pc;
// 串門子：預設網址（未設 VISIT_SITE_URL）
out.statusSite = [V.statusSite({}), V.statusSite({ VISIT_SITE_URL: "https://example.org" })].map((x) => String(x));
// 舊名冊端點沒有 service binding 的回應
const resp = await IDX.default.fetch(new Request("https://x/api/visit/directory/list", { method: "GET" }), {}, { waitUntil() {} });
out.directoryFwd = { status: resp.status, body: await resp.json() };
process.stdout.write(JSON.stringify(out));
`;
const script = join(tmp, "dump.mjs");
writeFileSync(script, DUMP);
const dump = (tree) => {
  const r = spawnSync(process.execPath, [script, tree], { encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const oldOut = hasBase ? dump(oldTree) : null;
const newOut = hasBase ? dump(ROOT) : null;

test("輸出內容有實質意義（避免兩邊同時失敗而相等）", () => {
  assert.equal(oldOut.consts.DISTRICTS.length, 38);
  assert.deepStrictEqual(oldOut.consts.SYSTEMS, ["KRTC", "KLRT"]);
  assert.deepStrictEqual(oldOut.consts.POSITION_SYSTEMS, ["KLRT"]);
  assert.ok(oldOut.publish[0].ok, JSON.stringify(oldOut.publish[0]));
  assert.ok(oldOut.publish.filter((x) => x.err).length >= 6);
  assert.ok(oldOut.weatherUrl && oldOut.weatherUrl.includes("F-D0047-065"));
  assert.ok(oldOut.obs.some((x) => x && x.station));
  assert.ok(oldOut.posCalls.length >= 1 && oldOut.posCalls.some((u) => u.includes("/LivePosition/KLRT")));
  assert.equal(oldOut.directoryFwd.status, 503);
});

for (const key of ["consts", "publish", "weatherBad", "weatherDefault", "weatherUrl", "obs", "liveView", "transitBad", "transitNoCache", "posBad", "posDefault", "posCalls", "statusSite", "directoryFwd"]) {
  test(`Worker 輸出改前改後相同：${key}`, () => {
    assert.deepStrictEqual(newOut[key], oldOut[key]);
  });
}

test("高雄設定下的字面值（資料集、預設區、輕軌預設系統、名冊與站台網址）", () => {
  assert.equal(newOut.consts.FORECAST_ID, "F-D0047-065");
  assert.equal(newOut.consts.DEFAULT_DIRECTORY, "https://directory.08009527.xyz");
  assert.ok(newOut.weatherUrl.includes("LocationName=%E6%96%B0%E8%88%88%E5%8D%80") || newOut.weatherUrl.includes("新興區"));
  assert.equal(newOut.statusSite[0], oldOut.statusSite[0]);
});

test("沒有天氣與軌道的城市設定：Worker 模組可載入、系統表為空、publish 以該城市前綴與範圍驗證", () => {
  const dir = join(tmp, "mini");
  mkdirSync(dir);
  cpSync(join(ROOT, "worker", "src"), join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "city.js"),
    'export const CITY = { id: "demo", address_prefix: "示範縣", bounds: [26.0, 119.8, 26.4, 120.6], admin: { district_suffix: "鄉", district_suffix_en: "", districts: ["甲鄉", "乙鄉"] } };\nexport const SITE = { url: "https://demo.example.org/" };\n');
  const probe = String.raw`
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const u = (f) => pathToFileURL(join(process.argv[2], "src", f)).href;
const W = await import(u("weather.js")); const T = await import(u("transit.js")); const P = await import(u("position.js"));
const V = await import(u("visit.js")); const PU = await import(u("publish.js")); await import(u("index.js")); await import(u("api-user.js"));
const base = { category: "park", district: "甲鄉", address: "示範縣甲鄉某路 1 號", name: "測試公園", name_en: "Test Park", name_src: "translit", summary: "測試摘要測試摘要", highlights: ["步道", "草地"], indoor: false, best_time: ["afternoon"] };
const run = (x) => { try { return PU.validatePublish({ ...base, ...x }, { category: "park" }); } catch (e) { return { err: e.message }; } };
process.stdout.write(JSON.stringify({
  systems: T.SYSTEMS, pos: P.POSITION_SYSTEMS, forecast: W.FORECAST_ID, districts: W.DISTRICTS, dir: V.DEFAULT_DIRECTORY,
  okAddr: !!run({ lat: 26.2, lng: 120.0 }).name, badPrefix: run({ address: "高雄市甲鄉某路 1 號" }).err, badLat: run({ lat: 22.6, lng: 120.3 }).err, badDistrict: run({ district: "新興區" }).err,
}));`;
  writeFileSync(join(dir, "probe.mjs"), probe);
  const r = spawnSync(process.execPath, [join(dir, "probe.mjs"), dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.deepStrictEqual(o.systems, []);
  assert.deepStrictEqual(o.pos, []);
  assert.equal(o.forecast, "");
  assert.deepStrictEqual(o.districts, ["甲鄉", "乙鄉"]);
  assert.equal(o.dir, "");
  assert.equal(o.okAddr, true);
  assert.equal(o.badPrefix, "地址必須包含「示範縣」與「甲鄉」");
  assert.equal(o.badLat, "座標必須在示範縣範圍內（lat 26 至 26.4、lng 119.8 至 120.6）");
  assert.equal(o.badDistrict, "district 必須是示範縣的行政區，例如 甲鄉");
});
