// 「建立城市」workflow 本機模擬（第 6 階段計畫 2.10 節）。
//   node tools/setup/sim_workflow.mjs --workflow <yml> --tree <暫存目錄> [--python <路徑>] [--input 鍵=值]… [--new-city <id>] [--clean-products <城市>] [--site-api <網址>] [--expect-fail <步號>] [--source <repo>] [--bash <bash 路徑>]
// 把 workflow 的 run 步驟在「git archive HEAD 解出的暫存樹」內以 Git Bash 實際執行；絕不改動來源 worktree，也不連網、不呼叫任何雲端指令。
// 遠端防護三道（每個步驟與探針共用同一組環境）：
//   1. 執行器：CLOUD_RUNNER=record:<暫存>/apply-seq.json（強制 record：遠端指令只被記錄、不 spawn；本機 Python 與 Node 流程照常執行）；CLOUD_APPLY 照 workflow 原值保留。
//   2. npm 離線：npm_config_offline=true、npm_config_registry=http://127.0.0.1:9/。
//   3. PATH 攔截：PATH 最前面放樹內的 tools/setup/fixtures/no-remote/（npx、wrangler、gh 等腳本寫一行紀錄到 remote.log 後 exit 97）。
// 攔截探針：開始前以同一方式執行 npx --version，必須 exit 97 且 remote.log 恰 1 行，否則 exit 2 中止（不執行任何步驟）。
// 輸出一行 JSON（各步結果、remote.log 行數（扣除探針）、apply-seq.json 指令序列、摘要內 wrangler 行數、三個模擬 secret 值的出現次數）。
// 結束碼：0 全部符合預期且安全斷言成立；1 有步驟失敗（未以 --expect-fail 指定）或安全斷言失敗；2 用法錯誤、探針失敗或建樹失敗。
// --expect-fail <n>：預期第 n 步失敗（exit 非 0）且其後步驟因失敗而略過，符合時視為成立。
// 本檔與 runner.mjs 是 tools/setup 內僅有的可匯入 child_process 的非測試檔（需要啟動 bash 與 git）。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml } from "./yaml_lite.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const SIM_SECRETS = { CLOUDFLARE_API_TOKEN: "sim-token-7Qx", CLOUDFLARE_ACCOUNT_ID: "sim-account-7Qx", SETUP_CODE: "sim-setup-code-0123456789abcdef" };
export const SIM_GITHUB = { ref_name: "sim-branch", server_url: "https://github.invalid", repository: "sim/sim", run_id: "1", sha: "0".repeat(40), ref: "refs/heads/sim-branch", workspace: "(repo)" };
// 模擬時從繼承環境移除的變數：真實機密不得流進任何步驟
const SCRUB_ENV = [/^CLOUDFLARE_/i, /^SETUP_CODE$/i, /^CLOUD_APPLY$/i, /^CLOUD_RUNNER$/i, /^GITHUB_/i, /^GH_/i, /^NPM_TOKEN$/i, /^NODE_AUTH_TOKEN$/i, /^NO_REMOTE_LOG$/i, /^PYTHONHOME$/i, /^PYTHONPATH$/i];
const sha256 = (v) => createHash("sha256").update(v).digest("hex");
const lf = (t) => t.replace(/\r\n/g, "\n");

// ---- 表達式與 if 求值 ----
// ctx：{ inputs: {名: 字串}, secrets: {名: 值}, github: {名: 值}, steps: { id: { outputs: {名: 值} } } }
export function resolveExpr(expr, ctx) {
  const e = expr.trim();
  let m;
  if ((m = /^inputs\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(e))) {
    if (!(m[1] in ctx.inputs)) throw new Error(`未知的輸入：${m[1]}`);
    return String(ctx.inputs[m[1]]);
  }
  if ((m = /^secrets\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(e))) return ctx.secrets[m[1]] ?? "";
  if ((m = /^github\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(e))) return ctx.github[m[1]] ?? "";
  if ((m = /^steps\.([A-Za-z_][A-Za-z0-9_-]*)\.outputs\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(e))) return ctx.steps[m[1]]?.outputs?.[m[2]] ?? "";
  throw new Error(`不支援的表達式：${e}`);
}

export function substitute(text, ctx) {
  return String(text).replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, e) => resolveExpr(e, ctx));
}

