// 自動上架（P3）測試：核准帶補齊欄位、觸發 workflow_dispatch 的請求內容、缺 GITHUB_TOKEN、PUBLISH_TOKEN 驗證、
// pending 與 result 端點、failed 重試、非管理者 403、欄位驗證。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp } from "./app-helpers.mjs";
import { validatePublish } from "../src/publish.js";

const SUB = { name: "老王麵店", address: "高雄市前金區中正四路 1 號", category: "noodle", note: "湯頭清甜", source_url: "https://maps.app.goo.gl/abc123" };
const PUB = {
  name: "老王麵店", name_en: "Lao Wang Noodles", name_src: "translit", district: "前金區", address: "高雄市前金區中正四路 1 號",
  summary: "湯頭清甜的巷弄麵店", summary_en: "A small noodle shop known for its light, sweet broth.",
  highlights: ["招牌乾麵", "手工小菜"], highlights_en: ["Signature dry noodles", "Handmade side dishes"],
  indoor: true, meal_slots: ["lunch", "dinner"], price_level: 1, hours: "10:00 至 20:00", tags: ["麵食"],
};
const GH = { GITHUB_TOKEN: "ghp_test_fake_token", GITHUB_REPO: "owner/khmap" };
const TOKEN = "publish-test-fake-token";
const RUN = "https://github.com/owner/khmap/actions/runs/12345";

