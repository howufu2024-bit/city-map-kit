# 第二型：島嶼風格（抽象群島）

把一組自己編的內容（政策、作品、知識、課程）畫成 3D 抽象群島：每一座島是一個主題，島上的建築是一筆內容，島與島之間用橋連起來。不綁真實地圖，不需要 Python，不需要任何雲端帳號就能在本機看到成果。選項為 `npm run setup` 第一題的 3「島嶼風格」。入口與共同準備見 [SETUP.md](../SETUP.md)。

## 本機路徑

### 步驟 1：寫答案檔

在專案根目錄建立 `answers-islands.json`：

```json
{
  "type": "islands",
  "shape": "hex",
  "site": {
    "id": "my-isles",
    "name": { "zh": "我的群島", "en": "My Isles" },
    "url": "",
    "color": "#4fb3d9"
  }
}
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `shape` | 否 | `hex`（蜂巢格排列，預設）或 `free`（自由座標，島的間距較大） |
| `site.id` | 是 | 站台代號，規則見 [SETUP.md](../SETUP.md) 第二節第 4 點，不能是保留代號 |
| `site.name.zh`、`site.name.en` | 是 | 中文、英文站名 |
| `site.url` | 是 | 尚未上線時填空字串；上線後填 `https://` 網址 |
| `site.color` | 否 | 品牌色 `#rrggbb` |

### 步驟 2：先 dry-run

```
npm run setup -- --answers answers-islands.json --out ../my-islands --dry-run
```

`--out ../my-islands` 的路徑以專案根目錄為基準，`../` 表示專案資料夾的上一層，也就是專案之外（避免混進專案檔）。要放別處，改成任何你有寫入權限的路徑（絕對路徑也可以），後面所有指令裡的 `../my-islands` 同步換成該路徑。

預期輸出（結束碼 0，沒有寫任何檔）：

```
（--dry-run：不寫任何檔、不啟動任何子行程）
將寫入的檔：
  ../my-islands/src/content-schema.json
  ../my-islands/src/content.json
  ../my-islands/src/index.html
  ../my-islands/src/islands.css
  ../my-islands/src/layout.json
  ../my-islands/src/site.config.json
  ../my-islands/site/（build_islands.mjs 組站輸出：index.html、style.css、islands.css、favicon.ico、js/、data/）
將執行的本機指令：
  node tools/platform/build_islands.mjs --src ../my-islands/src --out ../my-islands/site
將執行的雲端指令（…）：
  把 ../my-islands/site/ 的內容以靜態方式上傳（GitHub Pages 或 Workers 靜態資產）；本機預覽：ROOT=../my-islands/site PORT=<埠> node tools/dev-server.mjs
```

### 步驟 3：正式產生

```
npm run setup -- --answers answers-islands.json --out ../my-islands
```

預期輸出（結束碼 0）：

```
已組站：..\my-islands\site
已完成：../my-islands
雲端步驟（本工具不執行）：
  把 ../my-islands/site/ 的內容以靜態方式上傳（…）
```

（第一行的路徑分隔符號依作業系統而定。）產生的結構：

```
my-islands/
  src/    你要編輯的來源：layout.json、content.json、site.config.json、index.html、islands.css、content-schema.json
  site/   組站輸出（可直接預覽與上傳）：index.html、style.css、islands.css、favicon.ico、js/、data/
```

範本內容是虛構的示範（12 座島、48 筆內容、23 座橋），用來確認流程正常，之後換成你自己的內容。

失敗時：

| 訊息 | 處理 |
|---|---|
| `輸出目錄已存在且非空：…，請換一個目錄` | 換目錄名稱，或自行刪除舊目錄 |
| `答案：site.id：…` | 代號格式不符或撞到保留代號，換一個 |
| `必須以 --out 或答案檔的 out 指定輸出目錄` | 補上 `--out <目錄>` |

### 步驟 4：本機預覽

在另一個終端機視窗，先 `cd` 到專案根目錄：

```
ROOT=../my-islands/site PORT=8972 node tools/dev-server.mjs
```

PowerShell：`$env:ROOT = "../my-islands/site"; $env:PORT = "8972"; node tools/dev-server.mjs`。背景啟動與停止（Windows 用 `Stop-Process` 或 `taskkill`）見 [SETUP.md](../SETUP.md) 第二節第 3 點。啟動訊息印出的 `/web/` 網址在這一型不適用：這一型的首頁在 `/`，開下面的網址。

