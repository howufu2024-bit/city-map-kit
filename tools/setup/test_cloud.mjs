// 雲端指令測試：node --test tools/setup/test_cloud.mjs
// 所有遠端指令只經替身或 record 模式；不 spawn 任何真實行程。城市包複製到暫存目錄，repo 內的 cities/、dist-city/ 與 worker/src/city.js 不被寫入。
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { customHost, KIT_COMMANDS, main, parseD1Create, parseD1List, parseKvCreate, parseKvList, recordFake, WRANGLER } from "./cloud.mjs";
import { createRunner, sha256 } from "./runner.mjs";
import { buildCardFromParts, cardText } from "../deploy/visit_card.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const REPO_WORKER_CITY = join(ROOT, "worker", "src", "city.js");
const fileHash = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const SECRET = "S3cret-Setup-Code-0123456789";
const TOKEN = "tok-not-printed-0123";
const ENV_OK = { CLOUD_APPLY: "1", CLOUDFLARE_API_TOKEN: TOKEN, SETUP_CODE: SECRET };

// 暫存環境：複製馬祖城市包（不含 raw、research、備份檔），site.config 的 api 依參數設定
function fixture({ api = "https://example.invalid", id = "matsu", url, modules } = {}) {
  const base = mkdtempSync(join(tmpdir(), "khmap-cloud-"));
  const cityDir = join(base, "cities", id);
  cpSync(join(ROOT, "cities", "matsu"), cityDir, {
    recursive: true,
    filter: (s) => !/[\\/](raw|research)$/.test(s) && !/\.bak(-.*)?$/.test(basename(s)) && basename(s) !== "cloud-state.json", // 已上線城市的資源紀錄不進 fixture
  });
  const site = JSON.parse(readFileSync(join(cityDir, "site.config.json"), "utf8"));
  site.api = api;
  if (api) site.url = "https://example.invalid/";
  if (url !== undefined) site.url = url;
  if (modules) site.modules = modules;
  const sitePath = join(base, "site.config.json");
  writeFileSync(sitePath, JSON.stringify(site, null, 2));
  if (id !== "matsu") {
    const cfgPath = join(cityDir, "city.config.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    cfg.id = id;
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  }
  return { base, cityDir, sitePath, distRoot: join(base, "dist"), cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

// 替身執行器：記錄 argv 與 stdin，輸出依 recordFake；可覆寫個別步驟的輸出
function stubRunner(overrides = {}) {
  const calls = [];
  return {
    calls,
    mode: "real",
    run(argv, opts = {}) {
      calls.push({ argv, stdin: opts.stdin, remote: opts.remote });
      const key = Object.keys(overrides).find((k) => argv.join(" ").includes(k));
      return { status: 0, stdout: key ? overrides[key] : recordFake(argv), stderr: "" };
    },
  };
}
const refuseRunner = () => ({
  calls: [],
  run() {
    throw new Error("不該呼叫外部指令");
  },
});

async function run(argv, ctx = {}) {
  let out = "";
  let err = "";
  const code = await main(argv, { root: ROOT, write: (s) => (out += s), err: (s) => (err += s), ...ctx });
  return { code, out, err };
}
const cityArgs = (f) => ["--city", f.cityDir, "--site", f.sitePath];

test("plan --city：印出 2.5 節 10 列，順序固定，每行標（未執行），不含任何機密", async () => {
  const f = fixture();
  try {
    const r = await run(["plan", ...cityArgs(f)], { distRoot: f.distRoot, runner: refuseRunner(), env: ENV_OK });
    assert.equal(r.code, 0, r.err);
    const lines = r.out.split("\n").filter((l) => /^\d+\. /.test(l));
    assert.deepEqual(lines.map((l) => Number(/^(\d+)\./.exec(l)[1])), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const l of lines) assert.ok(l.endsWith("（未執行）"), l);
    const W = `npx ${WRANGLER}`;
    assert.match(lines[0], new RegExp(`^1\\. ${W} kv namespace list`));
    assert.match(lines[1], new RegExp(`^2\\. ${W} kv namespace create matsu-cache`));
    assert.match(lines[2], new RegExp(`^3\\. ${W} d1 list --json`));
    assert.match(lines[3], new RegExp(`^4\\. ${W} d1 create matsu-db`));
    assert.match(lines[5], new RegExp(`^6\\. ${W} d1 migrations apply matsu-db --remote --config .*/matsu/worker/wrangler\\.toml`));
    assert.match(lines[6], new RegExp(`^7\\. ${W} secret put SETUP_CODE --config .*/matsu/worker/wrangler\\.toml`));
    assert.match(lines[7], new RegExp(`^8\\. ${W} deploy --config .*/matsu/worker/wrangler\\.toml`));
    assert.match(lines[9], new RegExp(`^10\\. ${W} deploy --config .*/matsu/wrangler\\.site\\.jsonc`));
    assert.ok(!r.out.includes(SECRET) && !r.out.includes(TOKEN));
    assert.ok(!existsSync(f.distRoot), "plan 不寫任何檔");
    assert.ok(!existsSync(join(f.cityDir, "cloud-state.json")));
  } finally {
    f.cleanup();
  }
});

test("plan：api 為空的站只印序 9、10", async () => {
  const f = fixture({ api: "" });
  try {
    const r = await run(["plan", ...cityArgs(f)], { distRoot: f.distRoot, runner: refuseRunner() });
    assert.equal(r.code, 0, r.err);
    const lines = r.out.split("\n").filter((l) => /^\d+\. /.test(l));
    assert.deepEqual(lines.map((l) => Number(/^(\d+)\./.exec(l)[1])), [9, 10]);
  } finally {
    f.cleanup();
  }
});

test("apply 缺 --apply 或缺 CLOUD_APPLY=1：exit 1，替身呼叫數 0，沒有任何檔案寫出", async () => {
  const f = fixture();
  try {
    const a = stubRunner();
    const r1 = await run(["apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: a, env: ENV_OK });
    assert.equal(r1.code, 1);
    assert.match(r1.err, /--apply/);
    const b = stubRunner();
    const r2 = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: b, env: { ...ENV_OK, CLOUD_APPLY: undefined } });
    assert.equal(r2.code, 1);
    assert.match(r2.err, /CLOUD_APPLY/);
    const c = stubRunner();
    const r3 = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: c, env: { ...ENV_OK, CLOUD_APPLY: "0" } });
    assert.equal(r3.code, 1);
    assert.equal(a.calls.length + b.calls.length + c.calls.length, 0);
    assert.ok(!existsSync(f.distRoot));
  } finally {
    f.cleanup();
  }
});

test("apply --apply 加 CLOUD_APPLY=1（替身）：序 1 至 10 的遠端指令依序執行，argv 不含 SETUP_CODE，secret put 的 stdin 等於給定值，寫出 cloud-state.json", async () => {
  const f = fixture();
  const before = fileHash(REPO_WORKER_CITY);
  try {
    const s = stubRunner();
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: ENV_OK });
    assert.equal(r.code, 0, r.err);
    const W = ["npx", WRANGLER];
    const heads = ["kv namespace list", "kv namespace create matsu-cache", "d1 list --json", "d1 create matsu-db", "d1 migrations apply matsu-db", "secret put SETUP_CODE", "deploy --config", "deploy --config"];
    assert.equal(s.calls.length, 8);
    heads.forEach((h, i) => assert.ok(s.calls[i].argv.slice(2).join(" ").startsWith(h), `第 ${i} 筆：${s.calls[i].argv.join(" ")}`));
    assert.match(s.calls[6].argv.at(-1), /worker\/wrangler\.toml$/);
    assert.match(s.calls[7].argv.at(-1), /wrangler\.site\.jsonc$/);
    for (const c of s.calls) {
      assert.deepEqual(c.argv.slice(0, 2), W);
      assert.ok(c.argv.every((a) => !a.includes(SECRET)), "argv 不得含 SETUP_CODE 的值");
    }
    const put = s.calls.find((c) => c.argv.includes("secret"));
    assert.equal(put.stdin, SECRET);
    assert.equal(s.calls.filter((c) => c.stdin !== undefined).length, 1);
    assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET));
    assert.match(r.out, /SETUP_CODE：已設定（值不顯示）/);
    const state = JSON.parse(readFileSync(join(f.cityDir, "cloud-state.json"), "utf8"));
    assert.deepEqual(state, { tool: "khmap-setup/1", kv: { name: "matsu-cache", id: "00000000000000000000000000000001" }, d1: { name: "matsu-db", id: "00000000-0000-4000-8000-000000000002" } });
    // 本機檔
    const toml = readFileSync(join(f.distRoot, "matsu", "worker", "wrangler.toml"), "utf8");
    assert.match(toml, /name = "matsu-api"/);
    assert.match(toml, /id = "00000000000000000000000000000001"/);
    assert.match(toml, /database_id = "00000000-0000-4000-8000-000000000002"/);
    assert.ok(!toml.includes(SECRET));
    const cityJs = readFileSync(join(f.distRoot, "matsu", "worker", "src", "city.js"), "utf8");
    assert.match(cityJs, /"id": "matsu"/);
    assert.ok(existsSync(join(f.distRoot, "matsu", "worker", "migrations")));
    assert.ok(existsSync(join(f.distRoot, "matsu", "deploy", "index.html")));
    assert.ok(existsSync(join(f.distRoot, "matsu", "deploy", "data", "items.json")));
    assert.match(readFileSync(join(f.distRoot, "matsu", "wrangler.site.jsonc"), "utf8"), /"name": "matsu-map"/);
    assert.equal(fileHash(REPO_WORKER_CITY), before, "repo 的 worker/src/city.js 不得被改寫");
  } finally {
    f.cleanup();
  }
});

