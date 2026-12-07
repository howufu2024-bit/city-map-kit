// 串門子「站的功能」測試（worker/src/visit.js）：外部網站、名冊用假的 fetch，不發出真實請求。名冊功能（登記、列表、封鎖、Access 驗證）的測試在 directory.test.mjs。
import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../src/index.js";
import { DEFAULT_DIRECTORY, PER_PAGE } from "../src/visit.js";
import { parseCard, PROTOCOL } from "../src/visit-shared.js";
import { setupApp, ORIGIN } from "./app-helpers.mjs";

const SELF = "https://self-map.example.org";
const REGISTRY = "https://registry.example.org";
const full = (host, over = {}) => ({
  protocol: PROTOCOL,
  site_url: `https://${host}`,
  api_url: `https://api.${host}`,
  name: { zh: `地圖 ${host}`, en: `Map ${host}` },
  city: { zh: "台南", en: "Tainan" },
  lat: 22.99,
  lng: 120.21,
  color: "#336699",
  poi_count: 120,
  ...over,
});
const minimal = (host) => ({ protocol: PROTOCOL, site_url: `https://${host}`, api_url: `https://api.${host}`, name: { zh: `最小站 ${host}` } });


// 名冊 list 端點的回應（假的遠端名冊用）
const listOf = (sites, over = {}) => new Response(JSON.stringify({ protocol: PROTOCOL, page: 1, per_page: PER_PAGE, total: sites.length, total_pages: 1, sites, ...over }), { status: 200, headers: { "content-type": "application/json" } });


// 假的世界：站台（名片與狀態）與遠端名冊
async function world(extraEnv = {}) {
  const a = await setupApp({ SITE_ORIGIN: SELF, VISIT_SITE_URL: SELF, VISIT_DIRECTORY: REGISTRY, ...extraEnv });
  const sites = new Map(); // host -> { card, status, mode }
  const calls = [];
  const registry = {
    list: () => listOf([]),
    register: () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
  };
  const add = (host, over = {}, st = {}, mode = "ok") => {
    const s = { card: full(host, over), status: { protocol: PROTOCOL, enabled: true, ...st }, mode };
    sites.set(host, s);
    return s;
  };
  const jr = (body, status = 200, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), init });
    if (u.origin === REGISTRY) {
      if (u.pathname === "/api/visit/directory/list") return registry.list(u, init);
      if (u.pathname === "/api/visit/directory/register") return registry.register(u, init);
    }
    if (u.pathname === "/.well-known/khmap-card.json") {
      const s = sites.get(u.hostname);
      if (!s) return jr({ error: "nope" }, 404);
      if (s.mode === "redirect") return new Response(null, { status: 302, headers: { location: "https://evil.example.org/card.json" } });
      if (s.mode === "hang") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      if (s.mode === "big") return jr(JSON.stringify({ ...s.card, pad: "x".repeat(20000) }));
      if (s.mode === "stream-big") {
        const chunk = new TextEncoder().encode("x".repeat(10000));
        return new Response(new ReadableStream({ start(c) { c.enqueue(chunk); c.enqueue(chunk); c.close(); } }), { status: 200 });
      }
      if (s.mode === "text") return jr("not json at all");
      return jr(s.card);
    }
    if (u.pathname === "/api/visit/status") {
      const s = [...sites.values()].find((x) => new URL(x.card.api_url).hostname === u.hostname);
      return s ? jr({ site_url: s.card.site_url, ...s.status }) : jr({ error: "nope" }, 404);
    }
    return new Response("not mocked", { status: 599 });
  };
  const handle = createHandler({ fetchImpl, now: a.now, visitTimeoutMs: 100, onSubmissionApproved: async () => {} });
  const call = async (method, path, o = {}) => {
    const headers = {};
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    if (origin) headers.origin = origin;
    if (o.cookie) headers.cookie = o.cookie;
    if (o.ip) headers["cf-connecting-ip"] = o.ip;
    let body;
    if (method === "POST") {
      headers["content-type"] = "application/json";
      body = JSON.stringify(o.body ?? {});
    }
    const res = await handle(new Request(`https://worker.example.org${path}`, { method, headers, body }), o.env || a.env);
    return { status: res.status, json: (res.headers.get("content-type") || "").includes("json") ? await res.json() : null, headers: res.headers };
  };
  const admin = await a.loginAs("boss", "老闆");
  const post = (path, body, o = {}) => call("POST", path, { cookie: admin, body, ...o });
  const cardCalls = () => calls.filter((c) => c.url.endsWith("/.well-known/khmap-card.json"));
  return { a, sites, calls, registry, add, fetchImpl, call, admin, post, cardCalls, handle };
}