用瀏覽器開 `http://127.0.0.1:8972/`，應看到 3D 群島。三維畫面的程式庫由 `cdn.jsdelivr.net` 載入，所以瀏覽器需要連網；沒有瀏覽器或沒有網路時，用下列指令做結構檢查：

```
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8972/
node -e "fetch('http://127.0.0.1:8972/data/items.json').then(r=>r.json()).then(j=>console.log(j.items.length, j.regions.length))"
```

預期第一行 `200`，第二行輸出 `48 12`（範本的 48 筆內容與 12 座島；改了內容後數字會跟著變）。

### 步驟 5：編輯成自己的內容

只改 `my-islands/src/` 內的檔案，改完重新組站，再重新整理瀏覽器（`layout.json` 的改法見下表與下面兩節）：

```
node tools/platform/build_islands.mjs --src ../my-islands/src --out ../my-islands/site
```

預期輸出 `已組站：…`，結束碼 0。組站輸出目錄含標記檔，工具只會覆寫自己產生過的目錄，不會誤刪其他資料夾。

| 檔案 | 編輯什麼 |
|---|---|
| `src/layout.json` | 島（從零改寫整份檔時的最小欄位見下方「改寫 `layout.json`」）：每座島一個物件，欄位 `id`、`name`、`en`、`color`（調色盤編號）、`hex`（`[q, r]` 格座標；`free` 版型為 `pos` 座標）。`bridges` 為 `"auto"` 時依相鄰關係自動連橋，也可列出 `[島 id, 島 id]` 配對。`seed` 決定裝飾的亂數 |
| `src/content.json` | 內容：`items` 陣列，每筆 `id`、`island`（必須是 layout 裡存在的島 id）、`title`、`title_en`、`type`、`model`（建築外型）、`content`（`summary` 必填，另有 `facts`、`timeline`、`owner`、`featured`、`sources` 等） |
| `src/site.config.json` | 站名（`name`）、品牌色（`brand.color`）、頁尾（`footer`）、網址（`url`） |
| `src/content-schema.json` | 內容欄位的定義，一般不用改 |

`model` 可用值共 12 種：`shop`、`stall`、`cafe`、`icecart`、`market`、`oldstreet`、`museum`、`tower`、`park`、`temple`、`mountain`、`beach`。`type` 必須是 `content-schema.json` 的 `types` 裡定義的名稱，範本只有 `policy`，所以每筆項目的 `type` 都填 `policy`；要用別的名稱，先在 `content-schema.json` 的 `types` 加上定義。`timeline` 範本的可用值為 `y1`、`y2-3`、`y4`（定義在 `content-schema.json`）。

編輯前後都用 [SETUP.md](../SETUP.md) 第二節第 3 點的 JSON 驗證指令檢查 `layout.json`、`content.json`、`site.config.json`，輸出 `VALID` 才組站：

```
node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log('VALID')" ../my-islands/src/content.json
```

#### 改寫 `layout.json`

整份從零改寫時，只替換 `islands`（有需要時連同 `bridges`），其餘的鍵照抄範本保留，不要刪：

| 鍵 | 是否必填 | 範本的值 | 說明 |
|---|---|---|---|
| `version` | 必填 | `1` | 必須等於 1 |
| `preset` | 必填 | `"hex"` | `hex` 或 `free`，與答案檔的 `shape` 對應；改了要同步改每座島用 `hex` 或 `pos` |
| `seed` | 選填 | `20261129` | 裝飾亂數種子，整數；刪掉會改用預設值，島上的裝飾排列跟著變 |
| `scale` | 選填 | `10` | 整體縮放，正數 |
| `hex` | 選填 | `{ "radius": 2.02, "spacing": 2.28, "path": 1.8, "inner": 1.36 }` | 蜂巢格尺寸，只能有這四個鍵，都是正數；`preset` 為 `free` 時改為 `free` 區塊，沒有這個鍵 |
| `islands` | 必填 | 12 座島 | 至少 1 座；每座島必填 `id`、`name`、`color`（0 至 5 的調色盤編號）、座標（`hex` 的 `[q, r]` 或 `free` 版的 `pos`）；`en`（英文名）選填，範本有填 |
| `bridges` | `hex` 選填、`free` 必填 | `"auto"` | `hex` 只接受 `"auto"`（依相鄰關係自動連橋）；`free` 必須列出 `[島 id, 島 id]` 配對 |

