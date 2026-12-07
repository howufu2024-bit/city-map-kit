// build_islands.mjs：組站輸出、站台設定檢查、輸出目錄保護。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI = join(ROOT, "tools", "platform", "build_islands.mjs");
const TEMPLATE = join(ROOT, "templates", "policy-islands");

const run = (src, out) => {
  try {
    const stdout = execFileSync(process.execPath, [CLI, "--src", src, "--out", out], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout, stderr: "" };
  } catch (e) {
    return { status: e.status, stdout: String(e.stdout), stderr: String(e.stderr) };
  }
};
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

test("範本組站：輸出必要檔案與站台身分，且不含旅遊檔", () => {
  const out = join(tmp("bi-out-"), "site");
  const r = run(TEMPLATE, out);
  assert.equal(r.status, 0, r.stderr);
  for (const f of ["index.html", "js/main-islands.js", "js/engine/boot.js", "js/engine/shell.js", "js/site.js", "data/scene.json", "data/items.json", "data/links.json", "data/decor.json", "data/content-schema.json", "style.css", "islands.css", "favicon.ico", ".islands-build"]) {
    assert.ok(existsSync(join(out, f)), `缺少 ${f}`);
  }
  assert.ok(readFileSync(join(out, "js/site.js"), "utf8").includes('"id": "lifehacker-demo"'));
  for (const f of ["js/main.js", "js/ui.js", "js/card.js", "js/poi.js", "js/modules/travel.js"]) assert.ok(!existsSync(join(out, f)), `不應含 ${f}`);
  rmSync(out, { recursive: true, force: true });
});

test("site.config 缺 card：exit 1 且訊息含 card.center", () => {
  const src = tmp("bi-src-");
  cpSync(TEMPLATE, src, { recursive: true });
  const cfg = JSON.parse(readFileSync(join(src, "site.config.json"), "utf8"));
  delete cfg.card;
  writeFileSync(join(src, "site.config.json"), JSON.stringify(cfg));
  const out = join(tmp("bi-out-"), "site");
  const r = run(src, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /card\.center/);
  assert.ok(!existsSync(out), "驗證失敗不得寫出輸出目錄");
});

test("site.config 的 modules 含未註冊 id：exit 1", () => {
  const src = tmp("bi-src-");
  cpSync(TEMPLATE, src, { recursive: true });
  const cfg = JSON.parse(readFileSync(join(src, "site.config.json"), "utf8"));
  cfg.modules = ["no-such-module"];
  writeFileSync(join(src, "site.config.json"), JSON.stringify(cfg));
  const r = run(src, join(tmp("bi-out-"), "site"));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no-such-module/);
});

test("輸出目錄非空且無標記檔：exit 1 且原檔不動；有標記檔時重組並清掉舊檔", () => {
  const out = tmp("bi-out-");
  writeFileSync(join(out, "keep.txt"), "x");
  const r = run(TEMPLATE, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\.islands-build/);
  assert.equal(readFileSync(join(out, "keep.txt"), "utf8"), "x");
  rmSync(join(out, "keep.txt"));
  assert.equal(run(TEMPLATE, out).status, 0);
  writeFileSync(join(out, "stale.txt"), "old");
  assert.equal(run(TEMPLATE, out).status, 0);
  assert.ok(!existsSync(join(out, "stale.txt")));
  rmSync(out, { recursive: true, force: true });
});
