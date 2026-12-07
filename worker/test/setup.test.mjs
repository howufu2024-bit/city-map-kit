// 開站清單與功能狀態端點測試（第 6 階段步驟 9）：/api/setup/status、/api/setup/ack、遷移 0007。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp, SITE } from "./app-helpers.mjs";
import { createHandler } from "../src/index.js";
import { makeD1, applyMigration } from "./d1.mjs";
import { fileURLToPath } from "node:url";

const IDS = ["admin", "site_identity", "map_preview", "poi10", "login", "keys", "visit", "legal"];
const FAKE = {
  SETUP_CODE: "SETUP-CODE-FIXTURE-20ch",
  CWA_API_KEY: "CWA-FIXTURE-KEY-VALUE",
  TDX_CLIENT_ID: "TDX-FIXTURE-ID-VALUE",
  TDX_CLIENT_SECRET: "TDX-FIXTURE-SECRET-VALUE",
  GITHUB_TOKEN: "GH-FIXTURE-TOKEN-VALUE",
  PUBLISH_TOKEN: "PUBLISH-FIXTURE-TOKEN-VALUE",
  TURNSTILE_SECRET_KEY: "TS-FIXTURE-SECRET-VALUE",
  AUTH_PASSWORD: "1",
  ADMIN_IDS: "mock:boss,line:Uhidden-admin-id",
};

// 用指定的 items.json 回應替身發請求（setupApp 的內建 fetch 沒有 items.json 路由）
const itemsFetch = (n, status = 200) => async (u) => {
  if (String(u) === `${SITE}/data/items.json`) return status === 200 ? new Response(JSON.stringify({ items: Array.from({ length: n }, (_, i) => ({ id: `x${i}` })) }), { status: 200, headers: { "content-type": "application/json" } }) : new Response("no", { status });
  return new Response("not mocked", { status: 599 });
};
async function call(a, method, path, { cookie, origin = "http://localhost:8940", body, fetchImpl } = {}) {
  const handle = createHandler({ fetchImpl: fetchImpl ?? itemsFetch(10), now: a.now, pbkdf2Iterations: 1000 });
  const headers = {};
  if (origin) headers.origin = origin;
  if (cookie) headers.cookie = cookie;
  let b;
  if (method === "POST") {
    headers["content-type"] = "application/json";
    b = JSON.stringify(body ?? {});
  }
  const res = await handle(new Request(`https://worker.test${path}`, { method, headers, body: b }), a.env);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  return { status: res.status, text, json };
}
const status = (a, cookie, o = {}) => call(a, "GET", "/api/setup/status", { cookie, ...o });
const ack = (a, cookie, body, o = {}) => call(a, "POST", "/api/setup/ack", { cookie, body, ...o });
const item = (r, id) => r.json.checklist.find((c) => c.id === id);

test("S1 未登入 401（GET 與 POST）", async () => {
  const a = await setupApp();
  assert.equal((await status(a)).status, 401);
  assert.equal((await ack(a, undefined, { item: "legal", done: true })).status, 401);
});

test("S2 非管理員 403（GET 與 POST）", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("alice", "愛麗絲");
  assert.equal((await status(a, cookie)).status, 403);
  assert.equal((await ack(a, cookie, { item: "legal", done: true })).status, 403);
});

test("S3 管理員 200，checklist 的 id 依序為八項，modules 為 10 個靜態模組，features 與城市設定相符", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  const r = await status(a, cookie);
  assert.equal(r.status, 200);
  assert.equal(r.json.version, 1);
  assert.deepEqual(r.json.checklist.map((c) => c.id), IDS);
  assert.equal(r.json.modules.length, 10);
  assert.ok(r.json.features.every((f) => f.id.startsWith("feature:")));
  assert.ok(r.json.features.length >= 1);
  assert.equal(r.json.migration_needed, false);
  assert.equal(typeof r.json.setup.code_open, "boolean");
  assert.equal(item(r, "admin").state, "done"); // ADMIN_IDS 非空
});

