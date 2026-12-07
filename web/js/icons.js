// 類別小圖示：每種類別一個內嵌 SVG（24 × 24），美食底色蜜桃粉、景點底色薄荷，不載入圖片或圖示字型。
import { FOOD_CATS } from "./i18n.js";

const W = "#fffaf3";
const INK = "#6d5a50";
const S = (d, c = INK, w = 1.6) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const F = (d, c) => `<path d="${d}" fill="${c}"/>`;

const GLYPH = {
  // 美食
  breakfast: `<ellipse cx="12" cy="12.6" rx="7" ry="5.4" fill="${W}"/><circle cx="12.8" cy="12.1" r="2.6" fill="#ffc94d"/>`,
  snack: F("M5 15.8c0-4.2 3.1-7.4 7-7.4s7 3.2 7 7.4z", W) + S("M9.3 10.2 10.6 12.6M12 9.2v3M14.7 10.2l-1.3 2.4", "#e2a58f", 1.3) + S("M4.5 16.6h15"),
  noodle: S("M9 11.2c.9-1.8-.6-3.1.4-5.2M12 11.2c.9-1.8-.6-3.1.4-5.2", "#f3c65e", 1.5) + S("M14.6 4.4 19 10.6", "#c98e5f", 1.4) + F("M4.4 11.6h15.2c-.4 4-3.6 6.4-7.6 6.4s-7.2-2.4-7.6-6.4z", "#ff9fb5"),
  rice: F("M6.4 11.6c0-3 2.5-5 5.6-5s5.6 2 5.6 5z", W) + F("M4.4 11.4h15.2c-.4 4-3.6 6.6-7.6 6.6s-7.2-2.6-7.6-6.6z", "#7fb2e5"),
  seafood: F("M3.8 12c3-4.6 9.2-4.6 12.2 0-3 4.6-9.2 4.6-12.2 0z", "#7fb2e5") + F("M15.6 12l4.6-3.4v6.8z", "#7fb2e5") + `<circle cx="7.8" cy="11.3" r="1" fill="${INK}"/>`,
  hotpot: S("M9 4.8c-.8 1 .8 1.8 0 2.9M12.4 4.4c-.8 1 .8 1.8 0 2.9M15.6 4.8c-.8 1 .8 1.8 0 2.9", "#c9b8ae", 1.3) + `<rect x="4.6" y="9.6" width="14.8" height="8" rx="3.4" fill="#ff8a7a"/>` + S("M3 11.4h1.8M19.2 11.4H21", "#ff8a7a", 2),
  dessert: F("M7.2 17.4h9.6l-1.6-7.2H8.8z", "#ffe08a") + F("M8.8 10.4h6.4c0-1.6-1.4-2.8-3.2-2.8s-3.2 1.2-3.2 2.8z", "#c98e5f") + S("M5 18.2h14"),
  ice: F("M6.2 13.2a5.8 5.8 0 0 1 11.6 0z", W) + F("M9.4 8.4c1.2-.6 2.8-.4 3.6.6-.8 1.4-1 2.6-.2 4.2H9.6c.6-1.8.4-3.2-.2-4.8z", "#ff9fb5") + F("M6.6 13.2h10.8l-2 5.2H8.6z", "#7fb2e5"),
  cafe: S("M9 4.6c-.7.9.7 1.6 0 2.6M12.2 4.6c-.7.9.7 1.6 0 2.6", "#c9b8ae", 1.3) + F("M5.6 9.4h10.4v4.4a4.2 4.2 0 0 1-4.2 4.2h-2a4.2 4.2 0 0 1-4.2-4.2z", W) + S("M16 10.8h1.2a2 2 0 0 1 0 4H16", INK, 1.5),
  drink: S("M13.4 3.6 12.6 9", "#ff8fab", 1.8) + F("M7.6 8.4h8.8l-1.3 10.4H8.9z", W) + `<g fill="${INK}"><circle cx="10.2" cy="16.4" r=".9"/><circle cx="12.4" cy="17" r=".9"/><circle cx="14" cy="15.8" r=".9"/></g>`,
  bakery: F("M4.8 13.6c0-3.2 3.2-5.6 7.2-5.6s7.2 2.4 7.2 5.6v3.6H4.8z", "#f3c65e") + S("M9 10.4 10 12.6M12.2 9.8l.9 2.4M15.2 10.4l.8 2.2", "#c98e5f", 1.3),
  restaurant: S("M8.4 4.8v14.4M6.4 4.8v4.2a2 2 0 0 0 4 0V4.8", INK, 1.6) + S("M16 19.2V4.8c-1.8 1-2.6 3.2-2.6 5.8 0 1.4.8 2 2.6 2", INK, 1.6),
  // 景點
  landmark: F("M12 4.4l2.2 4.6 5 .6-3.7 3.4 1 5-4.5-2.5-4.5 2.5 1-5-3.7-3.4 5-.6z", "#ffd36e"),
  museum: F("M4.6 9.4 12 5l7.4 4.4z", "#ff9fb5") + `<g fill="${W}"><rect x="6.4" y="10.4" width="2" height="6"/><rect x="11" y="10.4" width="2" height="6"/><rect x="15.6" y="10.4" width="2" height="6"/></g>` + S("M4.8 18.2h14.4"),
  art: F("M12 4.8c-4.4 0-7.6 3-7.6 6.9 0 3.4 2.8 5.9 5.6 5.9 1.4 0 1.6-1 1.2-2-.5-1.3.3-2.2 1.6-2.2h2c2.1 0 3.6-1.5 3.6-3.4 0-3-2.9-5.2-6.4-5.2z", W) + `<circle cx="8.6" cy="11" r="1.2" fill="#ff8fab"/><circle cx="11.2" cy="8.2" r="1.2" fill="#ffd36e"/><circle cx="14.8" cy="8.8" r="1.2" fill="#7fb2e5"/>`,
  park: `<rect x="11" y="13" width="2" height="6" rx="1" fill="#c98e5f"/><circle cx="12" cy="10.2" r="5.4" fill="#8fd18b"/>`,
  temple: F("M3.6 10.4c3-.4 5.6-2.4 8.4-5 2.8 2.6 5.4 4.6 8.4 5z", "#ff8a7a") + `<rect x="6.6" y="10.4" width="10.8" height="7.4" rx="1" fill="${W}"/>` + `<rect x="10.6" y="13" width="2.8" height="4.8" fill="#c98e5f"/>`,
  historic: F("M5.4 18.4V10.6a6.6 6.6 0 0 1 13.2 0v7.8h-3.8v-6a2.8 2.8 0 0 0-5.6 0v6z", "#e7a37f"),
  beach: F("M4.6 11.4a7.4 7.4 0 0 1 14.8 0z", "#ff9fb5") + S("M12 11.4v6", INK, 1.4) + S("M3.8 18.4c1.4-1.2 2.8-1.2 4.2 0s2.8 1.2 4.2 0 2.8-1.2 4.2 0 2.6 1.2 3.8 0", "#7fb2e5", 1.5),
  viewpoint: F("M3.6 18.4 9.4 9.2l3.4 5 2.2-3 5.4 7.2z", "#8fd18b") + `<circle cx="16.8" cy="6.8" r="2.2" fill="#ffd36e"/>`,
  market: `<rect x="5.6" y="11.4" width="12.8" height="7" rx="1" fill="${W}"/>` + F("M4.4 7.2h15.2l-1 4.2H5.4z", "#ff8fab") + S("M8.6 7.4 8.2 11.2M12 7.4v3.8M15.4 7.4l.4 3.8", W, 1.2),
  nightmarket: S("M12 3.8v2.4", INK, 1.4) + `<ellipse cx="12" cy="12" rx="5.2" ry="6" fill="#ff8a7a"/>` + S("M8 9.4h8M7.4 12h9.2M8 14.6h8", "#ffd36e", 1.1) + S("M12 18v2", INK, 1.4),
  shopping: F("M6 9h12l-1 9.6H7z", "#ffd36e") + S("M9.2 9V7.6a2.8 2.8 0 0 1 5.6 0V9", INK, 1.5),
  nature: F("M5.6 18.4c0-7.4 4.8-12.2 12.8-12.8.4 8-4.6 12.8-12.8 12.8z", "#8fd18b") + S("M6.6 17.4 13.4 10.6", W, 1.3),
};

