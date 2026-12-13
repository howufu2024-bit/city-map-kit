// 引擎參數搬出 config.js 後的等價檢查：fixtures/params-snapshot.json 是搬移前（commit 7390e7a）
// config.js 與 i18n.js 全部匯出值的快照（Infinity 以字串標記），搬移後每一個匯出值必須 deepStrictEqual。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
globalThis.location ??= { search: "", hostname: "localhost", href: "http://localhost/" };
const snap = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "params-snapshot.json"), "utf8"));
const cfg = await import("../../web/js/config.js");
const i18n = await import("../../web/js/i18n.js");
const norm = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x === Infinity ? "__Infinity__" : x === -Infinity ? "__-Infinity__" : typeof x === "function" ? "__fn__" : x)));

test("config.js 搬移前的每個匯出值都不變", () => {
  // 有意的變更：步驟 5 起前端改讀 items.json，DATA_FILES.poi 換成 DATA_FILES.items
  const expected = { ...snap.config, DATA_FILES: { ...snap.config.DATA_FILES, items: "../data/items.json" } };
  delete expected.DATA_FILES.poi;
  // 有意的變更（D9 步驟 2）：串門子小島外移放大。island 刪 gap、spread（改以全部島外框凸包與場景尺寸比例定位），新增 sizeK、scaleMin、scaleMax（放大）、gapK、minGapK（離凸包間隔）、devFull、maxDev（畫面放不下時的方向偏離）；radius、spacing、clear、avoid、hit、hitPx、bob 與 trip 原值不變
  const chuanmenziIsland = { radius: 4.5, spacing: 16, clear: 8, avoid: 8, hit: 7.5, hitPx: 22, bob: 0.15, sizeK: 0.045, scaleMin: 1.3, scaleMax: 3, gapK: 0.2, minGapK: 0.1, devFull: 0.45, maxDev: 1.75 };
  assert.deepStrictEqual(Object.keys(expected.CHUANMENZI.island).filter((k) => k !== "gap" && k !== "spread"), Object.keys(chuanmenziIsland).slice(0, 7));
  expected.CHUANMENZI = { ...expected.CHUANMENZI, island: chuanmenziIsland };
  for (const [k, v] of Object.entries(expected)) {
    assert.ok(k in cfg, `config.js 少了匯出 ${k}`);
    assert.deepStrictEqual(norm(cfg[k]), v, `config.js 的 ${k} 值改變`);
  }
});

test("i18n.js 搬移前的非函式匯出值與函式名稱都不變", () => {
  for (const [k, v] of Object.entries(snap.i18n)) assert.deepStrictEqual(norm(i18n[k]), v, `i18n.js 的 ${k} 值改變`);
  for (const k of snap.i18nFns) assert.equal(typeof i18n[k], "function", `i18n.js 少了函式 ${k}`);
});

test("engine/params.js 不依賴上層檔、config.js 轉出同一物件", async () => {
  const p = await import("../../web/js/engine/params.js");
  for (const k of Object.keys(p)) assert.strictEqual(cfg[k] === p[k] || k === "ENGINE_LABELS", true, `${k} 未由 config.js 轉出`);
  const src = fs.readFileSync(path.join(here, "../../web/js/engine/params.js"), "utf8");
  assert.ok(!/^import /m.test(src), "params.js 不得 import");
});