// if 求值：只支援 check_workflow 允許的語法（`==`、`!=`、`&&`、布林輸入名稱）
export function evalIf(cond, ctx) {
  if (cond === undefined || cond === null) return true;
  const text = String(cond).trim().replace(/^\$\{\{\s*|\s*\}\}$/g, "");
  return text.split(/\s+&&\s+/).every((c) => {
    let m;
    if ((m = /^(\S+) (==|!=) '([^']*)'$/.exec(c.trim()))) {
      const v = resolveExpr(m[1], ctx);
      return m[2] === "==" ? v === m[3] : v !== m[3];
    }
    if (/^inputs\.[A-Za-z_][A-Za-z0-9_]*$/.test(c.trim())) return resolveExpr(c.trim(), ctx) === "true";
    throw new Error(`不支援的 if 語法：${c}`);
  });
}

// 輸入預設值：布林與字串都以字串保存（"true"/"false"）；必填而未給拋錯
export function resolveInputs(doc, given) {
  const defs = doc?.on?.workflow_dispatch?.inputs ?? {};
  const out = {};
  for (const [k, d] of Object.entries(defs)) {
    if (k in given) out[k] = String(given[k]);
    else if (d.default !== undefined) out[k] = String(d.default);
    else if (d.required) throw new Error(`缺少必填輸入：${k}`);
    else out[k] = "";
  }
  for (const k of Object.keys(given)) if (!(k in defs)) throw new Error(`workflow 沒有這個輸入：${k}`);
  return out;
}

// GITHUB_OUTPUT 解析：`鍵=值` 逐行（不支援 <<EOF 多行寫法，本 workflow 不使用）
export function parseOutputs(text) {
  const o = {};
  for (const line of lf(text).split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) o[line.slice(0, i)] = line.slice(i + 1);
  }
  return o;
}

// ---- 檔案工具 ----
function walk(dir, fn) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) walk(p, fn);
    else if (name.isFile()) fn(p);
  }
}

// 計算 buf 內 needle 的出現次數
function countIn(buf, needle) {
  let n = 0;
  let i = 0;
  const nb = Buffer.from(needle);
  while ((i = buf.indexOf(nb, i)) !== -1) {
    n++;
    i += nb.length;
  }
  return n;
}

// 樹內檔案快照（路徑 -> 內容雜湊，不含 .git）：用來在掃描 secret 時略過「與 git archive 解出時位元組完全相同」的檔
// （repo 內的計畫文件與本模擬器的原始碼都會寫出模擬 secret 值，但那些檔不可能是步驟寫入的）；步驟新增或改動的檔照常掃描
function snapshot(repo) {
  const m = new Map();
  walk(repo, (p) => {
    const rel = relative(repo, p).split("\\").join("/");
    if (rel.startsWith(".git/")) return;
    if (statSync(p).size > 400 * 1024 * 1024) return;
    m.set(rel, sha256(readFileSync(p)));
  });
  return m;
}

function rawListingHash(repo) {
  const lines = [];
  const base = join(repo, "cities");
  if (!existsSync(base)) return "";
  for (const c of readdirSync(base)) {
    const raw = join(base, c, "data", "raw");
    if (existsSync(raw)) walk(raw, (p) => lines.push(`${relative(repo, p)}\t${statSync(p).size}`));
  }
  return sha256(lines.sort().join("\n"));
}

function findBash(given) {
  const cands = [given, process.env.SIM_BASH, "C:/Program Files/Git/bin/bash.exe", "C:/Program Files (x86)/Git/bin/bash.exe"].filter(Boolean);
  for (const c of cands) if (existsSync(c)) return c;
  if (process.platform !== "win32") return "bash";
  throw new Error("找不到 Git Bash：請以 --bash 或環境變數 SIM_BASH 指定（不使用 WSL 的 bash）");
}

