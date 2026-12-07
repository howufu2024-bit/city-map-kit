// 3D 失敗退路純函式測試：node tools/fallback/test_fallback.mjs
import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// 根目錄 package.json 設 type module 後，fallback.js 不能再以 createRequire 載入；改在本執行環境以 vm 包成函式執行（同一個 realm，回傳物件的原型與測試一致），只提供 module（沒有 document，走匯出分支）
const mod = { exports: {} };
vm.runInThisContext("(function (module) {" + readFileSync(join(ROOT, "web", "js", "fallback.js"), "utf8") + "\n})", { filename: "fallback.js" })(mod);
const fb = mod.exports;
const map = { "kh-0001": "kh-0001-pier-2-art-center", "kh-0002": "kh-0002-x" };

test("parseSearch 解析、解碼與只取第一個同名參數", () => {
  assert.deepEqual(fb.parseSearch("?a=1&b=%E4%B8%AD&a=2&c"), { a: "1", b: "中", c: "" });
  assert.deepEqual(fb.parseSearch(""), {});
  assert.deepEqual(fb.parseSearch("?x=%E0%A4%A"), {});
});

test("textUrl 無參數回目錄頁", () => {
  assert.equal(fb.textUrl("", map), "/list/");
  assert.equal(fb.textUrl("?lang=en", map), "/en/list/");
  assert.equal(fb.textUrl("?lang=zh", map), "/list/");
});

test("textUrl 帶 poi 且對照表有該 id 時連景點頁（中英文）", () => {
  assert.equal(fb.textUrl("?poi=kh-0001", map), "/poi/kh-0001-pier-2-art-center/");
  assert.equal(fb.textUrl("?poi=kh-0001&lang=en", map), "/en/poi/kh-0001-pier-2-art-center/");
  assert.equal(fb.textUrl("?lang=en&view=text&poi=kh-0002", map), "/en/poi/kh-0002-x/");
});

test("textUrl 對照表取不到、查不到或 id 不合法時回目錄頁", () => {
  assert.equal(fb.textUrl("?poi=kh-0001", null), "/list/");
  assert.equal(fb.textUrl("?poi=kh-9999", map), "/list/");
  assert.equal(fb.textUrl("?poi=kh-0001&lang=en", null), "/en/list/");
  assert.equal(fb.textUrl("?poi=../../evil", map), "/list/");
  assert.equal(fb.textUrl("?poi=__proto__", {}), "/list/");
  assert.equal(fb.textUrl("?poi=constructor", {}), "/list/");
});

test("textUrl 拒絕含非法字元的 slug", () => {
  assert.equal(fb.textUrl("?poi=kh-1", { "kh-1": "a/../b" }), "/list/");
});

test("逾時與 context 等待常數為預期值", () => {
  assert.equal(fb.TIMEOUT_MS, 20000);
  assert.equal(fb.CONTEXT_WAIT_MS, 5000);
});

test("fallback.js 體積小且不含 console 或 debugger", () => {
  const src = readFileSync(join(ROOT, "web", "js", "fallback.js"), "utf8");
  assert.ok(Buffer.byteLength(src) < 12 * 1024);
  assert.ok(!/console\.|debugger/.test(src));
});
