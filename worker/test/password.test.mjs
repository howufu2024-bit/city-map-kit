// 帳號密碼登入端點測試：註冊（含 Turnstile）、登入與鎖定、變更與重設、首次設定、管理員端點。案例編號對應 doc/plan-phase3-password-login-20261127.md 第八節。
import { test } from "node:test";
import assert from "node:assert/strict";
import { setupApp, PW_ENV } from "./app-helpers.mjs";
import { hashPassword, stats } from "../src/password.js";
import { sha256Hex } from "../src/util.js";

const PW = "password-alice-1";
const mk = (extra = {}, opts = {}) => setupApp({ ...PW_ENV, ...extra }, opts);
// 每次呼叫用不同 IP，避免每 IP 的限流干擾與限流無關的測試
let ipn = 0;
const ip = () => {
  const n = ++ipn;
  return `10.0.${n >> 8}.${n & 255}`;
};
const reg = (a, fields = {}, o = {}) => a.pwRegister(fields, { ip: ip(), ...o });
const login = (a, u, p, o = {}) => a.pwLogin(u, p, { ip: ip(), ...o });
const row = (a, sql, ...p) => a.db.raw.prepare(sql).get(...p);
const rows = (a, sql, ...p) => a.db.raw.prepare(sql).all(...p);
const post = (a, path, body, o = {}) => a.call("POST", path, { ip: ip(), ...o, body });
const SETUP = { setup_code: PW_ENV.SETUP_CODE, username: "root", password: "root-password-1", display_name: "站長" };
const setupAdmin = async (a, over = {}) => {
  const r = await post(a, "/auth/setup", { ...SETUP, ...over });
  return { r, cookie: a.cookieOf(r) };
};

// ── 輸入驗證 ──
test("V1 密碼 7 字元與 129 字元回 400，8 與 128 字元可註冊", async () => {
  const a = await mk();
  assert.equal((await reg(a, { username: "v1a", password: "a".repeat(7) })).status, 400);
  const long = await reg(a, { username: "v1b", password: "a".repeat(129) });
  assert.equal(long.status, 400);
  assert.match(long.json.error, /8 至 128/);
  assert.equal((await reg(a, { username: "v1c", password: "a".repeat(8) })).status, 200);
  assert.equal((await reg(a, { username: "v1d", password: "b".repeat(128) })).status, 200);
});

test("V2 密碼長度以 code point 計：128 個 emoji 可註冊，129 個回 400", async () => {
  const a = await mk();
  assert.equal((await reg(a, { username: "v2a", password: "😀".repeat(128) })).status, 200);
  assert.equal((await reg(a, { username: "v2b", password: "😀".repeat(129) })).status, 400);
  assert.equal((await login(a, "v2a", "😀".repeat(128))).status, 200);
});

test("V3 帳號名稱經 NFKC 與小寫正規化：以「ＡＬＩＣＥ」註冊後可用「alice」登入；再註冊「Alice」回 409", async () => {
  const a = await mk();
  assert.equal((await reg(a, { username: "ＡＬＩＣＥ", password: PW })).status, 200);
  assert.equal(row(a, "SELECT provider_sub FROM users").provider_sub, "alice");
  assert.equal((await login(a, "alice", PW)).status, 200);
  assert.equal((await login(a, "ALICE", PW)).status, 200);
  const dup = await reg(a, { username: "Alice", password: "another-password" });
  assert.equal(dup.status, 409);
  assert.match(dup.json.error, /無法使用/);
});

test("V4 帳號名稱含中文、空白、不足 3 字或超過 32 字回 400", async () => {
  const a = await mk();
  for (const username of ["小明小明", "a b c", "ab", "a".repeat(33), "-abc", "a@b.c", "", 123, null]) {
    const r = await reg(a, { username, password: PW });
    assert.equal(r.status, 400, String(username));
    assert.match(r.json.error, /帳號名稱須為 3 至 32/);
  }
  assert.equal((await reg(a, { username: "a".repeat(32), password: PW })).status, 200);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 1);
});

test("V5 密碼含控制字元回 400；密碼與帳號名稱相同回 400", async () => {
  const a = await mk();
  assert.equal((await reg(a, { username: "v5a", password: "abcd\u0007efgh" })).status, 400);
  assert.equal((await reg(a, { username: "v5b", password: "abcdefgh\n" })).status, 400);
  const same = await reg(a, { username: "alice-user", password: "ALICE-user" });
  assert.equal(same.status, 400);
  assert.match(same.json.error, /不可與帳號名稱相同/);
  assert.equal((await reg(a, { username: "v5c", password: PW, display_name: "x".repeat(61) })).status, 400);
  assert.equal((await reg(a, { username: "v5d", password: " 有空白的密碼 abc " })).status, 200);
  assert.equal((await login(a, "v5d", " 有空白的密碼 abc ")).status, 200, "頭尾空白保留");
  assert.equal((await login(a, "v5d", "有空白的密碼 abc")).status, 401);
});

