# tools/geo：OSM 地理資料前處理

資料來源 © OpenStreetMap contributors, ODbL。階段 0 產出，供 Three.js 前端直接讀取。

## 環境

本機 Python 3.14 匯入 `hashlib`、`ssl` 會崩潰（exit 127 或 segfault），因此 `pip install` 不可用。
venv 內的 shapely 2.1.2 與 numpy 2.4.4 是從 PyPI 下載 cp314 win_amd64 wheel，解壓到 `.venv/Lib/site-packages` 的。
腳本不使用 urllib，HTTP 一律 `subprocess` 呼叫 `curl`。

```
python -m venv .venv          # pip 無法 bootstrap，但 python.exe 可用
# 手動解壓 wheel：.venv/Scripts/python -X utf8 -m zipfile -e <wheel> .venv/Lib/site-packages
```

## 用法（專案根目錄）

```
.venv/Scripts/python -X utf8 tools/geo/fetch_osm.py     # 抓 Overpass，原始檔存 data/raw/osm/*.json，已存在則跳過（--force 重抓）
.venv/Scripts/python -X utf8 tools/geo/build_geo.py     # 產出 data/geo/*.geojson 與 meta.json
.venv/Scripts/python -X utf8 tools/geo/check_geo.py     # 驗收：十條數字路、三條軌道與車站數；數字路缺任一條 exit 1
.venv/Scripts/python -X utf8 tools/geo/preview.py       # data/geo/preview-core.svg（含路名標註）
.venv/Scripts/python -X utf8 tools/geo/preview_png.py   # data/geo/preview-core.png（無文字，numpy 光柵化）
```

`fetch_osm.py` 請求間隔至少 2 秒，端點順序 overpass.private.coffee、overpass.kumi.systems、overpass-api.de（本機對 overpass-api.de 的 TLS 握手會失敗，故排最後），失敗自動輪換。User-Agent 為 `city-map-kit/<版本>`（版本取根目錄 `package.json` 的 `version`，未設時為 `0.1`），可用環境變數 `KHMAP_HTTP_UA` 整串覆寫（建議加上自己的聯絡方式）；共用函式在 `tools/geo/http_ua.py`。`data/raw/` 在 .gitignore 內。

## 座標系（只輸出局部公尺版）

輸出檔只含局部公尺座標，不含 WGS84 原始座標。Feature 座標為 `[x, z]`，四捨五入到 0.1 公尺。

```
lat0 = 22.6313, lng0 = 120.3019
x = (lng - lng0) * cos(radians(lat0)) * 111320     向東為正
z = -(lat - lat0) * 110574                          向北為 -z（Three.js 慣例）
```

公式同時寫在每個 geojson 的 `metadata` 與 `meta.json`。

## 輸出圖層（data/geo/）

| 檔案 | 內容 | 重點屬性 |
|---|---|---|
| land-core.geojson | 核心 bbox（S22.53 W120.24 N22.76 E120.42）陸地。由 natural=coastline 組面、依「陸地在前進方向左側」判定，再扣除 water=sea/harbour（商港、漁港）。旗津為獨立多邊形 | name、name:en、kind（mainland/island/islet） |
| water-core.geojson | natural=water、waterway=riverbank、landuse=reservoir/basin、harbour；面積小於 2000 m2 捨棄；排除魚塭 | name、name:en、kind、osm |
| roads-core.geojson | highway=motorway/trunk/primary/secondary/tertiary（不含 *_link；tertiary 取自 roads_tertiary.json，含中正一路、建國二路），同 name+highway+ref 以 linemerge 合併，輸出 LineString；十條數字路不限等級 | name、highway、ref、num_road |
| rail-core.geojson | 紅、橘、環狀輕軌，取自 route relation 的軌道 way，不裁切 bbox（紅線延伸到岡山車站） | line（R/O/C）、name、colour |
| stations-core.geojson | 三線車站 Point | name、name:en、line、ref（站號）、osm |
| districts.geojson | 基準城市（city.config.json 的 `osm.area`）轄下全部行政區（admin_level 見 `osm.district_level`，其上層城市為 `osm.city_level`） | name、name:en、centroid（[x,z]）、area_km2、osm |
| meta.json | 抓取時間、端點、各圖層 feature 與頂點數、檔案大小、簡化容差、座標系、授權 | |

