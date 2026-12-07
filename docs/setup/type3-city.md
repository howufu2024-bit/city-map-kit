# 第三型：旅遊地圖換城市

為自己的縣市做 3D 旅遊美食地圖：真實的海岸與道路地形（來自 OpenStreetMap）、自動分島、景點與美食（由你或 AI 助理依來源研究後寫成研究檔）、可選的登入與後台。選項為 `npm run setup` 第一題的 4「旅遊地圖換城市」。入口與共同準備見 [SETUP.md](../SETUP.md)。

本專案已用「連江縣」（馬祖）走過整條流程；合併模式（`merge`，整個縣市合成一塊，適合沒有離島的縣市）尚未經過實際試點。GitHub 雲端路徑尚未用全新帳號驗收（待站長親自驗收），本機路徑已逐條實跑。

整體分三段，每段做完都能停下：

| 段 | 做什麼 | 誰做 |
|---|---|---|
| 第一段 | 建立城市包，抓 OSM、算分島、產生場景與 OSM 候選景點 | `npm run setup`（自動） |
| 第二段 | 景點研究檔 | 你或 AI 助理，口令見 [CITY-PLAYBOOK.md](../CITY-PLAYBOOK.md) |
| 第三段 | 依研究檔產生景點與組站，本機預覽 | `npm run setup -- --resume`（自動） |

本手冊與 `npm run setup` 的輸出用同一套編號：「第一段完成」「第三段完成」；第二段是人工寫研究檔，不會輸出「第二段完成」。[CITY-PLAYBOOK.md](../CITY-PLAYBOOK.md) 的「第一段：分島微調」做在本手冊第一段之後（步驟 5），「第二段：景點研究」就是本手冊的第二段；它結尾的「主題路線」是另一項選用的草稿，不屬於這三段。

## 本機路徑

全程不需要雲端帳號。第一段需要連網（抓 OpenStreetMap），第二段與第三段不需要。每個新開的終端機視窗，都要先 `cd` 到專案根目錄再執行本手冊的指令；指令找不到答案檔或 `cities/<id>` 時，先確認目前所在目錄。

### 步驟 0：準備環境

依 [SETUP.md](../SETUP.md) 第二節裝好 Node、Python 與兩個 Python 套件，確認 `curl --version` 可用。指定 Python（擇一，優先順序為 `--python` 參數、環境變數 `PYTHON`、`python`）：

- macOS、Linux、Git Bash：`export PYTHON=".venv/bin/python"`
- Windows PowerShell：`$env:PYTHON = ".venv\Scripts\python.exe"`

路徑含空格時，整個值要用引號包住（上面兩行的引號就是為此；沒有引號時 shell 會在空格處切開）。設定只對目前的終端機視窗有效，新開視窗要重設；未設定且沒有 `--python` 時，使用 PATH 上的 `python`。

缺套件時第一個用到 numpy 或 shapely 的步驟會失敗，訊息含 `ModuleNotFoundError: No module named 'numpy'`，並印出該步驟的重跑指令；安裝套件或設定 `PYTHON` 後重跑即可。

### 步驟 1：查 OSM 的行政區名稱與層級

答案檔要填四個 OSM 資料，查法：

1. 開 https://www.openstreetmap.org/ ，搜尋你的縣市，點進搜尋結果的行政區邊界頁面（網址形如 `…/relation/<編號>`）。
2. 頁面左側的標籤表裡：`name` 就是 `osm_area` 要填的名稱（必須與 OSM 的 `name` 完全相同，包含「縣」「市」），`admin_level` 就是 `city_level`。
3. 再點進該縣市底下任一個鄉鎮區，同樣看它的 `admin_level`，就是 `district_level`。

已知值（本專案實查）：

| 城市 | `osm_area` | `city_level` | `district_level` | 行政區 |
|---|---|---|---|---|
| 高雄市 | 高雄市 | 4 | 7 | 區 |
| 連江縣 | 連江縣 | 4 | 8 | 鄉 |

其他縣市請照上面的查法自己確認，不要猜；填錯時第一段會抓不到行政區，訊息為「OSM 快取內沒有任何行政區…，請檢查 osm.area、city_level、district_level」。

### 步驟 2：寫答案檔

在專案根目錄建立 `answers-city.json`（以下用連江縣當範例；`id` 是你的城市代號）：

```json
{
  "type": "city",
  "site": {
    "id": "my-lienchiang",
    "name": { "zh": "連江縣", "en": "Lienchiang County" },
    "url": "",
    "api": "",
    "color": "#4fb3d9"
  },
  "city": {
    "osm_area": "連江縣",
    "city_level": 4,
    "district_level": 8,
    "mode": "archipelago",
    "anchor": "南竿鄉",
    "address_prefix": "連江縣"
  }
}
```

