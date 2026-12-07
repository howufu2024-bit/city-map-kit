// 雲端指令（第 6 階段計畫 2.5 節）：整個專案唯一會組出雲端指令的程式。預設只印出，不執行。
//   node tools/setup/cloud.mjs plan  --city cities/<id> [--site <檔>] [--write-local]   印出指令（--write-local 另寫本機檔，不呼叫任何外部指令）
//   node tools/setup/cloud.mjs plan  --kit visit-worker                                  印出串門子 Worker 包的部署指令（與 kits/visit-worker/README.md 第三節相同）
//   node tools/setup/cloud.mjs preflight --city cities/<id> [--site <檔>]                只檢查環境變數存在與格式、代號與保留名稱，不印任何值
//   CLOUD_APPLY=1 node tools/setup/cloud.mjs apply --apply --city cities/<id> [--site <檔>]   執行；本計畫只在測試以替身或 record 模式跑
// 外部指令一律經 runner.mjs（本檔不直接啟動子行程）。apply 的三項閘門：子命令 apply、命令列 --apply、環境變數 CLOUD_APPLY=1（record 模式只記錄不執行，不檢查 CLOUD_APPLY）。
// SETUP_CODE 只從環境變數讀、只經標準輸入交給 secret put；不進 argv、不進任何輸出或檔案。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRunner } from "./runner.mjs";
import { loadReserved, reservedConflict } from "./reserved.mjs";
import { ID_RE } from "./wizard.mjs";
import { buildCity, isBackupName } from "../platform/build_city.mjs";
import { buildCityJs } from "../platform/build_city_js.mjs";
import { buildCardFromParts, cardText, CARD_RELATIVE_PATH } from "../deploy/visit_card.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const WRANGLER = "wrangler@4.153.0"; // 與 .github/workflows/publish-submissions.yml 同版本
export const STATE_TOOL = "khmap-setup/1";
export const COMPAT_DATE = "2026-10-01";
const NPX_W = ["npx", WRANGLER];
const USAGE = [
  "用法：node tools/setup/cloud.mjs plan --city cities/<id> [--site <檔>] [--write-local]",
  "      node tools/setup/cloud.mjs plan --kit visit-worker",
  "      node tools/setup/cloud.mjs preflight --city cities/<id> [--site <檔>] [--dry-run] [--wrangler-login]",
  "      CLOUD_APPLY=1 node tools/setup/cloud.mjs apply --apply --city cities/<id> [--site <檔>] [--wrangler-login]",
].join("\n");
const FLAGS = new Set(["--apply", "--write-local", "--dry-run", "--wrangler-login"]);
const VALUE = new Set(["--city", "--site", "--kit"]);

// 串門子 Worker 包的指令（kits/visit-worker/README.md 第三節步驟 1 至 3；測試會與 README 的程式碼區塊逐行比對）
export const KIT_COMMANDS = ["npx wrangler d1 create khmap-visit-db", "npx wrangler d1 migrations apply khmap-visit-db --remote", "npx wrangler deploy"];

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

const abs = (root, p) => (isAbsolute(p) ? p : resolve(root, p));
// 顯示用路徑：在專案根目錄內用相對路徑（正斜線），其餘用絕對路徑
export function disp(root, p) {
  const r = relative(root, p);
  return (r && !r.startsWith("..") && !isAbsolute(r) ? r : p).replace(/\\/g, "/");
}
const originOf = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
  } catch {
    return "";
  }
};
// 自訂網域：網址的主機不以 .workers.dev 結尾才回傳主機名稱；空字串、無法解析、workers.dev 都回傳空字串（維持只用 workers.dev）
export function customHost(url) {
  try {
    const h = new URL(url).hostname;
    return h && !h.endsWith(".workers.dev") ? h : "";
  } catch {
    return "";
  }
}
const lf = (t) => t.replace(/\r\n/g, "\n");

// 讀城市設定與站台設定。站台設定選擇規則與 build_city.mjs 相同：--site，其次城市目錄的 site.config.json，其次根目錄的
export function loadInputs(root, cityArg, siteArg) {
  const cityDir = abs(root, cityArg);
  const cityPath = join(cityDir, "city.config.json");
  if (!existsSync(cityPath)) return { error: `找不到城市設定：${cityPath}` };
  let city;
  try {
    city = JSON.parse(readFileSync(cityPath, "utf8"));
  } catch (e) {
    return { error: `city.config.json 不是合法 JSON：${e.message}` };
  }
  const own = join(cityDir, "site.config.json");
  const sitePath = siteArg ? abs(root, siteArg) : existsSync(own) ? own : join(root, "site.config.json");
  let site;
  try {
    site = JSON.parse(readFileSync(sitePath, "utf8"));
  } catch (e) {
    return { error: `site.config 讀取失敗（${sitePath}）：${e.code === "ENOENT" ? "找不到檔案" : "不是合法 JSON"}` };
  }
  const id = typeof city.id === "string" && city.id ? city.id : basename(cityDir);
  return { root, cityDir, sitePath, city, site, id, hasApi: typeof site.api === "string" && site.api !== "" };
}

