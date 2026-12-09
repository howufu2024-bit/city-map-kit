// 管理員救援（唯一管理員遺失或被盜時，給只用帳號密碼登入的站長）。預設只印出，不執行。
//   node tools/setup/recover-admin.mjs plan  --city cities/<id> [--site <檔>]                       印出將執行的指令（未執行）
//   CLOUD_APPLY=1 SETUP_CODE=<新設定碼> node tools/setup/recover-admin.mjs apply --apply --city cities/<id> [--site <檔>] [--wrangler-login]
// 外部指令一律經 runner.mjs（本檔不直接啟動子行程）。apply 的三項閘門：子命令 apply、命令列 --apply、環境變數 CLOUD_APPLY=1（record 模式只記錄不執行）。
// 新的 SETUP_CODE 只從環境變數讀（至少 16 字元）、只經標準輸入交給 secret put；不進 argv、不進任何輸出或檔案。
// 設定檔沿用 cloud.mjs 的產物：dist-city/<id>/worker/wrangler.toml（先跑 cloud.mjs plan --write-local）。
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRunner } from "./runner.mjs";
import { loadReserved, reservedConflict } from "./reserved.mjs";
import { ID_RE } from "./wizard.mjs";
import { disp, loadInputs, WRANGLER } from "./cloud.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const NPX_W = ["npx", WRANGLER];
const USAGE = [
  "用法：node tools/setup/recover-admin.mjs plan --city cities/<id> [--site <檔>]",
  "      CLOUD_APPLY=1 SETUP_CODE=<新設定碼> node tools/setup/recover-admin.mjs apply --apply --city cities/<id> [--site <檔>] [--wrangler-login]",
].join("\n");
const FLAGS = new Set(["--apply", "--wrangler-login"]);
const VALUE = new Set(["--city", "--site"]);

// SQL 只作用於 role 為 admin 且未刪除的使用者；先刪 sessions（子查詢仍看得到管理員），再降級，最後重開首次設定
export const SELECT_ADMINS = "SELECT id, provider, provider_sub, display_name FROM users WHERE role = 'admin' AND deleted_at IS NULL";
export const RESET_SQL = [
  "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role = 'admin' AND deleted_at IS NULL);",
  "UPDATE users SET role = 'member' WHERE role = 'admin' AND deleted_at IS NULL;",
  "UPDATE auth_settings SET setup_done = 0, updated_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE id = 1;",
].join(" ");

export function parseArgs(argv) {
  const o = { sub: null, flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (i === 0 && !a.startsWith("--")) o.sub = a;
    else if (FLAGS.has(a)) o.flags.add(a);
    else if (VALUE.has(a) && i + 1 < argv.length) o.values[a] = argv[++i];
    else return { error: `未知或缺少值的參數：${a}` };
  }
  return o;
}

export const configPath = (root, distDir) => `${disp(root, distDir)}/worker/wrangler.toml`;

// 回傳 [{ n, argv, stdin?, text }]（步驟 1 至 3；步驟 0 whoami 與步驟 4 的說明在 apply 處理）
export function planSteps({ id, cfg }) {
  const R = (n, rest, extra = {}) => ({ n, argv: [...NPX_W, ...rest], text: [...NPX_W, ...rest].join(" "), ...extra });
  return [
    R(1, ["d1", "execute", `${id}-db`, "--remote", "--config", cfg, "--json", "--command", SELECT_ADMINS]),
    R(2, ["d1", "execute", `${id}-db`, "--remote", "--config", cfg, "--command", RESET_SQL]),
    R(3, ["secret", "put", "SETUP_CODE", "--config", cfg], { stdin: true, text: `${[...NPX_W, "secret", "put", "SETUP_CODE", "--config", cfg].join(" ")}   （值由標準輸入傳入，不在指令列）` }),
  ];
}

export function nextSteps({ id, cfg, siteUrl }) {
  const base = String(siteUrl ?? "").replace(/[/]+$/, "") || "<站台網址>";
  return [
    `1. 開啟 ${base}/admcenter/，畫面會顯示「建立管理員帳號」；輸入新的設定碼與要用的帳號密碼。`,
    "2. 建立後到後台「帳號管理」停用舊的管理員帳號（舊帳號已被降為一般成員，登入狀態已清除）。",
    `3. 刪除設定碼 secret（只印不執行）：${[...NPX_W, "secret", "delete", "SETUP_CODE", "--config", cfg].join(" ")}`,
  ];
}

