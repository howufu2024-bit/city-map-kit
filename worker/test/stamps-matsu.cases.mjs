// 連江縣設定下的集章同步案例。不以 *.test.mjs 命名，一般 node --test test/*.test.mjs 不會載入；
// 由 api.test.mjs 組出連江縣的 worker 目錄（city.js 換成連江縣設定）後在該目錄內執行。
// 連江縣的集章單位是島（塊），行政區是 4 鄉：集章同步須接受島名、拒絕鄉名與未知名。
import test from "node:test";
import assert from "node:assert/strict";
import { setupApp } from "./app-helpers.mjs";
import { CITY } from "../src/city.js";
import { STAMP_KEYS } from "../src/api-user.js";

const ISLANDS = ["南竿", "北竿", "高登", "大坵", "亮島", "東莒", "西莒", "東引"];
const T = Date.parse("2026-10-01T00:00:00Z");

test("連江縣 CITY：stamp_districts 為 8 島，STAMP_KEYS 等於它、不等於 4 鄉行政區", () => {
  assert.deepEqual(CITY.stamp_districts, ISLANDS);
  assert.deepEqual(STAMP_KEYS, ISLANDS);
  assert.deepEqual(CITY.admin.districts, ["南竿鄉", "北竿鄉", "莒光鄉", "東引鄉"]);
});

test("塊名可同步：回 200，同島取較早的 t，8 島一次全收，GET 與合併回傳相同", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, { v: 1, stamps: {} });
  const m1 = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 南竿: { t: T + 100, q: "q-nangan-1" }, 東引: { t: T + 300, q: "q-dongyin-2" } } } });
  assert.equal(m1.status, 200);
  assert.deepEqual(m1.json, { v: 1, stamps: { 南竿: { t: T + 100, q: "q-nangan-1" }, 東引: { t: T + 300, q: "q-dongyin-2" } } });
  const m2 = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 南竿: { t: T + 500, q: "late" }, 東引: { t: T + 50, q: "early" } } } });
  assert.equal(m2.status, 200);
  assert.deepEqual(m2.json.stamps, { 南竿: { t: T + 100, q: "q-nangan-1" }, 東引: { t: T + 50, q: "early" } });
  const all = Object.fromEntries(ISLANDS.map((n, i) => [n, { t: T + i, q: "" }]));
  const m3 = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: all } });
  assert.equal(m3.status, 200);
  assert.deepEqual(Object.keys(m3.json.stamps).sort(), [...ISLANDS].sort());
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, m3.json);
});

test("非集章單位的名稱回 400：鄉名、未知名、高雄區名，且不改動雲端", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const ok = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 北竿: { t: T, q: "" } } } });
  assert.equal(ok.status, 200);
  for (const name of ["南竿鄉", "北竿鄉", "莒光鄉", "東引鄉", "火星", "新興區"]) {
    const r = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 北竿: { t: T + 1, q: "" }, [name]: { t: T, q: "" } } } });
    assert.equal(r.status, 400, name);
    assert.match(r.json.error ?? JSON.stringify(r.json), /不是連江縣的行政區/, name);
  }
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, ok.json, "驗證失敗不改動雲端");
});

test("數量上限等於集章單位數 8：9 筆回 400，8 筆通過", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const eight = Object.fromEntries(ISLANDS.map((n) => [n, { t: T, q: "" }]));
  assert.equal((await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: eight } })).status, 200);
  const nine = { ...eight, 南竿鄉: { t: T, q: "" } };
  const r = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: nine } });
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.json), /集章數量超過/);
});
