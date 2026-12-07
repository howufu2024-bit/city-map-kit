// node --test worker/：以 mock fetch 驗證 TDX、氣象署回應的格式轉換、Token 與資料的 KV 快取邏輯、錯誤處理（不發出真實 API 請求）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../src/index.js";
import { cached } from "../src/cache.js";
import { compactLiveBoard, TDX_TOKEN_URL } from "../src/transit.js";
import { stateFromCode, stateFromText, parseForecast, parseObservation, currentEntry } from "../src/weather.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";

// ── 假資料：欄位名依官方文件（TDX Swagger LiveBoard、CWA F-D0047-065 與 O-A0001-001 PDF） ──
const LIVE_KRTC = [
  { LineNO: "R", LineID: "R", LineName: { Zh_tw: "紅線", En: "Red Line" }, StationID: "R10", StationName: { Zh_tw: "美麗島", En: "Formosa Boulevard" }, TripHeadSign: "往小港", DestinationStaionID: "R3", DestinationStationName: { Zh_tw: "小港", En: "Siaogang" }, ServiceStatus: 0, EstimateTime: 3, SrcUpdateTime: "2026-10-25T12:00:00+08:00", UpdateTime: "2026-10-25T12:00:05+08:00" },
  { LineNO: "O", LineID: "O", StationID: "O5", StationName: { Zh_tw: "美麗島", En: "Formosa Boulevard" }, DestinationStationID: "OT1", DestinationStationName: { Zh_tw: "大寮" }, ServiceStatus: 3, UpdateTime: "2026-10-25T12:00:05+08:00" },
];
const LIVE_KLRT = [{ LineID: "C", StationID: "C13", StationName: { Zh_tw: "駁二蓬萊", En: "Pier-2 Penglai" }, DestinationStationID: "C1", DestinationStationName: { Zh_tw: "籬仔內" }, ServiceStatus: 0, EstimateTime: 7, UpdateTime: "2026-10-25T12:00:05+08:00" }];

const T0 = Date.parse("2026-10-25T04:00:00Z"); // 台北 12:00
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
function forecast(district, { code = 8, wx = "短暫雨", pop = 70, temp = 24 } = {}) {
  return {
    success: "true",
    records: {
      Locations: [
        {
          LocationsName: "高雄市",
          Location: [
            { LocationName: "前金區", WeatherElement: [] },
            {
              LocationName: district,
              WeatherElement: [
                { ElementName: "天氣現象", Time: [{ StartTime: iso(T0 - 3 * 3600e3), EndTime: iso(T0), ElementValue: [{ Weather: "晴", WeatherCode: "01" }] }, { StartTime: iso(T0), EndTime: iso(T0 + 3 * 3600e3), ElementValue: [{ Weather: wx, WeatherCode: String(code).padStart(2, "0") }] }] },
                { ElementName: "3小時降雨機率", Time: [{ StartTime: iso(T0), EndTime: iso(T0 + 3 * 3600e3), ElementValue: [{ ProbabilityOfPrecipitation: String(pop) }] }] },
                { ElementName: "溫度", Time: [{ DataTime: iso(T0 - 3600e3), ElementValue: [{ Temperature: "30" }] }, { DataTime: iso(T0 + 600e3), ElementValue: [{ Temperature: String(temp) }] }] },
              ],
            },
          ],
        },
      ],
    },
  };
}
function observation(district, { weather = "陰有雨", temp = 23.4 } = {}) {
  return {
    success: "true",
    records: {
      Station: [
        { StationName: "左營", StationId: "C0V000", ObsTime: { DateTime: "2026-10-25T12:00:00+08:00" }, GeoInfo: { CountyName: "高雄市", TownName: "左營區" }, WeatherElement: { Weather: "晴", AirTemperature: 31 } },
        { StationName: "缺值站", StationId: "C0V001", ObsTime: { DateTime: "2026-10-25T12:00:00+08:00" }, GeoInfo: { CountyName: "高雄市", TownName: district }, WeatherElement: { Weather: "-99", AirTemperature: -99 } },
        { StationName: "測站甲", StationId: "C0V002", ObsTime: { DateTime: "2026-10-25T12:00:00+08:00" }, GeoInfo: { CountyName: "高雄市", TownName: district }, WeatherElement: { Weather: weather, AirTemperature: temp } },
      ],
    },
  };
}

