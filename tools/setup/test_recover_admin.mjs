// 管理員救援工具測試：node --test tools/setup/test_recover_admin.mjs
// 所有遠端指令只經替身或 record 模式；不 spawn 任何真實行程。
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main, nextSteps, parseAdmins, planSteps, RESET_SQL, SELECT_ADMINS, recordFake } from "./recover-admin.mjs";
import { createRunner, resolveSpawn, sha256 } from "./runner.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const SECRET = "S3cret-Setup-Code-0123456789";
const ENV_OK = { CLOUD_APPLY: "1", SETUP_CODE: SECRET };

function fixture({ id = "matsu", withConfig = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), "khmap-recover-"));
  const cityDir = join(base, "cities", id);
  cpSync(join(ROOT, "cities", "matsu"), cityDir, {
    recursive: true,
    filter: (s) => !/[\\/](raw|research)$/.test(s) && !/\.bak(-.*)?$/.test(basename(s)) && basename(s) !== "cloud-state.json",
  });
  const site = JSON.parse(readFileSync(join(cityDir, "site.config.json"), "utf8"));
  site.api = "https://example.invalid";
  site.url = "https://example.invalid/";
  const sitePath = join(base, "site.config.json");
  writeFileSync(sitePath, JSON.stringify(site, null, 2));
  if (id !== "matsu") {
    const cfgPath = join(cityDir, "city.config.json");
    const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    cfg.id = id;
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  }
  const distRoot = join(base, "dist");
  if (withConfig) {
    mkdirSync(join(distRoot, id, "worker"), { recursive: true });
    writeFileSync(join(distRoot, id, "worker", "wrangler.toml"), 'name = "x"\n');
  }
  return { base, cityDir, sitePath, distRoot, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}
const cityArgs = (f) => ["--city", f.cityDir, "--site", f.sitePath];
const refuseRunner = () => ({
  calls: [],
  mode: "real",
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
const recRunner = (f, rec, spawned = []) => createRunner({ mode: `record:${rec}`, env: {}, caller: "recover-admin.mjs apply", apply: true, spawnImpl: (c) => (spawned.push(c), { status: 0 }), fakeOutput: recordFake });

test("plan：只印出指令並標未執行，不 spawn、不要求機密", async () => {
  const f = fixture();
  try {
    const r = await run(["plan", ...cityArgs(f)], { distRoot: f.distRoot, runner: refuseRunner(), env: {} });
    assert.equal(r.code, 0, r.err);
    const lines = r.out.split("\n").filter((l) => /^[0-3]\. /.test(l));
    assert.equal(lines.length, 4);
    assert.ok(lines.every((l) => l.endsWith("（未執行）")), r.out);
    assert.match(r.out, /d1 execute matsu-db --remote/);
    assert.match(r.out, /secret delete SETUP_CODE/);
    assert.ok(!r.out.includes(SECRET));
  } finally {
    f.cleanup();
  }
});

test("plan：設定檔不存在時提示先跑 cloud.mjs plan --write-local", async () => {
  const f = fixture({ withConfig: false });
  try {
    const r = await run(["plan", ...cityArgs(f)], { distRoot: f.distRoot, env: {} });
    assert.equal(r.code, 0);
    assert.match(r.out, /cloud\.mjs plan .*--write-local/);
  } finally {
    f.cleanup();
  }
});

test("apply：缺 --apply 被拒，spawn 0", async () => {
  const f = fixture();
  try {
    const spawned = [];
    const runner = createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: false, env: ENV_OK, spawnImpl: (c) => (spawned.push(c), { status: 0 }) });
    const r = await run(["apply", ...cityArgs(f)], { distRoot: f.distRoot, runner, env: ENV_OK });
    assert.equal(r.code, 1);
    assert.match(r.err, /--apply/);
    assert.equal(spawned.length, 0);
  } finally {
    f.cleanup();
  }
});

test("apply：缺 CLOUD_APPLY=1 被拒，spawn 0", async () => {
  const f = fixture();
  try {
    for (const env of [{ SETUP_CODE: SECRET }, { SETUP_CODE: SECRET, CLOUD_APPLY: "0" }]) {
      const spawned = [];
      const runner = createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: true, env, spawnImpl: (c) => (spawned.push(c), { status: 0 }) });
      const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner, env });
      assert.equal(r.code, 1);
      assert.match(r.err, /CLOUD_APPLY=1/);
      assert.equal(spawned.length, 0);
    }
  } finally {
    f.cleanup();
  }
});

