// 外部指令執行器：遠端防護的核心（第 6 階段計畫 2.5 節、3.5 節）。
// 全部 setup 工具的外部指令（Python、Node、遠端雲端指令）一律經 createRunner().run() 啟動；
// 本檔與 sim_workflow.mjs 是 tools/setup 內僅有的可以匯入 child_process 的檔案。
// 模式：
//   real           實際 spawn。遠端指令（名單見 templates/city-kit/remote-commands.json）必須同時有：呼叫端為 cloud.mjs apply（caller）、命令列有 --apply（apply）、環境變數 CLOUD_APPLY 為 1，否則丟 RemoteDenied，不 spawn。
//   record:<檔>    只攔遠端指令：把 { argv, remote, stdin_sha256 } 附加到 JSON 檔，回傳預先定義的假輸出，永不 spawn；stdin 只記雜湊不記值。本機指令（Python、Node）照常 spawn。
//   環境變數 CLOUD_RUNNER=record:<檔> 時，優先於呼叫端指定的模式（強制 record）。CLOUD_APPLY 閘門只在 real 模式判定。
// 本機指令（非遠端）改為白名單制：只允許 Node 執行檔或 Python 直譯器執行 repo 內存在的腳本檔（assertLocalAllowed），其餘拋 LocalDenied，real 與 record 模式皆不 spawn。
// 測試可注入 spawnImpl（替身）計算 spawn 次數；遠端指令在 record 模式與被拒時，spawnImpl 的呼叫數必為 0。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 遠端指令判定規則放在資料檔，程式內不寫雲端指令名稱（tools/setup 的靜態斷言：只有 cloud.mjs 等可以出現）
const REMOTE_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "city-kit", "remote-commands.json");
const RULES = JSON.parse(readFileSync(REMOTE_FILE, "utf8"));
const lowerList = (v) => (Array.isArray(v) ? v : []).map((x) => String(x).toLowerCase());
export const REMOTE_COMMANDS = new Set(lowerList(RULES.commands));
export const SHELL_WRAPPERS = new Set(lowerList(RULES.shell_wrappers));
const SUBCOMMAND_REMOTE = Object.fromEntries(Object.entries(RULES.subcommand_remote ?? {}).map(([k, v]) => [k.toLowerCase(), lowerList(v)]));
const URL_COMMANDS = Object.fromEntries(Object.entries(RULES.url_commands ?? {}).map(([k, v]) => [k.toLowerCase(), lowerList(v)]));
const ARGV_CONTAINS = lowerList(RULES.argv_contains);

// 允許在 real 模式放行遠端指令的呼叫端（仍須同時有 --apply 與 CLOUD_APPLY=1）
export const ALLOWED_CALLERS = new Set(["cloud.mjs apply", "recover-admin.mjs apply"]);

export class RemoteDenied extends Error {
  constructor(why) {
    super(`遠端指令被拒：${why}`);
    this.name = "RemoteDenied";
    this.exitCode = 1;
  }
}

// 本機指令被拒（白名單制，所有模式皆不 spawn）
export class LocalDenied extends Error {
  constructor(why) {
    super(`本機指令被拒：${why}`);
    this.name = "LocalDenied";
    this.exitCode = 1;
  }
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// argv[0] 正規化：去掉前後空白、成對引號、尾端空白與點（"npx "、"npx." 與 "npx" 同義）
// 實際啟動的程式與參數：Windows 上的 npx 改為 [Node 執行檔, npx-cli.js, ...參數]；其他情況原樣。
// platform、execPath 可注入（測試用）。找不到 npx-cli.js 時原樣回傳（spawn 失敗會以非 0 結束碼回報）
export function resolveSpawn(cmd, args, { platform = process.platform, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform !== "win32" || cmd.toLowerCase() !== "npx") return [cmd, args];
  const cli = join(dirname(execPath), "node_modules", "npm", "bin", "npx-cli.js");
  return exists(cli) ? [execPath, [cli, ...args]] : [cmd, args];
}

export const normalizeHead = (v) => {
  let s = String(v ?? "").trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) s = s.slice(1, -1).trim();
  return s.replace(/[\s.]+$/, "");
};
// argv[0] 去掉路徑與 .cmd、.exe、.bat、.ps1 後的小寫指令名
const headOf = (argv) => normalizeHead(argv?.[0]).split(/[\\/]/).pop().toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, "");
const restOf = (argv) => (Array.isArray(argv) ? argv.slice(1) : []).map((a) => String(a).toLowerCase());
const sameArgv = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// shell 包裝（bash、sh、cmd、powershell 等）：可以把任何遠端指令包成一個字串，無法逐一檢查，一律視為遠端
export function isShellWrapper(argv) {
  return SHELL_WRAPPERS.has(headOf(argv));
}

