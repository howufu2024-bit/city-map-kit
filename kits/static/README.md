# 串門子靜態包（第 1 階段）

讓只有靜態主機（GitHub Pages、Netlify）的網站，加入「串門子」協定 khmap-visit/1：被名冊收錄、被其他站加入，也能在自己的頁面顯示鄰居。

## 一、適合誰，做得到與做不到

適合：

- 有一個網站，放在 GitHub Pages 或 Netlify，沒有自己的後端。
- 站型不限：旅遊地圖、政策網站、社群、作品集都可以（名片的 `kind` 欄位區分）。

做得到：

- 被名冊收錄，出現在其他串門子站的「可加入」列表。
- 被其他站加入，成為對方地圖或頁面上的鄰居。
- 在自己的頁面用 `visit-widget.js` 顯示鄰居卡片。

做不到：

- 沒有後台。「加入別人」「移除別人」要手動編輯 `api/visit/status` 這一個檔，再重新上傳。
- 沒有自動重新確認。名冊會每隔約 24 小時重讀你的名片與 status；檔案被刪或 `enabled` 改成 `false`，你會被標成停用。
- 沒有網站內的開關按鈕。「關閉串門子」就是把 `enabled` 改成 `false`，或刪除檔案。
- 不能用 GitHub Pages 專案頁（見下一節第 1 點）。

需要後台管理的人，等第 2 階段的「串門子 Worker 包」。

## 二、名冊實際怎麼驗證（讀程式碼的結論）

行號依據 2026-11-27 的程式碼。其他工作會調整這些檔案，行號若位移，請以函式名稱為準。

### 1. 名冊只取 origin，site_url 不能帶路徑

- 登記時名冊只收 `site_url`，先過 `parseOrigin`：`worker/src/visit-directory.js:53`（`registerSite`，函式從 51 行起）。
- `parseOrigin` 規定 `pathname` 必須是 `/`，有路徑、查詢、錨點一律拒絕：`worker/src/visit-shared.js:35`。另外只接受 https（32）、不可帶帳密與埠號（33、34）、必須是網域名稱不接受 IP 與保留網域（36 至 43）。
- 名片網址固定是 `origin + "/.well-known/khmap-card.json"`：`worker/src/visit-shared.js:206`（`CARD_PATH` 定義在第 7 行）。
- 結論：名冊永遠讀 `https://網域/.well-known/khmap-card.json`，不會讀 `https://user.github.io/repo/.well-known/...`。所以 GitHub Pages 專案頁（`https://user.github.io/repo`）不能用。靜態站只能用：
  - GitHub 使用者頁：`https://<帳號>.github.io`（倉庫必須命名為 `<帳號>.github.io`）。
  - 自訂網域（GitHub Pages 或 Netlify 都可，專案頁掛自訂網域後，網站內容位於網域根目錄；此點為假設，請以自查結果為準）。
  - Netlify 的 `https://<名稱>.netlify.app`。

### 2. 名片與 status 的網域規則

- `site_url` 與 `api_url` 都是 origin（規則同第 1 點）：`worker/src/visit-shared.js:170` 與 171 行附近的 `parseCard`（函式從 163 行起）。
- 名片的 `site_url` 主機必須等於登記的網站主機：`worker/src/visit-shared.js:207`。
- status 讀 `api_url + "/api/visit/status"`：`worker/src/visit-shared.js:208`。`api_url` 不限定與 `site_url` 同網域。
- status 必須有 `protocol: "khmap-visit/1"`（209）、`enabled` 是布林值（210）、`site_url` 的 origin 與名片的 `site_url` 完全相同（212 至 215，所有權證明）。
- 靜態站的 `api_url` 填法：與 `site_url` 完全相同。因為 status 檔就放在自己的網站，`https://你的站/api/visit/status`。範本已這樣設定。
- 登記網址（你在登記頁貼的）、名片 `site_url`、status 的 `site_url` 三者必須是同一個 origin。

### 3. 讀取函式的限制

