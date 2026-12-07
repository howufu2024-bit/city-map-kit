// 登入流程測試：OAuth start 參數、callback 成功與各種失敗、模擬登入限制、工作階段過期與登出、刪除帳號。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp, signJwt, makeKeyPair, ORIGIN, SITE } from "./app-helpers.mjs";
import { sha256B64url, sha256Hex } from "../src/util.js";

const gToken = (a, nonce, over = {}, header = { alg: "RS256", kid: "k1" }, key = a.google.privateKey) =>
  signJwt(key, header, { iss: "https://accounts.google.com", aud: "google-id", sub: "g-123", name: "小花", picture: "https://lh3.googleusercontent.com/a", nonce, iat: Math.floor(a.now() / 1000), exp: Math.floor(a.now() / 1000) + 3600, ...over });

test("LINE start：轉址到授權頁，帶 state、PKCE S256、nonce，scope 不含 email；verifier 存 D1 且與 challenge 對應", async () => {
  const a = await setupApp();
  const r = await a.start("line");
  assert.equal(r.status, 302);
  assert.ok(r.location.startsWith("https://access.line.me/oauth2/v2.1/authorize?"));
  const p = r.params;
  assert.equal(p.get("response_type"), "code");
  assert.equal(p.get("client_id"), "line-id");
  assert.equal(p.get("redirect_uri"), "https://worker.test/auth/line/callback");
  assert.equal(p.get("scope"), "openid profile");
  assert.ok(!r.location.includes("email"));
  assert.equal(p.get("code_challenge_method"), "S256");
  assert.ok(r.state.length >= 20 && r.nonce.length >= 10);
  const row = a.db.raw.prepare("SELECT * FROM oauth_states WHERE state = ?").get(r.state);
  assert.equal(row.provider, "line");
  assert.equal(row.nonce, r.nonce);
  assert.equal(row.return_to, `${ORIGIN}/x`);
  assert.equal(p.get("code_challenge"), await sha256B64url(row.code_verifier));
  assert.ok(!r.location.includes(row.code_verifier));
});

test("Google start：授權端點、scope 為 openid profile、不要 email", async () => {
  const a = await setupApp();
  const r = await a.start("google");
  assert.equal(r.status, 302);
  assert.ok(r.location.startsWith("https://accounts.google.com/o/oauth2/v2/auth?"));
  assert.equal(r.params.get("scope"), "openid profile");
  assert.equal(r.params.get("client_id"), "google-id");
  assert.equal(r.params.get("code_challenge_method"), "S256");
  assert.ok(!/email/.test(r.location));
});

test("start：return_to 只接受名單內來源（其餘用名單第一個）；缺金鑰回 503", async () => {
  const a = await setupApp();
  for (const bad of ["https://evil.example/steal", "javascript:alert(1)", "not a url", ""]) {
    const r = await a.start("line", bad);
    assert.equal(a.db.raw.prepare("SELECT return_to FROM oauth_states WHERE state = ?").get(r.state).return_to, `${SITE}/`, bad);
  }
  const ok = await a.start("google", `${SITE}/list/?a=1#frag`);
  assert.equal(a.db.raw.prepare("SELECT return_to FROM oauth_states WHERE state = ?").get(ok.state).return_to, `${SITE}/list/?a=1`);

  const noLine = await setupApp({ LINE_CHANNEL_SECRET: undefined });
  const r1 = await noLine.call("GET", "/auth/line/start", { origin: null });
  assert.equal(r1.status, 503);
  assert.match(r1.json.error, /尚未設定/);
  assert.equal((await noLine.start("google")).status, 302);
  const noGoogle = await setupApp({ GOOGLE_CLIENT_ID: undefined });
  assert.equal((await noGoogle.call("GET", "/auth/google/start", { origin: null })).status, 503);
  const lineOnly = await setupApp({ GOOGLE_CLIENT_ID: undefined, AUTH_MOCK: undefined });
  assert.equal((await lineOnly.call("GET", "/api/me")).status, 401, "只設定一種登入方式時登入仍啟用");
  const none = await setupApp({ LINE_CHANNEL_SECRET: undefined, GOOGLE_CLIENT_ID: undefined, AUTH_MOCK: undefined });
  for (const path of ["/api/me", "/auth/line/start", "/api/favorites"]) {
    const r = await none.call("GET", path, { origin: null });
    assert.equal(r.status, 503, path);
    assert.match(r.json.error, /登入功能尚未啟用/, path);
  }
});

