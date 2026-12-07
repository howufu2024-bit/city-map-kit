// 品牌單一來源（第 6 階段計畫 2.2 節）：頁尾、manifest、圖示路徑、後台標題都由站台設定 site.config 產生。
// 用法：node tools/platform/build_brand.mjs --check [--site <site.config.json>] [--web <web 目錄>]
//   以站台設定（預設根目錄 site.config.json）產生頁尾與 manifest，與 <web>/index.html 的頁尾區塊、<web>/manifest.webmanifest、
//   <web>/admcenter/index.html 的標題比對（換行正規化後）；不同 exit 1，相同 exit 0。
// 匯出函式供 build_city.mjs 組站時套用；來源與目標站台 id 相同時組站不呼叫這裡，輸出位元組不變。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const lf = (t) => t.replace(/\r\n/g, "\n");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const FOOT_RE = /<footer class="foot">[\s\S]*?<\/footer>/;
const SEP = '    <span aria-hidden="true">・</span>';

// 頁尾：每項 <a>，屬性順序 href、data-en-href、target、rel、data-en，項目間以分隔符號相隔，縮排與現行檔相同
export function renderFooter(site) {
  const items = Array.isArray(site?.footer) ? site.footer : [];
  const lines = items.map((it) => {
    let a = `<a href="${esc(it.href)}"`;
    if (it.hrefEn) a += ` data-en-href="${esc(it.hrefEn)}"`;
    if (it.external) a += ' target="_blank" rel="noopener"';
    if (it.en) a += ` data-en="${esc(it.en)}"`;
    return `    ${a}>${esc(it.zh)}</a>`;
  });
  const body = lines.flatMap((l, i) => (i ? [SEP, l] : [l]));
  return ['<footer class="foot">', ...body, "  </footer>"].join("\n");
}

// manifest：格式與現行檔相同（icons 每項一行）
export function renderManifest(site) {
  const name = site?.name?.zh;
  const short = site?.name?.zhShort || name;
  const icon = (n) => `    { "src": "/img/icon-${n}.png", "sizes": "${n}x${n}", "type": "image/png", "purpose": "any" }`;
  return [
    "{",
    `  "name": ${JSON.stringify(name)},`,
    `  "short_name": ${JSON.stringify(short)},`,
    '  "lang": "zh-Hant",',
    '  "start_url": "/",',
    '  "scope": "/",',
    '  "display": "standalone",',
    '  "theme_color": "#fffaf2",',
    '  "background_color": "#fffaf2",',
    '  "icons": [',
    `${icon(192)},`,
    icon(512),
    "  ]",
    "}",
    "",
  ].join("\n");
}

// 圖示的絕對網址：站台有網址時為「網址（去尾斜線）加路徑」，沒有網址時只用站內路徑
const absUrl = (site, path) => `${String(site?.url || "").replace(/\/$/, "")}${path}`;

// 首頁：換頁尾區塊；og:image、twitter:image、JSON-LD logo 改為目標的圖示路徑；頁首圖示改為 brand.logoSmall
export function applyBrand(html, site, { srcSite } = {}) {
  const crlf = /\r\n/.test(html);
  const brand = site?.brand || {};
  const srcBrand = srcSite?.brand || {};
  const ogImage = brand.ogImage || "/og-image.png";
  const logo = brand.logo || "/img/logo.png";
  const logoSmall = brand.logoSmall || "/img/logo-132.png";
  const srcLogoSmall = srcBrand.logoSmall || "/img/logo-132.png";
  html = html.replace(FOOT_RE, () => (crlf ? renderFooter(site).replace(/\n/g, "\r\n") : renderFooter(site)));
  html = html.replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/, (_, a, b) => `${a}${esc(absUrl(site, ogImage))}${b}`);
  html = html.replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/, (_, a, b) => `${a}${esc(absUrl(site, ogImage))}${b}`);
  html = html.replace(/("logo":")[^"]*(")/, (_, a, b) => `${a}${absUrl(site, logo)}${b}`);
  html = html.split(`src=".${srcLogoSmall}"`).join(`src=".${logoSmall}"`);
  return html;
}

// 後台首頁：<title> 內的站名由來源換成目標
export function applyAdminTitle(html, srcSite, dstSite) {
  const from = srcSite?.name?.zh, to = dstSite?.name?.zh;
  if (!from || !to || from === to) return html;
  return html.replace(/<title>[^<]*<\/title>/, (m) => m.split(from).join(to));
}

function checkAll(site, webDir) {
  const errs = [];
  const idx = join(webDir, "index.html");
  const man = join(webDir, "manifest.webmanifest");
  const adm = join(webDir, "admcenter", "index.html");
  if (!existsSync(idx)) errs.push(`找不到 ${idx}`);
  else {
    const m = lf(readFileSync(idx, "utf8")).match(FOOT_RE);
    if (!m) errs.push("index.html 找不到 <footer class=\"foot\"> 區塊");
    else if (m[0] !== renderFooter(site)) errs.push("index.html 的頁尾與 site.config.footer 產生的內容不同");
  }
  if (!existsSync(man)) errs.push(`找不到 ${man}`);
  else if (lf(readFileSync(man, "utf8")) !== renderManifest(site)) errs.push("manifest.webmanifest 與 site.config 產生的內容不同");
  if (existsSync(adm)) {
    const t = lf(readFileSync(adm, "utf8")).match(/<title>([^<]*)<\/title>/);
    if (!t || !t[1].includes(site.name.zh)) errs.push("admcenter/index.html 的標題不含站名");
  }
  return errs;
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  if (!argv.includes("--check")) { console.error("用法：node tools/platform/build_brand.mjs --check [--site <site.config.json>] [--web <web 目錄>]"); return 2; }
  const sitePath = resolve(get("--site") || join(ROOT, "site.config.json"));
  const webDir = resolve(get("--web") || join(ROOT, "web"));
  let site;
  try { site = JSON.parse(readFileSync(sitePath, "utf8")); } catch (e) { console.error(`build_brand：讀取站台設定失敗：${sitePath}`); return 2; }
  const errs = checkAll(site, webDir);
  if (errs.length) { for (const e of errs) console.error(`build_brand：${e}`); return 1; }
  console.log("build_brand：頁尾、manifest、後台標題與站台設定一致");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
