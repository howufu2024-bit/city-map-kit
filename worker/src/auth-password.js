// 帳號密碼登入的 /auth/ 端點（第 3 階段，設計見 doc/plan-phase3-password-login-20261127.md 4.1）。
//   GET  /auth/methods             前端決定登入按鈕、註冊與 Turnstile site key、是否顯示首次設定
//   POST /auth/password/login      帳號密碼登入（每帳號 5 次失敗鎖 15 分鐘、每 IP 每小時 30 次）
//   POST /auth/password/register   註冊（依 registration 設定：closed／turnstile／open）
//   POST /auth/password/reset      用管理員產生的一次性重設碼設新密碼
//   POST /auth/setup               第一位管理員（SETUP_CODE，用過即永久關閉）
// /auth/ 不經過 index.js 的 Origin 檢查，所以每個 POST 端點自己呼叫 checkOrigin 與 requireJson。
// 帳密功能總開關 env.AUTH_PASSWORD === "1"，沒設時所有帳密端點回 404。
import { HttpError, checkOrigin, clean, clientIp, jsonNew, randomToken, readJson, requireJson, sha256Hex } from "./util.js";
import { audit, batch, first, peekLimit, rateLimit, run, stmt } from "./db.js";
import { createSession, destroySession, destroyUserSessions } from "./session.js";
import { dummyVerify, hashPassword, needsRehash, normalizeUsername, passwordError, secretEquals, targetIterations, verifyPassword } from "./password.js";
import { verifyTurnstile } from "./turnstile.js";
import { effectiveMethods, getSettings, passwordEnabled, setupOpen } from "./auth-settings.js";

export const LOGIN_FAIL_LIMIT = 5;
export const LOCK_MS = 15 * 60 * 1000;
const HOUR = 3600e3;
const LOCK_MSG = "嘗試次數過多，請 15 分鐘後再試";
const NOT_FOUND = "找不到這個端點";
const RESET_BAD = "重設碼無效或已過期，請向站長重新索取";
export const RESET_TTL_MS = 24 * HOUR;

const ok = (cookie) => jsonNew({ ok: true }, 200, cookie ? { "set-cookie": cookie } : {});

// 登入、註冊、重設、設定成功時：先刪請求帶來的舊工作階段，再建立全新的（防 session 固定）
export async function startSession(db, request, userId, now) {
  await destroySession(db, request);
  return createSession(db, userId, now);
}

async function jsonBody(request, env) {
  checkOrigin(request, env);
  requireJson(request);
  return readJson(request);
}

// 帳密能力未開回 404；開了但後台關閉 password 方式回 404「此登入方式未開放」
async function gate(env) {
  if (!passwordEnabled(env)) throw new HttpError(404, NOT_FOUND);
  if (!(await effectiveMethods(env)).includes("password")) throw new HttpError(404, "此登入方式未開放");
}

// 註冊、管理員建立帳號共用的欄位驗證（3.4）。回傳 { username, password, displayName }
export function validateNewAccount(b) {
  const username = normalizeUsername(b.username);
  if (!username) throw new HttpError(400, "帳號名稱須為 3 至 32 個英文字母、數字或 _ . -");
  const pwErr = passwordError(b.password, username);
  if (pwErr) throw new HttpError(400, pwErr);
  let displayName = username;
  if (b.display_name !== undefined && b.display_name !== null && b.display_name !== "") {
    displayName = clean(b.display_name, 60, 1);
    if (!displayName) throw new HttpError(400, "顯示名稱最多 60 字");
  }
  return { username, password: b.password, displayName };
}