test("LINE callback 成功：換 token（帶 PKCE verifier 與 secret）、verify 帶 nonce、建立使用者與 HttpOnly cookie，/api/me 可讀", async () => {
  const a = await setupApp();
  const st = await a.start("line", `${SITE}/`);
  const r = await a.callback("line", `code=abc&state=${st.state}`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), `${SITE}/#login=ok`);
  const ck = r.headers.get("set-cookie");
  assert.match(ck, /^__Host-khmap_sid=[A-Za-z0-9_-]{43};/);
  for (const f of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"]) assert.ok(ck.includes(f), f);
  const tokenCall = a.fetchImpl.calls.find((c) => c.url === "https://api.line.me/oauth2/v2.1/token");
  const f = new URLSearchParams(tokenCall.init.body);
  assert.equal(f.get("grant_type"), "authorization_code");
  assert.equal(f.get("code"), "abc");
  assert.equal(f.get("client_secret"), "line-secret-test");
  assert.equal(f.get("redirect_uri"), "https://worker.test/auth/line/callback");
  assert.equal(await sha256B64url(f.get("code_verifier")), st.params.get("code_challenge"));
  const verify = new URLSearchParams(a.fetchImpl.calls.find((c) => c.url.endsWith("/oauth2/v2.1/verify")).init.body);
  assert.deepEqual([verify.get("id_token"), verify.get("client_id"), verify.get("nonce")], ["line-token", "line-id", st.nonce]);

  const me = await a.call("GET", "/api/me", { cookie: a.cookieOf(r) });
  assert.equal(me.status, 200);
  assert.deepEqual([me.json.display_name, me.json.provider, me.json.is_admin, me.json.avatar_url], ["阿明", "line", false, "https://profile.line-scdn.net/abc"]);
  // 資料庫只存雜湊，不存 cookie 原值；users 沒有 email 欄位
  const token = a.cookieOf(r).split("=")[1];
  const sess = a.db.raw.prepare("SELECT id FROM sessions").all();
  assert.deepEqual(sess.map((s) => s.id), [await sha256Hex(token)]);
  assert.ok(!a.db.raw.prepare("PRAGMA table_info(users)").all().some((c) => /mail/i.test(c.name)));
});

test("Google callback 成功：WebCrypto 驗 RS256 簽章、iss、aud、exp、nonce；同帳號再登入沿用同一個使用者並更新名稱", async () => {
  const a = await setupApp();
  const st = await a.start("google", `${SITE}/`);
  a.s.idToken = await gToken(a, st.nonce);
  const r = await a.callback("google", `code=abc&state=${st.state}`);
  assert.equal(r.headers.get("location"), `${SITE}/#login=ok`);
  const me = await a.call("GET", "/api/me", { cookie: a.cookieOf(r) });
  assert.deepEqual([me.json.display_name, me.json.provider], ["小花", "google"]);
  const jwksCalls = () => a.fetchImpl.calls.filter((c) => c.url.includes("oauth2/v3/certs")).length;
  assert.equal(jwksCalls(), 1);
  const id1 = me.json.id;

  const st2 = await a.start("google", `${SITE}/`);
  a.s.idToken = await gToken(a, st2.nonce, { name: "新名字" });
  const r2 = await a.callback("google", `code=abc&state=${st2.state}`);
  const me2 = await a.call("GET", "/api/me", { cookie: a.cookieOf(r2) });
  assert.equal(me2.json.id, id1);
  assert.equal(me2.json.display_name, "新名字");
  assert.equal(jwksCalls(), 1, "JWKS 應從 KV 快取讀取");
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 1);
});

