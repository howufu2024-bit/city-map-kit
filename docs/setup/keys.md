# 金鑰與帳號申請手冊

本檔說明每一種金鑰怎麼申請、放到哪裡、怎麼確認。對象是自己架站的站長。本機三型路徑（見 [SETUP.md](../SETUP.md)）完全不需要這裡的任何金鑰；只有要把站放上網路、開登入、開即時資料時才需要。

「功能狀態面板」（後台的開站清單分頁）與 `npm run doctor` 顯示的「缺鍵」，教學路徑就是本檔的錨點，例如 `docs/setup/keys.md#setup-code`。

本專案尚未用真實的 Cloudflare 與 GitHub 帳號走完下列流程（待站長親自驗收）。標示「假設」之處，是依官方文件與程式碼推得、尚未實測的內容；遇到差異請以平台畫面為準。

## 鐵則

1. 金鑰、密碼、權杖只存在平台的 secret 欄位（Cloudflare secret、GitHub Actions secret）或密碼管理器，不寫進程式、設定檔、聊天視窗、Issue、截圖。
2. 不要把任何金鑰貼給 AI 助理。AI 助理需要的只有「鍵名是否存在」，`npm run doctor` 只輸出鍵名與狀態，不輸出值。
3. 金鑰外流時，到原平台作廢重發，再用同樣的指令重新存一次。
4. `wrangler secret put` 執行後畫面出現提示，把值貼上（貼上時不會顯示字元，屬正常）再按 Enter，看到 Success 就完成。

## 總覽

| 鍵名 | 用途 | 需要的路徑 | 錨點 |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` | 讓 GitHub workflow 或本機工具建立資源與部署 | 雲端 | [cloudflare](#cloudflare) |
| `AUTH_PASSWORD` | 開啟帳號密碼登入 | 有登入 | [password](#password) |
| `SETUP_CODE` | 建立第一位管理員 | 有登入 | [setup-code](#setup-code) |
| `TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY` | 註冊時的人機驗證 | 有登入 | [turnstile](#turnstile) |
| `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET` | LINE 登入（選用） | 有登入 | [line](#line) |
| `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET` | Google 登入（選用） | 有登入 | [google](#google) |
| `CWA_API_KEY` | 中央氣象署天氣 | 旅遊包 | [cwa](#cwa) |
| `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET` | 捷運與輕軌即時資料 | 旅遊包 | [tdx](#tdx) |
| 資料庫與開關 | 串門子後台 | 串門子 | [visit](#visit) |
| `GITHUB_TOKEN`、`PUBLISH_TOKEN` | 後台核准後自動上架 | 有登入 | [publish](#publish) |

## 在哪裡放金鑰

城市站由 `node tools/setup/cloud.mjs plan --city cities/<代號> --site <含 api 網址的站台設定檔> --write-local` 產生資料代理的設定檔 `dist-city/<代號>/worker/wrangler.toml`。金鑰用 `wrangler secret put` 存進該 Worker，指令一律在專案根目錄執行，並指定 `--config`：

```
npx wrangler@4.153.0 secret put <鍵名> --config dist-city/<代號>/worker/wrangler.toml
```

這是會連到 Cloudflare 的指令，需要登入或 `CLOUDFLARE_API_TOKEN`，只有站長本人執行，AI 助理不得代跑。

存好後確認：

```
node tools/setup/doctor.mjs --city cities/<代號> --wrangler dist-city/<代號>/worker/wrangler.toml --env-names <剛存好的鍵名，逗號分隔>
```

`doctor` 只讀本機檔，看不到遠端 secret；所以用 `--env-names` 告訴它「這幾個鍵我已經存了」。權威的狀態以後台開站清單的功能狀態面板為準（Worker 直接讀自己的環境）。

<a id="cloudflare"></a>

## Cloudflare 帳號與 API Token（cloudflare）

1. 到 https://dash.cloudflare.com/sign-up 註冊。免費方案可用 Workers、KV、D1。
2. 取得 Account ID：登入儀表板，網址列 `dash.cloudflare.com/` 後面的 32 個英數字即是；或到「Workers 和 Pages」頁面的右側欄。Account ID 不是金鑰。
3. 建立 API Token：右上角頭像進入 My Profile，選 API Tokens，按 Create Token，選「Edit Cloudflare Workers」範本，Account Resources 選自己的帳號。
4. 建議的權限（假設，尚未以真實帳號驗證；缺權限時 wrangler 的錯誤訊息會指出缺哪一項，補上再試）：Workers Scripts: Edit、Workers KV Storage: Edit、D1: Edit、Account Settings: Read、User Details: Read。
5. 複製 Token（只顯示一次）。
6. 存到 GitHub：repo 的 Settings、Secrets and variables、Actions，New repository secret，建立 `CLOUDFLARE_API_TOKEN` 與 `CLOUDFLARE_ACCOUNT_ID`。本機路徑則把兩者設為終端機環境變數（只在該視窗有效）。

`preflight` 檢查：

```
node tools/setup/cloud.mjs preflight --city cities/<代號>
```

缺 Token 時輸出「缺少環境變數：CLOUDFLARE_API_TOKEN」並以 exit 1 結束；只想先檢查代號與保留名稱時加 `--dry-run`。兩種情況都不會印出任何值。

本機路徑可以不建 Token：先執行 `npx wrangler@4.153.0 login`（瀏覽器 OAuth 登入，由站長本人操作），之後 `preflight` 與 `apply` 加 `--wrangler-login`。加上後不檢查 `CLOUDFLARE_API_TOKEN`；`apply` 會先執行唯讀的 `npx wrangler@4.153.0 whoami`，未登入即停止並提示先執行 wrangler login。`SETUP_CODE` 仍必須設定，GitHub workflow 路徑仍需要 Token。

<a id="password"></a>

## 帳號密碼登入（password）

1. 資料代理的設定檔要有 `AUTH_PASSWORD = "1"`。`cloud.mjs` 產生的 `wrangler.toml` 已寫好，不用手動設。
2. 資料庫要套用遷移 `0006_password.sql`。`cloud.mjs apply` 的第 6 步會套用 `worker/migrations/` 全部遷移，包含它。
3. 站台設定 `site.config.json` 的 `api` 要填資料代理網址（見下一節）。`api` 空白時，登入、即時資料、串門子全部關閉，這是純靜態站的設計。
4. 登入方式與註冊模式（關閉、開放加人機驗證、開放）在後台「帳號與登入」分頁選擇；新站預設為「開放，加 Turnstile」，所以要先做 [turnstile](#turnstile)，否則註冊會回「註冊驗證尚未設定」。
5. 第一位管理員見 [setup-code](#setup-code)。

資料代理網址：Worker 部署後預設是 `https://<代號>-api.<你的 workers.dev 子網域>.workers.dev`。子網域在 Cloudflare 儀表板的「Workers 和 Pages」頁面可見（假設：`workers_dev = true` 時網址依此規則；尚未以真實帳號驗證）。第一次建立時還不知道子網域，可以先讓 `api` 與 `url` 留空做純靜態部署，取得網域後填入再重跑。

