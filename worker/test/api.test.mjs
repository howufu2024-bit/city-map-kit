// 使用者 API 測試：401／403／驗證錯誤／成功、Origin 與 CORS、速率限制、集章合併、分享行程、管理者審核、env.DB 不存在時的 503。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp, ORIGIN } from "./app-helpers.mjs";
import { createHandler } from "../src/index.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";
import { TDX_TOKEN_URL } from "../src/transit.js";

const SUB = { name: "老王麵店", address: "高雄市前金區中正四路 1 號", category: "noodle", note: "湯頭清甜", source_url: "https://maps.app.goo.gl/abc123" };
const TRIP = { title: "駁二半日", stops: [{ poi: "kh-0001", arrive: "10:00", stay: 60 }, { poi: "kh-0002" }] };

test("未登入：所有需登入的端點回 401；管理者端點未登入也是 401", async () => {
  const a = await setupApp();
  const reqs = [
    ["GET", "/api/me"], ["DELETE", "/api/me"], ["POST", "/api/submissions"], ["GET", "/api/submissions/mine"], ["DELETE", "/api/submissions/x"],
    ["GET", "/api/favorites"], ["PUT", "/api/favorites/kh-0001"], ["DELETE", "/api/favorites/kh-0001"], ["GET", "/api/stamps"], ["POST", "/api/stamps/merge"],
    ["POST", "/api/trips"], ["GET", "/api/trips/mine"], ["PUT", "/api/trips/x"], ["DELETE", "/api/trips/x"], ["POST", "/api/trips/x/publish-request"],
    ["GET", "/api/admin/submissions"], ["POST", "/api/admin/submissions/x/approve"], ["GET", "/api/admin/trips"], ["POST", "/api/admin/trips/x/approve"],
  ];
  for (const [m, p] of reqs) assert.equal((await a.call(m, p)).status, 401, `${m} ${p}`);
});

test("Origin 檢查：改變狀態的請求缺 Origin、Origin 錯誤回 403；正確放行；GET 不要求 Origin", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  for (const [m, p] of [["POST", "/api/submissions"], ["PUT", "/api/favorites/kh-0001"], ["DELETE", "/api/favorites/kh-0001"], ["POST", "/api/stamps/merge"]]) {
    assert.equal((await a.call(m, p, { cookie: c, origin: null, body: SUB })).status, 403, `缺 Origin ${m} ${p}`);
    assert.equal((await a.call(m, p, { cookie: c, origin: "https://evil.example", body: SUB })).status, 403, `錯 Origin ${m} ${p}`);
  }
  assert.equal((await a.call("PUT", "/api/favorites/kh-0001", { cookie: c })).status, 200);
  assert.equal((await a.call("GET", "/api/favorites", { cookie: c, origin: null })).status, 200);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM submissions").get().n, 0);
});

test("Content-Type 必須是 application/json（POST、PUT）；JSON 壞掉或不是物件為 400；DELETE 不需 body", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c, ct: "text/plain", body: SUB })).status, 415);
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c, ct: "application/x-www-form-urlencoded", body: SUB })).status, 415);
  const raw = (body) => a.handle(new Request("https://worker.test/api/submissions", { method: "POST", headers: { origin: ORIGIN, cookie: c, "content-type": "application/json; charset=utf-8" }, body }), a.env);
  assert.equal((await raw("{壞掉")).status, 400);
  assert.equal((await raw("[1,2]")).status, 400);
  assert.equal((await raw(JSON.stringify(SUB))).status, 201);
  assert.equal((await a.call("DELETE", "/api/favorites/kh-0001", { cookie: c })).status, 200);
});