// 前置檢查：代號格式、保留名稱、環境變數（只檢查存在與格式，不印值）。回傳錯誤字串陣列
export function preflightErrors({ root, id, hasApi, env, strictEnv = true, wranglerLogin = false }) {
  const errs = [];
  if (!ID_RE.test(String(id))) errs.push(`城市代號 ${id} 格式不合：必須符合 ^[a-z][a-z0-9-]{1,30}$`);
  else {
    const c = reservedConflict(id, loadReserved(root));
    if (c) errs.push(c);
  }
  const code = env.SETUP_CODE;
  if (strictEnv) {
    if (!wranglerLogin && !env.CLOUDFLARE_API_TOKEN) errs.push("缺少環境變數：CLOUDFLARE_API_TOKEN");
    if (hasApi && !code) errs.push("缺少環境變數：SETUP_CODE");
  }
  if (code && code.length < 16) errs.push("SETUP_CODE 長度不足 16 字元");
  return errs;
}

// ---- 指令計畫 ----
// 回傳 [{ n, kind: "remote"|"local", argv?, stdin?, text }]。kvId、d1Id 未知時為佔位字串
export function planSteps({ root, id, hasApi, distDir, kvId = "<KV_ID>", d1Id = "<D1_ID>", siteUrl = "", apiUrl = "" }) {
  const apiHost = customHost(apiUrl);
  const siteHost = customHost(siteUrl);
  const bind = (h) => (h ? `（會綁定自訂網域 ${h}；該網域必須已在同一個 Cloudflare 帳號）` : "");
  const dist = disp(root, distDir);
  const cfg = `${dist}/worker/wrangler.toml`;
  const siteCfg = `${dist}/wrangler.site.jsonc`;
  const R = (n, rest, extra = {}) => ({ n, kind: "remote", argv: [...NPX_W, ...rest], text: [...NPX_W, ...rest].join(" "), ...extra });
  const all = [
    R(1, ["kv", "namespace", "list"]),
    R(2, ["kv", "namespace", "create", `${id}-cache`]),
    R(3, ["d1", "list", "--json"]),
    R(4, ["d1", "create", `${id}-db`]),
    { n: 5, kind: "local", text: `寫出 ${dist}/worker/（複製 worker/src 與 worker/migrations，產生 src/city.js 與 wrangler.toml；KV 與 D1 id：${kvId}、${d1Id}）` },
    R(6, ["d1", "migrations", "apply", `${id}-db`, "--remote", "--config", cfg]),
    R(7, ["secret", "put", "SETUP_CODE", "--config", cfg], { stdin: true, text: `${[...NPX_W, "secret", "put", "SETUP_CODE", "--config", cfg].join(" ")}   （值由標準輸入傳入，不在指令列）` }),
    R(8, ["deploy", "--config", cfg], { text: `${[...NPX_W, "deploy", "--config", cfg].join(" ")}${bind(apiHost)}` }),
    { n: 9, kind: "local", text: `寫出 ${dist}/deploy/（web/ 內容放根目錄、data/ 放 /data；modules 含 visit 且有 api 時另寫 .well-known/khmap-card.json）與 ${siteCfg}` },
    R(10, ["deploy", "--config", siteCfg], { text: `${[...NPX_W, "deploy", "--config", siteCfg].join(" ")}${bind(siteHost)}` }),
  ];
  return hasApi ? all : all.filter((s) => s.n >= 9);
}

