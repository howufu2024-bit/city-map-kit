-- 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/migrations/0005_visit_reconfirm.sql 複製。
-- 串門子第三階段：已加入的站順手重新確認（設計見 doc/design-chuanmenzi-20261116.md 第三節）。不修改 0004。
--   confirmed_at：最近一次確認成功（加入時即為確認）；checked_at：最近一次嘗試確認（成功或失敗），用來限制同一站至少間隔 1 小時才重試
--   active：1 為最近一次確認通過，會出現在 GET /api/visit/status 的 joined；0 為確認失敗（讀不到或對方關了開關），不回傳，之後確認成功自動恢復
ALTER TABLE visit_joined ADD COLUMN confirmed_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visit_joined ADD COLUMN checked_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visit_joined ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1));
-- 既有資料：以加入時間作為最近一次確認
UPDATE visit_joined SET confirmed_at = joined_at, checked_at = joined_at;