簡化：核心圖層 Douglas-Peucker 5 公尺（shapely simplify, preserve_topology=True），districts 30 公尺。全部檔案合計遠低於 8 MB、roads-core 遠低於 4 MB，實際值見 meta.json。若超限，`build_geo.py` 會自動調高 roads-core 容差並記錄於 meta。

## 資料特性與注意事項

- 十條數字路用名稱 `^(一心|二聖|三多|四維|五福|六合|七賢|八德|九如|十全)[一二三四五六七八九]?路$` 篩選，排除巷、弄、街；一心路至十全路多數為 tertiary 或 residential，以 `num_road` 屬性標記。
- 站號：大寮站為 OT1（歸橘線）、岡山車站為 RK1（歸紅線）。美麗島站 `O5/R10` 在紅、橘線各出一個 Point。紅線在 OSM 共 25 站（R3 至 R24 含 R4A、R22A，加 RK1），非 38 站；38 站接近環狀輕軌的站數。
- districts 的 `area_km2` 含海域，不是純陸地面積。
- rail-core 同一條線可能由 2 至 3 段 LineString 組成（OSM way 端點未完全相接，linemerge 不跨間隙）。
- 水域、道路、陸地皆未做跨圖層拓撲對齊；前端若要貼合，需自行處理 z-fighting。

## 場景裝飾、保留走廊與動物路網（2026-10-25 補充）

執行順序：`tools/poi/place_poi.py` → `build_decor.py` → `build_walknet.py` → `check_walkers.py`，最後跑 `node tools/routes/check_routes.mjs`。

- `corridors.py`：保留走廊，只依 scene.json、scene-roads.json、poi-scene.json 計算（不依 walknet，避免循環相依）。每島以格點與貪婪 Steiner 樹，把橋頭（道路橋、軌道橋島端、渡輪岸點）與每個景點串起來；渡輪碼頭選址也在這裡。
- `build_decor.py`：先算走廊再放建築、樹、路燈，裝飾避開走廊。每島、每階段各用一條以區名 CRC32 推導種子的 mulberry32，某島輸入不變時輸出就不變（局部性）。輸出 `data/geo/decor.json`，含 corridors 與 ferry 欄位。
- `build_walknet.py`：把走廊中心線納入路網，每個景點的停靠點取走廊上最近的格點（離佔地邊緣 1.5 單位以內）。輸出 `data/geo/walknet.json`；檢查不合格（例如有景點沒有停靠點）時 exit 1。
- `rail_geom.py`：高架軌道的實際幾何，與 `web/js/rail.js` 相同的 centripetal Catmull-Rom 曲線（含 Three.js 預設 200 段弧長表）與立柱位置（`floor(曲線長 / 1.6)` 等分）。scene.json 的軌道點很稀，彎道處曲線最多偏離折線 0.65（苓雅輕軌），走廊、裝飾的軌道帶、動物路網與驗收都改用曲線。
- 軌道下方穿越點（`corridors.py` 的 `crossing_candidates`、`select_crossings`）：
  - 候選點：每條軌道相鄰兩根立柱的正中間（立柱間距至少 1.6，候選點離立柱至少 0.8）。排除離曲線端點不到 0.6、穿越範圍（沿軌道 ±0.36、垂直 ±0.6 的矩形）離月台中心不到 0.4、離軌道拱橋端點不到 0.7、穿越段離其他軌道不到 0.45、兩側不在島面內或碰到水域的位置。
  - 穿越邊：連接軌道兩側離探測點（中心線兩側 0.45）最近的走廊格點，與軌道夾角至少約 77°；軌道帶本身仍不鋪格點，只能從穿越邊過。
  - 選用：兩側分屬不同的重要連通塊（有景點或橋頭且至少 40 格點，或至少 200 格點）且尚未接通時開口，同一條軌道相鄰開口至少相距 4（弧長）；兩側已接通但沿格點繞路超過 12、且 5 以內有景點或橋頭時另開一處。候選點依離景點或橋頭的距離排序。只依 scene.json 與該島景點計算，維持每島獨立。
  - 動物路網：軌道障礙（中心線兩側 0.15 加 CLEAR 0.12）在穿越點讓出沿軌道 ±0.36 的缺口，另加立柱障礙（半徑 0.0585）；所有穿過軌道曲線的陸上邊（道路、小徑、走廊）都必須交在穿越範圍內且夾角至少 60°，否則移除。`walknet.json` 輸出 `crossings`（[x, z, 切線 tx, tz, isl]）、`cross_half`、`cross_depth`。
  - 前端（`web/js/animals.js`）：旅客、島主與推薦路線導遊（橋面上除外）離軌道曲線不到「加粗後軌道半徑與列車半寬取大者 + 0.52 × 身高（模型最大水平半徑）」時，壓到頭頂低於軌道底部（`config.js` 的 `ANIMALS.underRail`：模型最高點 1.3、餘裕 0.03），往外 0.4 內漸回原樣，身高乘 k、寬度乘 √k，島主壓低時不跳。近距離（軌道寬度倍率 1）時島面到軌道底部只有 0.461，原身高 0.9 至 1.305 的動物頭頂會穿進軌道 0.47 至 0.88；列車在軌道頂上，底部比軌道底部高 0.154，以軌道底部為準即同時避開列車。
  - 遠景：鏡頭距離 60 以上軌道與列車隨 railWidthScale 加粗（距離 160 時倍率 2.67，軌道半徑 0.205、列車半寬 0.40），不壓低時路網邊緣（離中心 0.27）的動物頭頂會高出軌道底部 1.3 以上。改為上述同一套避讓後，距離 6 至 160（動物顯示範圍）計算的最小淨空 0.022；頁面實測（距離 60、120、155 各取 5 個時刻，讀實例矩陣）水平重疊的動物全部已壓低，最小淨空 0.025，重疊 0。
