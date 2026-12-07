# 資料代理 Worker（雛形）

Cloudflare Workers（ES module 格式）。前端不直接呼叫 TDX 與中央氣象署：金鑰只存在 Worker 的 secrets，回應先轉成精簡 JSON 並存進 KV 快取。

目前狀態：程式與單元測試完成，尚未部署。沒有安裝 wrangler、沒有建立任何帳號，也沒有對 TDX 或氣象署發出真實請求。

## 端點

| 端點 | 上游 | 快取 | 回應 |
|---|---|---|---|
| `GET /api/transit?system=KRTC\|KLRT` | TDX 捷運即時到離站電子看板（LiveBoard） | KV 30 秒；token 快取到到期前 10 分鐘 | `systems`（各系統精簡看板）、`updated`、`trains`（空陣列）、`arrivals`（站號 → 下一班）、`usage`（`day`、`month`、`dayMax`、`monthMax`）、`budget`（僅額度用完時為 `exceeded`）、`cache`，格式對應 `web/js/transit-source.js` 的 LiveSource |
| `GET /api/transit/position?system=KLRT[&raw=1]` | TDX 高雄輕軌列車即時位置（LivePosition，須帶 Bearer token） | KV 30 秒（key `position:KLRT`，與 LiveBoard 分開；上游每 30 秒更新） | `updated`（上游取得時間，毫秒）、`usage`、`budget`（僅額度用完時為 `exceeded`）、`system`、`trains`（`trip`、`dir`、`lat`、`lon`、`speed`、`azimuth`、`gpsTime`、`updateTime`，缺漏為 null）、`dropped`（經緯度不是有限數字而丟棄的列數）、`upstream`（`status`、`rateLimit`：上游回應標頭中名稱含 ratelimit 或 retry-after 的原文）、`cache`；`raw=1` 回上游原始 JSON |
| `GET /api/weather?district=新興區` | 氣象署鄉鎮預報 F-D0047-065 與觀測 O-A0001-001 | KV 10 分鐘 | `state`（sunny、cloudy、overcast、rain、storm）、`temp`、`pop`、`desc`、`obs`、`updated`，格式對應 `web/js/weather-source.js` 的 CwaSource |

- 省略 `system` 是「只讀快取」模式（相容舊版前端，例如瀏覽器快取的舊 JS 或尚未重新整理的舊分頁，它們不帶 `system`、每 30 秒輪詢兩個系統）：兩個系統都只讀 KV 快取（過期的舊資料也回，標 `cache: "stale"`），不呼叫上游、不累加額度計數；任一系統沒有快取就回 503，舊前端視同失敗而退回班表。要讓快取未命中時呼叫上游，必須帶 `system`；新版前端一律帶 `system`，只在車站泡泡開著時才請求該站所屬系統。`district` 必須是高雄市 38 區之一。
- 上游失敗、KV 裡有過期資料時，回傳舊資料並標示 `cache: "stale"`。
- TDX 額度保護（`src/budget.js`，F40）：TDX 免費（基礎）會員每月約 4,500 次基礎服務呼叫（每分鐘 5 次），用到 105% 時當月所有 TDX 服務停用，80% 會寄提醒信。LiveBoard 與 LivePosition 共用同一組計數（取 token 不算），每次真的要呼叫上游前先累加；每日上限 `TDX_DAILY_MAX` 140、每月上限 `TDX_MONTHLY_MAX` 4,200（常數在 `budget.js` 頂端）。KV 快取命中不計數；計數存在 KV，鍵為 `tdx-usage:d:YYYY-MM-DD`（台北日）、`tdx-usage:m:YYYY-MM`（台北月）。超過上限不呼叫上游：有過期快取回舊資料並標 `cache: "stale"`、`budget: "exceeded"`，沒有回 503（「今日即時資料額度已用完」或「本月即時資料額度已用完」）。回應含 `usage`（`day`、`month`、`dayMax`、`monthMax`）供觀察。計數允許少量漏算，誤差來源：KV 是最終一致、讀改寫非原子；快取沒有 single-flight（快取過期瞬間的多個請求各自呼叫上游）；KV 同一個 key 每秒最多寫入 1 次，哈瑪星站同時請求 KRTC 與 KLRT 時第二次寫入可能被拒，此時照樣放行上游呼叫、該次不計數。
- KV 的 `expirationTtl` 最小 60 秒，所以 30 秒的新鮮度記在值裡（`{ at, data }`），讀取時自行判斷。
- 天氣狀態判斷順序：觀測站天氣文字（含「雷」為雷雨、含「雨」為雨、陰、多雲、晴），沒有就用預報的天氣描述代碼。代碼分組（1–3 晴、4–6 多雲、7 陰、雷雨類、其餘降水為雨、24–28 有霧視為陰）是依官方代碼表文字歸納的，官方沒有提供這種分組。

