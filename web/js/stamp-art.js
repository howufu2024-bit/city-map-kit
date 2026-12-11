// N5 區章造型：38 枚章都由程式產生的 SVG 組成（圓章外圈、區特色圖示、區名），不使用任何外部圖檔。
// 顏色用 CSS 變數 --sc（章色），由 style.css 依「已得章或未得章」設定；圖示的淡色填滿用 class "f"。
// 圖示以 40 x 40 為座標系；沒有明確特色的區用通用圖案（星形、房屋）加區名。

import { CITY } from "./city.js";

const I = {
  lighthouse: `<path class="f" d="M15 36 18 12h4l3 24z"/><path d="M16 8h8v5h-8zM15 8l5-4 5 4M16.5 22h7M10 10h3M27 10h3M9 36h22"/>`,
  plane: `<path class="f" d="M20 4l3 11 13 7v3l-13-3-1 10 5 3v2l-7-1.5L13 37v-2l5-3-1-10L4 25v-3l13-7z"/>`,
  umbrella: `<path class="f" d="M4 22a16 16 0 0 1 32 0z"/><path d="M20 6v16M12 22 20 6l8 16M20 22v10a3 3 0 0 1-6 0"/>`,
  pagoda: `<path class="f" d="M10 14 20 6l10 8zM7 25l13-8 13 8z"/><path d="M13 25v11M27 25v11M5 36h30M17 36v-5h6v5"/>`,
  skyscraper: `<path class="f" d="M17 36V16L20 4l3 12v20z"/><path d="M12 36V23h5M23 23h5v13M8 36h24M20 20v12"/>`,
  warehouse: `<path class="f" d="M5 18 20 8l15 10v18H5z"/><path d="M15 36V26h10v10M5 18h30"/>`,
  mountain: `<path class="f" d="M3 33 15 11l7 12 4-6 11 16z"/><path d="M3 37h34"/>`,
  peaks: `<path class="f" d="M2 35 13 10l11 25zM16 35l11-19 11 19z"/>`,
  butterfly: `<g class="f"><path d="M20 20C12 4 3 10 7 20c2 5 9 4 13 0zM20 22c-6 2-10 10-5 12 4 1 5-6 5-12z"/><path d="M20 20c8-16 17-10 13 0-2 5-9 4-13 0zM20 22c6 2 10 10 5 12-4 1-5-6-5-12z"/></g><path d="M20 12v20M20 12l-3-5M20 12l3-5"/>`,
  spring: `<path class="f" d="M8 24h24c0 8-6 12-12 12S8 32 8 24z"/><path d="M14 18c-3-3 3-6 0-10M20 18c-3-3 3-6 0-10M26 18c-3-3 3-6 0-10"/>`,
  banana: `<path class="f" d="M10 6C6 22 14 34 32 32c2-3-1-4-4-4-10 0-14-8-12-20z"/>`,
  shell: `<path class="f" d="M20 6c12 0 16 12 10 22-6 8-20 6-22-4-2-10 6-16 14-12 6 4 4 12-2 12-4 0-4-6 0-6"/>`,
  tree: `<path class="f" d="M20 4l10 14h-6l9 10H7l9-10h-6z"/><path d="M20 28v8"/>`,
  roundtree: `<circle class="f" cx="20" cy="15" r="11"/><path d="M20 26v10M20 31l-5-4M20 29l5-4"/>`,
  drum: `<path class="f" d="M8 14a12 4 0 0 1 24 0v14a12 4 0 0 1-24 0z"/><ellipse cx="20" cy="14" rx="12" ry="4"/><path d="M6 6l10 6M34 6l-10 6"/>`,
  moon: `<path class="f" d="M26 6a14 14 0 1 0 8 22A11 11 0 0 1 26 6z"/><path d="M3 36q9-8 19 0t16 0"/>`,
  fruit: `<circle class="f" cx="20" cy="23" r="12"/><path d="M20 11c0-5 6-7 8-5-2 4-6 5-8 5z"/>`,
  jar: `<path class="f" d="M13 10h14v4c5 2 6 8 6 12 0 6-5 10-13 10S7 32 7 26c0-4 1-10 6-12z"/><path d="M11 10h18"/>`,
  chimney: `<path class="f" d="M5 36V20l10 6v-6l10 6V8h6v28z"/><path d="M5 36h30"/>`,
  fish: `<path class="f" d="M5 20C12 8 26 8 32 20 26 32 12 32 5 20z"/><path d="M32 20l5-7v14z"/><circle class="s" cx="12" cy="18" r="1.6"/>`,
  boat: `<path class="f" d="M5 26h30l-5 8H10z"/><path d="M20 6v20M20 8l10 14H20M3 37q4-3 8 0t8 0 8 0 8 0"/>`,
  tank: `<circle class="f" cx="20" cy="18" r="13"/><path d="M7 18h26M12 29l-3 8M28 29l3 8M20 31v6"/>`,
  bamboo: `<path class="f" d="M10 4h5v32h-5zM18 8h5v28h-5zM26 4h5v32h-5z"/><path d="M10 14h5M10 25h5M18 17h5M18 28h5M26 12h5M26 24h5"/>`,
  temple: `<path class="f" d="M4 17Q20 5 36 17z"/><path d="M9 17v17M31 17v17M5 34h30M15 34v-9h10v9"/>`,
  gate: `<path class="f" d="M6 36V16h28v20z"/><path d="M15 36V26a5 5 0 0 1 10 0v10M6 16v-5h6v5M17 16v-5h6v5M28 16v-5h6v5"/>`,
  pineapple: `<ellipse class="f" cx="20" cy="24" rx="9" ry="12"/><path d="M20 12 14 4M20 12V3M20 12l6-8M13 20l14 12M27 20 13 32"/>`,
  bird: `<path class="f" d="M5 24C12 14 22 16 26 22c4-8 9-8 10-6-3 2-4 6-6 10-6 8-18 8-25-2z"/><circle class="s" cx="27" cy="21" r="1.5"/>`,
  house: `<path class="f" d="M6 20 20 8l14 12v15H6z"/><path d="M16 35V26h8v9"/>`,
  lantern: `<rect class="f" x="12" y="10" width="16" height="22" rx="6"/><path d="M16 10V6h8v4M16 32v3h8v-3M20 10v22M20 35v3"/>`,
  coin: `<circle class="f" cx="20" cy="20" r="14"/><path d="M15 15h10v10H15z"/>`,
  container: `<g class="f"><rect x="5" y="24" width="14" height="9"/><rect x="21" y="24" width="14" height="9"/><rect x="13" y="14" width="14" height="9"/></g><path d="M3 37h34M30 6v8"/>`,
  star: `<path class="f" d="M20 5l4.5 10 10.5 1-8 7 2.5 11-9.5-5.5L10.5 34 13 23l-8-7 10.5-1z"/>`,
};

