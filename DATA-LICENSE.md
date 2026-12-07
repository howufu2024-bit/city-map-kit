# 資料授權與來源標示

本專案的程式碼依 [`LICENSE`](LICENSE) 的 MIT 條款提供。資料檔另有授權，本文件說明各類資料的來源、授權與標示方式。

## 1. 地圖資料：OpenStreetMap（ODbL 1.0）

© OpenStreetMap contributors。詳見 https://www.openstreetmap.org/copyright 。

下列檔案以 OpenStreetMap 資料為基礎，屬於 OpenStreetMap 的衍生資料庫，依 Open Database License 1.0（ODbL）提供：

- `data/geo/**`：行政區、陸地、水域、道路、軌道、車站與場景計算結果。
- `cities/*/data/geo/**`：各範例城市的同類檔案。
- `cities/*/data/poi/candidates.json`：以 OSM 搜尋得到的景點候選。
- `data/poi/overrides.json`、`data/poi/manual-locations.json` 中標示來源為 OSM 的座標。
- `data/items.json`、`data/poi/poi-scene.json`：由景點與 OSM 場景計算產生的衍生檔。

`data/geo/preview-core.png` 與 `data/geo/preview-core.svg` 是以上述資料繪製的預覽圖，屬於產出作品（Produced Work），使用時請同樣標示「© OpenStreetMap contributors」。

## 2. 資料檔整體：資料庫 ODbL 1.0、內容 DbCL 1.0

`data/` 與 `cities/*/data/` 內的資料庫整體依 Open Database License 1.0（ODbL）提供。資料庫內的個別內容，包含自行撰寫的景點摘要、題庫、行程說明與事實整理，依 Database Contents License 1.0（DbCL）提供。

- ODbL 1.0：https://opendatacommons.org/licenses/odbl/1-0/
- DbCL 1.0：https://opendatacommons.org/licenses/dbcl/1-0/

你重新散布或改作這些資料時，必須標示來源、沿用相同授權，並保留本文件的來源標示。

## 3. 高雄市門牌坐標資料

`data/poi/seed.json` 中 `geocode.method` 為 `addrpoint` 的景點，其座標取自政府開放資料「高雄市115年門牌坐標資料-TWD97」。

顯名聲明（依政府資料開放授權條款第 1 版附件格式）：

- 高雄市政府民政局 2026 高雄市115年門牌坐標資料-TWD97（115年11月版）
- 此開放資料依政府資料開放授權條款 (Open Government Data License) 進行公眾釋出，使用者於遵守本條款各項規定之前提下，得利用之。
- 條款全文：https://data.gov.tw/license

## 4. 政府開放資料測試樣本

這些樣本只用於自動化測試；你的站正式使用即時資料時，請自行向各平台申請金鑰並遵守其條款，並依條款標示資料來源。

`tools/transit/fixtures/*` 是由交通部 TDX 運輸資料流通服務實際回應整理的測試樣本（高雄捷運與輕軌的即時到離站電子看板，LiveBoard v2）。這些資料依「交通部運輸資料流通服務平臺資料授權利用條款」（112 年 10 月 26 日訂頒）提供，該條款允許免審核提供資料以重製、散布、改作等方式利用並得再轉授權，條件是清楚標示資料來源。標示：

- 資料來源：交通部運輸資料流通服務平臺（https://tdx.transportdata.tw/ ）
- 條款全文：https://tdx.transportdata.tw/term

`tools/weather/fixtures/*` 是由中央氣象署開放資料實際回應整理的測試樣本（氣象觀測站-全測站逐時氣象資料 O-A0001-001、鄉鎮天氣預報 F-D0047-065）。顯名聲明：

- 中央氣象署 2026 氣象開放資料平臺 氣象觀測站-全測站逐時氣象資料（O-A0001-001）與鄉鎮天氣預報（F-D0047-065）
- 此開放資料依政府資料開放授權條款 (Open Government Data License) 進行公眾釋出，使用者於遵守本條款各項規定之前提下，得利用之。
- 條款全文：https://data.gov.tw/license

## 5. 大眾運輸時刻

`data/transit/schedule.json` 是高雄捷運公司公告首末班車與時刻的事實整理，附有來源網址；站間距離由 OSM 軌道資料計算，屬 OSM 衍生部分。班表會調整，部署前請自行確認最新班表。

## 6. 未包含的內容

下列內容不在本 repo 內：

- Google 地圖商家資訊與評價。
- 使用者投稿的景點內容。
- 高雄範例的景點研究工作檔，以及所有城市的 OSM 原始下載檔。

因此高雄範例是預先建好的成品，無法從原始研究檔完整重建。馬祖範例附有景點研究檔 `cities/matsu/data/poi/research/matsu-20261130.json`（產生 `seed.json` 的輸入），其內容依第 2 節以 DbCL 1.0 提供；OSM 原始檔需自行以 Overpass 下載。馬祖範例另附官方英文島名來源紀錄 `cities/matsu/research/piece-en-20261203.json`（記錄馬祖國家風景區官網的頁面標題與網址，內容為事實整理），同樣依第 2 節以 DbCL 1.0 提供。

## 7. 第三方程式

- three.js（MIT）：網頁執行時由 jsDelivr 載入，不在本 repo 內。
- numpy、shapely（BSD）：第三型建立城市時使用，由使用者自行安裝，不在本 repo 內。