const HOUR = 3600e3;


test("開關：打開與關閉寫入 status，非布林值 400", async () => {
  const w = await world();
  assert.deepEqual((await w.call("GET", "/api/visit/status", { origin: null })).json, { protocol: PROTOCOL, enabled: false, site_url: SELF, joined: [] });
  assert.equal((await w.post("/api/admin/visit/settings", { enabled: "yes" })).status, 400);
  const on = await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal(on.status, 200);
  assert.equal(on.json.enabled, true);
  assert.equal((await w.call("GET", "/api/visit/status", { origin: null })).json.enabled, true);
  const off = await w.post("/api/admin/visit/settings", { enabled: false });
  assert.equal(off.json.enabled, false);
  assert.equal(off.json.register, null);
  assert.equal((await w.call("GET", "/api/visit/status", { origin: null })).json.enabled, false);
});

test("status：公開、可快取 5 分鐘、沒有 DB 時回關閉、錯誤方法 405", async () => {
  const w = await world();
  const r = await w.call("GET", "/api/visit/status", { origin: null });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("cache-control"), /max-age=300/);
  assert.equal((await w.call("POST", "/api/visit/status", { origin: null })).status, 405);
  const noDb = createHandler({ fetchImpl: w.fetchImpl, now: w.a.now });
  const res = await noDb(new Request("https://worker.example.org/api/visit/status"), { ALLOW_ORIGIN: ORIGIN });
  assert.deepEqual(await res.json(), { protocol: PROTOCOL, enabled: false, site_url: "https://khmap.08009527.xyz", joined: [] });
});

