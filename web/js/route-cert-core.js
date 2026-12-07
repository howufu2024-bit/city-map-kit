// 路線證書的純函式（不碰 DOM、canvas、網路）：畫布尺寸、章格排列、站名折行與截斷、下載檔名。
// 由 tools/stamps/test_route_cert.mjs 在 node 下測試，由 route-cert.js 在瀏覽器使用。設計稿：doc/design-stamps-v2-20261030.md 第五節、第八節 F。

import { CITY } from "./city.js";

// Instagram 直式尺寸
export const CERT_W = 1080;
export const CERT_H = 1350;
export const CERT_COLS = 3;

// 章格排列：n 個章排成每列最多 3 個，最後一列置中。box：{ x, y, w, h } 為可用區；
// 章的邊長取「欄寬的 0.62、列高的 0.5、上限 190」的最小值；每格含章與其下方的站名區（nameH）。
// 回傳 { size, rowH, nameH, cells: [{ x, y, cx }] }，x、y 為章左上角，cx 為該格水平中心（站名置中用）；n 為 0 時 cells 為空
export function routeCertLayout(n, box, cols = CERT_COLS) {
  const count = Math.max(0, Math.floor(n) || 0);
  if (!count) return { size: 0, rowH: 0, nameH: 0, cells: [] };
  const rows = Math.ceil(count / cols);
  const colW = box.w / cols;
  const rowH = Math.min(box.h / rows, 330);
  const size = Math.floor(Math.min(colW * 0.62, rowH * 0.5, 190));
  const nameH = Math.floor(rowH - size - 18);
  const totalH = rowH * rows;
  const top = box.y + Math.max(0, (box.h - totalH) / 2);
  const cells = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? count - r * cols : cols;
    const c = i - r * cols;
    const left = box.x + (box.w - inRow * colW) / 2;
    const cx = left + colW * (c + 0.5);
    cells.push({ x: Math.round(cx - size / 2), y: Math.round(top + r * rowH + 6), cx: Math.round(cx) });
  }
  return { size, rowH, nameH, cells };
}

// 站名折行：最多 maxLines 行，每行寬度不超過 maxW（measure(字串) 回傳像素寬，由呼叫端提供 canvas measureText）。
// 逐字（以 Unicode 字元計）累積；英文優先在空白處斷行，無空白可斷時硬切。超過行數的部分在最後一行以「…」截斷，且加上「…」後仍不超寬。
const CLOSING = /^[）)」』】》〉，。、：；！？,.:;!?]$/;
export function wrapName(text, maxW, measure, maxLines = 2) {
  const chars = [...String(text ?? "").trim()];
  if (!chars.length) return [];
  const lines = [];
  let cur = "";
  let i = 0;
  while (i < chars.length && lines.length < maxLines) {
    const next = cur + chars[i];
    if (cur && measure(next) > maxW) {
      // 英文單字中間不硬切：回溯到最近的空白
      const sp = cur.lastIndexOf(" ");
      if (sp > 0 && chars[i] !== " " && lines.length < maxLines - 1) {
        lines.push(cur.slice(0, sp));
        cur = cur.slice(sp + 1) + chars[i];
      } else if (CLOSING.test(chars[i]) && [...cur].length > 1) {
        // 收尾標點不放行首：把上一個字一起帶到下一行
        const cc = [...cur];
        const carry = cc.pop();
        lines.push(cc.join("").trimEnd());
        cur = carry + chars[i];
      } else {
        lines.push(cur.trimEnd());
        cur = chars[i] === " " ? "" : chars[i];
      }
    } else {
      cur = next;
    }
    i++;
  }
  if (lines.length < maxLines) {
    if (cur.trim()) lines.push(cur.trim());
    return lines;
  }
  // 已滿行數：若還有剩餘字元，最後一行加「…」並縮到不超寬
  const rest = cur.length > 0 || i < chars.length;
  if (rest) {
    let last = [...lines[maxLines - 1]];
    while (last.length && measure(last.join("") + "…") > maxW) last.pop();
    lines[maxLines - 1] = last.join("").trimEnd() + "…";
  }
  return lines;
}

// 單行文字縮字：從 startPx 起每次減 1px，直到寬度不超過 maxW 或到 minPx。measureAt(px, 文字) 回傳寬度。回傳字級
export function fitFontPx(text, maxW, measureAt, startPx, minPx) {
  let px = startPx;
  while (px > minPx && measureAt(px, text) > maxW) px--;
  return px;
}

// 下載檔名：<城市 id>-route-<路線 id>.png（城市 id 見 CITY.id）；id 只留英數與連字號，其餘換成連字號，空值退回 route
export function routeCertFileName(routeId) {
  const id = String(routeId ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${CITY.id}-route-${id || "route"}.png`;
}

// 證書上的站點：依路線順序，只留已蓋章的站。visitOf(id) 回傳 { t, s } 或 null；nameOf(id) 回傳顯示名稱；catOf(id) 回傳景點分類（可省略）
export function certStops(route, visitOf, nameOf, catOf = () => "") {
  const out = [];
  for (const id of route.pois) {
    const v = visitOf(id);
    if (v) out.push({ id, name: nameOf(id), slot: v.s || "", category: catOf(id) || "" });
  }
  return out;
}