- 景點佔地之間的空隙邊（`select_gaps`）：兩個景點佔地（動物路網半徑）空隙 0.34 至 0.98、走廊格點鋪不過去時，沿兩圓心連線的垂直方向以一條邊連接兩側格點（離每個佔地至少 0.13）。門檻 2026-10-25 核准由 0.4 放寬到 0.34（空隙中線離佔地 0.17，大於路網 CLEAR 0.12），目前用上 4 條（前金 1、鼓山 3），鼓山哈瑪星因此接通。
- 軌道拱橋端點若夾在零碎空地、2.5 以內沒有接得到景點的走廊連通塊，就不接走廊（列在 decor.json 的 `hubs_dropped`；動物本來就不走軌道橋）；渡輪岸點同樣條件下改接 2.5 以內有景點的連通塊。
- `check_walkers.py`：在軌道下方（離曲線不到 0.25）的抽樣點必須落在穿越範圍內，正在走的旅客面向與軌道夾角至少 60°；另列出穿越點清單（離立柱扣掉穿越範圍半寬至少 0.3、離月台、離軌道拱橋端點），並檢查 walknet 每條穿過軌道的邊。
- 已知限制：見下節「分組合併群島」的連通區清單（2026-10-26 起以浮島為單位計算）。推薦路線仍保留 `route-core.js` 的島內連接作為後備。
- 連通修補（2026-10-27，`build_walknet.py` 的「連通修補」段，在穿越邊過濾之後、停靠點之前）：同一座島內，與最大連通塊（主塊，所有邊含跨島橋）不相連、且含走廊節點或達 MIN_COMP 的小塊，用 0.05 間距的細格點（離障礙物 CLEAR + 0.005、不碰軌道、不入水）找最短路徑補小徑並簡化成直線段。修補不了的小塊（節點數不到 MIN_COMP，被景點佔地加海岸或軌道圍成口袋）留在路網裡，當前端推薦路線「島內連接」的踏腳石（整塊移除會讓 late-night 路線 kh-0173 → kh-0080 的繞路比變 4.97，check_routes 不過），但不給任何景點停靠點，旅客從停靠點出發，所以不會有動物被困；原本接在口袋裡的景點改接主塊 1.5 以內最近的路網，沒有就不設停靠點（`沒有停靠點的景點` 列表，2026-10-27 為 9 筆：kh-0011、0017、0040、0077、0240、0336、0361、0367、0464，前端與路線檢查本來就容許）。輸出 check 欄位 `island_node_comps`、`repair_added`、`repair_failed`、`pocket_nodes`、`pocket_terminals`。2026-10-27 結果：港灣老城島、市中心島、旗津島（以及其餘各島）含停靠點的連通塊都是 1，另留有無停靠點的口袋：港灣老城島 5 節點、市中心島 11 與 4 節點、南港島 2、旗津島 32 與 2 節點。
- `check_walkers.py` 另檢查每座島含停靠點的連通塊數（`MAX_ISLAND_COMPS` = 1），並固定印出港灣老城島、市中心島、旗津島的塊數、節點數與停靠點數（無停靠點的口袋只列出不計入）；超過 exit 1。環境變數 `KH_WALKNET` 可指定另一份 walknet.json（故意失敗測試用）。
- 環境變數（測試用，不設時為預設路徑）：`KH_POI_SCENE`、`KH_DECOR`、`KH_DECOR_OUT`、`KH_WALKNET_OUT`；`KH_REPAIR_CLEAR`（連通修補的離障礙物距離，預設 0.125）、`KH_REPAIR_DEBUG`（印出修補視窗統計）。