從 `src/layout.json` 複製一份，只動 `islands`，是最不會出錯的做法；缺 `version` 或 `preset` 組站會失敗，錯誤訊息開頭為 `layout：version`、`layout：preset`。

#### 刪除一座島

要刪的島，連帶處理三處，少一處組站就會失敗：

1. `layout.json` 的 `islands` 刪掉該島的物件。刪完後，其餘島的 `hex` 座標必須仍以六鄰格連通，否則會報「各島的 hex 座標必須以六鄰格連通」；中間的島被刪造成斷開時，把外側的島移到空出的格子。
2. `content.json` 的 `items` 刪掉所有 `island` 等於該島 `id` 的項目。
3. `content.json` 的 `links` 刪掉 `from` 或 `to` 為 `island:<該島 id>` 的連結，以及 `from`、`to` 為 `item:<被刪項目的 id>` 的連結。

`bridges` 為 `"auto"` 時，橋會依剩下的島自動重算，不用手動處理。每座留下來的島至少要有 1 個項目。

#### 新增一座島

在 `layout.json` 的 `islands` 加一個物件，並在 `content.json` 的 `items` 為它加至少 1 個項目。範例（範本的 12 座島已占用 `[0,0]`、`[1,0]`、`[2,-1]`、`[1,-1]`、`[0,-1]`、`[-1,0]`、`[-1,1]`、`[0,1]`、`[1,1]`、`[-2,1]`、`[2,0]`、`[-2,2]`，新島挑一個沒占用、且與某座既有島相鄰的格子，`[3,-1]` 與 `[2,0]`、`[2,-1]` 相鄰）：

```json
{ "id": "garden", "name": "花園島", "en": "Garden Isle", "color": 3, "hex": [3, -1] }
```

```json
{ "id": "gar-01", "island": "garden", "title": "陽台種菜", "title_en": "Balcony Veggies", "type": "policy", "model": "park", "content": { "summary": "示範：在陽台種菜的小計畫。", "timeline": "y1" } }
```

`hex` 的 `[q, r]` 為蜂巢格座標，六個相鄰格為 `[q±1, r]`、`[q, r±1]`、`[q+1, r-1]`、`[q-1, r+1]`；座標不得與其他島重複。`color` 為 0 至 5 的調色盤編號；`id` 為小寫英文字母開頭，只含小寫英文字母、數字、連字號，最長 32 字元。

#### 協作連結（`links`）

`content.json` 的 `links` 陣列在島與島（或項目與項目）之間畫一條「帶東西」的路徑。每個連結的欄位：

| 欄位 | 必填 | 說明 |
|---|---|---|
| `id` | 是 | 連結代號，不得重複，例如 `L1` |
| `from`、`to` | 是 | 端點，格式為 `island:<島 id>` 或 `item:<項目 id>`，必須存在，兩端不得相同 |
| `evidence` | 是 | 這條連結的依據等級，只能是 `official`（有官方文件依據）、`thematic`（主題上相關）、`pending`（待查證）三者之一 |
| `carry` | 否 | 路上帶的東西，格式 `{ "zh": "枕頭", "en": "Pillow" }`，中英文都要填 |

範例：`{ "id": "L24", "from": "island:garden", "to": "island:kitchen", "evidence": "thematic", "carry": { "zh": "菜", "en": "Veggies" } }`。不需要協作連結時，`links` 可以刪掉整個欄位。

組站時的檢查與訊息（結束碼 1，不會產生壞站）：

| 訊息範例 | 原因 |
|---|---|
| `content：items[0].island：找不到島 id「nope」` | 內容指到不存在的島，改成 `layout.json` 裡有的 `id`，或新增那座島 |
| `site.config：name.zh：必須是非空字串` | 站名欄位被清空 |

### 瀏覽器自動驗收（選做，維護者用）