function setup({ obsFail = false, fc = {}, obs = {} } = {}) {
  const now = clock(T0);
  const kv = new MemoryKV(now);
  const env = { CACHE: kv, TDX_CLIENT_ID: "test-id", TDX_CLIENT_SECRET: "test-secret", CWA_API_KEY: "CWA-TEST-KEY" };
  const fetchImpl = mockFetch([
    [(u, i) => u === TDX_TOKEN_URL && i.method === "POST", () => ({ body: { access_token: "tok-1", expires_in: 86400, token_type: "Bearer" } })],
    [(u) => u.includes("/v2/Rail/Metro/LiveBoard/KRTC"), () => ({ body: LIVE_KRTC })],
    [(u) => u.includes("/v2/Rail/Metro/LiveBoard/KLRT"), () => ({ body: LIVE_KLRT })],
    [(u) => u.includes("/F-D0047-065"), (u) => ({ body: forecast(new URL(u).searchParams.get("LocationName"), fc) })],
    [(u) => u.includes("/O-A0001-001"), () => (obsFail ? { status: 500, body: "x" } : { body: observation("新興區", obs) })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const get = async (path) => {
    const r = await handle(new Request(`https://worker.test${path}`, { headers: { origin: "https://example.test" } }), env);
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  return { now, kv, env, fetchImpl, get };
}

test("TDX LiveBoard 轉成精簡格式（含拼錯的舊欄位 DestinationStaionID）", () => {
  const a = compactLiveBoard(LIVE_KRTC[0]);
  assert.deepEqual(a, { line: "R", station: "R10", stationName: "美麗島", stationNameEn: "Formosa Boulevard", dest: "R3", destName: "小港", min: 3, status: 0, updated: "2026-10-25T12:00:05+08:00" });
  const b = compactLiveBoard(LIVE_KRTC[1]);
  assert.equal(b.dest, "OT1");
  assert.equal(b.min, null);
  assert.equal(b.status, 3);
});

test("/api/transit：Client Credentials 取 token、Bearer 呼叫兩個系統（各帶 system）、回傳精簡 JSON", async () => {
  const { get, fetchImpl } = setup();
  // 不帶 system 只讀快取（見 budget.test.mjs），所以兩個系統各帶 system 請求，再合併檢查
  const k = await get("/api/transit?system=KRTC");
  const l = await get("/api/transit?system=KLRT");
  assert.equal(k.status, 200);
  assert.equal(l.status, 200);
  const r = { ...k, body: { ...k.body, systems: { ...k.body.systems, ...l.body.systems }, arrivals: { ...k.body.arrivals, ...l.body.arrivals } } };
  assert.equal(r.body.source, "tdx");
  assert.equal(r.body.systems.KRTC.length, 2);
  assert.equal(r.body.systems.KLRT[0].stationName, "駁二蓬萊");
  assert.equal(r.body.cache, "miss");
  const tokenCall = fetchImpl.calls.find((c) => c.url === TDX_TOKEN_URL);
  assert.equal(tokenCall.init.headers["content-type"], "application/x-www-form-urlencoded");
  assert.match(tokenCall.init.body, /grant_type=client_credentials/);
  assert.match(tokenCall.init.body, /client_id=test-id/);
  const dataCall = fetchImpl.calls.find((c) => c.url.includes("LiveBoard/KRTC"));
  assert.equal(dataCall.init.headers.authorization, "Bearer tok-1");
  assert.match(dataCall.url, /^https:\/\/tdx\.transportdata\.tw\/api\/basic\/v2\/Rail\/Metro\/LiveBoard\/KRTC\?%24format=JSON$/);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  // 前端 LiveSource 格式：只收營運中的列車（ServiceStatus 0），輕軌線別為 C，等候秒數 = 分鐘 × 60
  assert.equal(typeof r.body.updated, "number");
  assert.deepEqual(r.body.trains, []);
  assert.deepEqual(r.body.arrivals.R10, [{ line: "R", dir: "", label: "", toward: "小港", wait: 180, dwelling: false, at: null }]);
  assert.equal(r.body.arrivals.O5, undefined);
  assert.equal(r.body.arrivals.C13[0].line, "C");
});

test("/api/transit：30 秒內命中 KV 快取不再呼叫上游；過期後重抓；token 沿用快取", async () => {
  const { get, fetchImpl, now } = setup();
  await get("/api/transit?system=KRTC");
  const n1 = fetchImpl.calls.length;
  now.advance(20_000);
  const r2 = await get("/api/transit?system=KRTC");
  assert.equal(r2.body.cache, "hit");
  assert.equal(fetchImpl.calls.length, n1);
  now.advance(15_000);
  const r3 = await get("/api/transit?system=KRTC");
  assert.equal(r3.body.cache, "miss");
  const tokens = fetchImpl.calls.filter((c) => c.url === TDX_TOKEN_URL).length;
  assert.equal(tokens, 1, "token 只取一次");
  assert.equal(fetchImpl.calls.length, n1 + 1);
});

test("/api/transit：參數錯誤 400、金鑰未設定 503", async () => {
  const { get, env } = setup();
  assert.equal((await get("/api/transit?system=TRTC")).status, 400);
  delete env.TDX_CLIENT_SECRET;
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 503);
  assert.match(r.body.error, /TDX_CLIENT_SECRET/);
});

test("天氣代碼與觀測文字對應五種狀態", () => {
  assert.equal(stateFromCode("01"), "sunny");
  assert.equal(stateFromCode(3), "sunny");
  assert.equal(stateFromCode(4), "cloudy");
  assert.equal(stateFromCode(7), "overcast");
  assert.equal(stateFromCode(8), "rain");
  assert.equal(stateFromCode(18), "storm");
  assert.equal(stateFromCode(22), "storm");
  assert.equal(stateFromCode(26), "overcast");
  assert.equal(stateFromCode(0), null);
  assert.equal(stateFromText("多雲有雷聲"), "storm");
  assert.equal(stateFromText("陰有雨"), "rain");
  assert.equal(stateFromText("陰"), "overcast");
  assert.equal(stateFromText("多雲"), "cloudy");
  assert.equal(stateFromText("晴"), "sunny");
  assert.equal(stateFromText("-99"), null);
});

test("鄉鎮預報：取涵蓋現在的時段與最接近的溫度", () => {
  const fc = parseForecast(forecast("新興區", { code: 15, wx: "陣雨或雷雨", pop: 80, temp: 25 }), "新興區", T0 + 60e3);
  assert.deepEqual(fc, { wx: "陣雨或雷雨", code: 15, pop: 80, temp: 25 });
  assert.throws(() => parseForecast(forecast("新興區"), "鹽埕區", T0), /找不到 鹽埕區/);
  assert.equal(currentEntry([], T0), null);
});

test("即時觀測：只取該區、跳過 -99 缺值的測站", () => {
  const o = parseObservation(observation("新興區"), "新興區");
  assert.deepEqual(o, { station: "測站甲", temp: 23.4, weather: "陰有雨", time: "2026-10-25T12:00:00+08:00", nearby: false, distanceKm: null });
  assert.equal(parseObservation(observation("新興區"), "旗津區"), null);
});

test("/api/weather：觀測優先決定狀態與溫度，降雨機率取預報；授權碼放 header 不放網址", async () => {
  const { get, fetchImpl } = setup({ fc: { code: 2, wx: "晴時多雲", pop: 20, temp: 28 }, obs: { weather: "陰有雨", temp: 23.4 } });
  const r = await get("/api/weather?district=%E6%96%B0%E8%88%88%E5%8D%80");
  assert.equal(r.status, 200);
  assert.equal(r.body.district, "新興區");
  assert.equal(r.body.state, "rain");
  assert.equal(r.body.temp, 23.4);
  assert.equal(r.body.pop, 20);
  assert.equal(r.body.desc, "晴時多雲");
  assert.equal(r.body.source, "cwa");
  const fcCall = fetchImpl.calls.find((c) => c.url.includes("F-D0047-065"));
  const u = new URL(fcCall.url);
  assert.equal(u.origin + u.pathname, "https://opendata.cwa.gov.tw/api/v1/rest/datastore/F-D0047-065");
  assert.equal(u.searchParams.get("LocationName"), "新興區");
  assert.equal(u.searchParams.get("ElementName"), "天氣現象,3小時降雨機率,溫度");
  assert.equal(u.searchParams.get("Authorization"), null);
  assert.equal(fcCall.init.headers.Authorization, "CWA-TEST-KEY");
});

test("/api/weather：觀測失敗時改用預報代碼與溫度", async () => {
  const { get } = setup({ obsFail: true, fc: { code: 18, wx: "雷陣雨", pop: 90, temp: 26 } });
  const r = await get("/api/weather?district=新興區");
  assert.equal(r.status, 200);
  assert.equal(r.body.state, "storm");
  assert.equal(r.body.temp, 26);
  assert.equal(r.body.obs, null);
});

test("/api/weather：10 分鐘內命中快取；過期後上游失敗時回傳舊資料（stale）", async () => {
  const s = setup();
  const r1 = await s.get("/api/weather?district=新興區");
  assert.equal(r1.body.cache, "miss");
  const n1 = s.fetchImpl.calls.length;
  s.now.advance(9 * 60_000);
  assert.equal((await s.get("/api/weather?district=新興區")).body.cache, "hit");
  assert.equal(s.fetchImpl.calls.length, n1);
  s.now.advance(2 * 60_000);
  s.env.CWA_API_KEY = "";
  const r3 = await s.get("/api/weather?district=新興區");
  assert.equal(r3.status, 200);
  assert.equal(r3.body.cache, "stale");
  assert.equal(r3.body.state, r1.body.state);
});

test("/api/weather：不是高雄行政區 400；未知路徑 404；非 GET 405", async () => {
  const { get, env } = setup();
  assert.equal((await get("/api/weather?district=大安區")).status, 400);
  assert.equal((await get("/api/nothing")).status, 404);
  const handle = createHandler({ fetchImpl: mockFetch([]) });
  const r = await handle(new Request("https://worker.test/api/weather", { method: "POST" }), env);
  assert.equal(r.status, 405);
});

test("KV 快取：expirationTtl 不低於 60 秒（KV 下限），沒有 KV 時直接呼叫上游", async () => {
  const now = clock();
  const kv = new MemoryKV(now);
  let n = 0;
  const r = await cached(kv, "k", 30, async () => ++n, { now });
  assert.equal(r.data, 1);
  assert.ok(kv.puts.every((p) => p.ttl >= 60));
  const r2 = await cached(null, "k", 30, async () => ++n, { now });
  assert.equal(r2.cache, "none");
  assert.equal(n, 2);
});