// ── 註冊 ──
test("R1 開放加 Turnstile：token 通過即建立 provider 為 password 的使用者並回工作階段 cookie，/api/me 可讀", async () => {
  const a = await mk();
  const r = await reg(a);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.match(r.cookie, /^__Host-khmap_sid=/);
  const u = row(a, "SELECT * FROM users");
  assert.equal(u.provider, "password");
  assert.equal(u.provider_sub, "alice");
  assert.equal(u.role, "member");
  assert.equal(u.display_name, "愛麗絲");
  const me = await a.call("GET", "/api/me", { cookie: r.cookie });
  assert.equal(me.status, 200);
  assert.equal(me.json.provider, "password");
  assert.equal(me.json.has_password, true);
  assert.equal(me.json.is_admin, false);
  assert.equal(row(a, "SELECT COUNT(*) n FROM audit_log WHERE action = 'account.register'").n, 1);
  assert.ok(!JSON.stringify(row(a, "SELECT * FROM password_credentials")).includes(PW), "資料庫不存明文密碼");
});

test("R2 Turnstile 回 success false 回 400，不建立使用者；siteverify 收到 secret、response、remoteip、idempotency_key", async () => {
  const a = await mk();
  a.s.turnstile.success = false;
  const bad = await reg(a, {}, { ip: "203.0.113.9" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /人機驗證未通過/);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
  const call = a.s.turnstileCalls[0];
  assert.equal(call.secret, "test-secret");
  assert.equal(call.response, "XXXX.DUMMY.TOKEN.XXXX");
  assert.equal(call.remoteip, "203.0.113.9");
  assert.ok(call.idempotency_key.length >= 20);
  // token 缺少、型別錯誤或過長：不呼叫上游
  const n = a.s.turnstileCalls.length;
  for (const t of [undefined, "", 123, "x".repeat(2049)]) assert.equal((await reg(a, { turnstile_token: t })).status, 400);
  assert.equal(a.s.turnstileCalls.length, n);
  // action 不符視為失敗
  a.s.turnstile = { success: true, status: 200, action: "login" };
  assert.equal((await reg(a)).status, 400);
});

test("R3 Turnstile 失敗時不查重：對已存在的帳號名稱送無效 token 仍回 400，不回 409", async () => {
  const a = await mk();
  assert.equal((await reg(a)).status, 200);
  a.s.turnstile.success = false;
  const r = await reg(a);
  assert.equal(r.status, 400);
  assert.match(r.json.error, /人機驗證未通過/);
  a.s.turnstile.success = true;
  assert.equal((await reg(a)).status, 409);
});

test("R4 缺 TURNSTILE_SECRET_KEY 且模式為 turnstile 時回 503；siteverify 上游 500 時回 503", async () => {
  const noKey = await mk({ TURNSTILE_SECRET_KEY: undefined });
  const r1 = await reg(noKey);
  assert.equal(r1.status, 503);
  assert.match(r1.json.error, /註冊驗證尚未設定/);
  assert.equal(noKey.s.turnstileCalls.length, 0);
  const a = await mk();
  a.s.turnstile = { success: false, status: 500 };
  const r2 = await reg(a);
  assert.equal(r2.status, 503);
  assert.match(r2.json.error, /暫時無法使用/);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
});

test("R5 同一 IP 每小時第 6 次註冊回 429", async () => {
  const a = await mk();
  for (let i = 1; i <= 5; i++) assert.equal((await reg(a, { username: `user${i}` }, { ip: "198.51.100.7" })).status, 200);
  const r = await reg(a, { username: "user6" }, { ip: "198.51.100.7" });
  assert.equal(r.status, 429);
  assert.equal((await reg(a, { username: "user6" }, { ip: "198.51.100.8" })).status, 200, "換 IP 不受影響");
  a.now.advance(3600e3 + 1000);
  assert.equal((await reg(a, { username: "user7" }, { ip: "198.51.100.7" })).status, 200, "一小時後重新計算");
});

test("R6 註冊模式為 closed 時回 403；模式為 open 時不需 token 即可註冊", async () => {
  const a = await mk();
  a.db.raw.prepare("UPDATE auth_settings SET registration = 'closed'").run();
  const r = await reg(a);
  assert.equal(r.status, 403);
  assert.match(r.json.error, /不開放註冊/);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
  a.db.raw.prepare("UPDATE auth_settings SET registration = 'open'").run();
  const o = await reg(a, { turnstile_token: undefined });
  assert.equal(o.status, 200);
  assert.equal(a.s.turnstileCalls.length, 0);
});

test("R7 未設 AUTH_PASSWORD 時所有帳密端點回 404，/auth/methods 不列 password", async () => {
  const a = await setupApp({ TURNSTILE_SITE_KEY: "x", TURNSTILE_SECRET_KEY: "y", SETUP_CODE: "setup-code-for-tests-0001" });
  for (const path of ["/auth/password/login", "/auth/password/register", "/auth/password/reset", "/auth/setup"]) {
    assert.equal((await post(a, path, { username: "alice", password: PW, setup_code: PW_ENV.SETUP_CODE })).status, 404, path);
  }
  const m = await a.call("GET", "/auth/methods", { origin: null });
  assert.equal(m.status, 200);
  assert.deepEqual(m.json.methods, ["line", "google"]);
  assert.equal(m.json.setup_needed, false);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
  // 只設 AUTH_PASSWORD（沒有其他登入方式）也算啟用登入，不回 503
  const only = await setupApp({ AUTH_PASSWORD: "1", AUTH_MOCK: undefined, LINE_CHANNEL_SECRET: undefined, GOOGLE_CLIENT_ID: undefined });
  assert.equal((await only.call("GET", "/api/me")).status, 401);
  assert.deepEqual((await only.call("GET", "/auth/methods", { origin: null })).json.methods, ["password"]);
});

test("/auth/methods：回傳生效方式、註冊模式、Turnstile site key；後台關閉的方式不列", async () => {
  const a = await mk();
  const m = await a.call("GET", "/auth/methods", { origin: null });
  assert.deepEqual(m.json.methods, ["password", "line", "google"]);
  assert.equal(m.json.registration, "turnstile");
  assert.equal(m.json.turnstile_site_key, "1x00000000000000000000AA");
  assert.equal(m.json.setup_needed, true);
  assert.ok(!JSON.stringify(m.json).includes("test-secret"));
  a.db.raw.prepare("UPDATE auth_settings SET registration = 'open', methods = '[\"password\"]'").run();
  const o = await a.call("GET", "/auth/methods", { origin: null });
  assert.deepEqual(o.json.methods, ["password"]);
  assert.equal(o.json.turnstile_site_key, undefined);
  a.db.raw.prepare("UPDATE auth_settings SET methods = '[\"line\"]'").run();
  assert.equal((await post(a, "/auth/password/login", { username: "alice", password: PW })).status, 404, "後台關閉 password");
});

// ── 登入 ──
test("P8 正確帳密登入成功，回 HttpOnly、Secure、SameSite=Lax 的 __Host-khmap_sid", async () => {
  const a = await mk();
  await reg(a);
  const r = await login(a, "alice", PW);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true });
  assert.match(r.setCookie, /^__Host-khmap_sid=[\w-]+; Max-Age=2592000; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal((await a.call("GET", "/api/me", { cookie: r.cookie })).json.display_name, "愛麗絲");
});