## 站長需要申請的項目

1. TDX 運輸資料流通服務會員（免費）：https://tdx.transportdata.tw/
   - 登入後在會員中心取得 API 金鑰，會拿到 Client Id 與 Client Secret。
   - 基礎方案（免費）每把金鑰每分鐘 5 次。本 Worker 每 30 秒最多呼叫 KRTC、KLRT 各一次（每分鐘最多 4 次），加上每天約 1 次取 token。
   - 方案與頻率：https://tdx.transportdata.tw/webapi/pricing/
   - 使用原則（要求建立中繼或快取、token 快取）：https://tdx.transportdata.tw/webapi/pricing/explanation/
2. 中央氣象署氣象資料開放平臺會員（免費）：https://opendata.cwa.gov.tw/
   - 註冊並登入後點「取得授權碼」，格式類似 `CWA-XXXXXXXX-…`。
3. Cloudflare 帳號（免費方案可用 Workers 與 KV）：https://dash.cloudflare.com/sign-up

## 設定與部署指令（申請完成後在 `worker/` 目錄執行）

```bash
npm install --save-dev wrangler          # 安裝 Cloudflare 官方 CLI
npx wrangler login                        # 瀏覽器登入 Cloudflare
npx wrangler kv namespace create CACHE    # 建立 KV，把輸出的 id 填進 wrangler.toml
cp wrangler.toml.example wrangler.toml    # 修改 KV id 與 ALLOW_ORIGIN
npx wrangler secret put TDX_CLIENT_ID     # 貼上 TDX Client Id
npx wrangler secret put TDX_CLIENT_SECRET # 貼上 TDX Client Secret
npx wrangler secret put CWA_API_KEY       # 貼上氣象署授權碼
npx wrangler deploy
```

部署後開啟前端的即時資料（`web/js/config.js`）：

- 列車：`TRAINS.live = true`，`TRAINS.liveUrl` 改成 Worker 網址加 `/api/transit`（同網域路由時保留 `/api/transit`）。
- 天氣：`WEATHER.cwa = true`，`WEATHER.url` 改成 Worker 網址加 `/api/weather`。
- 兩者失敗時前端自動退回班表推算與示範天氣。

## 測試

```bash
node --test worker/
```

- 測試在 `worker/test/`，用 Node 內建 `node:test`，以 mock fetch 與記憶體版 KV 驗證：TDX token 取得與快取、LiveBoard 轉換、30 秒快取命中與過期、TDX 每日與每月額度（計數、超限回舊資料或 503、跨日跨月重置）、氣象署預報與觀測解析、天氣代碼對應、10 分鐘快取與上游失敗回傳舊資料、參數錯誤與金鑰未設定的錯誤碼。
- `node --test worker/` 會依 `worker/package.json` 的 `main` 載入 `test/index.mjs`，再載入全部測試檔。Worker 本身的進入點是 `src/index.js`（`wrangler.toml` 的 `main`）。

## 輕軌列車位置（選用，尚未部署）

`GET /api/transit/position?system=KLRT` 供前端日後以真實座標取代班表推算。前端 `web/` 尚未使用本端點；呼叫上游時與 LiveBoard 共用額度計數。

- 只接受 `KLRT`（省略視為 KLRT），其他值回 400；上游 4xx、5xx 回 502（訊息只含上游狀態碼，不含 token）；金鑰未設定回 503。
- 回應範例（欄位名依 TDX Swagger 編寫，假設：待實測校正）：`{"source":"tdx","ttl":30,"cache":"miss","usage":{"day":1,"month":1,"dayMax":140,"monthMax":4200},"updated":1793678400000,"system":"KLRT","trains":[{"trip":"C1-0710-1","dir":0,"lat":22.6203,"lon":120.2871,"speed":32,"azimuth":145.5,"gpsTime":"2026-11-03T12:00:03+08:00","updateTime":"2026-11-03T12:00:05+08:00"}],"dropped":0,"upstream":{"status":200,"rateLimit":{"x-ratelimit-limit":"5"}}}`
- 上游回應若是物件，取其中的 `LivePositions` 陣列（假設）；兩者皆非則回 502。`raw=1` 不做任何解讀，原樣回傳上游 JSON，供取樣時看真實格式。
- 正規化與 `raw=1` 共用同一份 KV 快取，兩種請求在 30 秒內只打一次上游。額度標頭隨快取保存，命中時是取得當時的值。
- 金鑰沿用既有 `TDX_CLIENT_ID`、`TDX_CLIENT_SECRET`（secret），不需新設定。營運時段（約 06:30 至 22:30）才有列車資料。TDX 基礎方案每把金鑰每分鐘 5 次，本端點每 30 秒最多呼叫上游一次（每分鐘最多 2 次，每日計入 140 次的額度），與 LiveBoard 同時被呼叫時可能超過。

