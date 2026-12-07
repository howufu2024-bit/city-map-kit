// 串門子名片（設計見 doc/design-chuanmenzi-20261116.md 第四節）：建置時產生 dist/.well-known/khmap-card.json。
// 欄位來源盡量讀現有設定，只有名片專屬的值放在這裡：
//   site_url   tools/seo/build_pages.mjs 的 SITE（網站網址的唯一來源）
//   api_url    site.config.json 的 api（資料代理網址）
//   name.zh    web/manifest.webmanifest 的 name
//   color      site.config.json 的 brand.color（等於 web/js/config.js 的 UI_COLORS.peach）
//   poi_count  data/poi/seed.json 的筆數
//   lat、lng   site.config.json 的 card.center（web/js/config.js 的 CHUANMENZI.center 引用同一份）
//   name.en、city  site.config.json 的 name.en、city
// 格式與驗證規則見 worker/src/visit.js 的 parseCard；名冊端用同一份規則檢查。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CARD_PROTOCOL = "khmap-visit/1";
export const CARD_RELATIVE_PATH = ".well-known/khmap-card.json";

// 名片規則本體（正式站的 buildCard 與城市套件 cloud.mjs 序 9 共用）：site 是 site.config、manifest 是 manifest.webmanifest、seed 是 seed.json 的內容
export function buildCardFromParts({ site, manifest, seed }, siteUrl) {
  if (!Array.isArray(seed) || seed.length === 0) throw new Error("名片：seed.json 不是有內容的陣列");
  const apiUrl = site.api;
  const color = site.brand?.color;
  const lat = Number(site.card?.center?.lat);
  const lng = Number(site.card?.center?.lng);
  if (typeof apiUrl !== "string" || !/^https:\/\//.test(apiUrl)) throw new Error("名片：site.config.json 的 api 不是 https 網址");
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error("名片：site.config.json 的 brand.color 不合法");
  if (!(lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180)) throw new Error("名片：site.config.json 的 card.center 經緯度不合法");
  if (typeof manifest.name !== "string" || !manifest.name) throw new Error("名片：manifest 沒有 name");
  return {
    protocol: CARD_PROTOCOL,
    site_url: siteUrl,
    api_url: apiUrl,
    name: { zh: manifest.name, en: site.name.en },
    city: site.city,
    lat,
    lng,
    color: color.toLowerCase(),
    poi_count: seed.length,
    kind: "travel-map", // 協定選填欄位（設計 4.4）：本站是旅遊地圖
  };
}

export function buildCard(root, siteUrl) {
  const site = JSON.parse(readFileSync(join(root, "site.config.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(root, "web", "manifest.webmanifest"), "utf8"));
  const seed = JSON.parse(readFileSync(join(root, "data", "poi", "seed.json"), "utf8"));
  return buildCardFromParts({ site, manifest, seed }, siteUrl);
}

// 名片檔的序列化格式（兩處共用，確保位元組一致）
export const cardText = (card) => JSON.stringify(card, null, 2) + "\n";

export function writeCard(root, dist, siteUrl) {
  const card = buildCard(root, siteUrl);
  const file = join(dist, CARD_RELATIVE_PATH);
  mkdirSync(join(dist, ".well-known"), { recursive: true });
  writeFileSync(file, cardText(card));
  return { file, card };
}