<a id="setup-code"></a>

## 第一位管理員設定碼（setup-code）

`SETUP_CODE` 是只用一次的密碼，用來在 `/admcenter/` 建立第一位管理員。

1. 產生至少 16 字元的亂數（建議 24 字元）。已安裝 Node 時：

   ```
   node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
   ```

   預期輸出一行 24 個字元。把它存進密碼管理器。不要貼到聊天、Issue 或設定檔。
2. 雲端路徑（GitHub workflow）：在 repo 的 Actions secrets 建立名為 `SETUP_CODE` 的 secret。workflow 不會產生、也不會顯示它；執行摘要只寫「SETUP_CODE：已設定（值不顯示）」。
3. 本機路徑：`wrangler secret put SETUP_CODE`（見上一節）。`cloud.mjs apply` 會在第 7 步以標準輸入傳入，值不出現在指令列。
4. 長度不足 16 字元時，`preflight` 只印「SETUP_CODE 長度不足 16 字元」，不印值，且帳密登入的首次設定流程不會開放。
5. 開啟 `https://<你的站>/admcenter/`，畫面顯示「建立管理員帳號」時，輸入設定碼與要用的帳號密碼。
6. 建立成功後設定碼即失效（資料庫記錄 `setup_done`）。後台開站清單與 `doctor` 會顯示「設定碼已失效，可刪除 secret」。建議刪除：

   ```
   npx wrangler@4.153.0 secret delete SETUP_CODE --config dist-city/<代號>/worker/wrangler.toml
   ```

   同時到 GitHub 刪除 `SETUP_CODE` secret。
7. 防暴力嘗試：同一個 IP 每小時最多 5 次，且至少 16 字元；這是既有設計，不用另外設定。