test("apply 沿用規則：序 1 已有同名 KV 而無 cloud-state.json，exit 1 且序 1 之後 0 次呼叫", async () => {
  const f = fixture();
  try {
    const s = stubRunner({ "kv namespace list": JSON.stringify([{ id: "a".repeat(32), title: "matsu-cache" }]) });
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: ENV_OK });
    assert.equal(r.code, 1);
    assert.match(r.err, /已有同名資源 matsu-cache 且不是本工具為此城市建立，停止/);
    assert.equal(s.calls.length, 1);
    assert.ok(!existsSync(join(f.cityDir, "cloud-state.json")));
  } finally {
    f.cleanup();
  }
});

test("apply 沿用規則：cloud-state.json 記錄的 id 相同時沿用（不呼叫序 2、4）；id 不同時 exit 1", async () => {
  const kvId = "b".repeat(32);
  const d1Id = "c0c0c0c0-0000-4000-8000-000000000003";
  const f = fixture();
  try {
    writeFileSync(join(f.cityDir, "cloud-state.json"), JSON.stringify({ tool: "khmap-setup/1", kv: { name: "matsu-cache", id: kvId }, d1: { name: "matsu-db", id: d1Id } }));
    const same = stubRunner({ "kv namespace list": JSON.stringify([{ id: kvId, title: "matsu-cache" }]), "d1 list": JSON.stringify([{ uuid: d1Id, name: "matsu-db" }]) });
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: same, env: ENV_OK });
    assert.equal(r.code, 0, r.err);
    const names = same.calls.map((c) => c.argv.slice(2, 4).join(" "));
    assert.ok(!names.includes("kv namespace") || same.calls.every((c) => !c.argv.includes("create")), "沿用時不得呼叫 create");
    assert.equal(same.calls.length, 6);
    const toml = readFileSync(join(f.distRoot, "matsu", "worker", "wrangler.toml"), "utf8");
    assert.ok(toml.includes(kvId) && toml.includes(d1Id));

    const diff = stubRunner({ "kv namespace list": JSON.stringify([{ id: "d".repeat(32), title: "matsu-cache" }]) });
    const r2 = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: diff, env: ENV_OK });
    assert.equal(r2.code, 1);
    assert.equal(diff.calls.length, 1);

    const diffDb = stubRunner({ "kv namespace list": JSON.stringify([{ id: kvId, title: "matsu-cache" }]), "d1 list": JSON.stringify([{ uuid: "e0e0e0e0-0000-4000-8000-000000000009", name: "matsu-db" }]) });
    const r3 = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: diffDb, env: ENV_OK });
    assert.equal(r3.code, 1);
    assert.match(r3.err, /已有同名資源 matsu-db/);
    assert.equal(diffDb.calls.length, 2);
  } finally {
    f.cleanup();
  }
});

