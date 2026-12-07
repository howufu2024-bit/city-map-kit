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