async function boot(env = {}) {
  const a = await setupApp({ PUBLISH_TOKEN: TOKEN, ...env }, { realHook: true });
  const alice = await a.loginAs("alice", "愛麗絲");
  const boss = await a.loginAs("boss", "管理者");
  const submit = async (over = {}) => (await a.call("POST", "/api/submissions", { cookie: alice, body: { ...SUB, ...over } })).json.id;
  // 給 Actions 的呼叫：沒有 cookie、沒有 Origin
  const pub = async (method, path, body, token = TOKEN) => {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await a.handle(new Request(`https://worker.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), a.env);
    return { status: res.status, json: await res.json() };
  };
  return { a, alice, boss, submit, pub };
}

test("核准帶補齊欄位且已設 GitHub 金鑰：狀態 publishing，送出 workflow_dispatch 請求", async () => {
  const { a, boss, submit } = await boot(GH);
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { review_note: "已查證", publish: PUB } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.status, r.json.auto_publish], ["publishing", "dispatched"]);
  assert.equal(r.json.publish.name_en, "Lao Wang Noodles");
  assert.equal(a.s.dispatches.length, 1);
  const d = a.s.dispatches[0];
  assert.equal(d.url, "https://api.github.com/repos/owner/khmap/actions/workflows/publish-submissions.yml/dispatches");
  assert.equal(d.init.method, "POST");
  assert.equal(d.init.headers.authorization, "Bearer ghp_test_fake_token");
  assert.equal(d.init.headers.accept, "application/vnd.github+json");
  assert.ok(d.init.headers["user-agent"]);
  assert.deepEqual(d.body, { ref: "master" });
  const row = a.db.raw.prepare("SELECT status, publish_data FROM submissions WHERE id = ?").get(id);
  assert.equal(row.status, "publishing");
  assert.equal(JSON.parse(row.publish_data).district, "前金區");
});

test("缺 GITHUB_TOKEN：狀態留 approved，回報自動上架未設定，不呼叫 GitHub", async () => {
  const { a, boss, submit } = await boot();
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.status, r.json.auto_publish], ["approved", "unconfigured"]);
  assert.match(r.json.message, /自動上架未設定/);
  assert.equal(a.s.dispatches.length, 0);
  assert.ok(r.json.publish);
});

test("GITHUB_REPO 格式錯誤視為未設定（避免打到奇怪的網址）", async () => {
  const { a, boss, submit } = await boot({ GITHUB_TOKEN: "t", GITHUB_REPO: "owner/khmap/../../x" });
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  assert.equal(r.json.auto_publish, "unconfigured");
  assert.equal(a.s.dispatches.length, 0);
});

test("GitHub 回 403：投稿改為 failed 並記錄原因，可重試", async () => {
  const { a, boss, submit } = await boot(GH);
  a.s.ghStatus = 403;
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.status, r.json.auto_publish], ["failed", "failed"]);
  assert.match(r.json.publish_error, /HTTP 403/);
  a.s.ghStatus = 204;
  const retry = await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: boss });
  assert.equal(retry.status, 200);
  assert.deepEqual([retry.json.status, retry.json.auto_publish, retry.json.publish_error], ["publishing", "dispatched", null]);
  assert.equal(a.s.dispatches.length, 2);
});

test("Actions 回寫 failed 後可重試上架，並可同時修正上架欄位", async () => {
  const { a, boss, submit, pub } = await boot(GH);
  const id = await submit();
  await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  await pub("POST", "/api/publish/result", { id, status: "failed", error: "check_poi 失敗：C2", run_url: RUN });
  const retry = await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: boss, body: { publish: { ...PUB, lat: 22.63, lng: 120.29 } } });
  assert.deepEqual([retry.status, retry.json.status, retry.json.publish.lat, retry.json.run_url], [200, "publishing", 22.63, null]);
  const pending = await pub("GET", "/api/publish/pending");
  assert.deepEqual(pending.json.submissions.map((s) => s.id), [id]);
});

test("沒帶上架欄位的核准：只改狀態；retry 需要補欄位，補齊後可上架", async () => {
  const { a, boss, submit } = await boot(GH);
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: {} });
  assert.equal(r.json.status, "approved");
  assert.equal(r.json.publish, null);
  assert.equal(a.s.dispatches.length, 0);
  assert.equal((await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: boss })).status, 409);
  const ok = await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: boss, body: { publish: PUB } });
  assert.deepEqual([ok.status, ok.json.status], [200, "publishing"]);
  assert.equal((await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: boss })).status, 409, "上架中不能重複重試");
});

test("核准帶不合法欄位：400 且投稿仍是 pending", async () => {
  const { a, boss, submit } = await boot(GH);
  const id = await submit();
  const r = await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: { ...PUB, name_en: "老王" } } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /英文名不可含中文字元/);
  assert.equal(a.db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(id).status, "pending");
});

test("非管理者呼叫 retry 與帶補齊欄位的核准：403；未登入 401", async () => {
  const { a, alice, submit } = await boot(GH);
  const id = await submit();
  assert.equal((await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: alice, body: { publish: PUB } })).status, 403);
  assert.equal((await a.call("POST", `/api/admin/submissions/${id}/retry`, { cookie: alice })).status, 403);
  assert.equal((await a.call("POST", `/api/admin/submissions/${id}/retry`)).status, 401);
  assert.equal(a.db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(id).status, "pending");
});

test("PUBLISH_TOKEN：缺 Authorization、錯誤金鑰回 401；未設定金鑰回 503；管理者 cookie 不能代替金鑰", async () => {
  const { a, boss, pub } = await boot(GH);
  assert.equal((await pub("GET", "/api/publish/pending", undefined, null)).status, 401);
  assert.equal((await pub("GET", "/api/publish/pending", undefined, "wrong-token")).status, 401);
  assert.equal((await pub("GET", "/api/publish/pending", undefined, TOKEN + "x")).status, 401);
  assert.equal((await pub("POST", "/api/publish/result", { id: "x", status: "failed", error: "e" }, "wrong")).status, 401);
  assert.equal((await a.call("GET", "/api/publish/pending", { cookie: boss })).status, 401);
  assert.equal((await pub("GET", "/api/publish/pending")).status, 200);
  const b2 = await boot({});
  delete b2.a.env.PUBLISH_TOKEN;
  assert.equal((await b2.pub("GET", "/api/publish/pending")).status, 503);
});

test("GET /api/publish/pending：只列 publishing，含補齊欄位，不含使用者資料", async () => {
  const { a, boss, submit, pub } = await boot(GH);
  const id1 = await submit();
  const id2 = await submit({ name: "第二家" });
  await a.call("POST", `/api/admin/submissions/${id1}/approve`, { cookie: boss, body: { publish: PUB } });
  await a.call("POST", `/api/admin/submissions/${id2}/reject`, { cookie: boss, body: { review_note: "查無此店" } });
  const r = await pub("GET", "/api/publish/pending");
  assert.equal(r.status, 200);
  assert.equal(r.json.submissions.length, 1);
  const s = r.json.submissions[0];
  assert.equal(s.id, id1);
  assert.equal(s.source_url, SUB.source_url);
  assert.equal(s.publish.summary_en, PUB.summary_en);
  assert.ok(!("user_id" in s));
  assert.ok(!JSON.stringify(r.json).includes("愛麗絲"));
});

test("POST /api/publish/result：published 寫入 poi_id；failed 寫入原因與執行網址；重複回寫 409", async () => {
  const { a, boss, alice, submit, pub } = await boot(GH);
  const id1 = await submit();
  const id2 = await submit({ name: "第二家" });
  for (const id of [id1, id2]) await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  const ok = await pub("POST", "/api/publish/result", { id: id1, status: "published", poi_id: "kh-0460", run_url: RUN });
  assert.deepEqual([ok.status, ok.json.status, ok.json.poi_id], [200, "published", "kh-0460"]);
  const bad = await pub("POST", "/api/publish/result", { id: id2, status: "failed", error: "check_poi 失敗：C2 順序錯誤", run_url: RUN });
  assert.deepEqual([bad.status, bad.json.status], [200, "failed"]);
  assert.equal((await pub("POST", "/api/publish/result", { id: id1, status: "failed", error: "again" })).status, 409);
  assert.equal((await pub("POST", "/api/publish/result", { id: "ghost", status: "failed", error: "e" })).status, 404);

  const done = (await a.call("GET", "/api/admin/submissions?status=published", { cookie: boss })).json.submissions[0];
  assert.deepEqual([done.id, done.poi_id, done.run_url], [id1, "kh-0460", RUN]);
  assert.ok(done.published_at > 0);
  const failed = (await a.call("GET", "/api/admin/submissions?status=failed", { cookie: boss })).json.submissions[0];
  assert.deepEqual([failed.id, failed.publish_error, failed.run_url], [id2, "check_poi 失敗：C2 順序錯誤", RUN]);
  const mine = (await a.call("GET", "/api/submissions/mine", { cookie: alice })).json.submissions;
  assert.deepEqual(mine.map((s) => s.status).sort(), ["failed", "published"]);
  const log = a.db.raw.prepare("SELECT action FROM audit_log WHERE action LIKE 'publish.%' ORDER BY id").all().map((r) => r.action);
  assert.deepEqual(log, ["publish.published", "publish.failed"]);
});

test("POST /api/publish/result 參數驗證：status、poi_id、error、run_url、不在上架中", async () => {
  const { a, boss, submit, pub } = await boot(GH);
  const id = await submit();
  assert.equal((await pub("POST", "/api/publish/result", { id, status: "published", poi_id: "kh-0460" })).status, 409, "pending 不能回寫");
  await a.call("POST", `/api/admin/submissions/${id}/approve`, { cookie: boss, body: { publish: PUB } });
  for (const body of [
    { id, status: "done" }, { id, status: "published" }, { id, status: "published", poi_id: "kh-12" }, { id, status: "published", poi_id: "x'; DROP TABLE submissions;--" },
    { id, status: "failed" }, { id, status: "failed", error: "e", run_url: "https://evil.example/actions/runs/1" }, { id, status: "failed", error: "e", run_url: "javascript:alert(1)" }, { status: "failed", error: "e" },
  ]) assert.equal((await pub("POST", "/api/publish/result", body)).status, 400, JSON.stringify(body));
  assert.equal(a.db.raw.prepare("SELECT status FROM submissions WHERE id = ?").get(id).status, "publishing");
});

test("validatePublish：必填、長度、中英文字元、分類類型、座標", () => {
  const sub = { name: "老王麵店", address: "高雄市前金區中正四路 1 號", category: "noodle" };
  const ok = validatePublish(PUB, sub);
  assert.deepEqual([ok.name_src, ok.lat, ok.lng, ok.best_time, ok.price_level], ["translit", null, null, [], 1]);
  const fails = [
    [{ district: "火星區" }, /行政區/], [{ address: "高雄市三民區某路 1 號" }, /地址必須包含/], [{ summary: "字".repeat(81) }, /中文簡介/],
    [{ summary_en: "含中文 summary" }, /英文簡介不可含中文/], [{ highlights: ["只有一項"] }, /中文重點必須有 2 至 3 項/], [{ highlights_en: ["one"] }, /項數|必須有/],
    [{ meal_slots: undefined }, /meal_slots/], [{ price_level: 5 }, /price_level/], [{ indoor: "yes" }, /indoor/], [{ name_src: "official" }, /name_src/],
    [{ summary: "<script>x</script>" }, /不可含 < 或 >/], [{ lat: 22.6 }, /同時填/], [{ lat: 10, lng: 120.3 }, /高雄市範圍/], [{ lat: "abc", lng: 120.3 }, /高雄市範圍/],
    [{ category: "nope" }, /category/], [{ tags: ["a", "b", "c", "d", "e", "f"] }, /tags/],
  ];
  for (const [over, re] of fails) assert.throws(() => validatePublish({ ...PUB, ...over }, sub), re, JSON.stringify(over).slice(0, 60));
  const spot = validatePublish({ ...PUB, category: "park", meal_slots: undefined, price_level: undefined, best_time: ["afternoon"], lat: 22.62, lng: 120.28 }, sub);
  assert.deepEqual([spot.meal_slots, spot.price_level, spot.best_time, spot.lat, spot.lng], [[], null, ["afternoon"], 22.62, 120.28]);
  assert.throws(() => validatePublish({ ...PUB, category: "park", meal_slots: undefined, price_level: undefined }, sub), /best_time/);
});

test("後台輸出的投稿含 XSS 與 SQL 注入字串時原樣回傳（前端用 textContent 顯示），資料表不受影響", async () => {
  const { a, boss, submit } = await boot(GH);
  const evil = "<img src=x onerror=alert(1)>'); DROP TABLE submissions;--";
  const id = await submit({ name: evil, note: evil });
  const list = (await a.call("GET", "/api/admin/submissions", { cookie: boss })).json.submissions;
  assert.equal(list.find((s) => s.id === id).name, evil);
  assert.ok(a.db.raw.prepare("SELECT COUNT(*) n FROM submissions").get().n >= 1);
});

test("publish 端點不看 Origin，只認金鑰：帶外站 Origin 但沒有金鑰仍是 401，且不回 CORS 標頭", async () => {
  const { a } = await boot(GH);
  const res = await a.handle(new Request("https://worker.test/api/publish/result", { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}" }), a.env);
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("validatePublish：中文簡介 80 字可、81 字拒", () => {
  assert.equal(validatePublish({ ...PUB, summary: "字".repeat(80) }, SUB).summary.length, 80);
  assert.throws(() => validatePublish({ ...PUB, summary: "字".repeat(81) }, SUB), /中文簡介必填，長度 1 至 80 字/);
});

test("validatePublish：英文簡介與英文重點留空可（未提供、null、空字串、空陣列）", () => {
  for (const v of [undefined, null, "", []]) {
    const out = validatePublish({ ...PUB, summary_en: v === undefined || v === null || v === "" ? v : "", highlights_en: v }, SUB);
    assert.equal(out.summary_en, "");
    assert.deepEqual(out.highlights_en, []);
  }
  const { summary_en, highlights_en, ...rest } = PUB;
  const out = validatePublish(rest, SUB);
  assert.deepEqual([out.summary_en, out.highlights_en], ["", []]);
});

test("validatePublish：英文重點有填但項數與中文不符、或含中文：拒", () => {
  assert.throws(() => validatePublish({ ...PUB, highlights_en: ["Only one"] }, SUB), /英文重點必須有 2 至 3 項|項數必須與中文重點相同/);
  assert.throws(() => validatePublish({ ...PUB, highlights: ["甲", "乙", "丙"], highlights_en: ["a", "b"] }, SUB), /項數必須與中文重點相同/);
  assert.throws(() => validatePublish({ ...PUB, highlights_en: ["Noodles", "麵"] }, SUB), /不可含中文字元/);
  assert.throws(() => validatePublish({ ...PUB, name_en: "" }, SUB), /英文名/);
});
