// 串門子名冊 Worker（worker/src/directory-index.js、visit-directory.js、access-jwt.js）測試：外部網站與 Access 公鑰用假的 fetch，不發出真實請求。
// 前半是從 visit.test.mjs 搬來的名冊測試（高雄站不再擔任名冊），封鎖與解封改走名冊後台 API（需 Access JWT）；後半是 Access 驗證與後台頁。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createDirectoryHandler } from "../src/directory-index.js";
import { PER_PAGE, PROTOCOL, parseOrigin } from "../src/visit-shared.js";
import { makeKeyPair, signJwt } from "./app-helpers.mjs";
import { MemoryKV, clock } from "./helpers.mjs";
import { makeD1 } from "./d1.mjs";

const HOST = "https://directory.example.org";
const TEAM = "team.cloudflareaccess.com";
const AUD = "aud-tag-123";
const CERTS_URL = `https://${TEAM}/cdn-cgi/access/certs`;
const SELF = "https://self-map.example.org";
const HOUR = 3600e3;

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

// 假的世界：站台（名片與狀態）、Access 公鑰端點、名冊 Worker（自己的 D1 與 KV）
async function world(extraEnv = {}) {
  const now = clock();
  const db = makeD1("../migrations-directory/");
  const kv = new MemoryKV(now);
  const sites = new Map(); // host -> { card, status, mode }
  const calls = [];
  const access = { keys: await makeKeyPair(), kid: "k1", certsFail: false, certsHits: 0 };
  const jr = (body, status = 200, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  const add = (host, over = {}, st = {}, mode = "ok") => {
    const s = { card: full(host, over), status: { protocol: PROTOCOL, enabled: true, ...st }, mode };
    sites.set(host, s);
    return s;
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), init });
    if (String(url) === CERTS_URL) {
      access.certsHits++;
      if (access.certsFail) return new Response("down", { status: 500 });
      return jr({ keys: [{ ...access.keys.jwk, kid: access.kid, use: "sig", alg: "RS256" }], public_cert: { kid: access.kid, cert: "-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----" }, public_certs: [] });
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
  const env = { DB: db, CACHE: kv, ALLOW_ORIGIN: "*", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...extraEnv };
  const handle = createDirectoryHandler({ fetchImpl, now, visitTimeoutMs: 100 });

  const claims = (over = {}) => ({ iss: `https://${TEAM}`, aud: [AUD], sub: "u1", email: "boss@example.org", iat: Math.floor(now() / 1000), nbf: Math.floor(now() / 1000) - 10, exp: Math.floor(now() / 1000) + 3600, ...over });
  const jwt = (over = {}, opts = {}) => signJwt(opts.key || access.keys.privateKey, { alg: "RS256", kid: opts.kid || access.kid, typ: "JWT", ...(opts.header || {}) }, claims(over));
  const call = async (method, path, o = {}) => {
    const headers = {};
    if (o.ip) headers["cf-connecting-ip"] = o.ip;
    if (o.origin) headers.origin = o.origin;
    if (o.token) headers["cf-access-jwt-assertion"] = o.token;
    let body;
    if (method === "POST") {
      headers["content-type"] = o.ct || "application/json";
      body = o.raw ?? JSON.stringify(o.body ?? {});
    }
    const res = await handle(new Request(`${HOST}${path}`, { method, headers, body }), o.env || env);
    const ct = res.headers.get("content-type") || "";
    return { status: res.status, json: ct.includes("json") ? await res.json() : null, text: ct.includes("json") ? null : await res.text(), headers: res.headers };
  };
  const reg = (host, ip) => call("POST", "/api/visit/directory/register", { ip, body: { site_url: `https://${host}` } });
  const list = (q = "", self = SELF) => call("GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}&self=${encodeURIComponent(self)}${q}`);
  // 後台請求：預設帶有效 JWT；寫入帶本站 Origin
  const admin = async (method, path, body, o = {}) => call(method, path, { token: o.token === undefined ? await jwt() : o.token, origin: method === "GET" ? undefined : HOST, body, ...o.extra });
  const block = (site, blocked, reason) => admin("POST", "/api/admin/directory/block", { site_url: `https://${site}`, blocked, reason });
  const row = (host) => db.raw.prepare("SELECT * FROM visit_directory WHERE site_url = ?").get(`https://${host}`);
  const cardCalls = () => calls.filter((c) => c.url.endsWith("/.well-known/khmap-card.json"));
  return { now, db, kv, env, sites, calls, access, add, fetchImpl, handle, call, reg, list, admin, block, row, cardCalls, jwt, claims };
}

// ---- 名冊功能（從 visit.test.mjs 搬來） ----

test("登記成功：寫入名冊並出現在列表；選填欄位完整保存", async () => {
  const w = await world();
  w.add("tainan.example.org");
  const r = await w.reg("tainan.example.org");
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  const l = await w.list();
  assert.equal(l.json.total, 1);
  assert.deepEqual(l.json.sites[0], full("tainan.example.org"));
  assert.ok(w.cardCalls().every((c) => c.init.redirect === "manual"), "讀名片一律 redirect: manual");
});

test("只有必填欄位的名片：登記成功、列表處理缺欄位", async () => {
  const w = await world();
  w.sites.set("blog.example.org", { card: minimal("blog.example.org"), status: { protocol: PROTOCOL, enabled: true }, mode: "ok" });
  assert.equal((await w.reg("blog.example.org")).status, 200);
  assert.deepEqual((await w.list()).json.sites[0], minimal("blog.example.org"));
});

test("版本不符：名片或狀態的協定不是 khmap-visit/1 都回 409", async () => {
  const w = await world();
  w.add("old.example.org", { protocol: "khmap-visit/2" });
  const r = await w.reg("old.example.org");
  assert.equal(r.status, 409);
  assert.match(r.json.error, /協定版本/);
  w.add("old2.example.org", {}, { protocol: "khmap-visit/0" });
  assert.equal((await w.reg("old2.example.org")).status, 409);
  assert.equal(w.row("old.example.org"), undefined);
});

test("開關沒開：登記回 409，已在名冊的站標成停用並從列表消失", async () => {
  const w = await world();
  const s = w.add("off.example.org", {}, { enabled: false });
  assert.equal((await w.reg("off.example.org")).status, 409);
  assert.equal(w.row("off.example.org"), undefined, "沒登記過就不寫入");
  s.status.enabled = true;
  await w.reg("off.example.org");
  assert.equal((await w.list()).json.total, 1);
  s.status.enabled = false;
  assert.equal((await w.reg("off.example.org")).status, 409);
  assert.equal(w.row("off.example.org").status, "inactive");
  assert.equal((await w.list()).json.total, 0);
});

test("網域不符：名片的 site_url 與登記網址不同網域回 422", async () => {
  const w = await world();
  w.add("a.example.org", { site_url: "https://b.example.org" });
  const r = await w.reg("a.example.org");
  assert.equal(r.status, 422);
  assert.match(r.json.error, /網域/);
});

test("拒絕 IP、localhost、內網與保留網域、非 https、埠號、帳密、路徑：不發出任何請求", async () => {
  const w = await world();
  const bads = [
    "https://127.0.0.1", "https://10.0.0.5", "https://192.168.1.1", "https://172.16.0.1", "https://169.254.169.254", "https://[::1]", "https://[fe80::1]", "https://[::ffff:7f00:1]",
    "https://2130706433", "https://0x7f.0.0.1", "https://localhost", "https://app.localhost", "https://printer.local", "https://nas.internal", "https://router.lan", "https://x.test",
    "http://ok.example.org", "https://ok.example.org:8443", "https://user:pw@ok.example.org", "https://ok.example.org/path", "https://ok.example.org/?q=1", "ftp://ok.example.org", "not a url", "https://singlelabel", "https://1.2.3.4.5",
  ];
  let n = 0;
  for (const b of bads) {
    const r = await w.call("POST", "/api/visit/directory/register", { ip: `9.9.1.${++n}`, body: { site_url: b } });
    assert.equal(r.status, 400, b);
    assert.throws(() => parseOrigin(b), /不合格/, b);
  }
  assert.equal(w.calls.length, 0);
  assert.equal(parseOrigin("https://Tainan-Map.Example.ORG/"), "https://tainan-map.example.org");
  // 名片裡的 api_url 是內網或 IP：拒絕，且不會去連
  for (const api of ["https://169.254.169.254", "https://192.168.0.9", "https://localhost", "http://api.ok.example.org"]) {
    w.add("ok.example.org", { api_url: api });
    const r = await w.reg("ok.example.org", "9.9.9.2");
    assert.equal(r.status, 422, api);
  }
  assert.ok(w.calls.every((c) => new URL(c.url).hostname === "ok.example.org"));
});

test("轉址被拒：3xx 當失敗，不去連轉址目標", async () => {
  const w = await world();
  w.add("redir.example.org", {}, {}, "redirect");
  const r = await w.reg("redir.example.org");
  assert.equal(r.status, 502);
  assert.match(r.json.error, /轉址/);
  assert.ok(w.calls.every((c) => !c.url.includes("evil.example.org")));
});

test("超過 16 KB 拒絕（有 content-length 與串流兩種）；不是 JSON 也拒絕", async () => {
  const w = await world();
  w.add("big.example.org", {}, {}, "big");
  const r = await w.reg("big.example.org");
  assert.equal(r.status, 502);
  assert.match(r.json.error, /16 KB/);
  w.add("stream.example.org", {}, {}, "stream-big");
  const r2 = await w.reg("stream.example.org");
  assert.equal(r2.status, 502);
  assert.match(r2.json.error, /16 KB/);
  w.add("text.example.org", {}, {}, "text");
  assert.match((await w.reg("text.example.org")).json.error, /不是 JSON/);
});

test("逾時：對方沒有回應時在逾時後失敗", async () => {
  const w = await world();
  w.add("slow.example.org", {}, {}, "hang");
  const t0 = Date.now();
  const r = await w.reg("slow.example.org");
  assert.equal(r.status, 502);
  assert.match(r.json.error, /逾時/);
  assert.ok(Date.now() - t0 < 3000);
});

test("api_url 所有權：status 的 site_url 缺少、不同 origin 回 422；名冊不讀本機 status，api_url 指向名冊自己的主機也走 HTTP", async () => {
  const w = await world();
  const victim = w.add("victim.example.org");
  const mine = w.add("mine.example.org", { api_url: "https://api.victim.example.org" });
  const r = await w.reg("mine.example.org", "5.5.5.1");
  assert.equal(r.status, 422, "名片把 api_url 指到別人的站，借不到對方的 enabled");
  assert.equal(w.row("mine.example.org"), undefined);
  victim.status.site_url = undefined; // JSON 序列化後沒有 site_url
  assert.equal((await w.reg("victim.example.org", "5.5.5.2")).status, 422, "status 沒有 site_url");
  victim.status.site_url = "http://victim.example.org";
  assert.equal((await w.reg("victim.example.org", "5.5.5.3")).status, 422, "site_url 不合格");
  delete victim.status.site_url;
  assert.equal((await w.reg("victim.example.org", "5.5.5.4")).status, 200);
  assert.equal(mine.card.site_url, "https://mine.example.org");
  // api_url 的主機等於名冊自己的主機：名冊沒有站的 status 可讀，一律走 HTTP（mock 依 api_url 主機回應），不會讀自己的資料表
  w.add("loop.example.org", { api_url: HOST });
  const loop = await w.reg("loop.example.org", "5.5.5.5");
  assert.equal(loop.status, 200);
  assert.ok(w.calls.some((c) => c.url === `${HOST}/api/visit/status`), "對 api_url 發了 HTTP");
});

test("列表：排除自己、封鎖、停用與超過 7 天沒確認的站；protocol 參數", async () => {
  const w = await world();
  for (const h of ["self-map.example.org", "a.example.org", "b.example.org", "c.example.org", "old.example.org"]) w.add(h);
  w.sites.get("self-map.example.org").card.site_url = SELF;
  for (const h of ["self-map.example.org", "a.example.org", "b.example.org", "c.example.org", "old.example.org"]) assert.equal((await w.reg(h, `1.1.1.${h.length}`)).status, 200, h);
  // 封鎖 b；old 的確認時間改成 8 天前，且剛嘗試過（不觸發重讀）
  assert.equal((await w.block("b.example.org", true, "站名不當")).status, 200);
  w.db.raw.prepare("UPDATE visit_directory SET confirmed_at = ?, checked_at = ? WHERE site_url = ?").run(w.now() - 8 * 24 * HOUR, w.now(), "https://old.example.org");
  w.kv.map.clear();
  const l = await w.list("&page=1");
  assert.deepEqual(l.json.sites.map((s) => s.site_url).sort(), ["https://a.example.org", "https://c.example.org"]);
  assert.equal(l.json.total, 2);
  // 沒帶 self 時，自己也在列表中
  const all = await w.call("GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}`);
  assert.equal(all.json.total, 3);
  assert.equal((await w.call("GET", "/api/visit/directory/list")).status, 400);
  const other = await w.call("GET", "/api/visit/directory/list?protocol=khmap-visit/9");
  assert.deepEqual(other.json.sites, []);
});

test("封鎖：被封鎖的站不能再登記，解封後可回到列表；找不到的站 404；參數錯誤 400", async () => {
  const w = await world();
  w.add("bad.example.org");
  await w.reg("bad.example.org");
  assert.equal((await w.list()).json.total, 1);
  assert.equal((await w.block("bad.example.org", true)).status, 200);
  assert.equal((await w.list()).json.total, 0, "封鎖後立即從列表消失（快取已清）");
  assert.equal((await w.reg("bad.example.org")).status, 403);
  assert.equal((await w.block("bad.example.org", false)).status, 200);
  await w.reg("bad.example.org");
  assert.equal((await w.list()).json.total, 1);
  assert.equal((await w.block("nobody.example.org", true)).status, 404);
  assert.equal((await w.admin("POST", "/api/admin/directory/block", { site_url: "https://bad.example.org" })).status, 400);
  assert.equal((await w.block("bad.example.org", true, "x".repeat(201))).status, 400, "理由最多 200 字");
  assert.equal((await w.admin("POST", "/api/admin/directory/block", { site_url: "http://bad.example.org", blocked: true })).status, 400);
});

test("24 小時重新確認：列表請求順手重讀最多 3 個；讀不到或開關關了的標成停用；失敗的站 1 小時內不再重讀", async () => {
  const w = await world();
  const hosts = ["s1", "s2", "s3", "s4", "s5"].map((s) => `${s}.example.org`);
  hosts.forEach((h) => w.add(h));
  for (const [i, h] of hosts.entries()) await w.reg(h, `2.2.2.${i}`);
  w.cardCalls().length = 0;
  w.calls.length = 0;
  // 24 小時內：列表不重讀
  w.now.advance(23 * HOUR);
  assert.equal((await w.list()).json.total, 5);
  assert.equal(w.cardCalls().length, 0);
  // 超過 24 小時：重讀最多 3 個（依確認時間舊到新），s1 開關關了、s2 讀不到
  w.now.advance(2 * HOUR);
  w.sites.get("s1.example.org").status.enabled = false;
  w.sites.get("s2.example.org").mode = "text";
  const l = await w.list();
  assert.equal(w.cardCalls().length, 3);
  assert.equal(w.row("s1.example.org").status, "inactive");
  assert.equal(w.row("s2.example.org").status, "inactive");
  assert.equal(w.row("s3.example.org").confirmed_at, w.now());
  assert.equal(w.row("s4.example.org").confirmed_at < w.now(), true, "第 4、5 個這次沒讀");
  assert.equal(l.json.total, 3);
  // 5 分鐘快取過後再要列表：剩下的 s4、s5 被重讀；s1、s2 在 1 小時內不再重讀
  w.now.advance(6 * 60e3);
  w.calls.length = 0;
  const l2 = await w.list();
  assert.deepEqual(w.cardCalls().map((c) => new URL(c.url).hostname).sort(), ["s4.example.org", "s5.example.org"]);
  assert.equal(l2.json.total, 3);
  // 1 小時後 s2 恢復，重讀成功後回到列表
  w.sites.get("s2.example.org").mode = "ok";
  w.now.advance(HOUR);
  w.calls.length = 0;
  assert.equal((await w.list()).json.total, 4);
  assert.ok(w.cardCalls().some((c) => c.url.includes("s2.example.org")));
});

test("列表 KV 快取 5 分鐘：期間內不重查，過期後更新", async () => {
  const w = await world();
  w.add("c1.example.org");
  await w.reg("c1.example.org");
  assert.equal((await w.list()).json.total, 1);
  w.db.raw.prepare("DELETE FROM visit_directory").run();
  assert.equal((await w.list()).json.total, 1, "快取命中");
  w.now.advance(5 * 60e3 + 1000);
  assert.equal((await w.list()).json.total, 0, "快取過期");
});

test("每頁 3 筆：公開列表與後台列表分頁，page 不合法 400，超出範圍回空；後台含已封鎖與理由", async () => {
  assert.equal(PER_PAGE, 3);
  const w = await world();
  const ins = w.db.raw.prepare("INSERT INTO visit_directory (site_url, card, status, registered_at, checked_at, confirmed_at) VALUES (?, ?, 'active', ?, ?, ?)");
  for (let i = 0; i < 8; i++) ins.run(`https://p${i}.example.org`, JSON.stringify(full(`p${i}.example.org`)), 1000 + i, w.now(), w.now());
  const sizes = [];
  for (const p of [1, 2, 3]) {
    const r = await w.list(`&page=${p}`);
    sizes.push(r.json.sites.length);
    assert.equal(r.json.total, 8);
    assert.equal(r.json.total_pages, 3);
    assert.equal(r.json.per_page, 3);
  }
  assert.deepEqual(sizes, [3, 3, 2]);
  assert.equal((await w.list("&page=4")).json.sites.length, 0);
  assert.equal((await w.list("&page=0")).status, 400);
  assert.equal((await w.list("&page=abc")).status, 400);
  // 後台：封鎖 p0（理由）、p1 停用，仍全部列出
  await w.block("p0.example.org", true, "站名不當");
  w.db.raw.prepare("UPDATE visit_directory SET status = 'inactive' WHERE site_url = ?").run("https://p1.example.org");
  const a1 = await w.admin("GET", "/api/admin/directory?page=1");
  assert.equal(a1.status, 200);
  assert.equal(a1.json.total, 8);
  assert.equal(a1.json.total_pages, 3);
  assert.equal(a1.json.page, 1);
  assert.deepEqual(a1.json.sites.map((s) => [s.site_url, s.blocked, s.status]), [["https://p0.example.org", true, "active"], ["https://p1.example.org", false, "inactive"], ["https://p2.example.org", false, "active"]]);
  assert.equal(a1.json.sites[0].block_reason, "站名不當");
  assert.equal(a1.json.sites[0].card.name.zh, "地圖 p0.example.org");
  assert.equal((await w.admin("GET", "/api/admin/directory?page=3")).json.sites.length, 2);
  assert.equal((await w.admin("GET", "/api/admin/directory?page=4")).json.sites.length, 0);
  assert.equal((await w.admin("GET", "/api/admin/directory?page=0")).status, 400);
  // 解封清除理由
  await w.block("p0.example.org", false);
  assert.equal((await w.admin("GET", "/api/admin/directory")).json.sites[0].block_reason, null);
});

test("公開端點：登記不要求 Origin；內容類型不是 JSON 415；方法不對 405；CORS 預檢 204；其他路徑 404；沒有 DB 回 503", async () => {
  const w = await world();
  w.add("o.example.org");
  assert.equal((await w.reg("o.example.org")).status, 200, "伺服器對伺服器呼叫，不帶 Origin 也可以");
  assert.equal((await w.call("POST", "/api/visit/directory/register", { ct: "text/plain", raw: "{}" })).status, 415);
  assert.equal((await w.call("GET", "/api/visit/directory/register")).status, 405);
  assert.equal((await w.call("POST", "/api/visit/directory/list", { body: {} })).status, 405);
  const pre = await w.handle(new Request(`${HOST}/api/visit/directory/register`, { method: "OPTIONS", headers: { origin: "https://x.example.org" } }), w.env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  const l = await w.list();
  assert.equal(l.headers.get("access-control-allow-origin"), "*");
  assert.equal((await w.call("GET", "/api/visit/status")).status, 404);
  assert.equal((await w.call("GET", "/nothing-here")).status, 404); // 原本斷言 GET / 為 404；/ 現在是公開登記頁，改用其他路徑
  assert.equal((await w.call("GET", "/api/visit/directory/list?protocol=x", { env: { ...w.env, DB: undefined } })).status, 503);
  // ALLOW_ORIGIN 有名單時，名單外來源拿到第一個允許來源（瀏覽器會擋下）
  const env2 = { ...w.env, ALLOW_ORIGIN: "https://a.example.org,https://b.example.org" };
  const r = await w.handle(new Request(`${HOST}/api/visit/directory/list?protocol=x`, { headers: { origin: "https://evil.example.org" } }), env2);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://a.example.org");
});

test("登記頻率限制：同一 IP（CF-Connecting-IP）每小時 10 次，第 11 次 429；換 IP 與過一小時後恢復", async () => {
  const w = await world();
  w.add("r.example.org");
  for (let i = 0; i < 10; i++) assert.equal((await w.reg("r.example.org", "7.7.7.7")).status, 200, `第 ${i + 1} 次`);
  assert.equal((await w.reg("r.example.org", "7.7.7.7")).status, 429);
  assert.equal((await w.reg("r.example.org", "7.7.7.8")).status, 200);
  w.now.advance(HOUR + 1000);
  assert.equal((await w.reg("r.example.org", "7.7.7.7")).status, 200);
});

test("遷移：名冊庫的 visit_directory 與索引和高雄站庫 0004 完全相同，另有 rate_limits 表", () => {
  const norm = (sql) => sql.replace(/\s+/g, " ").trim();
  const dir = new URL("../migrations/", import.meta.url);
  const old = new DatabaseSync(":memory:");
  old.exec(readFileSync(new URL("0004_visit.sql", dir), "utf8"));
  // 只套用 0001：0002 起新增欄位（approved、kind），與高雄站庫刻意不同，改由 0002 的測試驗證
  const neu = new DatabaseSync(":memory:");
  neu.exec(readFileSync(new URL("../migrations-directory/0001_directory.sql", import.meta.url), "utf8"));
  const q = (db, name) => norm(db.prepare("SELECT sql FROM sqlite_master WHERE name = ?").get(name).sql);
  assert.equal(q(neu, "visit_directory"), q(old, "visit_directory"));
  assert.equal(q(neu, "idx_visit_directory_listing"), q(old, "idx_visit_directory_listing"));
  const init = new DatabaseSync(":memory:");
  init.exec(readFileSync(new URL("0001_init.sql", dir), "utf8"));
  assert.equal(q(neu, "rate_limits"), q(init, "rate_limits"));
  assert.equal(neu.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('users', 'visit_settings', 'visit_joined')").get().n, 0, "不含高雄站的使用者與站設定資料表");
});

// ---- Access 驗證 ----

const ADMIN_ENDPOINTS = [
  ["GET", "/admcenter"],
  ["GET", "/admcenter/"],
  ["GET", "/admcenter/anything"],
  ["GET", "/api/admin/directory"],
  ["POST", "/api/admin/directory/block"],
  ["GET", "/api/admin/other"],
];

test("Access：沒有 Cf-Access-Jwt-Assertion 標頭 403（所有後台路徑），而且帶 X-Robots-Tag noindex", async () => {
  const w = await world();
  for (const [m, p] of ADMIN_ENDPOINTS) {
    const r = await w.call(m, p, { origin: HOST, body: { site_url: "https://x.example.org", blocked: true } });
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  }
  assert.equal(w.access.certsHits, 0, "沒有標頭就不去抓公鑰");
  assert.equal((await w.call("GET", "/api/admin/directory", { token: "" })).status, 403);
  assert.equal((await w.call("GET", "/api/admin/directory", { token: "abc" })).status, 403);
  assert.equal((await w.call("GET", "/api/admin/directory", { token: "a.b.c" })).status, 403);
});

test("Access：偽造簽章（用另一把金鑰簽、header 寫同一個 kid）403，而且不會寫入任何資料", async () => {
  const w = await world();
  w.add("t.example.org");
  await w.reg("t.example.org");
  const other = await makeKeyPair();
  const forged = await w.jwt({}, { key: other.privateKey });
  assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token: forged })).status, 403);
  assert.equal((await w.admin("POST", "/api/admin/directory/block", { site_url: "https://t.example.org", blocked: true }, { token: forged })).status, 403);
  assert.equal(w.row("t.example.org").blocked, 0, "偽造的請求沒有改到資料");
  // 竄改 payload 但沿用原簽章
  const good = await w.jwt();
  const [h, , s] = good.split(".");
  const evil = Buffer.from(JSON.stringify(w.claims({ email: "evil@example.org" }))).toString("base64url");
  assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token: `${h}.${evil}.${s}` })).status, 403);
});