test("apply：api 為空的站只執行序 9、10，不需要 SETUP_CODE", async () => {
  const f = fixture({ api: "" });
  try {
    const s = stubRunner();
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: { CLOUD_APPLY: "1", CLOUDFLARE_API_TOKEN: TOKEN } });
    assert.equal(r.code, 0, r.err);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.calls[0].argv.slice(2, 4), ["deploy", "--config"]);
    assert.ok(existsSync(join(f.distRoot, "matsu", "deploy", "index.html")));
    assert.ok(!existsSync(join(f.distRoot, "matsu", "worker")));
  } finally {
    f.cleanup();
  }
});

test("apply：遠端指令失敗時 exit 1，輸出不含 SETUP_CODE", async () => {
  const f = fixture();
  try {
    const s = stubRunner();
    const run0 = s.run;
    s.run = (argv, opts) => {
      const r = run0(argv, opts);
      return argv.includes("secret") ? { status: 5, stdout: "", stderr: `boom ${opts.stdin}` } : r;
    };
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: ENV_OK });
    assert.equal(r.code, 1);
    assert.match(r.err, /步驟 7 失敗/);
    assert.ok(!r.err.includes(SECRET) && !r.out.includes(SECRET));
    assert.equal(s.calls.length, 6, "序 7 失敗後不再呼叫序 8 之後");
  } finally {
    f.cleanup();
  }
});

