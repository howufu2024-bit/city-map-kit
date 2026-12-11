# 給 AI 助理的城市口令（CITY-PLAYBOOK）

這份文件給站長與他們的 AI 助理共用。站長把下面的「口令」整段貼給 AI 助理，AI 助理依口令做事、跑檢查、回報。三份口令對應第三型「旅遊地圖換城市」的三件人工工作：第一段分島微調、第二段景點研究、選用的主題路線草稿。編號對應 [setup/type3-city.md](setup/type3-city.md) 的三段流程：「第一段：分島微調」做在手冊第一段（自動抓資料）之後，「第二段：景點研究」就是手冊的第二段；手冊的第三段是自動執行的 `--resume`，不需要口令。整體流程見 [setup/type3-city.md](setup/type3-city.md)。

使用前提：已完成第一段（`npm run setup -- --answers …`），`cities/<id>/` 已存在，`data/geo/groups.json` 與 `data/poi/candidates.json` 已產生。以下 `<id>` 都是你的城市代號。

## 通則（三份口令都適用）

1. 只改口令指定的輸出檔。不改 `web/`、`data/`、`worker/`、`site.config.json`、`cities/kaohsiung/`（基準站）與 `tools/`。
2. 不執行任何會連到雲端的指令：`wrangler`、`npx`、`gh`、`git push`。不建立帳號，不登記名冊。
3. 不要求、不接收、不輸出任何金鑰、密碼、權杖。
4. 不確定的事寫「不確定」並說明，不要編造。不得為了通過檢查而改寫事實。
5. 每段做完，逐項回報：改了哪些檔、跑了哪些檢查、各檢查的輸出（原文貼出結束碼與關鍵行）、未解決的疑問。
6. 回覆使用台灣繁體中文。

## 第一段：分島微調

自動分島（一鄉一島、鄉內每塊真實島嶼為一區）不一定合你的想法。這一段檢查並微調。

### 口令範本

```
你是我的城市資料助理。請微調城市 <id> 的分島，並確認英文島名有官方來源。

輸入檔（只讀）：
  cities/<id>/city.config.json
  cities/<id>/data/geo/groups.json
  cities/<id>/data/geo/districts.geojson

輸出檔（可改）：
  cities/<id>/data/geo/groups.json         只改 groups[].members 與 pieces[].name、pieces[].en
  cities/<id>/city.config.json             只改 layout.piece_en（塊名對英文名）、layout.piece_aliases（塊名對來源別稱）
  cities/<id>/research/piece-en-<日期>.json  英文島名的來源紀錄

做法：
1. 讀 groups.json，列出每個島（groups）與其塊（members），指出你認為不合理的分法與理由。不合理才改；合理就不改。
2. 英文島名：優先查縣市政府英文網頁，其次觀光主管機關英文網頁，再次內政部地名資訊服務網的英譯。查不到官方來源的塊，維持原值並在來源紀錄標 official 為 false。同一層級出現兩種拼法時取出現次數多者，並寫進回報。
3. 來源紀錄格式（陣列，每個塊一筆）：
   { "piece": "<塊名>", "en": "<英文名>", "official": true, "url": "https://…", "title": "<頁面標題>", "publisher": "<發布單位>", "accessed": "YYYY-MM-DD" }
4. 不得照抄來源頁面的長段文字；只記英文名本身與來源資料。

必跑的檢查（改完後在專案根目錄執行，貼出輸出）：
  npm run setup -- --type city --city cities/<id> --pipeline-only
  預期：輸出「略過 propose_groups」（groups.json 已存在就不會被覆寫）、build_scene 成功、
        最後印出「第一段完成：…」，結束碼 0。
  若 build_scene 出現 KeyError，代表 members 裡有不存在的塊名，改回塊名（塊名清單見 groups.json 的 pieces[].name）。

禁止：
  - 不要執行 propose_groups.py --force（會覆寫手改的 groups.json）。
  - 不要編造英文名或來源網址；查不到就標 official 為 false。
  - 不要改 pieces[].seed、area_km2、osm 欄位（由程式產生）。
```

### 說明

| 項目 | 內容 |
|---|---|
| 為什麼用 `--pipeline-only` 檢查 | 它會重跑 `build_geo`、略過已存在的 `groups.json`、重建場景，改壞時直接報錯 |
| 要讓程式重新提案而不是手改 | `CITY_DIR=cities/<id> python -X utf8 tools/geo/propose_groups.py --force`，會覆寫你手改的 `groups.json`，執行前先備份 |
| `layout.piece_en` 查不到官方來源 | 維持現值，來源紀錄標 `official: false`，不要空白（島名是區名牌） |
| 研究檔的 `island` 用了來源別稱 | 在 `layout.piece_aliases` 寫成 `{ "<塊名>": ["<別稱>"] }`，研究檔不必改 |

## 第二段：景點研究

由 AI 助理依公開來源研究景點與美食，寫成一個研究檔。這是品質最重要的一段，來源規則是硬性的。

### 口令範本