test("runner：呼叫端名稱不在允許清單時，即使有 --apply 與 CLOUD_APPLY=1 也被拒；允許的呼叫端三項閘門仍缺一不可", () => {
  const spawned = [];
  const spawnImpl = (c) => (spawned.push(c), { status: 0 });
  const argv = ["npx", "wrangler@4.153.0", "whoami"];
  assert.throws(() => createRunner({ mode: "real", caller: "other.mjs apply", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl }).run(argv), /遠端指令被拒/);
  assert.throws(() => createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: false, env: { CLOUD_APPLY: "1" }, spawnImpl }).run(argv), /--apply/);
  assert.throws(() => createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: true, env: {}, spawnImpl }).run(argv), /CLOUD_APPLY/);
  assert.equal(spawned.length, 0);
  createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl }).run(argv);
  assert.equal(spawned.length, 1);
});

test("apply：SETUP_CODE 缺或短於 16 字元被拒，輸出不含該值，spawn 0", async () => {
  const f = fixture();
  try {
    for (const code of [undefined, "x".repeat(15)]) {
      const env = { CLOUD_APPLY: "1", ...(code ? { SETUP_CODE: code } : {}) };
      const spawned = [];
      const runner = createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: true, env, spawnImpl: (c) => (spawned.push(c), { status: 0 }) });
      const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner, env });
      assert.equal(r.code, 1);
      assert.match(r.err, /SETUP_CODE/);
      if (code) assert.ok(!(r.err + r.out).includes(code));
      assert.equal(spawned.length, 0);
    }
  } finally {
    f.cleanup();
  }
});

test("apply：設定檔不存在被拒並提示 cloud.mjs plan --write-local，spawn 0", async () => {
  const f = fixture({ withConfig: false });
  try {
    const runner = refuseRunner();
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner, env: ENV_OK });
    assert.equal(r.code, 1);
    assert.match(r.err, /--write-local/);
  } finally {
    f.cleanup();
  }
});

test("保留代號與不合格式的代號一律拒絕（plan 與 apply）", async () => {
  for (const id of ["khmap-api", "Bad_ID"]) {
    const f = fixture({ id });
    try {
      for (const argv of [["plan", ...cityArgs(f)], ["apply", "--apply", ...cityArgs(f)]]) {
        const r = await run(argv, { distRoot: f.distRoot, runner: refuseRunner(), env: ENV_OK });
        assert.equal(r.code, 1, `${id} ${argv[0]}`);
        assert.ok(!(r.out + r.err).includes(SECRET));
      }
    } finally {
      f.cleanup();
    }
  }
});