全部在 `fetchJson`：`worker/src/visit-shared.js:50` 起。

- 回應大小上限：預設 `MAX_CARD_BYTES` = 16 KB（`visit-shared.js:9`），名片與 status 都用預設值（206、208 沒有傳 `maxBytes`）。先看 `content-length` 超過就拒絕（86 至 87 行），再用 `readLimited` 串流讀取，超過即中止（109 行起）。
- 逾時：10 秒（`FETCH_TIMEOUT_MS`，`visit-shared.js:10`，使用處 58 行）。
- 轉址：不跟隨。`redirect: "manual"`（65 行），3xx 與 opaqueredirect 一律失敗（73 行）。所以網址不能有轉址，例如 `http` 轉 `https`、加不加結尾斜線的轉址。
- content-type：不檢查。程式只送 `accept: application/json`（67 行），收到後直接 `JSON.parse`（95 行），失敗才回「不是 JSON」（97 行）。
- 被別人加入後，對方重新確認你時逾時縮短為 4 秒（`worker/src/visit.js:44` 的 `JOINED_RECONFIRM_TIMEOUT_MS`）。主機要在 4 秒內回應。

### 4. 被加入時對方讀哪些檔；加入別人要填什麼

被加入（對方讀你的檔）：

- 對方站呼叫同一個 `verifySite`（`worker/src/visit.js:178`），讀兩個檔：`https://你的站/.well-known/khmap-card.json` 與名片 `api_url` 加 `/api/visit/status`。名冊也是這兩個檔。
- 對方只用到 status 的 `protocol`、`enabled`、`site_url`；你 status 裡的 `joined` 不會被對方讀取。

加入別人（手動改 status）：

- 要改 `api/visit/status` 的 `joined` 陣列。高雄站實際產生的格式：`{ ...名片, joined_at }`（`worker/src/visit.js:89`），名片是已驗證的名片物件（`visit.js:180` 寫入 `JSON.stringify(card)`），`joined_at` 是加入時刻的毫秒時間戳（`d.now()`，`worker/src/index.js:97` 為 `Date.now()`）。
- 每筆要填：`protocol`、`site_url`、`api_url`、`name.zh`（必填）；`name.en`、`city`、`lat`、`lng`、`color`、`poi_count`、`kind`、`item_count`、`item_label`（選填）；`joined_at`（數字，毫秒）。
- 最省事的做法：打開對方的 `https://對方站/.well-known/khmap-card.json`，整份複製進 `joined` 陣列，再補上一個 `joined_at`。
- 只有 `enabled` 為 `true` 時才會顯示 joined（`visit.js:88` 的邏輯：關閉時回傳空陣列）。靜態站沒有這個邏輯，關閉時請自己把 `enabled` 改成 `false`，並理解 joined 內容仍然公開在檔案裡。
- 整個 status 檔必須小於 16 KB（上方第 3 點）。一筆完整名片約 400 位元組（假設，依高雄站名片 353 位元組加 `joined_at` 估算），約可放 40 筆；只寫必填欄位約可放更多。

## 三、檔案

```
template/
  .nojekyll                          GitHub Pages 用：關閉 Jekyll，否則點開頭的 .well-known 資料夾會被略過
  .well-known/khmap-card.json        名片
  api/visit/status                   狀態檔（沒有副檔名，內容是 JSON）
  _headers                           Netlify 專用；GitHub Pages 會忽略，可刪
```

名片欄位（JSON 不能寫註解，說明放這裡）：

