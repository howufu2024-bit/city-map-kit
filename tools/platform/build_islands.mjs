// 第二型（抽象群島）組站：讀範本目錄，產生可直接以靜態伺服器預覽的站台目錄。
// 用法：node tools/platform/build_islands.mjs --src <範本目錄> --out <輸出目錄>
// 範本目錄放 site.config.json、layout.json、content.json、content-schema.json、index.html、islands.css（第二型專用樣式放範本內，不放 web/，避免動到基準站門檻的檢查集合）。
// 輸出：index.html、style.css、islands.css、favicon.ico、js/（由 web/js/main-islands.js 沿匯入關係複製，site.js 由範本設定產生）、
//       data/（scene、items、walknet、links、decor 與 content-schema.json）。輸出目錄存在且非空時，只有含標記檔 .islands-build 才清空，否則 exit 1。
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { importGraph } from "./import_graph.mjs";
import { renderSiteJs } from "./build_site.mjs";
import { checkItems } from "./check_items.mjs";
import { generate, writeOutputs } from "../layout/abstract.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const MARKER = ".islands-build";
export const ENTRY = "web/js/main-islands.js";
const DATA_KEYS = ["scene", "items", "decor", "links", "schema"];

// islands-index.js 以 import "./<id>.js" 註冊模組，檔名即模組 id
export function registeredModules(root = ROOT) {
  const src = readFileSync(join(root, "web", "js", "modules", "islands-index.js"), "utf8");
  return [...src.matchAll(/^\s*import\s+["']\.\/([\w-]+)\.js["']/gm)].map((m) => m[1]);
}

// 站台設定檢查（計畫 3.9）：回傳「site.config：<鍵>：<原因>」字串陣列
export function validateSiteConfig(cfg, registered) {
  const errs = [];
  const bad = (key, why) => errs.push(`site.config：${key}：${why}`);
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return ["site.config：根：必須是物件"];
  const str = (v) => typeof v === "string" && v !== "";
  if (cfg.version !== 1) bad("version", "必須等於 1");
  if (cfg.type !== "islands") bad("type", "必須等於 islands");
  if (!str(cfg.id)) bad("id", "必須是非空字串");
  if (typeof cfg.url !== "string") bad("url", "必須是字串");
  if (typeof cfg.api !== "string") bad("api", "必須是字串");
  if (!cfg.endpoints || typeof cfg.endpoints !== "object" || Array.isArray(cfg.endpoints)) bad("endpoints", "必須是物件");
  for (const k of ["zh", "en", "enCert"]) if (!str(cfg.name?.[k])) bad(`name.${k}`, "必須是非空字串");
  for (const k of ["lat", "lng"]) if (typeof cfg.card?.center?.[k] !== "number") bad(`card.center.${k}`, "必須是數字");
  if (!cfg.data || typeof cfg.data !== "object") bad("data", "必須是物件");
  else for (const k of DATA_KEYS) if (!str(cfg.data[k])) bad(`data.${k}`, "缺少資料路徑");
  if (!Array.isArray(cfg.modules)) bad("modules", "必須是陣列");
  else for (const m of cfg.modules) if (!registered.includes(m)) bad("modules", `未註冊的模組「${m}」（islands-index.js 已註冊：${registered.join("、") || "無"}）`);
  return errs;
}

function readJson(path, label) {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { error: `${label}：${e.code === "ENOENT" ? "找不到檔案" : "JSON 解析失敗"}：${path}` };
  }
}

// 輸出目錄檢查：不存在或為空可用；非空須含標記檔
function checkOut(out) {
  if (!existsSync(out)) return null;
  if (!statSync(out).isDirectory()) return `build：輸出路徑不是目錄：${out}`;
  const names = readdirSync(out);
  if (names.length && !names.includes(MARKER)) return `build：輸出目錄非空且沒有標記檔 ${MARKER}，拒絕清空：${out}`;
  return null;
}

// 回傳 { errors, notices }；errors 非空時不動輸出目錄
export function build({ src, out, root = ROOT }) {
  const fail = (errors, notices = []) => ({ errors, notices });
  const need = ["site.config.json", "layout.json", "content.json", "content-schema.json", "index.html", "islands.css"];
  const missing = need.filter((n) => !existsSync(join(src, n)));
  if (missing.length) return fail(missing.map((n) => `build：範本缺少 ${n}：${src}`));
  const cfg = readJson(join(src, "site.config.json"), "site.config");
  const lay = readJson(join(src, "layout.json"), "layout");
  const con = readJson(join(src, "content.json"), "content");
  const sch = readJson(join(src, "content-schema.json"), "content-schema");
  const loadErrors = [cfg.error, lay.error, con.error, sch.error].filter(Boolean);
  if (loadErrors.length) return fail(loadErrors);
  const siteErrors = validateSiteConfig(cfg.value, registeredModules(root));
  if (siteErrors.length) return fail(siteErrors);
  const outErr = checkOut(out);
  if (outErr) return fail([outErr]);
  const gen = generate({ layout: lay.value, content: con.value, schema: sch.value });
  if (gen.errors.length) return fail(gen.errors, gen.notices);
  const itemErrors = checkItems({ schema: sch.value, items: gen.items, seed: null }).map((e) => `items：${e}`);
  if (itemErrors.length) return fail(itemErrors, gen.notices);

  if (existsSync(out)) for (const n of readdirSync(out)) rmSync(join(out, n), { recursive: true, force: true });
  mkdirSync(join(out, "data"), { recursive: true });
  writeOutputs(join(out, "data"), gen);
  writeFileSync(join(out, "data", "content-schema.json"), `${JSON.stringify(sch.value, null, 2)}\n`, "utf8");

  mkdirSync(join(out, "js"), { recursive: true });
  writeFileSync(join(out, "js", "site.js"), renderSiteJs(root, join(src, "site.config.json")), "utf8");
  for (const f of importGraph(ENTRY, { root })) {
    if (f === "web/js/site.js") continue;
    const dest = join(out, "js", f.slice("web/js/".length));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, f), dest);
  }
  for (const n of ["style.css", "favicon.ico"]) cpSync(join(root, "web", n), join(out, n));
  for (const n of ["index.html", "islands.css"]) cpSync(join(src, n), join(out, n));
  writeFileSync(join(out, MARKER), "第二型抽象群島組站輸出，build_islands.mjs 可清空此目錄\n", "utf8");
  return { errors: [], notices: gen.notices };
}

export function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i]] = argv[i + 1];
  if (!opt["--src"] || !opt["--out"]) {
    console.error("用法：node tools/platform/build_islands.mjs --src <範本目錄> --out <輸出目錄>");
    return 1;
  }
  const r = build({ src: resolve(opt["--src"]), out: resolve(opt["--out"]) });
  for (const n of r.notices) process.stdout.write(`${n}\n`);
  if (r.errors.length) {
    console.error(r.errors.join("\n"));
    return 1;
  }
  process.stdout.write(`已組站：${opt["--out"]}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
