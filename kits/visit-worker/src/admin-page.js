// 串門子後台頁（單檔 HTML：樣式與腳本內嵌，不載入外部資源；腳本用 CSP nonce）。
// 頁面只用 textContent 組畫面，名冊與對方站台的資料（站名、網址）一律當純文字。
const PAGE = String.raw`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>串門子後台</title>
<style>
:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #1c2330; --card: #fff; --line: #d5dae3; --mute: #5b6578; --ok: #1d7a46; --bad: #b3261e; --btn: #2457a6; }
@media (prefers-color-scheme: dark) { :root { --bg: #14181f; --fg: #e6e9ef; --card: #1d232d; --line: #333c4b; --mute: #9aa4b6; --ok: #5bc487; --bad: #ff8a80; --btn: #7aa7ee; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, "Noto Sans TC", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 16px; }
h1 { font-size: 1.3rem; margin: 8px 0 16px; }
h2.sec { font-size: 1.1rem; margin: 24px 0 8px; }
article { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 10px 0; }
article h3 { font-size: 1.05rem; margin: 0 0 4px; }
.row { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; color: var(--mute); font-size: .92rem; overflow-wrap: anywhere; }
.badge { font-weight: 600; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
button, input, select { font: inherit; min-height: 44px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); }
button { cursor: pointer; border-color: var(--btn); color: var(--btn); }
button.danger { border-color: var(--bad); color: var(--bad); }
button:disabled { opacity: .5; cursor: default; }
section.panel { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; margin: 10px 0; }
input { width: min(100%, 360px); box-sizing: border-box; }
.bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0; }
#msg { min-height: 1.6em; color: var(--mute); }
#msg.err { color: var(--bad); }
</style>
</head>
<body>
<main>
<h1>串門子後台</h1>
<p id="msg" role="status"></p>
<section class="panel" aria-label="串門子開關">
<div class="bar">
<strong>串門子：</strong>
<span id="state-now">載入中</span>
<button type="button" id="toggle" disabled>切換</button>
</div>
<div class="row" id="state-site"></div>
<div class="row" id="state-card"></div>
<div class="row">打開時會向名冊登記本站；關閉後，你的 status 不再列出鄰居，也會在名冊的下次確認時標成停用。已加入的清單會保留。</div>
</section>

<h2 class="sec">已加入的站</h2>
<div id="joined"></div>

<h2 class="sec">名冊列表</h2>
<form id="search" class="bar" autocomplete="off">
<input id="q" type="search" maxlength="100" placeholder="搜尋站名、城市或網址" aria-label="搜尋站名、城市或網址">
<select id="kind" aria-label="依類型篩選">
<option value="">全部類型</option>
<option value="travel-map">travel-map</option>
<option value="policy">policy</option>
<option value="community">community</option>
<option value="portfolio">portfolio</option>
<option value="other">other</option>
</select>
<button type="submit">搜尋</button>
</form>
<div id="list"></div>
<div class="bar" id="pager"></div>

<h2 class="sec">用網址加入</h2>
<form id="join" class="bar" autocomplete="off">
<input id="join-url" type="text" inputmode="url" placeholder="https://對方網站" aria-label="要加入的網站網址">
<button type="submit">加入</button>
</form>
</main>
<script nonce="__NONCE__">
(function () {
  var page = 1;
  var enabled = false;
  var msg = document.getElementById("msg");
  function say(text, err) { msg.textContent = text; msg.className = err ? "err" : ""; }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }
  function name(card) { return (card && card.name && card.name.zh) || "（未命名）"; }
  function fmt(ms) { return ms ? new Date(ms).toLocaleString("zh-TW", { hour12: false }) : "-"; }
  async function call(method, path, body) {
    var init = { method: method, headers: {} };
    if (body) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    var res = await fetch(path, init);
    var data = null;
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
    return data;
  }
  function showState(s) {
    enabled = !!s.enabled;
    document.getElementById("state-now").textContent = enabled ? "已打開" : "已關閉";
    document.getElementById("state-now").className = enabled ? "badge ok" : "badge bad";
    var t = document.getElementById("toggle");
    t.disabled = false;
    t.textContent = enabled ? "關閉" : "打開";
    document.getElementById("state-site").textContent = "本站：" + (s.site_url || "尚未設定 SITE_URL") + "　名冊：" + s.directory;
    document.getElementById("state-card").textContent = s.card_error ? "名片設定有誤：" + s.card_error : "名片設定正常，名冊讀取網址為 " + s.card_url;
    document.getElementById("state-card").className = s.card_error ? "row bad" : "row";
  }
  async function loadState() {
    try { showState(await call("GET", "/api/admin/visit/state")); } catch (e) { say(e.message, true); }
  }
  async function setEnabled(next) {
    try {
      var r = await call("POST", "/api/admin/visit/settings", { enabled: next });
      await loadState();
      if (next && r.register && !r.register.ok) say("已打開，但向名冊登記失敗：" + r.register.reason + "。可以先關閉再打開重試，或到名冊登記頁手動登記。", true);
      else say(next ? "已打開，並已向名冊登記" : "已關閉");
      await Promise.all([loadJoined(), load(1)]);
    } catch (e) { say(e.message, true); }
  }
  async function join(site) {
    try {
      await call("POST", "/api/admin/visit/join", { site_url: site });
      say("已加入 " + site);
      await Promise.all([loadJoined(), load(page)]);
    } catch (e) { say(e.message, true); }
  }
  async function leave(site) {
    try {
      await call("POST", "/api/admin/visit/leave", { site_url: site });
      say("已移除 " + site);
      await Promise.all([loadJoined(), load(page)]);
    } catch (e) { say(e.message, true); }
  }
  function card(s) {
    var a = el("article");
    a.appendChild(el("h3", name(s)));
    var r = el("div", undefined, "row");
    r.appendChild(el("span", s.site_url));
    if (s.city && s.city.zh) r.appendChild(el("span", s.city.zh));
    if (s.kind) r.appendChild(el("span", "類型：" + s.kind));
    if (typeof s.item_count === "number") r.appendChild(el("span", s.item_count + " " + ((s.item_label && s.item_label.zh) || "項")));
    a.appendChild(r);
    return a;
  }
  function item(s) {
    var a = card(s);
    var act = el("div", undefined, "bar");
    if (s.joined) act.appendChild(el("span", "已加入", "badge ok"));
    else {
      var b = el("button", "加入");
      b.type = "button";
      b.onclick = function () { if (confirm("確定加入 " + s.site_url + "？")) join(s.site_url); };
      act.appendChild(b);
    }
    a.appendChild(act);
    return a;
  }
  async function loadJoined() {
    var box = document.getElementById("joined");
    try {
      var r = await call("GET", "/api/admin/visit/joined");
      box.replaceChildren.apply(box, r.joined.length ? r.joined.map(function (j) {
        var a = card(j.card);
        var info = el("div", undefined, "row");
        info.appendChild(el("span", j.active ? "顯示中" : "確認失敗（暫不顯示）", "badge " + (j.active ? "ok" : "bad")));
        info.appendChild(el("span", "加入：" + fmt(j.joined_at)));
        info.appendChild(el("span", "最近確認：" + fmt(j.confirmed_at)));
        a.appendChild(info);
        var act = el("div", undefined, "bar");
        var b = el("button", "移除");
        b.type = "button";
        b.className = "danger";
        b.onclick = function () { if (confirm("確定移除 " + j.site_url + "？")) leave(j.site_url); };
        act.appendChild(b);
        a.appendChild(act);
        return a;
      }) : [el("p", "還沒有加入任何站。")]);
    } catch (e) { say(e.message, true); }
  }
  async function load(p) {
    page = p;
    var list = document.getElementById("list");
    var pager = document.getElementById("pager");
    if (!enabled) { list.replaceChildren(el("p", "請先打開串門子，才能讀取名冊列表。")); pager.replaceChildren(); return; }
    try {
      var qs = "";
      var q = document.getElementById("q").value.trim();
      if (q) qs += "&q=" + encodeURIComponent(q);
      var kind = document.getElementById("kind").value;
      if (kind) qs += "&kind=" + encodeURIComponent(kind);
      var r = await call("GET", "/api/admin/visit/directory?page=" + p + qs);
      list.replaceChildren.apply(list, r.sites.length ? r.sites.map(item) : [el("p", "沒有符合的站。")]);
      var prev = el("button", "上一頁"); prev.type = "button"; prev.disabled = p <= 1; prev.onclick = function () { load(p - 1); };
      var next = el("button", "下一頁"); next.type = "button"; next.disabled = p >= r.total_pages; next.onclick = function () { load(p + 1); };
      pager.replaceChildren(prev, el("span", "第 " + p + " 頁，共 " + r.total_pages + " 頁（" + r.total + " 個站）"), next);
    } catch (e) { list.replaceChildren(); pager.replaceChildren(); say(e.message, true); }
  }
  document.getElementById("toggle").onclick = function () {
    var next = !enabled;
    if (confirm(next ? "打開串門子並向名冊登記本站？" : "關閉串門子？你的 status 會停止列出鄰居。")) setEnabled(next);
  };
  document.getElementById("search").onsubmit = function (ev) { ev.preventDefault(); load(1); };
  document.getElementById("kind").onchange = function () { load(1); };
  document.getElementById("join").onsubmit = function (ev) {
    ev.preventDefault();
    var v = document.getElementById("join-url").value.trim();
    if (v && confirm("確定加入 " + v + "？")) join(v);
  };
  (async function () { await loadState(); await Promise.all([loadJoined(), load(1)]); })();
})();
</script>
</body>
</html>
`;

export const adminPage = (nonce) => PAGE.replace("__NONCE__", nonce);
