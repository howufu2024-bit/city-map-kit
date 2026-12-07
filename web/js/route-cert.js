// 路線證書的 canvas 繪製與分享：一條路線一張 1080×1350 PNG（品牌、路線名、完成日期、暱稱、各站已蓋的章與站名、網址）。
// 版面計算在 route-cert-core.js；對話框畫面在 stamps.js。暱稱只畫在圖上，不存、不傳。
import { EN, vText as V } from "./i18n.js";
import { SITE_URL } from "./config.js";
import { stampGlyph } from "./icons.js";
import { visitDateText, stampColor } from "./visits-core.js";
import { CERT_W as W, CERT_H as H, routeCertLayout, wrapName, fitFontPx, routeCertFileName } from "./route-cert-core.js";

const FONT = `"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", "Heiti TC", sans-serif`;
const INK = "#4a3b35";
const MUTED = "#6d5a50";
const PINK = "#d9577a";
// 時段標記字：中文單字、英文單一大寫字母（與 visits-ui.js 的章圖一致）
const SLOT_MARK = { breakfast: ["早", "B"], lunch: ["午", "L"], afternoon: ["茶", "T"], dinner: ["晚", "D"], night: ["夜", "N"] };

const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(String(c)) ? c : "#e0517a");
const rgba = (hex, a) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

const loadImg = (src) =>
  new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("image"));
    im.src = src;
  });

