// node --test worker/：TDX 呼叫額度保護（budget.js）。LiveBoard 與 LivePosition 共用每日 140、每月 4,200 次的計數；
// 快取命中不計數；超過上限不呼叫上游，有舊快取回 stale（budget: "exceeded"）、沒有回 503；取 token 不計數。mock fetch 與記憶體版 KV，不發出真實請求。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../src/index.js";
import { TDX_TOKEN_URL } from "../src/transit.js";
import { TDX_DAILY_MAX, TDX_MONTHLY_MAX, usageKeys, reserveCall, readUsage } from "../src/budget.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";

// 模擬 Workers KV 的「同一個 key 每秒最多寫入 1 次」限制：同鍵 1 秒內再 put 就丟錯（假設：回 429）；失敗的 put 不寫入
class RateLimitedKV extends MemoryKV {
  constructor(clock) {
    super(clock);
    this.last = new Map();
    this.rejected = [];
  }
  async put(key, v, opts) {
    const t = this.clock();
    if (this.last.has(key) && t - this.last.get(key) < 1000) {
      this.rejected.push(key);
      throw new Error("KV put() limit exceeded for the same key (429)");
    }
    this.last.set(key, t);
    return super.put(key, v, opts);
  }
}

const T0 = Date.parse("2026-11-03T04:00:00Z"); // 台北 2026-11-03 12:00
const DAY = "tdx-usage:d:2026-11-03";
const MONTH = "tdx-usage:m:2026-11";
const KRTC = [{ LineID: "R", StationID: "R10", StationName: { Zh_tw: "美麗島" }, DestinationStationID: "R3", DestinationStationName: { Zh_tw: "小港" }, ServiceStatus: 0, EstimateTime: 3, UpdateTime: "2026-11-03T12:00:05+08:00" }];
const KLRT = [{ LineID: "C", StationID: "C13", StationName: { Zh_tw: "駁二蓬萊" }, DestinationStationID: "C1", DestinationStationName: { Zh_tw: "籬仔內" }, ServiceStatus: 0, EstimateTime: 7, UpdateTime: "2026-11-03T12:00:05+08:00" }];
const POS = [{ TripID: "C1-1", Direction: 0, TrainPosition: { PositionLat: 22.62, PositionLon: 120.28 } }];
const usage = (day, month) => ({ day, month, dayMax: 140, monthMax: 4200 });