| 欄位 | 必填 | 說明 |
|---|---|---|
| `protocol` | 必填 | 固定 `khmap-visit/1` |
| `site_url` | 必填 | 你的網站根網址，https，無路徑 |
| `api_url` | 必填 | 靜態站填與 `site_url` 相同 |
| `name.zh` | 必填 | 站名，1 至 40 字 |
| `name.en` | 選填 | 英文站名，40 字內 |
| `city` | 選填 | `{ "zh": "...", "en": "..." }`，各 40 字內 |
| `lat`、`lng` | 選填 | 必須成對，緯度 -90 至 90，經度 -180 至 180 |
| `color` | 選填 | `#rrggbb` |
| `poi_count` | 選填 | 0 至 1000000 的整數（舊欄位，保留相容） |
| `kind` | 選填，新增 | `travel-map`、`policy`、`community`、`portfolio`、`other` 之一 |
| `item_count` | 選填，新增 | 0 至 1000000 的整數，例如 42 |
| `item_label` | 選填，新增 | 格式同 `city`，例如 `{ "zh": "個政策" }`，配合 `item_count` 顯示「42 個政策」 |

注意：名冊對不合格的 `kind`、`item_count`、`item_label` 是靜默忽略，不報錯（`worker/src/visit-shared.js:190` 起）。所以請用 `check.mjs` 自查，它會把這三個欄位的格式問題判為不通過。不需要的選填欄位直接刪掉那一行。

`status` 欄位：`protocol`（固定 `khmap-visit/1`）、`enabled`（`true` 才會被名冊接受）、`site_url`（與名片相同）、`joined`（陣列，一開始是 `[]`）。

## 四、路徑一：GitHub Pages（使用者頁）

1. 在 GitHub 建立公開倉庫，名稱必須是 `<你的帳號>.github.io`。
2. 把你網站的檔案放進倉庫根目錄，再把 `template/` 裡的內容複製進去，保留資料夾結構：`.nojekyll`、`.well-known/khmap-card.json`、`api/visit/status`。`_headers` 不需要，可不放。
3. 編輯 `.well-known/khmap-card.json`：`site_url` 與 `api_url` 都改成 `https://<你的帳號>.github.io`，改 `name.zh` 與其他欄位。
4. 編輯 `api/visit/status`：`site_url` 改成同一個網址，`enabled` 保持 `true`。
5. 到倉庫 Settings 的 Pages，Source 選 Deploy from a branch，Branch 選 `main`、資料夾 `/ (root)`，儲存。等待部署完成（網址會顯示在頁面上方）。
6. 用自訂網域的人：在 Pages 設定填入網域、勾選 Enforce HTTPS，名片與 status 的網址都改成自訂網域，不再用 `github.io`。
7. 不要在倉庫放專案頁（`<帳號>.github.io/<倉庫名>`）來做串門子，名冊讀不到（第二節第 1 點）。

## 五、路徑二：Netlify

1. 準備一個資料夾，放你的網站檔案，再把 `template/` 的內容複製進去，包含 `.well-known/khmap-card.json`、`api/visit/status`、`_headers`。`.nojekyll` 在 Netlify 不需要，放著無害。
2. 建議用 Git 倉庫部署：把資料夾推到 GitHub，在 Netlify 選 Add new site、Import an existing project，Publish directory 填 `.`（根目錄），Build command 留空。
3. 部署後取得網址 `https://<名稱>.netlify.app`（可在 Site configuration 改名稱，或綁自訂網域）。
4. 編輯名片與 status，把 `site_url` 與 `api_url` 改成這個網址，重新部署。
5. 用拖放上傳資料夾的方式部署時，瀏覽器是否會帶上點開頭的 `.well-known` 資料夾：待實測。上傳後請馬上做下一節的自查；不通過就改用 Git 部署。

`_headers` 的理由：沒有副檔名的 `status`，Netlify 預設回什麼 Content-Type 尚未查證，所以明確指定為 `application/json`。名冊本身不檢查 content-type（第二節第 3 點），這是為了瀏覽器與其他工具讀取時型別明確。沒有 `netlify.toml`：本包沒有查證到需要它的設定。

## 六、上傳後自查，再登記

1. 在本專案根目錄執行（需要 Node 18 以上；檢查邏輯直接引用 `worker/src/visit-shared.js`，與名冊使用同一份程式，所以請在完整的專案目錄內執行）：

   ```
   node kits/static/check.mjs https://你的站網址
   ```

