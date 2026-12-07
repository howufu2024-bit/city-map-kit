// node --test worker/：/api/transit/position（TDX 輕軌 LivePosition）的正規化、壞列丟棄、參數檢查、raw 模式、上游錯誤與 30 秒快取（mock fetch，不發出真實請求）
// 假設：依 Swagger，待實測校正。下面的 fixture 欄位名與值型態依 TDX Swagger 編寫，沒有真實回應可對照（匿名呼叫回 401，金鑰只在 Cloudflare secret）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../src/index.js";
import { TDX_TOKEN_URL } from "../src/transit.js";
import { compactPosition, extractRows, rateLimitHeaders, POSITION_TTL } from "../src/position.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";

const POS_URL = "/v2/Rail/Metro/LivePosition/KLRT";
const T0 = Date.parse("2026-11-03T04:00:00Z");

// 假設：依 Swagger，待實測校正
const POSITIONS = [
  { TripID: "C1-0710-1", Direction: 0, TrainPosition: { PositionLat: 22.6203, PositionLon: 120.2871 }, Speed: 32, Azimuth: 145.5, GPSTime: "2026-11-03T12:00:03+08:00", UpdateTime: "2026-11-03T12:00:05+08:00" },
  { TripID: "C1-0712-2", Direction: 1, TrainPosition: { PositionLat: 22.6112, PositionLon: 120.2823 }, Speed: 0, Azimuth: 320, GPSTime: "2026-11-03T12:00:01+08:00", UpdateTime: "2026-11-03T12:00:05+08:00" },
];
const RATE_HEADERS = { "x-ratelimit-limit": "5", "x-ratelimit-remaining": "3", "retry-after": "12", "x-request-id": "abc" };