| 欄位 | 必填 | 說明 |
|---|---|---|
| `site.id` | 是 | 城市代號，規則與保留代號見 [SETUP.md](../SETUP.md) 第二節第 4 點。城市資料會放在 `cities/<id>/` |
| `site.name.zh`、`site.name.en` | 是 | 城市中英文名 |
| `site.url` | 是 | 站台網址；本機先填空字串 |
| `site.api` | 否 | 資料代理網址；空字串代表純靜態站（登入、即時資料、串門子全部關閉）。需要登入再依 [keys.md](keys.md#password) 補 |
| `site.color` | 否 | 品牌色 `#rrggbb`；同時用來產生站台圖示 |
| `city.osm_area` | 是 | 步驟 1 查到的 `name` |
| `city.city_level`、`city.district_level` | 是 | 步驟 1 查到的 `admin_level`，2 至 11 的整數 |
| `city.mode` | 是 | `archipelago`（各島分開，一鄉一島，適合有離島的縣市）或 `merge`（相鄰行政區合併成 4 至 12 座島） |
| `city.anchor` | `archipelago` 必填 | 主島所在的鄉鎮，其他島以它為基準排列 |
| `city.address_prefix` | 是 | 地址開頭，例如 `連江縣`；研究檔的每個地址都要包含它 |

不要照抄範例的代號 `my-lienchiang` 去做別的城市；換城市時，名稱、層級、錨點、前綴都要改。

### 步驟 3：dry-run

```
npm run setup -- --answers answers-city.json --dry-run
```

預期輸出（結束碼 0，沒有寫任何檔、沒有啟動子行程）：

```
（--dry-run：不寫任何檔、不啟動任何子行程）
將寫入的檔：
  cities/my-lienchiang/city.config.json
  cities/my-lienchiang/site.config.json
  cities/my-lienchiang/data/legal/privacy.zh.md
  …（共 9 行，含 data/raw/osm、data/geo、data/poi/candidates.json）
將執行的本機指令：
  <python> tools/geo/fetch_osm.py --only county
  <python> tools/geo/fetch_osm.py
  <python> tools/geo/build_geo.py
  <python> tools/geo/propose_groups.py
  <python> tools/geo/build_scene.py
  <python> tools/poi/osm_candidates.py
將執行的雲端指令（交由 cloud.mjs 或手冊處理，本工具不執行）：
  node tools/setup/cloud.mjs plan --city cities/my-lienchiang
```

### 步驟 4：第一段（建立城市包並抓資料）

```
npm run setup -- --answers answers-city.json
```

預期輸出依序出現下列幾段（結束碼 0；Overpass 需要連網，請求之間至少間隔 2 秒，失敗會自動換備用端點）。耗時視端點狀況而定：順利時約 5 至 15 分鐘；端點壅塞時，單條查詢最多嘗試 6 次，每次失敗後依 5、15、30、60、60 秒的順序等候再換端點。端點立刻回錯（502、連線被拒）時，約 3 分鐘就以 giving up 整段放棄；端點每次都等滿 300 秒才逾時，約 33 分鐘後放棄（見下方「等待多久、何時算失敗」），下面範例的耗時是順利時的樣子。`fetch_osm` 步驟每條查詢開始與結束各印一行進度（英文，耗時與嘗試次數都在行內），所以等待時看得到程式在做什麼：

```
已建立城市包：
  cities/my-lienchiang/city.config.json
  …
執行 fetch_osm（縣界）
[fetch_osm] county start (tries up to 6, per-try timeout 300s)
[fetch_osm] county done: ok, 1 elements, 41.2s, tries=1
執行 fetch_osm（其餘查詢）
[fetch_osm] coastline start (tries up to 6, per-try timeout 300s)
[fetch_osm] coastline done: ok, 612 elements, 96.5s, tries=1
…（water、roads_main、districts、islands 同樣各兩行）
執行 build_geo
執行 propose_groups
groups.json：4 組、8 區 -> …
執行 build_scene
archipelago: 島 4、區 8、道路段 56，錨點 南竿鄉（南竿）
執行 osm_candidates
candidates 307 -> …
第一段完成：地理資料、場景與 OSM 候選景點已產生。
尚無景點研究檔：請依 docs/CITY-PLAYBOOK.md 第二段產出 cities/my-lienchiang/data/poi/research/<檔>.json 並 commit，再重新執行；本次已產生地理資料與 OSM 候選景點（data/poi/candidates.json）
```

（連江縣的島數、區數與候選景點數取自實跑；其他城市的數字不同。）這一步產生：

| 路徑 | 內容 |
|---|---|
| `cities/<id>/city.config.json` | 城市設定；`osm.bbox`、`bounds`、`origin`、`admin.districts` 由程式回填 |
| `cities/<id>/site.config.json` | 站台設定（站名、頁尾只有 OSM 授權、模組） |
| `cities/<id>/data/legal/` | 法律條款範本，含「【待填：…】」佔位符，見下方「法律條款」 |
| `cities/<id>/data/raw/osm/` | OSM 原始快取（被 `.gitignore` 忽略，不會進 repo） |
| `cities/<id>/data/geo/` | 地理資料；`groups.json` 是自動分島結果，可手動微調 |
| `cities/<id>/data/poi/candidates.json` | OSM 候選景點（只有名稱與座標，沒有描述） |

城市包已存在時（`cities/<id>/city.config.json` 存在），答案檔路徑會以 exit 1 保護你的手工調整：「城市包已存在：…（保護手工調整；要覆寫設定檔請加 --force，data/ 不受影響）」。要重跑第一段而不動設定，用：

```
npm run setup -- --type city --city cities/<id> --pipeline-only
```

已存在的 OSM 快取不會重抓（輸出 `skip …`）。

#### 等待多久、何時算失敗

Overpass 是公用服務，速度不固定：連江縣實測縣界（`county`）約 4 分鐘，`roads_main` 在網路不佳時超過 10 分鐘仍沒有回應。判準如下：

| 項目 | 數值與處理 |
|---|---|
| 單次嘗試逾時 | 300 秒（環境變數 `OVERPASS_MAX_TIME` 可調，單位秒）。逾時算該次失敗，自動換下一個備用端點 |
| 單次失敗後的等候 | 依序 5、15、30、60、60 秒（指數退避，第 6 次失敗後不再等；環境變數 `OVERPASS_BACKOFF` 可改，逗號分隔的秒數）。每次請求前另有 2 秒間隔 |
| 單條查詢上限 | 最多 6 次嘗試；端點立刻回錯時約 3 分鐘用完，每次都等滿逾時則約 33 分鐘；6 次都失敗時印 `giving up on <名稱>` 並以非 0 結束，這才是真正的失敗 |
| 何時可以中斷 | 看到同一條查詢連續 3 次 `try N failed`，且原因是 502、Gateway Timeout 或逾時，就是端點壅塞，可以按 Ctrl+C 中斷，不必等滿 6 次。另一種情形：同一條查詢的 `start` 之後超過 15 分鐘沒有 `done` 也沒有 `try N failed`，同樣中斷 |
| 中斷或看到 `giving up` 之後 | 兩條路擇一，看到 `giving up` 時不必再重跑：（1）改用離線快取（下一段）；（2）換時段重跑第一段（建議避開台灣時間白天高峰，指令見上），已抓好的查詢會印 `skip`，只重抓缺的。換時段重跑仍失敗，再走（1）。失敗訊息印的重跑指令可直接照抄（`npm run setup -- --type city --city cities/<id> --pipeline-only`，Python 以環境變數 `PYTHON` 指定，見步驟 0） |

想讓程式更快放棄卡住的端點、換下一個：縮短單次等待，例如（Git Bash）`OVERPASS_MAX_TIME=120 npm run setup -- --type city --city cities/<id> --pipeline-only`，PowerShell 先 `$env:OVERPASS_MAX_TIME = "120"`。要指定別的 Overpass 端點，設 `OVERPASS_ENDPOINTS`（逗號分隔的完整網址，依序輪換），例如 `https://overpass.kumi.systems/api/interpreter`。

**端點壅塞時 setup 會在數分鐘內就放棄**：6 次嘗試的等候合計只有 170 秒，所以端點持續回 502 時，一條查詢約 3 分鐘就印 `giving up on <名稱>` 並結束，不是卡住。這時的補救順序：

1. 記下訊息裡的查詢名稱（例如 `roads_main`），過幾分鐘後用 `fetch_osm.py --only <名稱>` 只補抓這一條（指令見下一段）。
2. 缺的查詢都補齊後，用 `--pipeline-only` 續跑，已抓好的查詢會印 `skip`：`npm run setup -- --type city --city cities/<id> --pipeline-only`。

只重抓單一條查詢（不用跑完整第一段）：

```
CITY_DIR=cities/<id> python tools/geo/fetch_osm.py --only roads_main
```

PowerShell 寫法：`$env:CITY_DIR = "cities/<id>"; python tools/geo/fetch_osm.py --only roads_main`（Python 換成自己的路徑）。`--only` 可接逗號分隔的多個名稱；`county` 以外的查詢需要 `city.config.json` 的 `osm.bbox` 已回填（第一段抓完縣界後就會寫入）。要看每條查詢的內容：`python tools/geo/fetch_osm.py --print-queries`（不連網）。

#### 離線快取：沿用別處抓過的 OSM 檔

沒有任何端點可用時，把同一城市先前成功抓過的 OSM 原始檔放進 `cities/<id>/data/raw/osm/`（沒有這個資料夾就先建立），再重跑第一段，已有的檔會被跳過。第一段需要的檔名固定，共 7 個（`archipelago` 模式；`merge` 模式沒有 `islands.json`，共 6 個）：

| 檔名 | 來源 |
|---|---|
| `county.json`、`coastline.json`、`water.json`、`roads_main.json`、`districts.json`、`islands.json` | `fetch_osm.py` 的六條查詢（`osm.queries`） |
| `poi_candidates.json` | `tools/poi/osm_candidates.py` 的候選景點查詢 |

一般使用者手上沒有這些檔時，沒有現成的下載點；`data/raw` 被 `.gitignore` 忽略，不在 repo 裡，所以乾淨的 clone 不會有。快取檔是 Overpass 的回應 JSON，不要手改。

#### 沒有快取時的退路

1. 換時段重跑：避開台灣時間白天高峰（例如清晨或深夜）再執行第一段，已抓好的查詢會 `skip`，只重抓缺的。
2. 逐條單獨重抓：用上面的 `fetch_osm.py --only <名稱>`，一次只抓一條，壅塞時比整段重跑更容易成功；也可用 `OVERPASS_MAX_TIME`、`OVERPASS_ENDPOINTS` 換端點。
3. 請有該城市快取的人複製給你。
4. 「離線快取下載包」（例如 Release 附件）目前未提供，是否提供、由誰維護，列為待維護者決定；本專案沒有任何資料下載點，不要自行從不明來源取得快取檔。

### 步驟 5：檢查分島（選做，建議）

打開 `cities/<id>/data/geo/groups.json`：`groups` 是島（一鄉一島），`members` 是島內的塊；`pieces[].en` 是各塊英文名。確認分法合理後，要微調就直接改 `members` 與 `pieces[].name`。改完不用另外重建，步驟 7 的第三段會依最新的 `groups.json` 重建場景。AI 助理協助分島的口令見 [CITY-PLAYBOOK.md](../CITY-PLAYBOOK.md) 第一段。

改完 `groups.json` 後，用 [SETUP.md](../SETUP.md) 第二節第 3 點的 JSON 驗證指令確認輸出 `VALID`。

英文島名：群島模式的塊英文名只取自 `city.config.json` 的 `layout.piece_en`；未列者會顯示成「<鄉英文名> <面積排名>」這種占位名，例如連江縣會出現 `Nangan 1`、`Beigan 2`。不填也能跑，只影響英文版（`?lang=en`）的島名牌，中文版與所有檢查不受影響；要正式上線英文版再填。填法：在 `city.config.json` 的 `layout.piece_en` 加「塊中文名: 英文名」，例如 `"piece_en": { "南竿": "Nangan", "北竿": "Beigan" }`，存檔後重跑第三段（步驟 7），在英文版地圖確認島名牌。馬祖的完整範例在 `cities/matsu/city.config.json`。請填政府機關公布的官方拼法並記下來源。研究檔的 `island` 若用了來源的別稱（例如把兩個島的景點都寫成同一個別名），在 `layout.piece_aliases` 設定「塊名: [別稱…]」，研究檔不必改。

### 步驟 6：寫景點研究檔

放一個檔到 `cities/<id>/data/poi/research/<名稱>.json`（只能有一個研究檔；有兩個以上時第三段會 exit 1 並要求合併）。格式與來源規則見 [CITY-PLAYBOOK.md](../CITY-PLAYBOOK.md) 第二段。規模：20 至 30 筆，景點（`spot`）至少 14、美食（`food`）至少 4，每個鄉至少 3 筆。

存檔後，用 [SETUP.md](../SETUP.md) 第二節第 3 點的 JSON 驗證指令檢查研究檔，輸出 `VALID` 再往下。

只想先看到地圖時，用草稿模式：研究檔放幾筆即可，下一步加 `--draft`（逐筆欄位、個資、來源網址檢查仍然做，只略過數量與分布檢查）。草稿的來源可以用 OSM 物件頁（網址形如 `https://www.openstreetmap.org/node/<編號>`，`confidence` 標 `medium`；頁面是 JavaScript 外殼，用 curl 只讀得到外殼，內容以 `candidates.json` 的標籤為準），但正式上架前必須換成可查證的官方網頁或媒體來源。

### 步驟 7：第三段（產生景點並組站）

```
npm run setup -- --type city --city cities/<id> --resume
```

草稿模式加 `--draft`。預期輸出依序出現（結束碼 0，連江縣實跑約 36 秒）：

```
執行 check_research
OK 25 筆
執行 seed_from_research
執行 build_scene（依種子更新景點數）
執行 place_poi
執行 build_decor
執行 build_walknet
執行 build_items
執行 build_city
已寫入 cities/<id>/expect.json
第三段完成。本機預覽與驗收：
  ROOT=dist-city/<id> PORT=<埠> node tools/dev-server.mjs
  node tools/platform/accept_city.mjs --url http://127.0.0.1:<埠>/web/ --expect cities/<id>/expect.json --shots shots/<id>
```

（草稿模式的第二行改為「草稿模式：略過數量與分布檢查」與 `OK 3 筆` 之類的筆數。）輸出的組站目錄是 `dist-city/<id>/`（被忽略，不進 repo），內有 `web/` 與 `data/`。`data/geo/road-en.json`（英文路名）若不存在，這一步與第一段會自動補一個空的（`{"version":1,"system":"OSM name:en","names":{}}`），避免瀏覽器讀不到檔而回 404；要有英文路名，之後自行填進 `names`。

#### 步行路網的警示與它的意義

景點很少（草稿模式尤其明顯）或小島上的景點，`build_walknet` 會印出下面幾種訊息之一或數種，結束碼仍是 0，不是錯誤：

| 訊息 | 意義 | 影響 |
|---|---|---|
| `連通修補：…；無法修補 N 處` | 路網裡有幾小塊道路和主路網不相連（例如小島、海岸或景點佔地圍起來的角落），程式嘗試接上但接不上 | 只影響那幾小塊 |
| `連通修補後留下 N 個口袋節點` | 上述接不上的小塊的節點數。口袋節點留在路網裡當踏腳石，但不給任何景點停靠點 | 旅客不會被困在裡面 |
| `沒有停靠點的景點：…`（列出景點代號） | 景點接在無法修補的小塊裡，或離主路網 1.5 單位以上（常見於離島的小島），沒有步行停靠點 | 這些景點仍顯示在地圖上、點了照常開卡；只是不會出現在旅客的步行動線與路線推薦裡 |

這些警示不影響瀏覽。第 5 階段對馬祖實測：5 處無法修補、6 筆沒有停靠點的景點，25 筆景點逐一開卡全部成功，主控台無錯誤，畫面持續出幀；離線模擬 18 位旅客走 3600 秒，無錯誤、無無限迴圈。真正的錯誤是出現 `步驟「build_walknet」失敗（結束碼 N）`。

常見失敗：

| 訊息 | 原因與處理 |
|---|---|
| `第 N 筆 …：island「…」不是任一塊名或別名的子字串，也不含任一塊名或別名（塊：…）` | 研究檔 `island` 不在分島結果裡。改成塊名，或在 `layout.piece_aliases` 登記別稱 |
| `總數 N 不在 20 至 30`、`景點（spot）N 筆，至少 14` 等 | 研究檔數量不足或過多。補齊，或先用 `--draft` |
| `研究檔有 N 個（…）：seed_from_research 一次只吃一個研究檔` | 合併成一個檔 |
| `尚無景點研究檔：…` | 還沒放研究檔；本訊息以 exit 0 結束，是提示不是錯誤 |
| `expect.json 已存在，保留：…` | 提示，不是錯誤。換了研究檔後要讓 `expect.json` 跟著更新，加 `--force` 重跑第三段 |
| `build_walknet` 印出「無法修補」「口袋節點」「沒有停靠點的景點」 | 警示，不是錯誤，結束碼 0，不影響瀏覽，說明見本步驟上方「步行路網的警示與它的意義」 |
| `ModuleNotFoundError: No module named 'numpy'` | 見步驟 0 |
| `步驟「…」失敗（結束碼 N）。排除原因後可重跑：…` | 任何一步失敗都會停下並印出該步驟的重跑指令；排除原因後先執行該指令確認，再重跑第三段 |

### 步驟 8：本機預覽

在另一個終端機視窗（先 `cd` 到專案根目錄）：

```
ROOT=dist-city/<id> PORT=8973 node tools/dev-server.mjs
```

PowerShell：`$env:ROOT = "dist-city/<id>"; $env:PORT = "8973"; node tools/dev-server.mjs`。要放到背景再停止，寫法（含 Windows 的 `Stop-Process` 與 `taskkill`）見 [SETUP.md](../SETUP.md) 第二節第 3 點。啟動訊息印出的 `http://127.0.0.1:8973/web/` 在這一型就是首頁。

用瀏覽器開 `http://127.0.0.1:8973/web/`。三維畫面的程式庫從 `cdn.jsdelivr.net` 載入，瀏覽器需要連網。沒有瀏覽器時，做結構檢查：

```
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8973/web/
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8973/data/geo/scene.json
node -e "fetch('http://127.0.0.1:8973/data/items.json').then(r=>r.json()).then(j=>console.log(j.items.length))"
```

預期前兩行 `200`，第三行輸出研究檔的筆數（例如 `25`）。結束後在伺服器視窗按 Ctrl+C。

有 Chrome 與 playwright-core 時，用瀏覽器自動驗收（島數、歸屬、景點數、開卡、截圖）：

```
node tools/platform/accept_city.mjs --url http://127.0.0.1:8973/web/ --expect cities/<id>/expect.json --shots shots/<id>
```

這個工具借用外部安裝的 playwright-core 與 Chrome，路徑用環境變數指定，或寫在專案根目錄被忽略的 `.local-paths.json`（JSON，鍵名同環境變數，詳見維護者手冊第七節），不必改工具檔：沒有預設值，兩者都沒有時工具以結束碼 2 結束。

| 環境變數 | 內容 | 本機設定檔的鍵 |
|---|---|---|
| `PW_DIR` | playwright-core 資料夾（內含 `package.json`） | `.local-paths.json` 的 `PW_DIR` |
| `CHROME_PATH` | Chrome 執行檔 | `.local-paths.json` 的 `CHROME_PATH` |

Git Bash：`PW_DIR=/你的路徑/node_modules/playwright-core CHROME_PATH="/c/Program Files/Google/Chrome/Application/chrome.exe" node tools/platform/accept_city.mjs …`；PowerShell：先 `$env:PW_DIR = "你的路徑/node_modules/playwright-core"; $env:CHROME_PATH = "…/chrome.exe"`。找不到時以結束碼 2 結束，並印出目前使用的兩個路徑與設定方式。`shot.mjs`、`accept_islands.mjs` 等同類工具用同樣兩個變數。全部符合為 exit 0 並輸出一行 JSON 摘要，不符為 exit 1，`mismatch` 欄列出每一項。

怎麼看結果：

- 截圖檔名固定以 `matsu-` 開頭（例如 `matsu-desktop-overview.png`），這是工具內的固定字串，與你的城市代號無關，不代表用錯資料；截圖都寫在你指定的 `--shots` 目錄。
- `expect.json` 是第三段依 `groups.json` 自動推出的預期值：島（鄉）名單、各島含哪些塊、島數 `islandCount`、塊數 `districtCount`、景點數下限、主控台錯誤與 HTTP 錯誤數為 0。桌機全景落在鄉名牌還是區名牌，取決於場景大小，無法預先推出，所以新城市的 `expect.json` 不含 `overviewIsles`，驗收只檢查「全景有名牌可看、顯示的鄉名牌都在島名單內且在畫面內」。要像馬祖一樣嚴格檢查，自己在 `expect.json` 加 `"overviewIsles": <全景要顯示的鄉名牌數>`。
- `expect.json` 已存在時，第三段不會覆寫（保護你的手調）；換了分島或研究檔後要重新推導，第三段加 `--force`。
- 組站的 `data/geo/road-en.json` 由程式補齊，不再出現 404；若仍有 `HTTP >= 400` 的項目，`bad` 欄會列出網址，先確認伺服器 `ROOT` 指到 `dist-city/<id>`。

### 步驟 9：把城市包提交進自己的 repo

`cities/<id>/` 是你的工作成果，提交它（`data/raw` 已被忽略）：

```
git add cities/<id>
git commit -m "新增城市 <id>"
```

提交與推送由你決定；本專案的工具不會替你推送。

## 法律條款

`cities/<id>/data/legal/` 的四份條款是範本，含「【待填：…】」佔位符（營運者、聯絡信箱、管轄法院等）。範本由基準站條款去除營運者、網域、信箱與管轄法院後改寫，未經法律專業審閱，站長必須自行確認內容符合自己的情況與當地法規。城市站目前不產生條款頁面與 SEO 靜態頁（已知限制）；條款檔用於你自己的站台頁面或後台提示。`npm run doctor` 會列出仍含佔位符的檔案。

## 架好之後檢查

```
npm run doctor -- --city cities/<id>
```

這個指令只讀本機檔、不啟動任何子行程、不連網，且只輸出鍵名與狀態，絕不輸出金鑰或網址的值。預期輸出分段：

```
站台：<id>

模組狀態：
  [啟用] api　資料 API（Worker、資料庫、快取）
  [未啟用] password　帳號密碼登入
  …
城市功能：transit=關、weather=關、…
法律條款：4 份仍含「待填」佔位符（…）
開站清單（資料庫與手動項目需在後台確認）：
  [待辦] 站名、網址、城市名稱確認
  …
```

結束碼：0 正常（含「缺鍵」）；1 設定檔不合格；2 用法錯誤。選項：

| 選項 | 說明 |
|---|---|
| `--city cities/<id>` | 要檢查的城市；未指定時依根目錄 `site.config.json` 的 `id` 找 |
| `--site <檔>` | 站台設定檔；未指定時優先讀城市目錄內的 `site.config.json` |
| `--wrangler <檔>` | 資料代理設定檔；預設 `worker/wrangler.toml`（這是基準站的設定，新城市請指向 `dist-city/<id>/worker/wrangler.toml`） |
| `--dev-vars <檔>` | 本機 `.dev.vars`；預設 `worker/.dev.vars`，不存在時略過 |
| `--env-names A,B` | 宣告「這些鍵我已在雲端存好」 |
| `--json` | 以 JSON 輸出 |

`doctor` 看不到遠端 secret；權威狀態是後台「開站清單」分頁的功能狀態面板（有資料代理才有）。

## cloud.mjs 的三段式

`tools/setup/cloud.mjs` 是唯一會組出 Cloudflare 指令的程式，預設只印出，不執行：

```
node tools/setup/cloud.mjs plan --city cities/<id> [--site <檔>] [--write-local]
node tools/setup/cloud.mjs preflight --city cities/<id> [--site <檔>] [--dry-run] [--wrangler-login]
CLOUD_APPLY=1 node tools/setup/cloud.mjs apply --apply --city cities/<id> [--site <檔>] [--wrangler-login]
```

| 子命令 | 做什麼 | 需要帳號 |
|---|---|---|
| `plan` | 印出將執行的指令（`npx wrangler@4.153.0 …`），標註「未執行」。`--write-local` 另把資料代理與部署版面寫到 `dist-city/<id>/worker/`、`dist-city/<id>/deploy/`（本機檔，不呼叫外部指令） | 否 |
| `preflight` | 只檢查環境變數存在與格式、代號格式、保留代號衝突，不印值。`--dry-run` 只檢查代號與（若已設定）`SETUP_CODE` 長度 | 否 |
| `apply` | 真的建立 KV、D1、遷移、secret、部署。必須同時有 `--apply` 參數與環境變數 `CLOUD_APPLY=1`，缺一即拒絕 | 是 |

`plan` 的輸出範例（`site.config.json` 的 `api` 為空，純靜態站只有序 9、10）：

```
城市 my-lienchiang 的雲端指令計畫（只印出，不執行；site.config 的 api 為空，純靜態站只有序 9、10）：
9. 寫出 dist-city/my-lienchiang/deploy/（…）與 dist-city/my-lienchiang/wrangler.site.jsonc  （未執行）
10. npx wrangler@4.153.0 deploy --config dist-city/my-lienchiang/wrangler.site.jsonc  （未執行）
```

`api` 有網址時列出序 1 至 10：查與建立 KV（`<id>-cache`）、查與建立 D1（`<id>-db`）、寫資料代理目錄、套用遷移、存 `SETUP_CODE`（值由標準輸入傳入，不在指令列）、部署資料代理（`<id>-api`）、寫部署版面、部署網站（`<id>-map`）。KV 與 D1 的 id 在 `plan` 中以 `<KV_ID>`、`<D1_ID>` 佔位。

自訂網域：`site.config.json` 的 `url` 或 `api` 的主機不以 `.workers.dev` 結尾時，產生的設定檔會加 `routes`（`custom_domain = true`）：`url` 的主機寫進 `dist-city/<id>/wrangler.site.jsonc`（序 10 綁定），`api` 的主機寫進 `dist-city/<id>/worker/wrangler.toml`（序 8 綁定）。該網域必須已在執行 `apply` 的同一個 Cloudflare 帳號底下（Cloudflare 會替它建立 DNS 記錄與憑證）；`plan` 的序 8、10 會註明將綁定的網域。`url` 或 `api` 為空、或主機是 `.workers.dev` 時不加 `routes`，只用 workers.dev。

串門子名片：`site.config.json` 的 `modules` 含 `visit` 且 `api` 有值時，序 9 另寫 `dist-city/<id>/deploy/.well-known/khmap-card.json`（名冊登記時會讀它驗證）。欄位規則與高雄正式站同一份（`tools/deploy/visit_card.mjs` 的 `buildCardFromParts`）：`site_url` 為 `url` 的 origin（無結尾斜線）、`api_url` 為 `api`、站名取組站輸出的 `manifest.webmanifest`、景點數取城市 `data_dir` 下的 `poi/seed.json`、座標取 `card.center`。`modules` 不含 `visit` 時不寫名片；含 `visit` 但 `url` 為空或 `brand.color`、`card.center` 不合法時，`plan --write-local` 與 `apply` 以 exit 1 停止並說明原因。

本機沒有 API Token 時：先在終端機執行一次 `npx wrangler@4.153.0 login`（瀏覽器 OAuth 登入），之後 `preflight` 與 `apply` 加 `--wrangler-login`。加上後不檢查 `CLOUDFLARE_API_TOKEN`，`apply` 的第一步（序 0）先經 runner 執行 `npx wrangler@4.153.0 whoami`（唯讀），結束碼非 0 即停止並提示先執行 wrangler login；其餘閘門（`apply` 子命令、`--apply`、`CLOUD_APPLY=1`）與 `SETUP_CODE` 規則不變。`--wrangler-login` 只能搭配 `preflight` 與 `apply`。GitHub workflow 路徑仍需要 `CLOUDFLARE_API_TOKEN`。

資源沿用規則：`apply` 查到同名資源時，只有 `cities/<id>/cloud-state.json`（本工具建立資源後寫入的記錄）存在且記錄的 id 與查到的相同才沿用；否則停止並印出「已有同名資源 <名稱> 且不是本工具為此城市建立，停止」，不建立也不覆寫。

保留代號與衝突訊息：

| 保留代號 | 說明 |
|---|---|
| `khmap`、`khmap-api`、`khmap-db`、`khmap-directory`、`kh-travel`、`kh-travel-map`、`kaohsiung` | 上游正式站的資源與代號 |
| 專案內雲端設定檔的 `name` 與 `database_name` | 執行時讀取，一併比對 |

代號或衍生名稱（`<id>-cache`、`<id>-db`、`<id>-api`、`<id>-map`）撞名時，`setup` 與 `preflight` 輸出「代號 <id> 與既有資源名稱 <名稱> 衝突，請換一個代號」並 exit 1。

## GitHub 雲端路徑

需要 GitHub 與 Cloudflare 帳號。以下流程尚未用全新帳號驗收（待站長親自驗收）。流程是：在 GitHub 網頁上準備好城市設定，由 workflow 在 GitHub 的伺服器上抓資料、組站、部署，你不需要在本機安裝任何東西。

### 步驟 1：建立 repo 與三個 secret

1. 在專案頁按 Use this template，建立自己的 repo（公開或私有皆可，secret 都不會出現在紀錄裡）。
2. 依 [keys.md](keys.md#cloudflare) 建立 Cloudflare API Token 並取得 Account ID。
3. 自己產生 `SETUP_CODE`（至少 16 字元，見 [keys.md](keys.md#setup-code)），存進密碼管理器。
4. repo 的 Settings、Secrets and variables、Actions，New repository secret，建立下列三個，名稱大小寫照抄：

<!-- secrets:start -->

| Secret 名稱 | 內容 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API Token |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 帳號 ID |
| `SETUP_CODE` | 自己產生的至少 16 字元設定碼；workflow 只會把它交給 `cloud.mjs`，不會產生或顯示它 |

<!-- secrets:end -->

`SETUP_CODE` 不由 workflow 產生，也不顯示在執行摘要，所以 repo 公開也不會外洩。

### 步驟 2：在網頁上建立城市設定

workflow 只處理已經存在的 `cities/<id>/city.config.json` 與 `site.config.json`。兩種做法擇一：

1. 在本機執行本檔「本機路徑」步驟 2 至 4 產生 `cities/<id>/`，把 `cities/<id>/` 提交推送上 GitHub（`data/raw` 已被忽略，不會上傳）。這需要本機環境，但只做一次。
2. 直接在 GitHub 網頁上：Add file、Create new file，建立下列兩個檔案（路徑中的 `<id>` 換成你的代號）。這是連江縣（`archipelago` 模式）的範例，換城市時要改 `id`、名稱、`osm.area`、兩個層級、`layout.anchor`、`address_prefix`；`bbox`、`origin`、`bounds` 保持全 0、`admin.districts` 保持空陣列，程式會依 OSM 回填：

`cities/<id>/city.config.json`：

```json
{
  "version": 1,
  "id": "<id>",
  "name": "連江縣",
  "name_en": "Lienchiang County",
  "data_dir": "data",
  "osm": {
    "area": "連江縣",
    "city_level": 4,
    "district_level": 8,
    "bbox": [0, 0, 0, 0],
    "queries": ["county", "coastline", "water", "roads_main", "districts", "islands"],
    "road_classes": "^(primary|secondary|tertiary|unclassified)$"
  },
  "origin": [0, 0],
  "timezone": "Asia/Taipei",
  "address_prefix": "連江縣",
  "bounds": [0, 0, 0, 0],
  "admin": { "district_suffix": "", "district_suffix_en": "", "districts": [] },
  "layout": { "mode": "archipelago", "anchor": "南竿鄉", "sea_gap": 4, "min_ratio": 0.15, "min_piece_km2": 0.3, "piece_en": {} },
  "features": {
    "transit": false, "weather": false, "theme_roads": false, "vessels": false, "landmarks": false,
    "quiz": false, "itineraries": false, "stamp_routes": false, "routes": false, "stamps": false
  }
}
```

`cities/<id>/site.config.json`：

```json
{
  "version": 1,
  "id": "<id>",
  "url": "",
  "api": "",
  "endpoints": {},
  "name": { "zh": "連江縣", "zhShort": "連江縣", "en": "Lienchiang County", "enHeading": "Lienchiang County", "enCert": "Lienchiang County", "sub": "LIENCHIANG COUNTY" },
  "city": { "zh": "連江", "en": "Lienchiang" },
  "brand": { "color": "#4fb3d9", "logo": "/img/logo.png", "ogImage": "/og-image.png" },
  "card": { "center": { "lat": 0, "lng": 0 } },
  "footer": [ { "zh": "地圖資料 © OpenStreetMap 貢獻者", "en": "Map data © OpenStreetMap contributors", "href": "https://www.openstreetmap.org/copyright", "external": true } ],
  "modules": ["real-terrain", "travel"]
}
```

合併模式（`merge`）的 `layout` 改成 `{ "mode": "merge" }`，`osm.queries` 拿掉 `"islands"`，並刪除 `osm.road_classes`。法律條款範本（`templates/city-kit/legal/` 的四個檔）要複製到 `cities/<id>/data/legal/`。

另需在 `site.config.json` 設定 `url`（正式網址）與 `api`（資料代理網址，不需要登入就留空字串）。兩者在第一次部署前未必知道，見 [keys.md](keys.md#password) 對 workers.dev 網址的說明。

### 步驟 3：第一次執行（dry run）

repo 的 Actions 頁籤，選 create-city，Run workflow：

| 輸入 | 填什麼 |
|---|---|
| `city` | 城市代號（必須已存在 `cities/<代號>/`） |
| `dry_run` | `true`（預設） |
| `commit_data` | 預設即可 |

dry run 會做：預檢（代號格式、保留代號）、產生地理資料與候選景點、（有研究檔時）組站、把雲端指令清單寫進執行摘要。不會建立任何雲端資源。

第一次執行時還沒有研究檔：workflow 只產生地理資料與候選景點，略過組站與部署，並在執行摘要印出「尚無景點，請依 docs/CITY-PLAYBOOK.md 第二段產出研究檔 …」。

### 步驟 4：補研究檔後再執行

依 [CITY-PLAYBOOK.md](../CITY-PLAYBOOK.md) 第二段把研究檔 `cities/<id>/data/poi/research/<檔>.json` 提交進 repo，再執行一次 dry run。這次摘要會列出完整的雲端指令清單，檢查無誤。

### 步驟 5：正式執行

再執行 create-city，`dry_run` 選 `false`。workflow 會真的建立 KV、D1、套用遷移、存 `SETUP_CODE`、部署資料代理與網站，並（`commit_data` 為 true 時）把城市資料與資源記錄 `cloud-state.json` 回存到 repo（`data/raw` 除外）。執行摘要不會顯示 `SETUP_CODE` 的值。

### 步驟 6：建立管理員並刪除 `SETUP_CODE`

1. 開 `https://<你的站>/admcenter/`，畫面顯示「建立管理員帳號」，輸入你自己產生的 `SETUP_CODE` 與要用的帳密。
2. 建立後設定碼即失效；後台「開站清單」分頁的功能狀態面板會提示可刪除。刪除 Cloudflare 的 `SETUP_CODE`（指令見 [keys.md](keys.md#setup-code)）與 GitHub 的 secret。
3. 在開站清單確認八項（管理員、站名網址、地圖預覽、景點 10 筆、登入方式、選配金鑰、串門子、法律條款）。

workflow 安全設計（維護者與好奇的站長可查）：只能手動觸發（`workflow_dispatch`）；城市代號經環境變數傳入、不插進指令；`dry_run` 為 `true` 時任何步驟都不含 `apply`；wrangler 只出現在 `cloud.mjs`。靜態檢查指令見 [MAINTAINER.md](MAINTAINER.md)。

## 已知限制

1. 合併模式（`merge`）尚未經過實際試點。
2. 城市站不產生 SEO 靜態頁與法律條款頁；頁尾預設只有 OSM 授權。
3. 城市站部署版面（`dist-city/<id>/deploy/`：`web/` 內容在根目錄、`data/` 在 `/data`）尚未經真實部署驗證。
4. 新城市沒有自己的圖示時，組站自動產生純圖形的中性圖示（無文字）；要換成自己的圖，在 `site.config.json` 的 `brand.assets` 指向你的圖示資料夾。
5. 天氣、捷運、主題路線等進階功能（`features`）新城市預設全部關閉，開啟前請先在本機確認資料齊備。
6. 手機版與英文版的畫面需要你自己用瀏覽器再看一遍；`accept_city.mjs` 只檢查島、區、歸屬與景點。