test("Access：只解碼不驗簽的 token（alg none、HS256、缺 kid、未知 kid）403", async () => {
  const w = await world();
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const payload = b(w.claims());
  for (const t of [`${b({ alg: "none", typ: "JWT" })}.${payload}.`, `${b({ alg: "none", kid: "k1" })}.${payload}.x`, `${b({ alg: "HS256", kid: "k1" })}.${payload}.eHh4`, `${b({ alg: "RS256" })}.${payload}.eHh4`, `${b({ alg: "RS256", kid: "k1" })}.${payload}.eHh4`]) {
    assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token: t })).status, 403, t.slice(0, 30));
  }
  assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token: await w.jwt({}, { kid: "unknown" }) })).status, 403);
});

test("Access：aud 不符、iss 不符、沒有 aud 403；aud 是字串或陣列中含 ACCESS_AUD 都通過", async () => {
  const w = await world();
  const st = async (over) => (await w.admin("GET", "/api/admin/directory", undefined, { token: await w.jwt(over) })).status;
  assert.equal(await st({ aud: ["other-aud"] }), 403, "aud 不符");
  assert.equal(await st({ aud: "other-aud" }), 403);
  assert.equal(await st({ aud: undefined }), 403, "沒有 aud");
  assert.equal(await st({ iss: "https://evil.cloudflareaccess.com" }), 403, "iss 不符");
  assert.equal(await st({ iss: `http://${TEAM}` }), 403);
  assert.equal(await st({ iss: undefined }), 403);
  assert.equal(await st({ aud: AUD }), 200, "aud 是字串");
  assert.equal(await st({ aud: ["other", AUD] }), 200, "aud 陣列含 ACCESS_AUD");
});

