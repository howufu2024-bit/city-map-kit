// 產生 SEO 靜態頁（零依賴）：景點頁、區頁、行程頁、文字版目錄、sitemap.xml、robots.txt、llms.txt、llms-full.txt。
// 由 tools/deploy/build_dist.mjs 在最後呼叫；也可單獨執行：node tools/seo/build_pages.mjs（需先有 dist/）。
// 網址：中文在根目錄（/poi/、/area/、/trip/、/list/、/privacy/、/terms/），英文在 /en/ 下，結構相同。
// 隱私權政策與服務條款的內容來源是 data/legal/{privacy,terms}.{zh,en}.md（簡化 Markdown：標題、段落、清單、表格、行內程式碼）。
// lastmod 與資料更新日一律用「建置日」（台北時區），不用 git 日期（資料檔有未提交修改時 git 日期不準）。
// 資料沒有的欄位一律省略，不捏造。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CITY } from "../../web/js/city.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DIST = join(ROOT, "dist");
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const siteCfg = readJson("site.config.json"); // 站台身分單一來源
// 城市設定：名稱、區名英文、行政區後綴來自 web/js/city.js 的 CITY；SEO 專用文案（首頁描述）讀城市包設定的 seo 區段
const cityRel = process.env.CITY_DIR ? relative(ROOT, resolve(ROOT, process.env.CITY_DIR)) : "cities/" + siteCfg.id;
const cityCfg = readJson(cityRel + "/city.config.json");
const CITY_ZH = siteCfg.city.zh; // 站台設定的城市短名，組句用
const CITY_EN = siteCfg.city.en;
const DNAME_EN = CITY.names_en.districts; // 區名 → 英文短名
const SFX_EN = CITY.admin.district_suffix_en; // 英文行政區後綴（含前置空格，可為空字串）
export const SITE = siteCfg.url.replace(/\/$/, "");
export const CITY_CFG = cityCfg; // build_dist 讀 seo.renamed 用
// 頁尾版權連結：cities/<基準城市>/city.config.json 的 seo.footer_copy = { zh, en, href }；未設時省略該連結與其前的分隔點
const footerCopy = cityCfg.seo?.footer_copy;

// ---------- 資料 ----------
const seed = readJson("data/poi/seed.json");
const poiEn = readJson("data/poi/poi-en.json").items;
const hours = readJson("data/poi/hours.json").items;
const trips = readJson("data/itineraries.json").itineraries;
const stationEn = new Map(readJson("data/geo/stations-core.geojson").features.map((f) => [f.properties.ref, f.properties["name:en"]]));