// 呼叫端明列在本機白名單（options.allowShell：argv 陣列的陣列，逐元素完全相同）的 shell 包裝才放行
export function isAllowedShell(argv, allowShell = []) {
  return Array.isArray(allowShell) && allowShell.some((a) => Array.isArray(a) && sameArgv(a.map(String), argv.map(String)));
}

// 遠端指令判定（任一條成立）：
//   1. 任一 argv 元素含 argv_contains 字樣（含路徑，例如 node 直接執行安裝目錄內的程式檔）
//   2. argv[0] 在 commands 名單
//   3. argv[0] 在 subcommand_remote 且參數含對應子命令（yarn dlx、pnpm dlx）
//   4. argv[0] 在 url_commands 且任一參數含目標網域字樣（curl、wget 對雲端或 GitHub API）
//   5. argv[0] 為 shell 包裝且不在呼叫端白名單
export function isRemoteArgv(argv, options = {}) {
  if (!Array.isArray(argv)) return false;
  if (argv.some((a) => ARGV_CONTAINS.some((w) => String(a).toLowerCase().includes(w)))) return true;
  const head = headOf(argv);
  if (REMOTE_COMMANDS.has(head)) return true;
  const rest = restOf(argv);
  if (SUBCOMMAND_REMOTE[head]?.some((s) => rest.includes(s))) return true;
  if (URL_COMMANDS[head]?.some((w) => rest.some((a) => a.includes(w)))) return true;
  if (isShellWrapper(argv) && !isAllowedShell(argv, options.allowShell)) return true;
  return false;
}

// ---- 本機指令白名單制（非遠端的呼叫只准這一種形狀，其餘一律拒絕）----
// argv[0]：目前的 Node 執行檔（process.execPath）或 node；或 Python（python、python3，或檔名為 python[版本] 且存在的路徑，例如主資料夾 .venv）
// argv[1]：repo 根目錄內存在的腳本檔（node 為 .mjs、.js、.cjs，Python 為 .py），不得以 - 開頭
// 禁止內嵌程式碼參數（-e、-c、--eval、-p、--print、--input-type 等）；沒有其他放行路徑。
const EVAL_FLAGS = new Set(["-e", "-c", "-p", "-pe", "-ep", "--eval", "--print", "--input-type"]);
const isEvalFlag = (a) => {
  const v = String(a).toLowerCase();
  return EVAL_FLAGS.has(v) || v.startsWith("--eval=") || v.startsWith("--print=") || v.startsWith("--input-type=");
};
const samePath = (a, b) => {
  const f = (p) => resolve(String(p)).toLowerCase();
  return f(a) === f(b);
};
const PY_NAME = /^python(\d+(\.\d+)*)?(\.exe)?$/i;

function interpreterKind(argv0) {
  if (argv0 === "node" || argv0 === "node.exe" || samePath(argv0, process.execPath)) return "node";
  const hasSep = /[\\/]/.test(argv0);
  const base = argv0.split(/[\\/]/).pop();
  if (!PY_NAME.test(base)) return null;
  if (!hasSep) return "python";
  try {
    return statSync(argv0).isFile() ? "python" : null;
  } catch {
    return null;
  }
}

export function assertLocalAllowed(argv, { root = REPO_ROOT, cwd, allowPython = [] } = {}) {
  const argv0 = normalizeHead(argv[0]);
  let kind = interpreterKind(argv0);
  if (!kind && allowPython.some((p) => samePath(p, argv0)) && existsSync(argv0)) kind = "python";
  if (!kind) throw new LocalDenied(`不在本機白名單（只允許 Node 執行檔或 Python 直譯器）：${argv0 || "(空)"}`);
  if (argv.length < 2) throw new LocalDenied("缺少腳本檔路徑");
  for (const a of argv.slice(1)) if (isEvalFlag(a)) throw new LocalDenied(`禁止內嵌程式碼或載入參數：${a}`);
  const script = String(argv[1]);
  if (script.startsWith("-") || script.trim() !== script || script === "") throw new LocalDenied("argv[1] 必須是 repo 內的腳本檔路徑");
  const abs = resolve(cwd ?? process.cwd(), script);
  let real;
  try {
    if (!statSync(abs).isFile()) throw new Error("not file");
    real = realpathSync(abs);
  } catch {
    throw new LocalDenied(`腳本檔不存在：${script}`);
  }
  const rel = relative(realpathSync(root), real);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new LocalDenied(`腳本檔不在 repo 內：${script}`);
  const ext = real.slice(real.lastIndexOf(".")).toLowerCase();
  const okExt = kind === "node" ? [".mjs", ".js", ".cjs"] : [".py"];
  if (!okExt.includes(ext)) throw new LocalDenied(`${kind === "node" ? "Node" : "Python"} 只能執行 ${okExt.join("、")} 檔：${script}`);
  return { kind, argv0 };
}

export const sha256 =(v) => createHash("sha256").update(v).digest("hex");