test("Access：已過期 403、exp 缺少 403、nbf 未到 403（超過 60 秒誤差）；nbf 在 60 秒誤差內通過", async () => {
  const w = await world();
  const t = Math.floor(w.now() / 1000);
  const st = async (over) => (await w.admin("GET", "/api/admin/directory", undefined, { token: await w.jwt(over) })).status;
  assert.equal(await st({ exp: t - 3600 }), 403, "已過期");
  assert.equal(await st({ exp: t }), 403, "exp 剛好等於現在也算過期");
  assert.equal(await st({ exp: undefined }), 403, "沒有 exp");
  assert.equal(await st({ exp: "9999999999" }), 403, "exp 不是數字");
  assert.equal(await st({ nbf: t + 3600 }), 403, "nbf 未到");
  assert.equal(await st({ nbf: t + 61 }), 403, "超過 60 秒誤差");
  assert.equal(await st({ nbf: t + 30 }), 200, "60 秒誤差內");
  assert.equal(await st({ nbf: undefined }), 200, "nbf 是選填");
  // 時間往前走：同一張 token 過期後被拒
  const token = await w.jwt({ exp: t + 600 });
  assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token })).status, 200);
  w.now.advance(601e3);
  assert.equal((await w.admin("GET", "/api/admin/directory", undefined, { token })).status, 403);
});

