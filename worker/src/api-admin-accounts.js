// 管理員端點：帳號與登入設定（第 3 階段，設計見 doc/plan-phase3-password-login-20261127.md 4.4）。呼叫端已確認登入且為管理者。
//   GET  /api/admin/auth/settings                  登入方式、註冊方式、環境可用方式、Turnstile 是否設定
//   PUT  /api/admin/auth/settings                  { methods, registration }
//   GET  /api/admin/users?q=&page=                 帳密使用者（帳號名稱前綴搜尋，每頁 50）
//   POST /api/admin/users                          管理員建立帳號（註冊關閉時唯一途徑，不需 Turnstile）
//   POST /api/admin/users/:id/reset-code           產生一次性重設碼（24 小時有效，明文只回這一次）
//   POST /api/admin/users/:id/role                 { role: "admin" | "member" }，適用所有登入方式的使用者
import { HttpError, jsonNew, matchPath, readJson, sha256Hex } from "./util.js";
import { all, audit, batch, first, stmt } from "./db.js";
import { METHODS, REGISTRATIONS, availableMethods, getSettings, passwordEnabled } from "./auth-settings.js";
import { RESET_TTL_MS, createPasswordUser, newResetCode, validateNewAccount } from "./auth-password.js";

const PAGE_SIZE = 50;
const bad = (msg) => new HttpError(400, msg);
const turnstileConfigured = (env) => !!(env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY);
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => "\\" + c);

async function putSettings(c) {
  const { request, env, d, user } = c;
  const db = env.DB;
  const b = await readJson(request);
  if (!Array.isArray(b.methods) || b.methods.some((m) => typeof m !== "string")) throw bad("至少要開啟一種登入方式");
  if (b.methods.some((m) => !METHODS.includes(m))) throw bad("不支援的登入方式");
  const methods = METHODS.filter((m) => b.methods.includes(m));
  // 設定與環境可用的交集不能是空的，否則沒有人登得進來
  if (!methods.some((m) => availableMethods(env).includes(m))) throw bad("至少要開啟一種登入方式");
  if (typeof b.registration !== "string" || !REGISTRATIONS.includes(b.registration)) throw bad("不支援的註冊方式");
  if (b.registration === "turnstile" && !turnstileConfigured(env)) throw bad("選擇 Turnstile 前請先設定 TURNSTILE_SECRET_KEY 與 TURNSTILE_SITE_KEY");
  if (METHODS.includes(user.provider) && !methods.includes(user.provider)) throw new HttpError(409, "不能關閉你目前使用的登入方式");
  const now = d.now();
  await batch(db, [
    stmt(
      db,
      `INSERT INTO auth_settings (id, methods, registration, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET methods = excluded.methods, registration = excluded.registration, updated_at = excluded.updated_at`,
      JSON.stringify(methods), b.registration, now,
    ),
    audit(db, user.id, "auth.settings", null, { methods, registration: b.registration }, now),
  ]);
  return jsonNew({ methods, registration: b.registration });
}

async function listUsers(c) {
  const { url, env } = c;
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  if (q.length > 32) throw bad("搜尋字串最多 32 字");
  const page = Math.max(1, Math.min(1000, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1));
  const rows = await all(
    env.DB,
    `SELECT u.id, c.username, u.display_name, u.role, c.locked_until, u.created_at
     FROM password_credentials c JOIN users u ON u.id = c.user_id
     WHERE u.deleted_at IS NULL AND c.username LIKE ? ESCAPE '\\'
     ORDER BY c.username LIMIT ? OFFSET ?`,
    likeEscape(q) + "%", PAGE_SIZE, (page - 1) * PAGE_SIZE,
  );
  return jsonNew({ users: rows, page, page_size: PAGE_SIZE });
}

async function createUser(c) {
  const { request, env, d, user } = c;
  if (!passwordEnabled(env)) throw new HttpError(404, "找不到這個端點");
  const acct = validateNewAccount(await readJson(request));
  const id = await createPasswordUser(env, d, { ...acct, actor: user.id, action: "account.create", conflictMsg: "這個帳號名稱已被使用" });
  return jsonNew({ id, username: acct.username, display_name: acct.displayName, role: "member" }, 201);
}

async function resetCode(c, id) {
  const { env, d, user } = c;
  const db = env.DB;
  const target = await first(db, "SELECT u.id FROM password_credentials c JOIN users u ON u.id = c.user_id WHERE u.id = ? AND u.deleted_at IS NULL", id);
  if (!target) throw new HttpError(404, "找不到這個帳號");
  const now = d.now();
  const code = newResetCode();
  const expires = now + RESET_TTL_MS;
  await batch(db, [
    stmt(db, "DELETE FROM password_resets WHERE user_id = ?", id),
    stmt(db, "INSERT INTO password_resets (code_hash, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)", await sha256Hex(code), id, user.id, now, expires),
    audit(db, user.id, "password.reset_code", id, null, now),
  ]);
  return jsonNew({ code, expires_at: expires });
}

async function setRole(c, id) {
  const { request, env, d, user } = c;
  const db = env.DB;
  const b = await readJson(request);
  if (b.role !== "admin" && b.role !== "member") throw bad("角色只能是 admin 或 member");
  const target = await first(db, "SELECT id, role FROM users WHERE id = ? AND deleted_at IS NULL", id);
  if (!target) throw new HttpError(404, "找不到這個帳號");
  if (target.id === user.id) throw new HttpError(409, "不能變更自己的角色");
  if (b.role === "member" && target.role === "admin") {
    const others = await first(db, "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND deleted_at IS NULL AND id <> ?", id);
    const legacy = (env.ADMIN_IDS || "").split(",").some((s) => s.trim());
    if (others.n === 0 && !legacy) throw new HttpError(409, "不能移除最後一位管理員");
  }
  const now = d.now();
  await batch(db, [stmt(db, "UPDATE users SET role = ? WHERE id = ?", b.role, id), audit(db, user.id, "account.role", id, { role: b.role }, now)]);
  return jsonNew({ id, role: b.role });
}

// 回傳 Response；不是本檔負責的路徑回傳 null
export async function handleAccountsAdmin(c) {
  const { request, url, env } = c;
  const m = request.method;
  const path = url.pathname;
  let p;
  if (path === "/api/admin/auth/settings") {
    if (m === "GET") {
      const s = await getSettings(env.DB);
      return jsonNew({ methods: s.methods, registration: s.registration, available: availableMethods(env), turnstile_configured: turnstileConfigured(env) });
    }
    if (m === "PUT") return putSettings(c);
    return null;
  }
  if (path === "/api/admin/users") {
    if (m === "GET") return listUsers(c);
    if (m === "POST") return createUser(c);
    return null;
  }
  if (m === "POST" && (p = matchPath("/api/admin/users/:id/reset-code", path))) return resetCode(c, p.id);
  if (m === "POST" && (p = matchPath("/api/admin/users/:id/role", path))) return setRole(c, p.id);
  return null;
}