test("P9 登入前帶舊 cookie：舊工作階段被刪除，新 cookie 值不同（session 固定防護）", async () => {
  const a = await mk();
  const first = await reg(a);
  const r = await login(a, "alice", PW, { cookie: first.cookie });
  assert.equal(r.status, 200);
  assert.notEqual(r.cookie, first.cookie);
  assert.equal((await a.call("GET", "/api/me", { cookie: first.cookie })).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: r.cookie })).status, 200);
});

test("P10 帳號不存在與密碼錯誤回相同狀態碼 401 與相同訊息", async () => {
  const a = await mk();
  await reg(a);
  const wrong = await login(a, "alice", "wrong-password");
  const ghost = await login(a, "ghost", "wrong-password");
  const badFormat = await login(a, "小明", "wrong-password");
  for (const r of [wrong, ghost, badFormat]) {
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { error: "帳號或密碼錯誤" });
    assert.equal(r.setCookie, null);
  }
  assert.equal((await login(a, "alice", 12345)).status, 401);
  assert.equal((await login(a, "alice", undefined)).status, 401);
});

test("P11 LINE 使用者的 provider_sub 當帳號名稱登入回 401「帳號或密碼錯誤」", async () => {
  const a = await mk();
  await a.loginAs("bob", "鮑伯");
  const r = await login(a, "bob", "anything-goes-here");
  assert.equal(r.status, 401);
  assert.equal(r.json.error, "帳號或密碼錯誤");
  a.db.raw.prepare("INSERT INTO users (id, provider, provider_sub, display_name, created_at) VALUES ('ul', 'line', 'uline1', '阿明', 1)").run();
  assert.equal((await login(a, "uline1", "anything-goes-here")).status, 401);
});

test("P12 帳號不存在時仍執行一次 PBKDF2（以 derive 計數器確認）", async () => {
  const a = await mk();
  await reg(a);
  await login(a, "ghost", "x-password-1"); // 暖機：第一次會建立假紀錄
  const base = stats.derives;
  await login(a, "ghost2", "x-password-1");
  assert.equal(stats.derives - base, 1, "帳號不存在：一次");
  const mid = stats.derives;
  await login(a, "alice", "wrong-password");
  assert.equal(stats.derives - mid, 1, "帳號存在但密碼錯：一次，與不存在相同");
  const bad = stats.derives;
  await login(a, "小明", "x-password-1");
  assert.equal(stats.derives - bad, 1, "帳號格式不合：一次");
});

