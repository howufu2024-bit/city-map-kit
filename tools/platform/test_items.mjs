// items.json 與 poi-scene.json 的等價檢查：toPoiScene(items.json) 必須與 poi-scene.json 完全相等（鍵序不比）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toPoiScene } from "../../web/js/modules/travel-items.js";
import { buildItems, renderItems } from "./build_items.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));
const scene = read("data/poi/poi-scene.json");
const items = read("data/items.json");

test("toPoiScene(items.json) 等於 poi-scene.json", () => {
  assert.deepStrictEqual(toPoiScene(items), scene);
});

test("items.json 是 poi-scene.json 的最新產物", () => {
  assert.equal(fs.readFileSync(path.join(ROOT, "data/items.json"), "utf8").replace(/\r\n/g, "\n"), renderItems(scene));
});

test("items.json 結構：筆數、型態、擺放座標", () => {
  assert.equal(items.schema, "content-schema.json");
  assert.equal(items.version, 1);
  // 筆數與區數由資料推得（不寫死城市的數字）：已放置筆數等於 seed 筆數，items 筆數等於已放置筆數，區數等於 poi-scene 的區數
  assert.equal(scene.counts.placed, read("data/poi/seed.json").length);
  assert.equal(items.items.length, scene.counts.placed);
  assert.equal(items.regions.length, scene.districts.length);
  for (const it of items.items) {
    assert.ok(["food", "spot"].includes(it.type));
    assert.ok("x" in it.place && "z" in it.place);
  }
});

test("poi-scene.json 出現未對應的鍵時 buildItems 丟例外", () => {
  const bad = structuredClone(scene);
  bad.pois[0].mystery = 1;
  assert.throws(() => buildItems(bad), /未對應的鍵/);
});

test("build_items.mjs --city：指定高雄城市包與不指定的結果相同；城市包不存在時失敗", () => {
  const script = path.join(ROOT, "tools/platform/build_items.mjs");
  const run = (...a) => spawnSync("node", [script, ...a], { cwd: ROOT, encoding: "utf8" });
  const a = run("--check");
  const b = run("--city", "cities/kaohsiung", "--check");
  assert.equal(a.status, 0);
  assert.equal(b.status, 0);
  assert.equal(a.stdout, b.stdout);
  assert.notEqual(run("--city", "cities/__no_such_city__", "--check").status, 0);
});

test("config.js 保留 POI_SCENE_FILE，build_dist 掃描得到 poi-scene.json 與 items.json", () => {
  const src = fs.readFileSync(path.join(ROOT, "web/js/config.js"), "utf8");
  const found = [...src.matchAll(/\.\.\/(data\/[A-Za-z0-9_/.-]+\.json)/g)].map((m) => m[1]);
  assert.ok(found.includes("data/poi/poi-scene.json"));
  assert.ok(found.includes("data/items.json"));
});