<a id="admin-recovery"></a>

### 管理員帳號遺失或被盜時（救援）

只用帳號密碼登入、又只有一位管理員時，密碼遺失或帳號被盜會鎖死後台。救援工具在站長本機重開首次設定流程：

1. 先確認 `dist-city/<代號>/worker/wrangler.toml` 存在；不存在時執行 `node tools/setup/cloud.mjs plan --city cities/<代號> --write-local`。
2. 預覽指令（只印出，不執行）：

   ```
   node tools/setup/recover-admin.mjs plan --city cities/<代號>
   ```

3. 產生新的設定碼（至少 16 字元，產生方式見本節第 1 點），放進環境變數後執行。已用 `npx wrangler@4.153.0 login` 登入時加 `--wrangler-login`，否則另設 `CLOUDFLARE_API_TOKEN`：

   ```
   CLOUD_APPLY=1 SETUP_CODE=<新設定碼> node tools/setup/recover-admin.mjs apply --apply --city cities/<代號> --wrangler-login
   ```

   Windows PowerShell 先用 `$env:CLOUD_APPLY = "1"` 與 `$env:SETUP_CODE = "<新設定碼>"` 設定環境變數，再執行 `node tools/setup/recover-admin.mjs apply --apply ...`。
4. 工具依序執行：列出現有管理員（只顯示顯示名稱與登入方式）；清除這些管理員的登入狀態、把他們降為一般成員、重開首次設定；以標準輸入設定新的 `SETUP_CODE`。新設定碼不出現在指令列、輸出或檔案。
5. 開啟 `https://<你的站>/admcenter/`，用新設定碼建立新管理員。建立後到後台「帳號管理」停用舊帳號，並刪除設定碼（指令見本節第 6 點）。

兩項預防建議：

- 至少建立兩位管理員，任一位遺失時由另一位在後台重設或停用。
- Cloudflare 與 GitHub 帳號開啟兩步驟驗證；救援工具靠的是 Cloudflare 帳號權限，這個帳號被盜等於整個站被盜。

