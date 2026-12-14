// worker_parity.mjs 的單元測試：在暫存目錄自建小 git repo（兩個以上 commit 的 worker 樹），不依賴本 repo 的歷史。
// worker 樹的內容取自本檔相對位置的 ../../worker（匯出樹同樣有），只複製、不修改原檔。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TOOL = join(HERE, "worker_parity.mjs");
const SRC_WORKER = join(HERE, "..", "..", "worker");

const g = (cwd, ...args) => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} 失敗：${r.stderr}`);
  return r.stdout.trim();
};

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "wparity-test-"));
  g(dir, "init", "-q");
  cpSync(SRC_WORKER, join(dir, "worker"), { recursive: true, filter: (p) => !/\.bak-/.test(basename(p)) && basename(p) !== "node_modules" && basename(p) !== ".wrangler" });
  g(dir, "add", "-A");
  g(dir, "commit", "-q", "-m", "c1 初始");
  // c2：只改 worker 以外的檔，worker 樹與 c1 完全相同
  writeFileSync(join(dir, "NOTE.txt"), "worker 以外的檔\n");
  g(dir, "add", "-A");
  g(dir, "commit", "-q", "-m", "c2 無關變更");
  const same = g(dir, "rev-parse", "HEAD");
  // c3：改變使用者 API 的錯誤訊息（回應本文會不同）
  const f = join(dir, "worker", "src", "api-user.js");
  const s = readFileSync(f, "utf8");
  assert.ok(s.includes("集章數量超過行政區數"), "測試前提：api-user.js 含超量訊息");
  writeFileSync(f, s.replace("集章數量超過行政區數", "集章數量超過上限"));
  g(dir, "add", "-A");
  g(dir, "commit", "-q", "-m", "c3 改訊息");
  const diff = g(dir, "rev-parse", "HEAD");
  const first = g(dir, "rev-list", "--max-parents=0", "HEAD");
  return { dir, first, same, diff };
}

const run = (dir, ...args) => spawnSync(process.execPath, [TOOL, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, NODE_NO_WARNINGS: "1" }, maxBuffer: 64 * 1024 * 1024 });

test("worker 樹相同：exit 0，差異 0，請求數與上游請求數有值", () => {
  const r = makeRepo();
  try {
    const out = join(r.dir, "rep.json");
    const p = run(r.dir, "--base", r.first, "--head", r.same, "--out", out);
    assert.equal(p.status, 0, p.stdout + p.stderr);
    const rep = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(rep.diff_count, 0);
    assert.ok(rep.request_count >= 20, `請求數 ${rep.request_count}`);
    assert.ok(rep.upstream_request_count > 0);
    assert.equal(rep.exports.district_centers_equal, true);
    assert.equal(rep.exports.parse_observation_same, rep.exports.parse_observation_total);
    // 重跑報告逐位元組相同
    const out2 = join(r.dir, "rep2.json");
    const p2 = run(r.dir, "--base", r.first, "--head", r.same, "--out", out2);
    assert.equal(p2.status, 0);
    assert.equal(readFileSync(out, "utf8"), readFileSync(out2, "utf8"));
  } finally {
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("worker 樹不同：exit 1，並列出差異；--dump 寫出未登入 GET 的鍵集合", () => {
  const r = makeRepo();
  try {
    const out = join(r.dir, "rep.json");
    const dump = join(r.dir, "dump.json");
    const p = run(r.dir, "--base", r.first, "--head", r.diff, "--out", out, "--dump", dump);
    assert.equal(p.status, 1, p.stdout + p.stderr);
    assert.match(p.stdout, /差異：/);
    assert.match(p.stdout, /stamps\/merge/);
    const rep = JSON.parse(readFileSync(out, "utf8"));
    assert.ok(rep.diff_count >= 1);
    const d = JSON.parse(readFileSync(dump, "utf8"));
    const keys = Object.keys(d.requests);
    assert.ok(keys.length > 0);
    assert.ok(keys.every((k) => k.startsWith("GET ")));
    for (const v of Object.values(d.requests)) assert.ok(Number.isInteger(v.status) && Array.isArray(v.keys));
  } finally {
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("參考不存在：exit 2 並印說明；參數缺漏也是 exit 2", () => {
  const r = makeRepo();
  try {
    const p = run(r.dir, "--base", "no-such-ref-0000", "--out", join(r.dir, "x.json"));
    assert.equal(p.status, 2);
    assert.match(p.stderr, /參考不存在/);
    assert.equal(existsSync(join(r.dir, "x.json")), false);
    const q = run(r.dir, "--out", join(r.dir, "x.json"));
    assert.equal(q.status, 2);
    const h = run(r.dir, "--base", r.first, "--head", "no-such-head-0000", "--out", join(r.dir, "x.json"));
    assert.equal(h.status, 2);
  } finally {
    rmSync(r.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
