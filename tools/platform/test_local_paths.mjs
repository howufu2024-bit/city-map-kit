// 本機借用路徑解析測試：node --test tools/platform/test_local_paths.mjs
// 順序：環境變數 > 本機設定檔（KHMAP_LOCAL_PATHS 指定，或根目錄 .local-paths.json）> null。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_KEYS, getLocalPath, localFilePath, playwrightPaths, readLocalFile, requireExternal, setupHint } from "./local_paths.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "lp-"));

test("環境變數優先於設定檔", () => {
  const d = tmp();
  try {
    const f = join(d, "paths.json");
    writeFileSync(f, JSON.stringify({ PW_DIR: "from-file", PYTHON: "py-file" }));
    const env = { KHMAP_LOCAL_PATHS: f, PW_DIR: "from-env" };
    assert.equal(getLocalPath("PW_DIR", { env }), "from-env");
    assert.equal(getLocalPath("PYTHON", { env }), "py-file");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("沒有環境變數時讀設定檔；空字串與非字串視為未設定", () => {
  const d = tmp();
  try {
    const f = join(d, "paths.json");
    writeFileSync(f, JSON.stringify({ PW_DIR: "x", CHROME_PATH: "", KHMAP_JSYAML: 5 }));
    const env = { KHMAP_LOCAL_PATHS: f, PYTHON: "" };
    assert.equal(getLocalPath("PW_DIR", { env }), "x");
    assert.equal(getLocalPath("CHROME_PATH", { env }), null);
    assert.equal(getLocalPath("KHMAP_JSYAML", { env }), null);
    assert.equal(getLocalPath("PYTHON", { env }), null);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("環境變數與設定檔都沒有時回傳 null", () => {
  const d = tmp();
  try {
    const env = { KHMAP_LOCAL_PATHS: join(d, "no.json") };
    for (const k of LOCAL_KEYS) assert.equal(getLocalPath(k, { env }), null, k);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("KHMAP_LOCAL_PATHS 指向不存在的檔、壞 JSON、非物件：回傳 null 不擲錯", () => {
  const d = tmp();
  try {
    assert.deepEqual(readLocalFile({ KHMAP_LOCAL_PATHS: join(d, "missing.json") }), {});
    const bad = join(d, "bad.json");
    writeFileSync(bad, "{不是 JSON");
    assert.equal(getLocalPath("PW_DIR", { env: { KHMAP_LOCAL_PATHS: bad } }), null);
    const arr = join(d, "arr.json");
    writeFileSync(arr, "[1,2]");
    assert.equal(getLocalPath("PW_DIR", { env: { KHMAP_LOCAL_PATHS: arr } }), null);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("未設 KHMAP_LOCAL_PATHS 時預設讀 root 底下的 .local-paths.json", () => {
  const d = tmp();
  try {
    assert.equal(localFilePath({}, d), join(d, ".local-paths.json"));
    assert.equal(getLocalPath("PYTHON", { env: {}, root: d }), null);
    writeFileSync(join(d, ".local-paths.json"), JSON.stringify({ PYTHON: "p" }));
    assert.equal(getLocalPath("PYTHON", { env: {}, root: d }), "p");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("requireExternal：只有 KHMAP_REQUIRE_EXTERNAL=1 為真", () => {
  assert.equal(requireExternal({ KHMAP_REQUIRE_EXTERNAL: "1" }), true);
  assert.equal(requireExternal({ KHMAP_REQUIRE_EXTERNAL: "0" }), false);
  assert.equal(requireExternal({}), false);
});

test("playwrightPaths：缺值回報問題並寫明設定方式；兩者都存在時 problem 為 null", () => {
  const d = tmp();
  try {
    const env = { KHMAP_LOCAL_PATHS: join(d, "no.json") };
    const miss = playwrightPaths({ env });
    assert.equal(miss.PW_DIR, null);
    assert.equal(miss.CHROME, null);
    assert.match(miss.problem, /PW_DIR/);
    assert.match(miss.problem, /CHROME_PATH/);
    assert.match(miss.problem, /\.json/);
    const pw = join(d, "pw");
    mkdirSync(pw);
    writeFileSync(join(pw, "package.json"), "{}");
    const chrome = join(d, "chrome.exe");
    writeFileSync(chrome, "");
    const ok = playwrightPaths({ env: { ...env, PW_DIR: pw, CHROME_PATH: chrome } });
    assert.equal(ok.problem, null);
    const half = playwrightPaths({ env: { ...env, PW_DIR: pw } });
    assert.match(half.problem, /Chrome/);
    assert.doesNotMatch(half.problem, /playwright-core（/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("setupHint 列出鍵名與設定檔路徑", () => {
  const h = setupHint(["PYTHON"], { env: { KHMAP_LOCAL_PATHS: "x.json" } });
  assert.match(h, /PYTHON/);
  assert.match(h, /x\.json/);
});
