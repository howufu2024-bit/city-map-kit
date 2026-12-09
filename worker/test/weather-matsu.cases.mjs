// 連江縣設定下的天氣案例。不以 *.test.mjs 命名，一般 node --test test/*.test.mjs 不會載入；
// 由 weather-station.test.mjs 組出連江縣的 worker 目錄（city.js 換成連江縣設定）後在該目錄內執行。
// 假回應欄位依官方文件（F-D0047-081 預報、O-A0001-001 觀測）；測站座標為測試用約略值（假設）。
import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../src/index.js";
import { CITY } from "../src/city.js";
import { parseObservation, DISTRICT_CENTERS, DISTRICTS, FORECAST_ID, isIslandStation } from "../src/weather.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";

const T0 = Date.parse("2026-10-25T04:00:00Z");
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
const st = (name, town, lat, lon, temp, weather, county = "連江縣") => ({
  StationName: name,
  ObsTime: { DateTime: "2026-10-25T12:00:00+08:00" },
  GeoInfo: { CountyName: county, TownName: town, Coordinates: [{ CoordinateName: "WGS84", StationLatitude: lat, StationLongitude: lon }] },
  WeatherElement: { Weather: weather, AirTemperature: temp },
});
const OBS = {
  success: "true",
  records: {
    Station: [
      st("南竿站", "南竿鄉", 26.16, 119.95, 21.5, "陰有雨"),
      st("北竿站", "北竿鄉", 26.22, 119.99, 20.1, "多雲"),
      st("東引站", "東引鄉", 26.37, 120.49, 19.8, "晴"),
      st("高雄站", "新興區", 22.63, 120.3, 30, "晴", "高雄市"),
    ],
  },
};
function forecast(district) {
  return {
    success: "true",
    records: {
      Locations: [
        {
          LocationsName: "連江縣",
          Location: [
            {
              LocationName: district,
              WeatherElement: [
                { ElementName: "天氣現象", Time: [{ StartTime: iso(T0), EndTime: iso(T0 + 3 * 3600e3), ElementValue: [{ Weather: "多雲時陰", WeatherCode: "05" }] }] },
                { ElementName: "3小時降雨機率", Time: [{ StartTime: iso(T0), EndTime: iso(T0 + 3 * 3600e3), ElementValue: [{ ProbabilityOfPrecipitation: "30" }] }] },
                { ElementName: "溫度", Time: [{ DataTime: iso(T0 + 600e3), ElementValue: [{ Temperature: "22" }] }] },
              ],
            },
          ],
        },
      ],
    },
  };
}

test("設定：資料集 F-D0047-081，四鄉都有中心座標，預設鄉為南竿鄉", () => {
  assert.equal(CITY.id, "matsu");
  assert.equal(FORECAST_ID, "F-D0047-081");
  assert.deepEqual(DISTRICTS, ["南竿鄉", "北竿鄉", "莒光鄉", "東引鄉"]);
  for (const d of DISTRICTS) assert.ok(Array.isArray(DISTRICT_CENTERS[d]) && DISTRICT_CENTERS[d].length === 2, `缺 ${d}`);
  assert.equal(CITY.weather.default_district, "南竿鄉");
  assert.equal(CITY.weather.county, "連江縣");
});

test("全島都在本島範圍內，沒有測站被當成離島排除", () => {
  assert.equal(isIslandStation("東引站", [26.37, 120.49]), false);
  assert.equal(isIslandStation("莒光站", [25.97, 119.93]), false);
});

test("南竿鄉：選連江縣南竿鄉測站，不選高雄市測站", () => {
  const o = parseObservation(OBS, "南竿鄉");
  assert.equal(o.station, "南竿站");
  assert.equal(o.nearby, false);
  assert.equal(o.temp, 21.5);
});

test("莒光鄉沒有測站時選離莒光鄉中心最近的連江縣測站並標示 nearby", () => {
  const o = parseObservation(OBS, "莒光鄉");
  assert.equal(o.station, "南竿站");
  assert.equal(o.nearby, true);
  assert.ok(o.distanceKm > 10 && o.distanceKm < 40, String(o.distanceKm));
});

test("/api/weather：預報走 F-D0047-081，觀測以連江縣測站為準，授權碼放 header", async () => {
  const now = clock(T0);
  const fetchImpl = mockFetch([
    [(u) => u.includes("/F-D0047-081"), (u) => ({ body: forecast(new URL(u).searchParams.get("LocationName")) })],
    [(u) => u.includes("/O-A0001-001"), () => ({ body: OBS })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const env = { CACHE: new MemoryKV(now), CWA_API_KEY: "CWA-TEST-KEY" };
  const get = async (p) => {
    const r = await handle(new Request(`https://worker.test${p}`, { headers: { origin: "https://example.test" } }), env);
    return { status: r.status, body: await r.json() };
  };
  const r = await get("/api/weather?district=" + encodeURIComponent("南竿鄉"));
  assert.equal(r.status, 200);
  assert.equal(r.body.district, "南竿鄉");
  assert.equal(r.body.state, "rain");
  assert.equal(r.body.temp, 21.5);
  assert.equal(r.body.pop, 30);
  assert.equal(r.body.desc, "多雲時陰");
  assert.equal(r.body.obs.station, "南竿站");
  const fc = fetchImpl.calls.find((c) => c.url.includes("F-D0047-081"));
  assert.equal(new URL(fc.url).searchParams.get("LocationName"), "南竿鄉");
  assert.equal(new URL(fc.url).searchParams.get("Authorization"), null);
  assert.equal(fc.init.headers.Authorization, "CWA-TEST-KEY");
  assert.ok(!fetchImpl.calls.some((c) => c.url.includes("F-D0047-065")));
  // 不帶參數用預設鄉；高雄的區名不接受
  assert.equal((await get("/api/weather")).body.district, "南竿鄉");
  assert.equal((await get("/api/weather?district=" + encodeURIComponent("新興區"))).status, 400);
});
