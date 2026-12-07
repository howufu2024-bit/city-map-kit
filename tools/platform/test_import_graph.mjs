import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { importGraph, importSpecifiers } from "./import_graph.mjs";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "import_graph.mjs");

test("importSpecifiers：靜態、重新匯出、副作用、動態、忽略註解，裸名稱照列", () => {
  const src = [
    'import a from "./a.js";',
    "import { b } from './b.js';",
    'export * from "./c.js";',
    'export { d } from "./d.js";',
    'import "./e.js";',
    '// import x from "./no.js";',
    '/* import y from "./no2.js"; */',
    'const m = await import("./f.js");',
    'import * as THREE from "three";',
  ].join("\n");
  assert.deepEqual(importSpecifiers(src).sort(), ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js", "./f.js", "three"]);
});

test("真實專案：main.js 匯入圖含 boot.js 與動態匯入的 visit-islands.js", () => {
  const g = importGraph("web/js/main.js");
  assert.ok(g.includes("web/js/main.js"));
  assert.ok(g.includes("web/js/engine/boot.js"));
  assert.ok(g.includes("web/js/visit-islands.js"));
  assert.ok(!g.some((f) => f.includes("three")));
});

function tmpRepo() {
  const d = mkdtempSync(join(tmpdir(), "ig-"));
  const sh = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8" });
  mkdirSync(join(d, "web/js"), { recursive: true });
  mkdirSync(join(d, "data"), { recursive: true });
  writeFileSync(join(d, "web/js/main.js"), 'import "./a.js";\nimport("./b.js");\n');
  writeFileSync(join(d, "web/js/a.js"), "export const a = 1;\n");
  writeFileSync(join(d, "web/js/b.js"), "export const b = 1;\n");
  writeFileSync(join(d, "web/js/outside.js"), "export const o = 1;\n");
  writeFileSync(join(d, "web/index.html"), "<html></html>\n");
  writeFileSync(join(d, "data/x.json"), "{}\n");
  writeFileSync(join(d, "data/content-schema.json"), "{}\n");
  sh("init", "-q");
  sh("add", "-A");
  sh("-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", "commit", "-q", "-m", "init");
  return { d, ref: sh("rev-parse", "HEAD").trim() };
}
const gateRun = (d, ref) => spawnSync(process.execPath, [TOOL, "--entry", "web/js/main.js", "--root", d, "--gate", ref], { encoding: "utf8" });

test("暫存 repo：未改動 exit 0；改圖外檔與 content-schema exit 0；改圖內檔與 data exit 1", () => {
  const { d, ref } = tmpRepo();
  try {
    assert.equal(gateRun(d, ref).status, 0);
    writeFileSync(join(d, "web/js/outside.js"), "export const o = 2;\n");
    assert.equal(gateRun(d, ref).status, 0);
    writeFileSync(join(d, "data/content-schema.json"), '{"x":1}\n');
    assert.equal(gateRun(d, ref).status, 0);
    writeFileSync(join(d, "web/js/b.js"), "export const b = 2;\n");
    const r = gateRun(d, ref);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /web\/js\/b\.js/);
    writeFileSync(join(d, "web/js/b.js"), "export const b = 1;\n");
    assert.equal(gateRun(d, ref).status, 0);
    writeFileSync(join(d, "data/x.json"), '{"a":1}\n');
    assert.equal(gateRun(d, ref).status, 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("暫存 repo：進入點圖新增未追蹤檔（ref 不存在）exit 1", () => {
  const { d, ref } = tmpRepo();
  try {
    writeFileSync(join(d, "web/js/new.js"), "export const n = 1;\n");
    writeFileSync(join(d, "web/js/a.js"), 'import "./new.js";\nexport const a = 1;\n');
    const r = gateRun(d, ref);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /web\/js\/new\.js/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("暫存 repo：.gitignore 排除的 data 檔不計入；未忽略的新 data 檔與已追蹤檔照常計入", () => {
  const { d, ref } = tmpRepo();
  const sh = (...a) => execFileSync("git", a, { cwd: d, encoding: "utf8" });
  try {
    writeFileSync(join(d, ".gitignore"), "data/raw/\ndata/x.json\n");
    mkdirSync(join(d, "data/raw"), { recursive: true });
    writeFileSync(join(d, "data/raw/r.json"), "{}\n");
    assert.equal(gateRun(d, ref).status, 0);
    writeFileSync(join(d, "data/x.json"), '{"a":1}\n'); // 已追蹤：忽略規則不適用
    const r1 = gateRun(d, ref);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /data\/x\.json/);
    assert.doesNotMatch(r1.stderr, /data\/raw/);
    sh("checkout", "--", "data/x.json");
    writeFileSync(join(d, "data/new.json"), "{}\n");
    const r2 = gateRun(d, ref);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /data\/new\.json/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("暫存 repo：data 內的備份檔（.bak-日期）不計入", () => {
  const { d, ref } = tmpRepo();
  try {
    writeFileSync(join(d, "data/x.json.bak-20261129"), "{}\n");
    assert.equal(gateRun(d, ref).status, 0);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
