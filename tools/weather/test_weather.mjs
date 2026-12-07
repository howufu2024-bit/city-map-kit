// 驗證天氣前端來源（web/js/weather-source.js）：本機不連線、逾時、CORS、HTTP 錯誤、格式壞、過期都退回示範天氣，不拋錯、不寫主控台。
// 用法：node --test tools/weather/test_weather.mjs（零依賴，Node 18+）
// 樣本：形狀取自 2026-10-28 從高雄站 Worker 的 /api/weather?district=新興區 取得的實際回應。
import test from "node:test";
import assert from "node:assert/strict";
// i18n.js 載入時讀 location.search，Node 沒有，先給一個中文頁面的替身
globalThis.location ??= { search: "", hostname: "localhost" };
const { normalizeWeather, isFresh, resolveWeatherUrl, obsClock, createCwaSource } = await import("../../web/js/weather-source.js");
const { WEATHER_TXT } = await import("../../web/js/i18n.js");

// 規格值刻意不從模組匯入，改壞模組才驗得出來
const MAX_AGE_SEC = 3600;
const CFG = { cwa: true, url: "https://demo-api.demo-account.workers.dev/api/weather" };
const NOW = Date.parse("2026-10-28T06:20:00Z");
const sample = (over = {}) => ({
  district: "新興區", state: "cloudy", temp: 25.8, pop: 0, desc: "晴", code: 1,
  obs: { station: "新興", temp: 25.8, weather: "多雲", time: "2026-10-28T14:10:00+08:00", nearby: false },
  updated: "2026-10-28T06:15:00.000Z", source: "cwa", cache: "miss", ...over,
});
const okFetch = (body) => async () => ({ ok: true, status: 200, json: async () => body });
const mk = (f, extra = {}) => createCwaSource({ url: CFG.url, district: "新興區", fetchImpl: f, now: () => NOW, timeout: 0.05, ...extra });

test("正規化：帶出測站、觀測時間、是否鄰近測站；格式不符丟例外", () => {
  const w = normalizeWeather(sample());
  assert.deepEqual([w.state, w.temp, w.pop, w.source, w.station, w.obsTime, w.nearby], ["cloudy", 25.8, 0, "cwa", "新興", "2026-10-28T14:10:00+08:00", false]);
  assert.equal(normalizeWeather(sample({ obs: { station: "鼓山", time: "t", nearby: true } })).nearby, true);
  assert.equal(normalizeWeather(sample({ obs: null })).station, "");
  assert.throws(() => normalizeWeather(sample({ state: "snow" })));
  assert.throws(() => normalizeWeather(null));
});

test("過期判斷：1 小時內新鮮，超過或沒有 updated 或時間在未來都不採用", () => {
  assert.equal(isFresh({ updated: "2026-10-28T06:15:00Z" }, NOW, MAX_AGE_SEC), true);
  assert.equal(isFresh({ updated: "2026-10-28T05:20:00Z" }, NOW, MAX_AGE_SEC), true);
  assert.equal(isFresh({ updated: "2026-10-28T05:19:00Z" }, NOW, MAX_AGE_SEC), false);
  assert.equal(isFresh({ updated: null }, NOW, MAX_AGE_SEC), false);
  assert.equal(isFresh({ updated: "亂碼" }, NOW, MAX_AGE_SEC), false);
  assert.equal(isFresh({ updated: "2026-10-28T09:00:00Z" }, NOW, MAX_AGE_SEC), false);
});

test("本機預設不連線，?live=1 才連，?weatherUrl= 只有本機接受；正式網域忽略覆寫", () => {
  const L = (h, s) => ({ hostname: h, search: s });
  assert.equal(resolveWeatherUrl(CFG, L("localhost", "")), null);
  assert.equal(resolveWeatherUrl(CFG, L("127.0.0.1", "?lang=en")), null);
  assert.equal(resolveWeatherUrl(CFG, L("localhost", "?live=1")), CFG.url);
  assert.equal(resolveWeatherUrl(CFG, L("localhost", "?live=1&weatherUrl=http://localhost:9/w")), "http://localhost:9/w");
  assert.equal(resolveWeatherUrl(CFG, L("khmap.08009527.xyz", "?weatherUrl=http://evil/w")), CFG.url);
  assert.equal(resolveWeatherUrl({ ...CFG, cwa: false }, L("khmap.08009527.xyz", "")), null);
});

test("觀測時間以台北時間顯示 HH:mm", () => {
  assert.equal(obsClock("2026-10-28T14:10:00+08:00"), "14:10");
  assert.equal(obsClock("2026-10-28T06:10:00Z"), "14:10");
  assert.equal(obsClock("壞"), "");
  assert.equal(obsClock(null), "");
});

test("CwaSource：正常回應通過", async () => {
  const w = await mk(okFetch(sample())).get();
  assert.equal(w.state, "cloudy");
});

test("CwaSource：HTTP 錯誤、網路／CORS 失敗、壞 JSON、壞格式、過期、逾時都丟例外（呼叫端退回示範）", async () => {
  const cases = {
    "HTTP 502": async () => ({ ok: false, status: 502, json: async () => ({}) }),
    "網路／CORS 失敗": async () => { throw new TypeError("Failed to fetch"); },
    "JSON 壞掉": async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token"); } }),
    "狀態不明": okFetch(sample({ state: "snow" })),
    "回應過期": okFetch(sample({ updated: "2026-10-28T01:00:00.000Z" })),
    "沒有 updated": okFetch(sample({ updated: undefined })),
    "逾時": (_u, init) => new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted")))),
  };
  for (const [name, f] of Object.entries(cases)) await assert.rejects(() => mk(f).get(), undefined, name);
});

test("中英字串", () => {
  assert.equal(WEATHER_TXT.cwa, "中央氣象署");
  assert.equal(WEATHER_TXT.obsAt("14:10"), "觀測 14:10");
  assert.equal(WEATHER_TXT.station("鼓山", true), "鄰近測站：鼓山");
  assert.equal(WEATHER_TXT.station("新興", false), "測站：新興");
});

test("測站英文名：對照表命中、帶「區」「站」尾字也命中、查不到退回原中文、空值回空字串", async () => {
  const { stationEn } = await import("../../web/js/weather-station-en.js");
  assert.equal(stationEn("高雄"), "Kaohsiung");
  assert.equal(stationEn("旗津"), "Cijin");
  assert.equal(stationEn("鳳山"), "Fongshan");
  assert.equal(stationEn("左營區"), "Zuoying");
  assert.equal(stationEn("某某站"), "某某站");
  assert.equal(stationEn(""), "");
  assert.equal(stationEn(null), "");
  assert.ok(!/[\u4e00-\u9fff]/.test(stationEn("新興")));
});
