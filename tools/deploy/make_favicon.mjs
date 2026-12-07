// 產生 web/favicon.ico（16、32、48 三種尺寸，PNG 內嵌）：天空藍圓角底、粉彩浮島加一枚地圖釘，呼應網站的浮島地圖風格。零依賴，可重跑。
// 用法：node tools/deploy/make_favicon.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "favicon.ico");
const SS = 4; // 每像素取 SS x SS 個子取樣抗鋸齒

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const SKY = hex("#cfe9ee");
const GRASS = hex("#a8d8a0");
const ROCK = hex("#e8b89a");
const PIN = hex("#ff7a8a");
const WHITE = hex("#fffaf2");

// 單位座標 0..1 的圖層，後面的蓋住前面的
const inRound = (x, y) => {
  const r = 0.22;
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inEllipse = (x, y, cx, cy, rx, ry) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
const layers = [
  [SKY, (x, y) => inRound(x, y)],
  [ROCK, (x, y) => y >= 0.56 && y <= 0.86 && Math.abs(x - 0.5) <= 0.34 * (1 - (y - 0.56) / 0.3 * 0.85) && inRound(x, y)],
  [GRASS, (x, y) => inEllipse(x, y, 0.5, 0.56, 0.36, 0.17)],
  [WHITE, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.15, 0.15)],
  [PIN, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.115, 0.115) || (y > 0.33 && y < 0.5 && Math.abs(x - 0.5) <= 0.115 * (1 - (y - 0.33) / 0.17))],
  [WHITE, (x, y) => inEllipse(x, y, 0.5, 0.33, 0.045, 0.045)],
];

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sj = 0; sj < SS; sj++) {
        for (let si = 0; si < SS; si++) {
          const x = (i + (si + 0.5) / SS) / size;
          const y = (j + (sj + 0.5) / SS) / size;
          let c = null;
          for (const [col, test] of layers) if (test(x, y)) c = col;
          if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
        }
      }
      const o = (j * size + i) * 4;
      if (a) { px[o] = Math.round(r / a); px[o + 1] = Math.round(g / a); px[o + 2] = Math.round(b / a); }
      px[o + 3] = Math.round((a / (SS * SS)) * 255);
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
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 位元深度
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const sizes = [16, 32, 48];
const images = sizes.map((s) => png(s, render(s)));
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
writeFileSync(OUT, Buffer.concat([head, ...dir, ...images]));
console.log(`favicon.ico 完成：${sizes.join("、")} px，${offset} 位元組`);
