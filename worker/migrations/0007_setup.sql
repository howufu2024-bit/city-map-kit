-- 第 6 階段步驟 9：開站清單的手動勾選項（設計見 doc/plan-phase6-setup-20261203.md 2.7 節）。
-- 只新增資料表，不改動任何既有資料表。套用正式 D1 前須先備份（wrangler d1 export），本階段只在本機套用。
-- item：site_identity、map_preview、legal 三項（由 Worker 端點限制）；done：0 或 1；updated_by：最後勾選的使用者 id。
CREATE TABLE setup_ack (
  item TEXT PRIMARY KEY,
  done INTEGER NOT NULL CHECK (done IN (0, 1)),
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