// 只取 display_name 與 provider，不顯示 provider_sub
export function parseAdmins(stdout) {
  const j = JSON.parse(stdout);
  const blocks = Array.isArray(j) ? j : [j];
  const rows = blocks.flatMap((b) => (Array.isArray(b?.results) ? b.results : []));
  return rows.map((r) => ({ display_name: String(r.display_name ?? ""), provider: String(r.provider ?? "") }));
}

// record 模式的假輸出（永不 spawn）
export function recordFake(argv) {
  if (argv.includes("--json")) return JSON.stringify([{ results: [{ id: "u-0001", provider: "password", provider_sub: "sample-sub", display_name: "範例管理員" }], success: true }]);
  return "";
}

class Stop extends Error {}

export function preflightErrors({ root, id, env, strictEnv = true }) {
  const errs = [];
  if (!ID_RE.test(String(id))) errs.push(`城市代號 ${id} 格式不合：必須符合 ^[a-z][a-z0-9-]{1,30}$`);
  else {
    const c = reservedConflict(id, loadReserved(root));
    if (c) errs.push(c);
  }
  const code = env.SETUP_CODE;
  if (strictEnv && !code) errs.push("缺少環境變數：SETUP_CODE（新的設定碼，至少 16 字元）");
  if (code && code.length < 16) errs.push("SETUP_CODE 長度不足 16 字元");
  return errs;
}

function cmdPlan({ inputs, distDir, write }) {
  const cfg = configPath(inputs.root, distDir);
  write(`城市 ${inputs.id} 的管理員救援指令計畫（只印出，不執行）：\n`);
  write(`0. ${[...NPX_W, "whoami"].join(" ")}   （只在 apply 加 --wrangler-login 時執行）  （未執行）\n`);
  for (const s of planSteps({ id: inputs.id, cfg })) write(`${s.n}. ${s.text}  （未執行）\n`);
  write("4. 下一步（印出說明，不執行）：\n");
  for (const l of nextSteps({ id: inputs.id, cfg, siteUrl: inputs.site.url })) write(`   ${l}\n`);
  if (!existsSync(join(distDir, "worker", "wrangler.toml"))) write(`註：找不到 ${cfg}；apply 前請先執行 node tools/setup/cloud.mjs plan --city ${disp(inputs.root, inputs.cityDir)} --write-local\n`);
  write("註：apply 需要 --apply、環境變數 CLOUD_APPLY=1 與新的 SETUP_CODE（至少 16 字元，只從環境變數讀）。\n");
  return 0;
}

