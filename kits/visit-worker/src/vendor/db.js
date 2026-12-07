// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/db.js 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。
// D1 薄封裝：全部用參數綁定（bind），不拼接 SQL。測試用 node:sqlite 做的替身實作同一組介面（prepare、bind、first、all、run、batch）。
import { HttpError } from "./util.js";

// undefined 一律轉 null，避免綁定錯誤
const norm = (p) => p.map((v) => (v === undefined ? null : v));
export const first = (db, sql, ...p) => db.prepare(sql).bind(...norm(p)).first();
export const run = (db, sql, ...p) => db.prepare(sql).bind(...norm(p)).run();
export async function all(db, sql, ...p) {
  return (await db.prepare(sql).bind(...norm(p)).all()).results || [];
}
export const stmt = (db, sql, ...p) => db.prepare(sql).bind(...norm(p));
export const batch = (db, stmts) => db.batch(stmts);

// 固定視窗速率限制，計數放 D1：超過 limit 擲 429。key 要含主體（使用者 id 或 IP）
export async function rateLimit(db, key, limit, windowMs, now, message = "操作過於頻繁，請稍後再試") {
  const cut = now - windowMs;
  const row = await first(
    db,
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END
     RETURNING count`,
    key, now, cut, cut, now,
  );
  // 計數鍵含 IP：最長視窗為一天，順手清掉超過兩天的列（約每 20 次一次），不長期保存 IP
  if (Math.random() < 0.05) await run(db, "DELETE FROM rate_limits WHERE window_start < ?", now - 2 * 86400e3);
  if (row.count > limit) throw new HttpError(429, message);
}

// 只讀計數、不加 1：目前視窗內是否已達上限（帳號不存在時模擬鎖定、變更密碼的失敗計數用）
export async function peekLimit(db, key, limit, windowMs, now) {
  const row = await first(db, "SELECT count, window_start FROM rate_limits WHERE key = ?", key);
  return !!row && row.window_start > now - windowMs && row.count >= limit;
}

export const audit = (db, actor, action, target, detail, now) =>
  stmt(db, "INSERT INTO audit_log (actor_user_id, action, target, detail, created_at) VALUES (?, ?, ?, ?, ?)", actor, action, target, detail ? JSON.stringify(detail) : null, now);