test("P13 同一帳號連錯 5 次後第 6 次即使密碼正確也回 429；15 分鐘後可登入且 failed_count 歸零", async () => {
  const a = await mk();
  await reg(a);
  const o = { ip: "192.0.2.1" };
  for (let i = 0; i < 5; i++) assert.equal((await login(a, "alice", "wrong-password", o)).status, 401);
  const locked = await login(a, "alice", PW, o);
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error, "嘗試次數過多，請 15 分鐘後再試");
  assert.ok(row(a, "SELECT locked_until FROM password_credentials").locked_until > a.now());
  a.now.advance(14 * 60e3);
  assert.equal((await login(a, "alice", PW, o)).status, 429);
  a.now.advance(61e3);
  assert.equal((await login(a, "alice", PW, o)).status, 200);
  const c = row(a, "SELECT failed_count, locked_until FROM password_credentials");
  assert.deepEqual({ ...c }, { failed_count: 0, locked_until: 0 });
  // 失敗次數會累計但中途登入成功就歸零
  for (let i = 0; i < 4; i++) await login(a, "alice", "wrong-password", o);
  assert.equal(row(a, "SELECT failed_count FROM password_credentials").failed_count, 4);
  assert.equal((await login(a, "alice", PW, o)).status, 200);
  assert.equal(row(a, "SELECT failed_count FROM password_credentials").failed_count, 0);
});

test("P14 不存在的帳號連錯 5 次後回與存在帳號相同的 429 與訊息", async () => {
  const a = await mk();
  await reg(a);
  const o = { ip: "192.0.2.2" };
  for (let i = 0; i < 5; i++) assert.equal((await login(a, "ghost", "wrong-password", o)).status, 401);
  const ghost = await login(a, "ghost", "wrong-password", o);
  for (let i = 0; i < 5; i++) await login(a, "alice", "wrong-password", o);
  const real = await login(a, "alice", "wrong-password", o);
  assert.equal(ghost.status, 429);
  assert.equal(real.status, 429);
  assert.deepEqual(ghost.json, real.json);
  a.now.advance(15 * 60e3 + 1000);
  assert.equal((await login(a, "ghost", "wrong-password", o)).status, 401, "15 分鐘後解除");
});

test("P15 同一 IP 每小時第 31 次登入嘗試回 429", async () => {
  const a = await mk();
  const o = { ip: "192.0.2.3" };
  for (let i = 1; i <= 30; i++) assert.equal((await login(a, `user${i}`, "wrong-password", o)).status, 401, `第 ${i} 次`);
  const r = await login(a, "user31", "wrong-password", o);
  assert.equal(r.status, 429);
  assert.equal(r.json.error, "嘗試次數過多，請稍後再試");
  assert.equal((await login(a, "user31", "wrong-password", { ip: "192.0.2.4" })).status, 401);
});

test("P16 缺 Origin 或 Origin 不在名單回 403，不建立工作階段", async () => {
  const a = await mk();
  await reg(a);
  const before = row(a, "SELECT COUNT(*) n FROM sessions").n;
  assert.equal((await login(a, "alice", PW, { origin: null })).status, 403);
  assert.equal((await login(a, "alice", PW, { origin: "https://evil.example" })).status, 403);
  assert.equal((await reg(a, { username: "evil" }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(a, "/auth/password/reset", { username: "alice", code: "x", new_password: PW }, { origin: null })).status, 403);
  assert.equal(row(a, "SELECT COUNT(*) n FROM sessions").n, before);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 1);
});

test("P17 content-type 不是 application/json 回 415", async () => {
  const a = await mk();
  await reg(a);
  for (const path of ["/auth/password/login", "/auth/password/register", "/auth/password/reset", "/auth/setup"]) {
    assert.equal((await post(a, path, { username: "alice", password: PW }, { ct: "text/plain" })).status, 415, path);
  }
});

test("P18 舊紀錄 iterations 低於目標：登入成功後自動重新雜湊，iterations 更新為目標值，舊密碼仍可登入", async () => {
  const a = await mk();
  await reg(a);
  const old = await hashPassword(PW, 500);
  a.db.raw.prepare("UPDATE password_credentials SET hash = ?, salt = ?, iterations = ?").run(old.hash, old.salt, 500);
  assert.equal((await login(a, "alice", PW)).status, 200);
  const r = row(a, "SELECT * FROM password_credentials");
  assert.equal(r.iterations, 1000);
  assert.notEqual(r.hash, old.hash);
  assert.equal((await login(a, "alice", PW)).status, 200, "升級後同一密碼仍可登入");
  assert.equal((await login(a, "alice", "wrong-password")).status, 401);
});

// ── 變更密碼 ──
test("C1 變更密碼：目前密碼錯回 403；連錯 5 次後回 429", async () => {
  const a = await mk();
  const c = (await reg(a)).cookie;
  const change = (cur) => a.call("POST", "/api/me/password", { cookie: c, body: { current_password: cur, new_password: "brand-new-pass-1" } });
  for (let i = 0; i < 5; i++) {
    const r = await change("wrong-password");
    assert.equal(r.status, 403);
    assert.equal(r.json.error, "目前密碼不正確");
  }
  const locked = await change(PW);
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error, "嘗試次數過多，請 15 分鐘後再試");
  a.now.advance(15 * 60e3 + 1000);
  assert.equal((await change(PW)).status, 200);
});