test("Access：正確 JWT 通過；後台列表、封鎖、解封都可用；公鑰有快取（只抓一次）", async () => {
  const w = await world();
  w.add("ok.example.org");
  await w.reg("ok.example.org");
  const r = await w.admin("GET", "/api/admin/directory");
  assert.equal(r.status, 200);
  assert.equal(r.json.total, 1);
  assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal((await w.block("ok.example.org", true, "測試")).status, 200);
  assert.equal(w.row("ok.example.org").block_reason, "測試");
  assert.equal((await w.block("ok.example.org", false)).status, 200);
  assert.equal(w.row("ok.example.org").blocked, 0);
  assert.equal(w.access.certsHits, 1, "公鑰只抓一次");
});

test("Access：env 缺 ACCESS_AUD 或 ACCESS_TEAM_DOMAIN（或仍是佔位字串）時後台一律 503（fail closed），公開端點不受影響", async () => {
  const w = await world();
  const token = await w.jwt();
  const cases = [{ ACCESS_AUD: undefined }, { ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: undefined }, { ACCESS_TEAM_DOMAIN: "" }, { ACCESS_AUD: "REPLACE_WITH_ACCESS_APP_AUD" }, { ACCESS_TEAM_DOMAIN: "REPLACE_WITH_ACCESS_TEAM_DOMAIN" }, { ACCESS_TEAM_DOMAIN: "evil.com/x" }];
  for (const c of cases) {
    const env = { ...w.env, ...c };
    for (const [m, p] of ADMIN_ENDPOINTS) assert.equal((await w.call(m, p, { env, token, origin: HOST })).status, 503, `${JSON.stringify(c)} ${m} ${p}`);
    assert.equal((await w.call("GET", "/api/admin/directory", { env })).status, 503, "沒有 token 也是 503，不是 403");
    assert.equal((await w.call("GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}`, { env })).status, 200, "公開端點照常");
  }
  assert.equal(w.access.certsHits, 0, "設定不全時不去抓公鑰");
});

test("Access：公開端點（登記、列表）不需要 JWT，帶了無效 JWT 也不影響", async () => {
  const w = await world();
  w.add("pub.example.org");
  assert.equal((await w.reg("pub.example.org")).status, 200);
  assert.equal((await w.list()).status, 200);
  const r = await w.call("GET", `/api/visit/directory/list?protocol=${encodeURIComponent(PROTOCOL)}`, { token: "garbage" });
  assert.equal(r.status, 200);
  assert.equal(w.access.certsHits, 0);
});

test("Access：公鑰抓取失敗 403；kid 找不到時重抓一次（金鑰輪替），但 30 秒內不重複抓", async () => {
  const w = await world();
  w.access.certsFail = true;
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 403, "公鑰抓不到一律拒絕");
  const hitsAfterFail = w.access.certsHits;
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 403);
  assert.equal(w.access.certsHits, hitsAfterFail, "失敗後 30 秒內不重抓");
  w.now.advance(31e3);
  w.access.certsFail = false;
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 200);
  assert.equal(w.access.certsHits, hitsAfterFail + 1);
  // 輪替：新金鑰、新 kid
  w.access.keys = await makeKeyPair();
  w.access.kid = "k2";
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 403, "30 秒內 kid 找不到也不重抓");
  w.now.advance(31e3);
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 200, "kid 找不到時重抓一次，拿到新金鑰");
  assert.equal(w.access.certsHits, hitsAfterFail + 2);
  assert.equal((await w.admin("GET", "/api/admin/directory")).status, 200);
  assert.equal(w.access.certsHits, hitsAfterFail + 2, "快取命中不再抓");
});

