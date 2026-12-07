// SEO 頁測試：建置後（node tools/deploy/build_dist.mjs）檢查 dist/ 輸出。用法：node tools/seo/test_pages.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = join(ROOT, "dist");
const SITE = "https://khmap.08009527.xyz";
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const seed = readJson("data/poi/seed.json");
const hours = readJson("data/poi/hours.json").items;
const trips = readJson("data/itineraries.json").itineraries;

let fails = 0, checks = 0;
const ok = (cond, msg) => { checks++; if (!cond) { fails++; if (fails <= 40) console.log(`  失敗：${msg}`); } };
const section = (n) => console.log(`\n[${n}]`);

// 收集 SEO 頁
const pages = [];
(function walk(dir, rel) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name), r = `${rel}/${e.name}`;
    if (e.isDirectory()) { if (rel === "" && ["data", "js"].includes(e.name)) continue; walk(p, r); }
    else if (e.name === "index.html" && /^\/(en\/)?(poi|area|trip|list|privacy|terms)\//.test(r)) pages.push({ rel: r, path: r.replace(/index\.html$/, ""), html: readFileSync(p, "utf8") });
  }
})(DIST, "");
const kind = (p) => (p.path.match(/^\/(?:en\/)?(poi|area|trip|list|privacy|terms)\//) || [])[1];
const isEn = (p) => p.path.startsWith("/en/");
const count = (k, lang) => pages.filter((p) => kind(p) === k && isEn(p) === (lang === "en")).length;

section("1 頁數");
const nDist = new Set(seed.map((p) => p.district)).size;
const expect = { poi: seed.length * 2, area: nDist * 2, trip: trips.length * 2, list: 2, privacy: 2, terms: 2 };
for (const k of Object.keys(expect)) ok(pages.filter((p) => kind(p) === k).length === expect[k], `${k} 頁數 ${pages.filter((p) => kind(p) === k).length}，應為 ${expect[k]}`);
console.log(`  景點 ${pages.filter((p) => kind(p) === "poi").length}、區 ${pages.filter((p) => kind(p) === "area").length}、行程 ${pages.filter((p) => kind(p) === "trip").length}、目錄 ${pages.filter((p) => kind(p) === "list").length}、隱私權政策 ${pages.filter((p) => kind(p) === "privacy").length}、服務條款 ${pages.filter((p) => kind(p) === "terms").length}`);
ok(count("poi", "zh") === seed.length && count("poi", "en") === seed.length, `中英景點頁各應 ${seed.length}`);

section("2 canonical");
const canons = new Map();
for (const p of pages) {
  const m = p.html.match(/<link rel="canonical" href="([^"]+)">/);
  ok(!!m, `${p.rel} 缺 canonical`);
  if (!m) continue;
  ok(m[1] === SITE + p.path, `${p.rel} canonical 應為 ${SITE + p.path}，實為 ${m[1]}`);
  ok(!canons.has(m[1]), `canonical 重複：${m[1]}`);
  canons.set(m[1], 1);
  ok(/<title>[^<]+<\/title>/.test(p.html) && /<meta name="description" content="[^"]+">/.test(p.html), `${p.rel} 缺 title 或 description`);
  ok(/hreflang="zh-Hant-TW"/.test(p.html) && /hreflang="en"/.test(p.html) && /hreflang="x-default"/.test(p.html), `${p.rel} 缺 hreflang`);
}
const titles = new Set(); let dupTitle = 0;
for (const p of pages) { const t = p.html.match(/<title>([^<]+)<\/title>/)?.[1]; if (titles.has(t)) dupTitle++; titles.add(t); }
ok(dupTitle === 0, `title 重複 ${dupTitle} 個`);
console.log(`  canonical ${canons.size} 個，全部唯一`);

section("3 JSON-LD");
const TYPES = { poi: ["TouristAttraction", "Restaurant", "CafeOrCoffeeShop", "Bakery"], area: ["ItemList"], trip: ["ItemList"], list: ["ItemList"], privacy: ["WebPage"], terms: ["WebPage"] };
let ldCount = 0;
const ldBlocks = (p) => [...p.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
for (const p of pages) {
  const blocks = ldBlocks(p);
  ok(blocks.length === 2, `${p.rel} JSON-LD 應有 2 段，實為 ${blocks.length}`);
  for (const b of blocks) {
    let j; try { j = JSON.parse(b); } catch (e) { ok(false, `${p.rel} JSON-LD 無法解析`); continue; }
    ldCount++;
    ok(j["@context"] === "https://schema.org", `${p.rel} @context 錯`);
    if (j["@type"] === "BreadcrumbList") { ok(Array.isArray(j.itemListElement) && j.itemListElement.length >= 2 && j.itemListElement.every((x) => x.name && x.item?.startsWith(SITE)), `${p.rel} BreadcrumbList 欄位缺`); continue; }
    ok(TYPES[kind(p)].includes(j["@type"]), `${p.rel} @type ${j["@type"]} 不合`);
    ok(j.name && j.url === SITE + p.path, `${p.rel} name 或 url 缺`);
    if (kind(p) === "poi") {
      ok(j.address?.["@type"] === "PostalAddress" && j.address.streetAddress && j.address.addressCountry === "TW" && j.address.addressRegion && j.address.addressLocality, `${p.rel} address 缺`);
      ok(typeof j.geo?.latitude === "number" && typeof j.geo?.longitude === "number", `${p.rel} geo 缺`);
      ok(j.description, `${p.rel} description 缺`);
      ok(!("telephone" in j) && !("priceRange" in j), `${p.rel} 出現不該有的 telephone 或 priceRange`);
    } else if (kind(p) === "privacy" || kind(p) === "terms") {
      ok(j.description && j.inLanguage === (isEn(p) ? "en" : "zh-Hant-TW"), `${p.rel} WebPage 缺 description 或 inLanguage`);
    } else ok(Array.isArray(j.itemListElement) && j.itemListElement.length === j.numberOfItems && j.itemListElement.every((x) => x.name && x.url?.startsWith(SITE)), `${p.rel} ItemList 缺項`);
  }
}
console.log(`  JSON-LD ${ldCount} 段，全部可解析`);

section("4 站內連結");
const exists = (path) => {
  const q = path.split(/[?#]/)[0];
  if (q === "/") return existsSync(join(DIST, "index.html"));
  const f = join(DIST, decodeURIComponent(q));
  return q.endsWith("/") ? existsSync(join(f, "index.html")) : existsSync(f) && statSync(f).isFile();
};
let linkN = 0, broken = 0;
const checkLinks = (rel, html) => {
  for (const m of html.matchAll(/(href|src|content)="([^"]+)"/g)) {
    let u = m[2].replace(/&amp;/g, "&");
    if (u.startsWith(SITE)) u = u.slice(SITE.length) || "/";
    else if (!u.startsWith("/") || u.startsWith("//")) continue;
    if (m[1] === "content" && !m[2].startsWith(SITE)) continue;
    linkN++;
    if (!exists(u)) { broken++; ok(false, `${rel} 斷鏈 ${u}`); }
  }
};
for (const p of pages) checkLinks(p.rel, p.html);
checkLinks("/index.html", readFileSync(join(DIST, "index.html"), "utf8"));
ok(broken === 0, `斷鏈 ${broken}`);
console.log(`  檢查 ${linkN} 個站內連結，斷鏈 ${broken}`);
for (const p of pages.filter((x) => kind(x) === "poi")) {
  const id = p.path.match(/\/poi\/(kh-\d+)/)[1];
  const want = `/?poi=${id}${isEn(p) ? "&amp;lang=en" : ""}`;
  ok(p.html.includes(`class="btn" href="${want}"`), `${p.rel} 3D 地圖按鈕不對`);
}

section("5 sitemap");
const sm = readFileSync(join(DIST, "sitemap.xml"), "utf8");
const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
ok(locs.length === pages.length + 1, `sitemap ${locs.length} 筆，應為 ${pages.length + 1}`);
ok(new Set(locs).size === locs.length, "sitemap 有重複網址");
for (const l of locs) ok(l.startsWith(SITE) && exists(l.slice(SITE.length) || "/"), `sitemap 網址無對應檔：${l}`);
ok((sm.match(/xhtml:link/g) || []).length === locs.length * 3, "每個網址應有 3 個 hreflang");
for (const f of ["robots.txt", "llms.txt", "llms-full.txt", "og-image.png", "seo.css"]) ok(existsSync(join(DIST, f)), `缺 ${f}`);
// 3D 失敗退路用的 id -> slug 對照：每筆景點都在，且指向存在的中英文景點頁
const pp = existsSync(join(DIST, "poi-paths.json")) ? JSON.parse(readFileSync(join(DIST, "poi-paths.json"), "utf8")) : {};
ok(Object.keys(pp).length === seed.length, "poi-paths.json 筆數與 seed 不符");
ok(seed.every((p) => pp[p.id] && existsSync(join(DIST, "poi", pp[p.id], "index.html")) && existsSync(join(DIST, "en", "poi", pp[p.id], "index.html"))), "poi-paths.json 的 slug 缺中文或英文景點頁");
const robots = existsSync(join(DIST, "robots.txt")) ? readFileSync(join(DIST, "robots.txt"), "utf8") : "";
ok(/User-agent: \*\s+Allow: \//.test(robots) && !/Disallow: \//.test(robots) && robots.includes(`Sitemap: ${SITE}/sitemap.xml`), "robots.txt 內容不對");
console.log(`  sitemap ${locs.length} 筆 = 頁數 ${pages.length} + 首頁 1`);
// 審核後台（維護者 2026-11-25 由 /admin/ 改名為 /admcenter/）要被打包、有 noindex，且後台路徑不得出現在 sitemap、llms 檔、SEO 頁與任何公開 JS
const ADMIN_DIR = "admcenter";
ok(existsSync(join(DIST, ADMIN_DIR, "index.html")) && existsSync(join(DIST, "js", "admin.js")), `dist 缺少 /${ADMIN_DIR}/index.html 或 js/admin.js`);
ok(!existsSync(join(DIST, "admin")), "dist 不得再有舊的 /admin/ 資料夾");
if (existsSync(join(DIST, ADMIN_DIR, "index.html"))) ok(/<meta name="robots" content="noindex/.test(readFileSync(join(DIST, ADMIN_DIR, "index.html"), "utf8")), `/${ADMIN_DIR}/ 缺少 noindex meta`);
const adminRe = /\/adm(in|center)\b(?!\.)/;
ok(!adminRe.test(sm), "sitemap 不得收錄後台");
for (const f of ["llms.txt", "llms-full.txt"]) if (existsSync(join(DIST, f))) ok(!adminRe.test(readFileSync(join(DIST, f), "utf8")), `${f} 不得出現後台路徑`);
ok(!pages.some((p) => adminRe.test(p.path) || adminRe.test(p.html)), "SEO 頁不得出現後台路徑");
const leakJs = readdirSync(join(DIST, "js")).filter((f) => f.endsWith(".js") && readFileSync(join(DIST, "js", f), "utf8").includes(ADMIN_DIR));
ok(leakJs.length === 0, `公開 JS 不得寫出後台路徑：${leakJs.join("、")}`);

section("6 slug");
const slugs = pages.filter((p) => kind(p) === "poi" && !isEn(p)).map((p) => p.path.match(/\/poi\/([^/]+)\//)[1]);
ok(new Set(slugs).size === slugs.length && slugs.length === seed.length, "景點 slug 不唯一或數量不符");
ok(slugs.every((s) => /^kh-\d+(-[a-z0-9]+)*$/.test(s) && s.length <= 60), "slug 格式或長度不合");
const areaSlugs = pages.filter((p) => kind(p) === "area" && !isEn(p)).map((p) => p.path.match(/\/area\/([^/]+)\//)[1]);
ok(new Set(areaSlugs).size === areaSlugs.length, "區 slug 不唯一");
console.log(`  景點 slug ${slugs.length} 個唯一、區 slug ${areaSlugs.length} 個唯一，最長 ${Math.max(...slugs.map((s) => s.length))} 字`);

section("7 營業時間一致");
let parsedN = 0, alwaysN = 0, partialN = 0, unknownN = 0;
for (const p of pages.filter((x) => kind(x) === "poi")) {
  const id = p.path.match(/\/poi\/(kh-\d+)/)[1];
  const h = hours[id];
  let ld = {};
  try { ld = JSON.parse(ldBlocks(p)[0]); } catch (e) { /* 第 3 項已回報 */ }
  if (h.status === "parsed") {
    parsedN++;
    const got = [...p.html.matchAll(/data-day="(\d)" data-slots="([^"]*)"/g)].map((m) => [Number(m[1]), m[2]]);
    ok(got.length === 7, `${p.rel} 應有 7 天`);
    for (const [d, s] of got) ok(s === h.week[d].map((x) => x.join("-")).join(","), `${p.rel} 週 ${d} 時段不一致`);
    const nSlots = h.week.reduce((n, d) => n + d.length, 0);
    const ldDays = (ld.openingHoursSpecification || []).reduce((n, s) => n + s.dayOfWeek.length, 0);
    ok(ldDays === nSlots, `${p.rel} JSON-LD 營業時段數 ${ldDays} 與資料 ${nSlots} 不符`);
  } else if (h.status === "always") {
    alwaysN++;
    ok(p.html.includes('data-hours="always"') && !!ld.openingHoursSpecification, `${p.rel} always 顯示不對`);
  } else {
    ok(!ld.openingHoursSpecification, `${p.rel} 非 parsed 卻有 openingHoursSpecification`);
    ok(!/data-day=/.test(p.html), `${p.rel} 非 parsed 卻列出每日時段`);
    if (h.status === "partial") { partialN++; ok(p.html.includes(isEn(p) ? "Some hours still to be confirmed" : "部分時間待確認"), `${p.rel} partial 缺標示`); }
    else { unknownN++; ok(p.html.includes(isEn(p) ? "Opening hours to be confirmed" : "營業時間待確認"), `${p.rel} unknown 缺標示`); }
  }
}
const expParsed = Object.values(hours).filter((h) => h.status === "parsed").length * 2;
ok(parsedN === expParsed, `parsed 頁數 ${parsedN}，資料應為 ${expParsed}`);
console.log(`  parsed ${parsedN} 頁（資料 ${expParsed / 2} 筆乘中英）逐日比對；always ${alwaysN}、partial ${partialN}、unknown ${unknownN} 頁標示檢查`);

section("8 輸出中不得有 null、undefined、NaN");
let bad = 0;
const scan = (rel, t) => {
  const body = t.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "");
  if (/\b(null|undefined|NaN)\b/.test(body) || /\[object Object\]/.test(body)) { bad++; ok(false, `${rel} 含 null/undefined/NaN`); }
};
for (const p of pages) { scan(p.rel, p.html); if (/"[^"]*":(null|NaN|undefined)/.test(ldBlocks(p).join(""))) ok(false, `${p.rel} JSON-LD 含 null`); }
for (const f of ["llms.txt", "llms-full.txt", "sitemap.xml"]) if (existsSync(join(DIST, f))) scan(f, readFileSync(join(DIST, f), "utf8"));
ok(bad === 0, "有頁面含 null/undefined/NaN");
const full = existsSync(join(DIST, "llms-full.txt")) ? statSync(join(DIST, "llms-full.txt")).size : 0;
ok(full > 0 && (readFileSync(join(DIST, "llms-full.txt"), "utf8").match(/^## /gm) || []).length === seed.length, `llms-full.txt 應有 ${seed.length} 筆`);
console.log(`  llms-full.txt ${(full / 1024).toFixed(0)} KB（2 MB 上限：${full < 2 * 1048576 ? "未超過" : "超過"}）`);

section("9 隱私權政策與服務條款");
const LEGAL = ["privacy", "terms"];
const legalPages = pages.filter((p) => LEGAL.includes(kind(p)));
ok(legalPages.length === 4, `政策頁應有 4 頁，實為 ${legalPages.length}`);
for (const k of LEGAL) for (const lang of ["zh", "en"]) {
  const path = `${lang === "en" ? "/en" : ""}/${k}/`;
  const p = legalPages.find((x) => x.path === path);
  ok(!!p, `缺少 ${path}`);
  if (!p) continue;
  ok(p.html.includes(`<link rel="canonical" href="${SITE}${path}">`), `${path} canonical 不對`);
  ok(p.html.includes(`hreflang="zh-Hant-TW" href="${SITE}/${k}/"`) && p.html.includes(`hreflang="en" href="${SITE}/en/${k}/"`) && p.html.includes(`hreflang="x-default" href="${SITE}/${k}/"`), `${path} hreflang 互指不對`);
  ok(p.html.includes(`<html lang="${lang === "en" ? "en" : "zh-Hant"}">`), `${path} html lang 不對`);
  ok(locs.includes(SITE + path), `sitemap 未收錄 ${path}`);
  ok(/<div class="table-wrap"[^>]*><table>/.test(p.html) || k === "terms", `${path} 表格缺少可捲動容器`);
}
// llms.txt 連結
const llms = readFileSync(join(DIST, "llms.txt"), "utf8");
for (const k of LEGAL) ok(llms.includes(`${SITE}/${k}/`) && llms.includes(`${SITE}/en/${k}/`), `llms.txt 缺 ${k} 連結`);
// 頁尾連結：所有 SEO 頁（含政策頁自己）都要有同語言的隱私權政策與服務條款連結
let footN = 0;
for (const p of pages) {
  const pre = isEn(p) ? "/en" : "";
  const foot = p.html.slice(p.html.indexOf('<footer class="site">'));
  ok(foot.includes(`<a href="${pre}/privacy/">`) && foot.includes(`<a href="${pre}/terms/">`), `${p.rel} 頁尾缺隱私權政策或服務條款連結`);
  footN++;
}
console.log(`  ${footN} 個 SEO 頁頁尾皆有兩個連結`);
// 首頁頁尾與登入對話框
const home = readFileSync(join(DIST, "index.html"), "utf8");
ok(/<a href="\/privacy\/" data-en-href="\/en\/privacy\/" data-en="Privacy Policy">隱私權政策<\/a>/.test(home), "首頁頁尾缺隱私權政策連結");
ok(/<a href="\/terms\/" data-en-href="\/en\/terms\/" data-en="Terms of Service">服務條款<\/a>/.test(home), "首頁頁尾缺服務條款連結");
const authUi = readFileSync(join(ROOT, "web", "js", "auth-ui.js"), "utf8");
const consent = authUi.slice(authUi.indexOf("function consentNote()"), authUi.indexOf("// ── 登入 ──"));
ok(consent.includes('"/en/terms/"') && consent.includes('"/terms/"') && consent.includes('"/en/privacy/"') && consent.includes('"/privacy/"') && !/innerHTML/.test(consent), "登入對話框同意文字連結不對或用了 innerHTML");

// 中文正文與定稿逐字一致：資料檔必須等於定稿文件中對應段落（位元組相同，僅去除結尾空白）
// 定稿文件只在私人 repo 有（公開版不附 doc/），不存在時略過逐字比對
const docPath = join(ROOT, "doc", "privacy-terms-20261029.md");
const hasDoc = existsSync(docPath);
if (!hasDoc) console.log("  略過：定稿文件不存在（公開版不附），不做與定稿的逐字比對");
const doc = hasDoc ? readFileSync(docPath, "utf8").replace(/\r\n/g, "\n") : "";
const grab = (startHeading) => { const a = doc.indexOf(startHeading); const b = doc.indexOf("\n---", a); return doc.slice(a, b).trim(); };
const srcOf = (k, lang) => readFileSync(join(ROOT, "data", "legal", `${k}.${lang}.md`), "utf8").replace(/\r\n/g, "\n");
const docPart = { privacy: grab("### 高雄旅遊美食地圖 隱私權政策"), terms: grab("### 高雄旅遊美食地圖 服務條款") };
let diffChars = 0;
for (const k of hasDoc ? LEGAL : []) {
  const a = srcOf(k, "zh").trim(), b = docPart[k];
  const same = a === b;
  if (!same) { let i = 0; while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++; diffChars += Math.max(1, Math.abs(a.length - b.length)); console.log(`  ${k} 與定稿首個差異位置 ${i}`); }
  ok(same, `data/legal/${k}.zh.md 與定稿不一致`);
}
// 頁面正文（去標籤）等於來源去 Markdown 標記後的文字（忽略空白）
const strip = (md) => md.split("\n").filter((l) => !/^\|[\s|:-]+\|$/.test(l)).map((l) => l.replace(/^#{3,4} /, "").replace(/^- /, "").replace(/^\|/, "").replace(/\|$/, "").replace(/\|/g, "")).join("").replace(/`/g, "").replace(/\s+/g, "");
const dec = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
let pageDiff = 0;
for (const k of LEGAL) for (const lang of ["zh", "en"]) {
  const p = legalPages.find((x) => x.path === `${lang === "en" ? "/en" : ""}/${k}/`);
  if (!p) continue;
  const art = p.html.match(/<article class="legal">([\s\S]*?)<\/article>/)?.[1] ?? "";
  const text = dec(art.replace(/<[^>]+>/g, "")).replace(/\s+/g, "");
  const same = text === strip(srcOf(k, lang));
  if (!same) pageDiff++;
  ok(same, `${p.rel} 頁面正文與來源檔不一致`);
}
console.log(`  中文資料檔與定稿比對：差異 ${diffChars} 處；4 個頁面正文與來源檔比對：差異 ${pageDiff} 處`);
// 英文版結構與中文對齊（標題、段落、清單、表格列數與欄數），並保留 cookie 名稱、email、網址與數字
const sig = (md) => md.trim().split("\n").filter((l) => l.trim() && !/^\|[\s|:-]+\|$/.test(l)).map((l) => (l.startsWith("|") ? `T${l.split("|").length}` : l.startsWith("#### ") ? "H2" : l.startsWith("### ") ? "H1" : l.startsWith("- ") ? "L" : "P"));
const tokens = (md, en) => (en ? md.replace(/October/g, "10").replace(/December/g, "12") : md).match(/`[^`]+`|[\w.-]+@[\w.-]+|https?:\/\/[^\s)]+|[a-z0-9-]+\.\d+\.xyz|\d+/g)?.sort().join(" ") ?? "";
for (const k of LEGAL) {
  const zh = srcOf(k, "zh"), en = srcOf(k, "en");
  const sz = sig(zh), se = sig(en);
  ok(se[2] === "P" && /Chinese version prevails/.test(en.split("\n").filter((l) => l.trim())[2]), `${k}.en.md 第三段應為以中文版為準的聲明`);
  se.splice(2, 1);
  ok(sz.join() === se.join(), `${k} 英文版結構與中文版不一致`);
  const en2 = en.split("\n").filter((l) => !/Chinese version prevails/.test(l)).join("\n");
  ok(tokens(zh, false) === tokens(en2, true), `${k} 英文版的代碼、email、網址或數字與中文版不一致`);
}

console.log(`\n${fails === 0 ? "全部通過" : `失敗 ${fails} 項`}（${checks} 項檢查）`);
process.exit(fails === 0 ? 0 : 1);
