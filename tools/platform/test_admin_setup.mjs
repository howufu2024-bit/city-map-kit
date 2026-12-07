// 後台開站清單分頁的純函式測試（第 6 階段步驟 10）：setupView 對 fixture 與異常輸入。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setupView, MANUAL_ITEMS, UNSUPPORTED_TEXT } from "../../web/js/admin-setup.js";

const fx = JSON.parse(readFileSync(new URL("./fixtures/setup-status.json", import.meta.url), "utf8"));

test("setupView 對 fixture 產生 8 列，手動項 3 列", () => {
  const v = setupView(fx);
  assert.equal(v.rows.length, 8);
  assert.deepEqual(v.rows.map((r) => r.id), fx.checklist.map((c) => c.id));
  assert.deepEqual(v.rows.filter((r) => r.manual).map((r) => r.id).sort(), [...MANUAL_ITEMS].sort());
  assert.equal(v.rows.find((r) => r.id === "site_identity").checked, true);
  assert.equal(v.rows.find((r) => r.id === "map_preview").checked, false);
  for (const r of v.rows) assert.equal(r.state, fx.checklist.find((c) => c.id === r.id).state);
});

test("missing 模組顯示缺少鍵名，教學字串含 docs/setup/keys.md#", () => {
  const v = setupView(fx);
  assert.equal(v.modules.length, fx.modules.length);
  const w = v.modules.find((m) => m.id === "weather");
  assert.equal(w.state, "missing");
  assert.deepEqual(w.missing, ["CWA_API_KEY"]);
  assert.ok(w.guide.includes("docs/setup/keys.md#"), w.guide);
  for (const m of v.modules.filter((x) => x.state !== "missing")) assert.equal(m.guide, "");
});

test("na 的手動項不可勾選；不認得的狀態一律當未知", () => {
  const v = setupView({ checklist: [{ id: "map_preview", title: "x", state: "na" }, { id: "legal", title: "y", state: "weird" }] });
  assert.equal(v.rows[0].manual, false);
  assert.equal(v.rows[1].state, "unknown");
  assert.equal(v.rows[1].checked, false);
});

test("設定碼提醒：開放與失效兩種文字；沒有欄位時為 null", () => {
  assert.match(setupView({ setup: { code_open: true } }).code.text, /仍開放/);
  assert.match(setupView({ setup: { code_open: false } }).code.text, /可刪除 SETUP_CODE secret/);
  assert.equal(setupView({}).code, null);
});

test("migration_needed 與異常輸入不拋出例外", () => {
  assert.equal(setupView({ migration_needed: true }).migrationNeeded, true);
  for (const bad of [null, undefined, 5, "x", [], { checklist: "no", modules: 3, features: {} }]) {
    const v = setupView(bad);
    assert.deepEqual([v.rows.length, v.modules.length, v.features.length], [0, 0, 0]);
  }
});

test("guide 只接受 docs/setup/keys.md 開頭的路徑，其餘退回預設", () => {
  const v = setupView({ modules: [{ id: "a", title: "A", state: "missing", missing: ["K", 5], guide: "https://evil.example/x" }] });
  assert.equal(v.modules[0].guide, "教學：docs/setup/keys.md");
  assert.deepEqual(v.modules[0].missing, ["K"]);
});

test("提示文字固定", () => {
  assert.equal(UNSUPPORTED_TEXT, "這個站台的資料代理尚未提供開站清單（需要新版 Worker 與遷移 0007）");
});
