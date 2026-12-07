# 第一型：只要串門子

「串門子」是網站之間互相介紹的小功能：你的網站放一張名片，被名冊收錄後，其他站可以加入你，你也可以在自己的頁面顯示鄰居。協定名稱 `khmap-visit/1`。這一型不做地圖，只處理名片、狀態檔與鄰居元件。

兩種做法：

| 做法 | 選項（`npm run setup` 第一題） | 適合誰 | 需要帳號 |
|---|---|---|---|
| 靜態包 | 1. 只要串門子，有靜態網站 | 已有網站，放在 GitHub Pages 或 Netlify | 本機不需要；上線需要 GitHub 或 Netlify 帳號 |
| Worker 包 | 2. 只要串門子，要後台 | 要在後台管理鄰居 | 需要 Cloudflare 帳號 |

入口與共同準備見 [SETUP.md](../SETUP.md)。本專案尚未用真實帳號驗收雲端部分（待站長親自驗收）。

## 本機路徑：靜態包

全程不需要帳號、不連網（自查用本機檔）。

### 步驟 1：寫答案檔

建立答案檔 `answers-visit.json`。建議放在專案資料夾之外（例如專案上一層的 `../answers-visit.json`），否則它會成為 clone 裡的未追蹤檔；下面的指令都以 `../answers-visit.json` 為例，放別處就換成實際路徑。內容如下（網域 `my-portfolio.example.com` 是範例，之後換成你的真網址）：

```json
{
  "type": "visit-static",
  "site": {
    "name": { "zh": "我的作品集", "en": "My Portfolio" },
    "url": "https://my-portfolio.example.com",
    "kind": "portfolio",
    "color": "#4fb3d9",
    "city": { "zh": "台北", "en": "Taipei" }
  }
}
```

欄位說明：

| 欄位 | 必填 | 說明 |
|---|---|---|
| `site.name.zh` | 是 | 站名，1 至 40 字 |
| `site.name.en` | 否 | 英文站名 |
| `site.url` | 是 | 網站根網址，`https://` 開頭、不帶路徑與埠號。必須是真實可解析的公開網域：`.invalid`、`.test`、`.example`、`.local`、`localhost`、內網網域與 IP 位址都會被拒收（名冊同一份規則）。想先試跑又還沒有網域時，用 `.com` 之類的網域暫代，例如 `https://my-portfolio.example.com`，上線前再換 |
| `site.kind` | 否 | `travel-map`、`policy`、`community`、`portfolio`、`other` 之一，預設 `other` |
| `site.color` | 否 | 代表色 `#rrggbb`，預設 `#ff8fab` |
| `site.city` | 否 | 所在城市，中英文各一個字串 |

### 步驟 2：先 dry-run

```
npm run setup -- --answers ../answers-visit.json --out ../my-visit-site --dry-run
```

預期輸出（結束碼 0，沒有寫任何檔）：

```
（--dry-run：不寫任何檔、不啟動任何子行程）
將寫入的檔：
  ../my-visit-site/.nojekyll
  ../my-visit-site/.well-known/khmap-card.json
  ../my-visit-site/_headers
  ../my-visit-site/api/visit/status
將執行的本機指令：
  node kits/static/check.mjs --local ../my-visit-site
將執行的雲端指令（交由 cloud.mjs 或手冊處理，本工具不執行）：
  把 ../my-visit-site 的全部檔案（含 .well-known 資料夾）上傳到你的靜態主機，網址必須是 https://my-portfolio.example.com
  上傳後到名冊登記頁登記：https://directory.08009527.xyz/register
```

`--out` 指定輸出目錄（相對於專案根目錄）。`../my-visit-site` 的 `../` 表示專案資料夾的上一層，也就是專案之外，避免把站台檔混進專案；要放別處，改成任何你有寫入權限的路徑（絕對路徑也可以）。步驟 4 的 `ROOT=` 要填同一個路徑。

### 步驟 3：正式產生

```
npm run setup -- --answers ../answers-visit.json --out ../my-visit-site
```

預期輸出末段（結束碼 0）：