test("preflight：保留代號 khmap-api exit 1；代號 Bad_ID exit 1", async () => {
  for (const id of ["khmap-api", "Bad_ID"]) {
    const f = fixture({ id });
    try {
      const r = await run(["preflight", ...cityArgs(f)], { env: ENV_OK });
      assert.equal(r.code, 1, id);
      assert.ok(!r.out.includes(SECRET) && !r.err.includes(SECRET) && !r.err.includes(TOKEN));
    } finally {
      f.cleanup();
    }
  }
});

test("preflight：缺 CLOUDFLARE_API_TOKEN exit 1 且輸出只含鍵名；SETUP_CODE 15 字元 exit 1 且輸出不含該值；齊備 exit 0", async () => {
  const f = fixture();
  try {
    const r1 = await run(["preflight", ...cityArgs(f)], { env: { SETUP_CODE: SECRET } });
    assert.equal(r1.code, 1);
    assert.match(r1.err, /CLOUDFLARE_API_TOKEN/);
    assert.ok(!r1.err.includes(SECRET) && !r1.out.includes(SECRET));
    const short = "x".repeat(15);
    const r2 = await run(["preflight", ...cityArgs(f)], { env: { CLOUDFLARE_API_TOKEN: TOKEN, SETUP_CODE: short } });
    assert.equal(r2.code, 1);
    assert.match(r2.err, /SETUP_CODE 長度不足 16 字元/);
    assert.ok(!(r2.err + r2.out).includes(short) && !(r2.err + r2.out).includes(TOKEN));
    const r3 = await run(["preflight", ...cityArgs(f)], { env: { CLOUDFLARE_API_TOKEN: TOKEN } });
    assert.equal(r3.code, 1);
    assert.match(r3.err, /缺少環境變數：SETUP_CODE/);
    const r4 = await run(["preflight", ...cityArgs(f)], { env: { CLOUDFLARE_API_TOKEN: TOKEN, SETUP_CODE: SECRET } });
    assert.equal(r4.code, 0, r4.err);
    assert.ok(!(r4.err + r4.out).includes(SECRET) && !(r4.err + r4.out).includes(TOKEN));
  } finally {
    f.cleanup();
  }
});