test("打開開關：向名冊登記本站（HTTP 送 VISIT_DIRECTORY，本站不再擔任名冊）；名冊回報失敗時開關仍打開並回報原因", async () => {
  const w = await world();
  let regBody = null;
  w.registry.register = async (u, init) => {
    assert.equal(init.method, "POST");
    regBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const r = await w.post("/api/admin/visit/settings", { enabled: true });
  assert.deepEqual(r.json.register, { ok: true, reason: null });
  assert.deepEqual(regBody, { site_url: SELF });
  assert.equal(w.calls.filter((c) => new URL(c.url).host === "worker.example.org").length, 0, "沒有對本站發請求");
  // 名冊讀不到本站名片
  w.registry.register = async () => new Response(JSON.stringify({ error: "名片讀取失敗：連線失敗" }), { status: 502, headers: { "content-type": "application/json" } });
  const bad = await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal(bad.json.enabled, true);
  assert.equal(bad.json.register.ok, false);
  assert.match(bad.json.register.reason, /名片讀取失敗/);
  // 名冊回應格式不對
  w.registry.register = async () => new Response(JSON.stringify({ nope: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  assert.equal((await w.post("/api/admin/visit/settings", { enabled: true })).json.register.ok, false);
});


test("只有必填欄位的名片：後台列表與加入快照都處理缺欄位", async () => {
  const w = await world();
  w.sites.set("blog.example.org", { card: minimal("blog.example.org"), status: { protocol: PROTOCOL, enabled: true }, mode: "ok" });
  w.registry.list = () => listOf([minimal("blog.example.org")]);
  await w.post("/api/admin/visit/settings", { enabled: true });
  const adminList = await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin });
  assert.deepEqual(adminList.json.sites[0], { ...minimal("blog.example.org"), joined: false });
  assert.ok(!("is_directory" in adminList.json), "本站不再擔任名冊，回應不再帶 is_directory");
  const j = await w.post("/api/admin/visit/join", { site_url: "https://blog.example.org" });
  assert.equal(j.status, 200);
  const st = (await w.call("GET", "/api/visit/status", { origin: null })).json;
  assert.equal(st.joined.length, 1);
  assert.deepEqual({ ...st.joined[0], joined_at: undefined }, { ...minimal("blog.example.org"), joined_at: undefined });
  assert.ok(!("lat" in st.joined[0]) && !("color" in st.joined[0]) && !("poi_count" in st.joined[0]));
});


test("名片欄位驗證：型別、長度、顏色、網址、經緯度、選填欄位", () => {
  const ok = full("v.example.org");
  assert.deepEqual(parseCard({ ...ok, extra: "丟棄" }), ok);
  const bad = (over, re) => assert.throws(() => parseCard({ ...ok, ...over }), re);
  bad({ name: { zh: "字".repeat(41) } }, /name\.zh/);
  bad({ name: { zh: "" } }, /name\.zh/);
  bad({ name: { zh: "好", en: "e".repeat(41) } }, /name\.en/);
  bad({ name: "字串" }, /name/);
  bad({ city: { zh: "x".repeat(41) } }, /city\.zh/);
  bad({ color: "red" }, /color/);
  bad({ color: "#fff" }, /color/);
  bad({ color: 123 }, /color/);
  bad({ lat: 91 }, /lat/);
  bad({ lng: -181 }, /lng/);
  bad({ lat: "22" }, /lat/);
  bad({ lat: undefined }, /同時提供/);
  bad({ poi_count: -1 }, /poi_count/);
  bad({ poi_count: 1.5 }, /poi_count/);
  bad({ site_url: "http://v.example.org" }, /https/);
  bad({ api_url: "https://10.0.0.1" }, /IP/);
  bad({ protocol: "khmap-visit/2" }, /協定版本/);
  assert.throws(() => parseCard(null), /JSON 物件/);
  // 站名當純文字保存，不做任何轉換
  assert.equal(parseCard({ ...ok, name: { zh: "<img src=x onerror=alert(1)>" } }).name.zh, "<img src=x onerror=alert(1)>");
  // 選填欄位全部缺少
  assert.deepEqual(parseCard(minimal("m.example.org")), minimal("m.example.org"));
  assert.equal(parseCard({ ...ok, color: "#AABBCC" }).color, "#aabbcc");
});

test("每頁 3 筆：後台列表分頁（page 轉給名冊），page 不合法 400，超出範圍回空", async () => {
  assert.equal(PER_PAGE, 3);
  const w = await world();
  await w.post("/api/admin/visit/settings", { enabled: true });
  const everyone = Array.from({ length: 8 }, (_, i) => full(`p${i}.example.org`));
  w.registry.list = (u) => {
    const p = Number(u.searchParams.get("page"));
    return listOf(everyone.slice((p - 1) * 3, p * 3), { page: p, total: 8, total_pages: 3 });
  };
  const a2 = await w.call("GET", "/api/admin/visit/directory?page=2", { cookie: w.admin });
  assert.equal(a2.status, 200);
  assert.equal(a2.json.sites.length, 3);
  assert.equal(a2.json.page, 2);
  assert.equal(a2.json.total_pages, 3);
  const a3 = await w.call("GET", "/api/admin/visit/directory?page=3", { cookie: w.admin });
  assert.equal(a3.json.sites.length, 2);
  assert.equal((await w.call("GET", "/api/admin/visit/directory?page=4", { cookie: w.admin })).json.sites.length, 0);
  assert.equal((await w.call("GET", "/api/admin/visit/directory?page=0", { cookie: w.admin })).status, 400);
  assert.equal((await w.call("GET", "/api/admin/visit/directory?page=abc", { cookie: w.admin })).status, 400);
});


test("加入與移除：逐站加入，快照出現在 status；關閉開關後小島消失、重新打開恢復；移除只影響單一站", async () => {
  const w = await world();
  w.add("j1.example.org");
  w.add("j2.example.org");
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://j1.example.org" })).status, 409, "本站開關沒開不能加入");
  await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal((await w.post("/api/admin/visit/join", { site_url: SELF })).status, 400, "不能加入自己");
  w.sites.get("j2.example.org").status.enabled = false;
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://j2.example.org" })).status, 409, "對方開關沒開不能加入");
  w.sites.get("j2.example.org").status.enabled = true;
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://j1.example.org" })).status, 200);
  let st = (await w.call("GET", "/api/visit/status", { origin: null })).json;
  assert.deepEqual(st.joined.map((s) => s.site_url), ["https://j1.example.org"], "只加入 j1，沒有全部加入");
  assert.equal(st.joined[0].name.zh, "地圖 j1.example.org");
  await w.post("/api/admin/visit/join", { site_url: "https://j2.example.org" });
  assert.equal((await w.call("GET", "/api/visit/status", { origin: null })).json.joined.length, 2);
  await w.post("/api/admin/visit/settings", { enabled: false });
  assert.deepEqual((await w.call("GET", "/api/visit/status", { origin: null })).json.joined, []);
  await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal((await w.call("GET", "/api/visit/status", { origin: null })).json.joined.length, 2);
  const left = await w.post("/api/admin/visit/leave", { site_url: "https://j1.example.org" });
  assert.deepEqual(left.json, { ok: true, removed: 1 });
  st = (await w.call("GET", "/api/visit/status", { origin: null })).json;
  assert.deepEqual(st.joined.map((s) => s.site_url), ["https://j2.example.org"]);
  assert.equal((await w.post("/api/admin/visit/leave", { site_url: "https://j1.example.org" })).json.removed, 0);
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "http://j1.example.org" })).status, 400);
  // 後台列表標示已加入
  w.registry.list = () => listOf([full("j1.example.org"), full("j2.example.org")]);
  const adm = await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin });
  assert.deepEqual(adm.json.sites.map((s) => [s.site_url, s.joined]), [["https://j1.example.org", false], ["https://j2.example.org", true]]);
});