test("state 錯誤、過期、重用、跨供應商：一律轉址 #login=error&reason=state 且不發 cookie", async () => {
  const a = await setupApp();
  const bad = await a.callback("line", "code=abc&state=nope");
  assert.equal(bad.headers.get("location"), `${SITE}/#login=error&reason=state`);
  assert.ok(!((bad.headers.get("set-cookie")) || "").includes("__Host-khmap_sid"));
  assert.equal((await a.callback("line", "code=abc")).headers.get("location"), `${SITE}/#login=error&reason=state`);

  const st = await a.start("line", `${SITE}/`);
  assert.equal((await a.callback("line", `code=abc&state=${st.state}`)).headers.get("location"), `${SITE}/#login=ok`);
  const reuse = await a.callback("line", `code=abc&state=${st.state}`);
  assert.equal(reuse.headers.get("location"), `${SITE}/#login=error&reason=state`, "用過即刪，不能重用");

  const old = await a.start("line", `${SITE}/`);
  a.now.advance(10 * 60 * 1000 + 1000);
  assert.equal((await a.callback("line", `code=abc&state=${old.state}`)).headers.get("location"), `${SITE}/#login=error&reason=state`);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM oauth_states WHERE state = ?").get(old.state).n, 0);

  const cross = await a.start("line", `${SITE}/`);
  assert.equal((await a.callback("google", `code=abc&state=${cross.state}`)).headers.get("location"), `${SITE}/#login=error&reason=state`);
});

test("使用者在供應商端拒絕授權：#login=error&reason=denied", async () => {
  const a = await setupApp();
  const st = await a.start("google", `${SITE}/`);
  const r = await a.callback("google", `error=access_denied&state=${st.state}`);
  assert.equal(r.headers.get("location"), `${SITE}/#login=error&reason=denied`);
  assert.ok(!((r.headers.get("set-cookie")) || "").includes("__Host-khmap_sid"));
});

test("LINE nonce 不符（verify 回 400，或回傳的 nonce 不同）：登入失敗、不建立使用者", async () => {
  const a = await setupApp();
  a.s.lineFail = true;
  let st = await a.start("line", `${SITE}/`);
  let r = await a.callback("line", `code=abc&state=${st.state}`);
  assert.equal(r.headers.get("location"), `${SITE}/#login=error&reason=provider`);
  a.s.lineFail = false;
  a.s.lineNonce = "別人的 nonce";
  st = await a.start("line", `${SITE}/`);
  r = await a.callback("line", `code=abc&state=${st.state}`);
  assert.equal(r.headers.get("location"), `${SITE}/#login=error&reason=provider`);
  assert.ok(!((r.headers.get("set-cookie")) || "").includes("__Host-khmap_sid"));
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 0);
});

test("Google id_token 驗證失敗：nonce 不符、簽章錯、aud 錯、iss 錯、已過期、演算法不是 RS256", async () => {
  const a = await setupApp();
  const other = await makeKeyPair();
  const cases = {
    "nonce 不符": (n) => gToken(a, "wrong-nonce"),
    "簽章錯（用另一把私鑰簽）": (n) => gToken(a, n, {}, undefined, other.privateKey),
    "aud 錯": (n) => gToken(a, n, { aud: "someone-else" }),
    "iss 錯": (n) => gToken(a, n, { iss: "https://evil.example" }),
    "已過期": (n) => gToken(a, n, { exp: Math.floor(a.now() / 1000) - 10 }),
    "alg 為 none": (n) => gToken(a, n, {}, { alg: "none", kid: "k1" }),
    "kid 不存在": (n) => gToken(a, n, {}, { alg: "RS256", kid: "ghost" }),
  };
  for (const [label, make] of Object.entries(cases)) {
    const st = await a.start("google", `${SITE}/`);
    a.s.idToken = await make(st.nonce);
    const r = await a.callback("google", `code=abc&state=${st.state}`);
    assert.equal(r.headers.get("location"), `${SITE}/#login=error&reason=provider`, label);
    assert.ok(!((r.headers.get("set-cookie")) || "").includes("__Host-khmap_sid"), label);
  }
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 0);
  // 篡改 payload（簽章不再對應）
  const st = await a.start("google", `${SITE}/`);
  const good = (await gToken(a, st.nonce)).split(".");
  const forged = Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", aud: "google-id", sub: "admin", nonce: st.nonce, exp: 9999999999 })).toString("base64url");
  a.s.idToken = [good[0], forged, good[2]].join(".");
  const r = await a.callback("google", `code=abc&state=${st.state}`);
  assert.equal(r.headers.get("location"), `${SITE}/#login=error&reason=provider`);
});

