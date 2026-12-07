// 安全審查補強測試：登入 CSRF（state cookie）、不可見字元過濾、iat 與 LINE 回應嚴格檢查、集章時間範圍、本文大小、__Host- cookie。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp, signJwt, ORIGIN, SITE } from "./app-helpers.mjs";

const ch = (...codes) => String.fromCharCode(...codes);
const SUB = { name: "老王麵店", address: "高雄市前金區中正四路 1 號", category: "noodle", source_url: "https://maps.app.goo.gl/abc123" };
const gTok = (a, nonce, over = {}) =>
  signJwt(a.google.privateKey, { alg: "RS256", kid: "k1" }, { iss: "https://accounts.google.com", aud: "google-id", sub: "g-1", name: "小花", nonce, iat: Math.floor(a.now() / 1000), exp: Math.floor(a.now() / 1000) + 3600, ...over });

test("登入 CSRF：start 設短效 HttpOnly state cookie；callback 無 cookie、cookie 不符、cookie 正確三種情形", async () => {
  const a = await setupApp();
  const st = await a.start("line", `${SITE}/`);
  for (const f of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/auth/", "Max-Age=600"]) assert.ok(st.setCookie.includes(f), f);
  assert.ok(!st.setCookie.includes(`${st.state}`.slice(0, 0) + "Domain"));

  // 無 cookie：被導回 reason=state，不建立工作階段；state 已被消耗
  const none = await a.callback("line", `code=abc&state=${st.state}`, { cookie: "" });
  assert.equal(none.headers.get("location"), `${SITE}/#login=error&reason=state`);
  assert.ok(!(none.headers.get("set-cookie") || "").includes("__Host-khmap_sid"));
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM sessions").get().n, 0);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM oauth_states").get().n, 0);

  // cookie 不符（攻擊者的 state 配上受害者瀏覽器的另一個 state）
  const attacker = await a.start("line", `${SITE}/`);
  const victim = await a.start("line", `${SITE}/`);
  const bad = await a.callback("line", `code=abc&state=${attacker.state}`, { cookie: victim.cookie });
  assert.equal(bad.headers.get("location"), `${SITE}/#login=error&reason=state`);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM sessions").get().n, 0);

  // 正確：成功並清除 state cookie
  const good = await a.start("line", `${SITE}/`);
  const ok = await a.callback("line", `code=abc&state=${good.state}`);
  assert.equal(ok.headers.get("location"), `${SITE}/#login=ok`);
  assert.match(ok.headers.get("set-cookie"), /khmap_oauth=; Max-Age=0; Path=\/auth\//);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM sessions").get().n, 1);
});

test("工作階段 cookie 使用 __Host- 前綴：Secure、Path=/、沒有 Domain", async () => {
  const a = await setupApp();
  const r = await a.call("GET", `/auth/mock/login?sub=u&return_to=${encodeURIComponent(ORIGIN + "/")}`, { origin: null, host: "http://localhost:8787" });
  const ck = r.headers.get("set-cookie").split(", khmap_oauth")[0];
  assert.match(ck, /^__Host-khmap_sid=/);
  assert.ok(ck.includes("Secure") && ck.includes("Path=/;") && !/Domain/i.test(ck));
});

test("字串清理：移除雙向文字控制、零寬字元、BOM", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const dirty = `老${ch(0x202a)}王${ch(0x202e)}麵${ch(0x2066)}店${ch(0x2069)}${ch(0x200b)}${ch(0x200f)}${ch(0xfeff)}`;
  const r = await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, name: dirty } });
  assert.equal(r.status, 201);
  assert.equal(r.json.name, "老王麵店");
  assert.equal((await a.call("POST", "/api/submissions", { cookie: c, body: { ...SUB, name: ch(0x200b, 0x202e) } })).status, 400, "清理後為空");
});

test("Google id_token：iat 在未來超過 5 分鐘或缺 iat 拒絕；5 分鐘內放行", async () => {
  const a = await setupApp();
  const run = async (over) => {
    const st = await a.start("google", `${SITE}/`);
    a.s.idToken = await gTok(a, st.nonce, over);
    return (await a.callback("google", `code=abc&state=${st.state}`)).headers.get("location");
  };
  const nowS = Math.floor(a.now() / 1000);
  assert.equal(await run({ iat: nowS + 6 * 60 }), `${SITE}/#login=error&reason=provider`);
  assert.equal(await run({ iat: undefined }), `${SITE}/#login=error&reason=provider`);
  assert.equal(await run({ iat: nowS + 4 * 60 }), `${SITE}/#login=ok`);
});

test("LINE verify 回應：缺 aud、缺 nonce、aud 不符、nonce 不符一律拒絕", async () => {
  const a = await setupApp();
  const run = async () => {
    const st = await a.start("line", `${SITE}/`);
    return (await a.callback("line", `code=abc&state=${st.state}`)).headers.get("location");
  };
  const fail = `${SITE}/#login=error&reason=provider`;
  a.s.lineOmit = ["aud"];
  assert.equal(await run(), fail);
  a.s.lineOmit = ["nonce"];
  assert.equal(await run(), fail);
  a.s.lineOmit = [];
  a.s.lineAud = "other-channel";
  assert.equal(await run(), fail);
  a.s.lineAud = null;
  a.s.lineNonce = "x";
  assert.equal(await run(), fail);
  a.s.lineNonce = null;
  assert.equal(await run(), `${SITE}/#login=ok`);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
});

test("集章 t：必須是整數且介於 2020-01-01 與現在加 1 天之間", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const post = (t) => a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 新興區: { t, q: "" } } } });
  const now = a.now();
  for (const t of [0, 5, 1.5, Date.parse("2019-12-31T23:59:59Z"), now + 86400e3 + 1, 1e15, "1700000000000", null]) assert.equal((await post(t)).status, 400, String(t));
  assert.equal((await post(Date.parse("2020-01-01T00:00:00Z"))).status, 200);
  assert.equal((await post(now + 86400e3)).status, 200);
});

test("本文過大：Content-Length 超過 20000 直接回 413", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  const body = JSON.stringify({ ...SUB, note: "好".repeat(30000) });
  const res = await a.handle(new Request("https://worker.test/api/submissions", { method: "POST", headers: { origin: ORIGIN, cookie: c, "content-type": "application/json", "content-length": String(body.length) }, body }), a.env);
  assert.equal(res.status, 413);
});

test("速率限制：超過兩天的計數列（含 IP）會被清除", async () => {
  const { makeD1 } = await import("./d1.mjs");
  const { rateLimit, first } = await import("../src/db.js");
  const db = makeD1();
  const now = Date.UTC(2026, 9, 29);
  await rateLimit(db, "auth:203.0.113.9", 30, 600e3, now - 3 * 86400e3);
  await rateLimit(db, "auth:198.51.100.7", 30, 600e3, now - 3600e3);
  const orig = Math.random;
  Math.random = () => 0;
  try {
    await rateLimit(db, "w:1", 60, 60e3, now);
  } finally {
    Math.random = orig;
  }
  assert.equal(await first(db, "SELECT key FROM rate_limits WHERE key = ?", "auth:203.0.113.9"), null);
  assert.ok(await first(db, "SELECT key FROM rate_limits WHERE key = ?", "auth:198.51.100.7"));
});