test("C2 變更密碼成功：舊密碼無法登入、新密碼可登入；新密碼不可與目前相同或違規", async () => {
  const a = await mk();
  const c = (await reg(a)).cookie;
  const change = (next, cur = PW) => a.call("POST", "/api/me/password", { cookie: c, body: { current_password: cur, new_password: next } });
  assert.equal((await change(PW)).status, 400);
  assert.equal((await change("short")).status, 400);
  assert.equal((await change("alice")).status, 400);
  const ok = await change("brand-new-pass-1");
  assert.equal(ok.status, 200);
  assert.equal((await login(a, "alice", PW)).status, 401);
  assert.equal((await login(a, "alice", "brand-new-pass-1")).status, 200);
  assert.equal(row(a, "SELECT COUNT(*) n FROM audit_log WHERE action = 'password.change'").n, 1);
});

test("C3 變更密碼成功後該使用者其他工作階段全部失效，回應帶新 cookie", async () => {
  const a = await mk();
  const c1 = (await reg(a)).cookie;
  const c2 = (await login(a, "alice", PW)).cookie;
  assert.equal((await a.call("GET", "/api/me", { cookie: c2 })).status, 200);
  const r = await a.call("POST", "/api/me/password", { cookie: c1, body: { current_password: PW, new_password: "brand-new-pass-1" } });
  assert.equal(r.status, 200);
  const fresh = a.cookieOf(r);
  assert.match(fresh, /^__Host-khmap_sid=/);
  assert.notEqual(fresh, c1);
  assert.equal((await a.call("GET", "/api/me", { cookie: c1 })).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: c2 })).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: fresh })).status, 200);
});

test("C4 LINE 使用者呼叫變更密碼回 404「此帳號沒有設定密碼」", async () => {
  const a = await mk();
  const c = await a.loginAs("bob", "鮑伯");
  const me = await a.call("GET", "/api/me", { cookie: c });
  assert.equal(me.json.has_password, false);
  const r = await a.call("POST", "/api/me/password", { cookie: c, body: { current_password: "x", new_password: "brand-new-pass-1" } });
  assert.equal(r.status, 404);
  assert.equal(r.json.error, "此帳號沒有設定密碼");
  assert.equal((await a.call("POST", "/api/me/password", { body: { current_password: "x", new_password: "y" } })).status, 401);
});

// ── 重設碼 ──
async function adminWithAlice(extra = {}) {
  const a = await mk(extra);
  const alice = await reg(a);
  const admin = await a.loginAs("boss", "老闆");
  const id = row(a, "SELECT id FROM users WHERE provider_sub = 'alice'").id;
  const code = async () => (await a.call("POST", `/api/admin/users/${id}/reset-code`, { cookie: admin })).json;
  const reset = async (c, o = {}) => {
    const r = await post(a, "/auth/password/reset", { username: "alice", code: c, new_password: "reset-password-1", ...o });
    return { status: r.status, json: r.json, cookie: a.cookieOf(r) };
  };
  return { a, alice, admin, id, code, reset };
}

test("X1 管理員產生重設碼：回傳明文一次，資料庫只存 SHA-256，舊碼被取代", async () => {
  const { a, id, code } = await adminWithAlice();
  const c1 = await code();
  assert.equal(c1.code.length, 20);
  assert.equal(c1.expires_at, a.now() + 24 * 3600e3);
  const stored = rows(a, "SELECT * FROM password_resets");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].code_hash, await sha256Hex(c1.code));
  assert.ok(!JSON.stringify(stored).includes(c1.code));
  const c2 = await code();
  assert.notEqual(c1.code, c2.code);
  assert.equal(row(a, "SELECT COUNT(*) n FROM password_resets WHERE user_id = ?", id).n, 1);
  assert.equal((await post(a, "/auth/password/reset", { username: "alice", code: c1.code, new_password: "reset-password-1" })).status, 400, "舊碼已被取代");
  assert.equal(row(a, "SELECT COUNT(*) n FROM audit_log WHERE action = 'password.reset_code'").n, 2);
  // 非帳密使用者與不存在的帳號
  const admin = await a.loginAs("boss", "老闆");
  const bob = row(a, "SELECT id FROM users WHERE provider_sub = 'boss'").id;
  assert.equal((await a.call("POST", `/api/admin/users/${bob}/reset-code`, { cookie: admin })).status, 404);
  assert.equal((await a.call("POST", "/api/admin/users/nope/reset-code", { cookie: admin })).json.error, "找不到這個帳號");
});

test("X2 重設碼錯誤、帳號不符、帳號不存在回同一句 400", async () => {
  const { a, code, reset } = await adminWithAlice();
  const { code: good } = await code();
  const msgs = [];
  for (const [label, r] of [
    ["碼錯", await reset("wrong-code-wrong-code")],
    ["帳號不符", await reset(good, { username: "someone" })],
    ["帳號不存在", await reset(good, { username: "ghost" })],
    ["缺碼", await reset(undefined)],
  ]) {
    assert.equal(r.status, 400, label);
    msgs.push(r.json.error);
  }
  assert.equal(new Set(msgs).size, 1);
  assert.match(msgs[0], /重設碼無效或已過期/);
  assert.equal((await reset(good)).status, 200, "正確的碼仍可用（上面的失敗不影響）");
});

