// 工作階段：cookie 值是隨機 32 bytes（base64url），資料庫只存它的 SHA-256 雜湊。30 天到期，不做滑動延長（到期重新登入）。
import { first, run } from "./db.js";
import { randomToken, sha256Hex } from "./util.js";

// __Host- 前綴：瀏覽器強制 Secure、Path=/、不得帶 Domain（Chrome 與 Firefox 對 http://localhost 的 Secure cookie 也接受）
export const COOKIE_NAME = "__Host-khmap_sid";
export const SESSION_MS = 30 * 24 * 3600 * 1000;
const TOUCH_MS = 3600 * 1000; // last_seen 最多每小時更新一次，減少寫入

export const sessionCookie = (value, maxAgeSec) => `${COOKIE_NAME}=${value}; Max-Age=${maxAgeSec}; Path=/; HttpOnly; Secure; SameSite=Lax`;

export function readCookie(request, name = COOKIE_NAME) {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// 建立工作階段，回傳 Set-Cookie 字串
export async function createSession(db, userId, now) {
  const token = randomToken(32);
  await run(db, "DELETE FROM sessions WHERE expires_at < ?", now);
  await run(db, "INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)", await sha256Hex(token), userId, now, now + SESSION_MS, now);
  return sessionCookie(token, SESSION_MS / 1000);
}

// 取得目前登入的使用者；沒有 cookie、已過期或帳號已刪除回傳 null
export async function getSessionUser(db, request, now) {
  const token = readCookie(request);
  if (!token || token.length > 100) return null;
  const id = await sha256Hex(token);
  const row = await first(
    db,
    `SELECT s.expires_at, s.last_seen, u.id, u.provider, u.provider_sub, u.display_name, u.avatar_url, u.role
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.deleted_at IS NULL`,
    id,
  );
  if (!row) return null;
  if (row.expires_at <= now) {
    await run(db, "DELETE FROM sessions WHERE id = ?", id);
    return null;
  }
  if (now - row.last_seen > TOUCH_MS) await run(db, "UPDATE sessions SET last_seen = ? WHERE id = ?", now, id);
  return { id: row.id, provider: row.provider, provider_sub: row.provider_sub, display_name: row.display_name, avatar_url: row.avatar_url, role: row.role };
}

export async function destroySession(db, request) {
  const token = readCookie(request);
  if (token && token.length <= 100) await run(db, "DELETE FROM sessions WHERE id = ?", await sha256Hex(token));
}

// 刪除某使用者的全部工作階段（變更密碼、重設密碼時使用）
export const destroyUserSessions = (db, userId) => run(db, "DELETE FROM sessions WHERE user_id = ?", userId);

// 管理者：資料庫的 users.role 為 admin（後台可調整），或在 env.ADMIN_IDS 名單內（相容舊設定）。
// 名單格式 "line:Uxxxx,google:1234"，比對 provider:provider_sub
export const isAdmin = (user, env) =>
  user.role === "admin" || (env.ADMIN_IDS || "").split(",").map((s) => s.trim()).filter(Boolean).includes(`${user.provider}:${user.provider_sub}`);
