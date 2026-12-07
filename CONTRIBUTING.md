# 參與貢獻

感謝你願意改進這個專案。請依下列方式參與。

1. 回報問題或提出建議：使用本 repo 的 Issues。附上你執行的指令、完整的錯誤輸出，以及作業系統與 Node 版本。
2. 提交修改前：先在本機跑 [`docs/setup/MAINTAINER.md`](docs/setup/MAINTAINER.md) 列出的回歸指令，全部通過再送出。
3. 不要提交任何金鑰或憑證：包含 `.dev.vars`、`.tgos.env`、API token、OAuth 密鑰與真實的 wrangler 資源 id。這些檔已列入 `.gitignore`，請確認 `git status` 沒有出現它們。
4. 新增或修改城市資料：必須標示資料來源，並符合 OpenStreetMap 的 ODbL 1.0 授權要求，詳見 [`DATA-LICENSE.md`](DATA-LICENSE.md)。不接受來源不明或授權不允許再散布的資料，例如未經授權的商家平台內容。
5. 程式授權：你提交的程式碼視為以 [`LICENSE`](LICENSE) 的 MIT 條款授權。

安全性問題請不要開公開 Issue，改依 [`SECURITY.md`](SECURITY.md) 的方式回報。