test("S4 只套用到 0006：GET 200 且 migration_needed 為 true，POST 503；套用 0007 後恢復", async () => {
  const a = await setupApp({ DB: makeD1("../migrations/", { upTo: "0006_password" }) });
  const cookie = await a.loginAs("boss", "老闆");
  const g = await status(a, cookie);
  assert.equal(g.status, 200);
  assert.equal(g.json.migration_needed, true);
  assert.deepEqual(g.json.checklist.map((c) => c.id), IDS);
  const p = await ack(a, cookie, { item: "legal", done: true });
  assert.equal(p.status, 503);
  assert.match(p.json.error, /0007/);
  applyMigration(a.env.DB.raw, fileURLToPath(new URL("../migrations/0007_setup.sql", import.meta.url)));
  assert.equal((await status(a, cookie)).json.migration_needed, false);
  assert.equal((await ack(a, cookie, { item: "legal", done: true })).status, 200);
});

test("S5 ack 驗證：未知項 400、done 非布林 400、無 Origin 或不在名單的 Origin 被擋、非 JSON 內容類型 415", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  assert.equal((await ack(a, cookie, { item: "poi10", done: true })).status, 400);
  assert.equal((await ack(a, cookie, { item: "nope", done: true })).status, 400);
  assert.equal((await ack(a, cookie, { done: true })).status, 400);
  assert.equal((await ack(a, cookie, { item: "legal", done: "yes" })).status, 400);
  assert.equal((await ack(a, cookie, { item: "legal", done: true }, { origin: null })).status, 403);
  assert.equal((await ack(a, cookie, { item: "legal", done: true }, { origin: "https://evil.test" })).status, 403);
  const handle = createHandler({ fetchImpl: itemsFetch(10), now: a.now });
  const r = await handle(new Request("https://worker.test/api/setup/ack", { method: "POST", headers: { origin: "http://localhost:8940", cookie, "content-type": "text/plain" }, body: "{}" }), a.env);
  assert.equal(r.status, 415);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM setup_ack").get().n, 0);
});

test("S6 ack 後 GET 該項為完成，取消後回到待辦，並寫稽核紀錄 setup.ack", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  assert.equal(item(await status(a, cookie), "site_identity").state, "todo");
  assert.equal(item(await status(a, cookie), "map_preview").state, "todo");
  assert.equal((await ack(a, cookie, { item: "site_identity", done: true })).status, 200);
  assert.equal((await ack(a, cookie, { item: "map_preview", done: true })).status, 200);
  assert.equal((await ack(a, cookie, { item: "legal", done: true })).status, 200);
  const r = await status(a, cookie);
  for (const id of ["site_identity", "map_preview", "legal"]) assert.equal(item(r, id).state, "done", id);
  assert.equal((await ack(a, cookie, { item: "legal", done: false })).status, 200);
  assert.equal(item(await status(a, cookie), "legal").state, "todo");
  const rows = a.db.raw.prepare("SELECT item, done, updated_by FROM setup_ack ORDER BY item").all();
  assert.equal(rows.length, 3);
  assert.equal(rows.find((x) => x.item === "legal").done, 0);
  assert.ok(rows.every((x) => typeof x.updated_by === "string" && x.updated_by));
  const logs = a.db.raw.prepare("SELECT action, target FROM audit_log WHERE action = 'setup.ack' ORDER BY id").all();
  assert.equal(logs.length, 4);
  assert.deepEqual(logs.map((x) => x.target), ["site_identity", "map_preview", "legal", "legal"]);
});

test("S7 回應不含任何金鑰值或 ADMIN_IDS 內容（GET、ack 回應與錯誤回應）", async () => {
  const a = await setupApp(FAKE);
  const cookie = await a.loginAs("boss", "老闆");
  const outs = [await status(a, cookie), await ack(a, cookie, { item: "legal", done: true }), await ack(a, cookie, { item: "bad", done: true }), await status(a, undefined)];
  for (const r of outs) {
    for (const v of [...Object.values(FAKE).filter((x) => x.length > 5), "Uhidden-admin-id", "line-secret-test", "google-secret-test"]) assert.ok(!r.text.includes(v), `回應含 ${v.slice(0, 12)}…`);
  }
  const g = outs[0].json;
  const mods = Object.fromEntries(g.modules.map((m) => [m.id, m]));
  assert.equal(mods.setup_code.state, "on");
  assert.equal(mods.weather.state, "on");
  assert.equal(mods.transit.state, "on");
  assert.equal(mods.password.state, "on");
  assert.equal(mods.publish.state, "off"); // 無 GITHUB_REPO：條件不成立
});