test("CORS：名單內來源回明確來源與 credentials（不是 *）；名單外不回 allow-origin；預檢列出方法與標頭", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const ok = await a.call("GET", "/api/me", { cookie: c, origin: ORIGIN });
  assert.equal(ok.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(ok.headers.get("access-control-allow-credentials"), "true");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const bad = await a.call("GET", "/api/me", { cookie: c, origin: "https://evil.example" });
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
  assert.equal(bad.headers.get("access-control-allow-credentials"), null);
  const pre = await a.call("OPTIONS", "/api/trips", { origin: ORIGIN });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(pre.headers.get("access-control-allow-methods"), "GET, POST, PUT, DELETE, OPTIONS");
  assert.equal(pre.headers.get("access-control-allow-headers"), "content-type");
  // 錯誤回應也帶 CORS，前端才讀得到訊息
  const e401 = await a.call("GET", "/api/me", { origin: ORIGIN });
  assert.equal(e401.status, 401);
  assert.equal(e401.headers.get("access-control-allow-origin"), ORIGIN);
  // ALLOW_ORIGIN 設成 * 時，新端點不放行任何來源
  const star = await setupApp({ ALLOW_ORIGIN: "*" });
  const cs = await star.loginAs();
  assert.equal((await star.call("GET", "/api/me", { cookie: cs, origin: ORIGIN })).headers.get("access-control-allow-origin"), null);
});

test("投稿：成功、欄位驗證、控制字元清除、SQL 注入字串原樣存入", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const r = await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, name: "老王\u0000麵\n店" } });
  assert.equal(r.status, 201);
  assert.equal(r.json.name, "老王麵店");
  assert.equal(r.json.status, "pending");
  assert.equal(r.json.user_id, undefined);
  const bads = {
    缺店名: { ...SUB, name: "" },
    店名過長: { ...SUB, name: "店".repeat(61) },
    缺地址: { ...SUB, address: undefined },
    分類不在清單: { ...SUB, category: "spaceship" },
    缺分類: { ...SUB, category: undefined },
    缺來源: { ...SUB, source_url: undefined },
    來源是http: { ...SUB, source_url: "http://example.com/a" },
    來源是javascript: { ...SUB, source_url: "javascript:alert(1)" },
    來源是localhost: { ...SUB, source_url: "https://localhost/a" },
    來源是IP: { ...SUB, source_url: "https://10.0.0.1/a" },
    來源含帳密: { ...SUB, source_url: "https://u:p@example.com/a" },
    來源過長: { ...SUB, source_url: "https://example.com/" + "a".repeat(500) },
    推薦過長: { ...SUB, note: "好".repeat(201) },
    店名不是字串: { ...SUB, name: 123 },
  };
  for (const [label, body] of Object.entries(bads)) assert.equal((await a.call("POST", "/api/submissions", { cookie: c, body })).status, 400, label);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM submissions").get().n, 1);
  const inj = await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, name: "x'); DROP TABLE users;--" } });
  assert.equal(inj.status, 201);
  assert.equal(inj.json.name, "x'); DROP TABLE users;--");
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
  // 一般網址（非 Google 地圖）也接受
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, note: undefined, source_url: "https://shop.example.com/about" } })).status, 201);
});

test("投稿：每人每日最多 5 筆（第 6 筆 429，刪除不退額度，隔天重新計算）；只能看到自己的", async () => {
  const a = await setupApp();
  const c = await a.loginAs("alice");
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, name: `店${i}` } })).json.id);
  const over = await a.call("POST", "/api/submissions", { cookie: c, body: SUB });
  assert.equal(over.status, 429);
  assert.match(over.json.error, /每日最多/);
  await a.call("DELETE", `/api/submissions/${ids[0]}`, { cookie: c });
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c, body: SUB })).status, 429, "刪除不退額度");
  const bob = await a.loginAs("bob");
  assert.equal((await a.call("POST", "/api/submissions", { cookie: bob, body: SUB })).status, 201, "別人不受影響");
  a.now.advance(24 * 3600e3 + 1000);
  const c2 = await a.loginAs("alice");
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c2, body: SUB })).status, 201);
  const mine = await a.call("GET", "/api/submissions/mine", { cookie: c2 });
  assert.equal(mine.json.submissions.length, 5);
  assert.ok(mine.json.submissions.every((s) => s.id !== undefined && s.user_id === undefined));
  const bobs = await a.call("GET", "/api/submissions/mine", { cookie: bob });
  assert.equal(bobs.json.submissions.length, 1);
});