test("管理員權限：未登入 401、非管理員 403（全部管理端點）", async () => {
  const w = await world();
  const bob = await w.a.loginAs("bob", "鮑伯");
  const eps = [["POST", "/api/admin/visit/settings", { enabled: true }], ["GET", "/api/admin/visit/directory"], ["POST", "/api/admin/visit/join", { site_url: "https://x.example.org" }], ["POST", "/api/admin/visit/leave", { site_url: "https://x.example.org" }], ["POST", "/api/admin/visit/directory/block", { site_url: "https://x.example.org", blocked: true }]];
  for (const [m, p, body] of eps) {
    assert.equal((await w.call(m, p, { cookie: bob, body })).status, 403, p);
    assert.equal((await w.call(m, p, { body })).status, 401, p);
  }
  assert.equal(w.a.db.raw.prepare("SELECT COUNT(*) n FROM visit_settings").get().n, 0);
});

test("Origin 檢查：管理端的寫入沒帶或來源不在名單 403", async () => {
  const w = await world();
  assert.equal((await w.post("/api/admin/visit/settings", { enabled: true }, { origin: null })).status, 403);
  assert.equal((await w.post("/api/admin/visit/settings", { enabled: true }, { origin: "https://evil.example.org" })).status, 403);
  assert.equal(w.a.db.raw.prepare("SELECT COUNT(*) n FROM visit_settings").get().n, 0);
  assert.equal((await w.post("/api/admin/visit/settings", { enabled: true })).status, 200);
});

test("名冊 HTTP 路徑：後台列表呼叫 VISIT_DIRECTORY（帶 self 與 page）並重新驗證每筆；登記改送 HTTP", async () => {
  const w = await world({ VISIT_DIRECTORY: REGISTRY });
  let regBody = null;
  w.registry.list = (u) => {
    assert.equal(u.searchParams.get("protocol"), PROTOCOL);
    assert.equal(u.searchParams.get("self"), SELF);
    assert.equal(u.searchParams.get("page"), "2");
    return new Response(JSON.stringify({ total: 5, total_pages: 2, sites: [full("r1.example.org"), minimal("r2.example.org"), full("r3.example.org", { color: "red" }), { protocol: PROTOCOL, site_url: "https://10.0.0.1", api_url: "https://api.x.org", name: { zh: "x" } }] }), { status: 200 });
  };
  w.registry.register = async (u, init) => {
    regBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const on = await w.post("/api/admin/visit/settings", { enabled: true });
  assert.deepEqual(on.json.register, { ok: true, reason: null });
  assert.deepEqual(regBody, { site_url: SELF });
  const r = await w.call("GET", "/api/admin/visit/directory?page=2", { cookie: w.admin });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.sites.map((s) => s.site_url), ["https://r1.example.org", "https://r2.example.org"], "不合格的兩筆被丟掉");
  assert.equal(r.json.total, 5);
  assert.ok(!("is_directory" in r.json), "本站不再擔任名冊，回應不再帶 is_directory");
  // 名冊回 409（例如開關沒開）：登記失敗回報原因，開關仍打開
  w.registry.register = async () => new Response(JSON.stringify({ error: "協定版本不符，本名冊只接受 khmap-visit/1" }), { status: 409, headers: { "content-type": "application/json" } });
  const fail = await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal(fail.json.enabled, true);
  assert.equal(fail.json.register.ok, false);
  assert.match(fail.json.register.reason, /協定版本/);
  // 名冊連不上：後台列表 502
  w.registry.list = async () => new Response("x", { status: 500 });
  assert.equal((await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin })).status, 502);
});

test("後台列表需要本站開關打開", async () => {
  const w = await world();
  assert.equal((await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin })).status, 409);
});

test("api_url 主機等於請求主機：加入直接讀本機 D1，不對該主機發 HTTP；別人的名片借用本站資料代理回 422", async () => {
  const w = await world();
  w.add("thief.example.org", { api_url: "https://worker.example.org" });
  await w.post("/api/admin/visit/settings", { enabled: true });
  // 別人的名片借用本站資料代理：本機 status 的 site_url 是本站，不等於名片的 site_url，422
  const r = await w.post("/api/admin/visit/join", { site_url: "https://thief.example.org" });
  assert.equal(r.status, 422);
  assert.match(r.json.error, /status/);
  assert.equal(w.calls.filter((c) => new URL(c.url).host === "worker.example.org").length, 0);
});