test("Access：403 的回應不洩漏原因（各種失敗回應本文相同）", async () => {
  const w = await world();
  const other = await makeKeyPair();
  const tokens = ["", "abc", await w.jwt({}, { key: other.privateKey }), await w.jwt({ aud: ["x"] }), await w.jwt({ iss: "https://x.example.org" }), await w.jwt({ exp: 1 }), await w.jwt({ nbf: 9e9 })];
  const bodies = new Set();
  for (const token of tokens) {
    const r = await w.admin("GET", "/api/admin/directory", undefined, { token });
    assert.equal(r.status, 403);
    bodies.add(JSON.stringify(r.json));
  }
  assert.equal(bodies.size, 1);
  assert.doesNotMatch([...bodies][0], /aud|iss|exp|nbf|簽章|過期|signature/i);
});

test("後台寫入防跨站：Access 以 cookie 登入，POST 必須帶本站 Origin 與 JSON 內容類型", async () => {
  const w = await world();
  w.add("csrf.example.org");
  await w.reg("csrf.example.org");
  const token = await w.jwt();
  const body = { site_url: "https://csrf.example.org", blocked: true };
  assert.equal((await w.call("POST", "/api/admin/directory/block", { token, body })).status, 403, "沒有 Origin");
  assert.equal((await w.call("POST", "/api/admin/directory/block", { token, body, origin: "https://evil.example.org" })).status, 403, "別站 Origin");
  assert.equal((await w.call("POST", "/api/admin/directory/block", { token, body, origin: HOST, ct: "text/plain", raw: JSON.stringify(body) })).status, 415);
  assert.equal(w.row("csrf.example.org").blocked, 0);
  assert.equal((await w.call("POST", "/api/admin/directory/block", { token, body, origin: HOST })).status, 200);
  assert.equal((await w.call("GET", "/api/admin/directory/block", { token })).status, 405);
  assert.equal((await w.call("POST", "/api/admin/directory", { token, origin: HOST, body: {} })).status, 405);
});