test("X3 重設碼 24 小時後過期回 400；同一碼用過第二次回 400", async () => {
  const { a, code, reset } = await adminWithAlice();
  const { code: c1 } = await code();
  a.now.advance(24 * 3600e3 + 1000);
  assert.equal((await reset(c1)).status, 400);
  const { code: c2 } = await code();
  const ok = await reset(c2);
  assert.equal(ok.status, 200);
  assert.match(ok.cookie, /^__Host-khmap_sid=/);
  assert.equal((await reset(c2)).status, 400);
  assert.equal(row(a, "SELECT COUNT(*) n FROM password_resets").n, 0);
  assert.equal(row(a, "SELECT COUNT(*) n FROM audit_log WHERE action = 'password.reset'").n, 1);
});

test("X4 重設成功會解除鎖定（鎖定中的帳號以重設碼設新密碼後可立即登入）", async () => {
  const { a, code, reset } = await adminWithAlice();
  const o = { ip: "192.0.2.10" };
  for (let i = 0; i < 5; i++) await login(a, "alice", "wrong-password", o);
  assert.equal((await login(a, "alice", PW, o)).status, 429);
  const { code: c } = await code();
  assert.equal((await reset(c)).status, 200);
  assert.equal((await login(a, "alice", "reset-password-1", o)).status, 200);
  assert.equal((await login(a, "alice", PW, o)).status, 401, "舊密碼失效");
});

test("X5 重設成功後該使用者所有舊工作階段失效", async () => {
  const { a, alice, code, reset } = await adminWithAlice();
  const second = (await login(a, "alice", PW)).cookie;
  const { code: c } = await code();
  const r = await reset(c);
  assert.equal(r.status, 200);
  assert.equal((await a.call("GET", "/api/me", { cookie: alice.cookie })).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: second })).status, 401);
  assert.equal((await a.call("GET", "/api/me", { cookie: r.cookie })).status, 200);
  assert.equal((await reset(c)).status, 400);
});

test("X6 刪除帳號時一併刪除 password_credentials 與 password_resets，帳號名稱可再註冊且為新使用者", async () => {
  const { a, alice, id, code } = await adminWithAlice();
  await code();
  assert.equal(row(a, "SELECT COUNT(*) n FROM password_resets").n, 1);
  const del = await a.call("DELETE", "/api/me", { cookie: alice.cookie });
  assert.equal(del.status, 200);
  assert.equal(row(a, "SELECT COUNT(*) n FROM password_credentials").n, 0);
  assert.equal(row(a, "SELECT COUNT(*) n FROM password_resets").n, 0);
  assert.equal((await login(a, "alice", PW)).status, 401);
  const again = await reg(a);
  assert.equal(again.status, 200);
  const me = await a.call("GET", "/api/me", { cookie: again.cookie });
  assert.notEqual(me.json.id, id);
});

// ── 首次設定與管理員 ──
test("S1 無管理員且有 SETUP_CODE：/auth/methods 的 setup_needed 為真，正確設定碼建立 role 為 admin 的帳號並可進 /api/admin/", async () => {
  const a = await mk();
  assert.equal((await a.call("GET", "/auth/methods", { origin: null })).json.setup_needed, true);
  const { r, cookie } = await setupAdmin(a);
  assert.equal(r.status, 200);
  assert.equal(row(a, "SELECT role FROM users WHERE provider_sub = 'root'").role, "admin");
  const me = await a.call("GET", "/api/me", { cookie });
  assert.equal(me.json.is_admin, true);
  assert.equal(me.json.admin_url, "/admcenter/");
  assert.equal((await a.call("GET", "/api/admin/auth/settings", { cookie })).status, 200);
  assert.equal((await a.call("GET", "/auth/methods", { origin: null })).json.setup_needed, false);
  assert.equal(row(a, "SELECT COUNT(*) n FROM audit_log WHERE action = 'setup.admin'").n, 1);
});

test("S2 設定碼錯誤回 403；同一 IP 每小時第 6 次回 429；SETUP_CODE 少於 16 字元時端點回 404", async () => {
  const a = await mk();
  const o = { ip: "192.0.2.20" };
  for (let i = 0; i < 5; i++) {
    const r = await post(a, "/auth/setup", { ...SETUP, setup_code: "wrong-setup-code-0001" }, o);
    assert.equal(r.status, 403);
    assert.equal(r.json.error, "設定碼錯誤");
  }
  assert.equal((await post(a, "/auth/setup", SETUP, o)).status, 429, "第 6 次連正確的碼也被擋");
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
  const short = await mk({ SETUP_CODE: "only-15-chars-x" });
  assert.equal((await post(short, "/auth/setup", { ...SETUP, setup_code: "only-15-chars-x" })).status, 404);
  assert.equal((await short.call("GET", "/auth/methods", { origin: null })).json.setup_needed, false);
  const none = await mk({ SETUP_CODE: undefined });
  assert.equal((await post(none, "/auth/setup", SETUP)).status, 404);
});