test("api_url 所有權：加入時 status 的 site_url 缺少、不同 origin 回 422；名片把 api_url 指到別人的站借不到對方的開關", async () => {
  const w = await world();
  const victim = w.add("victim.example.org");
  w.add("mine.example.org", { api_url: "https://api.victim.example.org" });
  await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://mine.example.org" })).status, 422);
  victim.status.site_url = undefined; // JSON 序列化後沒有 site_url
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://victim.example.org" })).status, 422, "status 沒有 site_url");
  victim.status.site_url = "http://victim.example.org";
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://victim.example.org" })).status, 422, "site_url 不合格");
  delete victim.status.site_url;
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://victim.example.org" })).status, 200);
});


test("已加入的站重新確認：status 每次最多重讀 1 個超過 24 小時的站；失敗不回傳、1 小時內不重試、成功後恢復並更新快照", async () => {
  const w = await world();
  const hosts = ["r1", "r2", "r3"].map((s) => `${s}.example.org`);
  hosts.forEach((h) => w.add(h));
  await w.post("/api/admin/visit/settings", { enabled: true });
  for (const h of hosts) assert.equal((await w.post("/api/admin/visit/join", { site_url: `https://${h}` })).status, 200);
  const status = async () => (await w.call("GET", "/api/visit/status", { origin: null })).json;
  const jrow = (h) => w.a.db.raw.prepare("SELECT * FROM visit_joined WHERE site_url = ?").get(`https://${h}`);
  w.calls.length = 0;
  // 24 小時內不重讀
  w.a.now.advance(23 * HOUR);
  assert.equal((await status()).joined.length, 3);
  assert.equal(w.cardCalls().length, 0);
  // 超過 24 小時：每次 status 只重讀 1 個（依確認時間舊到新，同時間依網址）；r1 開關關了
  w.a.now.advance(2 * HOUR);
  w.sites.get("r1.example.org").status.enabled = false;
  w.sites.get("r2.example.org").mode = "text";
  let st = await status();
  assert.equal(w.cardCalls().length, 1);
  assert.deepEqual(st.joined.map((s) => s.site_url), ["https://r2.example.org", "https://r3.example.org"], "r1 失敗不回傳");
  assert.equal(jrow("r1.example.org").active, 0);
  st = await status();
  assert.equal(w.cardCalls().length, 2);
  assert.deepEqual(st.joined.map((s) => s.site_url), ["https://r3.example.org"], "r2 讀不到也不回傳");
  w.sites.get("r3.example.org").card.name = { zh: "改名的 r3" };
  st = await status();
  assert.equal(w.cardCalls().length, 3);
  assert.equal(st.joined[0].name.zh, "改名的 r3", "確認成功時更新名片快照");
  // 三個都剛嘗試過：1 小時內不再重讀
  w.calls.length = 0;
  await status();
  assert.equal(w.cardCalls().length, 0);
  // 1 小時後 r1 恢復開關、r2 恢復名片：每次一個，確認成功後重新出現
  w.sites.get("r1.example.org").status.enabled = true;
  w.sites.get("r2.example.org").mode = "ok";
  w.a.now.advance(HOUR + 1);
  st = await status();
  assert.equal(w.cardCalls().length, 1);
  assert.equal(st.joined.length, 2);
  st = await status();
  assert.deepEqual(st.joined.map((s) => s.site_url).sort(), ["https://r1.example.org", "https://r2.example.org", "https://r3.example.org"]);
  assert.equal(jrow("r1.example.org").active, 1);
  // 本站開關關閉時不重讀、不回傳
  await w.post("/api/admin/visit/settings", { enabled: false });
  w.a.now.advance(30 * HOUR);
  w.calls.length = 0;
  assert.deepEqual((await status()).joined, []);
  assert.equal(w.cardCalls().length, 0);
});

test("migration 0005：既有的已加入資料以加入時間作為確認時間，並維持 active = 1", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readFileSync } = await import("node:fs");
  const dir = new URL("../migrations/", import.meta.url);
  const db = new DatabaseSync(":memory:");
  for (const f of ["0001_init.sql", "0002_publish.sql", "0003_visits.sql", "0004_visit.sql"]) db.exec(readFileSync(new URL(f, dir), "utf8"));
  db.prepare("INSERT INTO visit_joined (site_url, card, joined_at) VALUES ('https://old.example.org', '{}', 12345)").run();
  db.exec(readFileSync(new URL("0005_visit_reconfirm.sql", dir), "utf8"));
  assert.deepEqual({ ...db.prepare("SELECT confirmed_at, checked_at, active FROM visit_joined").get() }, { confirmed_at: 12345, checked_at: 12345, active: 1 });
});