// 區名 → 圖示。有明確特色的區用特色圖示，其餘用通用圖案（star、house）
const BASE_ICON = {
  旗津區: "lighthouse", 小港區: "plane", 美濃區: "umbrella", 左營區: "pagoda", 苓雅區: "skyscraper", 鹽埕區: "warehouse",
  鼓山區: "mountain", 茂林區: "butterfly", 那瑪夏區: "peaks", 桃源區: "peaks", 六龜區: "spring", 旗山區: "banana",
  甲仙區: "shell", 杉林區: "tree", 楠梓區: "roundtree", 內門區: "drum", 田寮區: "moon", 燕巢區: "fruit", 岡山區: "jar",
  橋頭區: "chimney", 林園區: "chimney", 梓官區: "fish", 彌陀區: "fish", 茄萣區: "boat", 永安區: "tank", 路竹區: "bamboo",
  阿蓮區: "temple", 鳳山區: "gate", 大樹區: "pineapple", 鳥松區: "bird", 三民區: "house", 湖內區: "house", 新興區: "lantern",
  前金區: "coin", 前鎮區: "container", 大寮區: "star", 仁武區: "star", 大社區: "star",
};

// 城市設定的 stamps.icons（鍵為集章單位名、值為上面圖示代號）優先；沒有此設定的城市，結果與 BASE_ICON 相同
export const STAMP_ICON = { ...BASE_ICON, ...(CITY.stamps?.icons ?? {}) };

// 章色（依區名順序輪流取色）
export function stampColor(index, palette) {
  return palette[index % palette.length];
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// label：章上的區名（中文去掉「區」，英文用短名）
export function stampSvg(district, label) {
  const icon = I[STAMP_ICON[district]] ?? I.star;
  const n = [...label].length;
  const size = n <= 3 ? 17 : n <= 5 ? 14 : n <= 7 ? 12 : 10;
  return (
    `<svg class="stamp-svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false">` +
    `<circle cx="50" cy="50" r="46" fill="none" stroke="var(--sc)" stroke-width="3"/>` +
    `<circle cx="50" cy="50" r="40" fill="none" stroke="var(--sc)" stroke-width="1.2" stroke-dasharray="3 3"/>` +
    `<g transform="translate(30 17) scale(1)" fill="none" stroke="var(--sc)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${icon}</g>` +
    `<text x="50" y="${n <= 3 ? 82 : 81}" text-anchor="middle" font-size="${size}" font-weight="900" fill="var(--sc)" stroke="none" letter-spacing="1">${esc(label)}</text>` +
    `</svg>`
  );
}
