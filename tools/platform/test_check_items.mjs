// check_items.mjs 的自我驗證：正式資料通過；故意改壞類別的暫存檔 exit 1。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOOL = path.join(ROOT, "tools", "platform", "check_items.mjs");
const run = (args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });

test("正式資料全部符合 schema", () => {
  assert.equal(run([]).status, 0);
});

test("故意改壞一筆 content.category 的暫存檔 exit 1", () => {
  const items = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "items.json"), "utf8"));
  items.items[0].content.category = "not-a-category";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-items-"));
  const f = path.join(dir, "items.json");
  fs.writeFileSync(f, JSON.stringify(items));
  const r = run(["--items", f]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /category/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("故意改壞一筆 seed 價位的暫存檔 exit 1", () => {
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "poi", "seed.json"), "utf8"));
  const i = seed.findIndex((s) => s.price_level !== undefined);
  seed[i].price_level = 9;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-items-"));
  const f = path.join(dir, "seed.json");
  fs.writeFileSync(f, JSON.stringify(seed));
  const r = run(["--seed", f]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /price_level/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- 第 4 階段步驟 3：flag、date、image、i18n、valueLabels、--no-seed ----
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "check-items-"));
const readJson = (...p) => JSON.parse(fs.readFileSync(path.join(ROOT, ...p), "utf8"));
const put = (dir, name, obj) => { const f = path.join(dir, name); fs.writeFileSync(f, JSON.stringify(obj)); return f; };

test("featured 改成 1（數字）的暫存檔 exit 1 且 stderr 含 featured", () => {
  const items = readJson("data", "items.json");
  items.items[0].content.featured = 1;
  const dir = tmp();
  const r = run(["--items", put(dir, "items.json", items)]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /featured/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("flag 欄位為 \"true\" 字串 exit 1；為 true 布林 exit 0", () => {
  const items = readJson("data", "items.json");
  const dir = tmp();
  items.items[0].content.featured = "true";
  assert.equal(run(["--items", put(dir, "a.json", items)]).status, 1);
  items.items[0].content.featured = true;
  assert.equal(run(["--items", put(dir, "b.json", items)]).status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

// 最小的第二型 schema 與 items，各案例在此基礎上改壞
const miniSchema = () => ({
  version: 1, pack: "mini", fieldTypes: ["text", "longtext", "link", "tag", "date", "level", "image", "flag"],
  types: { policy: { label: { zh: "細項", en: "Item" }, card: ["summary", "tl", "updated", "pic"], filters: ["tl", "region"] } },
  fields: {
    summary: { type: "longtext", in: "items", required: true, i18n: "summary_en", label: { zh: "說明", en: "Summary" } },
    tl: { type: "tag", in: "items", values: ["y1", "y2"], valueLabels: { y1: { zh: "一", en: "One" }, y2: { zh: "二", en: "Two" } }, label: { zh: "時程", en: "Timeline" } },
    updated: { type: "date", in: "items", label: { zh: "更新", en: "Updated" } },
    pic: { type: "image", in: "items", label: { zh: "圖", en: "Image" } },
  },
});
const miniItems = (content) => ({ items: [{ id: "a-1", type: "policy", content: { summary: "x", ...content } }] });
const runMini = (schema, items, extra = []) => {
  const dir = tmp();
  try {
    return run(["--schema", put(dir, "schema.json", schema), "--items", put(dir, "items.json", items), "--seed", path.join(dir, "不存在.json"), ...extra]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

test("無 seed 欄位的 schema：不讀 seed（--seed 指向不存在的檔仍 exit 0）", () => {
  const r = runMini(miniSchema(), miniItems({}));
  assert.equal(r.status, 0, r.stderr);
});

test("--no-seed：以不存在的 --seed 路徑執行高雄 schema 與 items exit 0", () => {
  const r = run(["--seed", path.join(os.tmpdir(), "不存在-seed.json"), "--no-seed"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /未檢查 seed/);
});

test("date 為 2026-13-40 exit 1；為 2026-11-29 exit 0", () => {
  const bad = runMini(miniSchema(), miniItems({ updated: "2026-13-40" }));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /updated/);
  assert.equal(runMini(miniSchema(), miniItems({ updated: "2026-11-29" })).status, 0);
});

test("image 為 javascript:x exit 1；為 https:// 與 ./ 開頭 exit 0", () => {
  const bad = runMini(miniSchema(), miniItems({ pic: "javascript:x" }));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /pic/);
  assert.equal(runMini(miniSchema(), miniItems({ pic: "https://example.com/a.png" })).status, 0);
  assert.equal(runMini(miniSchema(), miniItems({ pic: "./img/a.png" })).status, 0);
});

test("content 含 schema i18n 宣告的 summary_en exit 0；型態錯誤 exit 1；未宣告的 xx_en exit 1", () => {
  assert.equal(runMini(miniSchema(), miniItems({ summary_en: "English" })).status, 0);
  const bad = runMini(miniSchema(), miniItems({ summary_en: 5 }));
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /summary_en/);
  assert.equal(runMini(miniSchema(), miniItems({ other_en: "x" })).status, 1);
});

test("valueLabels 含不在 values 的鍵 exit 1", () => {
  const s = miniSchema();
  s.fields.tl.valueLabels.y9 = { zh: "九", en: "Nine" };
  const r = runMini(s, miniItems({ tl: "y1" }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /valueLabels/);
});

test("schema 自身：card 欄位不存在、欄位缺 in 各 exit 1", () => {
  const s1 = miniSchema(); s1.types.policy.card.push("ghost");
  const r1 = runMini(s1, miniItems({}));
  assert.equal(r1.status, 1);
  assert.match(r1.stderr, /ghost/);
  const s2 = miniSchema(); delete s2.fields.tl.in;
  assert.equal(runMini(s2, miniItems({})).status, 1);
});