```
你是我的城市景點研究助理。請為城市 <id> 研究 20 至 30 筆景點與美食，寫成研究檔。

輸入檔（只讀）：
  cities/<id>/city.config.json                  取得 address_prefix、admin.districts、bounds
  cities/<id>/data/geo/groups.json              取得塊名（island 欄位只能用塊名或別名）
  cities/<id>/data/poi/candidates.json          OSM 候選景點（只有名稱與座標，沒有描述）

輸出檔：
  cities/<id>/data/poi/research/<名稱>-<日期>.json    只能有這一個研究檔

規模與分布（check_research.py 會檢查）：
  - 總數 20 至 30 筆；景點（kind 為 spot）至少 14 筆，美食（kind 為 food）至少 4 筆。
  - 每個鄉鎮區至少 3 筆。
  - 同一鄉有 2 個以上塊時，面積 2 平方公里以上的每個塊至少 1 筆。

每筆的欄位（缺一不可，型別要對）：
  slug             小寫英文與數字，用連字號連接，全檔唯一
  name             中文名稱
  kind             spot 或 food
  category         spot 用 landmark、museum、art、park、temple、historic、beach、viewpoint、market、nightmarket、shopping、nature；
                   food 用 breakfast、snack、noodle、rice、seafood、hotpot、dessert、ice、cafe、drink、bakery、restaurant
  district         必須是 admin.districts 的其中一個
  island           必須是塊名或別名（子字串比對）
  address          必須含 address_prefix 與 district
  lat、lng         數字，必須落在 city.config.json 的 bounds 內
  summary          你自己寫的一句話，40 字以內
  highlights       2 至 3 條，每條是非空字串
  indoor           true 或 false
  featured         一律 false
  confidence       high 或 medium
  sources          陣列，每筆 { "url": "https://…", "title": "…", "accessed": "YYYY-MM-DD" }
  spot 另需        best_time（morning、afternoon、breakfast、lunch、dinner、night 的陣列）
  food 另需        meal_slots（breakfast、lunch、afternoon、dinner、night 的陣列）、price_level（1 至 4 的整數）、operating_evidence（營業資訊的依據說明）
  選填             hours、tags、name_en 與 name_en_source

來源規則（違反就是不合格）：
  1. 每一筆都要有至少一個 https 來源，來源必須是你真的讀過的頁面。沒有來源的不寫。
  2. 優先官方與政府機關的觀光網頁；其次可信的媒體與在地資料；部落格只能當輔助且 confidence 標 medium。
  3. summary 與 highlights 必須用自己的話改寫，不得照抄來源的句子或段落。
  4. 營業時間、價格、公休日以來源為準；來源之間不一致時寫明（例如「另一來源記…」），不要自行擇一當作事實。
  5. 英文名（name_en）只填官方公布的，並附 name_en_source { url, title, publisher, accessed }；查不到官方的不填。
  6. 不得寫個資：電話號碼、電子郵件、身分證字號都不可出現在任何欄位。
  7. 不得杜撰營業中、已歇業或評價；不確定的標 confidence 為 medium 並在 highlights 註明依據。
  8. 座標若取自 candidates.json 的 OSM 資料，名稱與地址仍要用其他來源核對。

必跑的檢查（在專案根目錄執行，貼出輸出）：
  CITY_DIR=cities/<id> python -X utf8 tools/poi/check_research.py cities/<id>/data/poi/research/<檔>.json
  預期：最後一行「OK <筆數> 筆」，結束碼 0。有違規時逐行列出，全部修正後重跑，直到通過。
  只想先看到地圖時：加 --draft（略過數量與分布檢查，其餘照樣檢查）。
  （Windows PowerShell 寫成：$env:CITY_DIR = "cities/<id>"; python -X utf8 tools/poi/check_research.py …）

通過後再執行（貼出輸出）：
  npm run setup -- --type city --city cities/<id> --resume
  預期：輸出「第三段完成。」，結束碼 0（`--resume` 是 type3-city.md 流程的第三段，本口令的工作是其中的第二段研究檔）。

禁止：
  - 不要照抄來源的文字；不要使用沒有來源的資訊。
  - 不要把電話、信箱寫進任何欄位。
  - 不要為了通過檢查而改動檢查規則或 tools/ 內的任何檔。
  - 研究檔只放一個；不要建立第二個研究檔。
```

### 說明

| 項目 | 內容 |
|---|---|
| 規模太大做不完 | 先用 `--draft` 放 5 至 10 筆，看到地圖後再補到 20 至 30 筆；補齊後去掉 `--draft` 重跑，並加 `--force` 讓 `expect.json` 跟著更新 |
| 研究檔檔名 | 任意，建議 `<代號>-<日期>.json`，放在 `cities/<id>/data/poi/research/` |
| 研究檔對外公開嗎 | 不公開。組站不會複製任何名為 `research` 的資料夾與備份檔 |
| `candidates.json` 怎麼用 | 只當線索（名稱、座標、類別）。OSM 資料採 ODbL 授權，站台頁尾已標示 OSM 授權 |
| 檢查沒過 | 訊息會寫「第 N 筆 <slug>：…」，逐筆修正；常見是 `address` 沒含鄉名、`summary` 超過 40 字、`island` 不在塊名裡 |

