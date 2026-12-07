// 串門子 Worker 包測試：對方站台、名冊與 Access 公鑰全用假的 fetch，不發出真實請求。
import test from "node:test";
import assert from "node:assert/strict";
import { parseCard } from "../src/vendor/visit-shared.js";
import { buildCard } from "../src/index.js";
import { AUD, DIRECTORY, PROTOCOL, SITE, TEAM, WORKER, cardOf, world } from "./helpers.mjs";

const enable = async (w) => assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: true } })).status, 200);
const CARD = "/.well-known/khmap-card.json";

// ---- 名片 ----
test("名片輸出通過 parseCard，欄位來自 vars", async () => {
  const w = await world();
  const r = await w.pub("GET", CARD);
  assert.equal(r.status, 200);
  const c = parseCard(r.json);
  assert.equal(c.site_url, SITE);
  assert.equal(c.api_url, WORKER); // 沒設 API_URL，用請求網址
  assert.deepEqual(c.name, { zh: "我的站", en: "My Site" });
  assert.deepEqual(c.city, { zh: "高雄" });
  assert.equal(c.color, "#2457a6");
  assert.equal(c.kind, "policy");
  assert.equal(c.item_count, 42);
  assert.deepEqual(c.item_label, { zh: "個政策" });
});

test("名片：API_URL 優先於請求網址，LAT 與 LNG 成對才接受", async () => {
  const w = await world({ API_URL: "https://api.my.example.org", LAT: "22.6", LNG: "120.3" });
  const c = (await w.pub("GET", CARD)).json;
  assert.equal(c.api_url, "https://api.my.example.org");
  assert.equal(c.lat, 22.6);
  const w2 = await world({ LAT: "22.6" });
  assert.equal((await w2.pub("GET", CARD)).status, 503);
});

test("名片：佔位字串、缺站名、不合格網址一律 503（fail closed）", async () => {
  assert.equal((await (await world({ SITE_URL: "REPLACE_SITE_URL" })).pub("GET", CARD)).status, 503);
  assert.equal((await (await world({ SITE_NAME_ZH: "REPLACE_SITE_NAME_ZH" })).pub("GET", CARD)).status, 503);
  assert.equal((await (await world({ SITE_NAME_ZH: "" })).pub("GET", CARD)).status, 503);
  assert.equal((await (await world({ SITE_URL: "http://my.example.org" })).pub("GET", CARD)).status, 503);
  assert.throws(() => buildCard({ SITE_URL: SITE }, new URL(WORKER)), /SITE_NAME_ZH/);
});

test("名片：只設必填欄位時輸出不含選填欄位", async () => {
  const w = await world({ CITY_ZH: undefined, COLOR: undefined, KIND: undefined, ITEM_COUNT: undefined, ITEM_LABEL_ZH: undefined, SITE_NAME_EN: undefined });
  const c = (await w.pub("GET", CARD)).json;
  assert.deepEqual(Object.keys(c).sort(), ["api_url", "name", "protocol", "site_url"]);
});

// ---- status 與 CORS ----
test("status：預設關閉，帶 site_url，joined 為空", async () => {
  const w = await world();
  const r = await w.pub("GET", "/api/visit/status");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { protocol: PROTOCOL, enabled: false, site_url: SITE, joined: [] });
});

test("status：SITE_URL 沒設或是佔位字串時 site_url 為 null，不退回高雄站網址", async () => {
  for (const v of [undefined, "REPLACE_SITE_URL"]) {
    const r = await (await world({ SITE_URL: v })).pub("GET", "/api/visit/status");
    assert.equal(r.json.site_url, null);
  }
});