## 官方文件（2026-10-25 查證）

TDX：

- Token 端點、Client Credentials 流程、`authorization: Bearer` 標頭、token 效期 86400 秒：https://github.com/tdxmotc/SampleCode
- 軌道 v2 API 規格（Base URL `https://tdx.transportdata.tw/api/basic`、`/v2/Rail/Metro/LiveBoard/{RailSystem}`、`$format` 必填、RailSystem 含 KRTC 與 KLRT、LiveBoard 欄位）：https://tdx.transportdata.tw/webapi/File/Swagger/V3/268fc230-2e04-471b-a728-a726167c1cfc
- API 服務列表：https://tdx.transportdata.tw/api-service/swagger
- 方案、頻率與使用原則：https://tdx.transportdata.tw/webapi/pricing/ 、 https://tdx.transportdata.tw/webapi/pricing/explanation/

中央氣象署：

- 呼叫方式（`/api/v1/rest/datastore/{dataid}`、`Authorization` 可放 query 或 header、授權碼申請）：https://opendata.cwa.gov.tw/devManual/insrtuction
- 資料集與參數（F-D0047-065 高雄市未來 3 天鄉鎮預報、`LocationName`、`ElementName`；O-A0001-001 全測站逐時資料、`WeatherElement`、`GeoInfo`）：https://opendata.cwa.gov.tw/apidoc/v1
- 鄉鎮預報欄位說明（Locations、Location、WeatherElement、Time、ElementValue 的 `Weather`、`WeatherCode`、`ProbabilityOfPrecipitation`、`Temperature`）：https://opendata.cwa.gov.tw/opendatadoc/Forecast/F-D0047-001_093.pdf
- 觀測欄位說明（Station、GeoInfo、WeatherElement、`-99` 缺值）：https://opendata.cwa.gov.tw/opendatadoc/Observation/O-A0001-001.pdf
- 天氣描述代碼表：https://www.cwa.gov.tw/V8/assets/pdf/Weather_Icon.pdf

## 尚未確認（部署後以真實回應核對）

- 氣象署 JSON 最外層是否為 `records.Locations` 與 `records.Station`：官方文件只列 `Locations`、`Station` 以下的階層。解析程式同時接受有無 `records` 包裝與大小寫兩種寫法。
- TDX LiveBoard 中 KLRT 的 `LineID` 值：程式不依賴它，輕軌一律標為 `C` 線。
- TDX 每次呼叫扣抵的點數：官方定價表是圖片，沒有文字可查。

## 登入與使用者功能（P1 後端，尚未部署）

需要 D1 綁定 `DB`；沒有綁定時（目前正式環境）所有 `/auth/*` 與需登入的 `/api/*` 回 503「登入功能尚未啟用」，`/api/transit`、`/api/weather` 完全不受影響。

