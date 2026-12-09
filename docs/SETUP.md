# 架站入口：選一種型態，照手冊做

這份手冊讓沒有參與開發的人（以及他們的 AI 助理）從零架出自己的站。先選型態，再照該型態的手冊做。本機路徑不需要任何雲端帳號；GitHub 與 Cloudflare 的雲端路徑會標明需要帳號。

本專案尚未用全新的 GitHub 與 Cloudflare 帳號走完雲端路徑（待站長親自驗收）；本機路徑已逐條實跑。

## 一、選型表（對應 `npm run setup` 第一題）

`npm run setup` 的第一題「你要做哪一種網站？」與下表四列一一對應，順序相同。

| 編號 | 選項 | `type` 值 | 適合誰 | 本機路徑 | GitHub 雲端路徑 |
|---|---|---|---|---|---|
| 1 | 只要串門子，有靜態網站 | `visit-static` | 已經有網站（GitHub Pages、Netlify），只想加入網站互相介紹的「串門子」 | [第一型：本機](setup/type1-visit.md#本機路徑靜態包) | [第一型：雲端](setup/type1-visit.md#雲端路徑靜態包) |
| 2 | 只要串門子，要後台 | `visit-worker` | 要能在後台管理鄰居，願意使用 Cloudflare | [第一型：Worker 包](setup/type1-visit.md#串門子-worker-包) | [第一型：Worker 包](setup/type1-visit.md#串門子-worker-包) |
| 3 | 島嶼風格 | `islands` | 想把一組主題內容（政策、作品、知識）畫成 3D 抽象群島，不綁真實地圖 | [第二型：本機](setup/type2-islands.md#本機路徑) | [第二型：雲端](setup/type2-islands.md#雲端路徑) |
| 4 | 旅遊地圖換城市 | `city` | 想為自己的縣市做 3D 旅遊美食地圖（真實地形、景點、可選登入） | [第三型：本機](setup/type3-city.md#本機路徑) | [第三型：GitHub 雲端](setup/type3-city.md#github-雲端路徑) |

選不出來時：只有名片與鄰居列表，選 1 或 2；自己編內容、不需要真實地圖，選 3；要真實的縣市地形與景點，選 4。

## 二、共同準備

### 1. 取得程式碼

雲端路徑：在 GitHub 專案頁按 Use this template，建立自己的 repo，再 clone 到本機。本機路徑：

```
git clone <你的 repo 網址> khmap-site
cd khmap-site
```

之後所有指令都在這個資料夾（專案根目錄）執行。

### 2. 環境需求

| 軟體 | 版本 | 哪一型需要 | 確認指令 |
|---|---|---|---|
| Node.js | 24（本專案以 24 測試，GitHub workflow 也用 24） | 全部 | `node --version` |
| Git | 任何近期版本 | 全部 | `git --version` |
| Python | 3.14（本專案以 3.14 測試，workflow 用 3.14） | 只有第三型 | `python --version` |
| curl | 任何版本（Windows 10 以上內建） | 只有第三型（程式用它抓 OSM） | `curl --version` |

專案沒有 Node 相依套件，不需要 `npm install`。第三型的 Python 相依套件只有兩個（`numpy`、`shapely`，版本寫在 `requirements.txt`）：

```
python -m venv .venv
```

接著安裝相依套件，依系統擇一：

- macOS 與 Linux：`.venv/bin/python -m pip install -r requirements.txt`
- Windows：`.venv\Scripts\python.exe -m pip install -r requirements.txt`

預期最後一行出現 `Successfully installed numpy-… shapely-…`。已有安裝好這兩個套件的 Python 時，可以不建 venv，改用下一節的 `PYTHON` 環境變數指到它。

### 3. 兩種指令寫法

| 用途 | macOS、Linux、Git Bash | Windows PowerShell |
|---|---|---|
| 指定 Python | `export PYTHON=".venv/bin/python"` | `$env:PYTHON = ".venv\Scripts\python.exe"` |
| 啟動預覽伺服器 | `ROOT=<目錄> PORT=8973 node tools/dev-server.mjs` | `$env:ROOT = "<目錄>"; $env:PORT = "8973"; node tools/dev-server.mjs` |

`npm run setup` 只是 `node tools/setup/setup.mjs` 的捷徑（見根目錄 `package.json`），沒有安裝 npm 時直接用 `node tools/setup/setup.mjs`，參數相同。`npm run setup -- <參數>` 的兩個 `--` 是 npm 的規則，不能省。

`PYTHON` 環境變數指定第三型使用的 Python 直譯器（優先於預設的 `python`，`--python` 參數又優先於它）。路徑含空格時，整個值要用引號包住，例如 `export PYTHON="/my tools/venv/bin/python"`，PowerShell 為 `$env:PYTHON = "my tools\venv\Scripts\python.exe"`；沒有引號時 shell 會把空格後的部分當成別的參數。設定只對目前的終端機視窗有效，新開視窗要重設。

預覽伺服器會一直執行，要在另一個終端機視窗啟動，停止用 Ctrl+C。每個新開的終端機視窗都要先 `cd` 到專案根目錄，再下指令；工作目錄被重置（例如 AI 助理的每次指令）時，用絕對路徑。

AI 助理或腳本需要把伺服器放到背景、之後再停止時：

| 動作 | macOS、Linux、Git Bash | Windows PowerShell |
|---|---|---|
| 背景啟動 | `ROOT=<目錄> PORT=8973 node tools/dev-server.mjs &` | `$env:ROOT = "<目錄>"; $env:PORT = "8973"; $p = Start-Process node -ArgumentList "tools/dev-server.mjs" -PassThru -WindowStyle Hidden` |
| 停止（同一個終端機） | `kill %1` | `Stop-Process -Id $p.Id` |
| 停止（依埠號找行程） | `lsof -ti :8973 \| xargs kill` | `Get-NetTCPConnection -LocalPort 8973 \| ForEach-Object { Stop-Process -Id $_.OwningProcess }` |

Git Bash 的 `$!` 與 `%1` 取到的是 MSYS 行程編號，與 Windows 看到的行程編號不同，`kill` 或 `taskkill //PID` 用它會回「找不到處理程序」；停止時一律用 `netstat` 查到的 Windows 行程編號：先 `netstat -ano | findstr :8973`，取 `LISTENING` 那行的最後一欄，再 `taskkill //PID <該編號> //F`（細節見下一段）。

沒有 PowerShell 的 `Stop-Process` 時，用 `netstat -ano \| findstr :8973` 找出狀態為 `LISTENING` 那一行的最後一欄（行程編號；狀態是 `TIME_WAIT` 的行編號為 0，不要用），再執行 `taskkill /PID <編號> /F`（Git Bash 內要寫 `taskkill //PID <編號> //F`）。啟動後看到 `dev server: http://127.0.0.1:<埠>/web/ (root …)` 代表成功。這行訊息固定印 `/web/`：第一型的站台沒有 `web/` 目錄，該網址會 404，屬正常，改開手冊指定的路徑（第一型是 `/.well-known/khmap-card.json`）；第二型與第三型才是 `/web/`。

`--out` 的相對路徑以「專案根目錄」為基準：`--out ../my-site` 表示輸出在專案資料夾的上一層，也就是專案之外（避免混進專案檔）。要放在別處，改成任何你有寫入權限的路徑，絕對路徑也可以。

編輯 JSON 檔（答案檔、`layout.json`、`content.json`、`groups.json`、研究檔）後，用下面的指令確認格式正確，輸出 `VALID` 才往下做，輸出錯誤位置時先改正：

```
node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')); console.log('VALID')" <檔案路徑>
```

### 4. 互動問答與答案檔

`npm run setup` 不帶參數時，進入逐題問答，需要真正的終端機（鍵盤輸入）。腳本、CI 與 AI 助理沒有鍵盤，一律用答案檔：

```
npm run setup -- --answers <答案.json> --out <輸出目錄>
```

各型的答案檔範例在各型手冊裡，複製存成檔案即可。加上 `--dry-run` 只列出「將寫入的檔」「將執行的本機指令」「將執行的雲端指令」，不寫檔也不啟動任何子行程，建議每次先做一次。

答案檔的共同欄位：

| 欄位 | 說明 |
|---|---|
| `type` | `visit-static`、`visit-worker`、`islands`、`city` 之一 |
| `site.id` | 站台代號，小寫英文字母開頭，只含小寫英文字母、數字、連字號，2 至 31 字元。第三型與第二型必填 |
| `site.name.zh`、`site.name.en` | 中文站名、英文站名 |
| `site.url` | 站台網址：空字串（尚未有網址）或 `https://` 開頭。第一型必填 `https://` 網址 |
| `site.api` | 資料代理網址：空字串（純靜態站）或 `https://` 開頭。只有第三型使用 |
| `site.color` | 代表色 `#rrggbb` |

保留代號：`khmap`、`khmap-api`、`khmap-db`、`khmap-directory`、`kh-travel`、`kh-travel-map`、`kaohsiung`，以及代號加 `-cache`、`-db`、`-api`、`-map` 後與既有資源名稱相同者，都不能用，避免和上游正式站的雲端資源撞名。違反時輸出「代號 <id> 與既有資源名稱 <名稱> 衝突，請換一個代號」並以 exit 1 結束。

### 5. 確認環境

```
node --version
node tools/setup/setup.mjs --foo
```

第二行故意用不存在的參數，預期輸出「未知或缺少值的參數：--foo」與用法說明，結束碼 2。看到這個輸出代表工具可以執行。

## 三、架好之後

| 工作 | 指令或手冊 |
|---|---|
| 檢查有哪些功能缺金鑰、哪些設定沒做 | `npm run doctor`，說明見 [type3-city.md](setup/type3-city.md#架好之後檢查) |
| 申請金鑰（Cloudflare、登入、天氣、捷運、自動上架） | [keys.md](setup/keys.md) |
| 請 AI 助理幫忙分島、研究景點 | [CITY-PLAYBOOK.md](CITY-PLAYBOOK.md) |
| 維護者：基準站保護、截圖門檻 | [MAINTAINER.md](setup/MAINTAINER.md) |

### 管理員帳號遺失或被盜時

只用帳號密碼登入、唯一的管理員無法登入或帳號被盜時，用救援工具在站長本機重開首次設定流程：`node tools/setup/recover-admin.mjs plan --city cities/<代號>` 先預覽，確認後以 `apply --apply`、環境變數 `CLOUD_APPLY=1` 與新的 `SETUP_CODE` 執行。步驟、預防建議（至少兩位管理員、Cloudflare 與 GitHub 開兩步驟驗證）與 LINE、Google 登入的替代做法見 [keys.md](setup/keys.md#admin-recovery)。

## 四、常見問題

| 現象 | 原因與處理 |
|---|---|
| `未知或缺少值的參數：…` | 參數名稱打錯，或少了值。對照上面的用法說明 |
| `輸出目錄已存在且非空：…，請換一個目錄` | 工具不覆寫既有目錄。換一個目錄，或確認內容不要之後自行刪除 |
| `答案：site.url：…` 等以「答案：」開頭的訊息 | 答案檔有欄位不符規則，逐行對照上面的欄位說明修正 |
| 互動問答在管線或 AI 助理中卡住 | 互動模式需要真正的終端機，改用 `--answers` |
| `遠端指令被拒` | 工具只在 `cloud.mjs apply` 加 `--apply` 加環境變數 `CLOUD_APPLY=1` 時才會執行遠端指令，預設只印出。見 [type3-city.md](setup/type3-city.md#cloudmjs-的三段式) |
