# 景點與美食資料格式（POI）

每個研究檔是一個 JSON 陣列，每筆一個物件。UTF-8、2 格縮排。

## 欄位

| 欄位 | 型別 | 必填 | 說明 |
|---|---|---|---|
| `slug` | string | 是 | 英數小寫加連字號，全資料唯一，例：`pier2-art-center` |
| `name` | string | 是 | 正式中文名稱（店家用招牌名） |
| `name_en` | string | 否 | 英文名，官方有才填 |
| `kind` | `"spot"` 或 `"food"` | 是 | 景點或美食 |
| `category` | string | 是 | 見下方類別表 |
| `district` | string | 是 | 行政區全名，例：`鹽埕區` |
| `address` | string | 是 | 完整地址，含「高雄市」與區名；景點無門牌時寫最接近的路名 |
| `lat`、`lng` | number | 否 | 研究階段可留空，合併時用地址與 OSM 地理編碼補上 |
| `summary` | string | 是 | 一句白話說明，40 字以內，自己的話改寫，不可照抄來源 |
| `highlights` | string[] | 是 | 2 至 3 條重點，盡量含數字（年份、價格、長度） |
| `meal_slots` | string[] | food 必填 | `breakfast`、`lunch`、`afternoon`、`dinner`、`night` 的子集，依營業時間判斷 |
| `best_time` | string[] | spot 必填 | 同上五個值，表示最推薦的時段 |
| `hours` | string | 否 | 來源公告的營業或開放時間原文；查不到留空 |
| `price_level` | 1 到 4 | food 必填 | 1：每人 100 元以下；2：100 至 300；3：300 至 800；4：800 以上 |
| `indoor` | boolean | 是 | 是否為室內（下雨推薦用） |
| `featured` | boolean | 是 | 是否為精選地標（手工建模），全資料約 15 到 20 筆為 true |
| `tags` | string[] | 否 | 自由標籤，例：`老店`、`排隊`、`拍照` |
| `sources` | object[] | 是 | 至少 1 筆，盡量 2 筆。`{ "url", "title", "accessed": "2026-10-24" }` |
| `operating_evidence` | string | food 必填 | 2025 年以後仍在營業的證據說明，例：「2026-08 部落格食記」 |
| `confidence` | `"high"` 或 `"medium"` | 是 | high：官方或兩個獨立來源一致；medium：單一來源 |

## 類別

- spot：`landmark`（地標建築）、`museum`（美術館、博物館）、`art`（藝文園區）、`park`（公園、綠地）、`temple`（廟宇、宗教）、`historic`（古蹟、老街區）、`beach`（海灘、海岸）、`viewpoint`（觀景點、山）、`market`（市場、商圈）、`nightmarket`（夜市）、`shopping`（百貨、購物）、`nature`（自然景觀、農場）
- food：`breakfast`（早餐店）、`snack`（小吃）、`noodle`（麵食）、`rice`（飯類、便當）、`seafood`（海產）、`hotpot`（火鍋、鍋物）、`dessert`（甜點、豆花）、`ice`（冰品）、`cafe`（咖啡廳）、`drink`（飲料、茶飲）、`bakery`（麵包、糕餅）、`restaurant`（餐廳）

## 規則

1. 只收真實存在且 2025 年以後仍營業的店家與景點；查到歇業、搬遷未確認的不收。
2. 不照抄來源文字；summary 與 highlights 用自己的話。
3. 不收個人住家、私人資訊。
4. 不使用官方吉祥物或機構標誌。
