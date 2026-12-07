// engine/registry.js 的行為：註冊順序、重複 id 丟例外、readyOrder、停用的模組不被啟用；
// 另以假模組驅動 boot 的派送規則由 smoke 測試（步驟 8）覆蓋。
import test from "node:test";
import assert from "node:assert/strict";
import { registerModule, activeModules, setReadyOrder, readyOrderOf, resetRegistry } from "../../web/js/engine/registry.js";

test.beforeEach(() => resetRegistry());

test("activeModules 依註冊順序回傳啟用的模組", () => {
  registerModule({ id: "a" });
  registerModule({ id: "b" });
  registerModule({ id: "c" });
  assert.deepEqual(activeModules(["c", "a"]).map((m) => m.id), ["a", "c"]);
});

test("停用的模組與未知 id 不會出現在啟用清單", () => {
  const calls = [];
  registerModule({ id: "x", onReady: () => calls.push("x") });
  registerModule({ id: "y", onReady: () => calls.push("y") });
  const active = activeModules(["y", "nope"]);
  assert.deepEqual(active.map((m) => m.id), ["y"]);
  for (const m of active) m.onReady?.();
  assert.deepEqual(calls, ["y"]);
});

test("重複 id 丟例外", () => {
  registerModule({ id: "a" });
  assert.throws(() => registerModule({ id: "a" }), /重複/);
});

test("缺少 id 丟例外", () => {
  assert.throws(() => registerModule({}), /id/);
  assert.throws(() => registerModule(null), /id/);
});

test("readyOrder：指定順序優先，其餘依註冊順序排在後面", () => {
  registerModule({ id: "real-terrain" });
  registerModule({ id: "travel" });
  registerModule({ id: "visit" });
  registerModule({ id: "extra" });
  setReadyOrder(["visit", "travel"]);
  assert.deepEqual(readyOrderOf(activeModules(["real-terrain", "travel", "visit", "extra"])).map((m) => m.id), ["visit", "travel", "real-terrain", "extra"]);
  // 只啟用部分模組時，順序仍成立
  assert.deepEqual(readyOrderOf(activeModules(["travel", "visit"])).map((m) => m.id), ["visit", "travel"]);
});

test("正式的模組註冊（讀原始碼，Node 無法解析 three）：匯入順序與 readyOrder", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const idx = fs.readFileSync(path.join(root, "web/js/modules/index.js"), "utf8");
  const imports = [...idx.matchAll(/^import "\.\/([\w-]+)\.js";/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["real-terrain", "travel", "visit"]);
  assert.match(idx, /setReadyOrder\(\["visit", "travel"\]\)/);
  const site = JSON.parse(fs.readFileSync(path.join(root, "site.config.json"), "utf8"));
  assert.deepEqual(site.modules, ["real-terrain", "travel", "visit"]);
  for (const id of imports) assert.match(fs.readFileSync(path.join(root, `web/js/modules/${id}.js`), "utf8"), new RegExp(`id: "${id}"`));
});
