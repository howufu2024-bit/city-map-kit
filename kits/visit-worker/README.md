# 串門子 Worker 包

讓網友自己部署一個「串門子」資料代理：被名冊收錄、被其他站加入、有後台管理開關與鄰居，並能用 `visit-widget.js` 在自己的網站顯示鄰居。協定為 `khmap-visit/1`。

## 一、適合誰，和靜態包的差別

適合：

- 有一個 Cloudflare 帳號，網域的 DNS 由 Cloudflare 管理。
- 想要後台管理（開關、瀏覽名冊、加入與移除鄰居），不想手動編輯 status 檔。
- 站型不限：旅遊地圖、政策網站、社群、作品集都可以（名片的 `KIND` 欄位區分）。

| 項目 | 靜態包（`kits/static/`） | Worker 包（本包） |
|---|---|---|
| 需要的主機 | 任何靜態主機 | Cloudflare Workers 與 D1 |
| 開關 | 手動改 `enabled` 後重新上傳 | 後台按鈕，打開時自動向名冊登記 |
| 加入與移除鄰居 | 手動編輯 status 檔 | 後台按鈕，加入時即時驗證對方 |
| 瀏覽名冊 | 到名冊登記頁以外的地方自己找 | 後台可搜尋、依類型篩選、分頁 |
| 重新確認鄰居 | 沒有 | 每次有人讀 status 時，順手重讀最多 1 個超過 24 小時沒確認的鄰居 |
| 後台保護 | 沒有後台 | Cloudflare Access（Worker 端另驗 JWT） |
| 費用與維運 | 無 | 使用 Cloudflare 免費額度即可（假設：個人站流量；實際以你的方案為準） |

兩種包的名片與 status 格式相同，可以隨時從靜態包換成 Worker 包，名冊上的登記不需要重做（網址不變的前提下）。

## 二、內容

```
kits/visit-worker/
  build.mjs           把高雄站的串門子程式與遷移複製進本包（見第七節）
  wrangler.toml       設定範本，全部是佔位字串
  migrations/         0001（本包自己）、0004、0005（複製自高雄站）
  src/index.js        進入點：路由、名片、CORS、Access 後台
  src/admin-page.js   後台頁
  src/vendor/         自動產生，請勿手改
  test/               node:test 測試
```

路由：

| 路徑 | 說明 |
|---|---|
| `GET /.well-known/khmap-card.json` | 名片，由 `wrangler.toml` 的 vars 產生 |
| `GET /api/visit/status` | 開關與已加入的站，帶 CORS（只允許 `ALLOW_ORIGIN` 內的來源） |
| `GET /admcenter` | 後台頁（需通過 Access） |
| `/api/admin/visit/*` | 後台 API：`state`、`settings`、`directory`、`joined`、`join`、`leave` |
| 其他 | 404 |

## 三、從零部署

以下指令都在 `kits/visit-worker/` 目錄執行。需要 Node.js 與 Cloudflare 帳號，並先執行 `npx wrangler login` 登入。

### 步驟 1：建立 D1 資料庫

```
npx wrangler d1 create khmap-visit-db
```

輸出會有一段 `database_id`。把它填進 `wrangler.toml` 的 `database_id`（取代 `REPLACE_WITH_D1_DATABASE_ID`）。本包不需要 KV。

### 步驟 2：填寫 wrangler.toml

必填：

- `routes` 的 `pattern`：資料代理的網域，例如 `visit-api.你的網域`。這個網域要在你的 Cloudflare 帳號底下，部署時 Cloudflare 會自動建立 DNS 紀錄。
- `SITE_URL`：你的網站網址，格式是 https 加網域，不可帶路徑、埠號或結尾斜線。名冊只接受這種網址。
- `SITE_NAME_ZH`：站名（中文）。
- `ALLOW_ORIGIN`：填與 `SITE_URL` 相同的網址，讓你網頁上的 `visit-widget.js` 能讀 status。不接受 `*`。
- `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`：步驟 4 取得後填入。

選填（把行首的 `#` 拿掉）：`SITE_NAME_EN`、`CITY_ZH`、`CITY_EN`、`LAT` 與 `LNG`（成對）、`COLOR`（`#rrggbb`）、`KIND`（`travel-map`、`policy`、`community`、`portfolio`、`other`）、`ITEM_COUNT` 與 `ITEM_LABEL_ZH`、`ITEM_LABEL_EN`（例如 42 與「個政策」）。

`SITE_URL` 或站名仍是 `REPLACE_` 開頭時，名片回 503，後台也不讓你打開開關。

### 步驟 3：套用遷移並第一次部署

```
npx wrangler d1 migrations apply khmap-visit-db --remote
npx wrangler deploy
```

`workers_dev = false` 與 `preview_urls = false` 已寫在範本裡：`*.workers.dev` 與預覽網址不經過你網域上的 Access 規則，所以兩者都關閉。

### 步驟 4：用 Cloudflare Access 保護後台

1. 進入 Cloudflare Zero Trust 控制台，Access 區的 Applications，新增 Self-hosted 應用程式。
2. Application domain 填你的資料代理網域，路徑分別設定三筆：`/admcenter`、`/admcenter/*`、`/api/admin/*`。
3. Policy 只允許你自己的信箱或身分提供者帳號。
4. 儲存後，在應用程式的設定頁複製 Application Audience (AUD) Tag，填入 `ACCESS_AUD`。
5. `ACCESS_TEAM_DOMAIN` 填你的團隊網域，格式 `<團隊名>.cloudflareaccess.com`，只填主機名稱，不含 `https://`。
6. 重新執行 `npx wrangler deploy`。

