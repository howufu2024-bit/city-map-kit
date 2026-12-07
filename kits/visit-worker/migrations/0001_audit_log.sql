-- 串門子 Worker 包自己的遷移：操作紀錄表。
-- visit.js 在開關、加入、移除時會寫 audit_log（高雄站的這張表在 0001_init.sql，本包只需要這一張，不含使用者表）。
-- 檔名以 0001 開頭，確保先於 0004_visit.sql 套用。
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log (created_at);
