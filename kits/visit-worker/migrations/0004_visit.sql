-- 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/migrations/0004_visit.sql 複製。
-- 串門子（設計見 doc/design-chuanmenzi-20261116.md）。時間欄位一律為毫秒時間戳（INTEGER）。

-- 本站開關：單列（id 固定為 1）；沒有這一列視為關閉
CREATE TABLE visit_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  updated_at INTEGER NOT NULL
);

-- 本站加入的站：card 是加入當時的名片快照（JSON，已通過欄位驗證）
CREATE TABLE visit_joined (
  site_url TEXT PRIMARY KEY,
  card TEXT NOT NULL,
  joined_at INTEGER NOT NULL
);

-- 名冊（只有擔任名冊的站會寫入）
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
