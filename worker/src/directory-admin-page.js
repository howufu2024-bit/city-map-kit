// 名冊後台頁（單檔 HTML：樣式與腳本內嵌，不載入外部資源；腳本用 CSP nonce）。
// 頁面只用 textContent 組畫面，名冊資料（站名、網址、封鎖理由）一律當純文字。
const PAGE = String.raw`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>串門子名冊後台</title>
<style>
:root { color-scheme: light dark; --bg: #f6f7f9; --fg: #1c2330; --card: #fff; --line: #d5dae3; --mute: #5b6578; --ok: #1d7a46; --bad: #b3261e; --btn: #2457a6; }
@media (prefers-color-scheme: dark) { :root { --bg: #14181f; --fg: #e6e9ef; --card: #1d232d; --line: #333c4b; --mute: #9aa4b6; --ok: #5bc487; --bad: #ff8a80; --btn: #7aa7ee; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, "Noto Sans TC", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 16px; }
h1 { font-size: 1.3rem; margin: 8px 0 16px; }
article { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; margin: 10px 0; }
article h2 { font-size: 1.05rem; margin: 0 0 4px; }
.row { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; color: var(--mute); font-size: .92rem; }
.badge { font-weight: 600; }
.ok { color: var(--ok); }
.bad { color: var(--bad); }
button, input { font: inherit; min-height: 44px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); }
button { cursor: pointer; border-color: var(--btn); color: var(--btn); }
button.danger { border-color: var(--bad); color: var(--bad); }
button:disabled { opacity: .5; cursor: default; }
button.tab[aria-pressed="true"] { background: var(--btn); color: var(--card); }
select { font: inherit; min-height: 44px; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); }
section.panel { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 14px; margin: 10px 0; }
input { width: min(100%, 360px); box-sizing: border-box; }
.bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 12px 0; }
#msg { min-height: 1.6em; color: var(--mute); }
#msg.err { color: var(--bad); }
</style>
</head>
<body>
<main>
<h1>串門子名冊後台</h1>
<p id="msg" role="status"></p>
<section class="panel" aria-label="登記方式">
<div class="bar">
<strong>登記方式：</strong>
<span id="review-now"></span>
<button type="button" id="review-toggle">切換</button>
</div>
<div class="row" id="review-hint">自動通過：驗證通過就列出。手動審核：新登記的站先進「待審核」，核准後才公開。切換只影響之後的新登記，待審站不會因切回自動而被放出。</div>
</section>
<div class="bar">
<button type="button" class="tab" id="tab-all" aria-pressed="true">全部</button>
<button type="button" class="tab" id="tab-pending" aria-pressed="false">待審核</button>
</div>
<form id="search" class="bar" autocomplete="off">
<input id="q" type="search" maxlength="100" placeholder="搜尋站名或網址" aria-label="搜尋站名或網址">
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
<form id="unblock" class="bar" autocomplete="off">
<input id="unblock-url" type="text" inputmode="url" placeholder="https://對方網站" aria-label="要解封的網站網址">
<button type="submit">解封</button>
</form>
</main>
<script nonce="__NONCE__">
(function () {
  var page = 1;
  var tab = "all";
  var review = 0;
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
  async function setBlocked(site, blocked, reason) {
    try {
      await call("POST", "/api/admin/directory/block", { site_url: site, blocked: blocked, reason: reason });
      say(blocked ? "已封鎖（拒絕）" : "已解封");
      await load(page);
    } catch (e) { say(e.message, true); }
  }
  async function setApproved(site) {
    try {
      await call("POST", "/api/admin/directory/approve", { site_url: site });
      say("已核准，已出現在公開列表");
      await load(page);
    } catch (e) { say(e.message, true); }
  }
  function showReview() {
    document.getElementById("review-now").textContent = review === 1 ? "手動審核" : "自動通過";
    document.getElementById("review-toggle").textContent = review === 1 ? "改為自動通過" : "改為手動審核";
  }
  async function loadReview() {
    try { review = (await call("GET", "/api/admin/directory/settings")).directory_review === 1 ? 1 : 0; showReview(); }
    catch (e) { say(e.message, true); }
  }
  function setTab(t) {
    tab = t;
    document.getElementById("tab-all").setAttribute("aria-pressed", t === "all" ? "true" : "false");
    document.getElementById("tab-pending").setAttribute("aria-pressed", t === "pending" ? "true" : "false");
    load(1);
  }
  function item(s) {
    var a = el("article");
    a.appendChild(el("h2", name(s.card)));
    var r1 = el("div", undefined, "row");
    r1.appendChild(el("span", s.site_url));
    r1.appendChild(s.blocked ? el("span", "已封鎖", "badge bad") : !s.approved ? el("span", "待審核", "badge bad") : el("span", s.status === "active" ? "列出中" : "停用", "badge " + (s.status === "active" ? "ok" : "")));
    if (s.kind) r1.appendChild(el("span", "類型：" + s.kind));
    a.appendChild(r1);
    var r2 = el("div", undefined, "row");
    r2.appendChild(el("span", "登記：" + fmt(s.registered_at)));
    r2.appendChild(el("span", "最近確認：" + fmt(s.confirmed_at)));
    a.appendChild(r2);
    if (s.blocked && s.block_reason) a.appendChild(el("div", "封鎖原因：" + s.block_reason, "row"));
    var act = el("div", undefined, "bar");
    if (!s.approved && !s.blocked) {
      var ok = el("button", "核准");
      ok.type = "button";
      ok.onclick = function () { if (confirm("確定核准 " + s.site_url + "？核准後它會出現在公開名冊列表。")) setApproved(s.site_url); };
      act.appendChild(ok);
    }
    var b = el("button", s.blocked ? "解封" : !s.approved ? "拒絕" : "封鎖");
    b.type = "button";
    if (!s.blocked) b.className = "danger";
    b.onclick = function () {
      if (s.blocked) { if (confirm("確定解封 " + s.site_url + "？")) setBlocked(s.site_url, false); return; }
      var verb = s.approved ? "封鎖" : "拒絕";
      var reason = prompt(verb + "「" + name(s.card) + "」的原因（選填，最多 200 字）：", "");
      if (reason === null) return;
      if (confirm("確定" + verb + " " + s.site_url + "？" + verb + "後它不會再出現在任何站的名冊列表。")) setBlocked(s.site_url, true, reason.trim());
    };
    act.appendChild(b);
    a.appendChild(act);
    return a;
  }
  async function load(p) {
    page = p;
    var list = document.getElementById("list");
    var pager = document.getElementById("pager");
    say("載入中…");
    try {
      var qs = "";
      if (tab === "pending") qs += "&tab=pending";
      var q = document.getElementById("q").value.trim();
      if (q) qs += "&q=" + encodeURIComponent(q);
      var kind = document.getElementById("kind").value;
      if (kind) qs += "&kind=" + encodeURIComponent(kind);
      var r = await call("GET", "/api/admin/directory?page=" + p + qs);
      list.replaceChildren.apply(list, r.sites.length ? r.sites.map(item) : [el("p", tab === "pending" ? "目前沒有待審核的站。" : "沒有符合的站。")]);
      var prev = el("button", "上一頁"); prev.type = "button"; prev.disabled = p <= 1; prev.onclick = function () { load(p - 1); };
      var next = el("button", "下一頁"); next.type = "button"; next.disabled = p >= r.total_pages; next.onclick = function () { load(p + 1); };
      pager.replaceChildren(prev, el("span", "第 " + p + " 頁，共 " + r.total_pages + " 頁（" + r.total + " 個站）"), next);
      say("");
    } catch (e) { say(e.message, true); }
  }
  document.getElementById("unblock").onsubmit = function (ev) {
    ev.preventDefault();
    var v = document.getElementById("unblock-url").value.trim();
    if (v && confirm("確定解封 " + v + "？")) setBlocked(v, false);
  };
  document.getElementById("review-toggle").onclick = async function () {
    var next = review === 1 ? 0 : 1;
    if (!confirm(next === 1 ? "改為手動審核？之後新登記的站要核准才會公開。" : "改為自動通過？之後新登記的站驗證通過就公開。已在待審的站不會自動核准。")) return;
    try {
      review = (await call("POST", "/api/admin/directory/settings", { directory_review: next })).directory_review;
      showReview();
      say("登記方式已更新");
    } catch (e) { say(e.message, true); }
  };
  document.getElementById("tab-all").onclick = function () { setTab("all"); };
  document.getElementById("tab-pending").onclick = function () { setTab("pending"); };
  document.getElementById("search").onsubmit = function (ev) { ev.preventDefault(); load(1); };
  document.getElementById("kind").onchange = function () { load(1); };
  loadReview();
  load(1);
})();
</script>
</body>
</html>
`;

export const adminPage = (nonce) => PAGE.replace("__NONCE__", nonce);