test("status CORS：只對 ALLOW_ORIGIN 內的來源回標頭", async () => {
  const w = await world({ ALLOW_ORIGIN: `${SITE},https://other.example.org` });
  const ok = await w.pub("GET", "/api/visit/status", { origin: SITE });
  assert.equal(ok.headers.get("access-control-allow-origin"), SITE);
  assert.equal(ok.headers.get("access-control-allow-credentials"), null);
  assert.equal((await w.pub("GET", "/api/visit/status", { origin: "https://other.example.org" })).headers.get("access-control-allow-origin"), "https://other.example.org");
  const bad = await w.pub("GET", "/api/visit/status", { origin: "https://evil.example.net" });
  assert.equal(bad.status, 200);
  assert.equal(bad.headers.get("access-control-allow-origin"), null);
  assert.equal((await w.pub("GET", "/api/visit/status")).headers.get("access-control-allow-origin"), null);
});

test("status CORS：ALLOW_ORIGIN 設成 * 不會開放任何來源", async () => {
  const w = await world({ ALLOW_ORIGIN: "*" });
  assert.equal((await w.pub("GET", "/api/visit/status", { origin: "https://evil.example.net" })).headers.get("access-control-allow-origin"), null);
});

test("status：OPTIONS 預檢 204，非 GET 回 405", async () => {
  const w = await world();
  const o = await w.pub("OPTIONS", "/api/visit/status", { origin: SITE });
  assert.equal(o.status, 204);
  assert.equal(o.headers.get("access-control-allow-origin"), SITE);
  assert.equal((await w.pub("POST", "/api/visit/status")).status, 405);
  assert.equal((await w.pub("POST", CARD)).status, 405);
});

test("名片也帶 CORS 且只允許設定的來源", async () => {
  const w = await world();
  assert.equal((await w.pub("GET", CARD, { origin: SITE })).headers.get("access-control-allow-origin"), SITE);
  assert.equal((await w.pub("GET", CARD, { origin: "https://evil.example.net" })).headers.get("access-control-allow-origin"), null);
});

test("status：沒綁 DB 時仍回關閉的 status", async () => {
  const w = await world({ DB: undefined });
  assert.deepEqual((await w.pub("GET", "/api/visit/status")).json, { protocol: PROTOCOL, enabled: false, site_url: SITE, joined: [] });
});

// ---- Access ----
test("後台：沒有 JWT 一律 403（頁面與 API）", async () => {
  const w = await world();
  assert.equal((await w.admin("GET", "/admcenter", { token: "" })).status, 403);
  assert.equal((await w.admin("GET", "/api/admin/visit/state", { token: "" })).status, 403);
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { token: "", body: { enabled: true } })).status, 403);
});

test("後台：JWT 的 aud、期限或簽章不對 403", async () => {
  const w = await world();
  assert.equal((await w.admin("GET", "/api/admin/visit/state", { jwtOver: { aud: ["other"] } })).status, 403);
  assert.equal((await w.admin("GET", "/api/admin/visit/state", { jwtOver: { exp: 1 } })).status, 403);
  assert.equal((await w.admin("GET", "/api/admin/visit/state", { token: "a.b.c" })).status, 403);
});

test("後台：Access 未設定或仍是佔位字串回 503", async () => {
  for (const over of [{ ACCESS_TEAM_DOMAIN: undefined }, { ACCESS_AUD: undefined }, { ACCESS_AUD: "REPLACE_ACCESS_AUD" }]) {
    const w = await world(over);
    assert.equal((await w.admin("GET", "/admcenter")).status, 503, JSON.stringify(over));
    assert.equal((await w.admin("GET", "/api/admin/visit/state", { token: "" })).status, 503);
  }
  // 團隊網域仍是佔位字串（格式不合）同樣 503；公開端點不受影響
  assert.equal((await (await world({ ACCESS_TEAM_DOMAIN: "REPLACE_ACCESS_TEAM_DOMAIN" })).admin("GET", "/admcenter")).status, 503);
  assert.equal((await (await world({ ACCESS_AUD: undefined })).pub("GET", "/api/visit/status")).status, 200);
});

