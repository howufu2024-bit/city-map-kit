// 通用內容卡純函式測試：每種欄位型態、列順序、空值省略、網址白名單、XSS（以假 document 建節點，確認使用者字串不會變成標籤）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cardModel, buildCardEl, safeLinkUrl, safeImageUrl } from "../../web/js/modules/content-card-core.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SCHEMA = JSON.parse(readFileSync(join(ROOT, "templates", "policy-islands", "content-schema.json"), "utf8"));
const XSS = "<img src=x onerror=alert(1)>";

const item = (content, extra = {}) => ({ id: "t-01", title: "標題", title_en: "Title", type: "policy", content, ...extra });
const row = (m, key) => m.rows.find((r) => r.key === key);

// 假 document：記錄建出的元素，供檢查標籤與文字
function fakeDoc() {
  const all = [];
  const mk = (tag) => {
    const e = { tag, children: [], attrs: {}, className: "", textContent: "", id: "" };
    e.append = (...c) => e.children.push(...c);
    e.setAttribute = (k, v) => (e.attrs[k] = String(v));
    all.push(e);
    return e;
  };
  return { createElement: mk, all };
}
const serialize = (e) => {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const attrs = Object.entries(e.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join("");
  return `<${e.tag}${attrs}>${esc(e.textContent)}${e.children.map(serialize).join("")}</${e.tag}>`;
};

test("欄位依 schema.types.policy.card 的順序輸出，只輸出列出的欄位", () => {
  const m = cardModel(item({ sources: ["https://a.example/"], summary: "說明", owner: "小組", extra: "不在 card" }), SCHEMA);
  assert.deepEqual(m.rows.map((r) => r.key), ["summary", "owner", "sources"]);
  assert.equal(m.typeLabel, "細項");
  assert.equal(m.title, "標題");
});

test("標題、型態標籤與島名依語言切換", () => {
  const m = cardModel(item({ summary: "說明" }), SCHEMA, { en: true, islandName: "Early Bird Isle" });
  assert.equal(m.title, "Title");
  assert.equal(m.typeLabel, "Item");
  assert.equal(m.island, "Early Bird Isle");
  assert.equal(row(m, "summary").label, "Summary");
});

test("text 與 longtext：en 且有 summary_en 時取英文，否則退回中文", () => {
  const c = { summary: "中文說明", summary_en: "English summary", owner: "小組" };
  assert.equal(row(cardModel(item(c), SCHEMA), "summary").value, "中文說明");
  assert.equal(row(cardModel(item(c), SCHEMA, { en: true }), "summary").value, "English summary");
  assert.equal(row(cardModel(item({ summary: "只有中文" }), SCHEMA, { en: true }), "summary").value, "只有中文");
  assert.equal(row(cardModel(item(c), SCHEMA), "owner").type, "text");
});

test("longtext 加 list 輸出字串陣列", () => {
  const r = row(cardModel(item({ summary: "s", facts: ["甲", "乙"] }), SCHEMA), "facts");
  assert.equal(r.type, "longtext");
  assert.deepEqual(r.value, ["甲", "乙"]);
});

test("tag 取 valueLabels 對應語言，沒有對應時用原值", () => {
  assert.equal(row(cardModel(item({ summary: "s", timeline: "y2-3" }), SCHEMA), "timeline").value, "第 2 至 3 年");
  assert.equal(row(cardModel(item({ summary: "s", timeline: "y2-3" }), SCHEMA, { en: true }), "timeline").value, "Years 2–3");
  const schema = { types: { t: { card: ["k"] } }, fields: { k: { type: "tag", label: { zh: "標", en: "Tag" } } } };
  assert.equal(row(cardModel({ id: "x", title: "x", type: "t", content: { k: "raw" } }, schema), "k").value, "raw");
});

test("level 輸出 n / max", () => {
  const schema = { types: { t: { card: ["k", "z"] } }, fields: { k: { type: "level", min: 1, max: 4, label: { zh: "價位", en: "Price" } }, z: { type: "level", min: 0, max: 1, label: { zh: "室內", en: "Indoor" } } } };
  const m = cardModel({ id: "x", title: "x", type: "t", content: { k: 3, z: false } }, schema);
  assert.equal(row(m, "k").value, "3 / 4");
  assert.equal(row(m, "z").value, "0 / 1");
});

test("date 原字串輸出", () => {
  assert.equal(row(cardModel(item({ summary: "s", updated: "2026-11-29" }), SCHEMA), "updated").value, "2026-11-29");
});

test("link：只保留 http、https；javascript:、data:、相對路徑被移除；全被移除時整列省略", () => {
  const good = cardModel(item({ summary: "s", sources: ["https://a.example/x", { url: "http://b.example/", label: "乙站" }, "javascript:alert(1)", "data:text/html,x", "//evil.example", "ftp://c.example"] }), SCHEMA);
  assert.deepEqual(row(good, "sources").value, [{ url: "https://a.example/x", label: "a.example" }, { url: "http://b.example/", label: "乙站" }]);
  const bad = cardModel(item({ summary: "s", sources: ["javascript:alert(1)", { url: " JavaScript:alert(1)" }] }), SCHEMA);
  assert.equal(row(bad, "sources"), undefined);
  assert.equal(safeLinkUrl("javascript:alert(1)"), null);
  assert.equal(safeLinkUrl("HTTPS://ok.example"), "HTTPS://ok.example");
  assert.equal(safeLinkUrl(42), null);
});

test("image：只保留 https:// 與 ./；其餘整列省略", () => {
  const schema = { types: { t: { card: ["img"] } }, fields: { img: { type: "image", label: { zh: "圖", en: "Image" } } } };
  const mk = (v) => cardModel({ id: "x", title: "x", type: "t", content: { img: v } }, schema);
  assert.equal(row(mk("https://a.example/p.png"), "img").value, "https://a.example/p.png");
  assert.equal(row(mk("./assets/p.png"), "img").value, "./assets/p.png");
  assert.equal(row(mk("javascript:alert(1)"), "img"), undefined);
  assert.equal(row(mk("data:image/svg+xml,<svg onload=alert(1)>"), "img"), undefined);
  assert.equal(safeImageUrl("http://insecure.example/p.png"), null);
});

test("flag：true 為對應語言的是或 Yes，false 整列省略", () => {
  assert.equal(row(cardModel(item({ summary: "s", featured: true }), SCHEMA), "featured").value, "是");
  assert.equal(row(cardModel(item({ summary: "s", featured: true }), SCHEMA, { en: true }), "featured").value, "Yes");
  assert.equal(row(cardModel(item({ summary: "s", featured: false }), SCHEMA), "featured"), undefined);
});

test("空值省略：undefined、null、空字串、空陣列", () => {
  const m = cardModel(item({ summary: "s", facts: [], owner: "", updated: null, timeline: undefined }), SCHEMA);
  assert.deepEqual(m.rows.map((r) => r.key), ["summary"]);
});

test("未知 widget 退回依 type 顯示", () => {
  const schema = { types: { t: { card: ["k"] } }, fields: { k: { type: "text", widget: "travel.unknown", label: { zh: "欄", en: "Col" } } } };
  const r = row(cardModel({ id: "x", title: "x", type: "t", content: { k: "值" } }, schema), "k");
  assert.equal(r.type, "text");
  assert.equal(r.value, "值");
});

test("XSS：含標籤的字串在 model 內原樣保留，節點建立時只寫入 textContent，不產生 img 元素", () => {
  const m = cardModel(item({ summary: XSS, facts: [XSS], owner: XSS, sources: [{ url: "https://a.example/", label: XSS }] }, { title: XSS, title_en: XSS }), SCHEMA, { islandName: XSS });
  assert.equal(m.title, XSS);
  assert.equal(row(m, "summary").value, XSS);
  const doc = fakeDoc();
  const root = buildCardEl(m, doc);
  assert.equal(doc.all.filter((e) => e.tag === "img").length, 0, "使用者字串不得變成 img 元素");
  assert.ok(doc.all.some((e) => e.tag === "h2" && e.textContent === XSS), "標題以純文字寫入");
  const html = serialize(root);
  assert.ok(!html.includes("<img"), html);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!/<[a-z]+[^>]*\sonerror=/i.test(html));
});