## 分組合併群島與島面河道（2026-10-26）

- 島的組成：`data/geo/groups.json`。核心 18 區合併成 6 座浮島（isl 0 至 5，依 groups.json 順序），外圍 20 區合併成 5 座區域島（isl 6 至 10，2026-11-02，見下節「外圍區域島」）；退出區域島的區才是獨立外圍小島（`satellites`，目前 0 座，isl 接在 10 之後）。同一座島的各區共用 xform、浮動與 isl；區界不切水道。
- scene.json 結構：
  - `islands`：6 座核心島加 5 座區域島（`kind: "region"`）。`polys` 是島形（寬水域已挖掉、河道仍在島形內）、`districts` 是所含的區、`xform` 以島為單位、`label` 是島名牌位置、`en` 是英文島名。
  - `districts`：核心 18 區，接著是區域島的 20 區（同格式，另有 `mountain`）。`polys` 是頂面厚片（扣掉河道與湖面）、`rock` 是岩塊外框（含河道下方，岩塊連成一體）、`anchors` 是岩塊收尖點、`color` 是底色（同一座島相鄰兩區不同色）、`isl` 是所屬島。
  - `seams`：同一座島相鄰兩區的拼縫線（河道上不畫），前端畫成淺色細線。
  - `water`：島上的河道與湖面（`river` 為 true 表示窄河），前端一律畫成比頂面低 0.2 的水面（`config.js` 的 `TERRAIN.water.top`），水紋緩慢漂移。
  - `bridges`：`river` 為 true 表示兩端在同一座島、且跨過島面河道的小橋；同一座島跨海岸凹口（港池、河口外的海面）的橋 `river` 為 false，維持一般拱橋。拱高一律依跨距計算，不看 `river`。
  - roads 另有 `district`（所屬區，道路取該區底色）。
- 水域分類（`build_scene.py`）：相連的內陸水域聯集成一塊，以最大內切圓直徑當寬度。寬的湖面、河口以開運算（半徑 1.75）分出；其餘窄於 `RIVER_MAX_WIDTH`（3.5 單位，350 公尺）的是島面河道，不切開島。
  - 2026-10-26 結果：寬水域 4 塊（後勁溪河口 9.30、澄清湖寬段 6.83、蓮池潭寬段 4.28、鳳山水庫寬段 3.62），其餘 86 塊是河道（愛河 1.15、後勁溪 0.58 至 0.96、前鎮河 0.53、幸福川 0.17 等）。澄清湖、蓮池潭、鳳山水庫的湖邊窄段（寬 0.26 至 2.96）列為河道，與寬段合併成同一片水面輸出。
  - 寬水域在島內時做成島面湖面（與河道同一水位）；碰到島緣的寬水域（後勁溪河口）照舊從島形挖掉。