| 端點 | 說明 |
|---|---|
| `GET /auth/{line\|google}/start?return_to=` | 轉址到供應商授權頁（state、PKCE S256、nonce；scope 只有 `openid profile`，不收 email）。`return_to` 只接受 `ALLOW_ORIGIN` 名單內來源，否則用名單第一個 |
| `GET /auth/{line\|google}/callback` | 驗 state（10 分鐘、用過即刪）與 id_token，建立工作階段後轉址回 `return_to#login=ok`；失敗為 `#login=error&reason=denied\|state\|provider` |
| `GET /auth/mock/login?name=&sub=&return_to=` | 本機模擬登入，只在 `AUTH_MOCK=1` 且主機是 localhost 或 127.0.0.1 時可用，否則 404 |
| `POST /auth/logout`、`GET /api/me`、`DELETE /api/me` | 登出、個人資料（含 `is_admin`）、刪除帳號 |
| `POST /api/submissions`、`GET /api/submissions/mine`、`DELETE /api/submissions/:id` | 投稿（每人每日 5 筆；必填 name、address、category、source_url；category 為 `poi.js` 的 24 類，與 `web/js/config.js` 的 `CATEGORY_ZH` 鍵一致）；只能刪 pending |
| `GET /api/favorites`、`PUT`、`DELETE /api/favorites/:poiId` | 收藏（景點必須存在於主站 `/data/poi/poi-scene.json`，Worker 以 KV 快取 1 小時，主站來源為 `SITE_ORIGIN`） |
| `GET /api/stamps`、`POST /api/stamps/merge` | 集章（`{v:1, stamps:{區名:{t,q}}}`，同區取較早的 `t`；`t` 必須是 2020-01-01 到明天之間的整數毫秒，舊版本的 `t: 0` 前端合併前要先濾掉） |
| `GET /api/visits`、`POST /api/visits/merge` | 到場集章（`{v:1, visits:{景點 id:{t,s}}, routes:{路線 id:完成時間}}`，對應 `web/js/visits-core.js`；`t` 保留最早、`s`（breakfast、lunch、afternoon、dinner、night 或空字串）舊值為空時補上、路線完成時間保留最早；景點 id 必須存在於地圖，路線 id 格式 `^[a-z0-9-]{1,40}$`，`t` 為 2026-10-01 到明天之間的整數毫秒；單次最多 500 筆景點、50 筆路線，任一筆不合法整批回 400；遷移 `0003_visits.sql`） |
| `POST /api/trips`、`GET /api/trips/mine`、`PUT`、`DELETE /api/trips/:id`、`POST /api/trips/:id/publish-request`、`GET /api/trips/shared/:shareToken` | 使用者行程（1 至 12 站，每人最多 20 個）；修改內容會回到僅連結可見；分享端點不需登入，只回顯示名稱，不含擁有者 id；`rejected` 的行程分享連結 404 |
| `GET /api/admin/submissions?status=`、`POST /api/admin/submissions/:id/approve\|reject`、`GET /api/admin/trips?visibility=`、`POST /api/admin/trips/:id/approve\|reject` | 管理者（`ADMIN_IDS` 名單）；核准投稿改狀態並寫 `audit_log`；帶上架欄位時觸發自動上架（`onSubmissionApproved`，見「自動上架設定」） |

安全規則：POST、PUT、DELETE 必須帶 `Origin` 且在 `ALLOW_ORIGIN` 名單內（否則 403），POST、PUT 的 Content-Type 必須是 `application/json`（否則 415，沒有本文的請求也要帶 `{}`）；新端點的 CORS 只對名單內來源回明確來源與 `access-control-allow-credentials: true`；所有 SQL 用參數綁定；寫入每人每分鐘 60 次、OAuth start 每 IP 每 10 分鐘 30 次（計數存 `rate_limits` 表）。登入 CSRF 防護：start 另發 10 分鐘的 `khmap_oauth` cookie（HttpOnly、Secure、SameSite=Lax、Path=/auth/，值為 state），callback 必須 cookie 與 query 的 state 相同，每次 callback 都清除它。工作階段 cookie `__Host-khmap_sid`（`__Host-` 前綴強制 Secure、Path=/、無 Domain）：HttpOnly、Secure、SameSite=Lax、Path=/、30 天，資料庫只存 SHA-256 雜湊，不做滑動延長。刪除帳號：刪除工作階段、收藏、集章、到場集章、行程，使用者列改為匿名墓碑，投稿內容保留但無法連回本人。

環境變數與金鑰：`LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET`、`GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`（secret；缺少時該供應商的 start 回 503）、`ADMIN_IDS`（例如 `line:Uxxxx,google:1234`）、`SITE_ORIGIN`、`AUTH_MOCK`（只限本機）。目前程式沒有使用 `SESSION_SECRET`（工作階段 id 本身是隨機值，不需簽章）。

登入只在與資料代理同站的來源有效（網站網域與本機 `localhost`）：`*.workers.dev` 來源與自訂網域上的資料代理跨站，瀏覽器不會帶 cookie（SameSite=Lax），登入後 API 會回 401。因此 `ALLOW_ORIGIN` 即使列有 workers.dev 網址，登入功能也只能在網站網域使用。

### 本機開發（不連 Cloudflare 帳號）

```bash
cd worker
npx wrangler@4.153.0 d1 migrations apply DB --local --config ./wrangler.dev.toml
# 另開一個終端機提供景點資料（SITE_ORIGIN 指向它），例如在專案根目錄：
#   node tools/deploy/build_dist.mjs   （產生 dist/）
#   然後用任一靜態伺服器在 8941 埠提供 dist/
npx wrangler@4.153.0 dev --local --config ./wrangler.dev.toml --port 8787
# 模擬登入（瀏覽器開，或用 curl -D - 取 Set-Cookie）：
#   http://localhost:8787/auth/mock/login?sub=boss&name=Boss&return_to=http://localhost:8940/
```

`wrangler.dev.toml` 只供本機（D1 的 `database_id` 是假值 `local-only`，資料存在被 `.gitignore` 忽略的 `.wrangler/`）。正式 `wrangler.toml` 已含 D1 綁定（`DB`），`database_id` 要換成你自己建立的資料庫 id：建立 D1（`wrangler d1 create`）與套用遷移都會改動線上資源，執行前請先確認。