const i18nSrc = readFileSync(join(ROOT, "web/js/i18n.js"), "utf8");
const CATEGORY_EN = Object.fromEntries([...i18nSrc.match(/export const CATEGORY_EN = \{([\s\S]*?)\};/)[1].matchAll(/(\w+): "([^"]+)"/g)].map((m) => [m[1], m[2]]));
const cfgSrc = readFileSync(join(ROOT, "web/js/config.js"), "utf8");
const CATEGORY_ZH = Object.fromEntries([...cfgSrc.match(/export const CATEGORY_ZH = \{([\s\S]*?)\};/)[1].matchAll(/(\w+): "([^"]+)"/g)].map((m) => [m[1], m[2]]));
// i18n.js 的 CATEGORY_MORE：城市包另有的類別（transport）的 [中文, 英文] 名
const catMore = i18nSrc.match(/const CATEGORY_MORE = \{([\s\S]*?)\};/);
if (catMore) for (const m of catMore[1].matchAll(/(\w+): \["([^"]+)", "([^"]+)"\]/g)) {
  CATEGORY_ZH[m[1]] ??= m[2];
  CATEGORY_EN[m[1]] ??= m[3];
}

// ---------- 工具 ----------
export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const slugify = (s) => String(s ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
const jsonLd = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")}</script>`;
const trunc = (s, n) => { const a = [...String(s).replace(/\s+/g, " ").trim()]; return a.length <= n ? a.join("") : a.slice(0, n - 1).join("") + "…"; };
const truncEn = (s, n) => {
  s = String(s).replace(/\s+/g, " ").trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  return cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : cut.length).replace(/[ ,;:.]+$/, "") + "…";
};
const buildDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date());
const write = (rel, text) => { const p = join(DIST, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };

// ---------- 文字（中英）----------
const T = {
  zh: {
    siteName: siteCfg.name.zh, siteSub: siteCfg.name.sub, htmlLang: "zh-Hant", ogLocale: "zh_TW", sep: "｜",
    view3d: "在 3D 地圖中查看", home: "首頁", map: "3D 地圖", list: "文字版目錄", switchTo: "English",
    hl: "重點", info: "基本資訊", address: "地址", hours: "營業時間", station: "最近車站", sources: "資料來源", nearby: "同區其他景點與美食",
    district: "行政區", category: "分類", kind: { spot: "景點", food: "美食" },
    hoursUnknown: "營業時間待確認", hoursPartial: "部分時間待確認", hoursOriginal: "原文", hoursNote: "備註", hoursClosed: "休息", hoursAlways: "全天營業",
    nextDay: "隔日", wd: ["週一", "週二", "週三", "週四", "週五", "週六", "週日"],
    walk: (m, d) => `步行約 ${m} 分鐘，距離約 ${d} 公尺`, stationSuffix: "站",
    areaTitle: (n) => `${n}景點與美食`, areaH1: (n) => `${n}景點與美食`, areaLead: (n, s, f) => `${CITY.name}${n}共收錄 ${s} 個景點與 ${f} 家美食。`,
    spots: "景點", foods: "美食", allAreas: "全部行政區", allTrips: "一日行程", poiCount: (n) => `${n} 筆`,
    tripSuffix: `${CITY_ZH}一日遊行程`, audience: "適合對象", suggestDays: "建議出遊日", total: "全程約", totalUnit: "分鐘", startEnd: "出發與收尾",
    stops: "行程站序", stopNo: "站", arrive: "建議抵達", stay: "停留", min: "分鐘", transport: "交通方式", meal: "餐點", tip: "提醒", hoursStat: "營業時間", hoursConfirmed: "已確認", hoursUnconf: "營業時間未確認",
    from: "出發", modes: { walk: "步行", metro: "捷運", lrt: "輕軌", ferry: "渡輪", drive: "開車", bus: "公車", hsr: "高鐵" },
    meals: { breakfast: "早餐", lunch: "午餐", dinner: "晚餐", snack: "點心" },
    estimate: "交通與停留時間皆為估計。", unmatched: "備註", tripSources: "行程參考來源",
    listTitle: "文字版目錄", listH1: `${siteCfg.name.zh}：文字版目錄`,
    listLead: "不用 3D 地圖也能瀏覽：依行政區與一日行程列出全部景點與美食。",
    footList: "文字版目錄", osm: "地圖資料 © OpenStreetMap 貢獻者", dataNote: "營業時間以店家公告為準，標示「待確認」者尚未查到可靠公告。",
    descDefault: `${CITY_ZH}景點與美食資訊`, min3d: "3D 地圖",
    homeDesc: cityCfg.seo.home_desc.zh,
    privacy: "隱私權政策", terms: "服務條款", tableLabel: "表格，可左右捲動",
    legalDesc: { privacy: `${siteCfg.name.zh}的隱私權政策：說明蒐集哪些個人資料、用途、保存期間，以及你可以行使的權利。`, terms: `${siteCfg.name.zh}的服務條款：服務內容、資訊僅供參考、帳號、投稿內容、禁止行為、責任限制與管轄法院。` },
  },
  en: {
    siteName: siteCfg.name.en, siteSub: siteCfg.name.sub, htmlLang: "en", ogLocale: "en_US", sep: " | ",
    view3d: "View on the 3D map", home: "Home", map: "3D map", list: "Text directory", switchTo: "中文",
    hl: "Highlights", info: "Details", address: "Address", hours: "Opening hours", station: "Nearest station", sources: "Sources", nearby: "More in the same district",
    district: "District", category: "Category", kind: { spot: "Sight", food: "Food" },
    hoursUnknown: "Opening hours to be confirmed", hoursPartial: "Some hours still to be confirmed", hoursOriginal: "Original text (Chinese)", hoursNote: "Note", hoursClosed: "Closed", hoursAlways: "Open 24 hours",
    nextDay: "next day", wd: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    walk: (m, d) => `about ${m} min walk, ${d} m away`, stationSuffix: " Station",
    areaTitle: (n) => `Sights and food in ${n}${SFX_EN}`, areaH1: (n) => `Sights and food in ${n}${SFX_EN}`, areaLead: (n, s, f) => `${s} sights and ${f} food places in ${n}${SFX_EN}, ${CITY_EN}.`,
    spots: "Sights", foods: "Food", allAreas: "All districts", allTrips: "One-day itineraries", poiCount: (n) => `${n} places`,
    tripSuffix: `${CITY_EN} one-day itinerary`, audience: "Best for", suggestDays: "Suggested days", total: "Total about", totalUnit: "minutes", startEnd: "Start and finish",
    stops: "Stops in order", stopNo: "Stop", arrive: "Arrive", stay: "Stay", min: "min", transport: "Getting there", meal: "Meal", tip: "Tip", hoursStat: "Hours", hoursConfirmed: "Confirmed", hoursUnconf: "Hours unconfirmed",
    from: "Start", modes: { walk: "Walk", metro: "Metro", lrt: "Light rail", ferry: "Ferry", drive: "Drive", bus: "Bus", hsr: "High-speed rail" },
    meals: { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snack" },
    estimate: "Travel and stay times are all estimates.", unmatched: "Note", tripSources: "Itinerary references",
    listTitle: "Text directory", listH1: `${siteCfg.name.en}: text directory`,
    listLead: "Browse without the 3D map: every sight and food place listed by district and by one-day itinerary.",
    footList: "Text directory", osm: "Map data © OpenStreetMap contributors", dataNote: "Opening hours follow what each place announces; items marked as to be confirmed have no reliable announcement yet.",
    descDefault: `${CITY_EN} sights and food`, min3d: "3D map",
    homeDesc: cityCfg.seo.home_desc.en,
    privacy: "Privacy Policy", terms: "Terms of Service", tableLabel: "Table, scrolls sideways",
    legalDesc: { privacy: `Privacy Policy of the ${siteCfg.name.en}: what personal data is collected, why, how long it is kept, and the rights you may exercise.`, terms: `Terms of Service of the ${siteCfg.name.en}: the service, information for reference only, accounts, submitted content, prohibited conduct, limitation of liability and jurisdiction.` },
  },
};

// ---------- 資料整理 ----------
const mkPrefix = (lang) => (lang === "en" ? "/en" : "");
const pois = seed.map((p) => {
  const e = poiEn[p.id] || {};
  const nameEn = e.name_en || p.name_en || p.name;
  const base = slugify(nameEn);
  const room = 60 - p.id.length - 1;
  const tail = base ? "-" + base.slice(0, room).replace(/-+$/, "") : "";
  return { ...p, nameEn, summaryEn: e.summary_en || p.summary, highlightsEn: e.highlights_en?.length ? e.highlights_en : [], slug: p.id + tail, h: hours[p.id] };
});
const byId = new Map(pois.map((p) => [p.id, p]));
const districts = [...new Set(pois.map((p) => p.district))];
const areaSlug = (d) => DNAME_EN[d].toLowerCase();
for (const d of districts) if (!DNAME_EN[d]) throw new Error(`缺區英文名：${d}`);
const dName = (d, lang) => (lang === "en" ? DNAME_EN[d] : d);
const dFull = (d, lang) => (lang === "en" ? DNAME_EN[d] + SFX_EN : d);
const pName = (p, lang) => (lang === "en" ? p.nameEn : p.name);
const pSummary = (p, lang) => (lang === "en" ? p.summaryEn : p.summary);
const pHl = (p, lang) => (lang === "en" ? p.highlightsEn : p.highlights) || [];
const catName = (c, lang) => (lang === "en" ? CATEGORY_EN[c] : CATEGORY_ZH[c]) || c;

const url = {
  poi: (p, lang) => `${mkPrefix(lang)}/poi/${p.slug}/`,
  area: (d, lang) => `${mkPrefix(lang)}/area/${areaSlug(d)}/`,
  trip: (t, lang) => `${mkPrefix(lang)}/trip/${t.id}/`,
  list: (lang) => `${mkPrefix(lang)}/list/`,
  legal: (k, lang) => `${mkPrefix(lang)}/${k}/`,
  map: (id, lang) => `/?poi=${encodeURIComponent(id)}${lang === "en" ? "&lang=en" : ""}`,
  home: (lang) => (lang === "en" ? "/?lang=en" : "/"),
};
const abs = (path) => SITE + path;
const OTHER = { zh: "en", en: "zh" };

// ---------- 營業時間 ----------
const fmtTime = (t) => { const [h, m] = t.split(":").map(Number); return h >= 24 && !(h === 24 && m === 0) ? `${String(h - 24).padStart(2, "0")}:${String(m).padStart(2, "0")}` : t; };
const slotText = (s, L) => `${s[0]}–${fmtTime(s[1])}${Number(s[1].split(":")[0]) >= 24 && s[1] !== "24:00" ? `（${L.nextDay}）` : ""}`;
const rawSlots = (day) => day.map((s) => `${s[0]}-${s[1]}`).join(",");
const DOW = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const ldTime = (t) => { const [h, m] = t.split(":").map(Number); if (h === 24 && m === 0) return "23:59"; return `${String(h % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`; };
const hoursStructured = (h) => h && (h.status === "parsed" || h.status === "always");
function openingSpec(h) {
  const groups = new Map();
  h.week.forEach((day, i) => day.forEach((s) => { const k = s.join("-"); if (!groups.has(k)) groups.set(k, { s, days: [] }); groups.get(k).days.push(DOW[i]); }));
  return [...groups.values()].map((g) => ({ "@type": "OpeningHoursSpecification", dayOfWeek: g.days, opens: ldTime(g.s[0]), closes: ldTime(g.s[1]) }));
}
function hoursHtml(p, L, lang) {
  const h = p.h;
  if (!h || h.status === "unknown") {
    const unknown = `<p class="muted">${esc(L.hoursUnknown)}</p>`;
    // unknown 但有原文（例如整修中、暫停開放）：附上原文，與網站詳情卡一致
    return typeof h?.src === "string" && h.src ? `${unknown}<p>${esc(L.hoursOriginal)}：${esc(h.src)}</p>` : unknown;
  }
  if (h.status === "partial") {
    return `<p><span class="tag warn">${esc(L.hoursPartial)}</span></p><p>${esc(L.hoursOriginal)}：${esc(h.src ?? "")}</p>`;
  }
  if (h.status === "always") return `<p data-hours="always">${esc(L.hoursAlways)}</p>`;
  const rows = h.week.map((day, i) => `<li data-day="${i}" data-slots="${esc(rawSlots(day))}"><b>${esc(L.wd[i])}</b> ${day.length ? esc(day.map((s) => slotText(s, L)).join("、")) : `<span class="muted">${esc(L.hoursClosed)}</span>`}</li>`);
  // F45：note 是 parse_hours 無法結構化的片段，常被頓號或逗號切斷；改附營業時間原文（中文頁）
  const note = lang === "zh" && h.note && typeof h.src === "string" && h.src ? `<p class="muted">${esc(L.hoursOriginal)}：${esc(h.src)}</p>` : "";
  return `<ul class="hours" data-hours="parsed">${rows.join("")}</ul>${note}`;
}

// ---------- 頁面外框 ----------
function altLinks(paths) {
  // paths: { zh, en } 兩語言對應路徑（含 query）；x-default 指中文
  return [["zh-Hant-TW", paths.zh], ["en", paths.en], ["x-default", paths.zh]].map(([l, u]) => `<link rel="alternate" hreflang="${l}" href="${esc(abs(u))}">`).join("\n");
}
function page({ lang, path, alt, title, desc, body, ld, ogType = "website" }) {
  const L = T[lang];
  const copyLink = footerCopy && footerCopy.href && footerCopy[lang] ? `<span aria-hidden="true">・</span><a href="${esc(footerCopy.href)}" target="_blank" rel="noopener">${esc(footerCopy[lang])}</a>` : "";
  const canon = abs(path);
  const switchHref = alt[OTHER[lang]];
  return `<!doctype html>
<html lang="${L.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#fffaf2">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canon)}">
${altLinks(alt)}
<meta property="og:site_name" content="${esc(L.siteName)}">
<meta property="og:type" content="${ogType}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canon)}">
<meta property="og:image" content="${SITE}/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="${L.ogLocale}">
<meta property="og:locale:alternate" content="${T[OTHER[lang]].ogLocale}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${SITE}/og-image.png">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="apple-touch-icon" href="/img/apple-touch-icon.png">
<link rel="stylesheet" href="/seo.css">
${ld.map(jsonLd).join("\n")}
</head>
<body>
<header class="site">
  <a class="brand" href="${url.home(lang)}"><span class="mark" aria-hidden="true"></span><span><b>${esc(L.siteName)}</b><small>${L.siteSub.replace("&", "&amp;")}</small></span></a>
  <nav aria-label="${lang === "en" ? "Site" : "網站"}">
    <a href="${url.home(lang)}">${esc(L.map)}</a>
    <a href="${url.list(lang)}">${esc(L.list)}</a>
    <a href="${esc(switchHref)}" hreflang="${lang === "zh" ? "en" : "zh-Hant-TW"}" lang="${lang === "zh" ? "en" : "zh-Hant"}">${esc(L.switchTo)}</a>
  </nav>
</header>
<main>
${body}
</main>
<footer class="site">
  <p><a href="${url.list(lang)}">${esc(L.footList)}</a><span aria-hidden="true">・</span><a href="${url.legal("privacy", lang)}">${esc(L.privacy)}</a><span aria-hidden="true">・</span><a href="${url.legal("terms", lang)}">${esc(L.terms)}</a>${copyLink}<span aria-hidden="true">・</span><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">${esc(L.osm)}</a></p>
  <p class="muted">${esc(L.dataNote)}</p>
</footer>
</body>
</html>
`;
}
const crumbs = (lang, items) => `<nav class="crumbs" aria-label="breadcrumb">${items.map((c, i) => (c.path && i < items.length - 1 ? `<a href="${c.path}">${esc(c.name)}</a>` : `<span>${esc(c.name)}</span>`)).join('<span aria-hidden="true"> › </span>')}</nav>`;
const crumbLd = (items) => ({ "@context": "https://schema.org", "@type": "BreadcrumbList", itemListElement: items.map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.name, item: abs(c.path) })) });

