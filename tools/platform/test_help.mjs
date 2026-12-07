// help.js：helpMarkup(n) 的 n = 3 與改前（commit de0da24）help.js 內 box.innerHTML 的字串常值逐字元相同；n = 2 時 <i></i> 為 2 個；
// createHelp 以最小的 DOM 替身驗證注入步驟時的步驟數文字與預設值。
import test from "node:test";
import assert from "node:assert/strict";

globalThis.location = { search: "", href: "http://127.0.0.1/" };
const { helpMarkup, createHelp, DEFAULT_STEPS, ART } = await import("../../web/js/help.js");

// 改前 help.js 的 box.innerHTML 字串常值（逐字貼上）
const ORIGINAL = `<div class="help-card"><button type="button" class="help-skip"></button><div class="help-art"></div><p class="help-step"></p><h2 id="help-title" tabindex="-1"></h2><p class="help-desc"></p><div class="help-dots" aria-hidden="true"><i></i><i></i><i></i></div><div class="help-nav"><button type="button" class="help-prev"></button><button type="button" class="help-next"></button></div></div>`;

test("helpMarkup(3) 等於改前的字串常值", () => {
  assert.equal(helpMarkup(3), ORIGINAL);
});

test("helpMarkup(2) 的 <i></i> 數為 2，其餘結構與 3 步相同", () => {
  const two = helpMarkup(2);
  assert.equal(two.split("<i></i>").length - 1, 2);
  assert.equal(two.replace("<i></i><i></i>", "<i></i><i></i><i></i>"), ORIGINAL);
});

test("預設步驟為 3 步，每步有標題與說明", () => {
  const s = DEFAULT_STEPS();
  assert.equal(s.length, 3);
  for (const x of s) assert.ok(x.t && x.d);
  assert.equal(ART.length, 3);
});

// 最小的 DOM 替身：只支援 createHelp 用到的查詢，紀錄掛進 #app 的元素
function fakeDom() {
  const made = [];
  const el = () => ({
    hidden: false, className: "", innerHTML: "", textContent: "", classList: { toggle() {} },
    setAttribute() {}, addEventListener() {}, appendChild(c) { made.push(c); }, focus() {}, isConnected: true,
    querySelector: () => el(), querySelectorAll: () => [],
  });
  const app = el();
  globalThis.document = { getElementById: () => app, createElement: () => el(), activeElement: null, body: {} };
  return made;
}

test("createHelp 注入 2 步時以 2 個點渲染", () => {
  const made = fakeDom();
  const h = createHelp({ steps: [{ t: "甲", d: "a" }, { t: "乙", d: "b" }], art: ["<svg></svg>", "<svg></svg>"] });
  assert.equal(h.open, false);
  assert.equal(made.length, 1);
  assert.equal(made[0].innerHTML, helpMarkup(2));
});

test("createHelp 不帶參數時採預設值（3 個點，與改前字串相同）", () => {
  const made = fakeDom();
  createHelp();
  assert.equal(made[0].innerHTML, ORIGINAL);
});