test("plan --write-local：寫出 worker 建置目錄與部署版面，不呼叫任何外部指令，repo 的 worker/src/city.js 不變", async () => {
  const f = fixture();
  const before = fileHash(REPO_WORKER_CITY);
  try {
    const r = await run(["plan", ...cityArgs(f), "--write-local"], { distRoot: f.distRoot, runner: refuseRunner() });
    assert.equal(r.code, 0, r.err);
    const d = join(f.distRoot, "matsu");
    assert.ok(existsSync(join(d, "deploy", "index.html")));
    assert.ok(existsSync(join(d, "deploy", "data", "items.json")));
    assert.ok(existsSync(join(d, "wrangler.site.jsonc")));
    assert.match(readFileSync(join(d, "worker", "wrangler.toml"), "utf8"), /id = "<KV_ID>"/);
    assert.match(readFileSync(join(d, "worker", "src", "city.js"), "utf8"), /"id": "matsu"/);
    assert.equal(fileHash(REPO_WORKER_CITY), before);
    assert.equal(r.out.split("\n").filter((l) => /^\d+\. .*（未執行）$/.test(l)).length, 8);
  } finally {
    f.cleanup();
  }
});

test("record 模式 apply：遠端指令依序記錄、spawn 替身 0 次、不寫 cloud-state.json、不要求 CLOUD_APPLY 與機密", async () => {
  const f = fixture();
  try {
    const rec = join(f.base, "rec.json");
    const spawned = [];
    const runner = createRunner({ mode: `record:${rec}`, env: {}, caller: "cloud.mjs apply", apply: true, spawnImpl: (c) => (spawned.push(c), { status: 0 }), fakeOutput: recordFake });
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner, env: {} });
    assert.equal(r.code, 0, r.err);
    assert.equal(spawned.length, 0);
    const list = JSON.parse(readFileSync(rec, "utf8"));
    assert.deepEqual(list.map((x) => x.argv.slice(2, 4).join(" ")), ["kv namespace", "kv namespace", "d1 list", "d1 create", "d1 migrations", "secret put", "deploy --config", "deploy --config"]);
    assert.ok(list.every((x) => x.remote === true));
    assert.equal(list[5].stdin_sha256, sha256(""));
    assert.ok(!existsSync(join(f.cityDir, "cloud-state.json")));
    assert.match(r.out, /record 模式不寫 cloud-state\.json/);
  } finally {
    f.cleanup();
  }
});

test("plan --kit visit-worker：stdout 的指令與 kits/visit-worker/README.md 第三節步驟 1 至 3 的程式碼逐行相同", async () => {
  const readme = readFileSync(join(ROOT, "kits", "visit-worker", "README.md"), "utf8").replace(/\r\n/g, "\n");
  const sec = readme.slice(readme.indexOf("### 步驟 1"), readme.indexOf("### 步驟 4"));
  const fromReadme = [...sec.matchAll(/```\n([\s\S]*?)\n```/g)].flatMap((m) => m[1].split("\n"));
  assert.deepEqual(fromReadme, KIT_COMMANDS);
  const r = await run(["plan", "--kit", "visit-worker"], { runner: refuseRunner() });
  assert.equal(r.code, 0);
  assert.deepEqual(r.out.trim().split("\n"), fromReadme);
});

test("參數錯誤：缺子命令、缺 --city、--kit 未知、--write-local 搭配 apply 皆 exit 2", async () => {
  assert.equal((await run([])).code, 2);
  assert.equal((await run(["plan"])).code, 2);
  assert.equal((await run(["plan", "--kit", "other"])).code, 2);
  assert.equal((await run(["apply", "--apply", "--city", "x", "--write-local"])).code, 2);
  assert.equal((await run(["plan", "--nope"])).code, 2);
});

test("輸出解析：KV 與 D1 的 list、create", () => {
  assert.deepEqual(parseKvList('[{"id":"a","title":"x-cache"}]'), [{ name: "x-cache", id: "a" }]);
  assert.deepEqual(parseD1List('[{"uuid":"u","name":"x-db"}]'), [{ name: "x-db", id: "u" }]);
  assert.equal(parseKvCreate('{ "binding": "CACHE", "id": "0123456789abcdef0123456789abcdef" }'), "0123456789abcdef0123456789abcdef");
  assert.equal(parseKvCreate('[[kv_namespaces]]\nbinding = "X"\nid = "0123456789abcdef0123456789abcdef"'), "0123456789abcdef0123456789abcdef");
  assert.equal(parseD1Create('database_id = "00000000-0000-4000-8000-000000000002"'), "00000000-0000-4000-8000-000000000002");
  assert.equal(parseKvCreate("沒有 id"), null);
  assert.throws(() => parseKvList("not json"));
});

