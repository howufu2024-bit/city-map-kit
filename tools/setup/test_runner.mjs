// 執行器測試：node --test tools/setup/test_runner.mjs
// 全部以 spawn 替身計數；遠端指令不會進入任何真實 spawn。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { getLocalPath } from "../platform/local_paths.mjs";
import { LocalDenied, RemoteDenied, assertLocalAllowed, createRunner, isRemoteArgv, normalizeHead, parseMode, sha256 } from "./runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REMOTE_ARGV = ["npx", "wrangler@4.153.0", "kv", "namespace", "list"];
const LOCAL_SCRIPT = join(HERE, "fixtures", "local-ok.mjs");
const LOCAL_PY = join(HERE, "fixtures", "local-ok.py");
const LOCAL_ARGV = ["node", LOCAL_SCRIPT];

function stub() {
  const calls = [];
  const impl = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0, stdout: "ok", stderr: "" };
  };
  impl.calls = calls;
  return impl;
}
const tmp = () => mkdtempSync(join(tmpdir(), "khmap-runner-"));

test("isRemoteArgv：npx、wrangler（含 .cmd、.exe 與路徑）為遠端，其餘為本機", () => {
  for (const a of ["npx", "wrangler", "npx.cmd", "C:\\tools\\wrangler.exe", "/usr/bin/npx", "NPX"]) assert.equal(isRemoteArgv([a, "x"]), true, a);
  for (const a of ["node", "python", "python.exe", "npm", "git"]) assert.equal(isRemoteArgv([a, "x"]), false, a);
});

test("parseMode：real、record:<檔>，其餘拋錯", () => {
  assert.deepEqual(parseMode(undefined), { kind: "real" });
  assert.deepEqual(parseMode("record:a.json"), { kind: "record", file: "a.json" });
  assert.throws(() => parseMode("record:"), /記錄檔/);
  assert.throws(() => parseMode("fake"), /未知/);
});

test("real 模式：缺 --apply 拋出「遠端指令被拒」且未 spawn", () => {
  const s = stub();
  const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: false, env: { CLOUD_APPLY: "1" }, spawnImpl: s });
  assert.throws(() => r.run(REMOTE_ARGV), (e) => e instanceof RemoteDenied && /遠端指令被拒/.test(e.message) && e.exitCode === 1);
  assert.equal(s.calls.length, 0);
});

test("real 模式：缺 CLOUD_APPLY=1（未設、為 0、為 true）各拋出「遠端指令被拒」且未 spawn", () => {
  for (const env of [{}, { CLOUD_APPLY: "0" }, { CLOUD_APPLY: "true" }]) {
    const s = stub();
    const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env, spawnImpl: s });
    assert.throws(() => r.run(REMOTE_ARGV), /遠端指令被拒/);
    assert.equal(s.calls.length, 0);
  }
});

test("real 模式：呼叫端不是 cloud.mjs apply 時，即使有 --apply 與 CLOUD_APPLY=1 也被拒", () => {
  const s = stub();
  const r = createRunner({ mode: "real", caller: "setup.mjs", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl: s });
  assert.throws(() => r.run(REMOTE_ARGV), /只有 cloud\.mjs apply/);
  assert.equal(s.calls.length, 0);
});

test("real 模式：三項條件齊備才 spawn 遠端指令，stdin 原樣交給子行程", () => {
  const s = stub();
  const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl: s });
  const out = r.run(["wrangler", "secret", "put", "X"], { stdin: "v" });
  assert.equal(out.status, 0);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].opts.input, "v");
});

test("呼叫端不能把遠端指令標成本機（remote:false 不降級）", () => {
  const s = stub();
  const r = createRunner({ mode: "real", caller: "setup.mjs", env: {}, spawnImpl: s });
  assert.throws(() => r.run(REMOTE_ARGV, { remote: false }), /遠端指令被拒/);
  assert.equal(s.calls.length, 0);
});

test("real 模式：本機指令不受閘門限制", () => {
  const s = stub();
  const r = createRunner({ mode: "real", env: {}, spawnImpl: s });
  r.run(LOCAL_ARGV);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].cmd, "node");
});