// 已加入站重新確認的時間：名片與對方 status 各慢 SLOW 毫秒（真實計時，數值縮小以免拖慢測試）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function slowWorld(slowMs, extra = {}) {
  const w = await world();
  w.add("slow1.example.org");
  w.add("slow2.example.org");
  await w.post("/api/admin/visit/settings", { enabled: true });
  await w.post("/api/admin/visit/join", { site_url: "https://slow1.example.org" });
  await w.post("/api/admin/visit/join", { site_url: "https://slow2.example.org" });
  w.a.now.advance(25 * HOUR);
  const slowFetch = async (url, init) => {
    if (String(url).includes("slow")) await sleep(slowMs);
    return w.fetchImpl(url, init);
  };
  const handle = createHandler({ fetchImpl: slowFetch, now: w.a.now, visitTimeoutMs: 3000, onSubmissionApproved: async () => {}, ...extra });
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const status = async (withCtx) => {
    const t = Date.now();
    const res = await handle(new Request("https://worker.example.org/api/visit/status"), w.a.env, withCtx ? ctx : undefined);
    return { json: await res.json(), ms: Date.now() - t };
  };
  const jrow = (h) => w.a.db.raw.prepare("SELECT * FROM visit_joined WHERE site_url = ?").get(`https://${h}`);
  return { w, status, pending, jrow };
}

test("status 不被慢速的對方拖住：有 ctx 時重新確認在背景執行，本次回應用目前的資料，下一次 status 才反映結果", async () => {
  const { w, status, pending, jrow } = await slowWorld(300, { visitReconfirmMs: 3000 });
  w.sites.get("slow1.example.org").card.name = { zh: "慢站改名" };
  const first = await status(true);
  assert.ok(first.ms < 150, `回應花了 ${first.ms} ms（名片與 status 各慢 300 ms，應該不等重新確認）`);
  assert.equal(first.json.joined.length, 2, "本次回應仍帶目前 active 的兩個站");
  assert.equal(first.json.joined[0].name.zh, "地圖 slow1.example.org", "還是舊快照");
  assert.equal(pending.length, 1, "重新確認交給 ctx.waitUntil");
  await Promise.all(pending);
  assert.equal(jrow("slow1.example.org").confirmed_at, w.a.now());
  const next = await status(true);
  assert.equal(next.json.joined.find((s) => s.site_url === "https://slow1.example.org").name.zh, "慢站改名", "下一次 status 反映背景確認的結果");
  await Promise.all(pending); // 上面 next 這次請求排的背景確認（slow2）也跑完
  // 再過 25 小時：對方 slow1 開關關了。背景完成前本次仍回傳，完成後下一次 status 不回傳
  pending.length = 0;
  w.a.now.advance(25 * HOUR);
  w.sites.get("slow1.example.org").status.enabled = false;
  assert.equal((await status(true)).json.joined.length, 2, "背景確認還沒完成，本次仍回傳");
  await Promise.all(pending);
  assert.deepEqual((await status(true)).json.joined.map((s) => s.site_url), ["https://slow2.example.org"]);
});

test("整體期限：背景確認超過期限就放棄，不把站標成停用，checked_at 仍更新（1 小時內不再重試）", async () => {
  const { w, status, pending, jrow } = await slowWorld(500, { visitReconfirmMs: 250 });
  const before = jrow("slow1.example.org");
  const r = await status(true);
  assert.ok(r.ms < 150);
  await Promise.all(pending);
  const after = jrow("slow1.example.org");
  assert.equal(after.active, 1, "逾時不改 active");
  assert.equal(after.confirmed_at, before.confirmed_at, "沒有確認成功，confirmed_at 不變");
  assert.equal(after.checked_at, w.a.now(), "checked_at 已更新");
  assert.equal(JSON.parse(after.card).name.zh, "地圖 slow1.example.org", "快照不變");
  await sleep(1500); // 放棄後的背景請求自然結束，也不會再回頭改狀態
  assert.equal(jrow("slow1.example.org").active, 1);
  assert.equal(jrow("slow1.example.org").confirmed_at, before.confirmed_at);
  // 1 小時內不再重試同一個站：這次輪到另一個站
  pending.length = 0;
  w.cardCalls().length = 0;
  w.calls.length = 0;
  await status(true);
  await Promise.all(pending);
  assert.ok(w.calls.every((c) => !c.url.includes("slow1")), "slow1 在 1 小時內不被重讀");
});