- 區與區之間的窄河：OSM 區界在愛河段留有空隙（河面不屬於任何一區）。島形先以閉運算（半徑 1.75）補起「兩岸分屬不同區、或連接兩塊陸地、且落在陸地或內陸水域上」的空隙，補起的部分也當河道。港灣老城島（鹽埕、前金經愛河相連）與鳳山島都是單一島體。
- 跨河小橋：
  - 道路依「去掉段序的路名」（五福三路、五福四路 → 五福路；數字路以字首）接成長線後分段，河上換段名也架得到橋。
  - 主要道路、數字路、軌道在島與島之間、島面河道上都架橋；一般道路只在跨河道（跨距 3 以內）時架小橋。
  - 拱高沿用 `archBridgeGeometry`（0.18 + 長度 × 0.06），河上小橋長約 0.5 至 2，拱高只有 0.2 至 0.3。
  - 2026-10-26：兩端同島的橋共 52 座，其中真正跨河道的（river）道路小橋 26 座、軌道橋 6 座；其餘 20 座跨同一座島的海岸凹口，維持一般拱橋。
- 河上人行小橋（`corridors.py` 的 `select_footbridges`）：河道把走廊格點切成幾塊、兩塊之間又沒有道路小橋（動物路網會採用的，離軌道拱橋至少 0.6）時，在兩岸最近的格點之間架一座（跨距 1.6 以內、橋身只跨水面）。
  - 小橋兩端當橋頭接上走廊，輸出到 decor.json corridors 的 `foot`。build_walknet.py 接成橋邊（與道路小橋同寬），前端畫成小拱橋。
  - 2026-10-26：4 座（港灣老城島 1、市中心島 1、南港島 2）。
- 跨海人行棧橋（2026-11-01 維護者決定 F10，`corridors.py` 的 `select_sea_footbridges`、`SEA_FOOT`）：只套用在旗津島。旗津島形分成兩塊（隔著第二港口），錦記手工地瓜酥（kh-0240）在南側那塊。
  - 兩塊最窄處 4.67，但兩邊尖角各被一家店的佔地佔滿（北側海濱海產、金聖春海產，南側錦記本身），任何直線都會穿過店家模型（最佳情況仍重疊 0.14），所以棧橋分兩跨、中間在海上立一座橋墩。
  - 橋墩取 STEP 格線上離島緣至少 0.3 的海面點；兩跨都不碰景點佔地與其他障礙，取總長最短者（上限 12）。目前為 (-15.30, 56.25) → 橋墩 (-14.85, 59.70) → (-10.35, 62.70)，總長 8.89。
  - 兩跨照河上人行小橋的格式輸出到 `foot`（兩筆共用橋墩端點）；build_walknet.py 先在共用端點建節點再接橋，前端畫成兩段相連的小拱橋。
  - kh-0240 因此移出 `build_walknet.py` 的 `NO_STOP`（2026-10-28 裁決「維持沒有停靠點」由本裁決取代），494 筆全部有停靠點。
- 路網與裝飾以浮島為單位：
  - corridors、walknet 以島計算，跨區界直接相連。
  - build_decor 以區分配密度與配額，碰撞格以島共用，亂數以區名推導；刪除一筆外圍景點後，其他島的建築、樹、走廊、路網完全相同。
  - 島主每區一位。
