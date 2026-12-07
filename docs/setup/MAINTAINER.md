# 維護者手冊：基準站保護與截圖門檻

對象是維護本專案程式碼的人。一般站長架站不需要讀這份；架站請從 [SETUP.md](../SETUP.md) 開始。

這個專案的程式碼同時服務基準站（根目錄的 `site.config.json` 所指的站）與用同一份程式組出來的其他城市站。修改共用程式時，基準站的畫面與資料不能有未預期的變動。本檔說明三道關卡、截圖正式門檻與拍攝規則。

## 一、三道關卡

| 關卡 | 驗什麼 | 指令 |
|---|---|---|
| 一：匯入圖 | 基準站前端的匯入檔案集合沒變 | `node tools/platform/import_graph.mjs --entry web/js/main.js --gate <已驗證的 commit>` |
| 二：截圖狀態集合 | 基準站畫面沒變（只有關卡一不通過時才需要拍） | `node tools/platform/check_shot_states.mjs`（正式門檻，見下） |
| 三：逐位元組與邏輯等價 | 產生檔、組站輸出、資料流程產物與基準相同 | 見第四節 |

### 關卡一

```
node tools/platform/import_graph.mjs --entry web/js/main.js --gate <已驗證的 commit>
```

通過時輸出「基準站門檻通過：檢查集合 N 個檔案，與 <commit> 相同」，結束碼 0。結束碼 1 代表基準站前端的匯入集合有差異，必須跑關卡二。`<已驗證的 commit>` 是最近一次截圖狀態集合通過的 commit，每次關卡二通過並提交後更新它。

關卡一 exit 0 代表基準站前端匯入圖與 `web/*.html`、`web/*.css`、`data/**` 沒變；此時以「關卡一 exit 0、`build_site.mjs --check` exit 0、第四節的 dist 比對沒有輸出」三項為證據，不用拍截圖。

## 二、截圖正式門檻：`check_shot_states.mjs`

2026-12-03 維護者決定：截圖門檻改用多輪比對（狀態集合）。

| 工具 | 地位 | 用途 |
|---|---|---|
| `tools/platform/check_shot_states.mjs` | 正式門檻 | 多輪改前截圖形成「狀態集合」，改後截圖落在集合內才算通過 |
| `tools/platform/check_shots.mjs` | 非門檻，保留僅供參考 | 單輪雜訊容差，只供除錯參考；任何步驟都不以它的結果判定通過或失敗 |

兩支工具的檔頭都有這個註明。

### 為什麼單輪門檻擋不住

軟體繪製（swiftshader）的 3D 截圖，每個畫面在幾種固定的像素狀態之間跳動。改前的程式自己拍兩輪就會有數張不同（每張約一百到一千多個像素、最大通道差 1 至 2）；同時有其他負載時，通道差會更大。只拍兩輪做「雜訊門檻」只看得到部分狀態，之後幾乎每輪都有畫面超標。這是專案踩坑紀錄 L-182 的結論。

### 判定規則（`judgeStates`）

15 個畫面 S01 至 S15 各自判定：

1. 改後圖的 SHA-256 在對照組（改前多輪、全部圖）該畫面的雜湊集合內，通過（雜湊相符）。
2. 否則以 `shot.mjs --compare` 算改後圖對每張對照圖的差異像素數，取最小值 `dmin` 與該次最大通道差 `maxd`；對照圖兩兩比對取內部最大差異 `dint`。`dmin ≤ dint` 且 `maxd ≤ 2` 通過；否則不通過。`dint` 為 0 時任何差異都不通過。

15 個畫面全部通過才算通過，exit 0；任一畫面不通過 exit 1；參數錯誤 exit 2。

### 拍攝規則

1. 對照組至少 4 輪改前截圖（建議 14 組，每組 15 張）。基準拍完後環境會漂移，所以每次比對都要在同一時段多拍一組新的改前對照，緊接著拍改後。
2. 一律 `--jobs 1`，拍攝期間不跑任何其他測試、重建或試跑（避免 CPU 負載放大雜訊）。
3. 拍攝模式須 exit 0。
4. 不通過時先補拍：只補拍不通過的那一張（改前與改後各 3 次交錯），原圖保留並記錄換圖與雜湊；補拍不算一輪實作；門檻不放寬。
5. `shot.mjs` 與 `smoke.mjs` 等瀏覽器工具借用外部安裝的 playwright-core 與 Chrome，路徑用環境變數 `PW_DIR`（playwright-core 資料夾）與 `CHROME_PATH`（Chrome 執行檔）指定，或寫在專案根目錄被忽略的 `.local-paths.json`（見本檔第七節）；兩者都沒有時工具以結束碼 2 結束並印出設定方式；不必改工具檔。

### 指令

改前與改後各自用乾淨的原始碼樹供站（改前樹放在被忽略的目錄，例如 `shots/base-src`，由 `git archive <commit>` 解出）：