test("後台頁：CSP nonce、不載入外部資源、noindex", async () => {
  const w = await world();
  const r = await w.admin("GET", "/admcenter");
  assert.equal(r.status, 200);
  const csp = r.headers.get("content-security-policy");
  const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
  assert.ok(nonce);
  assert.ok(r.text.includes(`<script nonce="${nonce}">`));
  assert.ok(!r.text.includes("__NONCE__"));
  assert.ok(csp.includes("default-src 'none'") && csp.includes("connect-src 'self'") && csp.includes("frame-ancestors 'none'"));
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.ok(!/(src|href)\s*=\s*["']?(https?:)?\/\//i.test(r.text), "不可載入外部資源");
  assert.ok(!r.text.includes("innerHTML"), "資料只用 textContent");
  assert.equal((await w.admin("GET", "/admcenter/")).status, 200);
  assert.equal((await w.admin("POST", "/admcenter")).status, 405);
});

test("後台 POST：跨站 Origin 或缺 Origin 403，非 JSON 內容類型 415", async () => {
  const w = await world();
  const body = { enabled: true };
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body, origin: "https://evil.example.net" })).status, 403);
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body, origin: null })).status, 403);
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body, ctype: "text/plain" })).status, 415);
  assert.equal((await w.admin("GET", "/api/admin/visit/state")).status, 200); // GET 不要求 Origin
  assert.equal((await w.admin("GET", "/api/admin/visit/joined")).json.joined.length, 0);
});

test("後台：沒綁 DB 回 503", async () => {
  const w = await world({ DB: undefined });
  assert.equal((await w.admin("GET", "/api/admin/visit/state")).status, 503);
});

// ---- 開關 ----
test("開關：打開向名冊登記，關閉後 status 不列鄰居", async () => {
  const w = await world();
  w.addPeer("blog.example.org");
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: "yes" } })).status, 400);
  const on = await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: true } });
  assert.deepEqual(on.json, { enabled: true, register: { ok: true, reason: null } });
  const reg = w.calls.find((c) => c.url === `${DIRECTORY}/api/visit/directory/register`);
  assert.ok(reg);
  assert.deepEqual(JSON.parse(reg.body), { site_url: SITE });
  assert.equal((await w.pub("GET", "/api/visit/status")).json.enabled, true);
  assert.equal((await w.admin("GET", "/api/admin/visit/state")).json.enabled, true);
  await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://blog.example.org" } });
  assert.equal((await w.pub("GET", "/api/visit/status")).json.joined.length, 1);
  const off = await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: false } });
  assert.deepEqual(off.json, { enabled: false, register: null });
  const st = (await w.pub("GET", "/api/visit/status")).json;
  assert.equal(st.enabled, false);
  assert.deepEqual(st.joined, []); // 關閉不列，資料保留
  assert.equal((await w.admin("GET", "/api/admin/visit/joined")).json.joined.length, 1);
});

test("開關：名片設定有誤時不讓打開，關閉不受影響", async () => {
  const w = await world({ SITE_NAME_ZH: "REPLACE_SITE_NAME_ZH" });
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: true } })).status, 503);
  assert.equal((await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: false } })).status, 200);
  const st = (await w.admin("GET", "/api/admin/visit/state")).json;
  assert.equal(st.enabled, false);
  assert.match(st.card_error, /SITE_NAME_ZH/);
  assert.equal(st.directory, DIRECTORY);
  assert.equal(st.card_url, `${WORKER}${CARD}`);
});

test("開關：登記失敗時開關仍打開並回報原因", async () => {
  const w = await world({ VISIT_DIRECTORY: "https://down.example.org" });
  const r = await w.admin("POST", "/api/admin/visit/settings", { body: { enabled: true } });
  assert.equal(r.status, 200);
  assert.equal(r.json.enabled, true);
  assert.equal(r.json.register.ok, false);
});