## 自動上架設定（P3，尚未啟用）

流程：管理者在審核後台（路徑見 `wrangler.toml` 的 `ADMIN_PATH`）核准投稿並補齊上架欄位 → Worker 呼叫 GitHub Actions 的 `workflow_dispatch`（`.github/workflows/publish-submissions.yml`，只有這一種觸發）→ Actions 向 Worker 取回待上架投稿（`GET /api/publish/pending`）→ `tools/poi/publish_pipeline.py` 逐筆加入資料並執行放置與全部檢查 → 建置、測試、`wrangler deploy` → 把資料變更 commit 並 push 回 master → `POST /api/publish/result` 回寫 `published`（含景點編號）或 `failed`（含失敗步驟與 Actions 執行網址）。任何一步失敗都不部署、不 push，後台會顯示原因，管理者修正欄位後按「重試上架」。實測資料流程約 9 分鐘（放置 170 秒、裝飾 230 秒、路網 130 秒），加上安裝與部署，約 10 至 12 分鐘出現在地圖上。

Worker 端點（`/api/publish/*` 不看 cookie 與 Origin，只認 `Authorization: Bearer <PUBLISH_TOKEN>`，常數時間比對；未設定 `PUBLISH_TOKEN` 回 503）：

| 端點 | 說明 |
|---|---|
| `GET /api/publish/pending` | 列出狀態為 `publishing` 的投稿與管理者補齊的上架欄位（不含使用者資料），最多 20 筆 |
| `POST /api/publish/result` | body：`{id, status: "published", poi_id: "kh-0468", run_url}` 或 `{id, status: "failed", error, run_url}`；只有 `publishing` 狀態的投稿可回寫（否則 409），`run_url` 必須是 `https://github.com/{owner}/{repo}/actions/runs/{id}` |
| `POST /api/admin/submissions/:id/approve` | body 可帶 `publish`（上架欄位，驗證見 `src/publish.js`）；`GITHUB_TOKEN`、`GITHUB_REPO` 都設定才會改為 `publishing` 並觸發 Actions，否則維持 `approved` 並回報「自動上架未設定」；觸發失敗改為 `failed` |
| `POST /api/admin/submissions/:id/retry` | 狀態為 `approved` 或 `failed` 時重新觸發上架；body 可帶 `publish` 修正欄位 |

資料庫：`migrations/0002_publish.sql` 在 `submissions` 加 `publish_data`、`publish_error`、`run_url`、`published_at`（不改 0001）。

### 站長要設定的項目