const FOOD = new Set(FOOD_CATS);

// 類別圖示的內層 SVG（24 × 24 座標，不含底色方塊）；找不到類別時退回 landmark
export const categoryGlyph = (cat) => GLYPH[cat] ?? GLYPH.landmark;

export function categoryIcon(cat, cls = "ic") {
  const bg = FOOD.has(cat) ? "#ffe3ea" : "#d8f2ea";
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="7.5" fill="${bg}"/>${categoryGlyph(cat)}</svg>`;
}

// 介面用的小圖示
export const UI_ICON = {
  search: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.6" cy="10.6" r="6" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m15.2 15.2 4.4 4.4" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
  chevron: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5 12 15.5 18 9.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.6-4.6-7.6-10.2A4.3 4.3 0 0 1 12 7.4a4.3 4.3 0 0 1 7.6 2.4C19.6 15.4 12 20 12 20z" fill="var(--heart-fill, none)" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
  share: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.6 14.4l4.8-4.8M8.2 11.4 6.6 13a3.2 3.2 0 0 0 4.5 4.5l1.6-1.6M15.8 12.6l1.6-1.6a3.2 3.2 0 0 0-4.5-4.5l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8.5" y="8.5" width="10" height="10" rx="2.4" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M15.5 8.5V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6.5a2 2 0 0 0 2 2h1.5" fill="none" stroke="currentColor" stroke-width="1.9"/></svg>`,
  map: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.4-5.6-6.4-11a6.4 6.4 0 0 1 12.8 0c0 5.4-6.4 11-6.4 11z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.3" fill="currentColor"/></svg>`,
  dice: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="5" fill="none" stroke="currentColor" stroke-width="2"/><g fill="currentColor"><circle cx="9" cy="9" r="1.5"/><circle cx="15" cy="15" r="1.5"/><circle cx="15" cy="9" r="1.5"/><circle cx="9" cy="15" r="1.5"/><circle cx="12" cy="12" r="1.5"/></g></svg>`,
  stamp: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3.5h6l-.8 6.2c2.6.7 4.3 2 4.3 4.3v1.5H5.5V14c0-2.3 1.7-3.6 4.3-4.3z" fill="currentColor"/><rect x="4" y="17.2" width="16" height="3.3" rx="1.2" fill="currentColor" opacity="0.55"/></svg>`,
  help: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.2 9.2a2.9 2.9 0 1 1 4.2 2.6c-.9.5-1.4 1-1.4 2.1v.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.3" fill="currentColor"/></svg>`,
  train: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="12" height="13" rx="3.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6.5 11h11M9 20l1.5-3M15 20l-1.5-3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  route: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="18" r="2.4" fill="currentColor"/><circle cx="18" cy="6" r="2.4" fill="currentColor"/><path d="M8.2 17.4c4.4-.6 1.4-5.8 5.6-6.8 2.2-.5 3.2-1.6 3.6-2.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-dasharray="2.6 2.4"/></svg>`,
  back: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  ferry: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 14h16l-2.4 4.4H6.4z" fill="currentColor"/><rect x="8" y="8.6" width="8" height="5.4" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 5v3.6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
};

// 天氣圖示（晴、多雲、陰、雨、雷雨），粉彩配色
const SUN = `<circle cx="12" cy="12" r="4.4" fill="#ffc94d"/><g stroke="#ffc94d" stroke-width="2" stroke-linecap="round"><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.5 1.5M16.9 16.9l1.5 1.5M5.6 18.4l1.5-1.5M16.9 7.1l1.5-1.5"/></g>`;
const CLOUD = (c, dy = 0) => `<path d="M7.4 ${18 + dy}h9.8a3.6 3.6 0 0 0 .3-7.2 5 5 0 0 0-9.6-1A4.2 4.2 0 0 0 7.4 ${18 + dy}z" fill="${c}"/>`;
export const WEATHER_ICON = {
  sunny: `<svg viewBox="0 0 24 24" aria-hidden="true">${SUN}</svg>`,
  cloudy: `<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="translate(-3 -3) scale(.85)">${SUN}</g>${CLOUD("#f3f6fb", 1)}<path d="M7.4 19h9.8a3.6 3.6 0 0 0 .3-7.2 5 5 0 0 0-9.6-1A4.2 4.2 0 0 0 7.4 19z" fill="none" stroke="#b9c4d6" stroke-width="1.2"/></svg>`,
  overcast: `<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="translate(3 -4) scale(.8)">${CLOUD("#c9ced8")}</g>${CLOUD("#aeb6c4", 1)}</svg>`,
  rain: `<svg viewBox="0 0 24 24" aria-hidden="true">${CLOUD("#aeb6c4", -3)}<g stroke="#5fa8e6" stroke-width="1.9" stroke-linecap="round"><path d="M8.4 17.4 7.4 20M12.4 17.4l-1 2.6M16.4 17.4l-1 2.6"/></g></svg>`,
  storm: `<svg viewBox="0 0 24 24" aria-hidden="true">${CLOUD("#9aa3b4", -3)}<path d="M12.6 15.4 10 19.4h2.4l-1.2 3.4 3.6-4.8h-2.4l1.4-2.6z" fill="#ffd34e"/><g stroke="#5fa8e6" stroke-width="1.9" stroke-linecap="round"><path d="M7.6 17.4 6.8 19.6M17.2 17.4l-.8 2.2"/></g></svg>`,
};

// 章上的分類圖示：章中心是路線色實心圓，圖示裡原本的深褐線條與褐色改成淺色，才不會融進深色底（網頁集章冊與路線證書共用）
export const stampGlyph = (cat) => categoryGlyph(cat).replaceAll(INK, W).replaceAll("#c98e5f", "#f3d9c0");