test("投稿刪除：只限擁有者且 pending；別人 403、已審核 409、不存在 404", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice");
  const bob = await a.loginAs("bob");
  const id = (await a.call("POST", "/api/submissions", { cookie: alice, body: SUB })).json.id;
  assert.equal((await a.call("DELETE", `/api/submissions/${id}`, { cookie: bob })).status, 403);
  assert.equal((await a.call("DELETE", "/api/submissions/nope", { cookie: alice })).status, 404);
  const boss = await a.loginAs("boss");
  await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss });
  assert.equal((await a.call("DELETE", `/api/submissions/${id}`, { cookie: alice })).status, 409);
  const id2 = (await a.call("POST", "/api/submissions", { cookie: alice, body: SUB })).json.id;
  assert.equal((await a.call("DELETE", `/api/submissions/${id2}`, { cookie: alice })).status, 200);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM submissions WHERE id = ?").get(id2).n, 0);
});

test("收藏：加入（可重複）、列出、移除；不存在的景點 404；代碼格式錯 400；景點清單向主站取得並快取", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.equal((await a.call("PUT", "/api/favorites/kh-0001", { cookie: c })).status, 200);
  assert.equal((await a.call("PUT", "/api/favorites/kh-0001", { cookie: c })).status, 200);
  assert.equal((await a.call("PUT", "/api/favorites/kh-0003", { cookie: c })).status, 200);
  assert.equal((await a.call("PUT", "/api/favorites/kh-9999", { cookie: c })).status, 404);
  assert.equal((await a.call("PUT", "/api/favorites/bad%20id", { cookie: c })).status, 400);
  const list = await a.call("GET", "/api/favorites", { cookie: c });
  assert.deepEqual(list.json.favorites.map((f) => f.poi).sort(), ["kh-0001", "kh-0003"]);
  assert.equal((await a.call("DELETE", "/api/favorites/kh-0001", { cookie: c })).status, 200);
  assert.deepEqual((await a.call("GET", "/api/favorites", { cookie: c })).json.favorites.map((f) => f.poi), ["kh-0003"]);
  const bob = await a.loginAs("bob");
  assert.deepEqual((await a.call("GET", "/api/favorites", { cookie: bob })).json.favorites, []);
  assert.equal(a.fetchImpl.calls.filter((x) => x.url.endsWith("/data/poi/poi-scene.json")).length, 1, "KV 快取 1 小時");
  a.now.advance(3601e3);
  await a.call("PUT", "/api/favorites/kh-0002", { cookie: c });
  assert.equal(a.fetchImpl.calls.filter((x) => x.url.endsWith("/data/poi/poi-scene.json")).length, 2);
});

test("景點清單取不到：收藏回 503 且訊息不洩漏內部細節；沒設 SITE_ORIGIN 也是 503", async () => {
  const a = await setupApp({ SITE_ORIGIN: "https://down.test" });
  const c = await a.loginAs();
  const r = await a.call("PUT", "/api/favorites/kh-0001", { cookie: c });
  assert.equal(r.status, 503);
  assert.ok(!/599|not mocked|down\.test/.test(JSON.stringify(r.json)));
  const none = await setupApp({ SITE_ORIGIN: undefined });
  assert.equal((await none.call("POST", "/api/trips", { cookie: await none.loginAs(), body: TRIP })).status, 503);
});

