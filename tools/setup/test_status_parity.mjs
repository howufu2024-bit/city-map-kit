// Worker 端點與 doctor 共用判定的一致性測試（第 6 階段步驟 9）：node --test tools/setup/test_status_parity.mjs
// 同一組「存在的金鑰與綁定名稱」下，Worker 的 setupStatus（讀 env）與 doctor（讀設定檔鍵名與環境變數）
// 輸出的 modules 與 features 必須 deepStrictEqual。兩邊使用同一份高雄的站台與城市設定（Worker 讀產生的 city.js）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setupStatus } from "../../worker/src/api-setup.js";
import { runDoctor } from "./doctor.mjs";
import { makeD1 } from "../../worker/test/d1.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const tmp = mkdtempSync(join(tmpdir(), "parity-"));
const EMPTY_TOML = join(tmp, "empty.toml");
const EMPTY_VARS = join(tmp, "empty.vars");
writeFileSync(EMPTY_TOML, "name = \"parity\"\n");
writeFileSync(EMPTY_VARS, "");

// 每組：存在的名稱（值一律為假值 SECRET-VALUE-XYZ，AUTH_PASSWORD 為 "1"）
const SETS = [
  [],
  ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN"],
  ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN", "AUTH_PASSWORD", "SETUP_CODE", "TURNSTILE_SITE_KEY"],
  ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN", "AUTH_PASSWORD", "SETUP_CODE", "TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "CWA_API_KEY", "TDX_CLIENT_ID", "TDX_CLIENT_SECRET", "GITHUB_REPO", "GITHUB_TOKEN", "PUBLISH_TOKEN", "LINE_CHANNEL_ID", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
  ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN", "CWA_API_KEY", "GITHUB_REPO", "LINE_CHANNEL_ID", "LINE_CHANNEL_SECRET"],
];

const workerSide = async (names) => {
  const env = {};
  for (const n of names) env[n] = n === "DB" ? makeD1() : n === "CACHE" ? {} : n === "AUTH_PASSWORD" ? "1" : "SECRET-VALUE-XYZ";
  const d = { fetchImpl: async () => new Response("no", { status: 500 }), now: () => 0 };
  const r = await setupStatus(env, d);
  return { modules: r.modules, features: r.features };
};

const doctorSide = (names) => {
  const env = names.includes("AUTH_PASSWORD") ? { AUTH_PASSWORD: "1" } : {};
  const argv = ["--wrangler", EMPTY_TOML, "--dev-vars", EMPTY_VARS, "--json"];
  if (names.length) argv.push("--env-names", names.join(","));
  const r = runDoctor(argv, { root: ROOT, env });
  assert.equal(r.code, 0, r.err);
  const j = JSON.parse(r.out);
  return { modules: j.modules, features: j.features };
};

SETS.forEach((names, i) => {
  test(`一致性 ${i + 1}：存在 ${names.length} 個名稱時，Worker 端點與 doctor 的 modules、features 完全相同`, async () => {
    const w = await workerSide(names);
    const d = doctorSide(names);
    assert.equal(w.modules.length, 10);
    assert.deepStrictEqual(w.modules, d.modules);
    assert.deepStrictEqual(w.features, d.features);
  });
});

test("一致性：各組之間狀態確實不同（排除兩邊都恆為同一值的假通過）", async () => {
  const states = [];
  for (const names of SETS) states.push((await workerSide(names)).modules.map((m) => m.state).join(","));
  assert.ok(new Set(states).size >= 4, states.join("\n"));
});