2. 全部顯示「通過」、結束碼 0，才進下一步。任何「不通過」都附原因，修正後重新上傳再檢查。
3. 上傳前也可離線自查資料夾：

   ```
   node kits/static/check.mjs --local 你的資料夾
   ```

   資料夾內要有 `.well-known/khmap-card.json` 與 `api/visit/status`。
4. 到登記頁 https://directory.08009527.xyz/register 貼上你的網站根網址，送出。登記端點同一個來源 IP 每小時限 10 次（`worker/src/visit-directory.js:18`、`151`），含失敗次數。
5. 工具只讀不寫，不會呼叫登記端點。

## 七、顯示鄰居（visit-widget）

把 `kits/widget/visit-widget.js` 複製到你的網站，在想顯示鄰居的頁面加入：

```html
<div id="khmap-visit"></div>
<script src="visit-widget.js" data-status="https://你的站/api/visit/status" defer></script>
```

元件讀你自己的 status 檔，把 `joined` 畫成鄰居卡片。元件由另一個工作開發中；用法以 `kits/widget/` 內的說明為準。

## 八、加入別人與日常維運

1. 到名冊列表（或直接開對方的 `/.well-known/khmap-card.json`）找到想加入的站，確認對方 `enabled` 為 `true`。
2. 複製對方整份名片，貼進你 `api/visit/status` 的 `joined` 陣列，補上 `joined_at`（毫秒時間戳，例如在瀏覽器主控台執行 `Date.now()` 取得）。
3. 重新上傳，執行 `check.mjs`，確認「joined 格式」通過。
4. 移除：從 `joined` 刪掉該筆，重新上傳。
5. 對方關閉或消失時，靜態站不會自動移除，請定期檢查並手動清理。

## 九、實測結果（2026-11-27）

兩個測試站：一個 GitHub Pages 使用者頁、一個只放靜態檔的 Cloudflare Workers 站（代替 Netlify 先跑完流程）。測試站的檔案不隨公開版提供。

1. GitHub Pages：沒有副檔名的 `api/visit/status` 直接回 200，沒有被轉址；`Content-Type` 是 `application/octet-stream`（名冊不檢查，不影響）；附 `Access-Control-Allow-Origin: *`。帶 `.nojekyll` 時 `.well-known` 資料夾正常發布。新建使用者頁 repo 後 Pages 自動啟用，不用另外設定。
2. Cloudflare 靜態檔：`_headers` 生效，status 回 `application/json; charset=utf-8`；`.well-known` 正常發布。
3. 兩站 `check.mjs` 線上自查全部通過，向名冊登記皆成功（自動通過模式），列表 `kind=other` 列出 2 站。
4. 互相加入：把對方線上名片加上 `joined_at` 寫進自己的 status，重新發布後 `visit-widget.js` 在兩站都顯示對方卡片；以 Chrome 實際點擊，雙向都開新分頁到對方站，新分頁 `window.opener` 為 `null`，瀏覽器沒有擋下新分頁。

## 十、仍待實測（尚未確認，不可視為已驗證）

- Netlify 全部項目（需要站長帳號）：沒有副檔名檔案的預設 Content-Type、`_headers` 是否生效、拖放上傳是否帶上點開頭的資料夾。

以下為實測前的原始待辦，GitHub Pages 部分已由上一節確認：

1. 沒有副檔名的 `api/visit/status`，在 GitHub Pages 與 Netlify 是否會被轉址（例如加結尾斜線）：待實測。名冊遇到任何 3xx 都會判失敗（第二節第 3 點）。判斷方式：上傳後 `check.mjs` 通過即代表未轉址。
2. 回應大小是否在上限內：名片與 status 各 16 KB 的限制已由程式碼確認；範本檔實際大小為名片 382 位元組、status 117 位元組，遠低於上限。實際主機回應有無額外內容（例如注入腳本）：待實測，`check.mjs` 會印出實際收到的位元組數。
3. Netlify 對沒有副檔名檔案的預設 Content-Type、拖放上傳是否帶上點開頭資料夾：待實測。