1. 套用遷移（D1 建立後；會依序套用所有尚未套用的遷移，含 `0003_visits.sql` 到場集章表）：`npx wrangler@4.153.0 d1 migrations apply DB --remote --config ./wrangler.toml`
2. 產生共享金鑰（只產生一次，同一個值要放進 Worker 與 GitHub 兩邊）：`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
3. Worker secrets（在 `worker/` 目錄，值由終端機提示輸入，不貼在對話）：

| 名稱 | 內容 | 最小權限 |
|---|---|---|
| `GITHUB_TOKEN` | GitHub fine-grained personal access token | Resource owner 選擇倉庫所屬帳號；Repository access 只選本倉庫；Repository permissions 只開 Actions: Read and write（Metadata: Read 為預設）；到期日設 1 年內並記下更換日期 |
| `GITHUB_REPO` | `<owner>/<repo>`（可用 `[vars]` 或 secret） | 不是金鑰，只是倉庫名稱；格式不符視為未設定 |
| `PUBLISH_TOKEN` | 上一步產生的共享金鑰 | 只能呼叫 `/api/publish/*` 兩個端點 |

```bash
npx wrangler@4.153.0 secret put GITHUB_TOKEN --name khmap-api
npx wrangler@4.153.0 secret put GITHUB_REPO --name khmap-api
npx wrangler@4.153.0 secret put PUBLISH_TOKEN --name khmap-api
```

選用：`GITHUB_REF`（要觸發的分支，預設 `master`）。

4. GitHub repository secrets（倉庫 Settings → Secrets and variables → Actions）：

| 名稱 | 內容 | 最小權限 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token | 建議用「Edit Cloudflare Workers」範本再縮小：帳號範圍的 Workers Scripts: Edit；你的網域區域範圍的 Workers Routes: Edit（部署自訂網域需要）；另加 Account Settings: Read、User Details: Read。假設：這組權限足夠 `wrangler deploy`，首次執行失敗時依錯誤訊息補權限。不需要 D1 權限（結果由 Worker API 回寫） |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 帳號 ID（儀表板右側） | 不是金鑰 |
| `PUBLISH_TOKEN` | 與 Worker 相同的共享金鑰 | 同上 |
| `KHMAP_API_BASE` | `https://<資料代理網域>` | 不是金鑰 |

5. 倉庫要求：workflow 檔必須在預設分支（master）才能被 `workflow_dispatch` 觸發；若 master 有分支保護，要允許 `github-actions[bot]` 直接 push（workflow 以 `contents: write` 推送資料變更）。

### 資料流程與欄位來源

`tools/poi/add_submissions.py` 不重跑 `merge_poi.py`（merge 會對全部景點連網地理編碼，且 `data/raw/` 不在版控內）。每筆新景點需要的欄位：

| 欄位 | 來源 |
|---|---|
| name、address、category、source_url | 投稿者填寫，管理者可修正 |
| name_en、name_src、summary、summary_en、highlights（2 至 3 項）、highlights_en、district、indoor、meal_slots 或 best_time、price_level（美食）、hours、tags、operating_evidence | 管理者在後台補齊（必填者見 `validatePublish`） |
| lat、lng | 管理者可填；留空則 Actions 用 `merge_poi.geocode`（Nominatim，經 curl，需連網）；兩者都必須落在所屬行政區內，市區本島各區另須在陸地上 |
| id、slug、kind、model、x、z、geocode、nearest_station、sources、confidence、featured | 程式產生（id 接在所有已用號碼與 RETIRED 之後；kind 與 model 由 category 決定；confidence 固定 medium） |
| poi-en.json 的 src_hash | 程式產生（`en_hash.compute_hashes`） |
| hours.json、poi-scene.json、decor.json、walknet.json | 程式重算（`parse_hours.py`、`place_poi.py`、`build_decor.py`、`build_walknet.py`） |

本機驗證：`.venv/Scripts/python -u -X utf8 tools/poi/publish_pipeline.py --input pending.json --result result.json --no-network`（`pending.json` 格式同 `GET /api/publish/pending`；`--no-network` 時投稿必須帶座標）。在 git worktree 中執行，結束後 `git worktree remove`。

## 串門子（第一階段後端，尚未部署）

各站管理員自願打開開關，透過中央名冊互相發現，加入是逐站選擇。任何網站只要遵守 `khmap-visit/1` 協定都可以加入（地圖類欄位選填）。

### 部署時要執行的指令（由站長在 `worker/` 目錄執行）

```
npx wrangler@4.153.0 d1 migrations apply DB --remote --config ./wrangler.toml   # 套用 0004_visit.sql（visit_settings、visit_joined、visit_directory）與 0005_visit_reconfirm.sql（visit_joined 加 confirmed_at、checked_at、active）
npx wrangler@4.153.0 deploy --config ./wrangler.toml
```

部署靜態網站（`node tools/deploy/build_dist.mjs` 後 `npx wrangler@4 deploy`（專案根目錄的 wrangler.jsonc，沿用既有部署方式））後，用下面指令確認名片有被服務：`curl -s https://<你的網站網域>/.well-known/khmap-card.json`。若回 404，改把名片路徑改成 `/khmap-card.json`（build_dist 的 visit_card.mjs 與 worker/src/visit.js 的 CARD_PATH 各一處）。

### 名片

建置時產生 `dist/.well-known/khmap-card.json`。wrangler 4.153.0 上傳靜態資產時只略過 `.assetsignore`、`_redirects`、`_headers`，以點開頭的目錄會上傳（讀原始碼確認，尚未實際部署驗證）。必填：protocol、site_url、api_url、name.zh；選填：name.en、city、lat 與 lng（成對）、color（#rrggbb）、poi_count。

### 端點

- `GET /api/visit/status`：公開，開關與已加入的站；開關關閉時 joined 為空。順手重新確認已加入的站：每次請求（沒命中 5 分鐘快取時）最多重讀 1 個超過 24 小時沒確認的已加入站（同一站兩次嘗試至少間隔 1 小時，沿用 verifySite 的所有安全限制，每次讀取逾時 4 秒）。重新確認用 ctx.waitUntil 在背景執行，本次回應不等待、用目前 active 的資料，結果在下一次 status 反映；整體期限 6 秒（沒有 ctx 時在回應前等待、期限 3 秒），超時就放棄、不改 active、checked_at 仍更新。讀不到或對方開關已關就標成停用（`active = 0`）、不再回傳，之後確認成功自動恢復並更新名片快照。地圖前端（`web/js/main.js` 的 `loadVisitIslands`）用這個端點畫串門子小島。
- `POST /api/visit/directory/register`、`GET /api/visit/directory/list`：舊名冊端點。名冊已搬到獨立 Worker `khmap-directory`（見下方「串門子名冊 Worker」一節），這兩個端點在 khmap-api 只剩轉送：有 service binding `DIRECTORY` 就原請求轉過去、原樣回傳，沒有 binding 回 503。登記與列表的規則（同一 IP 每小時 10 次、列表 KV 快取 5 分鐘、每頁 3 筆、順手重讀最多 3 個、7 天沒確認不列出）由名冊 Worker 執行。
- `POST /api/admin/visit/settings`、`GET /api/admin/visit/directory`、`POST /api/admin/visit/join`、`/leave`：管理者，需登入、在 ADMIN_IDS 名單內，寫入要帶白名單 Origin。後台名冊列表與登記都呼叫名冊 Worker（優先 service binding，否則 HTTP 打 `VISIT_DIRECTORY`），回應不再帶 `is_directory`。`POST /api/admin/visit/directory/block` 一律回 410：封鎖已移到名冊後台。

### 環境變數

- `VISIT_DIRECTORY`：名冊網址，預設為 `src/city.js` 內的名冊網址（由城市設定產生）。有 service binding `DIRECTORY` 時優先走 binding；基準站不再擔任名冊，即使這個值等於本站主機也一律用 HTTP 呼叫。
- `VISIT_SITE_URL`：本站網站網址，預設為 `src/city.js` 內的網站網址。`GET /api/visit/status` 的回應帶 `site_url` 作為所有權證明：名冊讀名片後，會檢查名片所寫資料代理的 status 回應 site_url 與名片的 site_url 同一個 origin，不同回 422，防止名片把 api_url 指到別人已打開的站、借用對方的開關。名片的 api_url 主機等於本次請求主機時，直接讀本機 D1，不對自己發 HTTP。其他站台架設時要設成自己的網站網址。
- `SITE_ORIGIN`（既有）：本站網址，登記時送給名冊；必須是 https 加網域名稱。

### 安全

讀外部名片只接受 https 與網域名稱（拒絕 IP、localhost、內網與保留網域如 .local、.internal、.test）、10 秒逾時、最多 16 KB、不跟轉址、欄位逐一驗證。不交換任何使用者資料。

## 串門子名冊 Worker（khmap-directory）

名冊獨立成一個 Worker、一個 D1，掛在獨立子網域（例如 `directory.<你的網域>`），基準站不再擔任名冊。設計見平台設計文件的中央名冊一節。

### 架構

- 程式：`src/directory-index.js`（進入點）、`src/visit-directory.js`（登記、列表、重新確認、封鎖、核准、登記方式）、`src/access-jwt.js`（Access JWT 驗證）、`src/directory-admin-page.js`（後台頁）、`src/directory-register-page.js`（公開登記頁）。與基準站共用 `src/visit-shared.js`（網址驗證、讀外部名片的安全限制、名片驗證）。設定檔 `wrangler.directory.toml`，遷移 `migrations-directory/0001_directory.sql`（`visit_directory` 與 `rate_limits`，欄位與索引和 `migrations/0004_visit.sql` 相同）與 `0002_review.sql`（第 1 階段升級：新表 `directory_settings`，單列、`directory_review` 0 自動通過或 1 手動審核，預設 0；`visit_directory` 加 `approved`，預設 1，既有的站視為已核准；加 `kind` 供篩選。只用 ADD COLUMN，不重建表）。
- 公開端點（路徑沿用舊版，既有的站只需換網域）：`POST /api/visit/directory/register`（同一 IP 每小時 10 次，用 `CF-Connecting-IP`）、`GET /api/visit/directory/list`（只列已核准的站；選填 `kind` 篩選，值只接受 `travel-map`、`policy`、`community`、`portfolio`、`other`，其他回 400；每站帶名片欄位，含選填的 `kind`、`item_count`、`item_label`）。CORS 由 `ALLOW_ORIGIN` 控制，登記要求 JSON 內容類型。
- 手動審核模式（`directory_review = 1`）下，驗證通過的新站寫入 `approved = 0`，回應 HTTP 狀態與自動模式相同，JSON 多 `pending: true` 與 `message`「已收到，等待名冊管理員審核」；驗證失敗的回應兩種模式相同。已核准的站重新登記仍為 1，待審站重新登記仍待審，已封鎖的站維持封鎖。切回自動不會自動核准待審站。列表每次順手重新確認的機制包含待審站。
- 名片選填欄位（協定不升版）：`kind`（上列五個值）、`item_count`（0 至 1,000,000 的整數）、`item_label`（格式同 `city`：`{ zh, en? }`，每個 40 字內）。不合格的選填欄位視為沒填並忽略，不讓整張名片驗證失敗；既有 `poi_count` 保持相容。基準站名片由 `tools/deploy/visit_card.mjs` 產生，已加 `"kind": "travel-map"`。
- 公開登記頁：`GET /register` 與 `GET /`（同一個 HTML，帶 CSP nonce、不載入外部資源，不在 Access 保護範圍內）。說明登記前要先放好名片與 status，輸入網址後送出到同站的 `POST /api/visit/directory/register`。
- 後台：`GET /admcenter`、`/admcenter/`（頁面，帶 `X-Robots-Tag: noindex, nofollow` 與 CSP nonce；含登記方式開關、待審核分頁、搜尋框、類型下拉）、`GET /api/admin/directory?page=1&q=&kind=&tab=pending`（全部，含已封鎖、待審與理由；`q` 為站名或網址子字串，上限 100 字，`%` 與 `_` 當一般字元；`kind` 不合法回 400；`tab=pending` 只列待審且未封鎖的站）、`POST /api/admin/directory/block`（`{ site_url, blocked, reason? }`，拒絕待審站也用這個，理由寫進 `block_reason`）、`POST /api/admin/directory/approve`（`{ site_url }`，核准並清列表快取）、`GET` 與 `POST /api/admin/directory/settings`（`{ directory_review: 0 | 1 }`）。後台寫入要帶本站 Origin 與 JSON 內容類型（Access 以 cookie 登入，防跨站請求）。其他路徑 404。
- 名冊不讀本機站狀態：登記時一律用 HTTP 讀對方的名片與 `/api/visit/status`（沿用所有權檢查）。
- 封鎖、核准與登記方式切換都沒有寫稽核紀錄（名冊庫沒有 `audit_log` 表）。

### 部署順序（都在 `worker/` 目錄；每個指令都會改動或讀取線上資源，執行前請先確認）

1. 建立 D1：`npx wrangler@4.153.0 d1 create khmap-directory-db`，把輸出的 `database_id` 填進 `wrangler.directory.toml`。
2. 建立 KV：`npx wrangler@4.153.0 kv namespace create CACHE --config ./wrangler.directory.toml`，把輸出的 `id` 填進同一個檔。
3. 填 `ACCESS_TEAM_DOMAIN`（例如 `<團隊名>.cloudflareaccess.com`）與 `ACCESS_AUD`（見下一節）。兩者沒填或仍是 `REPLACE_` 佔位字串時，後台一律回 503，公開端點不受影響。
4. 套用遷移：`npx wrangler@4.153.0 d1 migrations apply khmap-directory-db --remote --config ./wrangler.directory.toml`。已上線的名冊庫只會套用新的 `0002_review.sql`（wrangler 依 `d1_migrations` 表跳過已套用的 0001）。第 1 階段升級（0002 與新版 Worker）的順序：先套用 0002，再部署新版名冊 Worker；反過來會因為缺 `approved` 欄位與 `directory_settings` 表而登記與列表失敗。這份文件只記錄指令，尚未執行。
5. 部署名冊 Worker：`npx wrangler@4.153.0 deploy --config ./wrangler.directory.toml`（綁定 custom domain 時 Cloudflare 自動建立 DNS 紀錄，請先確認）。
6. 最後部署 khmap-api：`npx wrangler@4.153.0 deploy --config ./wrangler.toml`。它的 `[[services]] binding = "DIRECTORY"` 指向 `khmap-directory`，名冊 Worker 不存在時部署會失敗，所以一定在第 5 步之後。

### Access 設定要點

- 在 Cloudflare Zero Trust 建一個 Access 應用程式，保護 `directory.<你的網域>` 的 `/admcenter`、`/admcenter/*`、`/api/admin/*`（路徑萬用字元 `/admcenter/*` 不含 `/admcenter` 本身，兩條都要設）。公開的登記頁（`/`、`/register`）、登記與列表不在保護範圍內。
- 允許規則只放站長本人的 email，登入方式用內建的 email 一次性驗證碼。
- Worker 端另外驗證，不信任前面的 Access：`Cf-Access-Jwt-Assertion` 以 `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs` 的公鑰（依 `kid`）驗 RS256 簽章，再比對 `iss`、`aud`（含 `ACCESS_AUD`）、`exp`、`nbf`（允許 60 秒誤差）。公鑰在記憶體快取 1 小時，`kid` 找不到時重抓一次（兩次重抓至少間隔 30 秒）。任何失敗一律 403，不說明原因；設定缺漏回 503。公鑰只讀 certs 回應的 `keys`（JWK），不解析 `public_certs` 的 X.509。
- `workers_dev = false` 與 `preview_urls = false` 必須保留：`*.workers.dev` 與預覽網址不經過子網域上的 Access 規則。