test("後台頁：/admcenter 與 /admcenter/ 回 HTML（繁體中文、noindex、CSP nonce、不載入外部資源）；/admcenter/其他 404；POST 405", async () => {
  const w = await world();
  const token = await w.jwt();
  for (const p of ["/admcenter", "/admcenter/"]) {
    const r = await w.call("GET", p, { token });
    assert.equal(r.status, 200, p);
    assert.match(r.headers.get("content-type"), /^text\/html/);
    assert.equal(r.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(r.headers.get("cache-control"), "no-store");
    const csp = r.headers.get("content-security-policy");
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
    assert.ok(nonce.length >= 16);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(r.text.includes(`<script nonce="${nonce}">`), "內嵌腳本帶 nonce");
    assert.match(r.text, /<html lang="zh-Hant">/);
    assert.match(r.text, /串門子名冊後台/);
    assert.match(r.text, /name="robots" content="noindex, nofollow"/);
    assert.doesNotMatch(r.text, /<script[^>]+src=|<link[^>]+href=|https?:\/\/[a-z0-9.-]+\.[a-z]{2,}\//i, "不載入任何外部資源");
    assert.ok(r.text.includes("/api/admin/directory/block") && r.text.includes("/api/admin/directory?page="), "頁面呼叫後台 API");
  }
  const n1 = /nonce-([^']+)'/.exec((await w.call("GET", "/admcenter", { token })).headers.get("content-security-policy"))[1];
  const n2 = /nonce-([^']+)'/.exec((await w.call("GET", "/admcenter", { token })).headers.get("content-security-policy"))[1];
  assert.notEqual(n1, n2, "每次請求的 nonce 不同");
  assert.equal((await w.call("GET", "/admcenter/other", { token })).status, 404);
  assert.equal((await w.call("POST", "/admcenter", { token, origin: HOST, body: {} })).status, 405);
  assert.equal((await w.call("GET", "/admcenter")).status, 403, "沒有 JWT 看不到頁面");
  for (const p of ["/admin", "/admin/"]) assert.equal((await w.call("GET", p, { token })).status, 404, `舊路徑 ${p} 不是後台`);
});

test("後台頁的內嵌腳本語法正確", async () => {
  const w = await world();
  const page = (await w.call("GET", "/admcenter", { token: await w.jwt() })).text;
  const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page)[1];
  assert.doesNotThrow(() => new Function(js));
  assert.doesNotMatch(js, /innerHTML|document\.write|eval\(/, "只用 textContent 組畫面");
});

// ---- 第 1 階段：名冊升級（0002_review、選填欄位、手動審核、kind 篩選、公開登記頁） ----

const setReview = (w, n) => w.admin("POST", "/api/admin/directory/settings", { directory_review: n });
const rowsApproved = (w) => w.db.raw.prepare("SELECT site_url, approved FROM visit_directory ORDER BY site_url").all();

test("0002 遷移：記憶體庫套用 0001 再套 0002 成功；既有列 approved = 1、設定列預設 0、approved 與 kind 欄位存在", () => {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations-directory/", import.meta.url);
  db.exec(readFileSync(new URL("0001_directory.sql", dir), "utf8"));
  const card = JSON.stringify({ protocol: PROTOCOL, name: { zh: "舊站" } });
  db.prepare("INSERT INTO visit_directory (site_url, card, registered_at, checked_at, confirmed_at) VALUES (?, ?, 1, 1, 1)").run("https://old.example.org", card);
  assert.doesNotThrow(() => db.exec(readFileSync(new URL("0002_review.sql", dir), "utf8")));
  const r = db.prepare("SELECT approved, kind FROM visit_directory").get();
  assert.equal(r.approved, 1, "遷移前就在名冊的站視為已核准");
  assert.equal(r.kind, null);
  assert.deepEqual({ ...db.prepare("SELECT id, directory_review FROM directory_settings").get() }, { id: 1, directory_review: 0 });
  assert.throws(() => db.prepare("INSERT INTO directory_settings (id, directory_review) VALUES (2, 0)").run(), "單列設計：id 只能是 1");
  assert.throws(() => db.prepare("UPDATE directory_settings SET directory_review = 2").run(), "directory_review 只能是 0 或 1");
  assert.throws(() => db.prepare("UPDATE visit_directory SET approved = 2").run(), "approved 只能是 0 或 1");
});

test("名片選填欄位：kind、item_count、item_label 合格時保存並出現在列表", async () => {
  const w = await world();
  w.add("pol.example.org", { kind: "policy", item_count: 42, item_label: { zh: "個政策", en: "policies" } });
  assert.equal((await w.reg("pol.example.org")).status, 200);
  const s = (await w.list()).json.sites[0];
  assert.equal(s.kind, "policy");
  assert.equal(s.item_count, 42);
  assert.deepEqual(s.item_label, { zh: "個政策", en: "policies" });
  assert.equal(w.row("pol.example.org").kind, "policy");
  w.add("zero.example.org", { kind: "other", item_count: 0 });
  assert.equal((await w.reg("zero.example.org")).status, 200);
  assert.equal((await w.list()).json.sites.find((x) => x.site_url === "https://zero.example.org").item_count, 0, "0 也是合法值");
});

test("名片選填欄位：不合格的 kind、item_count、item_label 被忽略，名片仍通過；poi_count 照舊", async () => {
  const w = await world();
  const bads = [
    { kind: "blog", item_count: -1, item_label: "42 個政策" },
    { kind: 5, item_count: 1.5, item_label: { zh: "" } },
    { kind: "POLICY", item_count: 1000001, item_label: { zh: "x".repeat(41) } },
    { kind: null, item_count: "42", item_label: [] },
    { kind: ["policy"], item_count: 1e9, item_label: { zh: 3 } },
  ];
  for (const [i, over] of bads.entries()) {
    const host = `bad${i}.example.org`;
    w.add(host, over);
    const r = await w.reg(host);
    assert.equal(r.status, 200, JSON.stringify(over));
    const c = JSON.parse(w.row(host).card); // 列表每頁 3 筆，改讀寫入名冊的名片
    assert.equal(c.site_url, `https://${host}`, "名片仍通過並寫入");
    assert.ok((await w.list(`&page=${Math.ceil((i + 1) / 3)}`)).json.sites.some((x) => x.site_url === c.site_url), "也出現在公開列表");
    for (const k of ["kind", "item_count", "item_label"]) assert.ok(!(k in c), `${k} 不合格時不輸出`);
    assert.equal(c.poi_count, 120);
    assert.equal(w.row(host).kind, null);
  }
  // 合格的 item_label 只有 zh 也接受；item_count 邊界 1000000
  w.add("edge.example.org", { item_count: 1000000, item_label: { zh: "篇文章" } });
  assert.equal((await w.reg("edge.example.org")).status, 200);
  const e = JSON.parse(w.row("edge.example.org").card);
  assert.equal(e.item_count, 1000000);
  assert.deepEqual(e.item_label, { zh: "篇文章" });
});

test("手動審核：新登記寫入 approved = 0、回 200 加 pending 與訊息、不出現在公開列表", async () => {
  const w = await world();
  const s = await setReview(w, 1);
  assert.equal(s.status, 200);
  assert.deepEqual(s.json, { ok: true, directory_review: 1 });
  w.add("new.example.org");
  const r = await w.reg("new.example.org");
  assert.equal(r.status, 200, "HTTP 狀態與自動模式相同");
  assert.equal(r.json.ok, true);
  assert.equal(r.json.pending, true);
  assert.equal(r.json.message, "已收到，等待名冊管理員審核");
  assert.equal(w.row("new.example.org").approved, 0);
  assert.equal((await w.list()).json.total, 0);
  // 自動模式的回應沒有 pending
  await setReview(w, 0);
  w.add("auto.example.org");
  const a = await w.reg("auto.example.org");
  assert.equal(a.json.pending, undefined);
  assert.equal(w.row("auto.example.org").approved, 1);
});

test("手動審核：驗證失敗的回應和自動模式完全相同，而且不寫入", async () => {
  const w = await world();
  w.add("old.example.org", { protocol: "khmap-visit/2" });
  w.add("off.example.org", {}, { enabled: false });
  const cases = ["old.example.org", "off.example.org", "missing.example.org"];
  const auto = [];
  for (const h of cases) auto.push(await w.reg(h));
  await setReview(w, 1);
  for (const [i, h] of cases.entries()) {
    const r = await w.reg(h);
    assert.equal(r.status, auto[i].status, h);
    assert.deepEqual(r.json, auto[i].json, h);
  }
  assert.equal(rowsApproved(w).length, 0);
});

test("核准：待審站出現在公開列表；核准不存在的站 404；參數錯誤 400", async () => {
  const w = await world();
  await setReview(w, 1);
  w.add("p.example.org");
  await w.reg("p.example.org");
  assert.equal((await w.list()).json.total, 0);
  const ok = await w.admin("POST", "/api/admin/directory/approve", { site_url: "https://p.example.org" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ok: true, site_url: "https://p.example.org", approved: true });
  assert.equal(w.row("p.example.org").approved, 1);
  assert.equal((await w.list()).json.total, 1);
  assert.equal((await w.admin("POST", "/api/admin/directory/approve", { site_url: "https://none.example.org" })).status, 404);
  assert.equal((await w.admin("POST", "/api/admin/directory/approve", { site_url: "http://p.example.org" })).status, 400);
  assert.equal((await w.admin("GET", "/api/admin/directory/approve")).status, 405);
});

test("核准會清列表快取：快取期間內核准，列表立即看到", async () => {
  const w = await world();
  await setReview(w, 1);
  w.add("c.example.org");
  await w.reg("c.example.org");
  assert.equal((await w.list()).json.total, 0, "空列表已進快取");
  await w.admin("POST", "/api/admin/directory/approve", { site_url: "https://c.example.org" });
  assert.equal((await w.list()).json.total, 1);
});

test("切回自動：待審站不會自動核准，新登記才自動通過；已核准的站重新登記維持 1", async () => {
  const w = await world();
  w.add("keep.example.org");
  await w.reg("keep.example.org"); // 自動模式：已核准
  await setReview(w, 1);
  w.add("wait.example.org");
  await w.reg("wait.example.org");
  await setReview(w, 0);
  assert.equal(w.row("wait.example.org").approved, 0, "切回自動不動待審站");
  assert.equal((await w.list()).json.total, 1);
  const again = await w.reg("wait.example.org");
  assert.equal(again.json.pending, true, "待審站重新登記仍待審");
  assert.equal(w.row("wait.example.org").approved, 0);
  // 已核准的站在手動模式下重新登記，維持 1，且不回 pending
  await setReview(w, 1);
  const k = await w.reg("keep.example.org");
  assert.equal(k.json.pending, undefined);
  assert.equal(w.row("keep.example.org").approved, 1);
  assert.equal((await w.list()).json.total, 1);
});

test("拒絕：沿用 block 端點寫入 blocked 與理由；待審分頁不再列出；被拒絕的站不能再登記", async () => {
  const w = await world();
  await setReview(w, 1);
  w.add("rej.example.org");
  await w.reg("rej.example.org");
  const r = await w.block("rej.example.org", true, "內容不符");
  assert.equal(r.status, 200);
  const row = w.row("rej.example.org");
  assert.equal(row.blocked, 1);
  assert.equal(row.block_reason, "內容不符");
  assert.equal((await w.admin("GET", "/api/admin/directory?tab=pending")).json.total, 0);
  assert.equal((await w.reg("rej.example.org")).status, 403);
  assert.equal((await w.list()).json.total, 0);
});

test("待審核分頁與後台列表：tab=pending 只列待審且未封鎖；全部分頁帶 approved 與 kind；tab 不合法 400", async () => {
  const w = await world();
  w.add("a.example.org", { kind: "community" });
  await w.reg("a.example.org");
  await setReview(w, 1);
  w.add("b.example.org", { kind: "policy" });
  w.add("c.example.org");
  await w.reg("b.example.org");
  await w.reg("c.example.org");
  const pend = (await w.admin("GET", "/api/admin/directory?tab=pending")).json;
  assert.deepEqual(pend.sites.map((s) => s.site_url), ["https://b.example.org", "https://c.example.org"]);
  assert.equal(pend.total, 2);
  assert.equal(pend.sites[0].approved, false);
  await w.block("c.example.org", true, "x");
  assert.deepEqual((await w.admin("GET", "/api/admin/directory?tab=pending")).json.sites.map((s) => s.site_url), ["https://b.example.org"]);
  const all = (await w.admin("GET", "/api/admin/directory")).json;
  assert.equal(all.total, 3);
  assert.deepEqual(all.sites.map((s) => [s.approved, s.kind]), [[true, "community"], [false, "policy"], [false, null]]);
  assert.equal((await w.admin("GET", "/api/admin/directory?tab=all")).status, 400);
});

test("公開列表 kind 篩選：只回該類型；不合法 kind 回 400；沒給 kind 回全部；每站帶 kind", async () => {
  const w = await world();
  w.add("t.example.org", { kind: "travel-map" });
  w.add("p.example.org", { kind: "policy" });
  w.add("n.example.org");
  for (const h of ["t", "p", "n"]) await w.reg(`${h}.example.org`);
  const pol = (await w.list("&kind=policy")).json;
  assert.deepEqual(pol.sites.map((s) => s.site_url), ["https://p.example.org"]);
  assert.equal(pol.sites[0].kind, "policy");
  assert.equal(pol.total, 1);
  assert.equal((await w.list("&kind=travel-map")).json.total, 1);
  assert.equal((await w.list("&kind=portfolio")).json.total, 0);
  assert.equal((await w.list()).json.total, 3);
  for (const bad of ["blog", "POLICY", "policy,other", "%27%20OR%201%3D1"]) assert.equal((await w.list(`&kind=${bad}`)).status, 400, bad);
  assert.equal((await w.list("&kind=")).json.total, 3, "空字串視為沒給");
});

test("後台 kind 與 q 搜尋：依類型、站名（中英文）與網址子字串篩選，可合併", async () => {
  const w = await world();
  w.add("alpha.example.org", { kind: "policy", name: { zh: "阿爾法政策", en: "Alpha Policy" } });
  w.add("beta.example.org", { kind: "policy", name: { zh: "貝塔社群", en: "Beta Club" } });
  w.add("gamma.example.org", { kind: "community", name: { zh: "伽瑪" } });
  for (const h of ["alpha", "beta", "gamma"]) await w.reg(`${h}.example.org`);
  const q = async (qs) => (await w.admin("GET", `/api/admin/directory?${qs}`)).json.sites.map((s) => s.site_url.slice(8, -12));
  assert.deepEqual(await q("kind=policy"), ["alpha", "beta"]);
  assert.deepEqual(await q("q=" + encodeURIComponent("貝塔")), ["beta"]);
  assert.deepEqual(await q("q=club"), ["beta"], "英文名不分大小寫");
  assert.deepEqual(await q("q=gamma"), ["gamma"], "網址子字串");
  assert.deepEqual(await q("q=example.org&kind=community"), ["gamma"]);
  assert.deepEqual(await q("q=nothing"), []);
  assert.equal((await w.admin("GET", "/api/admin/directory?kind=blog")).status, 400);
  assert.equal((await w.admin("GET", `/api/admin/directory?q=${"a".repeat(101)}`)).status, 400, "q 上限 100 字");
  assert.equal((await w.admin("GET", `/api/admin/directory?q=${"a".repeat(100)}`)).status, 200);
});

test("後台 q：% 與 _ 與反斜線當一般字元，不是萬用字元；SQL 注入字串當純文字", async () => {
  const w = await world();
  w.add("p1.example.org", { name: { zh: "百分100%站" } });
  w.add("p2.example.org", { name: { zh: "百分100X站" } });
  w.add("u1.example.org", { name: { zh: "底線_站" } });
  w.add("u2.example.org", { name: { zh: "底線A站" } });
  w.add("s1.example.org", { name: { zh: "斜線\\站" } });
  for (const h of ["p1", "p2", "u1", "u2", "s1"]) await w.reg(`${h}.example.org`);
  const q = async (t) => (await w.admin("GET", `/api/admin/directory?q=${encodeURIComponent(t)}`)).json.sites.map((s) => s.site_url.slice(8, 10));
  assert.deepEqual(await q("100%"), ["p1"], "% 不是萬用字元");
  assert.deepEqual(await q("%"), ["p1"]);
  assert.deepEqual(await q("_"), ["u1"], "_ 不是單字元萬用字元");
  assert.deepEqual(await q("底線_"), ["u1"]);
  assert.deepEqual(await q("\\"), ["s1"]);
  assert.deepEqual(await q("x' OR '1'='1"), []);
  assert.deepEqual(await q("'; DROP TABLE visit_directory; --"), []);
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) n FROM visit_directory").get().n, 5);
});

test("後台 settings：GET 預設 0；POST 接受 0、1、布林；其他值 400；寫入後 GET 反映", async () => {
  const w = await world();
  assert.deepEqual((await w.admin("GET", "/api/admin/directory/settings")).json, { directory_review: 0 });
  assert.deepEqual((await setReview(w, 1)).json, { ok: true, directory_review: 1 });
  assert.deepEqual((await w.admin("GET", "/api/admin/directory/settings")).json, { directory_review: 1 });
  assert.deepEqual((await setReview(w, false)).json, { ok: true, directory_review: 0 });
  assert.deepEqual((await setReview(w, true)).json, { ok: true, directory_review: 1 });
  for (const bad of [2, "1", null, -1, "manual"]) assert.equal((await setReview(w, bad)).status, 400, String(bad));
  assert.equal((await w.admin("POST", "/api/admin/directory/settings", {})).status, 400);
  assert.equal((await w.admin("GET", "/api/admin/directory/settings")).json.directory_review, 1, "失敗的寫入不改設定");
  assert.equal(w.db.raw.prepare("SELECT COUNT(*) n FROM directory_settings").get().n, 1, "仍是單列");
});

test("settings 與 approve：沒有 JWT 回 403、跨站 Origin 回 403、非 JSON 415，而且不改變任何資料", async () => {
  const w = await world();
  w.add("x.example.org");
  await setReview(w, 1);
  await w.reg("x.example.org");
  const body = { directory_review: 0 };
  const ap = { site_url: "https://x.example.org" };
  assert.equal((await w.call("GET", "/api/admin/directory/settings")).status, 403);
  assert.equal((await w.call("POST", "/api/admin/directory/settings", { origin: HOST, body })).status, 403, "沒有 JWT");
  assert.equal((await w.call("POST", "/api/admin/directory/approve", { origin: HOST, body: ap })).status, 403, "沒有 JWT");
  const token = await w.jwt();
  for (const [path, b] of [["/api/admin/directory/settings", body], ["/api/admin/directory/approve", ap]]) {
    assert.equal((await w.call("POST", path, { token, body: b })).status, 403, `${path} 沒有 Origin`);
    assert.equal((await w.call("POST", path, { token, body: b, origin: "https://evil.example.org" })).status, 403, `${path} 跨站 Origin`);
    assert.equal((await w.call("POST", path, { token, body: b, origin: HOST, ct: "text/plain", raw: JSON.stringify(b) })).status, 415, `${path} 非 JSON`);
  }
  assert.equal((await w.admin("GET", "/api/admin/directory/settings")).json.directory_review, 1);
  assert.equal(w.row("x.example.org").approved, 0);
});

test("公開登記頁：GET / 與 GET /register 回同一個 HTML，不需要 JWT；CSP nonce、不載入外部資源、繁體中文", async () => {
  const w = await world();
  const pages = [];
  for (const p of ["/", "/register"]) {
    const r = await w.call("GET", p);
    assert.equal(r.status, 200, `${p} 無 JWT 也是 200`);
    assert.match(r.headers.get("content-type"), /^text\/html/);
    const csp = r.headers.get("content-security-policy");
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)[1];
    assert.ok(nonce.length >= 16);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /connect-src 'self'/);
    assert.ok(r.text.includes(`<script nonce="${nonce}">`));
    assert.match(r.text, /<html lang="zh-Hant">/);
    assert.match(r.text, /\/\.well-known\/khmap-card\.json/);
    assert.match(r.text, /\/api\/visit\/status/);
    assert.ok(r.text.includes("/api/visit/directory/register"), "頁面呼叫登記端點");
    assert.doesNotMatch(r.text, /<script[^>]+src=|<link[^>]+href=|https?:\/\/[a-z0-9.-]+\.[a-z]{2,}\//i, "不載入任何外部資源");
    assert.equal(w.access.certsHits, 0, "登記頁不走 Access 驗證，不抓公鑰");
    pages.push(r.text.replace(/nonce="[^"]+"/, ""));
  }
  assert.equal(pages[0], pages[1], "兩個路徑同一頁");
  assert.equal((await w.call("GET", "/register", { token: "garbage" })).status, 200, "帶了無效 JWT 也不影響");
  assert.equal((await w.call("GET", "/register", { env: { ...w.env, DB: undefined, ACCESS_AUD: undefined } })).status, 200, "不依賴 DB 與 Access 設定");
  assert.equal((await w.call("POST", "/register", { body: {} })).status, 405);
  assert.equal((await w.call("GET", "/register/")).status, 404);
  const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec((await w.call("GET", "/register")).text)[1];
  assert.doesNotThrow(() => new Function(js));
  assert.doesNotMatch(js, /innerHTML|document\.write|eval\(/, "訊息一律用 textContent");
  assert.match(js, /textContent/);
});

test("後台頁新功能：含登記方式開關、待審核分頁、搜尋框與 kind 下拉，呼叫 settings、approve 與 tab=pending；不用 innerHTML", async () => {
  const w = await world();
  const page = (await w.call("GET", "/admcenter", { token: await w.jwt() })).text;
  for (const s of ["登記方式", "自動通過", "手動審核", "待審核", "核准", "拒絕", "/api/admin/directory/settings", "/api/admin/directory/approve", "tab=pending", 'id="q"', 'id="kind"', "travel-map", "portfolio"]) assert.ok(page.includes(s), s);
  const js = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(page)[1];
  assert.doesNotThrow(() => new Function(js));
  assert.doesNotMatch(js, /innerHTML|document\.write|eval\(/);
});

test("名片的 kind 隨 24 小時重新確認更新到 kind 欄位與列表", async () => {
  const w = await world();
  const s = w.add("k.example.org", { kind: "policy" });
  await w.reg("k.example.org");
  assert.equal(w.row("k.example.org").kind, "policy");
  s.card = full("k.example.org", { kind: "portfolio" });
  w.now.advance(25 * HOUR);
  const l = await w.list("&kind=portfolio");
  assert.equal(w.row("k.example.org").kind, "portfolio");
  assert.equal(l.json.total, 1);
});

test("高雄站名片產生器：名片含 kind: travel-map，且通過名冊的名片驗證", async () => {
  const { buildCard } = await import("../../tools/deploy/visit_card.mjs");
  const { parseCard } = await import("../src/visit-shared.js");
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const card = buildCard(root, "https://khmap.08009527.xyz");
  assert.equal(card.kind, "travel-map");
  assert.equal(parseCard(JSON.parse(JSON.stringify(card))).kind, "travel-map");
});

// ---- 第 1 階段補充測試 ----

test("parseCard 的 item_count 邊界：-1 忽略、0 與 1000000 接受、1000001 與小數忽略；名片仍通過", async () => {
  const { parseCard } = await import("../src/visit-shared.js");
  const base = full("b.example.org");
  const ic = (v) => parseCard({ ...base, item_count: v }).item_count;
  assert.equal(ic(-1), undefined);
  assert.equal(ic(0), 0);
  assert.equal(ic(1), 1);
  assert.equal(ic(1000000), 1000000);
  assert.equal(ic(1000001), undefined);
  assert.equal(ic(2.5), undefined);
  assert.equal(ic(NaN), undefined);
  assert.equal(ic(undefined), undefined);
});

test("公開列表每站的欄位形狀：kind、item_count、item_label 有才帶，其餘欄位不變", async () => {
  const w = await world();
  w.add("shape.example.org", { kind: "portfolio", item_count: 7, item_label: { zh: "件作品" } });
  w.add("plain.example.org");
  await w.reg("shape.example.org");
  await w.reg("plain.example.org");
  const [b, a] = (await w.list()).json.sites; // 同時間登記時依網址排序：plain 在前
  assert.deepEqual(Object.keys(a).sort(), [...Object.keys(full("shape.example.org")), "kind", "item_count", "item_label"].sort());
  assert.deepEqual(a.item_label, { zh: "件作品" });
  assert.equal("kind" in b || "item_count" in b || "item_label" in b, false);
});

test("待審站被列表順手重新確認：開關關了標成停用，仍是待審；健康的待審站確認後 approved 仍為 0", async () => {
  const w = await world();
  await setReview(w, 1);
  const s1 = w.add("gone.example.org");
  w.add("ok.example.org");
  await w.reg("gone.example.org");
  await w.reg("ok.example.org");
  s1.status.enabled = false;
  w.now.advance(25 * HOUR);
  await w.list();
  assert.equal(w.row("gone.example.org").status, "inactive");
  assert.equal(w.row("gone.example.org").approved, 0);
  assert.equal(w.row("ok.example.org").status, "active");
  assert.equal(w.row("ok.example.org").approved, 0, "重新確認不會核准");
  assert.equal((await w.list()).json.total, 0);
});

test("手動模式下已封鎖的站重新登記仍回 403，封鎖與理由不變", async () => {
  const w = await world();
  w.add("bl.example.org");
  await w.reg("bl.example.org");
  await w.block("bl.example.org", true, "違規");
  await setReview(w, 1);
  const r = await w.reg("bl.example.org");
  assert.equal(r.status, 403);
  assert.equal(w.row("bl.example.org").blocked, 1);
  assert.equal(w.row("bl.example.org").block_reason, "違規");
});

test("settings 送非 0 或 1 的其他型別與數值回 400：0.5、陣列、物件、空字串、2 的字串", async () => {
  const w = await world();
  for (const bad of [0.5, [], {}, "", "0", 1e9, undefined]) {
    const r = await setReview(w, bad);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(w.db.raw.prepare("SELECT directory_review r FROM directory_settings").get().r, 0);
});

test("拒絕後解封：站回到待審（approved 仍為 0），不會直接出現在公開列表；核准後才出現", async () => {
  const w = await world();
  await setReview(w, 1);
  w.add("rb.example.org");
  await w.reg("rb.example.org");
  await w.block("rb.example.org", true, "再看看");
  await w.block("rb.example.org", false);
  assert.equal(w.row("rb.example.org").blocked, 0);
  assert.equal(w.row("rb.example.org").approved, 0);
  assert.equal((await w.admin("GET", "/api/admin/directory?tab=pending")).json.total, 1);
  assert.equal((await w.list()).json.total, 0);
  await w.admin("POST", "/api/admin/directory/approve", { site_url: "https://rb.example.org" });
  assert.equal((await w.list()).json.total, 1);
});

test("核准是冪等的；核准已封鎖的站不會讓它出現在公開列表", async () => {
  const w = await world();
  w.add("id.example.org");
  await w.reg("id.example.org");
  const ap = { site_url: "https://id.example.org" };
  assert.equal((await w.admin("POST", "/api/admin/directory/approve", ap)).status, 200);
  assert.equal((await w.admin("POST", "/api/admin/directory/approve", ap)).status, 200);
  assert.equal(w.row("id.example.org").approved, 1);
  await w.block("id.example.org", true);
  await w.admin("POST", "/api/admin/directory/approve", ap);
  assert.equal((await w.list()).json.total, 0);
});

test("公開登記頁：含網址輸入框與送出按鈕、說明前置條件、無 Emoji；錯誤與成功文字都走 textContent", async () => {
  const w = await world();
  const t = (await w.call("GET", "/register")).text;
  assert.match(t, /<input id="url"/);
  assert.match(t, /<button id="go" type="submit">/);
  assert.match(t, /先準備|登記前/);
  assert.doesNotMatch(t, /\p{Extended_Pictographic}/u);
  assert.doesNotMatch(t, /innerHTML/);
  assert.ok((t.match(/textContent/g) || []).length >= 1);
});