test("沒有 ctx（測試或舊呼叫）：在回應前等待，但整體期限內沒完成就放棄、不改 active", async () => {
  const { w, status, jrow } = await slowWorld(600, { visitReconfirmMs: 300 });
  const r = await status(false);
  assert.ok(r.ms >= 250 && r.ms < 800, `等了 ${r.ms} ms（期限 300 ms）`);
  assert.equal(r.json.joined.length, 2, "逾時不把站拿掉");
  assert.equal(jrow("slow1.example.org").active, 1);
  assert.equal(jrow("slow1.example.org").checked_at, w.a.now());
  await sleep(1500);
});

test("沒有 ctx 時整體期限預設 3 秒，有 ctx 預設 6 秒（常數）", async () => {
  const m = await import("../src/visit.js");
  assert.equal(m.JOINED_RECONFIRM_DEADLINE_INLINE_MS, 3000);
  assert.equal(m.JOINED_RECONFIRM_DEADLINE_BG_MS, 6000);
});

// ---- 名冊搬到獨立 Worker 後的站端行為（service binding DIRECTORY、舊端點轉送、封鎖移除） ----

// 假的 service binding：記錄每次呼叫收到的 Request，回應由 reply 決定
function fakeBinding(reply) {
  const seen = [];
  return {
    seen,
    fetch: async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      seen.push({ url: req.url, method: req.method, headers: Object.fromEntries(req.headers), body: req.method === "GET" ? "" : await req.clone().text(), init });
      return reply(req);
    },
  };
}

