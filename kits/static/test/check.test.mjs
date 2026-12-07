import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const check = join(here, "..", "check.mjs");
const template = join(here, "..", "template");

function run(args) {
  const r = spawnSync(process.execPath, [check, ...args], { encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

// 在系統暫存資料夾做範本副本，改壞後執行
function broken(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "khmap-static-"));
  try {
    cpSync(template, dir, { recursive: true });
    const cardP = join(dir, ".well-known", "khmap-card.json");
    const stP = join(dir, "api", "visit", "status");
    const card = JSON.parse(readFileSync(cardP, "utf8"));
    const st = JSON.parse(readFileSync(stP, "utf8"));
    mutate(card, st, dir);
    writeFileSync(cardP, JSON.stringify(card));
    writeFileSync(stP, JSON.stringify(st));
    return run(["--local", dir]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("範本通過", () => {
  const r = run(["--local", template]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /全部通過/);
});

test("名片 protocol 錯", () => {
  const r = broken((c) => { c.protocol = "khmap-visit/2"; });
  assert.equal(r.code, 1);
  assert.match(r.out, /協定版本不符/);
});

test("site_url 非 https", () => {
  const r = broken((c) => { c.site_url = "http://example-user.github.io"; });
  assert.equal(r.code, 1);
  assert.match(r.out, /只接受 https/);
});

test("status enabled 為 false", () => {
  const r = broken((c, s) => { s.enabled = false; });
  assert.equal(r.code, 1);
  assert.match(r.out, /開關未開/);
});

test("status.site_url 與名片不同", () => {
  const r = broken((c, s) => { s.site_url = "https://other.github.io"; });
  assert.equal(r.code, 1);
  assert.match(r.out, /所有權/);
});

test("kind 不合法判失敗", () => {
  const r = broken((c) => { c.kind = "blog"; });
  assert.equal(r.code, 1);
  assert.match(r.out, /kind 必須是/);
});

test("joined 有壞資料判失敗", () => {
  const r = broken((c, s) => { s.joined = [{ protocol: "khmap-visit/1" }]; });
  assert.equal(r.code, 1);
  assert.match(r.out, /joined\[0\]/);
});

test("缺少檔案判失敗", () => {
  const dir = mkdtempSync(join(tmpdir(), "khmap-static-"));
  try {
    cpSync(template, dir, { recursive: true });
    rmSync(join(dir, "api"), { recursive: true });
    const r = run(["--local", dir]);
    assert.equal(r.code, 1);
    assert.match(r.out, /HTTP 404/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("沒給參數印用法並結束碼 1", () => {
  const r = run([]);
  assert.equal(r.code, 1);
  assert.match(r.out, /用法/);
});