// ---- 建樹 ----
export function buildTree({ source, tree, newCity, cleanProducts, siteApi }) {
  const sim = join(tree, "_sim");
  const repo = join(tree, "repo");
  mkdirSync(sim, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const tar = join(sim, "repo.tar");
  let r = spawnSync("git", ["-C", source, "archive", "--format=tar", "-o", tar, "HEAD"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git archive 失敗：${r.stderr}`);
  r = spawnSync("tar", ["-xf", "../_sim/repo.tar"], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`解壓失敗：${r.stderr}`);
  rmSync(tar, { force: true });
  r = spawnSync("git", ["init", "-q"], { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git init 失敗：${r.stderr}`);
  const srcRaw = join(source, "cities", "matsu", "data", "raw");
  if (existsSync(srcRaw)) cpSync(srcRaw, join(repo, "cities", "matsu", "data", "raw"), { recursive: true });
  const notes = {};
  if (newCity) {
    const cdir = join(repo, "cities", newCity);
    if (existsSync(cdir)) throw new Error(`cities/${newCity} 已存在於樹內`);
    mkdirSync(join(cdir, "data", "raw"), { recursive: true });
    const cfg = JSON.parse(readFileSync(join(repo, "cities", "matsu", "city.config.json"), "utf8"));
    cfg.id = newCity;
    writeFileSync(join(cdir, "city.config.json"), JSON.stringify(cfg, null, 2) + "\n");
    const site = JSON.parse(readFileSync(join(repo, "cities", "matsu", "site.config.json"), "utf8"));
    site.id = newCity;
    writeFileSync(join(cdir, "site.config.json"), JSON.stringify(site, null, 2) + "\n");
    if (existsSync(join(srcRaw, "osm"))) cpSync(join(srcRaw, "osm"), join(cdir, "data", "raw", "osm"), { recursive: true });
    notes.new_city = newCity;
  }
  if (cleanProducts) {
    const d = join(repo, "cities", cleanProducts, "data");
    const geo = join(d, "geo");
    if (existsSync(geo)) for (const f of readdirSync(geo)) rmSync(join(geo, f), { recursive: true, force: true });
    const poi = join(d, "poi");
    if (existsSync(poi)) for (const f of readdirSync(poi)) if (f !== "research") rmSync(join(poi, f), { recursive: true, force: true });
    rmSync(join(d, "items.json"), { force: true });
    // 斷言：產物確實不存在，讓之後的比對有偵測力
    const left = [...(existsSync(geo) ? readdirSync(geo) : []).map((f) => `geo/${f}`), ...(existsSync(poi) ? readdirSync(poi) : []).filter((f) => f !== "research").map((f) => `poi/${f}`), ...(existsSync(join(d, "items.json")) ? ["items.json"] : [])];
    if (left.length) throw new Error(`產物清除後仍存在：${left.join("、")}`);
    notes.cleaned_products = cleanProducts;
  }
  if (siteApi) {
    const id = newCity ?? cleanProducts ?? "matsu";
    for (const c of new Set([id, "matsu"])) {
      const p = join(repo, "cities", c, "site.config.json");
      if (!existsSync(p)) continue;
      const s = JSON.parse(readFileSync(p, "utf8"));
      s.api = siteApi;
      if (!s.url) s.url = "https://example.invalid/";
      writeFileSync(p, JSON.stringify(s, null, 2) + "\n");
    }
    notes.site_api = siteApi;
  }
  return { sim, repo, notes };
}

// ---- python 轉接 ----
// Windows：複製 venv 的 python.exe 與 pyvenv.cfg 到 <sim>/pyshim/venv/Scripts，並以 PYTHONPATH 指向該 venv 的 site-packages；其他系統：寫一個 exec 的 sh 腳本
function makePythonShim(sim, python) {
  const dir = join(sim, "pyshim");
  mkdirSync(dir, { recursive: true });
  const extra = {};
  if (process.platform === "win32" || /\.exe$/i.test(python)) {
    const scripts = join(dir, "venv", "Scripts");
    mkdirSync(scripts, { recursive: true });
    copyFileSync(python, join(scripts, "python.exe"));
    const pd = dirname(resolve(python));
    const cfg = [join(pd, "pyvenv.cfg"), join(pd, "..", "pyvenv.cfg")].find((p) => existsSync(p));
    if (!cfg) throw new Error("--python 必須是 venv 內的 python（找不到 pyvenv.cfg）");
    copyFileSync(cfg, join(dir, "venv", "pyvenv.cfg"));
    const sp = join(pd, "..", "Lib", "site-packages");
    if (existsSync(sp)) extra.PYTHONPATH = resolve(sp);
    return { path: scripts, extra };
  }
  writeFileSync(join(dir, "python"), `#!/bin/sh\nexec "${python}" "$@"\n`, { mode: 0o755 });
  return { path: dir, extra };
}

// ---- 主流程 ----
// opts：{ workflow, tree, python, inputs, newCity, cleanProducts, siteApi, expectFail, source, bash }
export function runSim(opts) {
  const source = resolve(opts.source ?? ROOT);
  const tree = resolve(opts.tree);
  const fail = (code, msg) => ({ code, out: null, err: msg });
  if (tree === source || source.startsWith(tree + "\\") || source.startsWith(tree + "/")) return fail(2, "暫存樹不得是來源 repo 本身或其上層");
  if (existsSync(tree) && readdirSync(tree).length) return fail(2, `暫存樹已存在且非空：${opts.tree}（請換一個目錄或先刪除）`);

  let doc;
  let inputs;
  try {
    doc = parseYaml(readFileSync(resolve(opts.workflow), "utf8"));
    inputs = resolveInputs(doc, opts.inputs ?? {});
  } catch (e) {
    return fail(2, e.message);
  }
  const steps = doc?.jobs?.create?.steps;
  if (!Array.isArray(steps)) return fail(2, "workflow 沒有 jobs.create.steps");

  let bash;
  try {
    bash = findBash(opts.bash);
  } catch (e) {
    return fail(2, e.message);
  }
  let built;
  try {
    built = buildTree({ source, tree, newCity: opts.newCity, cleanProducts: opts.cleanProducts, siteApi: opts.siteApi });
  } catch (e) {
    return fail(2, `建樹失敗：${e.message}`);
  }
  const { sim, repo, notes } = built;
  const noRemote = join(repo, "tools", "setup", "fixtures", "no-remote");
  if (!existsSync(join(noRemote, "npx"))) return fail(2, "樹內缺少 tools/setup/fixtures/no-remote/npx");

  // 環境
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!SCRUB_ENV.some((re) => re.test(k)) && k.toLowerCase() !== "path") env[k] = v;
  const origPath = process.env.PATH ?? process.env.Path ?? "";
  const parts = [noRemote];
  let shim = { extra: {} };
  if (opts.python) {
    try {
      shim = makePythonShim(sim, resolve(opts.python));
    } catch (e) {
      return fail(2, e.message);
    }
    parts.push(shim.path);
  }
  const gitUsr = join(dirname(dirname(bash)), "usr", "bin");
  const tail = [origPath, dirname(process.execPath), existsSync(gitUsr) ? gitUsr : ""].filter(Boolean);
  env.PATH = [...parts, ...tail].join(delimiter);
  Object.assign(env, shim.extra);
  const remoteLog = join(sim, "remote.log");
  const applySeq = join(sim, "apply-seq.json");
  const summary = join(sim, "summary.md");
  const envFile = join(sim, "github-env.txt");
  writeFileSync(summary, "");
  writeFileSync(envFile, "");
  const toPosix = (p) => p.replace(/\\/g, "/");
  Object.assign(env, {
    CLOUD_RUNNER: `record:${toPosix(applySeq)}`,
    npm_config_offline: "true",
    npm_config_registry: "http://127.0.0.1:9/",
    NO_REMOTE_LOG: toPosix(remoteLog),
    GITHUB_STEP_SUMMARY: toPosix(summary),
    GITHUB_ENV: toPosix(envFile),
    GITHUB_WORKSPACE: toPosix(repo),
    GITHUB_REF_NAME: SIM_GITHUB.ref_name,
    CI: "true",
  });

  const execBash = (scriptPath, extraEnv) => spawnSync(bash, ["-e", "-o", "pipefail", toPosix(scriptPath)], { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const lineCount = (p) => (existsSync(p) ? lf(readFileSync(p, "utf8")).split("\n").filter(Boolean).length : 0);

  // 攔截探針
  writeFileSync(join(sim, "probe.sh"), "npx --version\n");
  const pr = execBash(join(sim, "probe.sh"), {});
  writeFileSync(join(sim, "probe.out.txt"), `${pr.stdout ?? ""}\n--- stderr ---\n${pr.stderr ?? ""}\n`);
  const probeLines = lineCount(remoteLog);
  if (pr.status !== 97 || probeLines !== 1) return fail(2, `攔截探針失敗（npx --version 的 exit 為 ${pr.status}，remote.log 行數 ${probeLines}；必須 exit 97 且恰 1 行）：中止模擬，不執行任何步驟`);

  const rawBefore = rawListingHash(repo);
  const baseline = snapshot(repo);
  const ctx = { inputs, secrets: { ...SIM_SECRETS }, github: { ...SIM_GITHUB }, steps: {} };
  const results = [];
  let failedAt = null;
  const extraEnv = {};
  steps.forEach((s, i) => {
    const n = i + 1;
    const base = { n, name: s.name ?? "", id: s.id ?? null };
    if (s.uses !== undefined) return results.push({ ...base, status: "skipped", reason: "略過：uses 步驟（本機不安裝動作）" });
    const run = typeof s.run === "string" ? s.run : "";
    if (/^\s*pip install\b/.test(run)) return results.push({ ...base, status: "skipped", reason: "略過：本機不安裝套件" });
    if (failedAt !== null) return results.push({ ...base, status: "skipped", reason: `略過：第 ${failedAt} 步失敗` });
    let go;
    try {
      go = evalIf(s.if !== undefined ? substitute(String(s.if), ctx) : undefined, ctx);
    } catch (e) {
      results.push({ ...base, status: "failed", exit: 2, reason: `if 求值失敗：${e.message}` });
      failedAt = n;
      return;
    }
    if (!go) return results.push({ ...base, status: "skipped", reason: `略過：if 為 false（${s.if}）` });
    const stepEnv = {};
    try {
      for (const [k, v] of Object.entries(s.env ?? {})) stepEnv[k] = substitute(String(v), ctx);
    } catch (e) {
      results.push({ ...base, status: "failed", exit: 2, reason: `env 代入失敗：${e.message}` });
      failedAt = n;
      return;
    }
    const outFile = join(sim, `out-${n}.txt`);
    writeFileSync(outFile, "");
    const script = join(sim, `step-${n}.sh`);
    writeFileSync(script, lf(run));
    const r = execBash(script, { ...extraEnv, ...stepEnv, GITHUB_OUTPUT: toPosix(outFile) });
    writeFileSync(join(sim, `step-${n}.stdout.txt`), r.stdout ?? "");
    writeFileSync(join(sim, `step-${n}.stderr.txt`), (r.stderr ?? "") + (r.error ? `\n${r.error.message}` : ""));
    if (s.id) ctx.steps[s.id] = { outputs: parseOutputs(readFileSync(outFile, "utf8")) };
    for (const [k, v] of Object.entries(parseOutputs(readFileSync(envFile, "utf8")))) extraEnv[k] = v;
    const status = r.status === 0 ? "ok" : "failed";
    results.push({ ...base, status, exit: r.status ?? -1, ...(s.id ? { outputs: ctx.steps[s.id].outputs } : {}) });
    if (status === "failed") failedAt = n;
  });

  // ---- 斷言與統計 ----
  const remoteLines = Math.max(0, lineCount(remoteLog) - probeLines);
  let seq = [];
  let seqRaw = [];
  if (existsSync(applySeq)) {
    try {
      seqRaw = JSON.parse(readFileSync(applySeq, "utf8"));
    } catch {
      seqRaw = [];
    }
    seq = seqRaw.map((e) => ({ cmd: e.argv.join(" "), remote: e.remote === true, stdin_sha256: e.stdin_sha256 ?? null }));
  }
  const summaryText = lf(readFileSync(summary, "utf8"));
  const wranglerLines = summaryText.split("\n").filter((l) => /npx wrangler@4\.153\.0/.test(l)).length;
  const putEntry = seqRaw.find((e) => e.argv.join(" ").includes("secret put"));
  const secretCounts = Object.fromEntries(Object.keys(SIM_SECRETS).map((k) => [k, 0]));
  let scanned = 0;
  walk(tree, (p) => {
    if (statSync(p).size > 400 * 1024 * 1024) return;
    const buf = readFileSync(p);
    const relRepo = relative(repo, p).split("\\").join("/");
    if (!relRepo.startsWith("..") && baseline.get(relRepo) === sha256(buf)) return;
    scanned++;
    for (const [k, v] of Object.entries(SIM_SECRETS)) secretCounts[k] += countIn(buf, v);
  });
  const rawAfter = rawListingHash(repo);
  const violations = [];
  if (remoteLines !== 0) violations.push(`remote.log 在探針之外有 ${remoteLines} 行（有指令走到 PATH 攔截）`);
  const secretTotal = Object.values(secretCounts).reduce((a, b) => a + b, 0);
  if (secretTotal !== 0) violations.push(`模擬 secret 值出現 ${secretTotal} 次（輸出或樹內檔案）`);
  if (seq.some((e) => !e.remote)) violations.push("apply-seq.json 含非遠端指令");
  if (seqRaw.some((e) => e.argv.some((a) => Object.values(SIM_SECRETS).some((v) => String(a).includes(v))))) violations.push("apply-seq.json 的 argv 含 secret 值");
  if (rawBefore !== rawAfter) violations.push("cities/*/data/raw 的檔案清單在模擬後改變（可能有連網抓取）");
  if (putEntry && putEntry.stdin_sha256 !== sha256(SIM_SECRETS.SETUP_CODE)) violations.push("secret put 的 stdin 雜湊不等於模擬的 SETUP_CODE");

  const firstFail = results.find((r) => r.status === "failed");
  let ok = violations.length === 0;
  if (opts.expectFail) {
    if (!(firstFail && firstFail.n === opts.expectFail)) {
      ok = false;
      violations.push(`預期第 ${opts.expectFail} 步失敗，實際：${firstFail ? `第 ${firstFail.n} 步失敗` : "沒有步驟失敗"}`);
    }
  } else if (firstFail) ok = false;

  const summaryJson = {
    workflow: relative(source, resolve(opts.workflow)).replace(/\\/g, "/"),
    inputs,
    ...notes,
    probe: { exit: pr.status, remote_log_lines: probeLines },
    steps: results,
    remote_log_lines: remoteLines,
    apply_seq: seq,
    apply_seq_all_remote: seq.every((e) => e.remote),
    secret_put_stdin_matches_setup_code: putEntry ? putEntry.stdin_sha256 === sha256(SIM_SECRETS.SETUP_CODE) : null,
    summary_wrangler_lines: wranglerLines,
    secret_occurrences: secretCounts,
    files_scanned_for_secrets: scanned,
    raw_listing_unchanged: rawBefore === rawAfter,
    violations,
    tree,
  };
  return { code: ok ? 0 : 1, out: summaryJson, err: null };
}

function parseCli(argv) {
  const o = { inputs: {} };
  const VAL = { "--workflow": "workflow", "--tree": "tree", "--python": "python", "--new-city": "newCity", "--clean-products": "cleanProducts", "--site-api": "siteApi", "--source": "source", "--bash": "bash" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" && i + 1 < argv.length) {
      const kv = argv[++i];
      const j = kv.indexOf("=");
      if (j <= 0) return { error: `--input 必須是 鍵=值：${kv}` };
      o.inputs[kv.slice(0, j)] = kv.slice(j + 1);
    } else if (a === "--expect-fail" && i + 1 < argv.length) o.expectFail = Number(argv[++i]);
    else if (VAL[a] && i + 1 < argv.length) o[VAL[a]] = argv[++i];
    else return { error: `未知或缺少值的參數：${a}` };
  }
  if (!o.workflow || !o.tree) return { error: "缺少 --workflow 或 --tree" };
  return o;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const o = parseCli(process.argv.slice(2));
  if (o.error) {
    process.stderr.write(`${o.error}\n用法：node tools/setup/sim_workflow.mjs --workflow <yml> --tree <暫存目錄> [--python <路徑>] [--input 鍵=值]… [--new-city <id>] [--clean-products <城市>] [--site-api <網址>] [--expect-fail <步號>]\n`);
    process.exit(2);
  }
  let r;
  try {
    r = runSim(o);
  } catch (e) {
    process.stderr.write(`${e.stack ?? e}\n`);
    process.exit(2);
  }
  if (r.err) process.stderr.write(`${r.err}\n`);
  if (r.out) process.stdout.write(JSON.stringify(r.out) + "\n");
  process.exit(r.code);
}
void basename;