```
通過  名片可讀取：https://my-portfolio.example.com/.well-known/khmap-card.json（305 位元組，上限 16384）
…（共 11 行「通過」）
結果：全部通過
已完成：../my-visit-site
```

這一步已自動執行 `node kits/static/check.mjs --local ../my-visit-site`（名冊同一份驗證程式）。輸出目錄的內容：

```
.nojekyll
.well-known/khmap-card.json    名片
_headers                       Netlify 用，GitHub Pages 會忽略
api/visit/status               狀態檔（沒有副檔名，內容是 JSON）
```

用 `ls -a`（PowerShell 用 `Get-ChildItem -Force`）才看得到點開頭的檔案與資料夾。

失敗時：

| 訊息 | 處理 |
|---|---|
| `輸出目錄已存在且非空：…，請換一個目錄` | 換新的目錄名稱，或自行刪除舊目錄。自查失敗時輸出目錄已經寫入，重跑前一定要先刪除（或換目錄），否則會看到這則訊息 |
| `答案：site.url：必須是空字串或 https:// 開頭的網址` | 網址要 `https://` 開頭 |
| `答案：site.url：網址不合格：不接受本機、內網或保留網域` | 網址用了 `.invalid`、`localhost`、`.local` 等保留網域。這類錯誤在寫檔前就被擋下，不會留下輸出目錄，改答案檔後直接重跑 |
| `答案：site.url：網址不合格：只能是網站根網址…` | 網址帶了路徑、查詢、埠號，只留 `https://網域` |
| `答案：site.url：串門子站必須填 https:// 網址（名冊只接受 https 網域）` | 第一型網址不能留空 |
| 自查出現「不通過」 | 訊息會附原因（例如 `kind` 值不合格），改答案檔後換新目錄重跑 |

### 步驟 4：本機預覽

在另一個終端機視窗，先 `cd` 到專案根目錄（PowerShell 的環境變數寫法與背景啟動、停止，見 [SETUP.md](../SETUP.md) 第二節第 3 點）：

```
ROOT=../my-visit-site PORT=8971 node tools/dev-server.mjs
```

PowerShell：`$env:ROOT = "../my-visit-site"; $env:PORT = "8971"; node tools/dev-server.mjs`。

預期印出 `dev server: http://127.0.0.1:8971/web/  (root …)`。這行訊息固定印 `/web/`，但這一型沒有 `web/` 目錄，印出的網址點開會 404，可以忽略；這一型也沒有首頁，`/` 回 404 同樣屬正常。要看的是名片路徑 `/.well-known/khmap-card.json`。用另一個視窗確認：

```
curl -s http://127.0.0.1:8971/.well-known/khmap-card.json
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8971/api/visit/status
```

預期第一行輸出名片 JSON（含 `"protocol": "khmap-visit/1"`），第二行輸出 `200`。完成後在伺服器視窗按 Ctrl+C；放在背景啟動的，依 [SETUP.md](../SETUP.md) 第二節第 3 點的停止寫法結束（Windows 可用 `taskkill`）。

### 步驟 5：鄰居元件的本機示範（選做）

把鄰居卡片放進自己的頁面前，先看示範：

```
ROOT=kits/widget PORT=8974 node tools/dev-server.mjs
```

瀏覽器開 `http://127.0.0.1:8974/demo.html`，會看到讀取 `kits/widget/demo-status.json` 畫出的鄰居卡片。示範資料檔有 5 筆，畫面顯示 3 張卡片：另外 2 筆刻意放了不合格的網址（`javascript:` 與 `http://`），元件依規則過濾掉，不顯示也不報錯。沒有瀏覽器時，用 `curl` 確認示範頁與資料檔都存在：

```
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8974/demo.html
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8974/demo-status.json
```

預期兩行都輸出 `200`。用在自己的站：把 `kits/widget/visit-widget.js` 複製到網站，並加入：

```html
<div id="khmap-visit"></div>
<script src="visit-widget.js" data-status="https://你的站/api/visit/status" defer></script>
```

參數說明見 [kits/widget/README.md](../../kits/widget/README.md)。

### 不用 setup 的手動做法