// 到場章（與網頁上的章圖同形：雙圈加打勾，座標系 64×64），中心 (cx, cy)、邊長 size，稍微傾斜；有時段標記時右下角加小圓章
function drawVisitStamp(g, cx, cy, size, routeColor, slot, glyph = null) {
  const color = stampColor(routeColor); // 與網頁集章冊同一函式：白色圖示對比至少 3:1
  const k = size / 64;
  g.save();
  g.translate(cx, cy);
  g.rotate((-6 * Math.PI) / 180);
  g.scale(k, k);
  g.translate(-32, -32);
  g.beginPath();
  g.arc(32, 32, 29, 0, Math.PI * 2);
  g.fillStyle = rgba(color, 0.12);
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = color;
  g.stroke();
  g.beginPath();
  g.arc(32, 32, 23, 0, Math.PI * 2);
  g.lineWidth = 1.5;
  g.setLineDash([3, 3]);
  g.globalAlpha = 0.7;
  g.stroke();
  g.setLineDash([]);
  g.globalAlpha = 1;
  g.lineCap = "round";
  g.lineJoin = "round";
  if (glyph) {
    // 中心為路線色實心圓加分類圖示（與網頁章圖同比例：圓 r 21、圖示 45.6 / 64），右上角小勾徽記
    g.beginPath();
    g.arc(32, 32, 21, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.drawImage(glyph, 9.2, 9.2, 45.6, 45.6);
    g.beginPath();
    g.arc(51, 13, 9, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = "#fffaf2";
    g.stroke();
    g.beginPath();
    g.moveTo(46.5, 13.2);
    g.lineTo(49.7, 16.4);
    g.lineTo(54.9, 10.4);
    g.lineWidth = 3;
    g.strokeStyle = "#fff";
    g.stroke();
  } else {
    g.beginPath();
    g.moveTo(19.5, 33.5);
    g.lineTo(28, 42);
    g.lineTo(44.5, 23.5);
    g.lineWidth = 6;
    g.stroke();
  }
  g.restore();
  if (slot && SLOT_MARK[slot]) {
    const r = Math.max(size * 0.19, 20);
    const bx = cx + size * 0.38;
    const by = cy + size * 0.38;
    const night = slot === "night";
    g.beginPath();
    g.arc(bx, by, r + 3, 0, Math.PI * 2);
    g.fillStyle = "#fffaf2";
    g.fill();
    g.beginPath();
    g.arc(bx, by, r, 0, Math.PI * 2);
    g.fillStyle = night ? "#3d3a6b" : "#ffe08a";
    g.fill();
    g.fillStyle = night ? "#ffe08a" : "#6d4c12";
    g.font = `900 ${Math.round(r * 1.15)}px ${FONT}`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(SLOT_MARK[slot][EN ? 1 : 0], bx, by + 1);
    g.textBaseline = "alphabetic";
  }
}

// 畫出一張路線證書。opts：{ name（路線名，依介面語言）, color, doneAt（完成時間 ms）, stops: [{ name, slot }]（只含已蓋章的站）, total（路線總站數）, nick }
// 回傳 canvas。Logo 載入失敗時改畫文字品牌名；canvas 不可用時丟出錯誤
export async function drawRouteCert(opts) {
  const { name, doneAt, stops, total, nick } = opts;
  const color = safeColor(opts.color);
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d");
  if (!g) throw new Error("canvas");
  try {
    await document.fonts?.ready;
  } catch {
    // 字型未就緒時用系統字型繼續畫
  }
  const logoP = loadImg("./img/logo.png").catch(() => null);
  // 分類圖示：每種分類載入一次（data URL 不污染 canvas）；載入失敗該分類退回勾勾圖案
  const glyphs = new Map();
  await Promise.all(
    [...new Set(stops.map((s) => s.category || "landmark"))].map(async (cat) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="192" height="192">${stampGlyph(cat)}</svg>`;
      glyphs.set(cat, await loadImg("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)).catch(() => null));
    })
  );

  // 底與雙線外框（框色用路線色）
  g.fillStyle = "#fffaf2";
  g.fillRect(0, 0, W, H);
  g.strokeStyle = color;
  g.lineWidth = 14;
  g.strokeRect(30, 30, W - 60, H - 60);
  g.lineWidth = 3;
  g.strokeRect(56, 56, W - 112, H - 112);
  g.textAlign = "center";
  g.textBaseline = "alphabetic";

  // 品牌：橫式 logo，載入失敗時畫文字
  const logo = await logoP;
  let y = 110;
  if (logo) {
    const lw = 520;
    const lh = Math.round((lw * logo.naturalHeight) / logo.naturalWidth);
    g.drawImage(logo, (W - lw) / 2, y, lw, lh);
    y += lh + 56;
  } else {
    g.fillStyle = INK;
    g.font = `900 46px ${FONT}`;
    g.fillText(V("certBrand"), W / 2, y + 60);
    y += 130;
  }
  g.fillStyle = PINK;
  g.font = `900 42px ${FONT}`;
  g.fillText(V("rcTitle"), W / 2, y);

  // 路線名：最多兩行，過長縮字
  g.fillStyle = INK;
  const maxW = W - 200;
  let px = EN ? 56 : 64;
  const measureAt = (p, t) => {
    g.font = `900 ${p}px ${FONT}`;
    return g.measureText(t).width;
  };
  px = fitFontPx(name, maxW * 2 - 40, measureAt, px, 40);
  g.font = `900 ${px}px ${FONT}`;
  const lines = wrapName(name, maxW, (t) => g.measureText(t).width, 2);
  y += px + 14;
  for (const ln of lines) {
    g.fillText(ln, W / 2, y);
    y += Math.round(px * 1.22);
  }
  y -= Math.round(px * 1.22) - 4;

  // 暱稱（有填才畫）、完成日期、進度
  if (nick) {
    y += 52;
    g.fillStyle = INK;
    const line = V("rcBy", { name: nick });
    const p2 = fitFontPx(line, W - 240, measureAt, 40, 24);
    g.font = `800 ${p2}px ${FONT}`;
    g.fillText(line, W / 2, y);
  }
  y += 48;
  g.fillStyle = MUTED;
  g.font = `700 32px ${FONT}`;
  g.fillText(V("rcDate", { date: visitDateText(doneAt) }) + `　·　` + V("stops", { done: stops.length, total }), W / 2, y);

  // 各站的章：只畫已蓋章的站，站名在章下方
  const box = { x: 110, y: y + 36, w: W - 220, h: H - 170 - (y + 36) };
  const lay = routeCertLayout(stops.length, box);
  const namePx = (lay.nameH >= 90 ? 30 : 26) - (EN ? 3 : 0);
  g.font = `800 ${namePx}px ${FONT}`;
  stops.forEach((s, i) => {
    const c = lay.cells[i];
    drawVisitStamp(g, c.cx, c.y + lay.size / 2, lay.size, color, s.slot, glyphs.get(s.category || "landmark"));
    g.fillStyle = INK;
    g.font = `800 ${namePx}px ${FONT}`;
    const colMax = Math.floor(box.w / 3 - 8);
    const nl = wrapName(s.name, colMax, (t) => g.measureText(t).width, 2);
    nl.forEach((ln, j) => g.fillText(ln, c.cx, c.y + lay.size + 12 + namePx + j * Math.round(namePx * 1.25)));
  });

  // 網址
  g.fillStyle = PINK;
  g.font = `900 34px ${FONT}`;
  g.fillText(V("certBrand"), W / 2, H - 112);
  g.fillStyle = MUTED;
  g.font = `700 28px ${FONT}`;
  g.fillText(SITE_URL, W / 2, H - 72);
  return cv;
}

export const canvasBlob = (cv) => new Promise((res) => cv.toBlob(res, "image/png"));

export function downloadBlob(blob, routeId) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = routeCertFileName(routeId);
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// 目前環境能不能用系統分享面板分享這張圖
export function canShareBlob(blob, routeId) {
  try {
    const file = new File([blob], routeCertFileName(routeId), { type: "image/png" });
    return !!navigator.canShare?.({ files: [file] }) && typeof navigator.share === "function";
  } catch {
    return false;
  }
}

// 分享：回傳 "shared"、"cancel"（使用者取消，不算錯誤）；其他錯誤丟出
export async function shareBlob(blob, routeId, title, text) {
  const file = new File([blob], routeCertFileName(routeId), { type: "image/png" });
  try {
    await navigator.share({ files: [file], title, text });
    return "shared";
  } catch (e) {
    if (e && e.name === "AbortError") return "cancel";
    throw e;
  }
}