test("S3 設定完成後 setup_done 為 1，再呼叫回 404；把管理員降級為 member 後仍回 404", async () => {
  const a = await mk();
  await setupAdmin(a);
  assert.equal(row(a, "SELECT setup_done FROM auth_settings").setup_done, 1);
  assert.equal((await post(a, "/auth/setup", { ...SETUP, username: "root2" })).status, 404);
  a.db.raw.prepare("UPDATE users SET role = 'member'").run();
  assert.equal((await post(a, "/auth/setup", { ...SETUP, username: "root2" })).status, 404);
  assert.equal((await a.call("GET", "/auth/methods", { origin: null })).json.setup_needed, false);
  // 欄位錯誤不會把流程關掉
  const b = await mk();
  assert.equal((await setupAdmin(b, { password: "short" })).r.status, 400);
  assert.equal(row(b, "SELECT setup_done FROM auth_settings").setup_done, 0);
  assert.equal((await setupAdmin(b)).r.status, 200);
});

test("S4 /auth/setup 缺 Origin 回 403", async () => {
  const a = await mk();
  const r = await post(a, "/auth/setup", SETUP, { origin: null });
  assert.equal(r.status, 403);
  assert.equal(row(a, "SELECT COUNT(*) n FROM users").n, 0);
});

test("A1 role 為 admin 的帳密使用者可呼叫 /api/admin/*；member 回 403；所有管理動作寫入 audit_log", async () => {
  const a = await mk();
  const { cookie: root } = await setupAdmin(a);
  const alice = await reg(a);
  assert.equal((await a.call("GET", "/api/admin/auth/settings", { cookie: alice.cookie })).status, 403);
  assert.equal((await a.call("GET", "/api/admin/users", { cookie: alice.cookie })).status, 403);
  assert.equal((await a.call("GET", "/api/admin/submissions", { cookie: root })).status, 200);
  const created = await a.call("POST", "/api/admin/users", { cookie: root, body: { username: "carol", password: "carol-password-1", display_name: "卡蘿" } });
  assert.equal(created.status, 201);
  assert.equal((await a.call("POST", "/api/admin/users", { cookie: root, body: { username: "carol", password: "carol-password-1" } })).status, 409);
  assert.equal((await a.call("POST", "/api/admin/users", { cookie: root, body: { username: "dave", password: "short" } })).status, 400);
  assert.equal((await login(a, "carol", "carol-password-1")).status, 200);
  const id = created.json.id;
  assert.equal((await a.call("POST", `/api/admin/users/${id}/role`, { cookie: root, body: { role: "admin" } })).status, 200);
  assert.equal((await a.call("POST", `/api/admin/users/${id}/reset-code`, { cookie: root })).status, 200);
  assert.equal((await a.call("PUT", "/api/admin/auth/settings", { cookie: root, body: { methods: ["password", "line"], registration: "open" } })).status, 200);
  const actions = rows(a, "SELECT DISTINCT action FROM audit_log").map((r) => r.action);
  for (const want of ["setup.admin", "account.register", "account.create", "account.role", "password.reset_code", "auth.settings"]) assert.ok(actions.includes(want), want);
  const list = await a.call("GET", "/api/admin/users?q=ca", { cookie: root });
  assert.deepEqual(list.json.users.map((u) => u.username), ["carol"]);
  assert.equal(list.json.users[0].role, "admin");
  assert.deepEqual(Object.keys(list.json.users[0]).sort(), ["created_at", "display_name", "id", "locked_until", "role", "username"]);
  const all = await a.call("GET", "/api/admin/users", { cookie: root });
  assert.deepEqual(all.json.users.map((u) => u.username), ["alice", "carol", "root"]);
  assert.equal((await a.call("GET", `/api/admin/users?q=${"x".repeat(33)}`, { cookie: root })).status, 400);
});

test("A2 PUT /api/admin/auth/settings 關閉 google 後 /auth/google/start 回 404，/auth/methods 不列 google", async () => {
  const a = await mk();
  const { cookie } = await setupAdmin(a);
  assert.equal((await a.start("google")).status, 302);
  const put = await a.call("PUT", "/api/admin/auth/settings", { cookie, body: { methods: ["password", "line"], registration: "turnstile" } });
  assert.equal(put.status, 200);
  const g = await a.call("GET", "/auth/google/start", { origin: null });
  assert.equal(g.status, 404);
  assert.equal(g.json.error, "此登入方式未開放");
  assert.equal((await a.start("line")).status, 302);
  assert.deepEqual((await a.call("GET", "/auth/methods", { origin: null })).json.methods, ["password", "line"]);
  const get = await a.call("GET", "/api/admin/auth/settings", { cookie });
  assert.deepEqual(get.json.methods, ["password", "line"]);
  assert.deepEqual(get.json.available, ["password", "line", "google"]);
});