- 河上人行小橋兩端保留（2026-10-26，`build_decor.py` 的 `FOOT_KEEP` 0.6）：橋身與兩端半徑 0.6 內不放裝飾。橋頭不一定在走廊線上，被裝飾擋住時 walknet 接不上橋，build_walknet 的 region_split 檢查會 exit 1（店家放置改版後市中心島曾因此失敗）。
- 貼著軌道的邊（`build_walknet.py`）：邊上離軌道曲線不到 0.26 的每一點，與最近那條軌道切線的夾角都要至少 60°，否則移除（避免旅客在軌道正下方斜著走）。
- 店家放置（2026-10-26 重寫，規格文件未隨公開版提供）：取代原本的島級擁擠縮放、互斥推開與環狀搜尋空位（店家被推到別條街、順序被打亂）。`tools/poi/blocks.py` 把每個區的頂面切成街廓（扣掉畫出的道路帶、高架軌道帶），`tools/poi/layout.py` 讓每家店留在真實座標所屬的街廓內：地址路名有畫在同一座島的（A 類）沿該路原本那一側依真實順序排列，其餘（B 類）在街廓內最小位移排開、同名小街依主方向排序；放不下時模型降級（完整、0.7、0.5、圖釘），圖釘仍放不下合成群組。`check_poi.py` 的 C1、C1b、C2、C3、C4、C5、C6 把關，`order_report.py` 列出真實順序與畫面順序對照。
- 推薦路線（`route-core.js`）：大型地標（夜市、車站）另從八個方位扇區、佔地外 1.5 以內最近的節點進出。六合夜市被移到紅線東側，西側的攤商可以直接進出。
- 渡輪岸點：取輪渡站換算位置附近（8 以內）的岸線點。港灣老城島併成大島後，兩島最近處是鼓山西南的小岬角，不是碼頭所在。
- 名牌與導覽（前端）：全景距離（220 以上）時 6 座核心島的島名牌一定顯示，不參與排名、上限與避讓；旗津島細長，島名牌放在島的南半部（groups.json 的 `label_south`），4 種視窗尺寸 × 中英文都與相鄰島名牌不重疊。區名牌優先序一律高於地標名牌，被擋住時改放到名牌點正上方或正下方。上一島、下一島依 `config.js` 的 `ISLAND_ORDER`（港灣老城 → 市中心 → 北高 → 鳳山 → 南港 → 旗津）繞一圈，再接外圍各區。
- 連通區（2026-10-26 店家放置重寫後；2026-11-02 起外圍 20 區合併成 5 座區域島，區域島皆為 1）：外圍 20 區（現為 5 座區域島）、南港島、北高島、鳳山島皆為 1；港灣老城島 5、市中心島 2、旗津島 2（build_walknet 不以此 exit 1）。圖釘與群組縮成小點後，街廓內的空地變得零碎，走廊接不過去：市中心島的六合夜市兩家（kh-0080、kh-0379）與一座路橋端點、港灣老城島鹽埕西側幾家、旗津島的 kh-0240（錦記手工地瓜酥，南側陸塊，與本體隔著第二港口；2026-11-01 起由跨海人行棧橋接上，旗津島橋頭與停靠點的連通區為 1）。舊版（景點擴充到 404 筆後）為港灣老城島 4、市中心島 1、旗津島 4。

## 外圍區域島（2026-11-02）

外圍 20 區合併成 5 座區域島：海線島（isl 6）、大岡山島（7）、旗美島（8）、山林原鄉島（9）、高屏溪島（10）。核心 6 島的資料與 master 逐項相同（比對腳本結果見規格第七節）。

