// 「建立城市」workflow 靜態檢查（第 6 階段計畫 2.9、2.10 節）。
//   node tools/setup/check_workflow.mjs <workflow.yml> [--refs <檔>]
//   exit 0 全部規則通過；exit 1 有違規（逐條印出）；exit 2 YAML 含 yaml_lite 不支援的語法、檔案讀不到或參考檔缺失
// --refs：提供允許的 uses SHA 來源（預設 .github/workflows/publish-submissions.yml），取其中全部 `uses: <動作>@<40 位十六進位>` 的 SHA。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYaml, YamlLiteError } from "./yaml_lite.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const DEFAULT_REFS = join(ROOT, ".github", "workflows", "publish-submissions.yml");

// 2.9 節的 10 個步驟名稱，順序固定
export const STEP_NAMES = ["取得程式碼", "安裝 Python", "安裝 Node", "安裝 Python 相依套件", "預檢", "城市地理資料", "景點與組站", "雲端規劃", "雲端執行", "回存城市資料"];
const USES_ACTIONS = { 1: "actions/checkout", 2: "actions/setup-python", 3: "actions/setup-node" };
const SECRET_NAMES = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "SETUP_CODE"];
const SECRET_STEPS = new Set([5, 8, 9]); // 預檢、雲端規劃、雲端執行：secret 與 SETUP_CODE 字樣只允許出現在這三步的 env
const CITY_RE_TEXT = "^[a-z][a-z0-9-]{1,30}$";
const SHA_RE = /^[0-9a-f]{40}$/;
const CLAUSE_RES = [
  /^inputs\.[A-Za-z_][A-Za-z0-9_]* (==|!=) '[^']*'$/,
  /^steps\.[A-Za-z_][A-Za-z0-9_-]*\.outputs\.[A-Za-z_][A-Za-z0-9_]* (==|!=) '[^']*'$/,
  /^inputs\.[A-Za-z_][A-Za-z0-9_]*$/,
];

export function refShas(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/uses:\s*[\w.\-/]+@([0-9a-f]{40})\b/g)) out.add(m[1]);
  return out;
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const J = (v) => JSON.stringify(v ?? null);
const sameKeys = (o, keys) => isObj(o) && JSON.stringify(Object.keys(o).sort()) === JSON.stringify([...keys].sort());