## 選用：主題路線（草稿）與一日行程

為城市設計幾條主題路線（例如半日美食、離島小旅行）。目前專案的自動檢查與資料格式只對基準站完成（路線檢查工具綁定基準站的資料），新城市的路線沒有通用的自動檢查，所以這一段只產出草稿文件，由站長人工挑選與確認，不會進組站、不會改任何資料檔。

### 口令範本

```
你是我的城市路線規劃助理。請為城市 <id> 草擬 3 至 5 條主題路線，寫成草稿文件供我挑選。

輸入檔（只讀）：
  cities/<id>/data/poi/seed.json          已上架的景點（slug、名稱、座標、所在鄉與島）
  cities/<id>/data/geo/groups.json        島與塊的分法

輸出檔：
  cities/<id>/notes/routes-draft.md       純文字草稿（notes 資料夾不在組站範圍內）

每條路線寫：
  - 名稱（中文與英文）、一句話簡介、適合的時段、總時間估計
  - 停靠點：依序列出，每一站用 seed.json 的 slug 與名稱
  - 交通說明：同一島內可步行或需交通工具；跨島要寫船班或交通方式，並註明「需查證最新班次」，不得編造班次或票價
  - 為什麼這樣排（順路、營業時間、時段）

必跑的檢查：
  - 每一站的 slug 都必須存在於 seed.json（用指令核對並貼出結果）：
    node -e "const s=require('./cities/<id>/data/poi/seed.json'); console.log(s.map(x=>x.slug).join('\n'))"
  - 相鄰兩站不可跨越不相連的島而不說明交通。

禁止：
  - 不要修改任何資料檔，只寫 notes/routes-draft.md。
  - 不要編造班次、票價、營業時間。
  - 不要寫來源沒有的資訊。
```

草稿通過你的人工確認後，主題路線（`routes`）仍沒有現成流程；一日行程（跳島行程）有現成流程，見下節。

### 把一日行程接進地圖（馬祖 D8 步驟 10 實測流程）

1. 在 `cities/<id>/city.config.json` 的 `research.itineraries` 設行程數範圍（`min_count`、`max_count`）。跨島行程另加 `ferries`：每條航線一個鍵（例：`nb`），內含 `minutes`（官方航程分鐘）、`ends`（兩端港口的景點 id，須在 seed 與 poi-scene）、`window`（官方首末班時間）、`source`（官方頁，主機須在 `research.quiz.source_hosts` 內且非 Google）、`checked`（查證日期）。
2. 重產路網：`tools/geo/build_walknet.py` 會依場景的往返航線寫入 `data/geo/walknet.json` 的 `ferries`；航線 id 與 `ferries` 設定一致。
3. 手寫 `cities/<id>/data/itineraries.json`（格式同高雄；`schedule` 每站含 `poi`、`arrive`、`stay`、`from`、`hours`）。渡輪段寫 `from: {mode: "ferry", min: <官方航程>, route: "<航線 id>"}`，上一站與下一站必須是該航線的兩個港口，兩個港口站的 `stay` 不少於 10 分鐘；同一景點在同一行程只能列一次，所以只列單程，回程寫在最後一站 `tip` 與 `unmatched_note`。營業時間沒有結構化資料時，`hours` 一律 `unconfirmed`。每條行程的 `sources` 須含官方交通頁；不得編造班次或時間，查不到就不寫。
4. 檢查：`node tools/routes/check_itineraries.mjs --city cities/<id>`，最後一行須為「全部通過」（含渡輪段連通、時間窗、港口停留、地圖折線）。
5. 開功能：`city.config.json` 的 `features.itineraries` 改 `true`；`expect.json` 加 `"itineraries": <行程數>`。
6. 組站驗收：`build_city.mjs` 組站並供站後執行 `accept_city.mjs`；有 `itineraries` 預期時，工具會核對 `data/itineraries.json` 行程數、HUD「路線」鈕未隱藏、路線清單的一日行程項數與 id、選取第一條行程後折線 mesh 在場景中且各路段連通。沒有 `itineraries` 預期時（例如高雄）這段跳過。

## 品質清單（站長自己對照）

| 項目 | 怎麼確認 |
|---|---|
| 研究檔檢查通過 | `check_research.py` 輸出 `OK <筆數> 筆` |
| 每一筆都有來源 | 抽查 5 筆，打開 `sources` 的網址確認真的存在且內容吻合 |
| 沒有個資 | 全文搜尋 `@`、連續數字電話 |
| 地圖可以瀏覽 | 依 [type3-city.md](setup/type3-city.md) 步驟 8 預覽；有 Chrome 時執行 `node tools/platform/accept_city.mjs --url http://127.0.0.1:<埠>/web/ --expect cities/<id>/expect.json --shots shots/<id>` |
| 分島合理 | 打開地圖看每座島與歸屬 |