```
(cd shots/base-src && PORT=8941 node tools/dev-server.mjs) &
PORT=8942 node tools/dev-server.mjs &
node tools/platform/shot.mjs --url http://127.0.0.1:8941/web/ --out shots/ctl-new --jobs 1
node tools/platform/shot.mjs --url http://127.0.0.1:8942/web/ --out shots/head-new --jobs 1
node tools/platform/check_shot_states.mjs --ctl shots/ctl1,shots/ctl2,shots/ctl3,shots/ctl4,shots/ctl-new --head shots/head-new --work shots/cmp-new
```

`--ctl` 是逗號分隔的對照組目錄；`--work` 是比對的工作目錄。拍完停止兩個伺服器。

## 三、遠端防護與 workflow 檢查

1. 會組出遠端指令的只有 `tools/setup/cloud.mjs`；所有外部指令只經 `tools/setup/runner.mjs`。測試、模擬與試跑一律使用注入的替身或 `record:` 模式，不 spawn 遠端行程。
2. 靜態檢查 workflow。`create-city.yml` 在私人維護 repo 目前放在非執行位置 `templates/city-kit/workflows/create-city.yml`（公開 repo 匯出時才落到 `.github/workflows/create-city.yml`）；舊位置 `.github/workflows/create-city.yml` 仍列為候選；測試與匯出工具一律經 `tools/setup/workflow_path.mjs` 依序找第一個存在的檔（兩處都沒有時報錯並列出兩個路徑），下列指令的 `<create-city.yml 的路徑>` 填實際位置：

   ```
   node tools/setup/check_workflow.mjs <create-city.yml 的路徑>
   ```

   預期輸出「workflow 靜態檢查通過：…（10 步，uses 皆釘 SHA 且屬於 3 個已用 SHA）」，結束碼 0；違反規則時逐條印出並 exit 1。
3. 本機模擬 workflow（不連雲端、不建立資源，遠端指令只記錄）：

   ```
   node tools/setup/sim_workflow.mjs --workflow <create-city.yml 的路徑> --tree <暫存目錄> --python <python 路徑> --input city=<代號>
   ```

   其他選項（`--new-city`、`--clean-products`、`--site-api`、`--expect-fail`）見檔頭說明。模擬開始前會先以同樣的啟動方式執行 `npx --version` 當探針，必須被攔截（exit 97、紀錄 1 行），否則中止。
4. 模擬或試跑啟動子行程時，環境加 `npm_config_offline=true`、`npm_config_registry=http://127.0.0.1:9/`，並在 PATH 最前面放 `tools/setup/fixtures/no-remote/`：

   ```
   export PATH="$PWD/tools/setup/fixtures/no-remote:$PATH" npm_config_offline=true npm_config_registry=http://127.0.0.1:9/
   npx --version
   ```

   預期第二行被攔截，輸出「遠端指令被攔截（no-remote）：npx --version」，結束碼 97。

## 四、關卡三：逐位元組與邏輯等價

| 對象 | 方法 | 判定 |
|---|---|---|
| 基準站受保護檔 | `git diff --name-only <起點 commit> -- web data site.config.json cities/kaohsiung` | 輸出只能是允許清單（後台三檔 `web/js/admin.js`、`web/js/admin-setup.js`、`web/admcenter/admin.css`），其餘為空 |
| 頁尾與 manifest 單一來源 | `node tools/platform/build_brand.mjs --check` | exit 0 |
| 基準站組站恆等 | `node tools/platform/build_city.mjs --city cities/kaohsiung --out shots/kh-city` 後執行 `diff -r web shots/kh-city/web` | 無輸出 |
| 產生檔 | `node tools/platform/build_site.mjs --check`、`node tools/platform/build_city_js.mjs --check`、`node tools/platform/build_items.mjs --check` | 全部 exit 0（輸出「一致」） |
| 部署產物 | 同日以 `node tools/deploy/build_dist.mjs` 建改前樹與改後樹的 `dist/`，以 `node tools/platform/regen.mjs --mask-dates <目錄>…` 遮蔽日期後 `diff -r` | 無輸出（後台三檔除外） |
| 資料流程產物 | `node tools/platform/regen.mjs --src . --raw data/raw --out shots/py-new --with-publish`，再 `node tools/platform/regen.mjs --diff <基準 manifest> shots/py-new/manifest.json` | exit 0（「manifest 相同」）。單次約 15 分鐘 |
| 城市字面值 | `node tools/platform/scan_city.mjs --max 0` | exit 0。禁止用 `\u` 跳脫、字串拼接等寫法迴避掃描 |

## 五、回歸組（每次修改後跑）

