// 中性品牌圖產生器（第 6 階段步驟 1，計畫 2.2 節）：依品牌色現場產生新城市站台的 7 個圖示檔，純圖形、無文字、零依賴、輸出可重現。
// 用法：node tools/platform/make_brand.mjs --color <#rrggbb> --out <目錄>
// 輸出（路徑與 web/ 相同）：favicon.ico（16、32、48）、img/logo-132.png、img/logo.png、img/icon-192.png、img/icon-512.png、img/apple-touch-icon.png、og-image.png（1200x630）。
// PNG 與 ICO 的編碼沿用 tools/deploy/make_favicon.mjs 的寫法（該檔不修改）。
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));
const WHITE = hex("#fffaf2");
const BLACK = [0, 0, 0];

const inRound = (x, y) => {
  const r = 0.22;
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inEllipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;

// 浮島圖形（單位座標 0..1，後面的蓋住前面的）：岩底、草地（品牌色）、白底圓、釘身、釘孔
function islandLayers(color) {
  const grass = color;
  const rock = mix(color, BLACK, 0.45);
  const pin = mix(color, BLACK, 0.2);
  return [
    [rock, (x, y) => y >= 0.56 && y <= 0.86 && Math.abs(x - 0.5) <= 0.34 * (1 - ((y - 0.56) / 0.3) * 0.85)],
    [grass, (x, y) => inEllipse(x, y, 0.5, 0.56, 0.36, 0.17)],
    [WHITE, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.15, 0.15)],
    [pin, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.115, 0.115) || (y > 0.33 && y < 0.5 && Math.abs(x - 0.5) <= 0.115 * (1 - (y - 0.33) / 0.17))],
    [WHITE, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.045, 0.045)],
  ];
}

// 圖示：圓角天空底（品牌色淡化）加浮島；外側透明
function iconPainter(color) {
  const sky = mix(color, WHITE, 0.78);
  const layers = [[sky, inRound], ...islandLayers(color).map(([c, t]) => [c, (x, y) => t(x, y) && inRound(x, y)])];
  return (x, y) => {
    let c = null;
    for (const [col, test] of layers) if (test(x, y)) c = col;
    return c;
  };
}

// 分享圖：滿版天空漸層，浮島置中（以高度為單位長度）
function ogPainter(color, w, h) {
  const top = mix(color, WHITE, 0.55);
  const bottom = mix(color, WHITE, 0.9);
  const layers = islandLayers(color);
  const side = (w - h) / 2;
  return (x, y) => {
    let c = mix(top, bottom, y);
    const ux = (x * w - side) / h;
    if (ux >= 0 && ux <= 1) for (const [col, test] of layers) if (test(ux, y)) c = col;
    return c;
  };
}

function render(w, h, painter) {
  const ss = Math.max(w, h) <= 200 ? 4 : 2;
  const px = Buffer.alloc(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sj = 0; sj < ss; sj++) {
        for (let si = 0; si < ss; si++) {
          const c = painter((i + (si + 0.5) / ss) / w, (j + (sj + 0.5) / ss) / h);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
        }
      }
      const o = (j * w + i) * 4;
      if (a) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); }
      px[o + 3] = Math.round((a / (ss * ss)) * 255);
    }
  }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
};
function png(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // 位元深度
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

function ico(images, sizes) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(1, 2); // type = icon
  head.writeUInt16LE(sizes.length, 4);
  let offset = 6 + 16 * sizes.length;
  const dir = sizes.map((s, i) => {
    const e = Buffer.alloc(16);
    e[0] = s;
    e[1] = s;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(images[i].length, 8);
    e.writeUInt32LE(offset, 12);
    offset += images[i].length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...images]);
}

export const BRAND_FILES = ["favicon.ico", "img/logo-132.png", "img/logo.png", "img/icon-192.png", "img/icon-512.png", "img/apple-touch-icon.png", "og-image.png"];

// 回傳 Map(相對路徑 → Buffer)；color 須為 #rrggbb，同色輸出逐位元組相同
export function renderBrandAssets({ color }) {
  if (typeof color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new Error(`品牌色須為 #rrggbb：${color}`);
  const c = hex(color.toLowerCase());
  const icon = iconPainter(c);
  const sq = (n) => png(n, n, render(n, n, icon));
  const out = new Map();
  const sizes = [16, 32, 48];
  out.set("favicon.ico", ico(sizes.map(sq), sizes));
  out.set("img/logo-132.png", sq(132));
  out.set("img/logo.png", sq(512));
  out.set("img/icon-192.png", sq(192));
  out.set("img/icon-512.png", sq(512));
  out.set("img/apple-touch-icon.png", sq(180));
  out.set("og-image.png", png(1200, 630, render(1200, 630, ogPainter(c, 1200, 630))));
  return out;
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const color = get("--color");
  const outDir = get("--out");
  if (!color || !outDir) { console.error("用法：node tools/platform/make_brand.mjs --color <#rrggbb> --out <目錄>"); return 2; }
  let files;
  try { files = renderBrandAssets({ color }); } catch (e) { console.error(e.message); return 1; }
  for (const [rel, buf] of files) {
    const p = join(outDir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, buf);
  }
  console.log(`品牌圖完成：${files.size} 檔，色 ${color}，輸出 ${outDir}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
