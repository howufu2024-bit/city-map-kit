// 觀測站選擇：排除離島（東沙島、南沙島），區內無測站時改選最近的本島測站。座標為測試用約略值（假設）。
import test from "node:test";
import assert from "node:assert/strict";
import { parseObservation, isIslandStation, distKm, DISTRICT_CENTERS, DISTRICTS } from "../src/weather.js";

const st = (name, town, lat, lon, temp = 25, weather = "多雲", county = "高雄市") => ({
  StationName: name,
  ObsTime: { DateTime: "2026-10-28T14:00:00+08:00" },
  GeoInfo: { CountyName: county, TownName: town, Coordinates: [{ CoordinateName: "WGS84", StationLatitude: lat, StationLongitude: lon }] },
  WeatherElement: { Weather: weather, AirTemperature: temp },
});
const obs = (...Station) => ({ success: "true", records: { Station } });

const DONGSHA = st("東沙島", "旗津區", 20.7, 116.73, 26, "陰");
const NANSHA = st("南沙島", "旗津區", 10.37, 114.35, 29, "晴");
const QIANZHEN = st("前鎮", "前鎮區", 22.595, 120.32, 26.2);
const GUSHAN = st("鼓山", "鼓山區", 22.65, 120.275, 25.1);

test("東沙島、南沙島是離島測站（名稱或座標）", () => {
  assert.equal(isIslandStation("東沙島", null), true);
  assert.equal(isIslandStation("南沙島", null), true);
  assert.equal(isIslandStation("某站", [20.7, 116.73]), true);
  assert.equal(isIslandStation("前鎮", [22.595, 120.32]), false);
  assert.equal(isIslandStation("前鎮", null), false);
});

test("旗津區：排除東沙島與南沙島，改選最近的本島測站並標示 nearby", () => {
  const o = parseObservation(obs(DONGSHA, NANSHA, QIANZHEN, GUSHAN), "旗津區");
  assert.equal(o.station, "鼓山");
  assert.equal(o.nearby, true);
  assert.ok(o.distanceKm > 0 && o.distanceKm < 10);
});

test("旗津區只有離島測站時回傳 null（不得退回東沙島）", () => {
  assert.equal(parseObservation(obs(DONGSHA, NANSHA), "旗津區"), null);
});

test("離島測站即使名稱不在清單，座標在本島範圍外也排除", () => {
  const far = st("外島甲", "旗津區", 21.0, 117.0);
  assert.equal(parseObservation(obs(far), "旗津區"), null);
});

test("區內有本島測站時優先選區內，nearby 為 false", () => {
  const o = parseObservation(obs(GUSHAN, QIANZHEN), "前鎮區");
  assert.equal(o.station, "前鎮");
  assert.equal(o.nearby, false);
});

test("區內有兩個測站時選離區中心較近者", () => {
  const near = st("近站", "六龜區", 22.995, 120.63);
  const far = st("遠站", "六龜區", 23.1, 120.75);
  assert.equal(parseObservation(obs(far, near), "六龜區").station, "近站");
});

test("區內測站缺值（-99）時視同沒有，改選最近的鄰近測站", () => {
  const bad = st("缺值站", "前金區", 22.627, 120.294, -99, "-99");
  const o = parseObservation(obs(bad, GUSHAN, QIANZHEN), "前金區");
  assert.equal(o.station, "鼓山");
  assert.equal(o.nearby, true);
});

test("不選其他縣市的測站", () => {
  const tainan = st("臺南站", "永康區", 22.99, 120.25, 24, "晴", "臺南市");
  assert.equal(parseObservation(obs(tainan), "岡山區"), null);
});

test("測站沒有座標時：區內測站照常可用，區外無法比距離故不選", () => {
  const noCoord = { StationName: "無座標", ObsTime: { DateTime: "x" }, GeoInfo: { CountyName: "高雄市", TownName: "新興區" }, WeatherElement: { Weather: "晴", AirTemperature: 27 } };
  assert.equal(parseObservation(obs(noCoord), "新興區").station, "無座標");
  assert.equal(parseObservation(obs(noCoord), "鹽埕區"), null);
});