test("靜態：cloud.mjs 不直接使用 child_process、execPath、npx-cli（只能經 runner.mjs）", () => {
  const src = readFileSync(join(ROOT, "tools", "setup", "cloud.mjs"), "utf8");
  assert.ok(!/child_process|execPath|npx-cli/.test(src));
  assert.match(src, /from "\.\/runner\.mjs"/);
});

test("preflight --dry-run（workflow 的 dry_run 為 true）：不要求 token 與 SETUP_CODE，仍擋保留代號與過短的 SETUP_CODE，且不印值", async () => {
  const f = fixture();
  try {
    const ok = await run(["preflight", ...cityArgs(f), "--dry-run"], { env: {} });
    assert.equal(ok.code, 0, ok.err);
    const short = "y".repeat(15);
    const bad = await run(["preflight", ...cityArgs(f), "--dry-run"], { env: { SETUP_CODE: short } });
    assert.equal(bad.code, 1);
    assert.ok(!(bad.err + bad.out).includes(short));
    const noFlag = await run(["preflight", ...cityArgs(f)], { env: {} });
    assert.equal(noFlag.code, 1, "沒有 --dry-run 時缺 token 仍 exit 1");
    const wrong = await run(["plan", ...cityArgs(f), "--dry-run"], { env: {}, distRoot: f.distRoot, runner: refuseRunner() });
    assert.equal(wrong.code, 2, "--dry-run 只能搭配 preflight");
  } finally {
    f.cleanup();
  }
  const r = fixture({ id: "khmap-api" });
  try {
    const res = await run(["preflight", ...cityArgs(r), "--dry-run"], { env: {} });
    assert.equal(res.code, 1, "保留代號在 --dry-run 仍擋");
  } finally {
    r.cleanup();
  }
});

test("preflight：城市目錄不存在時，保留代號與格式錯誤仍印出真正原因（exit 1）", async () => {
  const r1 = await run(["preflight", "--city", "cities/khmap-api"], { env: {} });
  assert.equal(r1.code, 1);
  assert.match(r1.err, /衝突|保留/);
  const r2 = await run(["preflight", "--city", "cities/Bad_ID"], { env: {} });
  assert.equal(r2.code, 1);
  assert.match(r2.err, /格式不合/);
});

// ---- 自訂網域與串門子名片（馬祖上線實跑發現） ----
const planWrite = (f) => run(["plan", ...cityArgs(f), "--write-local"], { distRoot: f.distRoot, runner: refuseRunner() });
const noComments = (t) => t.split("\n").filter((l) => !l.startsWith("#") && !l.startsWith("//")).join("\n");

test("customHost：workers.dev、空字串、無法解析回傳空字串，其餘回傳主機", () => {
  assert.equal(customHost("https://matsu.08009527.xyz/"), "matsu.08009527.xyz");
  assert.equal(customHost("https://a.b.workers.dev"), "");
  assert.equal(customHost(""), "");
  assert.equal(customHost("not a url"), "");
});

test("自訂網域：site.url 與 api 的主機不是 workers.dev 時，wrangler.site.jsonc 與 worker wrangler.toml 加 routes，plan 序 8、10 註明網域與同帳號提醒", async () => {
  const f = fixture({ api: "https://api.example.invalid", url: "https://site.example.invalid/" });
  try {
    const r = await planWrite(f);
    assert.equal(r.code, 0, r.err);
    const d = join(f.distRoot, "matsu");
    const toml = readFileSync(join(d, "worker", "wrangler.toml"), "utf8");
    assert.match(toml, /^routes = \[\{ pattern = "api\.example\.invalid", custom_domain = true \}\]$/m);
    assert.ok(toml.indexOf("routes =") < toml.indexOf("[[kv_namespaces]]"), "routes 必須在第一個表之前");
    const jsonc = readFileSync(join(d, "wrangler.site.jsonc"), "utf8");
    assert.match(jsonc, /"routes": \[\{ "pattern": "site\.example\.invalid", "custom_domain": true \}\]/);
    assert.deepEqual(JSON.parse(noComments(jsonc)).routes, [{ pattern: "site.example.invalid", custom_domain: true }]);
    const lines = r.out.split("\n");
    assert.match(lines.find((l) => /^8\. /.test(l)), /綁定自訂網域 api\.example\.invalid.*同一個 Cloudflare 帳號/);
    assert.match(lines.find((l) => /^10\. /.test(l)), /綁定自訂網域 site\.example\.invalid.*同一個 Cloudflare 帳號/);
  } finally {
    f.cleanup();
  }
});

