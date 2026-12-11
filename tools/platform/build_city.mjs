// 多城市組站（第 5 階段計畫 2.5 節）：以城市包與站台設定組出可直接以靜態伺服器預覽的站台目錄。
// 用法：node tools/platform/build_city.mjs --city <城市目錄> --out <輸出目錄> [--site <site.config.json>]
// --site 未指定時：城市目錄有 site.config.json 就用它，否則用根目錄 site.config.json。
// 目標站台 id 與根目錄不同時另套用品牌（第 6 階段計畫 2.2 節）：頁尾、manifest、後台標題、圖示（brand.assets 有設就複製該目錄，未設就依 brand.color 產生中性圖示）。
// 輸出：<out>/web/（整個 web/ 複製，site.js、city.js 依目標重寫，index.html 依目標換字）、<out>/data/（城市的 data_dir，排除 raw/）、<out>/.city-build（標記檔）。
// 研究檔與來源檔不對外發布：web/、data/ 內的備份檔（*.bak、*.bak-*）與 data/ 內任何名為 research 的目錄一律不複製。
// 輸出目錄存在且非空時，只有含標記檔 .city-build 才清空，否則 exit 1。
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { renderSiteJs } from "./build_site.mjs";
import { buildCityJs, resolveCity } from "./build_city_js.mjs";
import { applyAdminTitle, applyBrand, renderManifest } from "./build_brand.mjs";
import { renderBrandAssets } from "./make_brand.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
export const MARKER = ".city-build";

const isStr = (v) => typeof v === "string" && v !== "";
// 備份檔：x.bak、x.bak-20261203（含任何後綴）
export const isBackupName = (name) => /\.bak(-.*)?$/.test(name);
// data/ 內不發布的目錄：raw（原始快取）、research（研究檔與來源檔，任一層）
export const isExcludedDataPath = (segments) => segments[0] === "raw" || segments.some((s) => s === "research") || isBackupName(segments[segments.length - 1] || "");

// 站台設定檢查（計畫 2.5 第 6 點）：回傳「site.config：<鍵>：<原因>」字串陣列
export function validateTargetSite(cfg) {
  const errs = [];
  const bad = (key, why) => errs.push(`site.config：${key}：${why}`);
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) return ["site.config：根：必須是物件"];
  if (typeof cfg.url !== "string") bad("url", "必須是字串");
  if (typeof cfg.api !== "string") bad("api", "必須是字串");
  if (!cfg.endpoints || typeof cfg.endpoints !== "object" || Array.isArray(cfg.endpoints)) bad("endpoints", "必須是物件");
  for (const k of ["zh", "en", "enCert"]) if (!isStr(cfg.name?.[k])) bad(`name.${k}`, "必須是非空字串");
  for (const k of ["lat", "lng"]) if (typeof cfg.card?.center?.[k] !== "number") bad(`card.center.${k}`, "必須是數字");
  return errs;
}

const escHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// 目標值的補預設：選填欄位未設時沿用主名稱
function pick(cfg) {
  const n = cfg.name || {};
  const c = cfg.city || {};
  const d = cfg.description || {};
  return {
    "name.zh": n.zh,
    "name.zhShort": n.zhShort || n.zh,
    "name.en": n.en,
    "name.enHeading": n.enHeading || n.en,
    "name.sub": n.sub || String(n.en).toUpperCase(),
    // 目標沒有網址（本機預覽站，url 為空字串）時改用站內根路徑，canonical、og:url、og:image、hreflang 不殘留來源網域
    url: cfg.url === "" ? "/" : cfg.url,
    "city.zh": c.zh || n.zh,
    "city.en": c.en || n.en,
    "description.zh": d.zh || n.zh,
    "description.en": d.en || n.en,
  };
}

// 換字順序：長字串先換（計畫 2.5 第 4 點）
const ORDER = ["name.zh", "name.zhShort", "name.en", "name.enHeading", "name.sub", "url", "city.zh", "city.en"];

