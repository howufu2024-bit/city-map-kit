# 串門子鄰居元件 visit-widget.js

給沒有 3D 地圖的網站使用。一行嵌入，讀取自己的 `/api/visit/status`，畫出一列「鄰居小島」卡片。點卡片會播放不超過 0.7 秒的開船或飛機動畫，再用新分頁開啟對方網站。協定為 `khmap-visit/1`。

## 嵌入

```html
<div id="khmap-visit"></div>
<script src="visit-widget.js" data-status="https://example.org/api/visit/status" defer></script>
```

只需要這一個 JS 檔，不載入任何外部字型、圖片或 CDN。

## 屬性

| 屬性 | 說明 | 預設 |
|---|---|---|
| `data-status` | status 的完整網址 | 無 |
| `data-api` | 資料代理的 `api_url`，元件自動接上 `/api/visit/status` | 無 |
| `data-target` | 容器的 CSS 選擇器 | `#khmap-visit` |
| `data-lang` | `zh` 或 `en` | 依 `document.documentElement.lang`：`zh` 開頭用中文，否則英文 |

`data-status` 與 `data-api` 都沒給時，使用目前網站的 `/api/visit/status`。同時給兩者時，`data-status` 優先。找不到容器時，元件會在 script 標籤後面自動建立一個。

跨網域讀取 status 時，對方的 status 端點需回傳 CORS 標頭（`Access-Control-Allow-Origin`）。

## 行為

1. 讀取 status。協定不是 `khmap-visit/1`、`enabled` 不是 `true`、`joined` 為空或讀取失敗時，不顯示任何東西，也不會丟出錯誤。
2. 每張卡片顯示主題色小島、站名、城市與網址主機名稱。最多 50 站，過長的字串會截斷。
3. 點擊卡片：隨機播放開船或飛機動畫（約 0.7 秒），再開新分頁並切斷 `opener`。瀏覽器擋下新分頁時，卡片上會出現可點的連結。
4. 系統設定「減少動態效果」（`prefers-reduced-motion: reduce`）時不播動畫，直接開啟。
5. 鍵盤操作：Tab 聚焦，Enter 或空白鍵觸發。每張卡片有 `aria-label`。

## 安全

- 來自 status 的文字一律用 `textContent` 寫入，不使用 `innerHTML`。
- 網址只接受 `https:`。在 `localhost` 或 `127.0.0.1` 上測試時，另接受同樣主機的 `http:`。其他網址略過該站。
- 顏色只接受 `#rrggbb`，否則使用預設色。
- 使用 Shadow DOM 隔離樣式，不影響宿主網站。淺色與深色模式皆可讀，寬 320 px 的手機卡片會自動換行。

## 本機示範與測試

在專案根目錄執行（與 [docs/setup/type1-visit.md](../../docs/setup/type1-visit.md) 步驟 5 相同，不下載任何套件）：

```
ROOT=kits/widget PORT=8974 node tools/dev-server.mjs
```

PowerShell：`$env:ROOT = "kits/widget"; $env:PORT = "8974"; node tools/dev-server.mjs`。開啟 `http://127.0.0.1:8974/demo.html`。示範資料在 `demo-status.json`，共 5 筆，畫面顯示 3 張：一筆不合法網址（`javascript:`）與一筆 `http://` 網址依規則被過濾，另有一筆不合法顏色，該卡改用預設色仍會顯示。

單元測試（Node 內建測試器）：

```
node --test "kits/widget/test/*.test.js"
```

## 在 Node 使用純函式

`visit-widget.js` 在 Node 以 `module.exports` 匯出 `parseStatus`、`safeUrl`、`safeColor`、`pickLang`、`truncate`、`resolveStatusUrl` 等純函式，瀏覽器端則以一般 script 執行。