test("S8 auth_settings.updated_at 為 0 時 login 未完成，改為正數後完成", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  assert.equal(item(await status(a, cookie), "login").state, "todo");
  a.db.raw.prepare("UPDATE auth_settings SET updated_at = 12345 WHERE id = 1").run();
  assert.equal(item(await status(a, cookie), "login").state, "done");
});

test("S9 items 抓取：9 筆為待辦、10 筆為完成；抓不到為 unknown；沒有 SITE_ORIGIN 為 unknown", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  const nine = item(await status(a, cookie, { fetchImpl: itemsFetch(9) }), "poi10");
  assert.equal(nine.state, "todo");
  assert.match(nine.note, /9/);
  assert.equal(item(await status(a, cookie, { fetchImpl: itemsFetch(10) }), "poi10").state, "done");
  assert.equal(item(await status(a, cookie, { fetchImpl: itemsFetch(0, 500) }), "poi10").state, "unknown");
  assert.equal(item(await status(a, cookie, { fetchImpl: async () => { throw new Error("net"); } }), "poi10").state, "unknown");
  const b = await setupApp({ SITE_ORIGIN: "" });
  const cb = await b.loginAs("boss", "老闆");
  assert.equal(item(await status(b, cb), "poi10").state, "unknown");
});

test("S10 資料庫有 role 為 admin 的使用者時 admin 項完成；ADMIN_IDS 為空且無 admin 時為待辦", async () => {
  const a = await setupApp({ ADMIN_IDS: "mock:boss" });
  const cookie = await a.loginAs("boss", "老闆");
  a.env.ADMIN_IDS = "";
  // ADMIN_IDS 清空後 boss 不再是管理者：改以資料庫 role 提升
  a.db.raw.prepare("UPDATE users SET role = 'admin' WHERE provider = 'mock' AND provider_sub = 'boss'").run();
  const r = await status(a, cookie);
  assert.equal(r.status, 200);
  assert.equal(item(r, "admin").state, "done");
  a.db.raw.prepare("UPDATE users SET role = 'member'").run();
  assert.equal((await status(a, cookie)).status, 403);
});

test("S11 串門子項：開關開且已加入 1 站為完成", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  assert.equal(item(await status(a, cookie), "visit").state, "todo");
  a.db.raw.prepare("INSERT INTO visit_settings (id, enabled, updated_at) VALUES (1, 1, 1)").run();
  a.db.raw.prepare("INSERT INTO visit_joined (site_url, card, joined_at) VALUES ('https://x.test/', '{}', 1)").run();
  assert.equal(item(await status(a, cookie), "visit").state, "done");
});

test("S12 方法限制：status 只接受 GET、ack 只接受 POST；未知的 /api/setup 路徑 404", async () => {
  const a = await setupApp();
  const cookie = await a.loginAs("boss", "老闆");
  assert.equal((await call(a, "POST", "/api/setup/status", { cookie, body: {} })).status, 405);
  assert.equal((await call(a, "GET", "/api/setup/ack", { cookie })).status, 405);
  assert.equal((await call(a, "GET", "/api/setup/nope", { cookie })).status, 404);
});

test("S13 遷移 0007 只新增 setup_ack：套用前後既有資料表結構與資料不變", () => {
  const d1 = makeD1("../migrations/", { upTo: "0006_password" });
  const db = d1.raw;
  const snap = () => Object.fromEntries(db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r) => [r.name, r.sql]));
  const before = snap();
  applyMigration(db, fileURLToPath(new URL("../migrations/0007_setup.sql", import.meta.url)));
  const after = snap();
  for (const [k, v] of Object.entries(before)) assert.equal(after[k], v, k);
  assert.deepEqual(Object.keys(after).filter((k) => !(k in before)), ["setup_ack"]);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