test("模擬登入：只在 AUTH_MOCK=1 且主機為 localhost 或 127.0.0.1 時可用，其餘 404", async () => {
  const a = await setupApp();
  const q = `/auth/mock/login?sub=u1&name=${encodeURIComponent("小明")}&return_to=${encodeURIComponent(ORIGIN + "/p")}`;
  const ok = await a.call("GET", q, { origin: null, host: "http://localhost:8787" });
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get("location"), `${ORIGIN}/p#login=ok`);
  assert.match(ok.headers.get("set-cookie"), /^__Host-khmap_sid=/);
  assert.equal((await a.call("GET", q, { origin: null, host: "http://127.0.0.1:8787" })).status, 302);
  assert.equal((await a.call("GET", q, { origin: null, host: "https://khmap-api.08009527.xyz" })).status, 404);
  assert.equal((await a.call("GET", q, { origin: null, host: "https://localhost.evil.example" })).status, 404);
  const off = await setupApp({ AUTH_MOCK: "0" });
  assert.equal((await off.call("GET", q, { origin: null, host: "http://localhost:8787" })).status, 404);
  const unset = await setupApp({ AUTH_MOCK: undefined });
  assert.equal((await unset.call("GET", q, { origin: null, host: "http://localhost:8787" })).status, 404);
  assert.equal(unset.db.raw.prepare("SELECT COUNT(*) n FROM users").get().n, 0);
});

test("工作階段：30 天後過期（401 且列被清除）；沒有 cookie 或亂填 cookie 為 401", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 200);
  a.now.advance(29 * 24 * 3600e3);
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 200);
  a.now.advance(2 * 24 * 3600e3);
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 401);
  assert.equal(a.db.raw.prepare("SELECT COUNT(*) n FROM sessions").get().n, 0);
  assert.equal((await a.call("GET", "/api/me")).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: "__Host-khmap_sid=forged" })).status, 401);
});

test("登出：刪除工作階段並清除 cookie；缺 Origin 時 403 且不登出", async () => {
  const a = await setupApp();
  const c = await a.loginAs();
  assert.equal((await a.call("POST", "/auth/logout", { cookie: c, origin: null })).status, 403);
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 200);
  const r = await a.call("POST", "/auth/logout", { cookie: c });
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie"), /^__Host-khmap_sid=; Max-Age=0;/);
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 401);
});

test("刪除帳號：工作階段、收藏、集章、行程刪除；投稿保留但匿名化；同一個外部帳號再登入是全新使用者", async () => {
  const a = await setupApp();
  const c = await a.loginAs("alice", "愛麗絲");
  const me = (await a.call("GET", "/api/me", { cookie: c })).json;
  await a.call("PUT", "/api/favorites/kh-0001", { cookie: c });
  await a.call("POST", "/api/stamps/merge", { cookie: c, body: { v: 1, stamps: { 新興區: { t: Date.parse("2026-10-01"), q: "q1" } } } });
  await a.call("POST", "/api/trips", { cookie: c, body: { title: "一日", stops: [{ poi: "kh-0001" }] } });
  await a.call("POST", "/api/submissions", { cookie: c, body: { name: "某店", address: "高雄市某路 1 號", category: "cafe", source_url: "https://maps.google.com/?q=x" } });
  assert.equal((await a.call("DELETE", "/api/me", { cookie: c, origin: null })).status, 403);
  const del = await a.call("DELETE", "/api/me", { cookie: c });
  assert.equal(del.status, 200);
  assert.match(del.headers.get("set-cookie"), /Max-Age=0/);
  assert.equal((await a.call("GET", "/api/me", { cookie: c })).status, 401);
  const n = (t) => a.db.raw.prepare(`SELECT COUNT(*) n FROM ${t} WHERE user_id = ?`).get(me.id).n;
  assert.deepEqual(["sessions", "favorites", "stamps", "trips"].map(n), [0, 0, 0, 0]);
  const sub = a.db.raw.prepare("SELECT * FROM submissions").get();
  assert.equal(sub.name, "某店");
  const u = a.db.raw.prepare("SELECT * FROM users WHERE id = ?").get(me.id);
  assert.equal(u.display_name, "已刪除的使用者");
  assert.equal(u.avatar_url, null);
  assert.ok(u.deleted_at > 0);
  assert.ok(u.provider_sub.startsWith("deleted:"));
  const c2 = await a.loginAs("alice", "愛麗絲");
  assert.notEqual((await a.call("GET", "/api/me", { cookie: c2 })).json.id, me.id);
  assert.equal((await a.call("GET", "/api/submissions/mine", { cookie: c2 })).json.submissions.length, 0);
});