// checkWorkflow(text, { allowedShas: Set }) -> { errors: string[] }（YAML 不支援的語法丟 YamlLiteError）
export function checkWorkflow(text, { allowedShas } = {}) {
  const doc = parseYaml(text);
  const errors = [];
  const bad = (m) => errors.push(m);
  if (!isObj(doc)) return { errors: ["workflow 根節點不是對映"] };

  // ---- 觸發條件與輸入 ----
  const on = doc.on;
  const onKeys = typeof on === "string" ? [on] : isObj(on) ? Object.keys(on) : [];
  if (onKeys.length !== 1 || onKeys[0] !== "workflow_dispatch") bad(`觸發條件只允許 workflow_dispatch（目前：${onKeys.join("、") || "無"}）`);
  const inputs = isObj(on) && isObj(on.workflow_dispatch) ? on.workflow_dispatch.inputs : null;
  if (!sameKeys(inputs, ["city", "dry_run", "commit_data"])) bad("inputs 必須恰有 city、dry_run、commit_data 三個");
  else {
    if (!(inputs.city.type === "string" && inputs.city.required === true)) bad("inputs.city 必須是必填字串");
    const d = inputs.dry_run;
    if (!(d.type === "choice" && JSON.stringify(d.options) === JSON.stringify(["true", "false"]))) bad('inputs.dry_run 必須是選項 ["true","false"]');
    if (d.default !== "true") bad('inputs.dry_run 預設必須是字串 "true"');
    const c = inputs.commit_data;
    if (!(c.type === "boolean" && c.default === true)) bad("inputs.commit_data 必須是預設 true 的布林");
  }
  if (J(doc.permissions) !== J({ contents: "write" })) bad("permissions 必須恰為 contents: write");
  if (!(isObj(doc.concurrency) && doc.concurrency.group === "create-city" && doc.concurrency["cancel-in-progress"] === false)) bad("concurrency 必須是 group create-city、cancel-in-progress false");

  // ---- job 與步驟 ----
  if (!sameKeys(doc.jobs, ["create"])) {
    bad("jobs 必須只有 create");
    return { errors };
  }
  const job = doc.jobs.create;
  if (job["runs-on"] !== "ubuntu-latest") bad("runs-on 必須是 ubuntu-latest");
  if (job["timeout-minutes"] !== 60) bad("timeout-minutes 必須是 60");
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const names = steps.map((s) => (isObj(s) ? s.name : undefined));
  if (JSON.stringify(names) !== JSON.stringify(STEP_NAMES)) bad(`步驟名稱與順序必須等於 2.9 節 1 至 10：${STEP_NAMES.join("、")}（目前：${names.join("、")}）`);
  if (steps.length !== STEP_NAMES.length || steps.some((s) => !isObj(s))) return { errors };

  // 步驟以外的位置（工作流程層級、job 層級）不得出現 secret 或 SETUP_CODE 或 CLOUD_APPLY
  const outside = J({ ...doc, jobs: { create: { ...job, steps: undefined } } });
  if (/secrets\./.test(outside) || /SETUP_CODE|CLOUD_APPLY/.test(outside)) bad("secret、SETUP_CODE、CLOUD_APPLY 不得出現在步驟以外的位置（工作流程層級或 job 層級的 env 等）");

  const allSecrets = new Set();
  steps.forEach((s, i) => {
    const n = i + 1;
    const tag = `第 ${n} 步「${s.name}」`;
    const run = typeof s.run === "string" ? s.run : "";
    const env = isObj(s.env) ? s.env : {};
    const whole = J(s);

    // uses
    if (s.uses !== undefined) {
      const m = /^([\w.\-]+\/[\w.\-]+)@(.+)$/.exec(String(s.uses));
      if (!m) bad(`${tag}：uses 格式不合`);
      else {
        if (!SHA_RE.test(m[2])) bad(`${tag}：uses 必須釘 40 位十六進位 SHA（目前：${m[2]}）`);
        else if (allowedShas && !allowedShas.has(m[2])) bad(`${tag}：uses 的 SHA 不屬於 publish-submissions.yml 已用的三個`);
        if (USES_ACTIONS[n] && m[1] !== USES_ACTIONS[n]) bad(`${tag}：uses 必須是 ${USES_ACTIONS[n]}`);
      }
      if (!USES_ACTIONS[n]) bad(`${tag}：只有第 1 至 3 步可以用 uses`);
    } else if (USES_ACTIONS[n]) bad(`${tag}：必須用 uses ${USES_ACTIONS[n]}`);
    if (s.uses === undefined && typeof s.run !== "string") bad(`${tag}：缺少 run`);

    // run 內容規則
    if (run.includes("${{")) bad(`${tag}：run 內不得出現 \${{（輸入一律經 env 傳入）`);
    if (/\bwrangler\b/.test(run)) bad(`${tag}：run 不得直接出現 wrangler（只能出現在 tools/setup/cloud.mjs 內）`);
    if (/\bnpx\b/.test(run)) bad(`${tag}：run 不得出現 npx`);
    if (/\$\{?(SETUP_CODE|CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID)\b/.test(run)) bad(`${tag}：run 不得引用 secret 的環境變數（只有 cloud.mjs 內部讀取）`);
    if (run.includes("GITHUB_STEP_SUMMARY") && run.includes("SETUP_CODE")) bad(`${tag}：寫入 $GITHUB_STEP_SUMMARY 的步驟不得引用 SETUP_CODE`);

    // secret：只能出現在 5、8、9 步的 env，且名稱限三個
    for (const m of whole.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) {
      allSecrets.add(m[1]);
      if (!SECRET_NAMES.includes(m[1])) bad(`${tag}：不允許的 secret ${m[1]}（只有 ${SECRET_NAMES.join("、")}）`);
    }
    const { env: _omit, ...noEnv } = s;
    if (/secrets\./.test(J(noEnv))) bad(`${tag}：secret 只能出現在 env`);
    if (/secrets\./.test(J(env)) && !SECRET_STEPS.has(n)) bad(`${tag}：secret 只允許出現在第 5、8、9 步的 env`);
    if (/SETUP_CODE/.test(whole) && !SECRET_STEPS.has(n)) bad(`${tag}：SETUP_CODE 只允許出現在預檢與雲端步驟（第 5、8、9 步）`);

    // CLOUD_APPLY、apply 只在第 9 步
    if (n !== 9) {
      if (/CLOUD_APPLY/.test(whole)) bad(`${tag}：CLOUD_APPLY 只允許出現在第 9 步`);
      if (/--apply|\bapply\b/.test(run)) bad(`${tag}：apply 只允許出現在第 9 步`);
    }

    // if 語法
    if (s.if !== undefined) {
      const cond = String(s.if);
      if (cond.includes("${{") || cond.includes("||") || /(^|\s)!(?!=)/.test(cond)) bad(`${tag}：if 只允許 inputs.<名> == '…'、!=、steps.<id>.outputs.<名> == '…'、&& 與布林輸入名稱`);
      else if (!cond.split(" && ").every((c) => CLAUSE_RES.some((re) => re.test(c.trim())))) bad(`${tag}：if 含不允許的語法：${cond}`);
    }
  });

  const step = (n) => steps[n - 1];
  const runOf = (n) => (typeof step(n).run === "string" ? step(n).run : "");
  const envOf = (n) => (isObj(step(n).env) ? step(n).env : {});
  const ifOf = (n) => (step(n).if === undefined ? null : String(step(n).if));
  const clauses = (n) => (ifOf(n) ?? "").split(" && ").map((c) => c.trim());

  for (const n of [1, 2, 3, 4, 5, 6]) if (ifOf(n) !== null) bad(`第 ${n} 步不得有 if`);

  // 第 5 步 預檢
  const e5 = envOf(5);
  const want5 = { CITY: "${{ inputs.city }}", DRY_RUN: "${{ inputs.dry_run }}", CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}", CLOUDFLARE_ACCOUNT_ID: "${{ secrets.CLOUDFLARE_ACCOUNT_ID }}", SETUP_CODE: "${{ secrets.SETUP_CODE }}" };
  for (const [k, v] of Object.entries(want5)) if (e5[k] !== v) bad(`第 5 步 env.${k} 必須是 ${v}`);
  if (!/cloud\.mjs preflight\b/.test(runOf(5))) bad("第 5 步必須呼叫 cloud.mjs preflight");
  if (!runOf(5).includes(`re='${CITY_RE_TEXT}'`) || !runOf(5).includes('[[ "$CITY" =~ $re ]]')) bad(`第 5 步必須以 ${CITY_RE_TEXT} 驗證城市代號（re='…' 加 [[ "$CITY" =~ $re ]]）`);

  // 第 6 步 城市地理資料
  if (step(6).id !== "geo") bad("第 6 步的 id 必須是 geo");
  if (!/--pipeline-only\b/.test(runOf(6)) || !runOf(6).includes('--status-out "$GITHUB_OUTPUT"')) bad('第 6 步必須執行 setup.mjs --pipeline-only 並以 --status-out "$GITHUB_OUTPUT" 輸出 research');

  // 第 7 步 景點與組站
  if (ifOf(7) !== "steps.geo.outputs.research == 'true'") bad("第 7 步的 if 必須是 steps.geo.outputs.research == 'true'");
  if (!/setup\.mjs[^\n]*--resume\b/.test(runOf(7)) || !/build_city\.mjs/.test(runOf(7))) bad("第 7 步必須執行 setup.mjs --resume 與 build_city.mjs");

  // 第 8 步 雲端規劃（dry_run 為 true 時執行）：不得含 apply
  if (ifOf(8) !== "inputs.dry_run == 'true'") bad("第 8 步的 if 必須是 inputs.dry_run == 'true'");
  if (!/cloud\.mjs plan\b/.test(runOf(8))) bad("第 8 步必須呼叫 cloud.mjs plan");
  if (/\bapply\b|--apply|CLOUD_APPLY/.test(runOf(8) + J(envOf(8)))) bad("第 8 步（dry_run 為 true 時執行）不得含 apply、--apply 或 CLOUD_APPLY");

  // 第 9 步 雲端執行
  if (!clauses(9).includes("inputs.dry_run != 'true'")) bad("第 9 步的 if 必須含 inputs.dry_run != 'true'");
  if (!/cloud\.mjs apply --apply\b/.test(runOf(9))) bad("第 9 步必須執行 cloud.mjs apply --apply");
  if (envOf(9).CLOUD_APPLY !== "1") bad('第 9 步 env.CLOUD_APPLY 必須是 "1"');
  for (const k of SECRET_NAMES) if (envOf(9)[k] !== `\${{ secrets.${k} }}`) bad(`第 9 步 env.${k} 必須是 \${{ secrets.${k} }}`);

  // 第 10 步 回存城市資料
  if (!clauses(10).includes("inputs.dry_run != 'true'") || !clauses(10).includes("inputs.commit_data")) bad("第 10 步的 if 必須含 inputs.dry_run != 'true' 與 inputs.commit_data");

  void allSecrets;
  return { errors };
}

function main(argv) {
  const files = [];
  let refs = DEFAULT_REFS;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--refs" && i + 1 < argv.length) refs = resolve(argv[++i]);
    else if (!argv[i].startsWith("--")) files.push(argv[i]);
    else {
      process.stderr.write(`未知參數：${argv[i]}\n`);
      return 2;
    }
  }
  if (files.length !== 1) {
    process.stderr.write("用法：node tools/setup/check_workflow.mjs <workflow.yml> [--refs <檔>]\n");
    return 2;
  }
  if (!existsSync(refs)) {
    process.stderr.write(`找不到 uses SHA 的參考檔：${refs}\n`);
    return 2;
  }
  const allowed = refShas(readFileSync(refs, "utf8"));
  if (allowed.size === 0) {
    process.stderr.write(`參考檔內找不到任何 uses SHA：${refs}\n`);
    return 2;
  }
  let text;
  try {
    text = readFileSync(files[0], "utf8");
  } catch (e) {
    process.stderr.write(`讀不到 workflow：${e.message}\n`);
    return 2;
  }
  let result;
  try {
    result = checkWorkflow(text, { allowedShas: allowed });
  } catch (e) {
    if (e instanceof YamlLiteError) {
      process.stderr.write(`YAML 解析失敗：${e.message}\n`);
      return 2;
    }
    throw e;
  }
  if (result.errors.length) {
    for (const e of result.errors) process.stderr.write(`違規：${e}\n`);
    process.stderr.write(`共 ${result.errors.length} 項違規\n`);
    return 1;
  }
  process.stdout.write(`workflow 靜態檢查通過：${files[0]}（${STEP_NAMES.length} 步，uses 皆釘 SHA 且屬於 ${allowed.size} 個已用 SHA）\n`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) process.exitCode = main(process.argv.slice(2));