test("舊名冊端點轉送：有 binding 時原請求（路徑、查詢、方法、body、CF-Connecting-IP）原樣交給 DIRECTORY，回應原樣回傳", async () => {
  const w = await world();
  const binding = fakeBinding(() => new Response(JSON.stringify({ ok: true, from: "directory" }), { status: 201, headers: { "content-type": "application/json", "x-from": "directory", "retry-after": "7" } }));
  const env = { ...w.a.env, DIRECTORY: binding };
  const post = await w.call("POST", "/api/visit/directory/register", { origin: null, ip: "203.0.113.9", body: { site_url: "https://fwd.example.org" }, env });
  assert.equal(post.status, 201, "狀態碼原樣");
  assert.deepEqual(post.json, { ok: true, from: "directory" });
  assert.equal(post.headers.get("x-from"), "directory", "標頭原樣");
  assert.equal(post.headers.get("retry-after"), "7");
  const s = binding.seen[0];
  assert.equal(s.method, "POST");
  assert.equal(new URL(s.url).pathname, "/api/visit/directory/register");
  assert.equal(s.headers["cf-connecting-ip"], "203.0.113.9", "原始用戶端 IP 帶到名冊 Worker");
  assert.equal(s.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(s.body), { site_url: "https://fwd.example.org" });
  const get = await w.call("GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}&page=2&self=${encodeURIComponent(SELF)}`, { origin: null, ip: "203.0.113.10", env });
  assert.equal(get.status, 201);
  const g = binding.seen[1];
  assert.equal(g.method, "GET");
  assert.equal(new URL(g.url).pathname, "/api/visit/directory/list");
  assert.equal(new URL(g.url).searchParams.get("page"), "2");
  assert.equal(new URL(g.url).searchParams.get("self"), SELF);
  assert.equal(g.headers["cf-connecting-ip"], "203.0.113.10");
  // 名冊回錯誤也原樣回傳（例如 429、403）
  const limited = fakeBinding(() => new Response(JSON.stringify({ error: "登記次數過多，請一小時後再試" }), { status: 429, headers: { "content-type": "application/json" } }));
  const r429 = await w.call("POST", "/api/visit/directory/register", { origin: null, body: { site_url: "https://x.example.org" }, env: { ...w.a.env, DIRECTORY: limited } });
  assert.equal(r429.status, 429);
  assert.match(r429.json.error, /登記次數過多/);
  assert.equal(w.calls.length, 0, "轉送不經公開網址");
});

test("舊名冊端點轉送：沒有 binding 回 503 並說明名冊已搬到新網址；本站不再自己處理名冊", async () => {
  const w = await world();
  for (const [m, p] of [["POST", "/api/visit/directory/register"], ["GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}`]]) {
    const r = await w.call(m, p, { origin: null, body: { site_url: "https://x.example.org" } });
    assert.equal(r.status, 503, p);
    assert.match(r.json.error, /directory\.08009527\.xyz/);
  }
  assert.equal(w.calls.length, 0);
  assert.equal(w.a.db.raw.prepare("SELECT COUNT(*) n FROM visit_directory").get().n, 0, "沒有寫入本站的舊名冊表");
});

test("封鎖端點：khmap-api 一律回 410（需先通過管理者驗證），不再改動任何資料", async () => {
  const w = await world();
  const bob = await w.a.loginAs("bob", "鮑伯");
  const body = { site_url: "https://x.example.org", blocked: true, reason: "x" };
  const r = await w.post("/api/admin/visit/directory/block", body);
  assert.equal(r.status, 410);
  assert.match(r.json.error, /名冊後台/);
  assert.equal((await w.call("POST", "/api/admin/visit/directory/block", { cookie: bob, body })).status, 403, "非管理者仍是 403");
  assert.equal((await w.call("POST", "/api/admin/visit/directory/block", { body })).status, 401, "未登入仍是 401");
  assert.equal(w.calls.length, 0);
});

test("後台列表與登記走 service binding：有 env.DIRECTORY 就優先用 binding，不發 HTTP", async () => {
  const w = await world();
  const binding = fakeBinding((req) => {
    const u = new URL(req.url);
    if (u.pathname === "/api/visit/directory/list") return listOf([full("b1.example.org")], { total: 1 });
    if (u.pathname === "/api/visit/directory/register") return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    return new Response("no", { status: 404 });
  });
  const env = { ...w.a.env, DIRECTORY: binding };
  const on = await w.call("POST", "/api/admin/visit/settings", { cookie: w.admin, body: { enabled: true }, env });
  assert.deepEqual(on.json.register, { ok: true, reason: null });
  assert.deepEqual(JSON.parse(binding.seen[0].body), { site_url: SELF });
  assert.equal(binding.seen[0].method, "POST");
  const r = await w.call("GET", "/api/admin/visit/directory?page=2", { cookie: w.admin, env });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.sites.map((s) => s.site_url), ["https://b1.example.org"]);
  const l = new URL(binding.seen[1].url);
  assert.equal(l.pathname, "/api/visit/directory/list");
  assert.equal(l.searchParams.get("page"), "2");
  assert.equal(l.searchParams.get("self"), SELF);
  assert.equal(l.searchParams.get("protocol"), PROTOCOL);
  assert.equal(w.calls.filter((c) => c.url.startsWith(REGISTRY)).length, 0, "沒有走 HTTP 打名冊");
  // binding 回錯誤：後台列表 502；binding 的回應一樣要逐筆重新驗證
  const bad = fakeBinding(() => new Response("x", { status: 500 }));
  assert.equal((await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin, env: { ...w.a.env, DIRECTORY: bad } })).status, 502);
  const dirty = fakeBinding(() => listOf([full("ok.example.org"), { protocol: PROTOCOL, site_url: "https://10.0.0.1", api_url: "https://api.x.org", name: { zh: "x" } }]));
  const d = await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin, env: { ...w.a.env, DIRECTORY: dirty } });
  assert.deepEqual(d.json.sites.map((s) => s.site_url), ["https://ok.example.org"]);
});

test("VISIT_DIRECTORY 等於請求主機也不再當成自己是名冊：一律 HTTP 呼叫（isSelfDirectory 已移除）", async () => {
  const w = await world({ VISIT_DIRECTORY: "https://worker.example.org" });
  await w.post("/api/admin/visit/settings", { enabled: true });
  const r = await w.call("GET", "/api/admin/visit/directory", { cookie: w.admin });
  assert.equal(r.status, 502, "對方沒有回應（mock 回 599）就是名冊連不上，不會讀本機資料表");
  assert.ok(w.calls.some((c) => c.url.startsWith("https://worker.example.org/api/visit/directory/list")));
  assert.equal(DEFAULT_DIRECTORY, "https://directory.08009527.xyz");
});

test("join 不再查本機名冊的封鎖狀態：本站資料庫裡就算有舊的 visit_directory 封鎖紀錄也不影響加入", async () => {
  const w = await world();
  w.add("legacy.example.org");
  w.a.db.raw.prepare("INSERT INTO visit_directory (site_url, card, status, registered_at, checked_at, confirmed_at, blocked, block_reason) VALUES (?, '{}', 'active', 1, 1, 1, 1, '舊資料')").run("https://legacy.example.org");
  await w.post("/api/admin/visit/settings", { enabled: true });
  assert.equal((await w.post("/api/admin/visit/join", { site_url: "https://legacy.example.org" })).status, 200);
});