function setup({ noKv = false } = {}) {
  const now = clock(T0);
  const kv = new MemoryKV(now);
  const env = { ...(noKv ? {} : { CACHE: kv }), TDX_CLIENT_ID: "test-id", TDX_CLIENT_SECRET: "test-secret" };
  const state = { status: 200 };
  const fetchImpl = mockFetch([
    [(u, i) => u === TDX_TOKEN_URL && i.method === "POST", () => ({ body: { access_token: "tok-1", expires_in: 86400 } })],
    [(u) => u.includes("/LiveBoard/KRTC"), () => (state.status === 200 ? { body: KRTC } : { status: state.status, body: "x" })],
    [(u) => u.includes("/LiveBoard/KLRT"), () => (state.status === 200 ? { body: KLRT } : { status: state.status, body: "x" })],
    [(u) => u.includes("/LivePosition/KLRT"), () => ({ body: POS })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const get = async (path) => {
    const r = await handle(new Request(`https://worker.test${path}`, { headers: { origin: "https://example.test" } }), env);
    return { status: r.status, body: await r.json(), headers: r.headers };
  };
  // 打到 TDX 資料 API 的次數（不含 token）
  const dataCalls = () => fetchImpl.calls.filter((c) => c.url !== TDX_TOKEN_URL).length;
  return { now, kv, env, state, fetchImpl, get, dataCalls };
}

test("上限常數：每日 140、每月 4,200（4,500 次的 105% 會停用，留餘裕）", () => {
  assert.equal(TDX_DAILY_MAX, 140);
  assert.equal(TDX_MONTHLY_MAX, 4200);
  assert.ok(TDX_MONTHLY_MAX < 4500);
});

test("用量鍵依台北時間（UTC+8）的日與月，跨日與跨月以台北午夜為界", () => {
  assert.deepEqual(usageKeys(Date.parse("2026-11-03T04:00:00Z")), { day: DAY, month: MONTH });
  assert.deepEqual(usageKeys(Date.parse("2026-11-03T15:59:59Z")), { day: DAY, month: MONTH });
  assert.deepEqual(usageKeys(Date.parse("2026-11-03T16:00:00Z")), { day: "tdx-usage:d:2026-11-04", month: MONTH });
  assert.deepEqual(usageKeys(Date.parse("2026-10-31T16:00:00Z")), { day: "tdx-usage:d:2026-11-01", month: MONTH });
  assert.deepEqual(usageKeys(Date.parse("2026-12-31T16:30:00Z")), { day: "tdx-usage:d:2027-01-01", month: "tdx-usage:m:2027-01" });
});

test("LiveBoard：未命中快取才計數並回 usage；命中不計數；取 token 不計數", async () => {
  const { get, kv, fetchImpl } = setup();
  const a = await get("/api/transit?system=KRTC");
  assert.equal(a.status, 200);
  assert.equal(a.body.cache, "miss");
  assert.deepEqual(a.body.usage, usage(1, 1));
  assert.equal(a.body.budget, undefined);
  assert.equal(await kv.get(DAY), "1");
  assert.equal(await kv.get(MONTH), "1");
  const b = await get("/api/transit?system=KRTC"); // 30 秒內命中
  assert.equal(b.body.cache, "hit");
  assert.deepEqual(b.body.usage, usage(1, 1));
  assert.equal(await kv.get(DAY), "1");
  // 換查另一個系統（KLRT 未命中）：只多算一次
  const c = await get("/api/transit?system=KLRT");
  assert.deepEqual(c.body.usage, usage(2, 2));
  assert.equal(fetchImpl.calls.filter((x) => x.url === TDX_TOKEN_URL).length, 1, "token 只取一次且不計入用量");
});

test("用量鍵的 expirationTtl 涵蓋該期間（日至少 2 天、月至少 31 天）", async () => {
  const { get, kv } = setup();
  await get("/api/transit?system=KRTC");
  const d = kv.puts.find((p) => p.key === DAY);
  const m = kv.puts.find((p) => p.key === MONTH);
  assert.ok(d.ttl >= 2 * 86400);
  assert.ok(m.ttl >= 31 * 86400);
});

test("LiveBoard 與 LivePosition 共用同一組計數", async () => {
  const { get } = setup();
  await get("/api/transit?system=KRTC");
  const p = await get("/api/transit/position");
  assert.equal(p.status, 200);
  assert.deepEqual(p.body.usage, usage(2, 2));
  const hit = await get("/api/transit/position");
  assert.equal(hit.body.cache, "hit");
  assert.equal(hit.body.usage.day, 2);
});

test("上游失敗也算一次（呼叫已經發出）", async () => {
  const { get, state, kv } = setup();
  state.status = 500;
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 502);
  assert.equal(await kv.get(DAY), "1");
});

test("每日上限：第 140 次放行，之後不呼叫上游；有舊快取回 stale 與 budget exceeded", async () => {
  const { get, kv, now, dataCalls } = setup();
  await kv.put(DAY, "138", { expirationTtl: 86400 });
  await get("/api/transit?system=KRTC"); // 第 139 次
  now.advance(31e3);
  const last = await get("/api/transit?system=KRTC"); // 第 140 次
  assert.equal(last.body.cache, "miss");
  assert.equal(last.body.usage.day, 140);
  assert.equal(last.body.budget, undefined);
  const before = dataCalls();
  now.advance(31e3);
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "stale");
  assert.equal(r.body.budget, "exceeded");
  assert.equal(r.body.usage.day, 140);
  assert.equal(r.body.usage.dayMax, 140);
  assert.equal(r.body.systems.KRTC[0].station, "R10", "回傳舊資料");
  assert.equal(dataCalls(), before, "不得呼叫上游");
  assert.equal(await kv.get(DAY), "140", "超限不再累加");
});

test("每日上限且沒有舊快取：503「今日即時資料額度已用完」，不呼叫上游、不洩漏 token，非 200 不被瀏覽器快取", async () => {
  const { get, kv, fetchImpl } = setup();
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  const r = await get("/api/transit?system=KLRT");
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "今日即時資料額度已用完");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(fetchImpl.calls.length, 0, "連 token 都不取");
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes("tok-1") && !text.includes("test-secret") && !text.includes("test-id"));
  const p = await get("/api/transit/position");
  assert.equal(p.status, 503);
  assert.equal(p.body.error, "今日即時資料額度已用完");
});

