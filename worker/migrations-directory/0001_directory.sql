-- 串門子名冊專用資料庫（khmap-directory-db；設計見 doc/design-platform-20261125.md 第 4.6 節）。時間欄位一律為毫秒時間戳（INTEGER）。

-- 名冊：欄位、CHECK、索引與高雄站庫的 migrations/0004_visit.sql 完全相同，方便用 d1 export --table=visit_directory --no-schema 直接搬資料
--   status：active 為最近一次確認通過；inactive 為確認時讀不到或開關已關
--   confirmed_at：最近一次確認成功；checked_at：最近一次嘗試確認（成功或失敗），用來避免對讀不到的站反覆重讀
--   blocked、block_reason：名冊管理員封鎖
CREATE TABLE visit_directory (
  site_url TEXT PRIMARY KEY,
  card TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  registered_at INTEGER NOT NULL,
  checked_at INTEGER NOT NULL,
  confirmed_at INTEGER NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0 CHECK (blocked IN (0, 1)),
  block_reason TEXT
);
CREATE INDEX idx_visit_directory_listing ON visit_directory (status, blocked, confirmed_at);

-- 登記頻率限制計數（固定視窗；結構與 migrations/0001_init.sql 的 rate_limits 相同，由 src/db.js 的 rateLimit 使用）
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
