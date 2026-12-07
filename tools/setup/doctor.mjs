// 架設後檢查（第 6 階段計畫 2.6 節）：npm run doctor -- [--city cities/<id>] [--site <檔>] [--<雲端設定檔參數> <檔>] [--dev-vars <檔>] [--env-names A,B] [--json]
// （雲端設定檔的參數名稱見 templates/city-kit/doctor-inputs.json）
// 只讀檔、不啟動任何子行程；只輸出鍵名與狀態，絕不輸出任何值（金鑰、名單、網址都不印）。
// 判定邏輯全部在 worker/src/setup-status.js（與 Worker 端點共用）；本檔只負責「某個鍵是否存在」的來源：
//   雲端設定檔的 [vars] 鍵名與 kv、d1、services 綁定名稱、.dev.vars 的鍵名、--env-names、執行環境的同名環境變數。
// 設定檔路徑與參數名稱放在 templates/city-kit/doctor-inputs.json。
// 結束碼：0 正常（含模組缺鍵）；1 設定檔不合格（站台或城市設定不是合法 JSON、明確指定的檔不存在、設定檔語法錯誤）；2 用法錯誤。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MODULES, checklist, featureStatus, moduleStatus } from "../../worker/src/setup-status.js";
import { parseToml } from "./toml_lite.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const PLACEHOLDER = "【待填：";
const BINDING_TABLES = ["kv_namespaces", "d1_databases", "services", "r2_buckets", "queues"];

function loadInputs(root) {
  return JSON.parse(readFileSync(join(root, "templates", "city-kit", "doctor-inputs.json"), "utf8"));
}

// 解析 .dev.vars：KEY=VALUE（允許 export 前綴、註解、引號）；回傳 Map(鍵 → 值)。值只供旗標判定，不輸出
export function parseDevVars(text) {
  const out = new Map();
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) v = v.slice(1, -1);
    out.set(m[1], v);
  }
  return out;
}

// 從 toml 解析結果取出：[vars] 的鍵值、各綁定表的 binding 名稱
export function tomlKeys(parsed) {
  const vars = new Map(Object.entries(parsed.sections.vars ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : String(typeof v === "object" ? "" : v)]));
  const bindings = new Set();
  for (const t of BINDING_TABLES) for (const item of parsed.arrays[t] ?? []) if (typeof item.binding === "string") bindings.add(item.binding);
  return { vars, bindings };
}

// 依 city.data_dir 找法律條款檔，回傳 { dir, files, pending }（pending 為含佔位符的檔數；目錄不存在時 pending 為 null）
export function legalStatus(cityDir, city) {
  const dataDir = resolve(cityDir, city?.data_dir ?? "data");
  const dir = join(dataDir, "legal");
  if (!existsSync(dir)) return { dir, files: [], pending: null };
  const files = readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".md")).sort();
  const pendingFiles = files.filter((f) => readFileSync(join(dir, f), "utf8").includes(PLACEHOLDER));
  return { dir, files, pendingFiles, pending: pendingFiles.length };
}

const readJsonFile = (p, what, errors) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    errors.push(`${what}不是合法 JSON 或無法讀取：${p}（${e.message}）`);
    return null;
  }
};

// 蒐集鍵存在來源。回傳 { has, val, errors, notes }
export function collectKeys({ root, flags, inputs, env }) {
  const errors = [];
  const notes = [];
  const names = new Map(); // 鍵 → 值（值只供旗標判定，不輸出）
  const bindings = new Set();
  const pathOf = (p) => (isAbsolute(p) ? p : resolve(root, p));
  for (const [kind, spec] of Object.entries(inputs)) {
    if (kind === "note" || !spec?.flag) continue;
    const explicit = flags[spec.flag];
    const p = pathOf(explicit ?? spec.default);
    if (!existsSync(p)) {
      if (explicit !== undefined && spec.required_when_explicit) errors.push(`指定的檔不存在：${explicit}`);
      else notes.push(`未找到 ${spec.default}，略過這個來源`);
      continue;
    }
    const text = readFileSync(p, "utf8");
    if (kind === "dev_vars") {
      for (const [k, v] of parseDevVars(text)) names.set(k, v);
    } else {
      const parsed = parseToml(text);
      for (const e of parsed.errors) errors.push(`${explicit ?? spec.default}：${e}`);
      const t = tomlKeys(parsed);
      for (const [k, v] of t.vars) names.set(k, v);
      for (const b of t.bindings) bindings.add(b);
    }
  }
  for (const n of String(flags["--env-names"] ?? "").split(",").map((s) => s.trim()).filter(Boolean)) if (!names.has(n)) names.set(n, "");
  const has = (n) => names.has(n) || bindings.has(n) || (typeof env[n] === "string" && env[n] !== "");
  const val = (n) => (names.has(n) && names.get(n) !== "" ? names.get(n) : typeof env[n] === "string" ? env[n] : undefined);
  return { has, val, errors, notes };
}