function cmdApply({ inputs, runner, mode, env, distDir, wranglerLogin, write, err }) {
  const { root, id } = inputs;
  const errs = preflightErrors({ root, id, env, strictEnv: mode !== "record" });
  if (errs.length) {
    for (const e of errs) err(`${e}\n`);
    return 1;
  }
  if (!inputs.hasApi) {
    err("site.config 的 api 為空：沒有資料代理 Worker，無管理員可救援\n");
    return 1;
  }
  const cfg = configPath(root, distDir);
  if (!existsSync(join(distDir, "worker", "wrangler.toml"))) {
    err(`找不到 ${cfg}；請先執行 node tools/setup/cloud.mjs plan --city ${disp(root, inputs.cityDir)} --write-local\n`);
    return 1;
  }
  const secret = String(env.SETUP_CODE ?? "");
  const redact = (t) => (secret ? String(t).split(secret).join("<已遮蔽>") : String(t));
  const record = mode === "record";
  const call = (n, argv, extra = {}) => {
    let r;
    try {
      r = runner.run(argv, { remote: true, cwd: root, ...extra });
    } catch (e) {
      throw new Stop(`步驟 ${n} 被拒：${redact(e.message)}`);
    }
    if (r.status !== 0) throw new Stop(`步驟 ${n} 失敗（exit ${r.status}）：${redact(String(r.stderr).slice(0, 300))}`);
    return r;
  };
  const steps = planSteps({ id, cfg });
  try {
    if (wranglerLogin) {
      const r = (() => {
        try {
          return runner.run([...NPX_W, "whoami"], { remote: true, cwd: root });
        } catch (e) {
          throw new Stop(`步驟 0 被拒：${redact(e.message)}`);
        }
      })();
      if (r.status !== 0) throw new Stop(`步驟 0 失敗（exit ${r.status}）：wrangler 尚未登入，請先執行 ${NPX_W.join(" ")} login，再重跑 apply`);
      write("步驟 0：whoami  完成（已登入）\n");
    }
    const listed = call(1, steps[0].argv);
    let admins;
    try {
      admins = parseAdmins(listed.stdout);
    } catch (e) {
      throw new Stop(`步驟 1 的輸出無法解析：${e.message}`);
    }
    write(`步驟 1：目前的管理員 ${admins.length} 位${admins.length ? "（只列顯示名稱與登入方式）" : ""}\n`);
    for (const a of admins) write(`  - ${a.display_name}（${a.provider}）\n`);
    call(2, steps[1].argv);
    write("步驟 2：已清除這些管理員的登入狀態、降為一般成員，並重開首次設定  完成\n");
    call(3, steps[2].argv, { stdin: secret });
    write("步驟 3：SETUP_CODE 已設定（值不顯示；值由標準輸入傳入）  完成\n");
  } catch (e) {
    if (e instanceof Stop) {
      err(`${e.message}\n`);
      return 1;
    }
    throw e;
  }
  write("步驟 4：下一步\n");
  for (const l of nextSteps({ id, cfg, siteUrl: inputs.site.url })) write(`  ${l}\n`);
  write(`apply 完成：城市 ${id}${record ? "（record 模式：未執行任何遠端指令）" : ""}\n`);
  return 0;
}

// main(argv, { root, runner, env, write, err, distRoot }) -> exit code
export async function main(argv, ctx = {}) {
  const root = ctx.root ?? ROOT;
  const env = ctx.env ?? process.env;
  const write = ctx.write ?? ((s) => process.stdout.write(s));
  const err = ctx.err ?? ((s) => process.stderr.write(s));
  const args = parseArgs(argv);
  if (args.error || !["plan", "apply"].includes(args.sub)) {
    err(`${args.error ?? "缺少或未知的子命令"}\n${USAGE}\n`);
    return 2;
  }
  const { sub, flags, values } = args;
  if (!values["--city"]) {
    err(`缺少 --city\n${USAGE}\n`);
    return 2;
  }
  if (sub === "plan" && (flags.has("--apply") || flags.has("--wrangler-login"))) {
    err(`--apply、--wrangler-login 只能搭配 apply\n${USAGE}\n`);
    return 2;
  }
  const inputs = loadInputs(root, values["--city"], values["--site"]);
  if (inputs.error) {
    for (const e of preflightErrors({ root, id: basename(resolve(root, values["--city"])), env: {}, strictEnv: false })) err(`${e}\n`);
    err(`${inputs.error}\n`);
    return 1;
  }
  const idErrs = preflightErrors({ root, id: inputs.id, env: {}, strictEnv: false });
  if (idErrs.length) {
    for (const e of idErrs) err(`${e}\n`);
    return 1;
  }
  const distDir = join(ctx.distRoot ?? join(root, "dist-city"), inputs.id);
  if (sub === "plan") return cmdPlan({ inputs, distDir, write });

  if (!flags.has("--apply")) {
    err("apply 需要命令列參數 --apply（預設只用 plan 印出指令）\n");
    return 1;
  }
  const runner = ctx.runner ?? createRunner({ mode: "real", caller: "recover-admin.mjs apply", apply: true, env, fakeOutput: recordFake });
  const mode = runner.mode === "record" ? "record" : "real";
  if (mode !== "record" && env.CLOUD_APPLY !== "1") {
    err("apply 需要環境變數 CLOUD_APPLY=1\n");
    return 1;
  }
  return cmdApply({ inputs, runner, mode, env, distDir, wranglerLogin: flags.has("--wrangler-login"), write, err });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
    process.stderr.write(`${e.stack ?? e}\n`);
    process.exit(1);
  });
}
