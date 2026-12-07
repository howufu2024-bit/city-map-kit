// 到場集章同步 API 測試（GET /api/visits、POST /api/visits/merge）：未登入 401、合併規則（t 最早、s 補上、路線完成最早）、
// 各種驗證失敗、單次上限、使用者隔離、刪帳號清除、寫入速率限制。格式與規則對應 web/js/visits-core.js。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp } from "./app-helpers.mjs";
import { readFileSync } from "node:fs";

const T = Date.parse("2026-10-20T00:00:00Z");

test("未登入：GET /api/visits 與 POST /api/visits/merge 回 401", async () => {
  const a = await setupApp();
  assert.equal((await a.call("GET", "/api/visits")).status, 401);
  assert.equal((await a.call("POST", "/api/visits/merge", { body: { v: 1, visits: {}, routes: {} } })).status, 401);
});

test("GET 空紀錄、merge 新增、再 GET 相同；另一使用者看不到", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: c })).json, { v: 1, visits: {}, routes: {} });
  const body = { v: 1, visits: { "kh-0001": { t: T, s: "lunch" }, "kh-0002": { t: T + 500, s: "" } }, routes: { "day-yancheng": T + 900 } };
  const m = await a.call("POST", "/api/visits/merge", { cookie: c, body });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json, body);
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: c })).json, body);
  const bob = await a.loginAs("bob", "鮑伯");
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: bob })).json, { v: 1, visits: {}, routes: {} });
  // 空紀錄只回傳雲端內容
  assert.deepEqual((await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: {}, routes: {} } })).json, body);
});

test("合併：t 保留最早、s 非空補上舊的空值、兩邊都有值留較早那筆；路線完成時間保留最早", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const post = (visits, routes = {}) => a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits, routes } });
  await post({ "kh-0001": { t: T + 100, s: "" }, "kh-0002": { t: T + 100, s: "lunch" }, "kh-0003": { t: T + 100, s: "dinner" } }, { r1: T + 500, r2: T + 500 });
  const m = await post(
    { "kh-0001": { t: T + 300, s: "night" }, "kh-0002": { t: T + 300, s: "dinner" }, "kh-0003": { t: T + 50, s: "lunch" }, "kh-0004": { t: T + 7, s: "" } },
    { r1: T + 900, r2: T + 200, r3: T + 1 }
  );
  assert.deepEqual(m.json.visits, {
    "kh-0001": { t: T + 100, s: "night" }, // t 保留舊的較早，舊的 s 為空 -> 補上新值
    "kh-0002": { t: T + 100, s: "lunch" }, // 兩邊都有值：留較早那筆
    "kh-0003": { t: T + 50, s: "lunch" }, // 新的較早：用新的
    "kh-0004": { t: T + 7, s: "" },
  });
  assert.deepEqual(m.json.routes, { r1: T + 500, r2: T + 200, r3: T + 1 });
  // 較早的新值沒有 s：不蓋掉舊的 s
  const m2 = await post({ "kh-0003": { t: T + 10, s: "" } });
  assert.deepEqual(m2.json.visits["kh-0003"], { t: T + 10, s: "lunch" });
});

test("省略 s 視為空字串", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const m = await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: { "kh-0001": { t: T } }, routes: {} } });
  assert.deepEqual(m.json.visits["kh-0001"], { t: T, s: "" });
});

test("驗證失敗回 400 且不改動雲端", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const ok = (await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: { "kh-0001": { t: T, s: "lunch" } }, routes: {} } })).json;
  const bad = async (body, label) => {
    const r = await a.call("POST", "/api/visits/merge", { cookie: c, body });
    assert.equal(r.status, 400, label);
    assert.ok(typeof r.json.error === "string" && !/sql|stack|constraint/i.test(r.json.error), `${label} 錯誤訊息不洩漏細節`);
  };
  const v = (visits, routes = {}) => ({ v: 1, visits, routes });
  await bad({ v: 2, visits: {}, routes: {} }, "版本");
  await bad({ visits: {}, routes: {} }, "缺版本");
  await bad({ v: 1, visits: [], routes: {} }, "visits 是陣列");
  await bad({ v: 1, visits: {} }, "缺 routes");
  await bad(v({ "kh 0001": { t: T, s: "" } }), "壞 id");
  await bad(v({ "kh-0001": { t: Date.UTC(2026, 8, 30), s: "" } }), "時間早於 2026-10-01");
  await bad(v({ "kh-0001": { t: a.now() + 2 * 86400e3, s: "" } }), "時間晚於明天");
  await bad(v({ "kh-0001": { t: T + 0.5, s: "" } }), "t 非整數");
  await bad(v({ "kh-0001": { t: "x", s: "" } }), "t 非數字");
  await bad(v({ "kh-0001": null }), "項目為 null");
  await bad(v({ "kh-0001": { t: T, s: "brunch" } }), "壞時段");
  await bad(v({ "kh-0001": { t: T, s: 1 } }), "時段非字串");
  await bad(v({}, { Bad_Route: T }), "壞路線 id");
  await bad(v({}, { ["a".repeat(41)]: T }), "路線 id 過長");
  await bad(v({}, { "day-x": Date.UTC(2026, 8, 30) }), "路線時間過早");
  await bad(v({}, { "day-x": a.now() + 2 * 86400e3 }), "路線時間過晚");
  await bad(v({}, { "day-x": "1" }), "路線時間非數字");
  // __proto__ 作為 key（JSON.parse 會產生自有屬性）
  await bad(JSON.parse('{"v":1,"visits":{"__proto__":{"t":1}},"routes":{}}'), "visits __proto__");
  await bad(JSON.parse('{"v":1,"visits":{},"routes":{"__proto__":1}}'), "routes __proto__");
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: c })).json, ok, "驗證失敗不改動雲端");
  // 同一請求中有任一筆壞資料：整批不寫入
  await bad(v({ "kh-0002": { t: T, s: "" }, "kh-0003": { t: "x", s: "" } }), "混合壞資料");
  await bad(v({ "kh-9999": { t: 1, s: "" } }), "下架景點但時間格式錯誤仍整批 400");
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: c })).json, ok, "整批不寫入");
});