// 解析模式字串。回傳 { kind: "real" } 或 { kind: "record", file }
export function parseMode(mode) {
  if (typeof mode === "string" && mode.startsWith("record:")) {
    const file = mode.slice("record:".length);
    if (!file) throw new Error("record: 模式必須指定記錄檔");
    return { kind: "record", file };
  }
  if (mode === undefined || mode === null || mode === "" || mode === "real") return { kind: "real" };
  throw new Error(`未知的執行器模式：${mode}`);
}

// options：
//   mode      "real"（預設）或 "record:<檔>"；環境變數 CLOUD_RUNNER 為 record: 開頭時優先
//   allowShell 本機 shell 包裝白名單（argv 陣列的陣列，預設空）：不在白名單的 shell 包裝一律視為遠端，real 模式一律拒絕
//   caller    呼叫端名稱；只有 "cloud.mjs apply" 可以在 real 模式放行遠端指令
//   apply     命令列是否有 --apply
//   env       環境變數來源（預設 process.env），讀 CLOUD_RUNNER、CLOUD_APPLY
//   spawnImpl 替身（預設 spawnSync），簽章同 spawnSync
//   fakeOutput(argv) -> string  record 模式回傳的假標準輸出（預設空字串）
export function createRunner(options = {}) {
  const env = options.env ?? process.env;
  const spawnImpl = options.spawnImpl ?? spawnSync;
  const forced = typeof env.CLOUD_RUNNER === "string" && env.CLOUD_RUNNER.startsWith("record:") ? env.CLOUD_RUNNER : null;
  const mode = parseMode(forced ?? options.mode);
  const log = [];

  function appendRecord(entry) {
    let list = [];
    if (existsSync(mode.file)) {
      try {
        list = JSON.parse(readFileSync(mode.file, "utf8"));
      } catch {
        list = [];
      }
    } else {
      mkdirSync(dirname(mode.file), { recursive: true });
    }
    list.push(entry);
    writeFileSync(mode.file, JSON.stringify(list, null, 2) + "\n", "utf8");
  }

  // run(argv, { stdin, env, cwd, remote, liveStderr }) -> { status, stdout, stderr }
  function run(argv, opts = {}) {
    if (!Array.isArray(argv) || argv.length === 0 || argv.some((a) => typeof a !== "string")) throw new Error("argv 必須是非空字串陣列");
    // 呼叫端不能把遠端指令標成本機：remote 只能升級為 true，不能降級
    const remote = opts.remote === true || isRemoteArgv(argv, { allowShell: options.allowShell });
    log.push({ argv, remote });
    // 非遠端指令只准白名單形狀（Node 或 Python 執行 repo 內的腳本檔）；real 與 record 模式皆適用，不符即拋錯、不 spawn
    let cmd = argv[0];
    if (!remote) {
      assertLocalAllowed(argv, { root: options.root, cwd: opts.cwd, allowPython: options.allowPython });
      cmd = normalizeHead(argv[0]);
    }
    if (remote) {
      if (mode.kind === "record") {
        appendRecord({ argv, remote: true, stdin_sha256: opts.stdin === undefined || opts.stdin === null ? null : sha256(String(opts.stdin)) });
        return { status: 0, stdout: options.fakeOutput ? String(options.fakeOutput(argv) ?? "") : "", stderr: "" };
      }
      // shell 包裝連三項閘門都不放行（cloud.mjs 不使用 shell）
      if (isShellWrapper(argv) && !isAllowedShell(argv, options.allowShell)) throw new RemoteDenied("shell 包裝一律拒絕（未列入本機白名單）");
      if (!ALLOWED_CALLERS.has(options.caller)) throw new RemoteDenied("只有 cloud.mjs apply 與 recover-admin.mjs apply 可以執行遠端指令");
      if (options.apply !== true) throw new RemoteDenied("命令列缺少 --apply");
      if (env.CLOUD_APPLY !== "1") throw new RemoteDenied("環境變數 CLOUD_APPLY 不是 1");
    }
    // Windows：npx 是 npx.cmd，不經 shell 無法啟動（ENOENT），改由 Node 直接執行 npm 內附的 npx-cli.js（仍不經 shell）
    const [spawnCmd, spawnArgs] = resolveSpawn(cmd, argv.slice(1));
    // liveStderr：stderr 直通目前的終端機（長時間的網路抓取要即時看到進度）；stdout 仍捕捉。回傳的 stderr 為空字串
    const r = spawnImpl(spawnCmd, spawnArgs, { input: opts.stdin === undefined ? undefined : String(opts.stdin), env: opts.env ?? process.env, cwd: opts.cwd, encoding: "utf8", windowsHide: true, ...(opts.liveStderr === true ? { stdio: ["pipe", "pipe", "inherit"] } : {}) });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? String(r.error.message) : "") };
  }

  return { run, mode: mode.kind, calls: log };
}