// ---------- 景點頁 ----------
const FOOD_TYPE = { cafe: "CafeOrCoffeeShop", bakery: "Bakery" };
const CUISINE = new Set(["noodle", "rice", "seafood", "hotpot", "dessert", "ice", "breakfast", "snack"]);
const nearby = (p) => pois
  .filter((q) => q.district === p.district && q.id !== p.id)
  .map((q) => ({ q, d: (q.lat - p.lat) ** 2 + (q.lng - p.lng) ** 2 }))
  .sort((a, b) => a.d - b.d || (a.q.id < b.q.id ? -1 : 1))
  .slice(0, 6).map((x) => x.q);

function poiPage(p, lang) {
  const L = T[lang];
  const name = pName(p, lang);
  const path = url.poi(p, lang);
  const title = `${name}${L.sep}${dName(p.district, lang)}${L.sep}${L.siteName}`;
  const sum = pSummary(p, lang);
  const desc = lang === "en" ? truncEn(sum, 155) : trunc(sum, 120);
  const alt = { zh: url.poi(p, "zh"), en: url.poi(p, "en") };
  const areaItems = [
    { name: L.home, path: url.home(lang) },
    { name: dFull(p.district, lang), path: url.area(p.district, lang) },
    { name, path },
  ];
  const ld = {
    "@context": "https://schema.org",
    "@type": p.kind === "food" ? FOOD_TYPE[p.category] || "Restaurant" : "TouristAttraction",
    name, description: sum, url: abs(path), inLanguage: lang === "en" ? "en" : "zh-Hant-TW",
    address: { "@type": "PostalAddress", streetAddress: p.address, addressLocality: dName(p.district, lang), addressRegion: lang === "en" ? CITY.name_en : CITY.name, addressCountry: "TW" },
    geo: { "@type": "GeoCoordinates", latitude: p.lat, longitude: p.lng },
  };
  if (lang === "en" && p.name !== p.nameEn) ld.alternateName = p.name;
  if (lang === "zh" && p.nameEn && p.nameEn !== p.name) ld.alternateName = p.nameEn;
  if (p.kind === "food" && CUISINE.has(p.category)) ld.servesCuisine = catName(p.category, lang);
  if (p.kind === "spot" && (p.tags || []).includes("免費")) ld.isAccessibleForFree = true;
  if (hoursStructured(p.h)) ld.openingHoursSpecification = openingSpec(p.h);

  const hl = pHl(p, lang);
  const st = p.nearest_station;
  const stName = st ? (lang === "en" ? stationEn.get(st.ref) || st.name : st.name) + L.stationSuffix : "";
  const near = nearby(p);
  const body = `${crumbs(lang, areaItems)}
<article>
  <h1>${esc(name)}</h1>
  <p class="meta"><a href="${url.area(p.district, lang)}">${esc(dFull(p.district, lang))}</a><span class="pill">${esc(L.kind[p.kind])}</span><span class="pill alt">${esc(catName(p.category, lang))}</span></p>
  <p class="cta"><a class="btn" href="${esc(url.map(p.id, lang))}">${esc(L.view3d)}</a></p>
  <p class="lead">${esc(sum)}</p>
  ${hl.length ? `<h2>${esc(L.hl)}</h2>\n  <ul>${hl.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
  <h2>${esc(L.info)}</h2>
  <dl>
    <dt>${esc(L.address)}</dt><dd>${esc(p.address)}</dd>
    <dt>${esc(L.hours)}</dt><dd>${hoursHtml(p, L, lang)}</dd>
    ${st ? `<dt>${esc(L.station)}</dt><dd>${esc(stName)}（${esc(st.ref)}）${esc(L.walk(st.walk_min, st.distance_m))}</dd>` : ""}
  </dl>
  ${p.sources?.length ? `<h2>${esc(L.sources)}</h2>\n  <ul class="src">${p.sources.map((s) => `<li><a href="${esc(s.url)}" rel="nofollow noopener" target="_blank">${esc(s.title || s.url)}</a>${s.accessed ? ` <span class="muted">${esc(s.accessed)}</span>` : ""}</li>`).join("")}</ul>` : ""}
  ${near.length ? `<h2>${esc(L.nearby)}</h2>\n  <ul class="cols">${near.map((q) => `<li><a href="${url.poi(q, lang)}">${esc(pName(q, lang))}</a></li>`).join("")}</ul>` : ""}
</article>`;
  return page({ lang, path, alt, title, desc, body, ld: [ld, crumbLd(areaItems)] });
}

// ---------- 區頁 ----------
function areaPage(d, lang) {
  const L = T[lang];
  const path = url.area(d, lang);
  const list = pois.filter((p) => p.district === d);
  const spots = list.filter((p) => p.kind === "spot");
  const foods = list.filter((p) => p.kind === "food");
  const title = `${L.areaTitle(dName(d, lang))}${L.sep}${L.siteName}`;
  const desc = L.areaLead(dName(d, lang), spots.length, foods.length);
  const alt = { zh: url.area(d, "zh"), en: url.area(d, "en") };
  const items = [{ name: L.home, path: url.home(lang) }, { name: L.list, path: url.list(lang) }, { name: dFull(d, lang), path }];
  const ordered = [...spots, ...foods];
  const ld = {
    "@context": "https://schema.org", "@type": "ItemList", name: L.areaH1(dName(d, lang)), description: desc, url: abs(path), numberOfItems: ordered.length,
    itemListElement: ordered.map((p, i) => ({ "@type": "ListItem", position: i + 1, name: pName(p, lang), url: abs(url.poi(p, lang)) })),
  };
  const group = (title, arr) => (arr.length ? `<h2>${esc(title)}（${arr.length}）</h2>\n<ul class="cards">${arr.map((p) => `<li><a href="${url.poi(p, lang)}"><b>${esc(pName(p, lang))}</b></a><span class="pill alt">${esc(catName(p.category, lang))}</span><p>${esc(lang === "en" ? truncEn(pSummary(p, lang), 110) : trunc(pSummary(p, lang), 60))}</p></li>`).join("")}</ul>` : "");
  const body = `${crumbs(lang, items)}
<h1>${esc(L.areaH1(dName(d, lang)))}</h1>
<p class="lead">${esc(desc)}</p>
<p class="cta"><a class="btn" href="${url.home(lang)}">${esc(L.view3d)}</a></p>
${group(L.spots, spots)}
${group(L.foods, foods)}`;
  return page({ lang, path, alt, title, desc, body, ld: [ld, crumbLd(items)] });
}

// ---------- 行程頁 ----------
const tName = (t, lang) => (lang === "en" ? t.name_en : t.name);
function tripPage(t, lang) {
  const L = T[lang];
  const path = url.trip(t, lang);
  const name = tName(t, lang);
  const intro = lang === "en" ? t.intro_en : t.intro;
  const title = `${name}${L.sep}${L.tripSuffix}${L.sep}${L.siteName}`;
  const desc = lang === "en" ? truncEn(intro, 155) : trunc(intro, 120);
  const alt = { zh: url.trip(t, "zh"), en: url.trip(t, "en") };
  const items = [{ name: L.home, path: url.home(lang) }, { name: L.list, path: url.list(lang) }, { name, path }];
  const ld = {
    "@context": "https://schema.org", "@type": "ItemList", name, description: intro, url: abs(path), numberOfItems: t.schedule.length, itemListOrder: "https://schema.org/ItemListOrderAscending",
    itemListElement: t.schedule.map((s, i) => ({ "@type": "ListItem", position: i + 1, name: pName(byId.get(s.poi), lang), url: abs(url.poi(byId.get(s.poi), lang)) })),
  };
  const modeText = (f) => {
    const m = L.modes[f.mode] || f.mode;
    const label = lang === "en" ? f.label_en || f.label : f.label;
    return `${m}${f.min != null ? (lang === "en" ? ` ${f.min} min` : ` ${f.min} 分鐘`) : ""}${label ? (lang === "en" ? ` (${label})` : `（${label}）`) : ""}`;
  };
  const rows = t.schedule.map((s, i) => {
    const p = byId.get(s.poi);
    const tip = lang === "en" ? s.tip_en : s.tip;
    return `<li class="stop"><span class="no">${i + 1}</span><div>
  <h3><a href="${url.poi(p, lang)}">${esc(pName(p, lang))}</a></h3>
  <p><b>${esc(L.arrive)}</b> ${esc(s.arrive)}　<b>${esc(L.stay)}</b> ${s.stay} ${esc(L.min)}${s.meal ? `　<b>${esc(L.meal)}</b> ${esc(L.meals[s.meal] || s.meal)}` : ""}</p>
  <p><b>${esc(i === 0 ? L.from : L.transport)}</b> ${esc(modeText(s.from))}</p>
  ${tip ? `<p class="muted">${esc(L.tip)}：${esc(tip)}</p>` : ""}
  <p class="muted">${esc(L.hoursStat)}：${esc(s.hours === "confirmed" ? L.hoursConfirmed : L.hoursUnconf)}</p>
</div></li>`;
  });
  const aud = lang === "en" ? t.audience_en : t.audience;
  const wd = lang === "en" ? t.weekdays_note_en : t.weekdays_note;
  const un = lang === "en" ? t.unmatched_note_en : t.unmatched_note;
  const body = `${crumbs(lang, items)}
<h1>${esc(name)}</h1>
<p class="lead">${esc(intro)}</p>
<dl>
  ${aud ? `<dt>${esc(L.audience)}</dt><dd>${esc(aud)}</dd>` : ""}
  ${wd ? `<dt>${esc(L.suggestDays)}</dt><dd>${esc(wd)}</dd>` : ""}
  <dt>${esc(L.total)}</dt><dd>${t.minutes} ${esc(L.totalUnit)}（${esc(t.start)}–${esc(t.end)}）</dd>
</dl>
<p class="cta"><a class="btn" href="${url.home(lang)}">${esc(L.view3d)}</a></p>
<h2>${esc(L.stops)}</h2>
<ol class="stops">${rows.join("")}</ol>
<p class="muted">${esc(L.estimate)}${un ? ` ${esc(un)}` : ""}</p>
${t.sources?.length ? `<h2>${esc(L.tripSources)}</h2>\n<ul class="src">${t.sources.map((s) => `<li><a href="${esc(s.url)}" rel="nofollow noopener" target="_blank">${esc(lang === "en" ? s.name_en || s.name : s.name)}</a></li>`).join("")}</ul>` : ""}`;
  return page({ lang, path, alt, title, desc, body, ld: [ld, crumbLd(items)] });
}

// ---------- 目錄頁 ----------
function listPage(lang) {
  const L = T[lang];
  const path = url.list(lang);
  const alt = { zh: url.list("zh"), en: url.list("en") };
  const title = `${L.listTitle}${L.sep}${L.siteName}`;
  const cnt = (d) => pois.filter((p) => p.district === d).length;
  const sorted = [...districts].sort((a, b) => (lang === "en" ? DNAME_EN[a].localeCompare(DNAME_EN[b]) : a.localeCompare(b, "zh-Hant")));
  const items = [{ name: L.home, path: url.home(lang) }, { name: L.listTitle, path }];
  const ld = {
    "@context": "https://schema.org", "@type": "ItemList", name: L.listH1, description: L.listLead, url: abs(path),
    numberOfItems: districts.length + trips.length,
    itemListElement: [...sorted.map((d) => ({ name: dFull(d, lang), url: abs(url.area(d, lang)) })), ...trips.map((t) => ({ name: tName(t, lang), url: abs(url.trip(t, lang)) }))]
      .map((x, i) => ({ "@type": "ListItem", position: i + 1, ...x })),
  };
  const body = `${crumbs(lang, items)}
<h1>${esc(L.listH1)}</h1>
<p class="lead">${esc(L.listLead)}</p>
<p class="cta"><a class="btn" href="${url.home(lang)}">${esc(L.view3d)}</a></p>
<h2>${esc(L.allTrips)}（${trips.length}）</h2>
<ul class="cards">${trips.map((t) => `<li><a href="${url.trip(t, lang)}"><b>${esc(tName(t, lang))}</b></a><p>${esc(lang === "en" ? truncEn(t.intro_en, 120) : trunc(t.intro, 70))}</p></li>`).join("")}</ul>
<h2>${esc(L.allAreas)}（${districts.length}）</h2>
<ul class="cols wide">${sorted.map((d) => `<li><a href="${url.area(d, lang)}">${esc(dFull(d, lang))}</a> <span class="muted">${esc(L.poiCount(cnt(d)))}</span></li>`).join("")}</ul>`;
  return page({ lang, path, alt, title, desc: L.listLead, body, ld: [ld, crumbLd(items)] });
}

// ---------- 隱私權政策與服務條款頁 ----------
const LEGAL = ["privacy", "terms"];
export const legalSrc = (k, lang) => readFileSync(join(ROOT, "data", "legal", `${k}.${lang}.md`), "utf8");
const inlineMd = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>");
// 簡化 Markdown 轉 HTML：### 為頁面標題（h1），#### 為章節（h2），其餘為段落、無序清單、表格；回傳 { h1, html }
export function mdToHtml(src, L) {
  const lines = src.split(String.fromCharCode(10)).map((x) => x.replace(String.fromCharCode(13), ""));
  const out = []; let h1 = "", i = 0;
  const cells = (ln) => ln.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  while (i < lines.length) {
    const ln = lines[i];
    if (!ln.trim()) { i++; continue; }
    let m;
    if ((m = ln.match(/^### (.+)$/))) { h1 = m[1]; out.push(`<h1>${inlineMd(m[1])}</h1>`); i++; }
    else if ((m = ln.match(/^#### (.+)$/))) { out.push(`<h2>${inlineMd(m[1])}</h2>`); i++; }
    else if (ln.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) rows.push(lines[i++]);
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      out.push(`<div class="table-wrap" role="region" tabindex="0" aria-label="${esc(L.tableLabel)}"><table><thead><tr>${head.map((c) => `<th scope="col">${inlineMd(c)}</th>`).join("")}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inlineMd(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
    } else if (ln.startsWith("- ")) {
      const items = [];
      while (i < lines.length && lines[i].startsWith("- ")) items.push(lines[i++].slice(2));
      out.push(`<ul>${items.map((x) => `<li>${inlineMd(x)}</li>`).join("")}</ul>`);
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{3,4} |\||- )/.test(lines[i])) para.push(lines[i++]);
      out.push(`<p>${inlineMd(para.join(" "))}</p>`);
    }
  }
  return { h1, html: out.join("\n") };
}
function legalPage(k, lang) {
  const L = T[lang];
  const path = url.legal(k, lang);
  const { h1, html } = mdToHtml(legalSrc(k, lang), L);
  const title = `${L[k]}${L.sep}${L.siteName}`;
  const desc = L.legalDesc[k];
  const alt = { zh: url.legal(k, "zh"), en: url.legal(k, "en") };
  const items = [{ name: L.home, path: url.home(lang) }, { name: L[k], path }];
  const ld = { "@context": "https://schema.org", "@type": "WebPage", name: h1, description: desc, url: abs(path), inLanguage: lang === "en" ? "en" : "zh-Hant-TW", isPartOf: { "@type": "WebSite", name: L.siteName, url: SITE + "/", publisher: { "@type": "Organization", name: L.siteName, url: SITE + "/", logo: SITE + "/img/logo.png" } } };
  const body = `${crumbs(lang, items)}
<article class="legal">
${html}
</article>`;
  return page({ lang, path, alt, title, desc, body, ld: [ld, crumbLd(items)] });
}