test("格式正確但不存在的景點（已下架）：略過該筆並列入 skipped，其他筆照寫", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const only = await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: { "kh-9999": { t: T, s: "" } }, routes: {} } });
  assert.equal(only.status, 200);
  assert.deepEqual(only.json, { v: 1, visits: {}, routes: {}, skipped: ["kh-9999"] });
  const m = await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: { "kh-0001": { t: T, s: "lunch" }, "kh-9998": { t: T, s: "" }, "kh-0002": { t: T + 5, s: "" } }, routes: { "day-x": T } } });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json, { v: 1, visits: { "kh-0001": { t: T, s: "lunch" }, "kh-0002": { t: T + 5, s: "" } }, routes: { "day-x": T }, skipped: ["kh-9998"] });
  const g = (await a.call("GET", "/api/visits", { cookie: c })).json;
  assert.equal(g.skipped, undefined, "GET 不帶 skipped");
  assert.deepEqual(Object.keys(g.visits).sort(), ["kh-0001", "kh-0002"]);
});

test("單次上限：景點 500 筆、路線 50 筆，超過回 400", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const routes = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`r-${i}`, T]));
  assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: {}, routes: routes(50) } })).status, 200);
  assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: {}, routes: routes(51) } })).status, 400);
  const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`kh-${i}`, { t: T, s: "" }]));
  const over = await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: many(501), routes: {} } });
  assert.equal(over.status, 400);
  assert.match(over.json.error, /500/);
});

test("主題路線（data/stamp-routes.json）與一日行程的路線 id 都能完成與同步：後端只驗證格式，不綁路線清單，不需改後端", async () => {
  const read = (f) => JSON.parse(readFileSync(new URL(`../../data/${f}`, import.meta.url), "utf8"));
  const themeIds = read("stamp-routes.json").routes.map((r) => r.id);
  const dayIds = read("itineraries.json").itineraries.map((r) => r.id);
  assert.equal(themeIds.length, 7);
  assert.equal(new Set([...themeIds, ...dayIds]).size, themeIds.length + dayIds.length, "主題路線與一日行程 id 不衝突");
  const a = await setupApp();
  const c = await a.loginAs();
  const routes = Object.fromEntries([...themeIds, ...dayIds].map((id, i) => [id, T + i]));
  const m = await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: {}, routes } });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json.routes, routes);
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: c })).json.routes, routes);
  // 再次送較晚時間不覆蓋較早的完成時間
  const later = Object.fromEntries(themeIds.map((id) => [id, T + 99999]));
  assert.deepEqual((await a.call("POST", "/api/visits/merge", { cookie: c, body: { v: 1, visits: {}, routes: later } })).json.routes, routes);
});

test("刪除帳號：visits 與 visit_routes 一併清除，其他使用者不受影響", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const bob = await a.loginAs("bob", "鮑伯");
  const body = { v: 1, visits: { "kh-0001": { t: T, s: "lunch" } }, routes: { "day-x": T } };
  await a.call("POST", "/api/visits/merge", { cookie: c, body });
  await a.call("POST", "/api/visits/merge", { cookie: bob, body });
  const me = (await a.call("GET", "/api/me", { cookie: c })).json;
  assert.equal((await a.call("DELETE", "/api/me", { cookie: c })).status, 200);
  const n = (t, id) => a.db.raw.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(id).n;
  assert.deepEqual([n("visits", me.id), n("visit_routes", me.id)], [0, 0]);
  assert.deepEqual((await a.call("GET", "/api/visits", { cookie: bob })).json, body);
});

test("寫入速率限制：visits/merge 與其他寫入共用每分鐘 60 次，第 61 次 429；GET 不受限", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const empty = { v: 1, visits: {}, routes: {} };
  for (let i = 0; i < 60; i++) assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, body: empty })).status, 200, `第 ${i + 1} 次`);
  assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, body: empty })).status, 429);
  assert.equal((await a.call("GET", "/api/visits", { cookie: c })).status, 200);
  a.now.advance(61e3);
  assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, body: empty })).status, 200);
});

test("沒有 Origin 的寫入請求被擋（403）", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.equal((await a.call("POST", "/api/visits/merge", { cookie: c, origin: null, body: { v: 1, visits: {}, routes: {} } })).status, 403);
});