test("集章合併：同區取較早的 t、新區加入、較晚的不覆蓋；回傳與 stamps-core 相同格式；驗證輸入", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, { v: 1, stamps: {} });
  const T = Date.parse("2026-10-01T00:00:00Z");
  const m1 = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 新興區: { t: T + 100, q: "a" }, 前金區: { t: T + 300, q: "b" } } } });
  assert.deepEqual(m1.json, { v: 1, stamps: { 新興區: { t: T + 100, q: "a" }, 前金區: { t: T + 300, q: "b" } } });
  const m2 = await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 新興區: { t: T + 500, q: "late" }, 前金區: { t: T + 50, q: "early" }, 鼓山區: { t: T + 7, q: "" } } } });
  assert.deepEqual(m2.json.stamps, { 新興區: { t: T + 100, q: "a" }, 前金區: { t: T + 50, q: "early" }, 鼓山區: { t: T + 7, q: "" } });
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, m2.json);
  assert.deepEqual((await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: {} } })).json, m2.json, "空紀錄只回傳雲端內容");
  const bob = await a.loginAs("bob");
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: bob })).json.stamps, {});
  const bad = (body) => a.call("POST", "/api/stamps/merge", { cookie: c, body });
  assert.equal((await bad({ v: 2, stamps: {} })).status, 400);
  assert.equal((await bad({ stamps: {} })).status, 400);
  assert.equal((await bad({ v: 1, stamps: [] })).status, 400);
  assert.equal((await bad({ v: 1, stamps: { 火星區: { t: T, q: "" } } })).status, 400);
  assert.equal((await bad({ v: 1, stamps: { 新興區: { t: "x", q: "" } } })).status, 400);
  assert.equal((await bad({ v: 1, stamps: { 新興區: { t: -1, q: "" } } })).status, 400);
  assert.equal((await bad({ v: 1, stamps: { 新興區: { t: T, q: "q".repeat(41) } } })).status, 400);
  assert.deepEqual((await a.call("GET", "/api/stamps", { cookie: c })).json, m2.json, "驗證失敗不改動雲端");
});

test("行程：建立、驗證、列出、修改（改內容回到僅連結）、刪除；別人 403", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice");
  const bob = await a.loginAs("bob");
  const r = await a.call("POST", "/api/trips", { cookie: alice, body: TRIP });
  assert.equal(r.status, 201);
  assert.equal(r.json.visibility, "link");
  assert.match(r.json.share_token, /^[A-Za-z0-9_-]{20,}$/);
  assert.deepEqual(r.json.stops, TRIP.stops);
  const bads = {
    沒有站點: { ...TRIP, stops: [] },
    十三站: { ...TRIP, stops: Array.from({ length: 13 }, () => ({ poi: "kh-0001" })) },
    景點不存在: { ...TRIP, stops: [{ poi: "kh-9999" }] },
    站點不是物件: { ...TRIP, stops: ["kh-0001"] },
    抵達時間格式錯: { ...TRIP, stops: [{ poi: "kh-0001", arrive: "25:00" }] },
    停留不是整數: { ...TRIP, stops: [{ poi: "kh-0001", stay: 1.5 }] },
    停留太短: { ...TRIP, stops: [{ poi: "kh-0001", stay: 1 }] },
    缺名稱: { ...TRIP, title: "  " },
    名稱過長: { ...TRIP, title: "行".repeat(51) },
    stops不是陣列: { ...TRIP, stops: "kh-0001" },
  };
  for (const [label, body] of Object.entries(bads)) assert.equal((await a.call("POST", "/api/trips", { cookie: alice, body })).status, 400, label);
  assert.equal((await a.call("POST", "/api/trips", { cookie: alice, body: { ...TRIP, stops: Array.from({ length: 12 }, () => ({ poi: "kh-0004" })) } })).status, 201);

  assert.equal((await a.call("GET", "/api/trips/mine", { cookie: alice })).json.trips.length, 2);
  assert.equal((await a.call("GET", "/api/trips/mine", { cookie: bob })).json.trips.length, 0);
  assert.equal((await a.call("PUT", `/api/trips/${r.json.id}`, { cookie: bob, body: TRIP })).status, 403);
  assert.equal((await a.call("DELETE", `/api/trips/${r.json.id}`, { cookie: bob })).status, 403);
  assert.equal((await a.call("POST", `/api/trips/${r.json.id}/publish-request`, { cookie: bob })).status, 403);
  assert.equal((await a.call("PUT", "/api/trips/nope", { cookie: alice, body: TRIP })).status, 404);

  await a.call("POST", `/api/trips/${r.json.id}/publish-request`, { cookie: alice });
  const up = await a.call("PUT", `/api/trips/${r.json.id}`, { cookie: alice, body: { title: "改名", stops: [{ poi: "kh-0003" }] } });
  assert.equal(up.status, 200);
  assert.deepEqual([up.json.title, up.json.visibility, up.json.share_token], ["改名", "link", r.json.share_token]);
  assert.equal((await a.call("PUT", `/api/trips/${r.json.id}`, { cookie: alice, body: { title: "x", stops: [] } })).status, 400);
  assert.equal((await a.call("DELETE", `/api/trips/${r.json.id}`, { cookie: alice })).status, 200);
  assert.equal((await a.call("GET", "/api/trips/mine", { cookie: alice })).json.trips.length, 1);
});