有設定 LINE 或 Google 登入時，另有一條路：在 Worker 的環境變數設定 `ADMIN_IDS`，格式為 `<登入方式>:<該登入方式的使用者識別>`，多位以逗號分隔（例如 `line:Uxxxx,google:1234`），名單內的人就是管理員，不必動資料庫。登入方式的申請見 [LINE 登入](#line) 與 [Google 登入](#google) 兩節。

<a id="turnstile"></a>

## Turnstile 人機驗證（turnstile）

1. 到 Cloudflare 儀表板，左側選 Turnstile，按 Add widget。
2. Domain 填你的網站主機名稱（例如 `map.example.com`；用 workers.dev 就填該主機名稱），Widget Mode 選 Managed。
3. 建立後取得 Site Key（公開）與 Secret Key（保密）。
4. 兩者都存進資料代理：

   ```
   npx wrangler@4.153.0 secret put TURNSTILE_SITE_KEY --config dist-city/<代號>/worker/wrangler.toml
   npx wrangler@4.153.0 secret put TURNSTILE_SECRET_KEY --config dist-city/<代號>/worker/wrangler.toml
   ```

   Site Key 本身不是機密，存成 secret 只是為了和 Secret Key 用同一種做法；程式只讀取同名的環境值。
5. 不想用人機驗證時，到後台「帳號與登入」把註冊模式改成「關閉」或「開放」。

<a id="line"></a>

## LINE 登入（line，選用）

需要 LINE 帳號。流程（依 LINE Developers 官方文件）：

1. 到 https://developers.line.biz/console/ 登入，建立 Provider。
2. 在 Provider 底下建立 LINE Login channel，App types 只勾 Web app，Region 選 Taiwan。
3. 在 LINE Login 分頁設定 Callback URL：`https://<資料代理網址>/auth/line/callback`（資料代理網址見 [password](#password)）。
4. 不申請 email 權限（本專案不收 email）。
5. 記下 Basic settings 的 Channel ID 與 Channel secret，存進資料代理：

   ```
   npx wrangler@4.153.0 secret put LINE_CHANNEL_ID --config dist-city/<代號>/worker/wrangler.toml
   npx wrangler@4.153.0 secret put LINE_CHANNEL_SECRET --config dist-city/<代號>/worker/wrangler.toml
   ```

6. channel 剛建立時為 Developing，只有 channel 管理者能登入；要開放給所有人，把狀態改為 Published。

兩個鍵缺一個，狀態面板顯示「缺鍵」，登入按鈕不會出現。

<a id="google"></a>

## Google 登入（google，選用）

需要 Google 帳號。流程（依 Google Cloud 官方文件）：

1. 到 https://console.cloud.google.com/ 建立專案。
2. 進入 Google Auth Platform，設定應用程式名稱、使用者支援信箱，目標對象選外部。
3. 資料存取範圍只選 `openid` 與 `userinfo.profile`，不要選 email。
4. 建立用戶端：類型選網頁應用程式；已授權的 JavaScript 來源填你的網站網址；已授權的重新導向 URI 填 `https://<資料代理網址>/auth/google/callback`。
5. 取得用戶端 ID 與用戶端密鑰（密鑰只顯示一次），存進資料代理：

   ```
   npx wrangler@4.153.0 secret put GOOGLE_CLIENT_ID --config dist-city/<代號>/worker/wrangler.toml
   npx wrangler@4.153.0 secret put GOOGLE_CLIENT_SECRET --config dist-city/<代號>/worker/wrangler.toml
   ```

6. 在「目標對象」按發布應用程式；未發布時只有測試使用者能登入，其他人會看到「存取遭封鎖」。

<a id="cwa"></a>

## 中央氣象署天氣（cwa）

1. 到 https://opendata.cwa.gov.tw/ 註冊會員（免費），登入後取得授權碼。
2. 存進資料代理：

   ```
   npx wrangler@4.153.0 secret put CWA_API_KEY --config dist-city/<代號>/worker/wrangler.toml
   ```

3. 城市設定 `cities/<代號>/city.config.json` 的 `features.weather` 設為 `true` 才會啟用。新城市預設 `false`；天氣預報的行政區對照目前只做過基準城市，新城市開啟前請先在本機預覽確認（尚未對新城市驗證）。

<a id="tdx"></a>

## TDX 捷運與輕軌即時資料（tdx）

1. 到 https://tdx.transportdata.tw/ 註冊會員（免費），在會員中心取得 Client Id 與 Client Secret。
2. 存進資料代理：

   ```
   npx wrangler@4.153.0 secret put TDX_CLIENT_ID --config dist-city/<代號>/worker/wrangler.toml
   npx wrangler@4.153.0 secret put TDX_CLIENT_SECRET --config dist-city/<代號>/worker/wrangler.toml
   ```

3. 免費方案有每分鐘與每月呼叫上限，資料代理內建額度保護（見 `worker/README.md`）。
4. 只有有捷運或輕軌的城市需要；`features.transit` 設為 `true` 才會啟用。連江縣等沒有軌道運輸的城市保持 `false`。

<a id="visit"></a>

## 串門子（visit）

串門子是網站之間互相介紹的功能，協定為 `khmap-visit/1`。依你的站型選一種：

1. 只有靜態網站：見 [type1-visit.md](type1-visit.md) 的靜態包，不需要金鑰。
2. 要後台管理：用串門子 Worker 包，見 [type1-visit.md](type1-visit.md) 與 [kits/visit-worker/README.md](../../kits/visit-worker/README.md)。後台以 Cloudflare Access 保護，不使用本檔的金鑰。
3. 城市站內建串門子：站台設定 `modules` 含 `visit` 時，資料代理需要資料庫（`DB`）並套用遷移；後台「串門子」分頁開關後，到名冊登記頁登記。

<a id="publish"></a>

## 自動上架（publish）

後台核准投稿後，Worker 觸發 GitHub Actions 自動把景點寫回 repo。僅限基準站的上架流程；新城市站要使用前，需要先確認 `.github/workflows/publish-submissions.yml` 的內容符合自己的 repo（尚未對新城市驗證）。

需要的鍵：

| 鍵名 | 放哪裡 | 說明 |
|---|---|---|
| `PUBLISH_TOKEN` | 資料代理 secret 與 GitHub Actions secret，兩邊值相同 | 自己產生的共享密語：`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |
| `GITHUB_TOKEN` | 資料代理 secret | GitHub fine-grained personal access token：Repository access 只選自己的 repo，Repository permissions 只開 Actions 的 Read and write，到期日設一年內並記下更換日 |
| `GITHUB_REPO` | 資料代理設定檔 `[vars]` | 格式 `帳號/倉庫名`，不是金鑰 |

細節見 [worker/README.md](../../worker/README.md) 的「自動上架設定」。