`tools/platform/probe_islands.mjs` 可在 Chrome 內檢查島數、項目數、橋數與主控台錯誤。它借用外部安裝的 playwright-core 與 Chrome，路徑由兩個環境變數指定，或寫在被忽略的 `.local-paths.json`（兩者都沒有時以結束碼 2 結束並印出設定方式）：

| 變數 | 內容 | 範例（Git Bash） | 範例（PowerShell） |
|---|---|---|---|
| `PW_DIR` | playwright-core 套件的資料夾，也就是 `node_modules` 底下的 `playwright-core`（不是 `playwright`），例如在某個專案執行過 `npm install playwright-core` 後的那個資料夾 | `export PW_DIR="/path/to/node_modules/playwright-core"` | `$env:PW_DIR = "path/to/node_modules/playwright-core"` |
| `CHROME_PATH` | Chrome 執行檔 | macOS：`export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`；Linux：`export CHROME_PATH="/usr/bin/google-chrome"`；Windows（Git Bash）：`export CHROME_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe"` | `$env:CHROME_PATH = "C:/Program Files/Google/Chrome/Application/chrome.exe"` |

路徑含空格時整個值要加引號；Windows 路徑用正斜線，可避免反斜線被 shell 當成跳脫字元。先用步驟 4 的指令把 `site/` 預覽伺服器開著，再執行（預期值依實際內容調整，範本是 12 座島、48 筆內容、23 座橋）：

```
node tools/platform/probe_islands.mjs --url http://127.0.0.1:8972/ --expect '{"islands":12,"items":48,"bridges":23}'
```

PowerShell 的單引號內可直接放雙引號，同一行指令可原樣使用。全部相符輸出一行 JSON 並以結束碼 0 結束；不符為 1，用法或環境錯誤為 2；`--help` 印出用法與範例。`--expect` 的鍵可用 `islands`、`items`、`bridges`、`labels`、`card`、`links`、`ui`，沒列出的鍵不檢查；另外固定檢查主控台錯誤為 0。一般站長用上面的 `curl` 結構檢查即可，這個探針給維護者與想看畫面是否載入完成的人用。

## 雲端路徑

需要帳號。這一型的輸出是純靜態檔（`site/` 資料夾），任何靜態主機都能放；資源路徑全部是相對路徑（`./`），放在網域根目錄或子路徑都會載入。本專案尚未在真實帳號上驗收部署（待站長親自驗收）。

1. 把 `site.config.json` 的 `url` 改成正式網址（例如 `https://map.example.com/`），重新執行步驟 5 的組站指令。
2. 擇一上傳 `my-islands/site/` 的內容：
   - GitHub Pages：把 `site/` 內容放進 repo 的發布分支（或 `docs/` 資料夾），在 Settings 的 Pages 選來源。
   - Cloudflare Workers 靜態資產：在 `site/` 的上層寫一個 `wrangler.jsonc`，內容包含 `"assets": { "directory": "./site" }`，再以 `npx wrangler deploy` 部署（連到 Cloudflare，只有站長本人執行；AI 助理不得代跑）。
   - 其他靜態主機（Netlify 等）：上傳 `site/` 內容即可。
3. 用瀏覽器開正式網址確認載入。三維畫面需要連網載入程式庫。

這一型沒有資料代理，所以沒有登入、即時資料與後台；要串門子，另外加第一型的名片檔，見 [type1-visit.md](type1-visit.md)。

## 已知限制

1. 組站輸出的 `favicon.ico` 沿用專案預設圖示，不隨 `brand.color` 變化；要換自己的圖示，直接取代 `site/favicon.ico` 與 `src` 內相對位置。換圖示後重新組站會被覆寫，所以請在上傳前最後一步替換。
2. 範本是政策類內容的示範欄位（`policy`），換成別的主題時，欄位名稱仍沿用 `summary`、`facts` 等。

## 常見問題

| 現象 | 原因與處理 |
|---|---|
| 瀏覽器一片空白 | 沒有連網（程式庫從網路載入），或用 `file://` 直接開檔。用 `dev-server.mjs` 開，並確認網路 |
| 改了 `src/` 但畫面沒變 | 沒有重新組站。執行步驟 5 的指令，再重新整理 |
| 島重疊或距離過大 | 調整 `layout.json` 的 `hex` 座標；`shape` 為 `free` 時調整 `pos` |