test("workers.dev：url 與 api 都在 workers.dev 時不加 routes，plan 不提自訂網域", async () => {
  const f = fixture({ api: "https://matsu-api.me.workers.dev", url: "https://matsu-map.me.workers.dev/" });
  try {
    const r = await planWrite(f);
    assert.equal(r.code, 0, r.err);
    const d = join(f.distRoot, "matsu");
    assert.ok(!/routes/.test(readFileSync(join(d, "worker", "wrangler.toml"), "utf8")));
    assert.ok(!/routes/.test(readFileSync(join(d, "wrangler.site.jsonc"), "utf8")));
    assert.ok(!/綁定自訂網域/.test(r.out));
    JSON.parse(noComments(readFileSync(join(d, "wrangler.site.jsonc"), "utf8")));
  } finally {
    f.cleanup();
  }
});

test("url 為空：不加網站 routes，維持原狀（資料代理的 api 仍可有自訂網域）", async () => {
  const f = fixture({ api: "https://api.example.invalid", url: "", modules: ["travel"] });
  try {
    const r = await planWrite(f);
    assert.equal(r.code, 0, r.err);
    const d = join(f.distRoot, "matsu");
    assert.ok(!/routes/.test(readFileSync(join(d, "wrangler.site.jsonc"), "utf8")));
    assert.match(readFileSync(join(d, "worker", "wrangler.toml"), "utf8"), /pattern = "api\.example\.invalid"/);
    assert.ok(!/綁定自訂網域 [^（]*site/.test(r.out));
  } finally {
    f.cleanup();
  }
});

test("串門子名片：modules 含 visit 時寫 deploy/.well-known/khmap-card.json，內容等於 buildCardFromParts 的結果，site_url 沒有結尾斜線", async () => {
  const f = fixture({ api: "https://api.example.invalid", url: "https://site.example.invalid/" });
  try {
    const r = await planWrite(f);
    assert.equal(r.code, 0, r.err);
    const d = join(f.distRoot, "matsu");
    const file = join(d, "deploy", ".well-known", "khmap-card.json");
    const site = JSON.parse(readFileSync(f.sitePath, "utf8"));
    const manifest = JSON.parse(readFileSync(join(d, "web", "manifest.webmanifest"), "utf8"));
    const seed = JSON.parse(readFileSync(join(f.cityDir, "data", "poi", "seed.json"), "utf8"));
    const expected = buildCardFromParts({ site, manifest, seed }, "https://site.example.invalid");
    assert.equal(readFileSync(file, "utf8"), cardText(expected));
    const card = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(card.protocol, "khmap-visit/1");
    assert.equal(card.site_url, "https://site.example.invalid");
    assert.equal(card.api_url, "https://api.example.invalid");
    assert.equal(card.poi_count, seed.length);
    assert.equal(card.kind, "travel-map");
    assert.deepEqual(card.name, { zh: manifest.name, en: site.name.en });
  } finally {
    f.cleanup();
  }
});

test("串門子名片：modules 不含 visit 或 api 為空時不寫名片；含 visit 但 url 為空時 exit 1", async () => {
  const off = fixture({ modules: ["travel"] });
  const noApi = fixture({ api: "" });
  const bad = fixture({ url: "" });
  try {
    for (const f of [off, noApi]) {
      const r = await planWrite(f);
      assert.equal(r.code, 0, r.err);
      assert.ok(existsSync(join(f.distRoot, "matsu", "deploy", "index.html")));
      assert.ok(!existsSync(join(f.distRoot, "matsu", "deploy", ".well-known")));
    }
    const r = await planWrite(bad);
    assert.equal(r.code, 1);
    assert.match(r.err, /名片/);
  } finally {
    off.cleanup();
    noApi.cleanup();
    bad.cleanup();
  }
});

