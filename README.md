# 城市地圖套件（City Map Kit）

以 3D 浮島地圖呈現內容的網站框架，不限於旅遊地圖：可以把一座城市的景點與美食、一組主題內容，或一份網站名單，畫成可以旋轉、縮放與瀏覽的立體地圖。程式全部是靜態網頁加選用的 Cloudflare Worker，Node 不需要 `npm install`。

## 三種型態

| 型態 | 適用情境 | 手冊 |
|---|---|---|
| 第一型「串門子」 | 你已經有網站，想加入網站互相介紹的鄰居名冊。程式在 `kits/` | [`docs/setup/type1-visit.md`](docs/setup/type1-visit.md) |
| 第二型「群島」 | 你有一組主題內容（政策、作品、知識），想畫成自訂主題的抽象群島，不綁真實地圖。範本在 `templates/policy-islands/` | [`docs/setup/type2-islands.md`](docs/setup/type2-islands.md) |
| 第三型「換城市」 | 你想為自己的縣市做真實地形的 3D 旅遊美食地圖，系統以 OpenStreetMap 自動建立地形與景點底圖 | [`docs/setup/type3-city.md`](docs/setup/type3-city.md) |

## 手冊入口

1. [`docs/SETUP.md`](docs/SETUP.md)：從這裡開始，先選型態再照做。
2. [`docs/setup/type1-visit.md`](docs/setup/type1-visit.md)、[`docs/setup/type2-islands.md`](docs/setup/type2-islands.md)、[`docs/setup/type3-city.md`](docs/setup/type3-city.md)：三型的逐步手冊。
3. [`docs/setup/keys.md`](docs/setup/keys.md)：各項金鑰與帳號的取得方式。
4. [`docs/CITY-PLAYBOOK.md`](docs/CITY-PLAYBOOK.md)：給 AI 助理的口令，讓助理照著替你操作。
5. [`docs/setup/MAINTAINER.md`](docs/setup/MAINTAINER.md)：維護者指令與回歸測試。

快速開始：clone 或以範本建立自己的 repo 後，在專案根目錄執行 `npm run setup`，依畫面選擇型態。

## 需求

- Node.js 24。不需要 `npm install`，專案沒有任何 npm 相依套件。
- 第三型另需 Python 3.14，並執行 `pip install -r requirements.txt`；另需 curl。
- 雲端部署使用 Cloudflare 與 GitHub Actions。wrangler 由手冊指令以 `npx wrangler@4.153.0` 執行，不需要全域安裝。
- 本機路徑不需要任何雲端帳號。

## 範例城市

- 高雄：完整的第三型範例，資料是預先建好的成品。設定檔在 [`cities/kaohsiung/city.config.json`](cities/kaohsiung/city.config.json)。不含 OSM 原始下載檔與景點研究工作檔，因此無法從頭完整重建；已移除使用者投稿與 Google 地圖來源的營業時間。
- 馬祖（連江縣）：第三型試點，已正式上線。設定與資料在 [`cities/matsu/`](cities/matsu/)（站台設定見 [`cities/matsu/site.config.json`](cities/matsu/site.config.json)）；公開版不附雲端資源標記 `cloud-state.json`。

根目錄的 `site.config.json` 是高雄範例站自己的設定，網址指向範例站本身。要建立新城市，請照手冊使用 `npm run setup`，不要直接部署根目錄。

## 已知限制

- 試點只涵蓋小型離島縣市。「行政區很多、需要自動合併成數座島」的城市（例如台南、台中這類）的合併模式未經實測，建立前請先小規模試跑並檢查島的分組。
- Overpass 壅塞或逾時時，退路見 [`docs/setup/type3-city.md`](docs/setup/type3-city.md)。
- 部分程式註解引用的開發規格未隨公開版提供，不影響程式執行與手冊操作。

## 中央名冊

串門子名冊 `https://directory.08009527.xyz` 是所有站共用的公開服務，由本專案作者營運，各站預設登記在這裡。要自架名冊，請見 [`worker/wrangler.directory.toml.example`](worker/wrangler.directory.toml.example) 與 [`worker/README.md`](worker/README.md)。

## 授權

- 程式碼：MIT，見 [`LICENSE`](LICENSE)。
- 地圖與景點資料檔：資料庫依 ODbL 1.0、內容依 DbCL 1.0，並含 OpenStreetMap 與政府開放資料的來源標示，詳見 [`DATA-LICENSE.md`](DATA-LICENSE.md)。
- 網頁頁尾的版權文字由各站長在 `site.config.json` 自訂；MIT 授權不要求網頁顯示版權文字。

## 參與與安全

- 參與貢獻：見 [`CONTRIBUTING.md`](CONTRIBUTING.md)。
- 安全問題回報：請勿開公開 Issue，見 [`SECURITY.md`](SECURITY.md)。

## English summary

City Map Kit is a framework for 3D floating-island map websites: a real-terrain city travel map built from OpenStreetMap, an abstract themed archipelago, or a neighbor directory for existing sites. Start at `docs/SETUP.md`. Requires Node.js 24 (no npm install); the city type also needs Python 3.14. Code is MIT; data files are ODbL 1.0 (database) and DbCL 1.0 (contents), see `DATA-LICENSE.md`.