Worker 端另外驗證 Access 簽發的 JWT，不只依賴 Access 規則。兩個值任一個沒填，後台回 503；沒有 JWT 或驗證失敗，回 403。公開的名片與 status 不受影響。

### 步驟 5：檢查名片

瀏覽器開 `https://你的資料代理網域/.well-known/khmap-card.json`，應看到 JSON 名片。`https://你的資料代理網域/api/visit/status` 應回 `"enabled": false`。若名片是 503，錯誤訊息會指出哪個設定有問題。

### 步驟 6：打開串門子並登記

1. 開 `https://你的資料代理網域/admcenter`，用 Access 登入。
2. 確認「名片設定正常」，按「打開」。打開時後台會自動向名冊（預設 `https://directory.08009527.xyz`）送出登記。
3. 若頁面提示登記失敗，常見原因是名冊無法讀到你的名片或 status。先照步驟 5 自查，再到名冊登記頁 `https://directory.08009527.xyz/register` 貼上 `SITE_URL` 手動登記。名冊若設為手動審核，登記後要等名冊管理員核准才會公開。
4. 登記網址、名片的 `site_url`、status 的 `site_url` 三者必須是同一個網址。

### 步驟 7：加入鄰居

後台有三個區塊：

- 已加入的站：列出目前的鄰居與確認狀態，每筆可「移除」。
- 名冊列表：可搜尋站名、城市或網址，可依類型篩選，每頁 3 筆，每筆有「加入」。搜尋時後台會向名冊讀最多 20 頁，在本機篩選。
- 用網址加入：貼上對方網站網址，後台即時讀對方的名片與 status，對方的開關必須是打開的。

加入後，你的 `/api/visit/status` 立刻帶出該鄰居。鄰居被重新確認讀不到時，會暫時從 status 隱藏，確認恢復後自動回來。

### 步驟 8：在自己的網站顯示鄰居

把 `kits/widget/visit-widget.js` 放到網站上，加入：

```html
<div id="khmap-visit"></div>
<script src="visit-widget.js" data-api="https://你的資料代理網域" defer></script>
```

`data-api` 填你的資料代理網址，元件會自動接上 `/api/visit/status`。因為 `ALLOW_ORIGIN` 已設為你的網站網址，瀏覽器可以跨網域讀取。元件的完整說明見 `kits/widget/README.md`。

## 四、關閉與清除

- 後台按「關閉」：status 不再列出鄰居，名冊下次確認時把你標成停用。已加入的清單保留，重新打開後恢復。
- 想完全退出：關閉後刪除 Worker 與 D1，名冊在下次確認讀不到時會標成停用。

## 五、預設名冊

預設名冊網址 `https://directory.08009527.xyz` 寫在 `src/vendor/visit.js` 的 `DEFAULT_DIRECTORY`（複製自高雄站）。要改用其他名冊，在 `wrangler.toml` 設定 `VISIT_DIRECTORY`。本包自己寫的程式沒有寫死任何網址；`src/vendor/visit.js` 另有一個 `DEFAULT_SITE_URL`（高雄站網址），本包不沿用：`SITE_URL` 沒設或不合格時，status 的 `site_url` 回 null。

## 六、安全設計

- 讀對方名片、status 與名冊都經過同一套防護：只接受 https 與網域名稱（拒絕 IP、localhost、內網與保留網域）、10 秒逾時、最多 16 KB（名冊列表 64 KB）、不跟隨轉址、欄位逐一驗證。
- 後台寫入要求同站 `Origin` 與 `application/json`，防止跨站請求。
- 後台頁使用 CSP nonce，不載入任何外部資源，名冊與對方站台的文字一律用 `textContent` 顯示。
- 操作紀錄寫入 `audit_log`，操作者記為 Access 的 `sub` 識別碼，不記錄 email。
- 不交換任何使用者資料：只讀對方公開的名片與 status。

## 七、與高雄站程式的關係（維護者必讀）

`src/vendor/` 與 `migrations/0004`、`0005` 不是手寫的，是 `build.mjs` 從高雄站的 `worker/src/` 與 `worker/migrations/` 複製來的，每個檔案第一行註明「自動產生，請勿手改」，其後內容與原始檔逐位元組相同。這樣高雄站修了串門子的漏洞或改了協定，這裡重新建置就同步，不會漂移。

```
node kits/visit-worker/build.mjs            重新複製
node kits/visit-worker/build.mjs --check    只比對，不一致結束碼 1
node --test "kits/visit-worker/test/*.test.mjs"
```

測試包含 vendor 一致性：原始檔被改而本包沒重新建置時，測試會失敗。

複製清單：`visit.js`、`visit-shared.js`、`access-jwt.js`、`util.js`、`db.js`，另從 `transit.js` 只擷取 `HttpError` 類別（`util.js` 只用到它，`transit.js` 其餘內容是高雄站專用）。

本包自己的部分（轉接層）：

- `SITE_URL` 同時供應 `visit.js` 讀的 `SITE_ORIGIN` 與 `VISIT_SITE_URL`。
- 不使用高雄站的 `env.DIRECTORY`（service binding），一律以 HTTP 呼叫名冊。
- `visit.js` 的管理端函式只用到使用者的 `id`（寫操作紀錄），本包用 Access 的 `sub` 代入，所以不需要 `users` 表與 LINE 登入。操作紀錄表 `audit_log` 由本包的 `migrations/0001_audit_log.sql` 提供。
- 名冊列表的 kind 篩選與搜尋是本包的轉接層實作（`visit.js` 的列表只支援分頁）。
- 名片由 vars 組出，再用 `parseCard` 驗證。