test("record 模式：指令順序與內容、spawn 0、argv 不含 SETUP_CODE、stdin 雜湊等於給定值", async () => {
  const f = fixture();
  try {
    const rec = join(f.base, "rec.json");
    const spawned = [];
    const r = await run(["apply", "--apply", "--wrangler-login", ...cityArgs(f)], { distRoot: f.distRoot, runner: recRunner(f, rec, spawned), env: { SETUP_CODE: SECRET } });
    assert.equal(r.code, 0, r.err);
    assert.equal(spawned.length, 0);
    const list = JSON.parse(readFileSync(rec, "utf8"));
    assert.deepEqual(list.map((x) => x.argv.slice(2, 4).join(" ")), ["whoami ", "d1 execute", "d1 execute", "secret put"].map((s) => s.trim()));
    assert.ok(list.every((x) => x.remote === true));
    const cfg = `${(f.distRoot).replace(/\\/g, "/")}/matsu/worker/wrangler.toml`;
    assert.equal(list[1].argv.at(-1), SELECT_ADMINS);
    assert.equal(list[2].argv.at(-1), RESET_SQL);
    assert.ok(list[1].argv.includes("matsu-db") && list[1].argv.includes("--remote") && list[1].argv.includes(cfg));
    assert.deepEqual(list[3].argv.slice(2), ["secret", "put", "SETUP_CODE", "--config", cfg]);
    assert.equal(list[3].stdin_sha256, sha256(SECRET));
    for (const x of list) assert.ok(!x.argv.some((a) => a.includes(SECRET)));
    assert.ok(!(r.out + r.err).includes(SECRET));
    assert.match(r.out, /範例管理員（password）/);
    assert.ok(!r.out.includes("sample-sub"), "不得顯示 provider_sub");
    assert.match(r.out, /https:\/\/example\.invalid\/admcenter\//);
    assert.match(r.out, /secret delete SETUP_CODE/);
  } finally {
    f.cleanup();
  }
});

test("record 模式：沒有 --wrangler-login 時不跑 whoami", async () => {
  const f = fixture();
  try {
    const rec = join(f.base, "rec.json");
    const r = await run(["apply", "--apply", ...cityArgs(f)], { distRoot: f.distRoot, runner: recRunner(f, rec), env: {} });
    assert.equal(r.code, 0, r.err);
    const list = JSON.parse(readFileSync(rec, "utf8"));
    assert.equal(list.length, 3);
    assert.ok(!list.some((x) => x.argv.includes("whoami")));
  } finally {
    f.cleanup();
  }
});

test("SQL：只作用於 role = 'admin' 且未刪除的使用者；先刪 sessions 再降級；重開 setup_done", () => {
  const stmts = RESET_SQL.split(";").map((s) => s.trim()).filter(Boolean);
  assert.equal(stmts.length, 3);
  assert.match(stmts[0], /^DELETE FROM sessions WHERE user_id IN \(SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL\)$/);
  assert.match(stmts[1], /^UPDATE users SET role = 'member' WHERE role = 'admin' AND deleted_at IS NULL$/);
  assert.match(stmts[2], /^UPDATE auth_settings SET setup_done = 0, .* WHERE id = 1$/);
  assert.match(SELECT_ADMINS, /WHERE role = 'admin' AND deleted_at IS NULL$/);
  assert.ok(!/DROP|TRUNCATE|DELETE FROM users|password_credentials/i.test(RESET_SQL));
});

test("SQL 實測（sqlite 記憶體資料庫）：只有管理員被降級與清 sessions，成員不動", async () => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return; // 此 Node 版本沒有 node:sqlite：略過實測，上一個測試已檢查語句形狀
  }
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE users (id TEXT, role TEXT, deleted_at INTEGER);
CREATE TABLE sessions (id TEXT, user_id TEXT);
CREATE TABLE auth_settings (id INTEGER PRIMARY KEY, setup_done INTEGER, updated_at INTEGER);
INSERT INTO users VALUES ('a','admin',NULL),('m','member',NULL),('d','admin',5);
INSERT INTO sessions VALUES ('s1','a'),('s2','m'),('s3','d');
INSERT INTO auth_settings VALUES (1,1,0);`);
  db.exec(RESET_SQL);
  assert.deepEqual(db.prepare("SELECT id, role FROM users ORDER BY id").all().map((r) => `${r.id}:${r.role}`), ["a:member", "d:admin", "m:member"]);
  assert.deepEqual(db.prepare("SELECT id FROM sessions ORDER BY id").all().map((r) => r.id), ["s2", "s3"]);
  assert.equal(db.prepare("SELECT setup_done FROM auth_settings").get().setup_done, 0);
});

test("parseAdmins：只回傳 display_name 與 provider；nextSteps 含三項說明", () => {
  const rows = parseAdmins(JSON.stringify([{ results: [{ id: "1", provider: "password", provider_sub: "secret-sub", display_name: "甲" }] }]));
  assert.deepEqual(rows, [{ display_name: "甲", provider: "password" }]);
  assert.equal(nextSteps({ id: "x", cfg: "c", siteUrl: "https://a.example/" }).length, 3);
});

test("Windows npx 解析沿用 runner：npx 改由 Node 執行 npx-cli.js", () => {
  const [cmd, args] = resolveSpawn("npx", ["wrangler@4.153.0", "whoami"], { platform: "win32", execPath: "C:/node/node.exe", exists: () => true });
  assert.equal(cmd, "C:/node/node.exe");
  assert.match(args[0], /npx-cli\.js$/);
});

test("靜態：recover-admin.mjs 不直接使用 child_process、execPath、npx-cli，且不寫檔", () => {
  const src = readFileSync(join(ROOT, "tools", "setup", "recover-admin.mjs"), "utf8");
  assert.ok(!/child_process|execPath|npx-cli|writeFileSync/.test(src));
  assert.ok(existsSync(join(ROOT, "tools", "setup", "recover-admin.mjs")));
});
