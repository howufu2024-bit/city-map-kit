// 名冊公開登記頁（單檔 HTML：樣式與腳本內嵌，不載入外部資源；腳本用 CSP nonce）。
// GET /register 與 GET / 回同一頁，不在 Cloudflare Access 保護範圍內。
// 頁面只用 textContent 顯示結果與錯誤訊息，伺服器回傳的文字一律當純文字。
const PAGE = String.raw`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>串門子名冊：登記你的網站</title>
<style>
:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #1c2330; --card: #fff; --line: #d5dae3; --mute: #5b6578; --ok: #1d7a46; --bad: #b3261e; --btn: #2457a6; }
@media (prefers-color-scheme: dark) { :root { --bg: #14181f; --fg: #e6e9ef; --card: #1d232d; --line: #333c4b; --mute: #9aa4b6; --ok: #5bc487; --bad: #ff8a80; --btn: #7aa7ee; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.7 system-ui, "Noto Sans TC", sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 16px; }
h1 { font-size: 1.4rem; margin: 12px 0; }
section { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; margin: 12px 0; }
code { background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; word-break: break-all; }
ol { padding-left: 1.4em; }
form { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
input, button { font: inherit; min-height: 44px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); }
input { flex: 1 1 260px; box-sizing: border-box; }
button { cursor: pointer; border-color: var(--btn); color: var(--btn); font-weight: 600; }
button:disabled { opacity: .5; cursor: default; }
#msg { min-height: 1.7em; font-weight: 600; }
#msg.ok { color: var(--ok); }
#msg.err { color: var(--bad); }
.mute { color: var(--mute); font-size: .92rem; }
</style>
</head>
<body>
<main>
<h1>串門子名冊：登記你的網站</h1>
<p>串門子是站與站互相加入的協定（<code>khmap-visit/1</code>）。登記後，你的網站會出現在名冊列表，其他站的管理員可以選擇加入你的網站當鄰居。</p>
<section>
<h2>登記前請先準備</h2>
<ol>
<li>在你的網站放好名片：<code>/.well-known/khmap-card.json</code>。</li>
<li>在你的資料代理放好 status 檔：<code>/api/visit/status</code>，內容要證明這個資料代理屬於你的網站，且串門子開關已打開。</li>
<li>網址必須是 https 加網域名稱的網站根網址，不接受 IP、埠號與路徑。</li>
</ol>
<p class="mute">名冊會到你的網站讀取名片與 status 驗證，驗證通過才會登記。每個來源 IP 每小時最多登記 10 次。</p>
</section>
<form id="f" autocomplete="off">
<input id="url" type="text" inputmode="url" required maxlength="200" placeholder="https://你的網站" aria-label="你的網站網址">
<button id="go" type="submit">送出登記</button>
</form>
<p id="msg" role="status"></p>
<p class="mute">名冊管理員可能採手動審核：登記後需等待審核通過，才會出現在公開列表。</p>
</main>
<script nonce="__NONCE__">
(function () {
  var msg = document.getElementById("msg");
  var go = document.getElementById("go");
  function say(text, cls) { msg.textContent = text; msg.className = cls || ""; }
  document.getElementById("f").onsubmit = async function (ev) {
    ev.preventDefault();
    var site = document.getElementById("url").value.trim();
    if (!site) { say("請輸入網站網址", "err"); return; }
    go.disabled = true;
    say("驗證中，請稍候…");
    try {
      var res = await fetch("/api/visit/directory/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ site_url: site })
      });
      var data = null;
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) { say((data && data.error) || ("登記失敗（HTTP " + res.status + "）"), "err"); }
      else if (data && data.pending) { say(data.message || "已收到，等待名冊管理員審核", "ok"); }
      else { say("登記成功：" + ((data && data.name && data.name.zh) || site), "ok"); }
    } catch (e) {
      say("無法連線，請稍後再試", "err");
    } finally {
      go.disabled = false;
    }
  };
})();
</script>
</body>
</html>
`;

export const registerPage = (nonce) => PAGE.replace("__NONCE__", nonce);
