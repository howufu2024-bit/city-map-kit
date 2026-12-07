-- 名冊第 1 階段升級（設計見 doc/design-platform-20261125.md 第 4.4、4.5 節）。只用 ADD COLUMN，不重建表。
-- 名冊庫沒有 visit_settings 表，所以登記方式開關放在新的單列表 directory_settings。

-- 名冊設定（單列，id 固定為 1）。directory_review：0 為自動通過（預設），1 為手動審核
CREATE TABLE directory_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  directory_review INTEGER NOT NULL DEFAULT 0 CHECK (directory_review IN (0, 1))
);
INSERT INTO directory_settings (id, directory_review) VALUES (1, 0);

-- approved：1 為已核准（列入公開列表），0 為待審。既有的站預設 1，遷移前後列表行為不變
ALTER TABLE visit_directory ADD COLUMN approved INTEGER NOT NULL DEFAULT 1 CHECK (approved IN (0, 1));

-- kind：名片選填欄位的副本，供後台篩選。舊名片沒有 kind，維持 NULL
ALTER TABLE visit_directory ADD COLUMN kind TEXT;
UPDATE visit_directory SET kind = json_extract(card, '$.kind')
  WHERE json_valid(card) AND json_extract(card, '$.kind') IN ('travel-map', 'policy', 'community', 'portfolio', 'other');