function renderToml({ id, siteUrl, apiUrl, kvId, d1Id }) {
  const apiHost = customHost(apiUrl);
  const q = (s) => JSON.stringify(String(s));
  const origin = originOf(siteUrl);
  return [
    `# ${id} 的資料代理 Worker（cloud.mjs 產生，勿手改）。金鑰用 wrangler secret put 設定，不寫在這裡。`,
    `name = ${q(`${id}-api`)}`,
    `main = "src/index.js"`,
    `compatibility_date = ${q(COMPAT_DATE)}`,
    "workers_dev = true",
    ...(apiHost ? [`routes = [{ pattern = ${q(apiHost)}, custom_domain = true }]`] : []),
    "",
    "[[kv_namespaces]]",
    'binding = "CACHE"',
    `id = ${q(kvId)}`,
    "",
    "[[d1_databases]]",
    'binding = "DB"',
    `database_name = ${q(`${id}-db`)}`,
    `database_id = ${q(d1Id)}`,
    'migrations_dir = "migrations"',
    "",
    "[vars]",
    ...(origin ? [`ALLOW_ORIGIN = ${q(origin)}`, `SITE_ORIGIN = ${q(origin)}`] : ["# site.config 的 url 為空：未設 ALLOW_ORIGIN 與 SITE_ORIGIN，部署前請補上"]),
    'AUTH_PASSWORD = "1"',
    'ADMIN_PATH = "/admcenter/"',
    "",
  ].join("\n");
}

// 組站到 <distDir>/{web,data}（序 5、9 的共同前置）；回傳錯誤字串陣列
export function prepareBuild({ root, cityDir, sitePath, distDir }) {
  const r = buildCity({ cityDir, out: distDir, sitePath, root });
  return r.errors;
}

// 序 5：<distDir>/worker/。不改 repo 的 worker/src/city.js
export function writeWorkerDir({ root, cityDir, sitePath, id, siteUrl, apiUrl = "", distDir, kvId = "<KV_ID>", d1Id = "<D1_ID>" }) {
  const w = join(distDir, "worker");
  rmSync(w, { recursive: true, force: true });
  mkdirSync(w, { recursive: true });
  const filter = (src) => !isBackupName(basename(src));
  cpSync(join(root, "worker", "src"), join(w, "src"), { recursive: true, filter });
  cpSync(join(root, "worker", "migrations"), join(w, "migrations"), { recursive: true, filter });
  writeFileSync(join(w, "src", "city.js"), buildCityJs({ cityDir, sitePath }).worker);
  writeFileSync(join(w, "wrangler.toml"), renderToml({ id, siteUrl, apiUrl, kvId, d1Id }));
}

// 序 9：<distDir>/deploy/ 與 <distDir>/wrangler.site.jsonc。web/ 內容放根目錄，data/ 放 /data（../data/ 由瀏覽器解析為 /data/）
export function writeDeployDir({ id, distDir, siteUrl = "" }) {
  const siteHost = customHost(siteUrl);
  const d = join(distDir, "deploy");
  rmSync(d, { recursive: true, force: true });
  mkdirSync(d, { recursive: true });
  cpSync(join(distDir, "web"), d, { recursive: true });
  cpSync(join(distDir, "data"), join(d, "data"), { recursive: true });
  const jsonc = [
    `// ${id} 網站：以 Workers 靜態資產部署（cloud.mjs 產生，勿手改）`,
    "{",
    `  "name": ${JSON.stringify(`${id}-map`)},`,
    `  "compatibility_date": ${JSON.stringify(COMPAT_DATE)},`,
    '  "assets": { "directory": "./deploy" },',
    siteHost ? '  "workers_dev": true,' : '  "workers_dev": true',
    ...(siteHost ? [`  "routes": [{ "pattern": ${JSON.stringify(siteHost)}, "custom_domain": true }]`] : []),
    "}",
    "",
  ].join("\n");
  writeFileSync(join(distDir, "wrangler.site.jsonc"), jsonc);
}

// 序 9：modules 含 visit 且 api 有值時，寫 <distDir>/deploy/.well-known/khmap-card.json（規則與正式站同一份 buildCardFromParts）。
// 回傳寫出的檔，不需要名片時回傳 null；規則不符（例如 url 為空）丟 Error
export function writeDeployCard({ cityDir, city, site, distDir }) {
  if (!Array.isArray(site.modules) || !site.modules.includes("visit")) return null;
  if (typeof site.api !== "string" || site.api === "") return null;
  const origin = originOf(site.url);
  if (!origin) throw new Error("名片：site.config.json 的 url 不是有效網址，無法寫 site_url");
  const manifest = JSON.parse(readFileSync(join(distDir, "web", "manifest.webmanifest"), "utf8"));
  const seed = JSON.parse(readFileSync(join(cityDir, city.data_dir ?? "data", "poi", "seed.json"), "utf8"));
  const card = buildCardFromParts({ site, manifest, seed }, origin);
  const dir = join(distDir, "deploy", ".well-known");
  mkdirSync(dir, { recursive: true });
  const file = join(distDir, "deploy", CARD_RELATIVE_PATH);
  writeFileSync(file, cardText(card));
  return file;
}