test("38 區都有中心座標；距離計算合理", () => {
  for (const d of DISTRICTS) assert.ok(DISTRICT_CENTERS[d], `缺 ${d}`);
  const km = distKm(DISTRICT_CENTERS["新興區"], DISTRICT_CENTERS["旗津區"]);
  assert.ok(km > 2 && km < 6, String(km));
});

// ── 步驟 6 新增：區中心座標改讀城市設定（以下為新增案例，上方原有案例未動） ──
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCityJs } from "../../tools/platform/build_city_js.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE_COMMIT = "4b895ee"; // 步驟 6 之前的 HEAD，weather.js 內建區中心表的舊版

test("未設 district_centers 的城市：DISTRICT_CENTERS 與改動前 weather.js 的表完全相同", (t) => {
  let old;
  try {
    old = execFileSync("git", ["show", `${BASE_COMMIT}:worker/src/weather.js`], { cwd: REPO, encoding: "utf8" });
  } catch {
    return t.skip(`找不到 ${BASE_COMMIT}（淺層複本或公開版）`);
  }
  const m = old.match(/DISTRICT_CENTERS = (\{[\s\S]*?\n\});/);
  assert.ok(m, "舊檔解析不到區中心表");
  const oldTable = new Function(`return ${m[1]};`)();
  assert.equal(Object.keys(oldTable).length, 38);
  assert.deepEqual(DISTRICT_CENTERS, oldTable);
});

test("parseObservation 的 centers 參數：依傳入的表算距離，不傳時與預設表結果相同", () => {
  const a = st("甲站", "仁武區", 22.7, 120.35);
  const b = st("乙站", "前鎮區", 22.595, 120.32);
  // 新興區沒有自己的測站：預設表（新興區 22.631, 120.306）離乙站較近
  assert.equal(parseObservation(obs(a, b), "新興區").station, "乙站");
  assert.equal(parseObservation(obs(a, b), "新興區", DISTRICT_CENTERS).station, "乙站");
  // 改傳把新興區中心移到仁武的表：改選甲站
  assert.equal(parseObservation(obs(a, b), "新興區", { 新興區: [22.7, 120.35] }).station, "甲站");
  // 表內沒有該區：沒有中心座標，無法比距離
  assert.equal(parseObservation(obs(a, b), "新興區", {}), null);
});

test("連江縣設定：四鄉中心座標表齊全且落在城市範圍內，傳給 parseObservation 可算出距離", () => {
  const cfg = JSON.parse(readFileSync(join(REPO, "cities", "matsu", "city.config.json"), "utf8"));
  const centers = cfg.weather.district_centers;
  assert.deepEqual(Object.keys(centers).sort(), [...cfg.admin.districts].sort());
  const [s, w, n, e] = cfg.bounds;
  for (const [la, lo] of Object.values(centers)) assert.ok(la >= s && la <= n && lo >= w && lo <= e);
  // 以高雄縣市設定的測站驗證 centers 被使用：用連江縣的表時，高雄的區名都不在表內
  assert.equal(parseObservation(obs(GUSHAN), "新興區", centers), null);
});

test("連江縣設定：組出連江縣的 worker 目錄後，預報與觀測案例全過", () => {
  const tmp = mkdtempSync(join(tmpdir(), "khmap-matsu-weather-"));
  try {
    const cityDir = join(REPO, "cities", "matsu");
    const w = join(tmp, "worker");
    cpSync(join(REPO, "worker", "src"), join(w, "src"), { recursive: true, filter: (p) => !/\.bak-/.test(basename(p)) });
    writeFileSync(join(w, "src", "city.js"), buildCityJs({ cityDir, sitePath: join(cityDir, "site.config.json") }).worker);
    mkdirSync(join(w, "test"), { recursive: true });
    cpSync(join(REPO, "worker", "test", "helpers.mjs"), join(w, "test", "helpers.mjs"));
    cpSync(join(REPO, "worker", "test", "weather-matsu.cases.mjs"), join(w, "test", "weather-matsu.cases.mjs"));
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(w, "test", "weather-matsu.cases.mjs")], { cwd: w, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
    assert.match(r.stdout, /# fail 0/);
    assert.match(r.stdout, /# pass 5/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
