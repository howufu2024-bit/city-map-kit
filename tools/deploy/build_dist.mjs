// 打包要部署到 Cloudflare Pages 的靜態網站：web/ 內容（放 dist 根目錄）加上前端實際讀取的資料檔，輸出到 dist/。
// 資料檔清單取自 web/js/config.js 中的 ../data/ 路徑，缺檔就中止，避免部署出缺資料的網站。
// 用法：node tools/deploy/build_dist.mjs
import { cpSync, existsSync, readdirSync, mkdirSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSeoPages, CITY_CFG, SITE } from "../seo/build_pages.mjs";
import { writeCard } from "./visit_card.mjs";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = join(ROOT, "dist");

// 站台身分產生檔（web/js/site.js）必須與 site.config.json 一致，否則中止
{
  const r = spawnSync(process.execPath, [join(ROOT, "tools", "platform", "build_site.mjs"), "--check"], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("web/js/site.js 與 site.config.json 不一致，請先執行 node tools/platform/build_site.mjs");
}

// 通用內容檔（data/items.json）必須是 poi-scene.json 的最新產物，否則中止
{
  const r = spawnSync(process.execPath, [join(ROOT, "tools", "platform", "build_items.mjs"), "--check"], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("data/items.json 與 poi-scene.json 不一致，請先執行 node tools/platform/build_items.mjs");
}

const config = readFileSync(join(ROOT, "web", "js", "config.js"), "utf8");
const dataFiles = [...new Set([...config.matchAll(/\.\.\/(data\/[A-Za-z0-9_/.-]+\.json)/g)].map((m) => m[1]))];
if (dataFiles.length === 0) throw new Error("config.js 中找不到任何 ../data/ 路徑");

const missing = dataFiles.filter((f) => !existsSync(join(ROOT, f)));
if (missing.length) throw new Error(`缺少資料檔：${missing.join("、")}`);

rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });
// 備份檔（*.bak-YYYYMMDD，日期後可接任意英數字尾碼，如 s1、s3b）只留在原始碼，不部署
cpSync(join(ROOT, "web"), DIST, { recursive: true, filter: (src) => !/\.bak-\d{8}[a-z0-9]*$/.test(src) });
for (const f of dataFiles) {
  mkdirSync(dirname(join(DIST, f)), { recursive: true });
  cpSync(join(ROOT, f), join(DIST, f));
}

// 網站本體放在 dist 根目錄，資料在 dist/data/：把 js 內的 ../data/ 改寫為 ./data/（原始碼維持 ../data/，供本機 /web/ 使用）
const rewritten = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "data") walk(p); continue; }
    if (!/\.(js|mjs|html|css)$/.test(e.name)) continue;
    const t = readFileSync(p, "utf8");
    if (t.includes("../data/")) { writeFileSync(p, t.replaceAll("../data/", "./data/")); rewritten.push(p); }
  }
})(DIST);
if (rewritten.length === 0) throw new Error("沒有任何檔案含 ../data/，改寫未生效");
// 舊網址 /web/ 與 /web/?poi=... 轉到根目錄（301）；規則語法見 Cloudflare Workers static assets redirects 文件
// 景點英文名改了以後 SEO 頁網址跟著變，舊網址（已上線、可能已被收錄）轉到新網址
// 轉址表來自基準城市設定 seo.renamed（陣列，元素為 [舊 slug, 新 slug]）；未設時為空
const RENAMED = CITY_CFG.seo?.renamed ?? [];
const renamed = RENAMED.flatMap(([a, b]) => [`/poi/${a}/ /poi/${b}/ 301`, `/poi/${a} /poi/${b}/ 301`, `/en/poi/${a}/ /en/poi/${b}/ 301`, `/en/poi/${a} /en/poi/${b}/ 301`]);
writeFileSync(join(DIST, "_redirects"), ["/web / 301", "/web/ / 301", "/web/* /:splat 301", ...renamed].join("\n") + "\n");
// 資料檔更新後要立刻生效，不讓瀏覽器長時間快取
writeFileSync(join(DIST, "_headers"), "/admcenter/*\n  X-Robots-Tag: noindex, nofollow\n/data/*\n  Cache-Control: no-cache\n/js/*\n  Cache-Control: no-cache\n/index.html\n  Cache-Control: no-cache\n/style.css\n  Cache-Control: no-cache\n/seo.css\n  Cache-Control: no-cache\n" + ["/robots.txt", "/llms.txt", "/llms-full.txt"].map((p) => `${p}\n  Content-Type: text/plain; charset=utf-8\n`).join("") + "/manifest.webmanifest\n  Content-Type: application/manifest+json; charset=utf-8\n");

let bytes = 0;
for (const f of dataFiles) bytes += statSync(join(DIST, f)).size;
console.log(`dist 完成：web/ 加 ${dataFiles.length} 個資料檔（${(bytes / 1048576).toFixed(1)} MB）`);
for (const f of dataFiles) console.log(`  ${f}`);

// 串門子名片：dist/.well-known/khmap-card.json（Workers static assets 的 wrangler 不會略過以點開頭的目錄，見 worker/README.md 串門子一節）
const { card } = writeCard(ROOT, DIST, SITE);
console.log(`串門子名片：.well-known/khmap-card.json（${card.name.zh}，${card.poi_count} 筆景點）`);

// SEO 靜態頁（景點、區、行程、目錄）與 sitemap、robots、llms 檔
buildSeoPages();
