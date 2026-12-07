// check_engine.mjs 的自我驗證：暫存目錄放含旅遊字串的假檔必須 exit 1；乾淨的假檔 exit 0；正式引擎目錄 exit 0。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const TOOL = path.join(ROOT, "tools", "platform", "check_engine.mjs");
const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });

function withFile(name, text, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-engine-"));
  fs.writeFileSync(path.join(dir, name), text);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("正式引擎目錄通過", () => {
  assert.equal(run().status, 0);
});

test("乾淨的假檔通過", () => {
  withFile("a.js", 'import * as THREE from "three";\nimport { x } from "./b.js";\nimport { r } from "../rand.js";\nexport const y = 1;\n', (dir) => assert.equal(run("--dir", dir).status, 0));
});

for (const [label, text] of [
  ["捷運", "// 捷運站\n"],
  ["poi 變數名", "const poiList = [];\n"],
  ["Kaohsiung", "const city = 'Kaohsiung';\n"],
  ["區名（鹽埕區）", "// 鹽埕區\n"],
  ["島名（市中心島）", "// 市中心島\n"],
  ["stamp 單字", "const stamp = 1;\n"],
]) {
  test(`含${label}的假檔 exit 1 並印出檔名與行號`, () => {
    withFile("fake.js", text, (dir) => {
      const r = run("--dir", dir);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /fake\.js:1:/);
    });
  });
}

test("不合規的匯入 exit 1", () => {
  for (const spec of ["../config.js", "../i18n.js", "../guide.js"]) {
    withFile("fake.js", `import { x } from "${spec}";\n`, (dir) => {
      const r = run("--dir", dir);
      assert.equal(r.status, 1, spec);
      assert.match(r.stderr, /匯入不合規/);
    });
  }
});

test("boot.js 例外只放行 ../guide.js 與 ../help.js", () => {
  withFile("boot.js", 'import { g } from "../guide.js";\nimport { h } from "../help.js";\n', (dir) => assert.equal(run("--dir", dir).status, 0));
  withFile("boot.js", 'import { c } from "../config.js";\n', (dir) => assert.equal(run("--dir", dir).status, 1));
});

test("不含 transition、pointer、timestamp 的誤判", () => {
  withFile("ok.js", "// transition pointer timestamp point\nconst t = 1;\n", (dir) => assert.equal(run("--dir", dir).status, 0));
});