複製 `kits/static/template/` 到新資料夾，手動編輯 `.well-known/khmap-card.json` 與 `api/visit/status` 的 `site_url`、`api_url`（靜態站兩者填同一個網址），再執行：

```
node kits/static/check.mjs --local <你的資料夾>
```

欄位完整說明與名冊的驗證規則見 [kits/static/README.md](../../kits/static/README.md)。

## 雲端路徑：靜態包

需要帳號（GitHub 或 Netlify）。本專案已在 GitHub Pages 使用者頁與 Cloudflare 靜態檔實測過串門子協定（見 [kits/static/README.md](../../kits/static/README.md) 第九節）；Netlify 全部項目尚待實測。

1. 取得符合名冊規則的網址：GitHub 使用者頁（倉庫名必須是 `<帳號>.github.io`）、自訂網域、或 Netlify 的 `https://<名稱>.netlify.app`。GitHub Pages 專案頁（`<帳號>.github.io/<倉庫名>`）不能用，名冊只讀網域根目錄。
2. 回到本機步驟 1，把答案檔的 `site.url` 改成這個真網址，換新目錄重新產生。
3. 把輸出目錄的全部檔案（含 `.well-known` 資料夾與 `.nojekyll`）放到網站根目錄並上傳；各平台點擊步驟見 [kits/static/README.md](../../kits/static/README.md) 第四、五節。
4. 上傳後，對線上網址自查（需要網路，網站必須已公開）：

   ```
   node kits/static/check.mjs https://你的站網址
   ```

   全部「通過」且結束碼 0，才進下一步。
5. 到名冊登記頁（上面 dry-run 輸出的網址）貼上網站根網址送出。登記是對外送出資料的動作，由站長本人操作；測試用或本機網址不要登記。
6. 加入別人：複製對方的名片 JSON 貼進自己 `api/visit/status` 的 `joined` 陣列並補上 `joined_at`（毫秒時間戳），重新上傳，詳見 [kits/static/README.md](../../kits/static/README.md) 第八節。

## 串門子 Worker 包

選項 2。需要 Cloudflare 帳號。本機沒有檔案要產生，只需要看指令清單：

```
node tools/setup/cloud.mjs plan --kit visit-worker
```

預期輸出（結束碼 0；說明文字走標準錯誤輸出）：

```
串門子 Worker 包：以下指令都在 kits/visit-worker/ 目錄執行（只印出，不執行；須先填好 wrangler.toml，見 kits/visit-worker/README.md 第三節）。
npx wrangler d1 create khmap-visit-db
npx wrangler d1 migrations apply khmap-visit-db --remote
npx wrangler deploy
```

這個指令只印出，從不執行。實際部署由站長自己照 [kits/visit-worker/README.md](../../kits/visit-worker/README.md) 第三節逐步做（建立資料庫、填 `wrangler.toml`、套用遷移、部署、用 Cloudflare Access 保護後台、檢查名片、登記）。`cloud.mjs apply` 不支援這個包。

也可以用答案檔走精靈（`"type": "visit-worker"`，只需要 `site.name`、`site.url`）：

```
npm run setup -- --answers ../answers-worker.json
```

預期輸出：

```
已完成：（無本機檔）
雲端步驟（本工具不執行）：
  node tools/setup/cloud.mjs plan --kit visit-worker    （只印出指令，不執行；步驟見 kits/visit-worker/README.md 第三節）
```

## 常見問題

| 現象 | 原因與處理 |
|---|---|
| 名冊說讀不到名片 | 網址帶了路徑、不是 https、被轉址，或沒有上傳 `.well-known` 資料夾。對線上網址執行 `node kits/static/check.mjs https://你的站網址`，依訊息修正 |
| GitHub Pages 上看不到 `.well-known` | 倉庫根目錄要有 `.nojekyll`，否則 Jekyll 會略過點開頭的資料夾 |
| 狀態檔沒有副檔名，編輯器不給預覽 | 正常，內容就是 JSON，用文字編輯器開 |
| 鄰居元件什麼都不顯示 | `enabled` 不是 `true`、`joined` 為空、或網址讀不到時，元件刻意不顯示也不報錯；對 `data-status` 的網址用 `curl` 確認回傳 JSON |