// 依目標設定改寫 index.html。來源與目標站台 id 相同時原樣回傳（位元組不變）
export function rewriteIndexHtml(html, srcCfg, dstCfg) {
  if (srcCfg.id === dstCfg.id) return html;
  const s = pick(srcCfg), t = pick(dstCfg);
  const stash = [];
  const hold = (value) => { stash.push(value); return `\u0000D${stash.length - 1}\u0000`; };
  // 先處理描述（來源描述含城市用語，必須在換字前整段換掉；目標描述先以占位符保護，最後還原）
  const zhTok = hold(escHtml(t["description.zh"]));
  const enTok = hold(escHtml(t["description.en"]));
  html = html.replace(/(<meta\s+name="description"\s+data-en-content=")[^"]*(")/, `$1${enTok}$2`);
  html = html.replace(/(<meta\s+name="description"[^>]*?\scontent=")[^"]*(")/, `$1${zhTok}$2`);
  html = html.replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/, `$1${zhTok}$2`);
  html = html.replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/, `$1${zhTok}$2`);
  for (const k of ORDER) {
    const from = s[k], to = t[k];
    if (!isStr(from) || !isStr(to) || from === to) continue;
    const fromEsc = escHtml(from);
    if (fromEsc !== from) html = html.split(fromEsc).join(escHtml(to));
    html = html.split(from).join(to);
  }
  return html.replace(/\u0000D(\d+)\u0000/g, (_, i) => stash[Number(i)]);
}

// 集章鈕（#btn-stamps）的 aria-label、data-en-label 寫死基準城市的 38 區（web/index.html）：依目標城市的集章單位數與單位字改寫，字樣與 i18n.js 的 btnLabel 相同。
// 來源與目標站台 id 相同時原樣回傳（位元組不變）；找不到該鈕或字樣時不動
export function rewriteStampLabel(html, srcCfg, dstCfg, { n, unit }) {
  if (srcCfg.id === dstCfg.id) return html;
  return html.replace(/<button\b[^>]*\bid="btn-stamps"[^>]*>/, (tag) =>
    tag
      .replace(/(主題路線與 )\d+ [^"]*?(知識章)/, (_, a, b) => `${a}${n} ${unit.zh}${b}`)
      .replace(/(routes and )\d+ [^"]*? (quiz stamps)/, (_, a, b) => `${a}${n} ${unit.en} ${b}`));
}

// 輸出目錄檢查：不存在或為空可用；非空須含標記檔
function checkOut(out, protect) {
  for (const p of protect) {
    const a = resolve(p);
    if (a === out || a.startsWith(out + sep)) return `build：輸出目錄會覆蓋來源（${a}）：${out}`;
  }
  if (!existsSync(out)) return null;
  if (!statSync(out).isDirectory()) return `build：輸出路徑不是目錄：${out}`;
  const names = readdirSync(out);
  if (names.length && !names.includes(MARKER)) return `build：輸出目錄非空且沒有標記檔 ${MARKER}，拒絕清空：${out}`;
  return null;
}

const readJson = (path, label) => {
  try { return { value: JSON.parse(readFileSync(path, "utf8")) }; }
  catch (e) { return { error: `${label}：${e.code === "ENOENT" ? "找不到檔案" : "JSON 解析失敗"}：${path}` }; }
};
const lf = (t) => t.replace(/\r\n/g, "\n");

// 回傳 { errors }；errors 非空時不動輸出目錄
export function buildCity({ cityDir, out, sitePath, root = ROOT }) {
  cityDir = resolve(cityDir);
  out = resolve(out);
  const fail = (errors) => ({ errors });
  if (!existsSync(join(cityDir, "city.config.json"))) return fail([`build：城市目錄缺少 city.config.json：${cityDir}`]);
  const own = join(cityDir, "site.config.json");
  sitePath = resolve(sitePath || (existsSync(own) ? own : join(root, "site.config.json")));
  const site = readJson(sitePath, "site.config");
  const baseSite = readJson(join(root, "site.config.json"), "site.config（根目錄）");
  const city = readJson(join(cityDir, "city.config.json"), "city.config");
  const loadErrors = [site.error, baseSite.error, city.error].filter(Boolean);
  if (loadErrors.length) return fail(loadErrors);
  const siteErrors = validateTargetSite(site.value);
  if (siteErrors.length) return fail(siteErrors);
  let cityJs;
  try { cityJs = buildCityJs({ cityDir, sitePath }).web; } catch (e) { return fail([e.message]); }
  const dataSrc = resolve(cityDir, city.value.data_dir);
  if (!existsSync(dataSrc) || !statSync(dataSrc).isDirectory()) return fail([`build：找不到資料目錄 data_dir：${dataSrc}`]);
  const webSrc = join(root, "web");
  let assetsDir = null;
  if (site.value.id !== baseSite.value.id && site.value.brand?.assets) {
    assetsDir = resolve(dirname(sitePath), site.value.brand.assets);
    if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) return fail([`build：找不到品牌圖示目錄 brand.assets：${assetsDir}`]);
  }
  const outErr = checkOut(out, [webSrc, cityDir, dataSrc, root]);
  if (outErr) return fail([outErr]);

  if (existsSync(out)) rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const webOut = join(out, "web");
  cpSync(webSrc, webOut, { recursive: true, filter: (src) => !isBackupName(basename(src)) });
  // site.js、city.js：與複製來的檔案內容（換行正規化後）相同時保留原檔，避免無謂的換行差異
  const rewrite = (rel, text) => {
    const p = join(webOut, rel);
    if (existsSync(p) && lf(readFileSync(p, "utf8")) === text) return;
    writeFileSync(p, text);
  };
  rewrite(join("js", "site.js"), renderSiteJs(root, sitePath));
  rewrite(join("js", "city.js"), cityJs);
  const branded = baseSite.value.id !== site.value.id;
  const idx = join(webOut, "index.html");
  if (existsSync(idx)) {
    const before = readFileSync(idx, "utf8");
    let after = rewriteIndexHtml(before, baseSite.value, site.value);
    const resolved = resolveCity(city.value, cityDir);
    after = rewriteStampLabel(after, baseSite.value, site.value, { n: (resolved.stamps?.districts ?? resolved.order.districts).length, unit: resolved.stamps?.unit ?? { zh: "區", en: "district" } });
    if (branded) after = applyBrand(after, site.value, { srcSite: baseSite.value });
    if (after !== before) writeFileSync(idx, after);
  }
  if (branded) {
    const eol = (text, ref) => (ref.includes("\r\n") ? text.split("\n").join("\r\n") : text);
    const man = join(webOut, "manifest.webmanifest");
    if (existsSync(man)) writeFileSync(man, eol(renderManifest(site.value), readFileSync(man, "utf8")));
    const adm = join(webOut, "admcenter", "index.html");
    if (existsSync(adm)) {
      const before = readFileSync(adm, "utf8");
      const after = applyAdminTitle(before, baseSite.value, site.value);
      if (after !== before) writeFileSync(adm, after);
    }
    for (const [rel, buf] of renderBrandAssets({ color: site.value.brand?.color || "#999999" })) {
      mkdirSync(dirname(join(webOut, rel)), { recursive: true });
      writeFileSync(join(webOut, rel), buf);
    }
    if (assetsDir) cpSync(assetsDir, webOut, { recursive: true });
  }
  cpSync(dataSrc, join(out, "data"), {
    recursive: true,
    filter: (src) => {
      const rel = resolve(src).slice(dataSrc.length).split(sep).filter(Boolean);
      return !isExcludedDataPath(rel);
    },
  });
  writeFileSync(join(out, MARKER), `${city.value.id}\n`);
  return { errors: [] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argOf = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
  const cityDir = argOf("--city"), out = argOf("--out"), sitePath = argOf("--site");
  if (!cityDir || !out) {
    console.error("用法：node tools/platform/build_city.mjs --city <城市目錄> --out <輸出目錄> [--site <site.config.json>]");
    process.exit(2);
  }
  const r = buildCity({ cityDir, out, sitePath });
  if (r.errors.length) {
    for (const e of r.errors) console.error(e);
    process.exit(1);
  }
  console.log(`已組站 ${resolve(out)}`);
}