const STATE_LABEL = { on: "啟用", off: "未啟用", missing: "缺鍵", done: "完成", todo: "待辦", na: "不適用", unknown: "未知" };

// run(argv, { root, env }) → { code, out, err }
export function runDoctor(argv, { root = ROOT, env = process.env } = {}) {
  const inputs = loadInputs(root);
  const valueFlags = new Set(["--city", "--site", "--env-names", ...Object.values(inputs).map((s) => s?.flag).filter(Boolean)]);
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") flags[a] = true;
    else if (valueFlags.has(a)) {
      if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) return { code: 2, out: "", err: `${a} 需要一個值\n` };
      flags[a] = argv[++i];
    } else return { code: 2, out: "", err: `未知的參數：${a}
用法：npm run doctor -- [--city cities/<id>] [--site <檔>] ${Object.values(inputs).map((s) => (s?.flag ? `[${s.flag} <檔>]` : "")).filter(Boolean).join(" ")} [--env-names A,B] [--json]
` };
  }
  const errors = [];
  const abs = (p) => (isAbsolute(p) ? p : resolve(root, p));

  // 站台設定：--site，否則 --city 目錄內的 site.config.json，否則根目錄的 site.config.json
  let sitePath = flags["--site"] ? abs(flags["--site"]) : null;
  if (!sitePath && flags["--city"] && existsSync(join(abs(flags["--city"]), "site.config.json"))) sitePath = join(abs(flags["--city"]), "site.config.json");
  sitePath ??= join(root, "site.config.json");
  if (!existsSync(sitePath)) errors.push(`站台設定不存在：${sitePath}`);
  const site = existsSync(sitePath) ? readJsonFile(sitePath, "站台設定", errors) : null;

  // 城市設定：--city，否則 cities/<site.id>
  let cityDir = flags["--city"] ? abs(flags["--city"]) : site?.id ? join(root, "cities", site.id) : null;
  let city = {};
  const cityNotes = [];
  if (cityDir && existsSync(join(cityDir, "city.config.json"))) city = readJsonFile(join(cityDir, "city.config.json"), "城市設定", errors) ?? {};
  else if (flags["--city"]) errors.push(`城市設定不存在：${join(cityDir, "city.config.json")}`);
  else cityNotes.push("沒有城市設定，功能旗標一律視為關閉");

  const keys = collectKeys({ root, flags, inputs, env });
  errors.push(...keys.errors);
  if (errors.length) return { code: 1, out: "", err: errors.map((e) => `Status: 設定檔不合格\nRoot Cause: ${e}\nSuggested Fix: 修正或補上該檔後重跑 npm run doctor\n`).join("") };

  const ctx = { site: site ?? {}, city, has: keys.has, val: keys.val };
  const modules = moduleStatus(ctx);
  const features = featureStatus(city);
  const legal = cityDir ? legalStatus(cityDir, city) : { files: [], pending: null };
  // 不輸出路徑中的值以外的任何設定值；legal 只輸出檔名與數量
  const facts = { hasAdmin: undefined, adminIds: keys.has("ADMIN_IDS") ? true : undefined, legalPending: legal.pending };
  const list = checklist({ site: ctx.site, city, facts, acks: {}, mods: modules });
  const report = {
    site_id: site?.id ?? null,
    modules,
    features,
    legal: { files: legal.files, pending: legal.pending, pending_files: legal.pendingFiles ?? [] },
    checklist: list,
    notes: [...keys.notes, ...cityNotes],
  };
  if (flags["--json"]) return { code: 0, out: JSON.stringify(report, null, 2) + "\n", err: "" };

  const lines = [`站台：${report.site_id ?? "(未知)"}`, "", "模組狀態："];
  for (const m of modules) lines.push(`  [${STATE_LABEL[m.state]}] ${m.id}　${m.title}${m.missing.length ? `　缺：${m.missing.join("、")}（${m.guide}）` : ""}`);
  if (features.length) lines.push("", "城市功能：" + features.map((f) => `${f.title}=${f.state === "on" ? "開" : "關"}`).join("、"));
  lines.push("", `法律條款：${legal.pending === null ? "找不到 legal 資料夾" : legal.pending === 0 ? `${legal.files.length} 份，無待填佔位符` : `${legal.pending} 份仍含「待填」佔位符（${legal.pendingFiles.join("、")}）`}`);
  lines.push("", "開站清單（資料庫與手動項目需在後台確認）：");
  for (const c of list) lines.push(`  [${STATE_LABEL[c.state]}] ${c.title}${c.note ? `　${c.note}` : ""}`);
  for (const n of report.notes) lines.push("", `註：${n}`);
  return { code: 0, out: lines.join("\n") + "\n", err: "" };
}

export { MODULES };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const r = runDoctor(process.argv.slice(2));
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
}