// 建立帳密使用者與憑證（一個交易）。帳號名稱重複擲 409（訊息由呼叫端決定）
export async function createPasswordUser(env, d, { username, password, displayName, role = "member", actor = null, action, extra = [], conflictMsg }) {
  const db = env.DB;
  const now = d.now();
  const taken = await first(db, "SELECT 1 AS x FROM password_credentials WHERE username = ?", username);
  if (taken) throw new HttpError(409, conflictMsg);
  const h = await hashPassword(password, targetIterations(env, d));
  const id = crypto.randomUUID();
  try {
    await batch(db, [
      stmt(db, "INSERT INTO users (id, provider, provider_sub, display_name, avatar_url, created_at, role) VALUES (?, 'password', ?, ?, NULL, ?, ?)", id, username, displayName, now, role),
      stmt(db, "INSERT INTO password_credentials (user_id, username, hash, salt, algo, iterations, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, username, h.hash, h.salt, h.algo, h.iterations, now, now),
      audit(db, actor || id, action, id, { username }, now),
      ...extra,
    ]);
  } catch (err) {
    if (/UNIQUE/i.test(String(err && err.message))) throw new HttpError(409, conflictMsg);
    throw err;
  }
  return id;
}

async function methods(env) {
  const s = await getSettings(env.DB);
  const list = await effectiveMethods(env);
  const body = { methods: list, registration: s.registration, setup_needed: await setupOpen(env) };
  if (s.registration === "turnstile" && env.TURNSTILE_SITE_KEY) body.turnstile_site_key = String(env.TURNSTILE_SITE_KEY);
  return jsonNew(body);
}

async function login(request, env, d) {
  const b = await jsonBody(request, env);
  await gate(env);
  const db = env.DB;
  const now = d.now();
  await rateLimit(db, `pwip:${clientIp(request)}`, 30, HOUR, now, "嘗試次數過多，請稍後再試");
  const iterations = targetIterations(env, d);
  const username = normalizeUsername(b.username);
  const pw = typeof b.password === "string" && [...b.password].length <= 1000 ? b.password : null;
  const fail = async () => {
    await dummyVerify(pw ?? "", iterations);
    throw new HttpError(401, "帳號或密碼錯誤");
  };
  if (!username || pw === null) return fail();
  const row = await first(db, "SELECT c.* FROM password_credentials c JOIN users u ON u.id = c.user_id WHERE c.username = ? AND u.deleted_at IS NULL", username);
  // 鎖定檢查：帳號存在與不存在回同一個 429 與同一句訊息（不洩漏帳號是否存在）
  if (row ? row.locked_until > now : await peekLimit(db, `pwfail:${username}`, LOGIN_FAIL_LIMIT, LOCK_MS, now)) throw new HttpError(429, LOCK_MSG);
  const good = row ? await verifyPassword(pw, row) : (await dummyVerify(pw, iterations), false);
  if (!good) {
    if (row) {
      await run(
        db,
        `UPDATE password_credentials SET
           failed_count = CASE WHEN failed_count + 1 >= ? THEN 0 ELSE failed_count + 1 END,
           locked_until = CASE WHEN failed_count + 1 >= ? THEN ? ELSE locked_until END
         WHERE user_id = ?`,
        LOGIN_FAIL_LIMIT, LOGIN_FAIL_LIMIT, now + LOCK_MS, row.user_id,
      );
    } else {
      try {
        await rateLimit(db, `pwfail:${username}`, LOGIN_FAIL_LIMIT, LOCK_MS, now);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err; // 只吞掉超過上限的 429
      }
    }
    throw new HttpError(401, "帳號或密碼錯誤");
  }
  if (needsRehash(row, iterations)) {
    const h = await hashPassword(pw, iterations);
    await run(db, "UPDATE password_credentials SET hash = ?, salt = ?, algo = ?, iterations = ?, failed_count = 0, locked_until = 0, updated_at = ? WHERE user_id = ?", h.hash, h.salt, h.algo, h.iterations, now, row.user_id);
  } else {
    await run(db, "UPDATE password_credentials SET failed_count = 0, locked_until = 0 WHERE user_id = ?", row.user_id);
  }
  return ok(await startSession(db, request, row.user_id, now));
}

async function register(request, env, d) {
  const b = await jsonBody(request, env);
  await gate(env);
  const db = env.DB;
  const { registration } = await getSettings(db);
  if (registration === "closed") throw new HttpError(403, "本站目前不開放註冊，請洽站長建立帳號");
  await rateLimit(db, `reg:${clientIp(request)}`, 5, HOUR, d.now());
  const acct = validateNewAccount(b);
  // Turnstile 放在查重之前：沒通過人機驗證的請求無法探測帳號是否存在
  if (registration === "turnstile") {
    if (!env.TURNSTILE_SECRET_KEY) throw new HttpError(503, "註冊驗證尚未設定，請洽站長");
    await verifyTurnstile(env, d, b.turnstile_token, request);
  }
  const id = await createPasswordUser(env, d, { ...acct, action: "account.register", conflictMsg: "這個帳號名稱無法使用，請換一個" });
  return ok(await startSession(db, request, id, d.now()));
}

async function reset(request, env, d) {
  const b = await jsonBody(request, env);
  await gate(env);
  const db = env.DB;
  const now = d.now();
  await rateLimit(db, `pwreset:${clientIp(request)}`, 10, HOUR, now);
  const username = normalizeUsername(b.username);
  const pwErr = passwordError(b.new_password, username);
  if (pwErr && username) throw new HttpError(400, pwErr);
  if (!username || typeof b.code !== "string" || b.code.length < 1 || b.code.length > 200) throw new HttpError(400, RESET_BAD);
  // 先查再原子地領取：帳號不符或過期不消耗重設碼（碼有 120 位元隨機，沒有可被消耗利用的猜測空間）；
  // 通過檢查後用 DELETE ... RETURNING 領取，同一個碼只能成功一次（用過即刪，並發也只有一個請求拿得到）
  const codeHash = await sha256Hex(b.code);
  const found = await first(
    db,
    `SELECT r.user_id, r.expires_at FROM password_resets r
     JOIN password_credentials c ON c.user_id = r.user_id JOIN users u ON u.id = r.user_id
     WHERE r.code_hash = ? AND c.username = ? AND u.deleted_at IS NULL`,
    codeHash, username,
  );
  if (!found || found.expires_at <= now) throw new HttpError(400, RESET_BAD);
  const rec = await first(db, "DELETE FROM password_resets WHERE code_hash = ? RETURNING user_id", codeHash);
  if (!rec) throw new HttpError(400, RESET_BAD);
  const h = await hashPassword(b.new_password, targetIterations(env, d));
  await batch(db, [
    stmt(db, "UPDATE password_credentials SET hash = ?, salt = ?, algo = ?, iterations = ?, failed_count = 0, locked_until = 0, updated_at = ? WHERE user_id = ?", h.hash, h.salt, h.algo, h.iterations, now, rec.user_id),
    stmt(db, "DELETE FROM sessions WHERE user_id = ?", rec.user_id),
    stmt(db, "DELETE FROM password_resets WHERE user_id = ?", rec.user_id),
    audit(db, rec.user_id, "password.reset", rec.user_id, null, now),
  ]);
  return ok(await startSession(db, request, rec.user_id, now));
}

async function setup(request, env, d) {
  const b = await jsonBody(request, env);
  const db = env.DB;
  if (!(await setupOpen(env))) throw new HttpError(404, NOT_FOUND);
  await rateLimit(db, `setup:${clientIp(request)}`, 5, HOUR, d.now());
  if (typeof b.setup_code !== "string" || !(await secretEquals(b.setup_code, env.SETUP_CODE))) throw new HttpError(403, "設定碼錯誤");
  const acct = validateNewAccount(b);
  const id = await createPasswordUser(env, d, {
    ...acct,
    role: "admin",
    action: "setup.admin",
    conflictMsg: "這個帳號名稱已被使用",
    extra: [stmt(db, "UPDATE auth_settings SET setup_done = 1, updated_at = ? WHERE id = 1", d.now())],
  });
  return ok(await startSession(db, request, id, d.now()));
}

// 回傳 Response；不是帳密相關路徑回傳 null
export async function handlePasswordAuth(request, url, env, d) {
  const path = url.pathname;
  const post = request.method === "POST";
  if (path === "/auth/methods" && request.method === "GET") return methods(env);
  if (post && path === "/auth/password/login") return login(request, env, d);
  if (post && path === "/auth/password/register") return register(request, env, d);
  if (post && path === "/auth/password/reset") return reset(request, env, d);
  if (post && path === "/auth/setup") return setup(request, env, d);
  return null;
}

// 重設碼：20 個 base64url 字元（15 bytes 隨機值），24 小時有效；明文只回傳給管理員一次，資料庫只存 SHA-256
export const newResetCode = () => randomToken(15);
