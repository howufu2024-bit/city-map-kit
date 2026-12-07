// 測試 report_results.mjs：後段步驟失敗時成功的投稿也要回寫 failed；全部成功才回寫 published；commit 訊息標明投稿 id。
// 另用本機假伺服器驗證 report 模式實際送出的內容（Bearer 標頭、JSON 本文）。用法：node tools/poi/test_report_results.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildReports, commitMessage } from "./report_results.mjs";

const RUN = "https://github.com/o/r/actions/runs/9";
const result = {
  results: [
    { id: "s1", ok: true, poi_id: "kh-0468", slug: "u-a-0468" },
    { id: "s2", ok: false, error: "放置規則檢查未過：C2 violations 1", step: "check_poi" },
    { id: "s3", ok: false, step: "batch_limit", error: "同一批投稿超過 5 筆" },
  ],
};
const allOk = { pipeline: "success", build: "success", seotest: "success", tests: "success", deploy: "success", push: "success" };

const a = buildReports(result, allOk, RUN);
assert.deepEqual(a[0], { id: "s1", run_url: RUN, status: "published", poi_id: "kh-0468" });
assert.equal(a[1].status, "failed");
assert.match(a[1].error, /C2 violations/);
assert.equal(a[2].status, "failed");

const buildFail = buildReports(result, { ...allOk, build: "failure", seotest: "skipped", tests: "skipped", deploy: "skipped", push: "skipped" }, RUN);
assert.equal(buildFail[0].status, "failed");
assert.match(buildFail[0].error, /建置網站.*未部署/);
assert.ok(!("poi_id" in buildFail[0]));

const pushFail = buildReports(result, { ...allOk, push: "failure" }, RUN);
assert.match(pushFail[0].error, /已部署，但資料變更沒有 push/);
const deployFail = buildReports(result, { ...allOk, deploy: "failure", push: "skipped" }, RUN);
assert.match(deployFail[0].error, /部署到 Cloudflare.*失敗/);
const noDeploy = buildReports(result, { ...allOk, deploy: "skipped", push: "skipped" }, RUN);
assert.equal(noDeploy[0].status, "failed");
assert.equal(buildReports(result, { ...allOk, pipeline: "failure" }, RUN)[0].status, "failed");
assert.equal(buildReports({ results: [{ id: "x", ok: false, error: "字".repeat(2000) }] }, allOk, RUN)[0].error.length, 780);

const msg = commitMessage(result);
assert.match(msg.split("\n")[0], /^自動上架：kh-0468（1 筆使用者投稿）$/);
assert.match(msg, /- kh-0468（u-a-0468）：投稿 s1/);

// report 模式：實際送出的請求
const got = [];
const srv = createServer((req, res) => {
  let b = "";
  req.on("data", (d) => (b += d)).on("end", () => {
    got.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(b) });
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const file = join(mkdtempSync(join(tmpdir(), "rr-")), "r.json");
writeFileSync(file, JSON.stringify(result));
// 注意：不能用 spawnSync，它會卡住本程序的事件迴圈，假伺服器就收不到請求
const child = spawn(process.execPath, [fileURLToPath(new URL("./report_results.mjs", import.meta.url)), "report", file], {
  env: { ...process.env, KHMAP_API_BASE: `http://127.0.0.1:${srv.address().port}`, PUBLISH_TOKEN: "test-fake-token", RUN_URL: RUN, PIPELINE_OUTCOME: "success", BUILD_OUTCOME: "success", SEOTEST_OUTCOME: "success", TESTS_OUTCOME: "success", DEPLOY_OUTCOME: "success", PUSH_OUTCOME: "success" },
});
const out = { stdout: "", stderr: "" };
child.stdout.on("data", (d) => (out.stdout += d));
child.stderr.on("data", (d) => (out.stderr += d));
out.status = await new Promise((r) => child.on("close", r));
srv.close();
assert.equal(out.status, 0, out.stderr);
assert.equal(got.length, 3);
assert.ok(got.every((g) => g.url === "/api/publish/result" && g.auth === "Bearer test-fake-token"));
assert.deepEqual(got.map((g) => g.body.status), ["published", "failed", "failed"]);
assert.ok(!out.stdout.includes("test-fake-token") && !out.stderr.includes("test-fake-token"), "輸出不得含金鑰");
process.stdout.write("report_results 測試全部通過\n");

// 結果檔不存在：改用 pending.json 把每一筆回寫為失敗
{
  const got2 = [];
  const srv2 = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d)).on("end", () => {
      got2.push(JSON.parse(b));
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "rr-"));
  const pend = join(dir, "pending.json");
  writeFileSync(pend, JSON.stringify({ submissions: [{ id: "p1" }, { id: "p2" }] }));
  const c2 = spawn(process.execPath, [fileURLToPath(new URL("./report_results.mjs", import.meta.url)), "report", join(dir, "missing.json"), pend], {
    env: { ...process.env, KHMAP_API_BASE: `http://127.0.0.1:${srv2.address().port}`, PUBLISH_TOKEN: "test-fake-token", RUN_URL: RUN, PIPELINE_OUTCOME: "failure" },
  });
  const code2 = await new Promise((r) => c2.on("close", r));
  srv2.close();
  assert.equal(code2, 0);
  assert.deepEqual(got2.map((g) => [g.id, g.status]), [["p1", "failed"], ["p2", "failed"]]);
  process.stdout.write("report_results 結果檔缺失的備援測試通過\n");
}