test("XSS：javascript: 連結不產生 a 元素；合法連結帶 rel=noopener 與 target=_blank", () => {
  const bad = fakeDoc();
  buildCardEl(cardModel(item({ summary: "s", sources: ["javascript:alert(1)"] }), SCHEMA), bad);
  assert.equal(bad.all.filter((e) => e.tag === "a").length, 0);
  const good = fakeDoc();
  buildCardEl(cardModel(item({ summary: "s", sources: ["https://a.example/"] }), SCHEMA), good);
  const a = good.all.filter((e) => e.tag === "a");
  assert.equal(a.length, 1);
  assert.equal(a[0].attrs.href, "https://a.example/");
  assert.equal(a[0].attrs.rel, "noopener");
  assert.equal(a[0].attrs.target, "_blank");
});

test("image 節點：alt 為空字串，src 只來自已驗證網址", () => {
  const schema = { types: { t: { card: ["img"] } }, fields: { img: { type: "image", label: { zh: "圖", en: "Image" } } } };
  const doc = fakeDoc();
  buildCardEl(cardModel({ id: "x", title: "x", type: "t", content: { img: "https://a.example/p.png" } }, schema), doc);
  const img = doc.all.find((e) => e.tag === "img");
  assert.equal(img.attrs.alt, "");
  assert.equal(img.attrs.src, "https://a.example/p.png");
});

test("內容卡兩個檔都不含 innerHTML", () => {
  for (const f of ["content-card.js", "content-card-core.js"]) {
    assert.ok(!readFileSync(join(ROOT, "web", "js", "modules", f), "utf8").includes("innerHTML"), f);
  }
});
