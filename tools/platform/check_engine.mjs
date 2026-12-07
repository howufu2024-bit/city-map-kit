// 引擎目錄的旅遊專用字串掃描（規則見 doc/plan-phase2-engine-split-20261127.md 第七節）。
// 掃 web/js/engine/**/*.js（含註解）；任一命中 exit 1，輸出「檔名:行號:命中字串」。
// 另檢查匯入：engine/ 內的檔只准匯入同目錄 ./*.js、three、three/addons/*、../rand.js。
// 用法：node tools/platform/check_engine.mjs [--dir <目錄>]（--dir 供自我驗證用，掃描指定目錄）
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// 例外：引擎檔尚未搬入前，boot.js 准匯入這些上層檔（第 4 階段搬入後移除）。
export const IMPORT_EXCEPTIONS = { "boot.js": ["../guide.js", "../help.js"] };

export const RULES = [
  /\b[Pp][Oo][Ii]s?\b/, /\bpoi[A-Z_-]/, /\bPOI_/, /poi-/,
  /hours/, /營業/, /餐/, /\bmeal/, /美食/, /小吃/, /夜市/, /\bfood\b/,
  /景點/, /行程/, /itinerar/, /旅客/, /島主/,
  /捷運/, /輕軌/, /MRT/, /KRTC/, /KLRT/, /\btransit(\b|-|_|[A-Z])/, /渡輪/, /ferry/,
  /集章/, /\bstamps?\b/,
  /\bWEATHER\b/, /氣象署/,
  /高雄/, /Kaohsiung/, /08009527/,
  /DISTRICT_ORDER/, /ISLAND_ORDER/, /CATEGORY_/,
];

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (e.endsWith(".js")) out.push(p);
  }
  return out;
}

const escapeRe = (s) => s.split("").map((c) => ("\\^$.*+?()[]{}|/".includes(c) ? "\\" + c : c)).join("");

// 區名與島名：執行時 import config.js 的 DISTRICT_ORDER 與 ISLAND_ORDER 逐一比對
async function nameRules() {
  globalThis.location ??= { search: "", hostname: "localhost", href: "http://localhost/" };
  const cfg = await import(pathToFileURL(join(ROOT, "web", "js", "config.js")).href);
  return [...cfg.DISTRICT_ORDER, ...cfg.ISLAND_ORDER].map((n) => ({ re: new RegExp(escapeRe(n)), label: n }));
}

export async function scan(dir) {
  const hits = [];
  const names = await nameRules();
  for (const f of walk(dir)) {
    const rel = relative(dir, f).replace(/\\/g, "/");
    const base = rel.split("/").pop();
    const lines = readFileSync(f, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const re of RULES) {
        const m = line.match(re);
        if (m) hits.push(`${rel}:${i + 1}:${m[0]}`);
      }
      for (const { re, label } of names) if (re.test(line)) hits.push(`${rel}:${i + 1}:${label}`);
      const im = line.match(/^\s*(?:import|export)\b[^"']*?from\s+["']([^"']+)["']/) || line.match(/^\s*import\s+["']([^"']+)["']/) || line.match(/\bimport\(\s*["']([^"']+)["']\s*\)/);
      if (im) {
        const spec = im[1];
        const ok = /^\.\/[\w-]+\.js$/.test(spec) || spec === "three" || spec.startsWith("three/addons/") || spec === "../rand.js" || (IMPORT_EXCEPTIONS[base] ?? []).includes(spec);
        if (!ok) hits.push(`${rel}:${i + 1}:匯入不合規 ${spec}`);
      }
    });
  }
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.indexOf("--dir");
  const dir = a > 0 ? process.argv[a + 1] : join(ROOT, "web", "js", "engine");
  console.log(`匯入例外：${JSON.stringify(IMPORT_EXCEPTIONS)}`);
  const hits = await scan(dir);
  if (hits.length) {
    console.error(hits.join("\n"));
    console.error(`共 ${hits.length} 處命中`);
    process.exit(1);
  }
  console.log(`引擎目錄掃描通過：${dir}`);
}
