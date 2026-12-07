// 匯入圖與基準站門檻（第 4 階段計畫 6.3）。
// 用法：node tools/platform/import_graph.mjs --entry web/js/main.js            印出匯入圖檔案清單
//       node tools/platform/import_graph.mjs --entry web/js/main.js --gate <ref> 檢查集合與 <ref> 是否相同，有差異 exit 1
// 匯入圖含靜態 import、export ... from、import "x" 與字串常值的 import()；裸模組名稱（例如 three）不納入。
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const DEFAULT_ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const BACKUP = /\.bak\d*-[^/]*$/;
const toPosix = (p) => p.split(sep).join("/");

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

export function importSpecifiers(src) {
  const code = stripComments(src);
  const out = new Set();
  const stat = /(?:^|[\s;}])(?:import|export)\s*(?:[^'"()]*?\s*from\s*)?["']([^"']+)["']/g;
  const dyn = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const re of [stat, dyn]) for (let m; (m = re.exec(code));) out.add(m[1]);
  return [...out];
}

// 回傳相對 root 的檔案清單（POSIX 路徑，已排序），含進入點本身。
export function importGraph(entry, { root = DEFAULT_ROOT } = {}) {
  const seen = new Set();
  const queue = [resolve(root, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    if (!existsSync(file)) throw new Error(`匯入圖：找不到檔案 ${toPosix(relative(root, file))}`);
    seen.add(file);
    for (const spec of importSpecifiers(readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".") && !spec.startsWith("/")) continue;
      queue.push(resolve(dirname(file), spec));
    }
  }
  return [...seen].map((f) => toPosix(relative(root, f))).sort();
}

function walk(dir, root, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, root, out);
    else out.push(toPosix(relative(root, p)));
  }
}

const git = (root, args, input) => execFileSync("git", args, { cwd: root, encoding: "utf8", input, maxBuffer: 1 << 28 });

// 基準站門檻檢查集合：匯入圖 + web/*.html、web/*.css、web/js/fallback.js、data/**（排除 data/content-schema.json）
export function gateFiles(entry, { root = DEFAULT_ROOT } = {}) {
  const set = new Set(importGraph(entry, { root }));
  const web = join(root, "web");
  if (existsSync(web)) for (const n of readdirSync(web)) if (/\.(html|css)$/.test(n)) set.add(`web/${n}`);
  if (existsSync(join(root, "web/js/fallback.js"))) set.add("web/js/fallback.js");
  const data = [];
  walk(join(root, "data"), root, data);
  const ignored = ignoredSet(root, data);
  // 備份檔（.bak-日期）與 .gitignore 排除的檔（例如 data/raw/ 原始資料）不進 git、不部署，不算內容
  for (const f of data) if (f !== "data/content-schema.json" && !BACKUP.test(f) && !ignored.has(f)) set.add(f);
  return [...set].sort();
}

// 回傳 files 中被 .gitignore 排除的檔（git check-ignore：exit 0 有命中、1 無命中、其他為錯誤）。
// 已追蹤的檔即使符合忽略規則也不會列出，因此仍會受門檻檢查。
function ignoredSet(root, files) {
  if (!files.length) return new Set();
  const r = spawnSync("git", ["check-ignore", "--stdin"], { cwd: root, encoding: "utf8", input: files.join("\n") + "\n", maxBuffer: 1 << 28 });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore 失敗：${(r.stderr || "").trim()}`);
  return new Set(r.stdout.split("\n").map((s) => s.trim()).filter(Boolean));
}

// 回傳與 ref 不同的檔案（工作目錄內容對 ref 的 blob）。ref 不存在的檔、工作目錄已刪除的檔都算不同。
export function gate(ref, { entry = "web/js/main.js", root = DEFAULT_ROOT } = {}) {
  const files = gateFiles(entry, { root });
  const tree = new Map();
  for (const line of git(root, ["ls-tree", "-r", ref]).split("\n")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line);
    if (m) tree.set(m[2], m[1]);
  }
  const changed = [];
  const existing = files.filter((f) => existsSync(join(root, f)));
  const hashes = existing.length ? git(root, ["hash-object", "--stdin-paths"], existing.join("\n") + "\n").trim().split("\n") : [];
  const cur = new Map(existing.map((f, i) => [f, hashes[i]]));
  for (const f of files) if (cur.get(f) !== tree.get(f)) changed.push(f);
  for (const f of tree.keys()) {
    if (f.startsWith("data/") && f !== "data/content-schema.json" && !BACKUP.test(f) && !existsSync(join(root, f))) changed.push(f);
  }
  return [...new Set(changed)].sort();
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const entry = arg("--entry");
  const root = arg("--root") ? resolve(arg("--root")) : DEFAULT_ROOT;
  if (!entry) { console.error("用法：--entry <進入點> [--gate <ref>] [--root <目錄>]"); process.exit(2); }
  try {
    const ref = arg("--gate");
    if (ref) {
      const changed = gate(ref, { entry, root });
      if (changed.length) {
        console.error(`基準站門檻：${changed.length} 個檔案與 ${ref} 不同`);
        for (const f of changed) console.error(`  ${f}`);
        process.exit(1);
      }
      console.log(`基準站門檻通過：檢查集合 ${gateFiles(entry, { root }).length} 個檔案，與 ${ref} 相同`);
    } else {
      for (const f of importGraph(entry, { root })) console.log(f);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