test("行程：每人最多 20 個", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  for (let i = 0; i < 20; i++) assert.equal((await a.call("POST", "/api/trips", { cookie: c, body: { ...TRIP, title: `t${i}` } })).status, 201, `第 ${i + 1} 個`);
  assert.equal((await a.call("POST", "/api/trips", { cookie: c, body: TRIP })).status, 409);
});

test("分享行程：不需登入即可讀；回應不含擁有者 id，只有顯示名稱；noindex；link、pending、public 可讀，rejected 與亂填 404", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice", "愛麗絲");
  const me = (await a.call("GET", "/api/me", { cookie: alice })).json;
  const t = (await a.call("POST", "/api/trips", { cookie: alice, body: TRIP })).json;
  const read = () => a.call("GET", `/api/trips/shared/${t.share_token}`, { origin: null });
  const r = await read();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.stops, TRIP.stops);
  assert.equal(r.json.title, "駁二半日");
  assert.equal(r.json.owner_name, "愛麗絲");
  assert.equal(r.headers.get("x-robots-tag"), "noindex");
  const text = JSON.stringify(r.json);
  assert.ok(!text.includes(me.id), "不得含擁有者 id");
  assert.ok(!text.includes(t.id), "不得含行程 id");
  assert.ok(!/user_id|share_token/.test(text));

  const boss = await a.loginAs("boss");
  await a.call("POST", `/api/trips/${t.id}/publish-request`, { cookie: alice });
  assert.equal((await read()).status, 200, "pending 可讀");
  await a.call("POST", `/api/admin/trips/${t.id}/approve`, { cookie: boss });
  assert.equal((await read()).json.visibility, "public");
  await a.call("PUT", `/api/trips/${t.id}`, { cookie: alice, body: TRIP });
  await a.call("POST", `/api/trips/${t.id}/publish-request`, { cookie: alice });
  await a.call("POST", `/api/admin/trips/${t.id}/reject`, { cookie: boss, body: { review_note: "內容不適合公開" } });
  assert.equal((await read()).status, 404, "rejected 不可讀");
  assert.equal((await a.call("GET", "/api/trips/shared/doesnotexist1234", { origin: null })).status, 404);
  assert.equal((await a.call("GET", "/api/trips/shared/a", { origin: null })).status, 404);
});

test("申請公開：link 轉 pending；已 pending 重複申請不變；已公開 409", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice");
  const boss = await a.loginAs("boss");
  const t = (await a.call("POST", "/api/trips", { cookie: alice, body: TRIP })).json;
  assert.equal((await a.call("POST", `/api/trips/${t.id}/publish-request`, { cookie: alice })).json.visibility, "pending");
  assert.equal((await a.call("POST", `/api/trips/${t.id}/publish-request`, { cookie: alice })).json.visibility, "pending");
  await a.call("POST", `/api/admin/trips/${t.id}/approve`, { cookie: boss });
  assert.equal((await a.call("POST", `/api/trips/${t.id}/publish-request`, { cookie: alice })).status, 409);
});