// ---- 輸出解析 ----
export function parseKvList(stdout) {
  const j = JSON.parse(stdout);
  if (!Array.isArray(j)) throw new Error("輸出不是陣列");
  return j.map((x) => ({ name: x.title ?? x.name, id: x.id }));
}
export function parseD1List(stdout) {
  const j = JSON.parse(stdout);
  if (!Array.isArray(j)) throw new Error("輸出不是陣列");
  return j.map((x) => ({ name: x.name, id: x.uuid ?? x.id ?? x.database_id }));
}
export function parseKvCreate(stdout) {
  const m = /"?\bid"?\s*[:=]\s*"([0-9a-fA-F]{32})"/.exec(stdout);
  return m ? m[1] : null;
}
export function parseD1Create(stdout) {
  const m = /"?database_id"?\s*[:=]\s*"([0-9a-fA-F-]{36})"/.exec(stdout);
  return m ? m[1] : null;
}

// record 模式的假輸出（永不 spawn；讓序 1 至 4 的解析可以接續）
export function recordFake(argv) {
  const j = argv.join(" ");
  if (/\bkv namespace list\b/.test(j)) return "[]";
  if (/\bkv namespace create\b/.test(j)) return '{ "binding": "CACHE", "id": "00000000000000000000000000000001" }';
  if (/\bd1 list\b/.test(j)) return "[]";
  if (/\bd1 create\b/.test(j)) return '{ "d1_databases": [ { "binding": "DB", "database_id": "00000000-0000-4000-8000-000000000002" } ] }';
  return "";
}

// ---- 資源沿用標記 cities/<id>/cloud-state.json ----
export function readState(cityDir) {
  const p = join(cityDir, "cloud-state.json");
  if (!existsSync(p)) return null;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    return j && j.tool === STATE_TOOL ? j : null;
  } catch {
    return null;
  }
}
const stateText = (state) => JSON.stringify(state, null, 2) + "\n";

class Stop extends Error {}

// ---- 子命令 ----
function cmdPlan({ inputs, flags, distDir, write, err }) {
  const { root, id, hasApi } = inputs;
  const steps = planSteps({ root, id, hasApi, distDir, siteUrl: inputs.site.url, apiUrl: inputs.site.api });
  write(`城市 ${id} 的雲端指令計畫（只印出，不執行；${hasApi ? "含資料代理 Worker" : "site.config 的 api 為空，純靜態站只有序 9、10"}）：\n`);
  const local = flags.has("--write-local");
  if (local) {
    const errors = prepareBuild({ root, cityDir: inputs.cityDir, sitePath: inputs.sitePath, distDir });
    if (errors.length) {
      for (const e of errors) err(`${e}\n`);
      return 1;
    }
    if (hasApi) writeWorkerDir({ root, cityDir: inputs.cityDir, sitePath: inputs.sitePath, id, siteUrl: inputs.site.url, apiUrl: inputs.site.api, distDir });
    writeDeployDir({ id, distDir, siteUrl: inputs.site.url });
    try {
      writeDeployCard({ cityDir: inputs.cityDir, city: inputs.city, site: inputs.site, distDir });
    } catch (e) {
      err(`${e.message}\n`);
      return 1;
    }
  }
  for (const s of steps) write(`${s.n}. ${s.text}  ${local && s.kind === "local" ? "（本機檔已寫出，未呼叫外部指令）" : "（未執行）"}\n`);
  write(`註：<KV_ID>、<D1_ID> 為佔位，實際值於 apply 時由序 1 至 4 取得；apply 需要 --apply 與環境變數 CLOUD_APPLY=1。\n`);
  write(`註：沒有 CLOUDFLARE_API_TOKEN 而用 wrangler login 時，apply 與 preflight 加 --wrangler-login；apply 會在序 1 之前先執行 ${NPX_W.join(" ")} whoami（唯讀，結束碼非 0 即停止）。\n`);
  return 0;
}

function cmdPlanKit({ write, err }) {
  err("串門子 Worker 包：以下指令都在 kits/visit-worker/ 目錄執行（只印出，不執行；須先填好 wrangler.toml，見 kits/visit-worker/README.md 第三節）。\n");
  for (const c of KIT_COMMANDS) write(`${c}\n`);
  return 0;
}