function setup({ rows = POSITIONS, status = 200, headers = RATE_HEADERS, allowOrigin } = {}) {
  const now = clock(T0);
  const kv = new MemoryKV(now);
  const env = { CACHE: kv, TDX_CLIENT_ID: "test-id", TDX_CLIENT_SECRET: "test-secret", ...(allowOrigin ? { ALLOW_ORIGIN: allowOrigin } : {}) };
  const state = { rows, status };
  const fetchImpl = mockFetch([
    [(u, i) => u === TDX_TOKEN_URL && i.method === "POST", () => ({ body: { access_token: "tok-1", expires_in: 86400, token_type: "Bearer" } })],
    [(u) => u.includes(POS_URL), () => (state.status === 200 ? { body: state.rows, headers } : { status: state.status, body: "denied" })],
    [(u) => u.includes("/v2/Rail/Metro/LiveBoard/"), () => ({ body: [] })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const get = async (path, headers = { origin: "https://example.test" }) => {
    const r = await handle(new Request(`https://worker.test${path}`, { headers }), env);
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  const posCalls = () => fetchImpl.calls.filter((c) => c.url.includes(POS_URL));
  return { now, kv, env, state, fetchImpl, get, posCalls };
}

test("LivePosition 轉成精簡格式：欄位對應、上游狀態與額度標頭原文", async () => {
  const { get, fetchImpl } = setup();
  const r = await get("/api/transit/position?system=KLRT");
  assert.equal(r.status, 200);
  assert.equal(r.body.system, "KLRT");
  assert.equal(r.body.updated, T0);
  assert.equal(r.body.dropped, 0);
  assert.deepEqual(r.body.trains[0], { trip: "C1-0710-1", dir: 0, lat: 22.6203, lon: 120.2871, speed: 32, azimuth: 145.5, gpsTime: "2026-11-03T12:00:03+08:00", updateTime: "2026-11-03T12:00:05+08:00" });
  assert.equal(r.body.trains.length, 2);
  assert.equal(r.body.trains[1].dir, 1);
  assert.deepEqual(r.body.upstream, { status: 200, rateLimit: { "x-ratelimit-limit": "5", "x-ratelimit-remaining": "3", "retry-after": "12" } });
  assert.equal(r.headers.get("cache-control"), "public, max-age=15");
  // 帶 Bearer token、$format=JSON
  const call = fetchImpl.calls.find((c) => c.url.includes(POS_URL));
  assert.equal(call.init.headers.authorization, "Bearer tok-1");
  assert.ok(call.url.includes("%24format=JSON"));
});

test("省略 system 視為 KLRT；小寫也接受", async () => {
  const { get } = setup();
  assert.equal((await get("/api/transit/position")).body.system, "KLRT");
  assert.equal((await get("/api/transit/position?system=klrt")).body.system, "KLRT");
});

test("欄位缺漏給 null 不丟例外；經緯度不是有限數字的列丟掉並計入 dropped", async () => {
  const rows = [
    { TripID: "A", TrainPosition: { PositionLat: 22.6, PositionLon: 120.3 } }, // 只有座標
    { TripID: "B", Direction: 1, TrainPosition: { PositionLat: "22.61", PositionLon: "120.31" }, Speed: "15" }, // 數字字串
    { TripID: "C", TrainPosition: { PositionLat: null, PositionLon: 120.3 } },
    { TripID: "D", TrainPosition: { PositionLat: NaN, PositionLon: 120.3 } }, // JSON 序列化後為 null
    { TripID: "E", TrainPosition: { PositionLat: "", PositionLon: 120.3 } },
    { TripID: "F", TrainPosition: { PositionLat: "abc", PositionLon: 120.3 } },
    { TripID: "G" }, // 沒有 TrainPosition
    { TripID: "H", TrainPosition: { PositionLat: 22.6 } }, // 缺經度
    { TripID: "I", TrainPosition: { PositionLat: true, PositionLon: false } },
    null,
    "text",
    { TrainPosition: { PositionLat: 22.5, PositionLon: 120.2 }, TripID: 7 }, // TripID 為數字
  ];
  const { get } = setup({ rows });
  const r = await get("/api/transit/position");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.trains.map((t) => t.trip), ["A", "B", "7"]);
  assert.equal(r.body.dropped, 9);
  assert.deepEqual(r.body.trains[0], { trip: "A", dir: null, lat: 22.6, lon: 120.3, speed: null, azimuth: null, gpsTime: null, updateTime: null });
  assert.equal(r.body.trains[1].lat, 22.61);
  assert.equal(r.body.trains[1].speed, 15);
});

test("compactPosition、extractRows、rateLimitHeaders 單元", () => {
  assert.equal(compactPosition(undefined), null);
  assert.equal(compactPosition({ PositionLat: 22.6, PositionLon: 120.3 }).lat, 22.6); // 座標在列的頂層（假設：舊格式）
  assert.equal(compactPosition({ SrcUpdateTime: "x", TrainPosition: { PositionLat: 1, PositionLon: 2 } }).updateTime, "x");
  assert.deepEqual(extractRows([1]), [1]);
  assert.deepEqual(extractRows({ LivePositions: [2] }), [2]);
  assert.equal(extractRows({ a: 1 }), null);
  assert.equal(extractRows(null), null);
  assert.deepEqual(rateLimitHeaders(new Headers({ "X-RateLimit-Remaining": "1", "RateLimit-Reset": "9", "Retry-After": "3", "content-type": "x" })), { "x-ratelimit-remaining": "1", "ratelimit-reset": "9", "retry-after": "3" });
});

test("上游回傳物件包裝 { LivePositions: [...] } 也能正規化；非陣列且無 LivePositions 回 502", async () => {
  const a = setup({ rows: { UpdateTime: "x", LivePositions: POSITIONS } });
  assert.equal((await a.get("/api/transit/position")).body.trains.length, 2);
  const b = setup({ rows: { message: "weird" } });
  const r = await b.get("/api/transit/position");
  assert.equal(r.status, 502);
  assert.match(r.body.error, /不是陣列/);
});

test("上游空陣列（停駛時段）回空 trains，不是錯誤", async () => {
  const { get } = setup({ rows: [] });
  const r = await get("/api/transit/position");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.trains, []);
  assert.equal(r.body.dropped, 0);
});

test("非 KLRT 回 400，且不呼叫上游", async () => {
  const { get, fetchImpl } = setup();
  for (const s of ["KRTC", "XYZ", "KLRT,KRTC"]) {
    const r = await get(`/api/transit/position?system=${encodeURIComponent(s)}`);
    assert.equal(r.status, 400, s);
    assert.match(r.body.error, /KLRT/);
  }
  assert.equal(fetchImpl.calls.length, 0);
});

test("raw=1 回上游原始 JSON（含非陣列怪格式），不做正規化", async () => {
  const a = setup();
  const r = await a.get("/api/transit/position?system=KLRT&raw=1");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, POSITIONS);
  assert.equal(r.headers.get("cache-control"), "public, max-age=15");
  // 怪格式：raw 不驗證，原樣給出（供取樣時看實際長相）
  const odd = { UpdateTime: "x", Extra: [1, 2] };
  const b = setup({ rows: odd });
  assert.deepEqual((await b.get("/api/transit/position?raw=1")).body, odd);
  assert.equal((await b.get("/api/transit/position?raw=true")).status, 200);
});

test("上游 4xx、5xx 轉成 502，訊息不含 token 與金鑰", async () => {
  for (const status of [400, 403, 429, 500, 503]) {
    const { get, state } = setup();
    state.status = status;
    const r = await get("/api/transit/position");
    assert.equal(r.status, 502, String(status));
    assert.match(r.body.error, new RegExp(`LivePosition KLRT 失敗（${status}）`));
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes("tok-1") && !text.includes("test-secret") && !text.includes("test-id"), "不得洩漏 token 或金鑰");
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("上游 401 會清掉 KV 裡的 token；上游回非 JSON 為 502", async () => {
  const a = setup();
  await a.get("/api/transit?system=KLRT"); // 先用 LiveBoard 取得並快取 token（位置快取保持空，避免走 stale 回舊資料）
  assert.ok(await a.kv.get("tdx:token"));
  a.state.status = 401;
  const r = await a.get("/api/transit/position");
  assert.equal(r.status, 502);
  assert.equal(await a.kv.get("tdx:token"), null);

  const b = setup();
  b.state.rows = "<html>not json</html>";
  const r2 = await b.get("/api/transit/position");
  assert.equal(r2.status, 502);
  assert.match(r2.body.error, /不是 JSON/);
});

test("TDX 金鑰未設定回 503", async () => {
  const { env, get } = setup();
  delete env.TDX_CLIENT_SECRET;
  assert.equal((await get("/api/transit/position")).status, 503);
});

test("快取：30 秒內命中不再打上游；正規化與 raw 共用一份；過期後重取", async () => {
  const { get, posCalls, now, kv } = setup();
  const a = await get("/api/transit/position");
  assert.equal(a.body.cache, "miss");
  assert.equal(POSITION_TTL, 30);
  now.advance(29e3);
  const b = await get("/api/transit/position");
  assert.equal(b.body.cache, "hit");
  assert.equal(b.body.updated, T0, "命中時 updated 是上游取得時間，不是現在");
  assert.deepEqual(b.body.upstream, a.body.upstream, "命中時額度標頭沿用取得當時的值");
  const raw = await get("/api/transit/position?raw=1");
  assert.deepEqual(raw.body, POSITIONS);
  assert.equal(posCalls().length, 1);
  now.advance(2e3); // 共 31 秒
  const c = await get("/api/transit/position");
  assert.equal(c.body.cache, "miss");
  assert.equal(posCalls().length, 2);
  // 與 LiveBoard 的快取 key 分開
  await get("/api/transit?system=KLRT");
  const keys = kv.puts.map((p) => p.key);
  assert.ok(keys.includes("position:KLRT") && keys.includes("transit:KLRT"));
  assert.equal(posCalls().length, 2, "LiveBoard 請求不影響位置快取");
});

test("上游失敗且有過期快取：回舊資料並標示 stale", async () => {
  const { get, state, now } = setup();
  await get("/api/transit/position");
  now.advance(60e3);
  state.status = 500;
  const r = await get("/api/transit/position");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "stale");
  assert.equal(r.body.trains.length, 2);
  assert.equal(r.body.updated, T0);
});

test("CORS：名單內來源回明確來源；非 GET 回 405；OPTIONS 回 204", async () => {
  const { env, fetchImpl, now } = setup({ allowOrigin: "https://khmap.08009527.xyz" });
  const handle = createHandler({ fetchImpl, now });
  const ok = await handle(new Request("https://worker.test/api/transit/position", { headers: { origin: "https://khmap.08009527.xyz" } }), env);
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://khmap.08009527.xyz");
  const post = await handle(new Request("https://worker.test/api/transit/position", { method: "POST" }), env);
  assert.equal(post.status, 405);
  const opt = await handle(new Request("https://worker.test/api/transit/position", { method: "OPTIONS" }), env);
  assert.equal(opt.status, 204);
});