// ---- 加入與移除 ----
test("加入：讀對方名片與 status 後寫入，status 帶出鄰居", async () => {
  const w = await world();
  w.addPeer("blog.example.org");
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://blog.example.org" } })).status, 409); // 尚未打開
  await enable(w);
  const j = await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://blog.example.org" } });
  assert.equal(j.status, 200);
  assert.equal(j.json.joined.site_url, "https://blog.example.org");
  const st = (await w.pub("GET", "/api/visit/status")).json;
  assert.equal(st.joined.length, 1);
  assert.equal(st.joined[0].site_url, "https://blog.example.org");
  assert.equal(st.joined[0].kind, "community");
  assert.ok(st.joined[0].joined_at > 0);
  const list = (await w.admin("GET", "/api/admin/visit/joined")).json.joined;
  assert.equal(list[0].active, true);
  assert.equal(list[0].card.name.zh, "站 blog.example.org");
  // 操作紀錄寫入 audit_log，actor 是 Access 的 sub，不含 email
  const rows = w.db.raw.prepare("SELECT actor_user_id, action FROM audit_log ORDER BY id").all();
  assert.ok(rows.some((r) => r.action === "visit.join" && r.actor_user_id === "sub-1"));
  assert.ok(!JSON.stringify(rows).includes("someone@"));
});

test("加入：對方沒打開開關 409、讀不到名片 502、自己 400、網址不合格 400", async () => {
  const w = await world();
  await enable(w);
  w.addPeer("off.example.org", {}, { enabled: false });
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://off.example.org" } })).status, 409);
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://ghost.example.org" } })).status, 502);
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: SITE } })).status, 400);
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "http://x.example.org" } })).status, 400);
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://127.0.0.1" } })).status, 400);
});

