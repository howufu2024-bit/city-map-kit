// 城市字面值掃描（第 5 階段計畫 4.1 節）：找出前端、Worker、工具中寫死的基準城市字串。
// 用法：node tools/platform/scan_city.mjs [--root <專案根>]            印出各目錄、各字串、各檔命中行數與總數，exit 0
//       node tools/platform/scan_city.mjs [--root <專案根>] --max 0    總數 > 0 時 exit 1，並列出每一行
// 掃描字串以  跳脫寫成，工具本身不命中。範圍：web/js、worker/src、tools/ 下全部文字檔。
// 排除：檔名 test_* 或 *.test.mjs；路徑含 /fixtures/；tools/visit-testsites/；web/js/site.js、web/js/city.js、worker/src/city.js；
//       web/js/landmarks.js 中符合地標鍵指派的行；tools/platform/check_engine.mjs 中「引擎禁用字」規則清單的行（例外 E5：該檢查的功能就是點名這些字）。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const NEEDLES = [
  { name: "\u9ad8\u96c4", re: /\u9ad8\u96c4/ },
  { name: "\u0030\u0038\u0030\u0030\u0039\u0035\u0032\u0037", re: /\u0030\u0038\u0030\u0030\u0039\u0035\u0032\u0037/ },
  { name: "\u004b\u0052\u0054\u0043", re: /\u004b\u0052\u0054\u0043/ },
  { name: "\u004b\u004c\u0052\u0054", re: /\u004b\u004c\u0052\u0054/ },
  { name: "\u006b\u0061\u006f\u0068\u0073\u0069\u0075\u006e\u0067", re: /\u006b\u0061\u006f\u0068\u0073\u0069\u0075\u006e\u0067/i },
];
const DIRS = ["web/js", "worker/src", "tools"];
const GENERATED = new Set(["web/js/site.js", "web/js/city.js", "worker/src/city.js"]);
const LANDMARK_KEY = /^L\["\u006b\u0061\u006f\u0068\u0073\u0069\u0075\u006e\u0067-[a-z-]+"\] = /;
const ENGINE_RULE_LINE = /^\s*(\/[^/]+\/[a-z]*,?\s*)+$/;
const SKIP_DIR = new Set(["node_modules", "__pycache__", ".git"]);
const BACKUP = /\.bak\d*-/;
const toPosix = (p) => p.split(sep).join("/");

export function excluded(rel) {
  const base = rel.split("/").pop();
  if (/^test_/.test(base) || /\.test\.mjs$/.test(base)) return true;
  if (rel.includes("/fixtures/")) return true;
  if (rel.startsWith("tools/visit-testsites/")) return true;
  return GENERATED.has(rel);
}

function walk(dir, root, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out.push(toPosix(relative(root, p)));
  }
}

// 回傳 { hits: [{file, line, text, strings}], total }；total 為命中的行數。
export function scan(root = DEFAULT_ROOT) {
  const files = [];
  for (const d of DIRS) walk(join(root, d), root, files);
  const hits = [];
  for (const rel of files.sort()) {
    if (excluded(rel) || BACKUP.test(rel)) continue;
    const buf = readFileSync(join(root, rel));
    if (buf.subarray(0, 8000).includes(0)) continue;
    buf.toString("utf8").split(/\r?\n/).forEach((text, i) => {
      if (rel === "web/js/landmarks.js" && LANDMARK_KEY.test(text)) return;
      if (rel === "tools/platform/check_engine.mjs" && ENGINE_RULE_LINE.test(text)) return; // E5：禁用字規則清單（整行為逗號分隔的正規式字面值）
      const strings = NEEDLES.filter((n) => n.re.test(text)).map((n) => n.name);
      if (strings.length) hits.push({ file: rel, line: i + 1, text, strings });
    });
  }
  return { hits, total: hits.length };
}

function report({ hits, total }) {
  const lines = [];
  const group = (keyOf) => { const m = new Map(); for (const h of hits) { const k = keyOf(h); m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); };
  lines.push("各目錄命中行數：");
  for (const d of DIRS) lines.push(`  ${d}\t${hits.filter((h) => h.file.startsWith(d + "/")).length}`);
  lines.push("各字串命中行數：");
  for (const n of NEEDLES) lines.push(`  ${n.name}\t${hits.filter((h) => h.strings.includes(n.name)).length}`);
  lines.push("各檔命中行數：");
  for (const [f, c] of group((h) => h.file)) lines.push(`  ${f}\t${c}`);
  lines.push(`總計 ${total} 行`);
  return lines;
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
  const root = arg("--root") ? resolve(arg("--root")) : DEFAULT_ROOT;
  const max = arg("--max");
  const r = scan(root);
  if (max !== null && r.total > Number(max)) {
    for (const h of r.hits) console.log(`${h.file}:${h.line}:${h.text.trim().slice(0, 160)}`);
    console.log(`總計 ${r.total} 行，超過上限 ${max}`);
    return 1;
  }
  console.log(report(r).join("\n"));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