// dryRun（--dry-run，workflow 的 dry_run 為 true 時使用）：只檢查代號與保留名稱，以及 SETUP_CODE 若有設定則長度須足夠；不要求 token 與 SETUP_CODE 必須存在
function cmdPreflight({ inputs, env, dryRun = false, wranglerLogin = false, write, err }) {
  const errs = preflightErrors({ root: inputs.root, id: inputs.id, hasApi: inputs.hasApi, env, strictEnv: !dryRun, wranglerLogin });
  if (errs.length) {
    for (const e of errs) err(`${e}\n`);
    return 1;
  }
  write(`preflight 通過：城市代號 ${inputs.id}（不印出任何環境變數的值）\n`);
  return 0;
}

function cmdApply({ inputs, runner, mode, env, distDir, wranglerLogin = false, write, err }) {
  const { root, id, hasApi, cityDir } = inputs;
  const errs = preflightErrors({ root, id, hasApi, env, strictEnv: mode !== "record", wranglerLogin });
  if (errs.length) {
    for (const e of errs) err(`${e}\n`);
    return 1;
  }
  const secret = String(env.SETUP_CODE ?? "");
  const redact = (t) => (secret ? String(t).split(secret).join("<已遮蔽>") : String(t));
  const steps = planSteps({ root, id, hasApi, distDir, siteUrl: inputs.site.url, apiUrl: inputs.site.api });
  const cwd = root;
  const record = mode === "record";
  let state = readState(cityDir) ?? { tool: STATE_TOOL };
  const persist = () => {
    if (record) write(`（record 模式不寫 cloud-state.json，將寫入的內容）\n${stateText(state)}`);
    else writeFileSync(join(cityDir, "cloud-state.json"), stateText(state));
  };
  const call = (s, extra = {}) => {
    let r;
    try {
      r = runner.run(s.argv, { remote: true, cwd, ...extra });
    } catch (e) {
      throw new Stop(`步驟 ${s.n} 被拒：${redact(e.message)}`);
    }
    if (r.status !== 0) throw new Stop(`步驟 ${s.n} 失敗（exit ${r.status}）：${redact(String(r.stderr).slice(0, 300))}`);
    write(`步驟 ${s.n}：${s.argv.join(" ")}${s.stdin ? "（值由標準輸入傳入）" : ""}  完成\n`);
    return r;
  };
  const parse = (n, fn, text) => {
    try {
      return fn(text);
    } catch (e) {
      throw new Stop(`步驟 ${n} 的輸出無法解析：${e.message}`);
    }
  };
  const byN = Object.fromEntries(steps.map((s) => [s.n, s]));
  const conflict = (name) => new Stop(`已有同名資源 ${name} 且不是本工具為此城市建立，停止`);

  try {
    if (wranglerLogin) {
      // 以 wrangler login（OAuth）取代 token：第一步先確認已登入（唯讀）
      const who = [...NPX_W, "whoami"];
      let r;
      try {
        r = runner.run(who, { remote: true, cwd });
      } catch (e) {
        throw new Stop(`步驟 0 被拒：${redact(e.message)}`);
      }
      if (r.status !== 0) throw new Stop(`步驟 0 失敗（exit ${r.status}）：wrangler 尚未登入，請先執行 ${NPX_W.join(" ")} login，再重跑 apply`);
      write(`步驟 0：${who.join(" ")}  完成（已登入）\n`);
    }
    const be = prepareBuild({ root, cityDir, sitePath: inputs.sitePath, distDir });
    if (be.length) throw new Stop(be.join("\n"));
    let kvId = "<KV_ID>", d1Id = "<D1_ID>";
    if (hasApi) {
      // 序 1、2：KV
      const kvName = `${id}-cache`;
      const hit = parse(1, parseKvList, call(byN[1]).stdout).find((x) => x.name === kvName);
      if (hit) {
        if (state.kv?.name === kvName && state.kv.id === hit.id) kvId = hit.id;
        else throw conflict(kvName);
        write(`步驟 2：沿用既有 ${kvName}（cloud-state.json 記錄相同）\n`);
      } else {
        const created = parse(2, (t) => {
          const v = parseKvCreate(t);
          if (!v) throw new Error("找不到 id");
          return v;
        }, call(byN[2]).stdout);
        kvId = created;
        state = { ...state, kv: { name: kvName, id: kvId } };
        persist();
      }
      // 序 3、4：D1
      const dbName = `${id}-db`;
      const dhit = parse(3, parseD1List, call(byN[3]).stdout).find((x) => x.name === dbName);
      if (dhit) {
        if (state.d1?.name === dbName && state.d1.id === dhit.id) d1Id = dhit.id;
        else throw conflict(dbName);
        write(`步驟 4：沿用既有 ${dbName}（cloud-state.json 記錄相同）\n`);
      } else {
        d1Id = parse(4, (t) => {
          const v = parseD1Create(t);
          if (!v) throw new Error("找不到 database_id");
          return v;
        }, call(byN[4]).stdout);
        state = { ...state, d1: { name: dbName, id: d1Id } };
        persist();
      }
      // 序 5：本機檔
      writeWorkerDir({ root, cityDir, sitePath: inputs.sitePath, id, siteUrl: inputs.site.url, apiUrl: inputs.site.api, distDir, kvId, d1Id });
      write(`步驟 5：已寫出 ${disp(root, join(distDir, "worker"))}/${record ? "（record 模式：id 為假值，僅供檢視）" : ""}\n`);
      call(byN[6]);
      call(byN[7], { stdin: secret });
      call(byN[8]);
    }
    writeDeployDir({ id, distDir, siteUrl: inputs.site.url });
    try {
      const card = writeDeployCard({ cityDir, city: inputs.city, site: inputs.site, distDir });
      if (card) write(`步驟 9：已寫出串門子名片 ${disp(root, card)}\n`);
    } catch (e) {
      throw new Stop(e.message);
    }
    write(`步驟 9：已寫出 ${disp(root, join(distDir, "deploy"))}/ 與 ${disp(root, join(distDir, "wrangler.site.jsonc"))}\n`);
    call(byN[10]);
  } catch (e) {
    if (e instanceof Stop) {
      err(`${e.message}\n`);
      return 1;
    }
    throw e;
  }
  if (hasApi && secret) {
    write("SETUP_CODE：已設定（值不顯示）\n");
    write(`設定碼用過即關：/auth/setup 成功後可刪除 secret（只印不執行）：${[...NPX_W, "secret", "delete", "SETUP_CODE", "--config", `${disp(root, distDir)}/worker/wrangler.toml`].join(" ")}\n`);
  }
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
  if (args.error || !["plan", "preflight", "apply"].includes(args.sub)) {
    err(`${args.error ?? "缺少或未知的子命令"}\n${USAGE}\n`);
    return 2;
  }
  const { sub, flags, values } = args;
  if (values["--kit"] !== undefined) {
    if (sub !== "plan" || values["--kit"] !== "visit-worker" || values["--city"] !== undefined) {
      err(`--kit 只能搭配 plan，且只支援 visit-worker\n${USAGE}\n`);
      return 2;
    }
    return cmdPlanKit({ write, err });
  }
  if (!values["--city"]) {
    err(`缺少 --city\n${USAGE}\n`);
    return 2;
  }
  if (flags.has("--dry-run") && sub !== "preflight") {
    err(`--dry-run 只能搭配 preflight
${USAGE}
`);
    return 2;
  }
  if (flags.has("--wrangler-login") && sub !== "preflight" && sub !== "apply") {
    err(`--wrangler-login 只能搭配 preflight 或 apply\n${USAGE}\n`);
    return 2;
  }
  if (sub !== "plan" && flags.has("--write-local")) {
    err(`--write-local 只能搭配 plan\n${USAGE}\n`);
    return 2;
  }
  const inputs = loadInputs(root, values["--city"], values["--site"]);
  if (inputs.error) {
    // preflight 找不到城市目錄時，仍先以目錄名稱檢查代號格式與保留名稱，讓錯誤訊息指出真正原因
    if (sub === "preflight") for (const e of preflightErrors({ root, id: basename(abs(root, values["--city"])), hasApi: false, env: {}, strictEnv: false })) err(`${e}
`);
    err(`${inputs.error}\n`);
    return 1;
  }
  const distDir = join(ctx.distRoot ?? join(root, "dist-city"), inputs.id);
  if (sub === "plan") return cmdPlan({ inputs, flags, distDir, write, err });
  if (sub === "preflight") return cmdPreflight({ inputs, env, dryRun: flags.has("--dry-run"), wranglerLogin: flags.has("--wrangler-login"), write, err });

  // apply：三項閘門
  if (!flags.has("--apply")) {
    err("apply 需要命令列參數 --apply（預設只用 plan 印出指令）\n");
    return 1;
  }
  const runner = ctx.runner ?? createRunner({ mode: "real", caller: "cloud.mjs apply", apply: true, env, fakeOutput: recordFake });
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