// ---------- sitemap / robots / llms ----------
function sitemap(entries) {
  const xl = (alts) => alts.map(([l, u]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${esc(abs(u))}"/>`).join("\n");
  const rows = entries.map((e) => `  <url>\n    <loc>${esc(abs(e.path))}</loc>\n    <lastmod>${buildDate}</lastmod>\n${xl([["zh-Hant-TW", e.alt.zh], ["en", e.alt.en], ["x-default", e.alt.zh]])}\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${rows.join("\n")}\n</urlset>\n`;
}
const robots = () => `# 全部爬蟲（含 AI 引擎）一律開放\nUser-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`;

function llmsTxt() {
  const ar = (d) => `- [${d}](${abs(url.area(d, "zh"))}): ${pois.filter((p) => p.district === d).length} 筆景點與美食（English: ${abs(url.area(d, "en"))}）`;
  return `# ${siteCfg.name.zh}（${siteCfg.name.en}）

> ${CITY.name} ${CITY.admin.districts.length} 個行政區的景點與美食資料庫，共 ${pois.length} 筆（${pois.filter((p) => p.kind === "spot").length} 個景點、${pois.filter((p) => p.kind === "food").length} 家美食），搭配 3D 互動地圖、捷運輕軌與 ${trips.length} 條一日行程。有中文與英文版。

網站本體是 3D 地圖（${SITE}/），內容由瀏覽器繪製；以下靜態頁提供同一份資料的文字版。每個景點頁含簡介、重點、地址、營業時間、最近車站、資料來源與座標。

資料說明：
- 資料更新日：${buildDate}（建置日）。
- 營業時間：部分店家標示「營業時間待確認」或「部分時間待確認」，代表尚未查到可靠公告，請以店家公告為準。
- 交通與停留時間：一日行程中的交通時間與停留時間皆為估計值。
- 資料來源：各景點頁列出參考來源；地圖資料 © OpenStreetMap 貢獻者。

## 目錄
- [文字版目錄（中文）](${abs(url.list("zh"))}): 所有行政區與一日行程
- [Text directory (English)](${abs(url.list("en"))}): districts and itineraries in English
- [全部景點事實清單（Markdown）](${SITE}/llms-full.txt): ${pois.length} 筆景點與美食的名稱、地址、分類、簡介、營業時間

## 政策
- [隱私權政策](${abs(url.legal("privacy", "zh"))}): 蒐集哪些個人資料、用途、保存期間與你的權利（English: ${abs(url.legal("privacy", "en"))}）
- [服務條款](${abs(url.legal("terms", "zh"))}): 服務內容、資訊僅供參考、帳號、投稿內容與責任限制（English: ${abs(url.legal("terms", "en"))}）

## 一日行程
${trips.map((t) => `- [${t.name}](${abs(url.trip(t, "zh"))}): ${trunc(t.intro, 60)}（English: ${abs(url.trip(t, "en"))}）`).join("\n")}

## 行政區
${districts.map(ar).join("\n")}
`;
}
function hoursPlain(p) {
  const h = p.h;
  if (!h || h.status === "unknown") return typeof h?.src === "string" && h.src ? `營業時間待確認 / Hours to be confirmed；原文：${h.src}` : "營業時間待確認 / Hours to be confirmed";
  if (h.status === "partial") return `部分時間待確認 / Some hours to be confirmed；原文：${h.src ?? ""}`;
  if (h.status === "always") return "全天營業 / Open 24 hours";
  return h.week.map((day, i) => `${T.zh.wd[i]} ${day.length ? day.map((s) => `${s[0]}-${s[1]}`).join("、") : "休息"}`).join("；") + (h.note && typeof h.src === "string" && h.src ? `（原文：${h.src}）` : "");
}
function llmsFull() {
  const out = [`# ${siteCfg.name.zh}：全部景點與美食事實清單（${siteCfg.name.en}: full fact list）\n\n> ${pois.length} 筆。資料更新日 ${buildDate}。營業時間標示「待確認」者尚未查到可靠公告。網站：${SITE}/\n`];
  for (const p of pois) {
    const st = p.nearest_station;
    out.push(`## ${p.name} / ${p.nameEn}

- 區：${p.district}（${DNAME_EN[p.district]}${SFX_EN}）
- 類型：${T.zh.kind[p.kind]}（${catName(p.category, "zh")} / ${catName(p.category, "en")}）
- 地址：${p.address}
- 座標：${p.lat}, ${p.lng}
- 簡介：${p.summary}
- Summary: ${p.summaryEn}
- 營業時間：${hoursPlain(p)}
${st ? `- 最近車站：${st.name}（${st.ref}，步行約 ${st.walk_min} 分鐘）\n` : ""}- 頁面（中文）：${abs(url.poi(p, "zh"))}
- Page (English): ${abs(url.poi(p, "en"))}
`);
  }
  return out.join("\n");
}

// ---------- 主流程 ----------
export function buildSeoPages() {
  if (!existsSync(DIST)) throw new Error("找不到 dist/，請先建置");
  const entries = [{ path: "/", alt: { zh: "/", en: "/?lang=en" } }];
  let count = 0;
  const emit = (rel, html, path, alt) => { write(rel, html); count++; if (path) entries.push({ path, alt }); };
  for (const lang of ["zh", "en"]) {
    for (const p of pois) { const pt = url.poi(p, lang); emit(`${pt}index.html`.slice(1), poiPage(p, lang), pt, { zh: url.poi(p, "zh"), en: url.poi(p, "en") }); }
    for (const d of districts) { const pt = url.area(d, lang); emit(`${pt}index.html`.slice(1), areaPage(d, lang), pt, { zh: url.area(d, "zh"), en: url.area(d, "en") }); }
    for (const t of trips) { const pt = url.trip(t, lang); emit(`${pt}index.html`.slice(1), tripPage(t, lang), pt, { zh: url.trip(t, "zh"), en: url.trip(t, "en") }); }
    const pt = url.list(lang); emit(`${pt}index.html`.slice(1), listPage(lang), pt, { zh: url.list("zh"), en: url.list("en") });
    for (const k of LEGAL) { const lp = url.legal(k, lang); emit(`${lp}index.html`.slice(1), legalPage(k, lang), lp, { zh: url.legal(k, "zh"), en: url.legal(k, "en") }); }
  }
  // sitemap 只列「同一語言內可獨立索引」的網址：英文首頁 /?lang=en 與中文首頁同一份文件，不另列
  // 景點 id -> 頁面 slug 對照：3D 失敗退路（web/js/fallback.js）導向 /poi/<slug>/ 用，中英文頁共用同一個 slug
  write("poi-paths.json", JSON.stringify(Object.fromEntries(pois.map((p) => [p.id, p.slug]))));
  write("sitemap.xml", sitemap(entries));
  write("robots.txt", robots());
  write("llms.txt", llmsTxt());
  const full = llmsFull();
  write("llms-full.txt", full);
  console.log(`SEO 頁完成：${count} 頁（景點 ${pois.length * 2}、區 ${districts.length * 2}、行程 ${trips.length * 2}、目錄 2、政策 4），sitemap ${entries.length} 筆，llms-full.txt ${(Buffer.byteLength(full) / 1024).toFixed(0)} KB`);
  return { count, entries: entries.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildSeoPages();