test("A3 不能改自己的角色、不能關閉你目前使用的登入方式、不能關閉全部方式；管理員可降級其他管理員", async () => {
  const a = await mk();
  const { cookie } = await setupAdmin(a);
  const rootId = row(a, "SELECT id FROM users WHERE provider_sub = 'root'").id;
  const put = (body) => a.call("PUT", "/api/admin/auth/settings", { cookie, body });
  assert.equal((await put({ methods: [], registration: "open" })).status, 400);
  assert.equal((await put({ methods: ["facebook"], registration: "open" })).status, 400);
  assert.equal((await put({ methods: "password", registration: "open" })).status, 400);
  const own = await put({ methods: ["line", "google"], registration: "open" });
  assert.equal(own.status, 409);
  assert.equal(own.json.error, "不能關閉你目前使用的登入方式");
  const self = await a.call("POST", `/api/admin/users/${rootId}/role`, { cookie, body: { role: "member" } });
  assert.equal(self.status, 409);
  assert.equal(self.json.error, "不能變更自己的角色");
  assert.equal(row(a, "SELECT role FROM users WHERE id = ?", rootId).role, "admin");
  assert.equal((await a.call("POST", `/api/admin/users/${rootId}/role`, { cookie, body: { role: "owner" } })).status, 400);
  assert.equal((await a.call("POST", "/api/admin/users/nope/role", { cookie, body: { role: "admin" } })).status, 404);
  // LINE（此處以模擬登入代替）使用者也能被設為管理員，再由對方降級原管理員
  await a.loginAs("bob", "鮑伯");
  const bobId = row(a, "SELECT id FROM users WHERE provider_sub = 'bob'").id;
  assert.equal((await a.call("POST", `/api/admin/users/${bobId}/role`, { cookie, body: { role: "admin" } })).status, 200);
  const bobCookie = await a.loginAs("bob", "鮑伯");
  assert.equal((await a.call("GET", "/api/admin/auth/settings", { cookie: bobCookie })).status, 200);
  assert.equal((await a.call("POST", `/api/admin/users/${rootId}/role`, { cookie: bobCookie, body: { role: "member" } })).status, 200);
});

test("A4 選擇 turnstile 但未設金鑰時回 400；GET 設定回傳 available 與 turnstile_configured", async () => {
  const a = await mk({ TURNSTILE_SITE_KEY: undefined, TURNSTILE_SECRET_KEY: undefined });
  const { cookie } = await setupAdmin(a);
  const get = await a.call("GET", "/api/admin/auth/settings", { cookie });
  assert.equal(get.json.turnstile_configured, false);
  assert.deepEqual(get.json.available, ["password", "line", "google"]);
  assert.equal(get.json.registration, "turnstile");
  const bad = await a.call("PUT", "/api/admin/auth/settings", { cookie, body: { methods: ["password"], registration: "turnstile" } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /TURNSTILE_SECRET_KEY/);
  assert.equal((await a.call("PUT", "/api/admin/auth/settings", { cookie, body: { methods: ["password"], registration: "open" } })).status, 200);
  assert.equal((await a.call("PUT", "/api/admin/auth/settings", { cookie, body: { methods: ["password"], registration: "weird" } })).status, 400);
  const ok = await mk();
  const c2 = (await setupAdmin(ok)).cookie;
  assert.equal((await ok.call("GET", "/api/admin/auth/settings", { cookie: c2 })).json.turnstile_configured, true);
  // 只有環境不可用的方式也不能存
  const lineOff = await mk({ LINE_CHANNEL_SECRET: undefined, GOOGLE_CLIENT_ID: undefined });
  const c3 = (await setupAdmin(lineOff)).cookie;
  assert.deepEqual((await lineOff.call("GET", "/api/admin/auth/settings", { cookie: c3 })).json.available, ["password"]);
});

test("T2 Turnstile 失敗回應不含 error-codes 等上游細節", async () => {
  const a = await mk();
  a.s.turnstile.success = false;
  const r = await reg(a);
  const text = JSON.stringify(r.json);
  assert.equal(r.status, 400);
  assert.ok(!/error-codes|invalid-input|upstream-detail|hostname|test-secret/.test(text), text);
  a.s.turnstile = { success: false, status: 500 };
  const r2 = await reg(a);
  assert.ok(!/error-codes|invalid-input|upstream-detail|test-secret/.test(JSON.stringify(r2.json)));
});

test("既有行為不變：未設 AUTH_PASSWORD 時 LINE、Google 登入與管理員判定照舊", async () => {
  const a = await setupApp();
  assert.equal((await a.start("line")).status, 302);
  assert.equal((await a.start("google")).status, 302);
  const boss = await a.loginAs("boss", "老闆");
  assert.equal((await a.call("GET", "/api/me", { cookie: boss })).json.is_admin, true);
  assert.equal((await a.call("GET", "/api/admin/submissions", { cookie: boss })).status, 200);
  const m = await a.call("GET", "/auth/methods", { origin: null });
  assert.deepEqual(m.json.methods, ["line", "google"]);
});