test("每月上限：訊息為本月；日計數未滿也擋", async () => {
  const { get, kv, fetchImpl } = setup();
  await kv.put(MONTH, "4200", { expirationTtl: 86400 * 35 });
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "本月即時資料額度已用完");
  assert.equal(fetchImpl.calls.length, 0);
});

test("隔日重置每日計數、每月計數延續；跨月重置每月計數", async () => {
  const { get, kv, now } = setup();
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  await kv.put(MONTH, "300", { expirationTtl: 86400 * 35 });
  assert.equal((await get("/api/transit?system=KRTC")).status, 503);
  now.advance(13 * 3600e3); // 台北 2026-11-04 01:00
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.usage, usage(1, 301));
  assert.equal(await kv.get("tdx-usage:d:2026-11-04"), "1");
  // 跨月：台北 2026-12-01 01:00
  now.advance(27 * 86400e3);
  const s = await get("/api/transit?system=KRTC");
  assert.deepEqual(s.body.usage, usage(1, 1));
  assert.equal(await kv.get("tdx-usage:m:2026-12"), "1");
});

test("超額期間命中快取的請求仍正常回應（命中不受額度影響）", async () => {
  const { get, kv } = setup();
  await get("/api/transit?system=KRTC");
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "hit");
  assert.equal(r.body.budget, undefined);
});

test("LivePosition：超限時有舊快取回 stale；raw 模式同樣不呼叫上游", async () => {
  const { get, kv, now, dataCalls } = setup();
  await get("/api/transit/position");
  now.advance(31e3);
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  const before = dataCalls();
  const r = await get("/api/transit/position");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "stale");
  assert.equal(r.body.budget, "exceeded");
  assert.equal(r.body.trains.length, 1);
  const raw = await get("/api/transit/position?raw=1");
  assert.deepEqual(raw.body, POS);
  assert.equal(dataCalls(), before);
});

test("沒有 KV 綁定時不擋也不拋錯（usage 全為 0）", async () => {
  const { get } = setup({ noKv: true });
  const r = await get("/api/transit?system=KRTC");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.usage, usage(0, 0));
});

test("reserveCall 與 readUsage：壞值當 0、超限不累加", async () => {
  const now = clock(T0);
  const kv = new MemoryKV(now);
  const env = { CACHE: kv };
  await kv.put(DAY, "abc", { expirationTtl: 86400 });
  assert.equal((await readUsage(env, T0)).day, 0);
  const a = await reserveCall(env, T0);
  assert.equal(a.ok, true);
  assert.equal(a.usage.day, 1);
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  const b = await reserveCall(env, T0);
  assert.deepEqual([b.ok, b.scope], [false, "day"]);
  assert.equal(await kv.get(DAY), "140");
});

test("reserveCall：用量鍵的 put 一律丟錯，仍回 ok 且不丟錯（計數允許漏算）", async () => {
  const now = clock(T0);
  const kv = new MemoryKV(now);
  kv.put = async () => {
    throw new Error("KV put() limit exceeded for the same key (429)");
  };
  const env = { CACHE: kv };
  const a = await reserveCall(env, T0);
  assert.equal(a.ok, true);
  assert.deepEqual(a.usage, usage(1, 1));
  // 同步丟錯的 put 也要吞掉
  kv.put = () => {
    throw new Error("sync failure");
  };
  const b = await reserveCall(env, T0);
  assert.equal(b.ok, true);
});