test("管理者：非管理者 403；列出佇列、核准投稿只改狀態並寫 audit_log、觸發掛鉤；退回需原因；重複審核 409", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice");
  const boss = await a.loginAs("boss", "管理者");
  assert.equal((await a.call("GET", "/api/me", { cookie: boss })).json.is_admin, true);
  assert.equal((await a.call("GET", "/api/me", { cookie: alice })).json.is_admin, false);
  // 後台網址只回給管理者，公開前端不寫死路徑
  assert.equal((await a.call("GET", "/api/me", { cookie: boss })).json.admin_url, "/admcenter/");
  assert.equal("admin_url" in (await a.call("GET", "/api/me", { cookie: alice })).json, false);
  const id1 = (await a.call("POST", "/api/submissions", { cookie: alice, body: SUB })).json.id;
  const id2 = (await a.call("POST", "/api/submissions", { cookie: alice, body: { ...SUB, name: "第二家" } })).json.id;

  for (const [m, p] of [["GET", "/api/admin/submissions"], ["POST", `/api/admin/submissions/${id1}/approve`], ["POST", `/api/admin/submissions/${id1}/reject`], ["GET", "/api/admin/trips"], ["POST", "/api/admin/trips/x/approve"]]) {
    assert.equal((await a.call(m, p, { cookie: alice })).status, 403, `${m} ${p}`);
  }
  assert.equal(a.db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(id1).status, "pending");

  const q = await a.call("GET", "/api/admin/submissions", { cookie: boss });
  assert.deepEqual(q.json.submissions.map((s) => s.id), [id1, id2]);
  assert.equal(q.json.submissions[0].submitter, "愛麗絲");
  assert.equal((await a.call("GET", "/api/admin/submissions?status=weird", { cookie: boss })).status, 400);

  const ok = await a.call("POST", `/api/admin/submissions/${id1}/approve`, { cookie: boss, body: { review_note: "已查證" } });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.json.status, ok.json.review_note], ["approved", "已查證"]);
  assert.ok(ok.json.reviewed_at > 0);
  assert.deepEqual(a.s.approved, [id1]);
  const log = a.db.raw.prepare("SELECT * FROM audit_log").all();
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].action, log[0].target], ["submission.approve", id1]);
  assert.equal((await a.call("POST", `/api/admin/submissions/${id1}/approve`, { cookie: boss })).status, 409);
  assert.equal((await a.call("POST", "/api/admin/submissions/ghost/approve", { cookie: boss })).status, 404);

  assert.equal((await a.call("POST", `/api/admin/submissions/${id2}/reject`, { cookie: boss, body: {} })).status, 400);
  const rej = await a.call("POST", `/api/admin/submissions/${id2}/reject`, { cookie: boss, body: { review_note: "查無此店" } });
  assert.deepEqual([rej.json.status, rej.json.review_note], ["rejected", "查無此店"]);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM audit_log").get().n, 2);
  assert.equal((await a.call("GET", "/api/admin/submissions?status=approved", { cookie: boss })).json.submissions.length, 1);
  const mine = (await a.call("GET", "/api/submissions/mine", { cookie: alice })).json.submissions;
  assert.deepEqual(mine.map((s) => s.status).sort(), ["approved", "rejected"]);
});

test("管理者：核准掛鉤拋錯不影響核准結果", async () => {
  const a = await setupApp();
  const boss = await a.loginAs("boss");
  const alice = await a.loginAs("alice");
  const id = (await a.call("POST", "/api/submissions", { cookie: alice, body: SUB })).json.id;
  const h = createHandler({ now: a.now, fetchImpl: a.fetchImpl, onSubmissionApproved: async () => { throw new Error("boom"); } });
  const res = await h(new Request(`https://worker.test/api/admin/submissions/${id}/approve`, { method: "POST", headers: { origin: ORIGIN, cookie: boss, "content-type": "application/json" }, body: "{}" }), a.env);
  assert.equal(res.status, 200);
  assert.equal(a.db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(id).status, "approved");
});