test("record 模式：寫出 argv、remote 與 stdin_sha256，檔內不含 stdin 原值，且不 spawn", () => {
  const dir = tmp();
  try {
    const file = join(dir, "rec.json");
    const s = stub();
    const secret = "SECRET-STDIN-VALUE-0123456789";
    const r = createRunner({ mode: `record:${file}`, env: {}, spawnImpl: s, fakeOutput: () => "[]" });
    const out = r.run(["npx", "wrangler@4.153.0", "secret", "put", "SETUP_CODE"], { stdin: secret });
    assert.equal(out.status, 0);
    assert.equal(out.stdout, "[]");
    assert.equal(s.calls.length, 0);
    const text = readFileSync(file, "utf8");
    assert.ok(!text.includes(secret));
    const rec = JSON.parse(text);
    assert.deepEqual(rec, [{ argv: ["npx", "wrangler@4.153.0", "secret", "put", "SETUP_CODE"], remote: true, stdin_sha256: sha256(secret) }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record 模式：沒有 stdin 時 stdin_sha256 為 null；多筆依序附加", () => {
  const dir = tmp();
  try {
    const file = join(dir, "rec.json");
    const r = createRunner({ mode: `record:${file}`, env: {}, spawnImpl: stub() });
    r.run(REMOTE_ARGV);
    r.run(["npx", "wrangler@4.153.0", "d1", "list", "--json"]);
    const rec = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(rec.length, 2);
    assert.equal(rec[0].stdin_sha256, null);
    assert.deepEqual(rec[1].argv.slice(2), ["d1", "list", "--json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record 模式：同時送出遠端與本機 argv，spawn 替身對遠端 0 次、對本機大於 0 次，記錄檔只含遠端一筆", () => {
  const dir = tmp();
  try {
    const file = join(dir, "rec.json");
    const s = stub();
    const r = createRunner({ mode: `record:${file}`, env: {}, spawnImpl: s });
    r.run(REMOTE_ARGV);
    r.run(LOCAL_ARGV);
    assert.equal(s.calls.filter((c) => c.cmd === "npx").length, 0);
    assert.ok(s.calls.filter((c) => c.cmd === "node").length > 0);
    const rec = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(rec.length, 1);
    assert.equal(rec[0].argv[0], "npx");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record 模式不檢查 CLOUD_APPLY 閘門（沒有 --apply、沒有 CLOUD_APPLY 也記錄、不拒絕）", () => {
  const dir = tmp();
  try {
    const r = createRunner({ mode: `record:${join(dir, "r.json")}`, caller: "setup.mjs", apply: false, env: {}, spawnImpl: stub() });
    assert.equal(r.run(REMOTE_ARGV).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("環境變數 CLOUD_RUNNER=record: 與呼叫端 real 並存時以 record 為準", () => {
  const dir = tmp();
  try {
    const file = join(dir, "forced.json");
    const s = stub();
    const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env: { CLOUD_APPLY: "1", CLOUD_RUNNER: `record:${file}` }, spawnImpl: s });
    assert.equal(r.mode, "record");
    r.run(REMOTE_ARGV);
    assert.equal(s.calls.length, 0);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record 模式的本機指令真的執行（以真實 spawn 跑 repo 內的 .mjs 腳本）", () => {
  const dir = tmp();
  try {
    const r = createRunner({ mode: `record:${join(dir, "x.json")}`, env: {} });
    const out = r.run([process.execPath, LOCAL_SCRIPT, "hi"]);
    assert.equal(out.status, 0);
    assert.equal(out.stdout, "local-ok:hi");
    assert.ok(!existsSync(join(dir, "x.json")), "沒有遠端指令時不建立記錄檔");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run 拒絕非字串 argv", () => {
  const r = createRunner({ env: {}, spawnImpl: stub() });
  assert.throws(() => r.run([]), /argv/);
  assert.throws(() => r.run(["node", 1]), /argv/);
});

test("PATH 攔截探針：npx --version 以 97 結束且攔截紀錄恰 1 行", { skip: spawnSync("bash", ["-c", "true"]).error ? "沒有 bash" : false }, () => {
  const dir = tmp();
  try {
    const log = join(dir, "no-remote.log");
    const bin = join(HERE, "fixtures", "no-remote");
    const sep = process.platform === "win32" ? ";" : ":";
    const env = { ...process.env, PATH: `${bin}${sep}${process.env.PATH}`, NO_REMOTE_LOG: log, npm_config_offline: "true", npm_config_registry: "http://127.0.0.1:9/" };
    const r = spawnSync("bash", ["-c", "npx --version"], { env, encoding: "utf8" });
    assert.equal(r.status, 97);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ===== 步驟 7 安全補強：繞過寫法的故意失敗測試（每種繞過各一個；若判定被繞過，替身呼叫數或記錄筆數會讓測試失敗）=====
const BYPASSES = [
  ["bash -c 包裝 npx", ["bash", "-c", "npx wrangler@4.153.0 deploy"]],
  ["sh -c 包裝", ["sh", "-c", "echo hi"]],
  ["cmd /c 包裝", ["cmd", "/c", "echo hi"]],
  ["C:\\Windows\\System32\\cmd.exe /c 包裝", ["C:\\Windows\\System32\\cmd.exe", "/c", "echo hi"]],
  ["powershell -Command 包裝", ["powershell", "-Command", "Write-Output hi"]],
  ["pwsh -Command 包裝", ["pwsh", "-Command", "Write-Output hi"]],
  ["npx.ps1", ["npx.ps1", "--version"]],
  ["pnpx", ["pnpx", "some-pkg"]],
  ["yarn dlx", ["yarn", "dlx", "some-pkg"]],
  ["pnpm dlx", ["pnpm", "dlx", "some-pkg"]],
  ["bunx", ["bunx", "some-pkg"]],
  ["gh", ["gh", "workflow", "run", "x.yml"]],
  ["curl 對 api.cloudflare.com", ["curl", "-s", "https://api.cloudflare.com/client/v4/user/tokens/verify"]],
  ["wget 對 api.github.com", ["wget", "-qO-", "https://api.github.com/user"]],
  ["node 直接執行 wrangler.js（含路徑）", ["node", "C:\\proj\\node_modules\\wrangler\\bin\\wrangler.js", "deploy"]],
  ["node 直接執行 npx-cli.js", ["node", "/usr/lib/node_modules/npm/bin/npx-cli.js", "x"]],
];

for (const [label, argv] of BYPASSES) {
  test(`繞過：${label}：isRemoteArgv 為 true`, () => {
    assert.equal(isRemoteArgv(argv), true);
  });

  test(`繞過：${label}：real 模式（閘門未齊備）拒絕且 spawn 替身 0 次`, () => {
    const s = stub();
    const r = createRunner({ mode: "real", caller: "setup.mjs", apply: false, env: {}, spawnImpl: s });
    assert.throws(() => r.run(argv), (e) => e instanceof RemoteDenied && e.exitCode === 1);
    assert.equal(s.calls.length, 0);
  });

  test(`繞過：${label}：record 模式只記錄一筆（remote: true）且 spawn 替身 0 次`, () => {
    const dir = tmp();
    try {
      const file = join(dir, "rec.json");
      const s = stub();
      const r = createRunner({ mode: `record:${file}`, env: {}, spawnImpl: s });
      assert.equal(r.run(argv).status, 0);
      assert.equal(s.calls.length, 0);
      const rec = JSON.parse(readFileSync(file, "utf8"));
      assert.equal(rec.length, 1);
      assert.equal(rec[0].remote, true);
      assert.deepEqual(rec[0].argv, argv);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("繞過：shell 包裝即使有 --apply、CLOUD_APPLY=1 與 cloud.mjs apply 也拒絕，spawn 替身 0 次", () => {
  for (const argv of [["bash", "-c", "npx wrangler deploy"], ["cmd", "/c", "echo hi"], ["powershell", "-Command", "x"], ["pwsh", "-c", "x"], ["sh", "-c", "x"]]) {
    const s = stub();
    const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl: s });
    assert.throws(() => r.run(argv), /shell 包裝一律拒絕/);
    assert.equal(s.calls.length, 0);
  }
});

test("shell 包裝本機白名單：預設為空；明列的 argv 才放行，且含遠端字樣的仍判為遠端", () => {
  assert.equal(isRemoteArgv(["bash", "-c", "echo hi"]), true);
  assert.equal(isRemoteArgv(["bash", "-c", "echo hi"], { allowShell: [["bash", "-c", "echo hi"]] }), false);
  assert.equal(isRemoteArgv(["bash", "-c", "echo bye"], { allowShell: [["bash", "-c", "echo hi"]] }), true);
  assert.equal(isRemoteArgv(["bash", "-c", "wrangler deploy"], { allowShell: [["bash", "-c", "wrangler deploy"]] }), true);
  const s = stub();
  const r = createRunner({ mode: "real", env: {}, spawnImpl: s, allowShell: [["bash", "-c", "echo hi"]] });
  // 步驟 8 起本機指令為白名單制：即使列入 allowShell，shell 包裝也不是 Node 或 Python 腳本，仍被拒、不 spawn
  assert.throws(() => r.run(["bash", "-c", "echo hi"]), LocalDenied);
  assert.throws(() => r.run(["bash", "-c", "echo other"]), /遠端指令被拒/);
  assert.equal(s.calls.length, 0);
});

test("isRemoteArgv 不誤傷：yarn install、pnpm install、curl 本機網址、node 本機腳本仍不判為遠端（白名單制下前四者仍會被拒，見白名單測試）", () => {
  for (const argv of [["yarn", "install"], ["pnpm", "install"], ["curl", "-s", "http://127.0.0.1:8940/"], ["wget", "http://localhost:8940/x"], ["node", "tools/setup/setup.mjs"], ["git", "status"]]) {
    assert.equal(isRemoteArgv(argv), false, argv.join(" "));
  }
});

// PATH 攔截探針：gh、pnpx、bunx 各自以 97 結束且紀錄恰 1 行（只在放得出 bash 的環境執行）
for (const name of ["gh", "pnpx", "bunx"]) {
  test(`PATH 攔截探針：${name} --version 以 97 結束且攔截紀錄恰 1 行`, { skip: spawnSync("bash", ["-c", "true"]).error ? "沒有 bash" : false }, () => {
    const dir = tmp();
    try {
      const log = join(dir, "no-remote.log");
      const bin = join(HERE, "fixtures", "no-remote");
      const sep = process.platform === "win32" ? ";" : ":";
      const env = { ...process.env, PATH: `${bin}${sep}${process.env.PATH}`, NO_REMOTE_LOG: log, npm_config_offline: "true", npm_config_registry: "http://127.0.0.1:9/" };
      const r = spawnSync("bash", ["-c", `${name} --version`], { env, encoding: "utf8" });
      assert.equal(r.status, 97);
      assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

// ===== 步驟 8 安全補強：本機指令白名單制 =====
// 以下每種寫法都不得 spawn（spawn 替身 0 次）：非遠端者在 real 與 record 模式皆拋 LocalDenied；
// 被正規化後判為遠端者（尾端空白或點）real 模式拋 RemoteDenied、record 模式只記錄不 spawn。
const WHITELIST_BYPASSES = [
  ["env 包 npx", ["env", "npx", "x"]],
  ["nohup 包 npx", ["nohup", "npx", "x"]],
  ["timeout 包 npx", ["timeout", "5", "npx", "x"]],
  ["xargs npx", ["xargs", "npx"]],
  ["command 包 npx", ["command", "npx", "x"]],
  ["sudo", ["sudo", "ls"]],
  ["nice", ["nice", "ls"]],
  ["corepack 包 npx", ["corepack", "npx", "x"]],
  ["cross-env 包 npx", ["cross-env", "FOO=1", "npx", "x"]],
  ["start /b npx", ["start", "/b", "npx", "x"]],
  ["node -e", ["node", "-e", "console.log(1)"]],
  ["node --eval", ["node", "--eval", "console.log(1)"]],
  ["node --eval=", ["node", "--eval=console.log(1)"]],
  ["node -p", ["node", "-p", "1"]],
  ["node --print", ["node", "--print", "1"]],
  ["node --input-type", ["node", "--input-type=module", LOCAL_SCRIPT]],
  ["python -c", ["python", "-c", "print(1)"]],
  ["python -m", ["python", "-m", "http.server"]],
  ["npm exec", ["npm", "exec", "x"]],
  ["npm x", ["npm", "x", "x"]],
  ["pnpm exec", ["pnpm", "exec", "x"]],
  ["yarn exec", ["yarn", "exec", "x"]],
  ["bun x", ["bun", "x", "x"]],
  ["deno run npm:", ["deno", "run", "npm:x"]],
  ["curl 外部網址", ["curl", "https://api.example.com"]],
  ["Invoke-WebRequest", ["Invoke-WebRequest", "https://api.example.com"]],
  ["git push", ["git", "push"]],
  ["ssh", ["ssh", "h"]],
  ["busybox sh -c", ["busybox", "sh", "-c", "npx x"]],
  ["tcsh", ["tcsh"]],
  ["yarn install", ["yarn", "install"]],
  ["pnpm install", ["pnpm", "install"]],
  ["npm install", ["npm", "install"]],
  ["curl 本機網址", ["curl", "-s", "http://127.0.0.1:8940/"]],
  ["node 缺腳本", ["node"]],
  ["node 腳本不存在", ["node", join(HERE, "fixtures", "no-such-script.mjs")]],
  ["node 腳本在 repo 外", ["node", join(tmpdir(), "outside.mjs")]],
  ["node 腳本副檔名為 .json", ["node", join(HERE, "..", "..", "package.json")]],
  ["node 腳本副檔名為 .py", ["node", LOCAL_PY]],
  ["python 腳本副檔名為 .mjs", ["python", LOCAL_SCRIPT]],
  ["node 腳本路徑含尾端空白", ["node", LOCAL_SCRIPT + " "]],
  ["node 腳本是目錄", ["node", HERE]],
  ["node 路徑跳出 repo", ["node", join(HERE, "..", "..", "..", "x.mjs")]],
  ["非 node 的 node.exe 路徑", ["C:\\evil\\node.exe", LOCAL_SCRIPT]],
  ["非 python 檔名的路徑", ["C:\\evil\\py.exe", LOCAL_PY]],
  ["空 argv[0]", ["", LOCAL_SCRIPT]],
  ["腳本後帶 -e", ["node", LOCAL_SCRIPT, "-e", "x"]],
];

for (const [label, argv] of WHITELIST_BYPASSES) {
  test(`白名單：${label}：isRemoteArgv 為 false 時 real 與 record 模式皆拋 LocalDenied，spawn 替身 0 次`, () => {
    if (isRemoteArgv(argv)) return; // 已由遠端判定攔截，不在此組
    const dir = tmp();
    try {
      for (const mode of ["real", `record:${join(dir, "rec.json")}`]) {
        const s = stub();
        const r = createRunner({ mode, env: {}, spawnImpl: s });
        assert.throws(() => r.run(argv), (e) => e instanceof LocalDenied && e.exitCode === 1, `${mode}: ${label}`);
        assert.equal(s.calls.length, 0, `${mode}: ${label}`);
      }
      assert.ok(!existsSync(join(dir, "rec.json")), "被拒的本機指令不寫遠端記錄檔");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("白名單：argv[0] 尾端空白或點先去掉再判定（npx 加空白、npx 加點、含引號），仍判為遠端、不 spawn", () => {
  for (const a of ["npx ", "npx.", "npx . ", " npx", "\"npx\"", "NPX.CMD ", "wrangler.", "gh "]) {
    assert.equal(normalizeHead(a).toLowerCase().replace(/\.cmd$/, ""), a.toLowerCase().replace(/[\s".]+/g, "").replace(/cmd$/, ""), a);
    assert.equal(isRemoteArgv([a, "x"]), true, JSON.stringify(a));
    const s = stub();
    const real = createRunner({ mode: "real", caller: "setup.mjs", env: {}, spawnImpl: s });
    assert.throws(() => real.run([a, "x"]), RemoteDenied);
    const dir = tmp();
    try {
      const file = join(dir, "rec.json");
      const rec = createRunner({ mode: `record:${file}`, env: {}, spawnImpl: s });
      rec.run([a, "x"]);
      assert.equal(JSON.parse(readFileSync(file, "utf8")).length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(s.calls.length, 0, JSON.stringify(a));
  }
});

test("白名單：node 尾端空白或點的 argv[0] 正規化後放行，spawn 收到的是正規化後的指令", () => {
  const s = stub();
  const r = createRunner({ mode: "real", env: {}, spawnImpl: s });
  r.run(["node. ", LOCAL_SCRIPT]);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].cmd, "node");
});

test("白名單正向：node（bare）與 process.execPath 執行 repo 內 .mjs 與 .js，spawn 一次", () => {
  const dirJs = join(HERE, "..", "..", "tools", "platform");
  const anyJs = join(HERE, "..", "..", "web", "js", "main.js");
  for (const argv of [["node", LOCAL_SCRIPT], [process.execPath, LOCAL_SCRIPT, "a", "b"], ["node", anyJs]]) {
    const s = stub();
    createRunner({ mode: "real", env: {}, spawnImpl: s }).run(argv, { cwd: dirJs });
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.calls[0].args, argv.slice(1));
  }
});

test("白名單正向：python（bare、python3）執行 repo 內 .py，spawn 一次；record 模式本機指令照常 spawn", () => {
  const dir = tmp();
  try {
    for (const mode of ["real", `record:${join(dir, "r.json")}`]) {
      for (const py of ["python", "python3", "PYTHON.EXE"]) {
        const s = stub();
        createRunner({ mode, env: {}, spawnImpl: s }).run([py, LOCAL_PY, "x"]);
        assert.equal(s.calls.length, 1, `${mode} ${py}`);
      }
    }
    assert.ok(!existsSync(join(dir, "r.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("白名單正向：repo 內 .mjs 腳本真的被執行（real 模式、真實 spawn）", () => {
  const out = createRunner({ mode: "real", env: {} }).run([process.execPath, LOCAL_SCRIPT, "p", "q"]);
  assert.equal(out.status, 0);
  assert.equal(out.stdout, "local-ok:p,q");
});

const REAL_PY = [getLocalPath("PYTHON")].find((p) => p && existsSync(p));
test("白名單正向：repo 內 .py 腳本真的被執行（real 模式、指定路徑的 Python）", { skip: REAL_PY ? false : "找不到 Python" }, () => {
  const out = createRunner({ mode: "real", env: {} }).run([REAL_PY, LOCAL_PY, "p"]);
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout, "local-ok:p");
});

test("白名單：可指定 root 與 allowPython；root 之外的 repo 腳本被拒、root 內的放行", () => {
  const dir = tmp();
  try {
    const inside = join(dir, "a.mjs");
    writeFileSync(inside, "0\n");
    const s = stub();
    const r = createRunner({ mode: "real", env: {}, spawnImpl: s, root: dir });
    r.run(["node", inside]);
    assert.equal(s.calls.length, 1);
    assert.throws(() => r.run(["node", LOCAL_SCRIPT]), LocalDenied);
    assert.equal(s.calls.length, 1);
    assert.throws(() => assertLocalAllowed(["custompy", LOCAL_PY]), LocalDenied);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("白名單：遠端指令走原閘門，不受白名單影響（cloud.mjs apply 三項齊備仍可 spawn）", () => {
  const s = stub();
  const r = createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env: { CLOUD_APPLY: "1" }, spawnImpl: s });
  r.run(["npx", "wrangler@4.153.0", "kv", "namespace", "list"], { remote: true });
  assert.equal(s.calls.length, 1);
});

test("liveStderr：stderr 直通終端機（stdio 第三項為 inherit），未指定時不改 stdio；本機指令照舊只傳白名單腳本", () => {
  const s = stub();
  const r = createRunner({ mode: "real", env: {}, spawnImpl: s });
  r.run(LOCAL_ARGV, { liveStderr: true });
  r.run(LOCAL_ARGV);
  assert.deepEqual(s.calls[0].opts.stdio, ["pipe", "pipe", "inherit"]);
  assert.equal("stdio" in s.calls[1].opts, false);
});

test("resolveSpawn：Windows 的 npx 改由 Node 執行 npx-cli.js，不經 shell；其他平台與其他指令原樣", async () => {
  const { resolveSpawn } = await import("./runner.mjs");
  const yes = () => true;
  const [c, a] = resolveSpawn("npx", ["wrangler@4.153.0", "whoami"], { platform: "win32", execPath: "C:/node/node.exe", exists: yes });
  assert.equal(c, "C:/node/node.exe");
  assert.equal(a.length, 3);
  assert.match(a[0], /npm[\\/]bin[\\/]npx-cli\.js$/);
  assert.deepEqual(a.slice(1), ["wrangler@4.153.0", "whoami"]);
  assert.deepEqual(resolveSpawn("npx", ["x"], { platform: "linux", execPath: "/n", exists: yes }), ["npx", ["x"]]);
  assert.deepEqual(resolveSpawn("node", ["x"], { platform: "win32", execPath: "C:/n.exe", exists: yes }), ["node", ["x"]]);
  assert.deepEqual(resolveSpawn("npx", ["x"], { platform: "win32", execPath: "C:/n.exe", exists: () => false }), ["npx", ["x"]]);
});