test("apply（替身）：visit 開啟時寫出名片與 routes", async () => {
  const f = fixture({ api: "https://api.example.invalid", url: "https://site.example.invalid/" });
  try {
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: stubRunner(), env: ENV_OK });
    assert.equal(r.code, 0, r.err);
    assert.ok(existsSync(join(f.distRoot, "matsu", "deploy", ".well-known", "khmap-card.json")));
    assert.match(readFileSync(join(f.distRoot, "matsu", "wrangler.site.jsonc"), "utf8"), /site\.example\.invalid/);
  } finally {
    f.cleanup();
  }
});

// ---- --wrangler-login ----
test("preflight --wrangler-login：沒有 CLOUDFLARE_API_TOKEN 也通過；沒有該參數仍 exit 1；SETUP_CODE 規則不變", async () => {
  const f = fixture();
  try {
    const env = { SETUP_CODE: SECRET };
    const a = await run(["preflight", ...cityArgs(f), "--wrangler-login"], { env });
    assert.equal(a.code, 0, a.err);
    const b = await run(["preflight", ...cityArgs(f)], { env });
    assert.equal(b.code, 1);
    assert.match(b.err, /CLOUDFLARE_API_TOKEN/);
    const c = await run(["preflight", ...cityArgs(f), "--wrangler-login"], { env: {} });
    assert.equal(c.code, 1);
    assert.match(c.err, /SETUP_CODE/);
    const d = await run(["plan", ...cityArgs(f), "--wrangler-login"], { distRoot: f.distRoot });
    assert.equal(d.code, 2);
  } finally {
    f.cleanup();
  }
});

test("apply --wrangler-login：第一步是 wrangler whoami，通過後才跑序 1 至 10，不需要 token", async () => {
  const f = fixture();
  try {
    const s = stubRunner();
    const r = await run(["apply", "--apply", "--wrangler-login", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: { CLOUD_APPLY: "1", SETUP_CODE: SECRET } });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(s.calls[0].argv, ["npx", WRANGLER, "whoami"]);
    assert.equal(s.calls[0].remote, true);
    assert.equal(s.calls.length, 9);
    assert.ok(s.calls[1].argv.join(" ").includes("kv namespace list"));
  } finally {
    f.cleanup();
  }
});

test("apply --wrangler-login：whoami 失敗時停止並提示 wrangler login，沒有後續指令也沒有檔案寫出", async () => {
  const f = fixture();
  try {
    const calls = [];
    const runner = { calls, mode: "real", run: (argv) => (calls.push(argv), { status: 1, stdout: "", stderr: "not authenticated" }) };
    const r = await run(["apply", "--apply", "--wrangler-login", ...cityArgs(f)], { distRoot: f.distRoot, runner, env: { CLOUD_APPLY: "1", SETUP_CODE: SECRET } });
    assert.equal(r.code, 1);
    assert.match(r.err, /wrangler.*login/);
    assert.equal(calls.length, 1);
    assert.ok(!existsSync(f.distRoot));
    assert.ok(!existsSync(join(f.cityDir, "cloud-state.json")));
  } finally {
    f.cleanup();
  }
});

test("apply：沒有 --wrangler-login 時不跑 whoami，缺 token 仍 exit 1；閘門不變", async () => {
  const f = fixture();
  try {
    const s = stubRunner();
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: s, env: { CLOUD_APPLY: "1", SETUP_CODE: SECRET } });
    assert.equal(r.code, 1);
    assert.equal(s.calls.length, 0);
    const t = stubRunner();
    const r2 = await run(["apply", "--wrangler-login", ...cityArgs(f)], { distRoot: f.distRoot, runner: t, env: { CLOUD_APPLY: "1", SETUP_CODE: SECRET } });
    assert.equal(r2.code, 1);
    assert.match(r2.err, /--apply/);
    assert.equal(t.calls.length, 0);
  } finally {
    f.cleanup();
  }
});