test("管理者：公開行程審核（列出待審、核准成 public、退回需原因、重複 409）", async () => {
  const a = await setupApp();
  const alice = await a.loginAs("alice");
  const boss = await a.loginAs("boss");
  const t1 = (await a.call("POST", "/api/trips", { cookie: alice, body: TRIP })).json;
  const t2 = (await a.call("POST", "/api/trips", { cookie: alice, body: { ...TRIP, title: "二" } })).json;
  assert.equal((await a.call("POST", `/api/admin/trips/${t1.id}/approve`, { cookie: boss })).status, 409, "還沒申請不能核准");
  await a.call("POST", `/api/trips/${t1.id}/publish-request`, { cookie: alice });
  await a.call("POST", `/api/trips/${t2.id}/publish-request`, { cookie: alice });
  const q = await a.call("GET", "/api/admin/trips?visibility=pending", { cookie: boss });
  assert.equal(q.json.trips.length, 2);
  assert.equal(q.json.trips[0].owner_name, "愛麗絲");
  assert.equal((await a.call("GET", "/api/admin/trips?visibility=zzz", { cookie: boss })).status, 400);
  assert.equal((await a.call("POST", `/api/admin/trips/${t1.id}/approve`, { cookie: boss })).json.visibility, "public");
  assert.equal((await a.call("POST", `/api/admin/trips/${t2.id}/reject`, { cookie: boss, body: {} })).status, 400);
  const rej = await a.call("POST", `/api/admin/trips/${t2.id}/reject`, { cookie: boss, body: { review_note: "請改名稱" } });
  assert.deepEqual([rej.json.visibility, rej.json.review_note], ["rejected", "請改名稱"]);
  assert.equal((await a.call("POST", `/api/admin/trips/${t2.id}/reject`, { cookie: boss, body: { review_note: "x" } })).status, 409);
  assert.equal((await a.call("GET", "/api/trips/mine", { cookie: alice })).json.trips.find((t) => t.id === t2.id).review_note, "請改名稱");
  assert.deepEqual(a.db.raw.prepare("SELECT action FROM audit_log ORDER BY id").all().map((r) => r.action), ["trip.approve", "trip.reject"]);
});

test("速率限制：每位使用者每分鐘最多 60 次寫入（第 61 次 429，過一分鐘恢復）；OAuth start 每個 IP 10 分鐘 30 次", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  for (let i = 0; i < 60; i++) assert.equal((await a.call("DELETE", "/api/favorites/kh-0001", { cookie: c })).status, 200, `第 ${i + 1} 次`);
  const over = await a.call("DELETE", "/api/favorites/kh-0001", { cookie: c });
  assert.equal(over.status, 429);
  assert.equal((await a.call("GET", "/api/favorites", { cookie: c })).status, 200, "讀取不受寫入限制");
  const other = await a.loginAs("bob");
  assert.equal((await a.call("DELETE", "/api/favorites/kh-0001", { cookie: other })).status, 200, "別人不受影響");
  a.now.advance(61e3);
  assert.equal((await a.call("DELETE", "/api/favorites/kh-0001", { cookie: c })).status, 200);

  for (let i = 0; i < 30; i++) assert.equal((await a.start("line")).status, 302, `start 第 ${i + 1} 次`);
  assert.equal((await a.start("line")).status, 429);
  a.now.advance(10 * 60e3 + 1000);
  assert.equal((await a.start("line")).status, 302);
});