- `groups.json`：`kind: "region"` 的組是區域島；`scale_mult` 是 scale 起始值的倍數（1.0 至 2.0）；`exited` 列出退出區域島、維持獨立外圍小島的區（目前為空）。組內不足 2 區時不成島，成員維持獨立小島。
- `build_scene.py`（`region_geometry`、`region_scale` 與 `main` 的外圍段）：
  - 每座島一組 xform（`islands[].xform`）：世界座標 = (原始座標 - origin) x scale + offset，origin 為成員區聯集的面積重心。
  - 島形 = 成員區真實區形以同一 scale 縮放後聯集，真實不相連的塊（大樹與林園）以最近點之間的線段外擴成寬 3.2 的陸橋，再柔化外緣（閉運算 2.3、開運算 1.0、簡化 0.06，等同現行外圍島的柔化量）；島形無洞。起始 scale 由二分搜尋決定，讓島面積等於成員區原外圍島面積（依真實面積開根號落在 260 至 420）的總和。
  - 島形依成員區切回各區（頂面厚片 `districts[].polys`、岩塊外框 `rock`、名牌 `label`、底色 `color`；沒有河道與湖面，頂面厚片即區塊）；零碎塊歸給共用邊界最長的區，接上陸橋的零碎塊不屬於任何區，輸出在 `islands[].neutral`。區界拼縫在 `seams`（isl 為區域島編號）。山區（甲仙、六龜、茂林、桃源、那瑪夏）的 `districts[].mountain` 為真。
  - 擺放與獨立小島共用同一套演算法（依真實方位與壓縮距離圍在核心群外圈，與核心島群凸包至少 `SAT_GAP_CORE` 4、彼此至少 `SAT_GAP_SAT` 3）；中心取成員區聯集的面積重心。
  - 重跑兩次輸出相同（`generated_at` 除外）。
- 店家放置：`place_poi.py` 把區域島的區當核心區處理（id `core/區名`、頂面內縮 0.16，座標轉換用所屬島的 xform）；整條流程依規格第六節順序重跑。放置對島形座標與取整敏感，`scale_mult` 以最終輸出為準。
- 路網與裝飾：`corridors.py`、`build_walknet.py` 的 `core` 旗標改為「islands 的 kind 不是 region」，區域島沒有道路，全島鋪格點小徑（`GRID_SAT` 0.9）；`build_decor.py` 的區域島各區以外圍密度與配額計算（山區旗標取自 scene.json 的 mountain），陸橋地帶另列「島名 + 陸橋」項目。
- 檢查腳本：`check_islands.py` 把區域島歸入 sat 類（與核心島群至少 4、彼此至少 3）；`check_walkers.py` 另印出每座區域島的連通塊數（含停靠點的連通塊必須為 1）。
- 衍生資料局部性：核心 6 島的 poi-scene、decor（建築 2550、樹 6229、路燈與花圃 180、走廊、軌道下方穿越點、河上人行小橋）、walknet（節點、格點、邊、停靠點、穿越點、島主）與 master 逐筆相同。樹的配額分母固定為核心各區權重加合併前外圍 20 區權重總和（`build_decor.py` 的 `TREE_OUTER_WEIGHT`），區域島用同一個分母（樹密度與核心、舊外圍島一致），不隨區域島面積改變核心。

## 一般景點軌道淨空保證與覆寫決定性（2026-10-26）

- 一般景點軌道淨空只適用於非圖釘的模型（2026-10-26 起）：佔地圓心離軌道曲線的距離減模型半徑（`MODEL_SIZE_BY` × 0.5 × 縮放）至少 0.45；圖釘不需要，店家可以位於高架軌道正下方。`layout.py` 把這條當作可放置區的一部分（區域扣掉「半徑 + 0.45」的軌道緩衝，座標取整後仍留 0.002 餘裕），不再為了避開軌道把店推到別的街廓；沒有可放置區就降級，最小到圖釘。舊版的 `clear_rail_general`、`RAIL_POI_REACH`、`pscale` 已移除。
- `check_poi.py`：C6f 檢查非圖釘模型的軌道淨空（不合格 exit 1），並列出淨空低於 0.45 的地標（資訊，不設門檻：車站類豁免，其餘地標在自己的街廓內盡量避開）。C1 至 C5 與統計的規格文件未隨公開版提供；`KH_POI_SCENE` 環境變數可指定其他 poi-scene.json（build_decor、build_walknet 也讀這個變數）。
- `build_overrides.py` 的 `orig_coord`：說明文字的「原座標」只取 seed 的 `override_from`；沒有時，若 seed 座標已是覆寫值（`geocode.method == override`）視為無原座標，否則才用 seed 座標，所以結果與執行次數無關。