```
node --test tools/auth/test_auth_core.mjs tools/fallback/test_fallback.mjs tools/poi/test_draw_core.mjs tools/poi/test_hours_core.mjs tools/quiz/test_stamps.mjs tools/routes/test_route_pins.mjs tools/routes/test_stop_aliases.mjs tools/stamps/test_route_cert.mjs tools/stamps/test_visits_core.mjs tools/transit/test_live.mjs tools/visit/test_visit_core.mjs tools/weather/test_weather.mjs
node tools/transit/check_bridge_clearance.mjs && node tools/transit/check_trains.mjs && node tools/routes/check_routes.mjs && node tools/routes/check_stamp_routes.mjs
(cd worker && node --test test/*.test.mjs)
node tools/platform/check_engine.mjs && node tools/platform/check_items.mjs && node tools/platform/build_site.mjs --check && node tools/platform/build_items.mjs --check && node tools/platform/build_city_js.mjs --check && node --test tools/platform/test_*.mjs tools/layout/test_*.mjs
node --test tools/setup/test_*.mjs
node tools/platform/scan_city.mjs --max 0
```

注意：Node 24 的 `node --test` 不接受目錄參數（`node --test tools/setup/` 會被當成模組路徑而失敗），一律用檔案萬用字元 `test_*.mjs`。`npm run test:setup` 等同第五行。

已知既存失敗：`tools/routes/test_check_itineraries.mjs` 在目前基準上失敗，與 setup 相關的修改無關，不在回歸組內。

## 六、修改規則檔與備份

1. 修改既有檔前先建立備份：`<檔>.bak-YYYYMMDD`；同名備份已存在時依序用 `…b`、`…c`，絕不覆寫既有備份。`.gitignore` 已含 `*.bak-*`。
2. 備份不要留在 `web/` 或 `data/`（組站會檢查來源是否多出檔案），移到被忽略的 `shots/` 下。
3. 每個步驟完成後提交一次，訊息寫清楚改了什麼與驗證結果。

## 七、公開 repo 的維護者

公開版是從作者的維護 repo 匯出的單一快照，不含作者機器上的被忽略檔，所以第一次維護前要自行準備下列基準。

### 借用外部套件的路徑

截圖與瀏覽器驗收工具借用外部安裝的 playwright-core 與 Chrome；部分測試借用 js-yaml 與 Python。路徑不寫在程式裡，依序從下列來源讀取，皆無則回傳空值：

1. 環境變數：`PW_DIR`（playwright-core 資料夾，內含 `package.json`）、`CHROME_PATH`（Chrome 執行檔）、`KHMAP_JSYAML`（js-yaml 資料夾）、`PYTHON`（Python 執行檔）。
2. 本機設定檔：環境變數 `KHMAP_LOCAL_PATHS` 指定的檔；未設時為專案根目錄的 `.local-paths.json`（已列入 `.gitignore`，不提交）。格式為 JSON，鍵名同上列環境變數：

```
{
  "PW_DIR": "<playwright-core 資料夾>",
  "CHROME_PATH": "<chrome 執行檔>",
  "KHMAP_JSYAML": "<js-yaml 資料夾>",
  "PYTHON": "<python 執行檔>"
}
```

缺少某個值時：需要它的瀏覽器工具以結束碼 2 結束並印出設定方式；需要它的測試（js-yaml 交叉比對、群島城市段）略過並說明原因。設定環境變數 `KHMAP_REQUIRE_EXTERNAL=1` 後，缺值的測試改為失敗，維護者回歸時應設定。

### 截圖基準與資料流程基準

1. 截圖基準：第二節的門檻需要「改前」截圖對照組。公開版不附任何截圖；第一次修改前，先用乾淨的原始碼樹拍 4 輪以上改前截圖（拍攝規則同第二節），放在被忽略的 `shots/` 下。
2. 資料流程基準：`tools/platform/regen.mjs` 以同一組輸入重建 Python 與 Node 產物並逐位元組比對。公開版不附 `data/raw`（OSM 原始下載），第一次維護前以 `tools/geo/fetch_osm.py` 自行抓取，再以 `--python <路徑>` 指定 Python 執行 regen；來源缺少選填的頂層目錄時會略過並記入 manifest，兩個 manifest 的略過清單不同時 `--diff` 視為差異。
3. 改前基準 commit 不隨附：`tools/platform/test_city_strings.mjs`、`test_city_worker.mjs`、`test_build_city_js.mjs` 原本以私人 repo 的 commit `544f554`（第 5 階段改前版本）當比對基準，公開 repo 沒有該 commit。基準不存在時（`git cat-file -e 544f554^{commit}` 失敗），前兩支整檔略過並印出說明，第三支只略過比對改前原始碼的 2 個案例；設 `KHMAP_REQUIRE_EXTERNAL=1` 時改為失敗。在公開 repo 要恢復這些比對，需自行取得含該版本的歷史，或以現行輸出重新建立基準後改寫 `BASE`。`tools/platform/regen.mjs --snapshot` 的預設 `--ref` 同為該 commit，公開 repo 請明確傳入自己的 `--ref`。
4. `data/raw` 與研究工作檔不隨附：高雄範例無法從原始資料完整重建，只能就現有成品修改；新城市請走第三型手冊，原始資料會在你的機器上產生。