test("env.DB 不存在（目前正式環境）：新端點回 503「登入功能尚未啟用」，/api/transit 與 /api/weather 行為與標頭不變", async () => {
  const now = clock();
  const env = { CACHE: new MemoryKV(now), TDX_CLIENT_ID: "i", TDX_CLIENT_SECRET: "s", CWA_API_KEY: "k", ALLOW_ORIGIN: `${ORIGIN},https://khmap.test` };
  const fetchImpl = mockFetch([
    [(u) => u === TDX_TOKEN_URL, () => ({ body: { access_token: "t", expires_in: 86400 } })],
    [(u) => u.includes("LiveBoard"), () => ({ body: [] })],
  ]);
  const handle = createHandler({ fetchImpl, now });
  const get = (path, method = "GET", origin = ORIGIN) => handle(new Request(`https://worker.test${path}`, { method, headers: { origin } }), env);
  for (const p of ["/auth/line/start", "/auth/google/callback?state=x", "/auth/mock/login", "/api/me", "/api/submissions/mine", "/api/favorites", "/api/stamps", "/api/trips/mine", "/api/trips/shared/abcdefghij12", "/api/admin/submissions"]) {
    const r = await get(p);
    assert.equal(r.status, 503, p);
    assert.equal((await r.json()).error, "登入功能尚未啟用");
  }
  assert.equal((await get("/api/me", "POST")).status, 503);
  const t = await get("/api/transit?system=KRTC");
  assert.equal(t.status, 200);
  assert.equal(t.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(t.headers.get("access-control-allow-methods"), "GET, OPTIONS");
  assert.equal(t.headers.get("access-control-allow-credentials"), null);
  assert.equal(t.headers.get("cache-control"), "public, max-age=15");
  assert.equal((await get("/api/transit", "POST")).status, 405);
  assert.equal((await get("/api/weather?district=不存在區")).status, 400);
  assert.equal((await get("/api/nothing")).status, 404);
  assert.equal((await get("/api/transit", "OPTIONS")).status, 204);
});

// ── 集章同步的合法鍵（CITY.stamp_districts ?? 行政區）──
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCityJs } from "../../tools/platform/build_city_js.mjs";
import { CITY as KH_CITY } from "../src/city.js";
import { STAMP_KEYS } from "../src/api-user.js";
import { DISTRICTS } from "../src/weather.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

test("高雄集章同步行為不變：CITY 無 stamp_districts、STAMP_KEYS 與行政區 deepEqual、city.js 與產生器輸出逐位元組相同、行政區名通過而鄉名與未知名回 400", async () => {
  assert.equal(KH_CITY.stamp_districts, undefined);
  assert.deepEqual(STAMP_KEYS, DISTRICTS);
  assert.equal(STAMP_KEYS.length, 38);
  const gen = buildCityJs({ cityDir: join(REPO, "cities", "kaohsiung"), sitePath: join(REPO, "site.config.json") }).worker;
  assert.equal(gen, readFileSync(join(REPO, "worker", "src", "city.js"), "utf8").replace(/\r\n/g, "\n"), "換行以 LF 比對（工作樹可能因 autocrlf 為 CRLF）");
  assert.ok(!gen.includes("stamp_districts"));
  const a = await setupApp();
  const c = await a.loginAs();
  const T = Date.parse("2026-10-01T00:00:00Z");
  const all = Object.fromEntries(DISTRICTS.map((d, i) => [d, { t: T + i, q: "" }]));
  assert.equal((await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: all } })).status, 200);
  assert.equal((await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 南竿: { t: T, q: "" } } } })).status, 400);
  assert.equal((await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 南竿鄉: { t: T, q: "" } } } })).status, 400);
});

test("連江縣設定：組出連江縣的 worker 目錄後，島名可同步、鄉名與未知名 400、數量上限 8，案例全過", () => {
  const tmp = mkdtempSync(join(tmpdir(), "khmap-matsu-stamps-"));
  try {
    const cityDir = join(REPO, "cities", "matsu");
    const w = join(tmp, "worker");
    cpSync(join(REPO, "worker", "src"), join(w, "src"), { recursive: true, filter: (p) => !/\.bak-/.test(basename(p)) });
    const worker = buildCityJs({ cityDir, sitePath: join(cityDir, "site.config.json") }).worker;
    assert.equal(worker.split("stamp_districts").length - 1, 1);
    writeFileSync(join(w, "src", "city.js"), worker);
    mkdirSync(join(w, "test"), { recursive: true });
    cpSync(join(REPO, "worker", "migrations"), join(w, "migrations"), { recursive: true });
    for (const f of ["helpers.mjs", "d1.mjs", "app-helpers.mjs", "stamps-matsu.cases.mjs"]) cpSync(join(REPO, "worker", "test", f), join(w, "test", f));
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", join(w, "test", "stamps-matsu.cases.mjs")], { cwd: w, encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.equal(r.status, 0, (r.stdout || "") + (r.stderr || ""));
    assert.match(r.stdout, /# fail 0/);
    assert.match(r.stdout, /# pass 4/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