test("加入：status 的 site_url 與名片不同（借用別人的開關）422", async () => {
  const w = await world();
  await enable(w);
  const p = w.addPeer("liar.example.org");
  p.status.site_url = "https://someone-else.example.org";
  assert.equal((await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://liar.example.org" } })).status, 422);
});

test("移除：刪除後 status 不再列出", async () => {
  const w = await world();
  w.addPeer("blog.example.org");
  await enable(w);
  await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://blog.example.org" } });
  const r = await w.admin("POST", "/api/admin/visit/leave", { body: { site_url: "https://blog.example.org" } });
  assert.deepEqual(r.json, { ok: true, removed: 1 });
  assert.equal((await w.pub("GET", "/api/visit/status")).json.joined.length, 0);
  assert.equal((await w.admin("POST", "/api/admin/visit/leave", { body: { site_url: "https://blog.example.org" } })).json.removed, 0);
});

// ---- 名冊列表 ----
const fill = (w) => {
  w.registry.push(
    cardOf("a.example.org", { kind: "travel-map", name: { zh: "旅人地圖" } }),
    cardOf("b.example.org", { kind: "policy", name: { zh: "政策牆" }, city: { zh: "台北" } }),
    cardOf("c.example.org", { kind: "policy", name: { zh: "市政資料" } }),
    cardOf("d.example.org", { kind: "policy", name: { zh: "預算觀察" } }),
    cardOf("e.example.org", { kind: "portfolio", name: { zh: "作品集", en: "Folio" } }),
    cardOf(new URL(SITE).hostname, { name: { zh: "自己" } }),
  );
  for (const c of w.registry) if (c.site_url !== SITE) w.addPeer(new URL(c.site_url).hostname, c);
};

test("名冊列表：需先打開、分頁、標示已加入、排除自己", async () => {
  const w = await world();
  fill(w);
  assert.equal((await w.admin("GET", "/api/admin/visit/directory")).status, 409);
  await enable(w);
  await w.admin("POST", "/api/admin/visit/join", { body: { site_url: "https://a.example.org" } });
  const p1 = (await w.admin("GET", "/api/admin/visit/directory")).json;
  assert.equal(p1.sites.length, 3);
  assert.equal(p1.total, 5);
  assert.equal(p1.total_pages, 2);
  assert.equal(p1.sites.find((s) => s.site_url === "https://a.example.org").joined, true);
  assert.ok(!p1.sites.some((s) => s.site_url === SITE));
  assert.equal((await w.admin("GET", "/api/admin/visit/directory?page=2")).json.sites.length, 2);
  assert.equal((await w.admin("GET", "/api/admin/visit/directory?page=0")).status, 400);
});

test("名冊列表：依 kind 篩選（轉給名冊），kind 不合法 400", async () => {
  const w = await world();
  fill(w);
  await enable(w);
  const r = (await w.admin("GET", "/api/admin/visit/directory?kind=policy")).json;
  assert.equal(r.total, 3);
  assert.ok(r.sites.every((s) => s.kind === "policy"));
  assert.ok(w.calls.some((c) => c.url.includes("/api/visit/directory/list") && c.url.includes("kind=policy")));
  assert.equal((await w.admin("GET", "/api/admin/visit/directory?kind=bogus")).status, 400);
});

test("名冊列表：搜尋站名、英文名、城市、網址，可與 kind 併用，搜尋結果自行分頁", async () => {
  const w = await world();
  fill(w);
  await enable(w);
  const by = async (qs) => (await w.admin("GET", `/api/admin/visit/directory?${qs}`)).json;
  assert.deepEqual((await by("q=" + encodeURIComponent("政策"))).sites.map((s) => s.name.zh), ["政策牆"]);
  assert.deepEqual((await by("q=folio")).sites.map((s) => s.site_url), ["https://e.example.org"]);
  assert.equal((await by("q=" + encodeURIComponent("台北"))).sites.length, 1);
  assert.equal((await by("q=c.example")).sites.length, 1);
  assert.equal((await by("q=" + encodeURIComponent("政策") + "&kind=portfolio")).total, 0);
  const all = await by("q=example.org"); // 全部命中：5 站，每頁 3
  assert.equal(all.total, 5);
  assert.equal(all.total_pages, 2);
  assert.equal((await by("q=example.org&page=2")).sites.length, 2);
  assert.equal((await w.admin("GET", "/api/admin/visit/directory?q=" + "x".repeat(101))).status, 400);
});

test("名冊列表：名冊回傳不合格的名片會被丟掉，名冊連不上回 502", async () => {
  const w = await world();
  await enable(w);
  w.registry.push({ protocol: PROTOCOL, site_url: "http://bad.example.org", api_url: "https://x.example.org", name: { zh: "壞" } }, cardOf("ok.example.org"));
  const r = (await w.admin("GET", "/api/admin/visit/directory")).json;
  assert.deepEqual(r.sites.map((s) => s.site_url), ["https://ok.example.org"]);
  const w2 = await world({ VISIT_DIRECTORY: "https://down.example.org" });
  await enable(w2);
  assert.equal((await w2.admin("GET", "/api/admin/visit/directory")).status, 502);
});

// ---- 路徑 ----
test("未知路徑一律 404；後台未開放的端點 404", async () => {
  const w = await world();
  for (const p of ["/", "/register", "/api/visit/directory/list", "/api/visit/directory/register", "/api/visit", "/.well-known/other.json", "/admin"]) assert.equal((await w.pub("GET", p)).status, 404, p);
  assert.equal((await w.admin("GET", "/api/admin/nope")).status, 404);
  assert.equal((await w.admin("POST", "/api/admin/visit/directory/block", { body: { site_url: SITE } })).status, 404);
  assert.equal((await w.admin("GET", "/admcenter/other")).status, 404);
  assert.equal((await w.admin("GET", "/api/admin/visit/settings")).status, 404);
});

test("測試常數自我檢查", () => {
  assert.ok(TEAM && AUD);
});

test("後台 state：SITE_URL 沒設或是佔位字串時 site_url 為 null，不顯示高雄站網址", async () => {
  for (const v of [undefined, "REPLACE_SITE_URL"]) {
    const r = await (await world({ SITE_URL: v })).admin("GET", "/api/admin/visit/state");
    assert.equal(r.status, 200, String(v));
    assert.equal(r.json.site_url, null, String(v));
  }
  const ok = await (await world()).admin("GET", "/api/admin/visit/state");
  assert.equal(ok.json.site_url, SITE);
});
