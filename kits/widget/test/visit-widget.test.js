// 串門子鄰居元件的純函式測試：node --test kits/widget/test/
const test = require("node:test");
const assert = require("node:assert/strict");
const w = require("../visit-widget.js");

const card = (o = {}) => ({ name: { zh: "測試站", en: "Test" }, city: { zh: "台北", en: "Taipei" }, color: "#112233", site_url: "https://a.example.org/", ...o });
const status = (joined, o = {}) => ({ protocol: "khmap-visit/1", enabled: true, site_url: "https://me.example.org", joined, ...o });

test("status 為 null、字串、陣列時回傳空", () => {
  for (const v of [null, undefined, "x", 3, [], true]) assert.deepEqual(w.parseStatus(v, "zh"), []);
});
test("protocol 不符回傳空", () => {
  assert.deepEqual(w.parseStatus(status([card()], { protocol: "khmap-visit/2" }), "zh"), []);
});
test("enabled 為 false 或非布林 true 回傳空", () => {
  assert.deepEqual(w.parseStatus(status([card()], { enabled: false }), "zh"), []);
  assert.deepEqual(w.parseStatus(status([card()], { enabled: "true" }), "zh"), []);
});
test("joined 為空或不是陣列回傳空", () => {
  assert.deepEqual(w.parseStatus(status([]), "zh"), []);
  assert.deepEqual(w.parseStatus(status(null), "zh"), []);
});
test("合法站台正常解析", () => {
  const r = w.parseStatus(status([card()]), "zh");
  assert.equal(r.length, 1);
  assert.equal(r[0].name, "測試站");
  assert.equal(r[0].city, "台北");
  assert.equal(r[0].host, "a.example.org");
  assert.equal(r[0].color, "#112233");
});
test("joined 濾掉 http 網址", () => {
  assert.equal(w.parseStatus(status([card({ site_url: "http://a.example.org/" })]), "zh").length, 0);
});
test("javascript:、data:、ftp: 網址被拒", () => {
  for (const u of ["javascript:alert(1)", "data:text/html,x", "ftp://a.org/", "//a.org/", "a.org", ""]) {
    assert.equal(w.safeUrl(u, true), null, u);
  }
});
test("帶帳密的網址被拒", () => {
  assert.equal(w.safeUrl("https://u:p@a.org/", false), null);
});
test("本機測試：allowLocal 才接受 localhost 與 127.0.0.1 的 http", () => {
  assert.ok(w.safeUrl("http://localhost:8080/", true));
  assert.ok(w.safeUrl("http://127.0.0.1:3000/", true));
  assert.equal(w.safeUrl("http://localhost:8080/", false), null);
  assert.equal(w.safeUrl("http://evil.org/", true), null);
});
test("顏色驗證：只接受 #rrggbb，大寫轉小寫", () => {
  assert.equal(w.safeColor("#AABBCC"), "#aabbcc");
  for (const c of ["red", "#abc", "#12345g", "rgb(0,0,0)", "#1234567", null, 5, "url(x)"]) assert.equal(w.safeColor(c), "#2a7ab0", String(c));
});
test("不合法顏色的站仍保留並使用預設色", () => {
  const r = w.parseStatus(status([card({ color: "red" })]), "zh");
  assert.equal(r[0].color, "#2a7ab0");
});
test("語言選擇：data-lang 優先", () => {
  assert.equal(w.pickLang("en", "zh-TW"), "en");
  assert.equal(w.pickLang("zh", "en"), "zh");
  assert.equal(w.pickLang(" EN ", ""), "en");
});
test("語言選擇：依文件語言，zh 開頭中文，其餘英文", () => {
  assert.equal(w.pickLang(null, "zh-TW"), "zh");
  assert.equal(w.pickLang(null, "zh"), "zh");
  assert.equal(w.pickLang(null, "en-US"), "en");
  assert.equal(w.pickLang(null, ""), "en");
  assert.equal(w.pickLang("fr", "zh-Hant"), "zh");
});
test("英文介面優先用 en，缺少時退回 zh", () => {
  assert.equal(w.parseStatus(status([card()]), "en")[0].name, "Test");
  assert.equal(w.parseStatus(status([card({ name: { zh: "只有中文" } })]), "en")[0].name, "只有中文");
});
test("超過 50 站截斷為 50", () => {
  const many = Array.from({ length: 80 }, (_, i) => card({ site_url: `https://s${i}.example.org/` }));
  assert.equal(w.parseStatus(status(many), "zh").length, 50);
});
test("不合法站不佔用 50 站名額", () => {
  const bad = Array.from({ length: 10 }, () => card({ site_url: "http://x.org/" }));
  const good = Array.from({ length: 60 }, (_, i) => card({ site_url: `https://g${i}.example.org/` }));
  assert.equal(w.parseStatus(status([...bad, ...good]), "zh").length, 50);
});
test("長字串截斷並以刪節號結尾，總長不超過上限", () => {
  const t = w.truncate("a".repeat(100), 40);
  assert.equal(Array.from(t).length, 40);
  assert.ok(t.endsWith("…"));
  assert.equal(w.truncate("短", 40), "短");
  assert.equal(w.truncate(123, 5), "");
});
test("站名過長在 parseStatus 內被截斷", () => {
  const r = w.parseStatus(status([card({ name: { zh: "長".repeat(200) } })]), "zh");
  assert.equal(Array.from(r[0].name).length, 40);
});
test("截斷以字元計，不切斷代理對", () => {
  const t = w.truncate("😀".repeat(50), 10);
  assert.equal(Array.from(t).length, 10);
});
test("控制字元被取代為空白", () => {
  assert.equal(w.truncate("a\nb\tc", 10), "a b c");
});
test("name 缺少時退回主機名稱", () => {
  const r = w.parseStatus(status([card({ name: null })]), "zh");
  assert.equal(r[0].name, "a.example.org");
});
test("含 HTML 的名稱原樣保留為純文字（由 textContent 呈現）", () => {
  const r = w.parseStatus(status([card({ name: { zh: "<img src=x onerror=alert(1)>" } })]), "zh");
  assert.equal(r[0].name, "<img src=x onerror=alert(1)>");
});
test("joined 內非物件項目被略過", () => {
  assert.equal(w.parseStatus(status([null, 5, "x", card()]), "zh").length, 1);
});
test("status 網址解析：data-status、data-api、預設", () => {
  assert.equal(w.resolveStatusUrl("https://e.org/api/visit/status", null, "https://me.org/"), "https://e.org/api/visit/status");
  assert.equal(w.resolveStatusUrl("", "https://api.e.org/", "https://me.org/"), "https://api.e.org/api/visit/status");
  assert.equal(w.resolveStatusUrl("", "https://api.e.org", "https://me.org/p"), "https://api.e.org/api/visit/status");
  assert.equal(w.resolveStatusUrl(null, null, "https://me.org/a/b"), "https://me.org/api/visit/status");
});
test("data-status 與 data-api 同時給時 data-status 優先", () => {
  assert.equal(w.resolveStatusUrl("https://s.org/x", "https://api.org", "https://me.org/"), "https://s.org/x");
});
