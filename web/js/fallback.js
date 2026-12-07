// 3D 失敗退路（backlog N3）：獨立的傳統 script，不依賴 three，也不依賴 main.js，three 或 main.js 載入失敗時仍會執行。
// 功能：?view=text 直接導向文字版；偵測 WebGL 不可用、module 不支援或載入失敗、渲染器錯誤、context lost、載入逾時，
// 顯示提示面板（改看文字版／繼續等待），不強制跳走。正常開機時面板永不出現。
// 文字版只存在於正式站根目錄（/list/、/poi/<id-slug>/ 與 /en/ 對應頁），連結一律用根目錄絕對路徑。
// 為相容舊瀏覽器，語法限 ES5；也可在 node 載入（module.exports）做純函式測試。
(function () {
  "use strict";

  var TIMEOUT_MS = 20000; // 載入逾時：開機流程（hideLoading）在這段時間內沒完成就提示，使用者可選繼續等待
  var CONTEXT_WAIT_MS = 5000; // WebGL context lost 後等待自動恢復的時間，超過視為無法恢復
  var MAP_URL = "/poi-paths.json"; // build_pages.mjs 輸出的 景點 id -> 頁面 slug 對照，只在需要導向時才讀取
  var MAP_WAIT_MS = 2500; // ?view=text 等對照檔的上限，逾時連到目錄頁

  // 解析查詢字串（不用 URLSearchParams：舊瀏覽器正是這支程式要服務的對象）
  function parseSearch(search) {
    var out = {};
    var q = String(search || "").replace(/^\?/, "");
    if (!q) return out;
    var parts = q.split("&");
    for (var i = 0; i < parts.length; i++) {
      if (!parts[i]) continue;
      var eq = parts[i].indexOf("=");
      var k = eq < 0 ? parts[i] : parts[i].slice(0, eq);
      var v = eq < 0 ? "" : parts[i].slice(eq + 1);
      try { k = decodeURIComponent(k.replace(/\+/g, " ")); v = decodeURIComponent(v.replace(/\+/g, " ")); } catch (e) { continue; }
      if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
    }
    return out;
  }

  var POI_ID = /^[A-Za-z0-9-]{1,40}$/;

  // 決定文字版網址（純函式）。map 為 id -> slug 對照，沒有或查不到時回目錄頁。
  function textUrl(search, map) {
    var p = parseSearch(search);
    var prefix = p.lang === "en" ? "/en" : "";
    var id = p.poi;
    if (id && POI_ID.test(id) && map && Object.prototype.hasOwnProperty.call(map, id) && /^[a-z0-9-]+$/.test(map[id])) {
      return prefix + "/poi/" + map[id] + "/";
    }
    return prefix + "/list/";
  }

  var STR = {
    zh: {
      title: "你的瀏覽器無法顯示 3D 地圖",
      slowTitle: "3D 地圖載入比預期久",
      body: "這台裝置或瀏覽器無法啟動 3D 畫面。文字版有完整的景點、美食與行程資料，可以直接閱讀。",
      slowBody: "網路較慢或裝置效能較低時會花比較多時間。可以繼續等待、重新整理頁面再試一次，也可以先看文字版。",
      text: "改看文字版",
      wait: "繼續等待",
    },
    en: {
      title: "Your browser cannot show the 3D map",
      slowTitle: "The 3D map is taking longer than expected",
      body: "This device or browser could not start the 3D view. The text version has the full set of sights, food and itineraries.",
      slowBody: "A slow network or a low-power device can take longer. You can keep waiting, reload the page to try again, or read the text version meanwhile.",
      text: "Read the text version",
      wait: "Keep waiting",
    },
  };

  var api = { parseSearch: parseSearch, textUrl: textUrl, TIMEOUT_MS: TIMEOUT_MS, CONTEXT_WAIT_MS: CONTEXT_WAIT_MS, STR: STR };

  if (typeof document === "undefined" || typeof location === "undefined") {
    if (typeof module === "object" && module.exports) module.exports = api;
    return;
  }

  function hasWebGL() {
    try {
      var c = document.createElement("canvas");
      var gl = c.getContext("webgl2") || c.getContext("webgl") || c.getContext("experimental-webgl");
      if (!gl) return false;
      var ext = gl.getExtension && gl.getExtension("WEBGL_lose_context");
      if (ext) ext.loseContext(); // 立刻釋放探測用的 context，不佔瀏覽器的 context 上限
      return true;
    } catch (e) {
      return false;
    }
  }

  var doc = document.documentElement;
  var params = parseSearch(location.search);
  var lang = params.lang === "en" ? "en" : "zh";
  var S = STR[lang];
  var isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  // 測試開關只在本機生效：?__fb=nowebgl 模擬無 WebGL；?__fb=timeout 把逾時縮短為 400 毫秒
  var testFlag = isLocal ? params.__fb : "";
  var timeoutMs = testFlag === "timeout" ? 400 : TIMEOUT_MS;

  var map = null;
  var mapState = 0; // 0 未讀、1 讀取中、2 完成（成功或失敗）
  var mapWaiters = [];
  function loadMap(cb) {
    if (mapState === 2) { cb(); return; }
    mapWaiters.push(cb);
    if (mapState === 1) return;
    mapState = 1;
    var done = function (m) {
      if (mapState === 2) return;
      mapState = 2;
      map = m;
      var w = mapWaiters;
      mapWaiters = [];
      for (var i = 0; i < w.length; i++) w[i]();
    };
    try {
      var x = new XMLHttpRequest();
      x.open("GET", MAP_URL);
      x.onload = function () {
        var m = null;
        try { if (x.status === 200) m = JSON.parse(x.responseText); } catch (e) { m = null; }
        done(m);
      };
      x.onerror = function () { done(null); };
      x.send();
    } catch (e) {
      done(null);
    }
  }
  function needsMap() { return !!(params.poi && POI_ID.test(params.poi)); }

  // ?view=text：直接導向文字版（有 ?poi= 時先等對照檔，上限 MAP_WAIT_MS）
  if (params.view === "text") {
    api.redirecting = true;
    var went = false;
    var go = function () { if (!went) { went = true; location.replace(textUrl(location.search, map)); } };
    if (needsMap()) { loadMap(go); setTimeout(go, MAP_WAIT_MS); } else go();
  }

  var ready = false;
  var panel = null;
  var panelKind = "";
  var timer = null;

  function close() {
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    panel = null;
    panelKind = "";
  }

  function show(kind) {
    if (api.redirecting) return;
    if (panel) { if (panelKind === "timeout" && kind !== "timeout") close(); else return; }
    if (kind === "timeout" && ready) return;
    var slow = kind === "timeout";
    panel = document.createElement("div");
    panel.className = "fb-panel";
    panel.setAttribute("role", "alertdialog");
    panel.setAttribute("aria-labelledby", "fb-title");
    panel.setAttribute("aria-describedby", "fb-body");
    panel.setAttribute("data-kind", kind);
    var box = document.createElement("div");
    box.className = "fb-box";
    var h = document.createElement("h2");
    h.id = "fb-title";
    h.textContent = slow ? S.slowTitle : S.title;
    var p = document.createElement("p");
    p.id = "fb-body";
    p.textContent = slow ? S.slowBody : S.body;
    var row = document.createElement("div");
    row.className = "fb-actions";
    var a = document.createElement("a");
    a.className = "fb-btn fb-primary";
    a.href = textUrl(location.search, map);
    a.textContent = S.text;
    row.appendChild(a);
    if (slow) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "fb-btn fb-secondary";
      b.textContent = S.wait;
      b.onclick = close;
      row.appendChild(b);
    }
    box.appendChild(h);
    box.appendChild(p);
    box.appendChild(row);
    panel.appendChild(box);
    (document.body || doc).appendChild(panel);
    panelKind = kind;
    try { a.focus(); } catch (e) { /* 舊瀏覽器忽略 */ }
    if (needsMap()) loadMap(function () { a.href = textUrl(location.search, map); });
  }

  api.show = show;
  api.fail = function (kind) { show(kind || "error"); };
  // 開機完成（ui.js hideLoading 呼叫）：取消逾時，並收起仍在顯示的逾時提示
  api.ready = function () {
    ready = true;
    if (timer) { clearTimeout(timer); timer = null; }
    if (panelKind === "timeout") close();
  };
  // main.js 建立渲染器後呼叫：context lost 超過 CONTEXT_WAIT_MS 未恢復才提示
  api.watchContext = function (canvas) {
    var t = null;
    canvas.addEventListener("webglcontextlost", function () {
      if (t) clearTimeout(t);
      t = setTimeout(function () { show("context"); }, CONTEXT_WAIT_MS);
    }, false);
    canvas.addEventListener("webglcontextrestored", function () {
      if (t) { clearTimeout(t); t = null; }
      if (panelKind === "context") close();
    }, false);
  };

  window.khFallback = api;
  if (typeof module === "object" && module.exports) module.exports = api;

  if (api.redirecting) return;

  // 偵測：ES module 支援、WebGL
  function start() {
    if (!("noModule" in HTMLScriptElement.prototype)) { show("module"); return; }
    if (testFlag === "nowebgl" || !hasWebGL()) show("webgl");
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);

  timer = setTimeout(function () { timer = null; show("timeout"); }, timeoutMs);
})();
