-- 自動上架（P3）：管理者核准投稿時補齊的上架欄位，以及 GitHub Actions 回寫的結果。
-- publish_data：JSON 字串（欄位定義見 src/publish.js 的 validatePublish）；publish_error：失敗原因；run_url：Actions 執行網址；published_at：上架完成時間（毫秒）。
ALTER TABLE submissions ADD COLUMN publish_data TEXT;
ALTER TABLE submissions ADD COLUMN publish_error TEXT;
ALTER TABLE submissions ADD COLUMN run_url TEXT;
ALTER TABLE submissions ADD COLUMN published_at INTEGER;
