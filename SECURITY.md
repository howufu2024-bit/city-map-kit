# 安全性政策

## 回報漏洞

請不要在公開的 Issue、Discussion 或 Pull Request 中描述漏洞細節。

請使用 GitHub 的「Report a vulnerability」功能（本 repo 的 Security 分頁，Private vulnerability reporting）私下回報。回報時請附上：

1. 受影響的檔案或功能。
2. 重現步驟。
3. 你評估的影響範圍。

本專案不提供 email 作為回報管道。

## 使用者自架時的注意事項

1. 金鑰與 token 只能用 `wrangler secret put` 或 GitHub Actions secrets 設定，不要寫進 repo。
2. 後台管理者名單（`ADMIN_IDS`）只填你自己的帳號識別碼，並在後台前面加上 Cloudflare Access。
3. 部署前執行 `npm run doctor`，依輸出修正未填的設定。