test("同鍵每秒 1 次寫入限制：哈瑪星同時請求 KRTC 與 KLRT，第二個系統的 put 被拒仍回 200 與資料", async () => {
  const now = clock(T0);
  const kv = new RateLimitedKV(now);
  const env = { CACHE: kv, TDX_CLIENT_ID: "test-id", TDX_CLIENT_SECRET: "test-secret" };
  const fetchImpl = mockFetch([
    [(u, i) => u === TDX_TOKEN_URL && i.method === "POST", () => ({ body: { access_token: "tok-1", expires_in: 86400 } })],
    [(u) => u.includes("/LiveBoard/KRTC"), () => ({ body: KRTC })],
    [(u) => u.includes("/LiveBoard/KLRT"), () => ({ body: KLRT })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const req = (s) => handle(new Request(`https://worker.test/api/transit?system=${s}`, { headers: { origin: "https://example.test" } }), env);
  const [a, b] = await Promise.all([req("KRTC"), req("KLRT")]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  const ja = await a.json();
  const jb = await b.json();
  assert.equal(ja.cache, "miss");
  assert.equal(jb.cache, "miss");
  assert.equal(ja.systems.KRTC[0].station, "R10");
  assert.equal(jb.systems.KLRT[0].station, "C13");
  assert.ok(kv.rejected.includes(DAY) || kv.rejected.includes(MONTH), "確認有觸發同鍵寫入被拒");
  // 兩個系統都有呼叫到上游（沒有因為計數寫入失敗而被擋）
  assert.equal(fetchImpl.calls.filter((c) => c.url !== TDX_TOKEN_URL).length, 2);
  // 一秒後再請求仍正常（寫入恢復）
  now.advance(31e3);
  const c = await req("KRTC");
  assert.equal(c.status, 200);
});

test("不帶 system、無快取：503，不呼叫上游（連 token 都不取）、計數不變", async () => {
  const { get, kv, fetchImpl } = setup();
  const r = await get("/api/transit");
  assert.equal(r.status, 503);
  assert.match(r.body.error, /system/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(await kv.get(DAY), null);
  assert.equal(await kv.get(MONTH), null);
  assert.equal(kv.puts.length, 0, "沒有任何 KV 寫入");
  // 只有一個系統有快取時，另一個沒有，仍是 503，且仍不呼叫上游
  await get("/api/transit?system=KRTC");
  const before = fetchImpl.calls.length;
  const half = await get("/api/transit");
  assert.equal(half.status, 503);
  assert.equal(fetchImpl.calls.length, before);
  assert.equal(await kv.get(DAY), "1");
});

test("不帶 system、有快取：回快取資料（兩個系統），上游 0 次、計數不變；過期的舊快取回 stale", async () => {
  const { get, kv, now, fetchImpl } = setup();
  await get("/api/transit?system=KRTC");
  await get("/api/transit?system=KLRT");
  const before = fetchImpl.calls.length;
  assert.equal(await kv.get(DAY), "2");
  const hit = await get("/api/transit");
  assert.equal(hit.status, 200);
  assert.equal(hit.body.cache, "hit");
  assert.equal(hit.body.systems.KRTC[0].station, "R10");
  assert.equal(hit.body.systems.KLRT[0].station, "C13");
  assert.deepEqual(hit.body.usage, usage(2, 2));
  assert.equal(hit.body.budget, undefined);
  assert.ok(hit.body.arrivals.R10 && hit.body.arrivals.C13);
  assert.equal(fetchImpl.calls.length, before);
  // 快取過期（超過 30 秒）：仍只回舊資料，不重抓
  now.advance(45e3);
  const old = await get("/api/transit");
  assert.equal(old.status, 200);
  assert.equal(old.body.cache, "stale");
  assert.equal(old.body.systems.KRTC[0].station, "R10");
  assert.equal(fetchImpl.calls.length, before);
  assert.equal(await kv.get(DAY), "2");
  // 額度用完時照樣回快取（不經額度檢查），不標 budget
  await kv.put(DAY, "140", { expirationTtl: 86400 });
  const full = await get("/api/transit");
  assert.equal(full.status, 200);
  assert.equal(full.body.budget, undefined);
});

// 不帶 system 時 cache 欄位由兩個系統合併（transit.js）：任一系統是 stale 就回 stale。
// 兩個系統的新舊靠「先後寫入」製造：先寫的那個在 45 秒後過期（超過 30 秒 TTL，舊資料仍留著），後寫的仍在 TTL 內。
test("不帶 system、KRTC 過期（舊快取還在）、KLRT 命中：整體 cache 為 stale，兩個系統資料都回傳，上游 0 次、計數不變", async () => {
  const { get, kv, now, fetchImpl } = setup();
  await get("/api/transit?system=KRTC");
  now.advance(45e3);
  await get("/api/transit?system=KLRT");
  const before = fetchImpl.calls.length;
  assert.equal(await kv.get(DAY), "2");
  const r = await get("/api/transit");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "stale");
  assert.equal(r.body.systems.KRTC[0].station, "R10");
  assert.equal(r.body.systems.KLRT[0].station, "C13");
  assert.ok(r.body.arrivals.R10 && r.body.arrivals.C13);
  assert.equal(r.body.budget, undefined);
  assert.equal(fetchImpl.calls.length, before);
  assert.equal(await kv.get(DAY), "2");
});

test("不帶 system、KRTC 命中、KLRT 過期（舊快取還在）：整體 cache 為 stale，兩個系統資料都回傳，上游 0 次、計數不變", async () => {
  const { get, kv, now, fetchImpl } = setup();
  await get("/api/transit?system=KLRT");
  now.advance(45e3);
  await get("/api/transit?system=KRTC");
  const before = fetchImpl.calls.length;
  assert.equal(await kv.get(DAY), "2");
  const r = await get("/api/transit");
  assert.equal(r.status, 200);
  assert.equal(r.body.cache, "stale");
  assert.equal(r.body.systems.KRTC[0].station, "R10");
  assert.equal(r.body.systems.KLRT[0].station, "C13");
  assert.ok(r.body.arrivals.R10 && r.body.arrivals.C13);
  assert.equal(r.body.budget, undefined);
  assert.equal(fetchImpl.calls.length, before);
  assert.equal(await kv.get(DAY), "2");
});

test("不帶 system、沒有 KV 綁定：503，不呼叫上游", async () => {
  const { get, fetchImpl } = setup({ noKv: true });
  const r = await get("/api/transit");
  assert.equal(r.status, 503);
  assert.equal(fetchImpl.calls.length, 0);
});

test("帶 system：行為不變（未命中呼叫上游並計數、命中不計數、小寫也接受）", async () => {
  const { get, kv, dataCalls } = setup();
  const a = await get("/api/transit?system=krtc");
  assert.equal(a.status, 200);
  assert.equal(a.body.cache, "miss");
  assert.deepEqual(a.body.usage, usage(1, 1));
  assert.equal(dataCalls(), 1);
  const b = await get("/api/transit?system=KRTC");
  assert.equal(b.body.cache, "hit");
  assert.equal(dataCalls(), 1);
  assert.equal(await kv.get(DAY), "1");
  assert.equal((await get("/api/transit?system=TRTC")).status, 400);
});

test("同鍵寫入被拒：同一系統快取過期瞬間的並行請求（快取與 token 的 put 都可能被拒）仍都回 200 與資料", async () => {
  const now = clock(T0);
  const kv = new RateLimitedKV(now);
  const env = { CACHE: kv, TDX_CLIENT_ID: "test-id", TDX_CLIENT_SECRET: "test-secret" };
  const fetchImpl = mockFetch([
    [(u, i) => u === TDX_TOKEN_URL && i.method === "POST", () => ({ body: { access_token: "tok-1", expires_in: 86400 } })],
    [(u) => u.includes("/LiveBoard/KRTC"), () => ({ body: KRTC })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const req = () => handle(new Request("https://worker.test/api/transit?system=KRTC", { headers: { origin: "https://example.test" } }), env);
  const rs = await Promise.all([req(), req(), req()]);
  for (const r of rs) {
    assert.equal(r.status, 200);
    assert.equal((await r.json()).systems.KRTC[0].station, "R10");
  }
  assert.ok(kv.rejected.length > 0, "確認有觸發同鍵寫入被拒");
});
