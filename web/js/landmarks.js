// 21 座精選地標：依 docs/landmarks/features.md 的外觀特徵建模（輪廓比例與顏色照參考照片，造型圓潤化）。
// 在 ±1.2 的設計空間建模（地面 y = 0，+z 朝南面向鏡頭），依 poi-scene.json 的 footprint 縮放；高度可超出 ±1.2。
// 只用零件庫的基本形；窗戶與燈用 glow 零件，夜晚發暖光。每個函式回傳模型高度。
import * as THREE from "three";
import { CLAY as C, FORMOSA_DOME } from "./config.js";
import { applyFloat, floatIsland } from "./engine/float.js";
import { MATSU } from "./landmarks-matsu.js";

const L85 = { glass: 0x3e9aa3, band: 0xa8e6e6, crown: 0x72c2ae };
const PAGODA = { body: 0xf6e2a0, eave: 0xc8743c, spire: 0x8a5a3c, column: 0xd9483b };

function tree(b, x, z, s = 1, col = C.leaf) {
  b.cyl(x, 0, z, 0.04 * s, 0.22 * s, C.trunk);
  b.leaf(x, 0.32 * s, z, 0.17 * s, col);
  b.leaf(x + 0.06 * s, 0.45 * s, z - 0.03 * s, 0.11 * s, col);
}

function pad(b, r, col, h = 0.05) {
  b.cyl(0, 0, 0, r, h, col);
}

function water(b, x, z, r) {
  b.cyl(x, 0.02, z, r, 0.04, C.water);
}

function bands(b, x, y0, y1, z, w, step, col = L85.band, face = "z") {
  for (let y = y0; y < y1 - 0.02; y += step) {
    if (face === "z") b.glow(x, y, z, w, step * 0.42, 0.012, col);
    else b.glow(x, y, z, 0.012, step * 0.42, w, col);
  }
}

function zigzag(b, pts, y, w, deck, rail) {
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ry = Math.atan2(x1 - x0, z1 - z0);
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    b.box(cx, y, cz, w, 0.045, len + w * 0.6, deck, ry);
    for (const s of [1, -1]) b.hbox(cx + Math.cos(ry) * w * 0.46 * s, y + 0.045, cz - Math.sin(ry) * w * 0.46 * s, 0.018, 0.05, len, rail, ry);
  }
}

// 七層塔：底層紅柱迴廊與白欄杆，往上每層淡黃塔身加橘褐外挑屋簷，頂上深褐寶剎
function pagoda(b, x, z, levels, r0, h0) {
  b.oct(x, 0.04, z, r0 * 1.7, 0.06, C.white, Math.PI / 8);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    b.cyl(x + Math.cos(a) * r0 * 1.45, 0.1, z + Math.sin(a) * r0 * 1.45, 0.02, h0 * 0.9, PAGODA.column);
  }
  let y = 0.1;
  for (let i = 0; i < levels; i++) {
    const k = 1 - i * 0.07;
    b.oct(x, y, z, r0 * k, h0, PAGODA.body, Math.PI / 8);
    b.glow(x, y + h0 * 0.3, z + r0 * k * 0.92, r0 * k * 0.45, h0 * 0.42, 0.012, C.butter);
    y += h0;
    b.cone(x, y - 0.015, z, r0 * k * 1.6, h0 * 0.38, PAGODA.eave);
    b.oct(x, y + h0 * 0.05, z, r0 * k * 1.12, h0 * 0.12, C.white, Math.PI / 8);
    y += h0 * 0.17;
  }
  b.cone(x, y, z, r0 * 0.5, h0 * 1.4, PAGODA.spire);
  b.ball(x, y + h0 * 0.5, z, r0 * 0.28, PAGODA.spire);
  return y + h0 * 1.4;
}

function robot(b, x, z, cols, ry = 0) {
  const f = b.sub(x, z, ry);
  f.box(-0.08, 0, 0, 0.1, 0.22, 0.12, cols[0]);
  f.box(0.08, 0, 0, 0.1, 0.22, 0.12, cols[0]);
  f.box(0, 0.22, 0, 0.36, 0.28, 0.2, cols[1]);
  f.hbox(0, 0.3, 0.101, 0.26, 0.012, 0.01, C.white);
  f.box(-0.24, 0.24, 0, 0.1, 0.24, 0.1, cols[2]);
  f.box(0.24, 0.24, 0, 0.1, 0.24, 0.1, cols[2]);
  f.box(0, 0.5, 0, 0.24, 0.18, 0.18, cols[2]);
  f.glow(-0.05, 0.56, 0.091, 0.04, 0.04, 0.01, C.butter);
  f.glow(0.05, 0.56, 0.091, 0.04, 0.04, 0.01, C.butter);
  f.cyl(0, 0.68, 0, 0.01, 0.08, C.ink);
  f.ball(0, 0.78, 0, 0.025, C.red);
}

function umbrella(b, x, y, z, r, col, tilt = 0) {
  b.cone(x, y, z, r, r * 0.45, col, tilt, tilt * 0.6);
  b.ball(x, y + r * 0.47, z, r * 0.12, C.white);
}

const L = { ...MATSU };

// 85 大樓：「高」字輪廓。兩寬塔腳中間門洞直通地面（到總高 25%），腳頂（45%）階梯肩部，
// 中央主塔寬約底寬 45%，升到 85% 後切角冠頂，接細長天線。深藍綠玻璃、水平窗帶
L.tower85 = (b) => {
  const H = 5.3;
  pad(b, 1.15, C.stone);
  const legTop = H * 0.45;
  const gapTop = H * 0.25;
  for (const s of [-1, 1]) {
    b.box(s * 0.64, 0.05, 0, 0.62, legTop, 0.9, L85.glass);
    b.box(s * 0.74, 0.05 + legTop, 0, 0.42, 0.22, 0.8, L85.glass);
    b.box(s * 0.8, 0.27 + legTop, 0, 0.3, 0.14, 0.7, L85.crown);
    bands(b, s * 0.64, 0.25, legTop, 0.452, 0.5, 0.17);
    bands(b, s * 0.952, 0.25, legTop, 0, 0.75, 0.17, L85.band, "x");
  }
  // 門洞上方連接兩腳的量體（門洞以下留空）
  b.box(0, 0.05 + gapTop, 0, 0.7, legTop - gapTop, 0.82, L85.glass);
  bands(b, 0, gapTop + 0.15, legTop, 0.412, 0.56, 0.17);
  b.glow(0, 0.05, -0.2, 0.62, gapTop - 0.05, 0.02, 0x2f5f66);
  // 主塔
  const top = H * 0.85;
  b.box(0, legTop, 0, 0.86, top - legTop, 0.8, L85.glass);
  bands(b, 0, legTop + 0.15, top, 0.402, 0.7, 0.16);
  bands(b, 0.432, legTop + 0.15, top, 0, 0.66, 0.16, L85.band, "x");
  b.box(0, top, 0, 0.7, 0.18, 0.66, L85.crown);
  b.hip(0, top + 0.18, 0, 0.66, 0.22, 0.6, L85.crown);
  b.cyl(0, top + 0.36, 0, 0.05, 0.18, C.white);
  b.cone(0, top + 0.5, 0, 0.035, H - top - 0.5, C.white);
  b.bulb(0, H + 0.02, 0, 0.04, C.red);
  return H + 0.05;
};

// 蓮池潭龍虎塔：潭面上兩座七層塔（淡黃塔身、橘褐屋簷、紅柱迴廊），塔前龍虎張口當入口，白欄曲橋連到岸邊
L["lotus-pond-dragon-tiger-pagodas"] = (b) => {
  b.cyl(0.05, 0, -0.15, 1.15, 0.04, C.water);
  b.box(0, 0, 1.0, 2.3, 0.05, 0.4, C.grass);
  const h = pagoda(b, -0.42, -0.35, 7, 0.17, 0.2);
  pagoda(b, 0.48, -0.42, 7, 0.17, 0.2);
  b.box(0.03, 0.04, -0.38, 0.9, 0.05, 0.16, C.white);
  zigzag(b, [[-0.42, -0.02], [-0.25, 0.3], [-0.55, 0.5], [-0.35, 0.85]], 0.05, 0.14, C.white, C.white);
  zigzag(b, [[0.48, -0.05], [0.62, 0.3], [0.35, 0.5], [0.5, 0.85]], 0.05, 0.14, C.white, C.white);
  // 龍：藍綠多彩身體、白鬃、張口朝岸
  const d = b.sub(-0.42, 0.1, 0, 0, 1.7);
  for (let i = 0; i < 5; i++) d.ball(0.18 - i * 0.07, 0.12 + Math.sin(i * 1.3) * 0.03, -0.12 - i * 0.04, 0.075 - i * 0.008, i % 2 ? C.teal : C.blue);
  d.blob(0, 0.16, 0.02, 0.1, 0.09, 0.13, C.teal);
  d.blob(0, 0.13, 0.15, 0.07, 0.035, 0.07, C.red);
  d.blob(0, 0.21, 0.13, 0.07, 0.03, 0.07, C.teal);
  d.ball(-0.05, 0.25, 0.08, 0.025, C.white);
  d.ball(0.05, 0.25, 0.08, 0.025, C.white);
  d.blob(0, 0.25, -0.04, 0.11, 0.05, 0.07, C.white);
  d.cone(-0.05, 0.27, -0.02, 0.018, 0.1, C.butter, 0.3);
  d.cone(0.05, 0.27, -0.02, 0.018, 0.1, C.butter, 0.3);
  // 虎：橘黃底黑斑紋、張口朝岸
  const t = b.sub(0.48, 0.1, 0, 0, 1.7);
  t.blob(0, 0.12, -0.12, 0.1, 0.08, 0.16, C.orange);
  for (let i = 0; i < 3; i++) t.hbox(0, 0.12 + 0.02, -0.2 + i * 0.07, 0.2, 0.06, 0.02, C.ink);
  t.blob(0, 0.16, 0.06, 0.11, 0.1, 0.1, C.orange);
  t.blob(0, 0.12, 0.16, 0.07, 0.035, 0.06, C.red);
  t.ball(-0.05, 0.22, 0.13, 0.022, C.white);
  t.ball(0.05, 0.22, 0.13, 0.022, C.white);
  t.ball(-0.08, 0.26, 0.04, 0.035, C.orange);
  t.ball(0.08, 0.26, 0.04, 0.035, C.orange);
  t.hbox(0, 0.24, 0.12, 0.02, 0.05, 0.03, C.ink);
  return h;
};

// 流行音樂中心：大小不一的白色六角單元錯落堆疊的群塔（表面六角鏤空），旁邊長條弧頂的海音館，臨港水岸
L["kaohsiung-pop-music-center"] = (b) => {
  pad(b, 1.18, 0xe6e0d6);
  b.box(0, 0, 0.95, 2.35, 0.04, 0.4, C.water);
  b.box(0, 0.04, 0.68, 2.1, 0.03, 0.16, C.woodLight);
  const cells = [];
  const layers = [6, 5, 5, 4, 3, 2, 1];
  layers.forEach((n, li) => {
    for (let i = 0; i < n; i++) {
      const r = 0.15 - li * 0.006;
      const x = -0.9 + li * 0.07 + i * r * 1.75 + (li % 2) * r * 0.85;
      const z = -0.5 + Math.sin(i * 1.7 + li) * 0.12;
      cells.push([x, li * 0.29 + 0.05, z, r]);
    }
  });
  for (const [x, y, z, r] of cells) {
    b.hex(x, y, z, r, 0.28, C.white, Math.PI / 6);
    b.hex(x, y + 0.08, z + r * 0.82, r * 0.42, 0.012, 0x7fcbe0, Math.PI / 6);
    b.glow(x, y + 0.11, z + r * 0.86, r * 0.42, 0.07, 0.01, C.glass);
  }
  // 海音館：長條流線弧頂（鯨魚背），屋頂下一圈玻璃
  b.box(0.5, 0.04, 0.18, 1.3, 0.16, 0.66, C.glassBlue);
  b.glow(0.5, 0.06, 0.515, 1.18, 0.1, 0.012, C.butter);
  b.dome2(0.5, 0.2, 0.18, 0.72, 0.42, 0.4, C.white);
  b.blob(1.1, 0.3, 0.18, 0.16, 0.12, 0.22, C.white);
  return layers.length * 0.29 + 0.1;
};

// 駁二：一長排灰褐水泥倉庫（平屋頂加屋頂欄杆），兩棟人字屋頂倉庫的山牆畫著彩色大壁畫，空地上貨櫃機器人與舊鐵道
L.pier2 = (b) => {
  pad(b, 1.18, 0xd8cdbf);
  const wall = 0xbdb2a2;
  const xs = [-0.95, -0.52, -0.09, 0.34, 0.77];
  xs.forEach((x, i) => {
    const gable = i === 1 || i === 3;
    b.box(x, 0.05, -0.55, 0.42, 0.44, 0.6, gable ? C.white : wall);
    b.box(x - 0.1, 0.05, -0.248, 0.1, 0.22, 0.02, C.darkwood);
    b.glow(x + 0.1, 0.16, -0.248, 0.08, 0.16, 0.012, C.butter);
    if (gable) {
      b.gable(x, 0.49, -0.55, 0.66, 0.24, 0.48, C.roofGray, Math.PI / 2);
      // 山牆壁畫：大蝴蝶加彩色色塊
      b.hbox(x, 0.3, -0.246, 0.36, 0.14, 0.008, i === 1 ? C.sky : C.mint);
      b.blob(x - 0.06, 0.42, -0.245, 0.06, 0.05, 0.008, C.orange);
      b.blob(x + 0.06, 0.42, -0.245, 0.06, 0.05, 0.008, C.orange);
      b.hbox(x, 0.38, -0.244, 0.015, 0.09, 0.008, C.ink);
    } else {
      for (let k = 0; k < 6; k++) b.hbox(x - 0.18 + k * 0.072, 0.49, -0.3, 0.012, 0.08, 0.012, C.ink);
      b.hbox(x, 0.57, -0.3, 0.42, 0.012, 0.012, C.ink);
      b.hbox(x - 0.03, 0.12, -0.247, 0.12, 0.2, 0.008, [C.coral, C.butter, C.purple][i % 3]);
    }
  });
  robot(b, -0.55, 0.3, [C.blue, C.coral, C.butter], 0.3);
  robot(b, 0.35, 0.38, [C.teal, C.butter, C.coral], -0.25);
  b.box(0.85, 0.05, 0.2, 0.5, 0.2, 0.24, C.teal);
  b.box(0.85, 0.25, 0.2, 0.5, 0.2, 0.24, C.coral);
  for (const z of [0.85, 0.97]) b.hbox(0, 0.055, z, 2.2, 0.012, 0.04, C.ink);
  for (let i = 0; i < 11; i++) b.hbox(-1.0 + i * 0.2, 0.05, 0.91, 0.05, 0.01, 0.2, C.darkwood);
  return 0.95;
};

// 夢時代：低寬的白色商場加玻璃帶，頂樓大型摩天輪（白圈、彩虹輪輻、紅色車廂），A 字支架
L["dream-mall"] = (b) => {
  pad(b, 1.18, C.stone);
  b.box(-0.1, 0.05, 0.05, 2.1, 0.55, 1.25, C.white);
  b.cyl(0.95, 0.05, 0.05, 0.5, 0.55, C.white);
  b.glow(-0.1, 0.17, 0.682, 1.9, 0.12, 0.012, C.glassBlue);
  b.glow(-0.1, 0.38, 0.682, 1.9, 0.08, 0.012, C.glassBlue);
  b.box(-0.6, 0.6, 0.05, 0.9, 0.08, 1.0, C.sky);
  const cx = 0.25;
  const R = 0.78;
  const cy = 0.6 + R + 0.2;
  const cz = -0.15;
  for (const s of [-1, 1]) {
    b.rod([cx - 0.45, 0.6, cz + s * 0.18], [cx, cy, cz + s * 0.05], 0.03, C.white);
    b.rod([cx + 0.45, 0.6, cz + s * 0.18], [cx, cy, cz + s * 0.05], 0.03, C.white);
  }
  const rim = 40;
  for (let i = 0; i < rim; i++) {
    const a0 = (i / rim) * Math.PI * 2;
    const a1 = ((i + 1) / rim) * Math.PI * 2;
    b.rod([cx + Math.cos(a0) * R, cy + Math.sin(a0) * R, cz], [cx + Math.cos(a1) * R, cy + Math.sin(a1) * R, cz], 0.022, C.white);
  }
  b.cyl(cx, cy, cz - 0.08, 0.07, 0.16, C.peach, Math.PI / 2);
  const rainbow = [0xff5c6c, 0xff9f2e, 0xffd84a, 0x6fd36a, 0x4fa8ff, 0x9a6cff];
  const n = 18;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const px = cx + Math.cos(a) * R;
    const py = cy + Math.sin(a) * R;
    b.rod([cx, cy, cz], [px, py, cz], 0.011, rainbow[i % rainbow.length]);
    b.bulb(cx + Math.cos(a) * R * 0.6, cy + Math.sin(a) * R * 0.6, cz + 0.015, 0.02, rainbow[i % rainbow.length]);
    b.box(px, py - 0.14, cz, 0.09, 0.11, 0.08, C.red);
  }
  return cy + R + 0.1;
};

// 美麗島站：地面是圓形淺凹的下沉廣場（外圈台階一圈圈往中央降），中央露出扁圓的半透明彩色玻璃穹頂
// （地下大廳「光之穹頂」的放射彩繪玻璃，貼圖與燈光見 landmarkExtras），四角各一座傾斜的玻璃入口（高松伸「祈禱」造型）
L["formosa-boulevard-station"] = (b) => {
  pad(b, 1.18, C.stone, 0.03);
  // 下沉廣場：外緣高、往中央逐級降低的同心台階
  [[1.08, 0.075], [0.98, 0.06], [0.88, 0.045], [0.78, 0.032]].forEach(([r, y], i) => b.ring2(0, y, 0, r, r, i % 2 ? C.stone2 : C.cream, 0.55));
  b.cyl(0, 0.02, 0, 0.74, 0.015, C.stone2);
  // 穹頂底座的金屬圈
  b.ring2(0, 0.05, 0, 0.6, 0.6, C.metal, 0.5);
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const f = b.sub(Math.cos(a) * 0.98, Math.sin(a) * 0.98, -a - Math.PI / 2);
    // 兩片玻璃往中間傾斜、頂端相靠，像合掌；背後一道金屬框
    f.box(-0.1, 0.03, 0, 0.05, 0.46, 0.3, C.glassBlue, 0, 0, -0.36);
    f.box(0.1, 0.03, 0, 0.05, 0.46, 0.3, C.glassBlue, 0, 0, 0.36);
    f.hbox(0, 0.03, -0.14, 0.3, 0.36, 0.015, C.metal);
    f.glow(0, 0.03, 0.02, 0.12, 0.22, 0.12, C.butter);
  }
  return 0.62;
};

// 衛武營：一整片低平起伏的灰銀色大屋頂，邊緣白色曲面往下彎到地面成牆、其餘掀起成大開口，四周綠地與水池
L.weiwuying = (b) => {
  pad(b, 1.2, C.grass, 0.04);
  water(b, 0.75, 0.82, 0.3);
  b.box(0, 0.04, -0.05, 1.7, 0.2, 1.1, C.glass);
  b.glow(0, 0.06, 0.505, 1.5, 0.12, 0.012, C.butter);
  const roofs = [[-0.6, -0.2, 0.62, 0.5, 0.36], [0.05, -0.3, 0.7, 0.62, 0.42], [0.62, 0.0, 0.55, 0.52, 0.34], [-0.15, 0.25, 0.65, 0.45, 0.32]];
  for (const [x, z, rx, rz, h] of roofs) {
    b.dome2(x, 0.24, z, rx, h, rz, 0xc6c9cf);
    b.ring2(x, 0.25, z, rx * 0.98, rz * 0.98, C.white, 0.9);
  }
  // 白色曲面邊緣：往下彎到地面的「腳」與掀起的拱形開口
  for (const [x, z, ry] of [[-1.05, 0.05, Math.PI / 2], [1.05, -0.05, Math.PI / 2], [0.1, -0.85, 0], [-0.75, -0.6, 0.6]]) b.blob(x, 0.12, z, 0.22, 0.16, 0.12, C.white, ry);
  for (const [x, z] of [[-0.5, 0.62], [0.3, 0.58]]) {
    b.arch(x, 0.05, z, 0.22, C.white, 0, 0.6);
    b.glow(x, 0.04, z - 0.05, 0.3, 0.16, 0.01, C.butter);
  }
  for (const [x, z] of [[1.0, 0.65], [-1.0, 0.75], [-0.98, -0.85], [0.95, -0.85]]) tree(b, x, z, 1.3, C.leafDark);
  return 0.7;
};

// 大港橋：白色格構單塔（細長尖針），扇形鋼纜拉向兩側，白色波浪橋面在塔旁隆起，圓形旋轉橋墩。
// 模型含一段港區水道（沿 z，+z 端開口略伸出島頂面到島緣、與外海相通），兩側是略高的木棧碼頭，橋面沿 x 跨過水道
L["dagang-bridge"] = (b) => {
  // 水道：水面低於兩側碼頭，內側盡頭一道石砌岸壁
  b.hbox(0, 0, 0.39, 1.5, 0.035, 1.9, C.water);
  b.hbox(0, 0, -0.6, 1.62, 0.12, 0.1, C.stone2);
  for (const s of [-1, 1]) {
    b.box(s * 0.98, 0, 0.39, 0.46, 0.12, 1.9, C.woodLight);
    b.hbox(s * 0.76, 0.12, 0.39, 0.03, 0.04, 1.84, C.stone2);
    for (let z = -0.4; z < 1.15; z += 0.38) b.cyl(s * 0.77, 0.12, z, 0.025, 0.06, C.darkwood);
  }
  // 停在水道裡的小船
  b.box(-0.38, 0.03, 0.85, 0.2, 0.08, 0.46, C.white);
  b.box(-0.38, 0.11, 0.8, 0.12, 0.08, 0.16, C.sky);
  const tx = 0.15;
  b.cyl(tx, 0, 0, 0.22, 0.2, C.stone);
  b.box(-1.0, 0.1, 0, 0.3, 0.14, 0.5, C.stone);
  b.box(1.0, 0.1, 0, 0.3, 0.14, 0.5, C.stone);
  const deckY = (x) => 0.26 + 0.32 * Math.exp(-(((x - tx) / 0.38) ** 2)) - 0.04 * Math.exp(-(((x + 0.55) / 0.3) ** 2));
  const n = 16;
  for (let i = 0; i < n; i++) {
    const x0 = -1.15 + (i / n) * 2.3;
    const x1 = -1.15 + ((i + 1) / n) * 2.3;
    const y0 = deckY(x0);
    const y1 = deckY(x1);
    b.box((x0 + x1) / 2, (y0 + y1) / 2 - 0.035, 0, Math.hypot(x1 - x0, y1 - y0) + 0.02, 0.07, 0.34, C.white, 0, 0, Math.atan2(y1 - y0, x1 - x0));
  }
  const H = 1.75;
  for (const s of [-1, 1]) b.box(tx + s * 0.045, 0.2, 0, 0.04, H, 0.08, C.white);
  for (let y = 0.4; y < H; y += 0.16) b.hbox(tx, y, 0, 0.13, 0.02, 0.06, C.white);
  b.cone(tx, H + 0.2, 0, 0.04, 0.55, C.white);
  const top = [tx, H + 0.15, 0];
  for (let i = 0; i < 6; i++) {
    for (const s of [-1, 1]) {
      const x = tx + s * (0.25 + i * 0.16);
      if (Math.abs(x) > 1.12) continue;
      b.rod(top, [x, deckY(x), 0], 0.007, C.white);
    }
  }
  b.bulb(tx, H + 0.78, 0, 0.03, C.red);
  for (let i = 0; i < 8; i++) {
    const x = -1.0 + i * 0.28;
    b.bulb(x, deckY(x) + 0.02, 0.17, 0.02, C.butter);
  }
  return H + 0.8;
};

// 英國領事館：山坡頂的紅磚兩層洋樓，上下兩層連續半圓拱廊，平屋頂加女兒牆，前方紅磚廣場
L["british-consulate-takao"] = (b) => {
  b.dome2(0, 0, 0, 1.18, 0.5, 1.1, C.leaf);
  b.box(0, 0.46, -0.05, 1.3, 0.06, 0.95, C.brick);
  b.box(0, 0.52, -0.15, 1.05, 0.72, 0.62, C.brick);
  for (let f = 0; f < 2; f++) {
    const y = 0.52 + f * 0.34;
    for (let i = 0; i < 5; i++) {
      const x = -0.4 + i * 0.2;
      b.arch(x, y + 0.2, 0.165, 0.07, C.cream);
      b.glow(x, y + 0.03, 0.158, 0.11, 0.16, 0.01, C.butter);
    }
    b.hbox(0, y + 0.3, 0.17, 1.05, 0.03, 0.03, C.cream);
  }
  b.box(0, 1.24, -0.15, 1.1, 0.08, 0.66, C.brickDark);
  b.hip(0, 1.32, -0.15, 0.9, 0.12, 0.5, C.roofDark);
  for (let i = 0; i < 5; i++) b.box(0.0, 0.46 - i * 0.09, 0.62 + i * 0.1, 0.4, 0.06, 0.12, C.brick);
  tree(b, -0.85, -0.3, 1.2, C.leafDark);
  tree(b, 0.85, -0.25, 1.3, C.leafDark);
  return 1.45;
};

// 旗後燈塔：小山頂上的白色單層橫向建築（拱門正面），白色八角塔身從建築正中後方升起，欄杆平台加黑色圓頂燈室
L["cihou-lighthouse"] = (b) => {
  b.dome2(0, 0, 0, 1.15, 0.38, 1.1, C.leaf2);
  b.box(0, 0.34, 0.15, 1.2, 0.34, 0.45, C.white);
  b.box(0, 0.68, 0.15, 1.24, 0.05, 0.49, C.cream);
  b.gable(0, 0.68, 0.38, 0.3, 0.14, 0.34, C.white, Math.PI / 2);
  b.arch(0, 0.5, 0.376, 0.07, C.cream);
  b.box(0, 0.34, 0.378, 0.12, 0.16, 0.01, C.darkwood);
  for (const x of [-0.42, -0.24, 0.24, 0.42]) b.glow(x, 0.42, 0.378, 0.1, 0.16, 0.01, C.glass);
  b.oct(0, 0.34, -0.12, 0.2, 1.2, C.white, Math.PI / 8);
  b.oct(0, 1.54, -0.12, 0.27, 0.05, C.white, Math.PI / 8);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    b.cyl(Math.cos(a) * 0.25, 1.59, -0.12 + Math.sin(a) * 0.25, 0.008, 0.08, C.ink);
  }
  b.gcyl(0, 1.59, -0.12, 0.14, 0.2, C.butter);
  b.dome(0, 1.79, -0.12, 0.17, C.ink, 1.1);
  b.cyl(0, 1.96, -0.12, 0.012, 0.1, C.ink);
  for (const [x, z] of [[-0.85, -0.45], [0.8, -0.5], [0.75, 0.65]]) tree(b, x, z, 1.1, C.leafDark);
  return 2.06;
};

// 市立美術館：赭褐磚紅色的低矮大量體、高低錯落，正面彩色旗幟，前方大草地
L.kmfa = (b) => {
  pad(b, 1.18, C.grass, 0.04);
  const brick = 0xc98a6e;
  b.box(0, 0.04, -0.45, 1.9, 0.45, 0.7, brick);
  b.box(-0.55, 0.49, -0.5, 0.6, 0.22, 0.5, brick);
  b.box(0.45, 0.49, -0.55, 0.5, 0.3, 0.45, brick);
  b.box(0, 0.04, -0.08, 0.6, 0.3, 0.12, 0xb37660);
  b.glow(0, 0.06, -0.015, 0.44, 0.18, 0.01, C.butter);
  for (const x of [-0.7, -0.4, 0.4, 0.7]) b.glow(x, 0.16, -0.095, 0.16, 0.14, 0.01, C.glass);
  const flags = [C.pink, C.butter, C.lilac, C.mint, C.peach, C.sky];
  flags.forEach((c, i) => {
    const x = -0.85 + i * 0.34;
    b.cyl(x, 0.04, 0.2, 0.008, 0.5, C.white);
    b.hbox(x + 0.04, 0.3, 0.2, 0.06, 0.2, 0.01, c);
  });
  water(b, 0.6, 0.65, 0.25);
  for (const [x, z] of [[-0.9, 0.7], [-0.5, 0.9], [0.95, 0.2]]) tree(b, x, z, 1.1, C.leaf);
  return 0.8;
};

// 中央公園：大草地、噴泉水池與岩石、細高綠色玻璃光柱，捷運站的斜向白色天篷
L["central-park"] = (b) => {
  pad(b, 1.18, C.grass, 0.04);
  water(b, -0.35, 0.3, 0.45);
  b.ring2(-0.35, 0.06, 0.3, 0.45, 0.45, C.stone, 0.6);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    b.cyl(-0.35 + Math.cos(a) * 0.2, 0.05, 0.3 + Math.sin(a) * 0.2, 0.012, 0.14, C.white);
    b.ball(-0.35 + Math.cos(a) * 0.2, 0.22, 0.3 + Math.sin(a) * 0.2, 0.04, 0xd8f4ff);
  }
  b.ball(-0.35, 0.3, 0.3, 0.06, 0xd8f4ff);
  for (const [x, z] of [[0.15, 0.65], [-0.95, 0.0]]) {
    b.box(x, 0.04, z, 0.1, 0.75, 0.1, 0x8fd4b0);
    b.glow(x, 0.3, z + 0.052, 0.06, 0.4, 0.01, 0xc8f5dc);
  }
  for (const [x, z, r] of [[-0.8, 0.6, 0.1], [0.05, 0.85, 0.08], [-0.6, 0.85, 0.09]]) b.leaf(x, 0.06, z, r, C.stone2, 0.6);
  b.box(0.5, 0.04, -0.35, 0.6, 0.26, 0.45, C.glass);
  b.glow(0.5, 0.08, -0.123, 0.5, 0.16, 0.01, C.butter);
  b.box(0.5, 0.62, -0.3, 1.1, 0.05, 0.9, C.white, 0, -0.18);
  for (const [x, z] of [[0.0, -0.7], [1.0, -0.7], [0.0, 0.1], [1.0, 0.1]]) b.cyl(x, 0.04, z, 0.025, 0.62 - (z + 0.3) * 0.18, C.white);
  for (const [x, z] of [[-0.95, -0.55], [-0.5, -0.85], [0.95, 0.65]]) tree(b, x, z, 1.1, C.leafDark);
  return 0.85;
};

// 展覽館：兩個大弧形隆起的銀白波浪屋頂（M 形輪廓），兩端彎到地面，屋頂下整片玻璃，臨港
L["kaohsiung-exhibition-center"] = (b) => {
  pad(b, 1.18, C.stone);
  b.box(0, 0, 0.98, 2.35, 0.04, 0.36, C.water);
  b.box(0, 0.04, -0.1, 1.9, 0.42, 1.0, C.glassBlue);
  bands(b, 0, 0.08, 0.44, 0.402, 1.8, 0.12, C.butter);
  const n = 22;
  const yAt = (t) => 0.12 + Math.abs(Math.sin(t * Math.PI * 2)) * 0.62;
  for (let i = 0; i < n; i++) {
    const t0 = i / n;
    const t1 = (i + 1) / n;
    const x0 = -1.12 + t0 * 2.24;
    const x1 = -1.12 + t1 * 2.24;
    const y0 = yAt(t0);
    const y1 = yAt(t1);
    b.box((x0 + x1) / 2, (y0 + y1) / 2 - 0.03, -0.1, Math.hypot(x1 - x0, y1 - y0) + 0.03, 0.06, 1.25, 0xe8ecef, 0, 0, Math.atan2(y1 - y0, x1 - x0));
  }
  b.cyl(0, 0.04, 0.45, 0.03, 0.32, C.white);
  return 0.8;
};

// 圖書館總館：方正藍色玻璃盒、白色樓板層層外露、樓層間綠植，底層架空細柱
L["kaohsiung-main-library"] = (b) => {
  pad(b, 1.15, C.grass, 0.04);
  for (const [x, z] of [[-0.45, -0.35], [0.45, -0.35], [-0.45, 0.35], [0.45, 0.35], [0, 0]]) b.cyl(x, 0.04, z, 0.04, 0.32, C.white);
  for (let f = 0; f < 6; f++) {
    const y = 0.36 + f * 0.34;
    b.box(0, y, 0, 1.4, 0.05, 1.12, C.white);
    b.box(0, y + 0.05, 0, 1.24, 0.29, 0.98, 0x6f9fd8);
    bands(b, 0, y + 0.07, y + 0.32, 0.492, 1.1, 0.28, C.glass);
    for (let i = 0; i < 7; i++) b.leaf(-0.6 + i * 0.2, y + 0.09, 0.53, 0.06, i % 2 ? C.leaf : C.leafDark, 0.8);
  }
  b.box(0, 2.4, 0, 1.4, 0.05, 1.12, C.white);
  tree(b, -0.3, 0.1, 1.0, C.leafDark);
  tree(b, 0.3, -0.1, 1.0, C.leaf);
  b.cyl(0, 2.45, 0, 0.6, 0.02, C.grass);
  for (const [x, z] of [[-1.0, 0.6], [1.0, 0.6]]) tree(b, x, z, 1.1, C.leaf);
  return 2.9;
};

// 六合夜市：一條直街，兩側密集攤位、直立彩色霓虹招牌（夜晚發光）、燈串，入口紅色招牌門
L["liuhe-night-market"] = (b) => {
  b.box(0, 0, 0, 0.62, 0.04, 2.35, 0x9a8f8a);
  const neon = [0xff5c6c, 0x4fa8ff, 0xffd84a, 0x6fd36a, 0xff8fd1, 0xff9f2e];
  for (let i = 0; i < 6; i++) {
    const z = -0.95 + i * 0.37;
    for (const side of [-1, 1]) {
      const x = side * 0.55;
      b.box(x, 0, z, 0.38, 0.5 + (i % 3) * 0.12, 0.32, i % 2 ? C.cream : 0xf2dcc8);
      b.hbox(x - side * 0.08, 0.32, z, 0.32, 0.03, 0.32, neon[(i + (side > 0 ? 3 : 0)) % 6], 0, 0, side * 0.35);
      b.glow(x - side * 0.192, 0.04, z, 0.01, 0.2, 0.24, C.butter);
      b.glow(x - side * 0.17, 0.4, z, 0.04, 0.32 + (i % 2) * 0.1, 0.08, neon[(i * 2 + (side > 0 ? 1 : 0)) % 6]);
    }
    b.rod([-0.36, 0.7, z], [0.36, 0.7, z], 0.006, C.ink);
    for (let k = 0; k < 4; k++) b.bulb(-0.27 + k * 0.18, 0.68 - Math.sin(((k + 0.5) / 4) * Math.PI) * 0.05, z, 0.028, k % 2 ? C.butter : C.red);
  }
  for (const x of [-0.42, 0.42]) b.cyl(x, 0, 1.08, 0.05, 0.9, C.red);
  b.box(0, 0.82, 1.08, 1.04, 0.22, 0.1, C.red);
  b.glow(0, 0.86, 1.135, 0.84, 0.13, 0.01, C.butter);
  return 1.1;
};

// 車站：帝冠式舊站（奶油色站體、中央高起的雙層中式四坡屋頂、翹角），後方新站白色圓盤雲朵天篷
L["kaohsiung-station"] = (b) => {
  pad(b, 1.15, C.stone);
  for (const [x, z, r] of [[-0.6, -0.65, 0.28], [-0.1, -0.75, 0.32], [0.45, -0.65, 0.3], [0.85, -0.3, 0.24], [-0.95, -0.25, 0.22], [0.15, -0.35, 0.22]]) {
    b.cyl(x, 0.04, z, 0.025, 0.9, C.white);
    b.cyl(x, 0.94, z, r, 0.04, C.white);
  }
  b.box(0, 0.04, 0.35, 1.7, 0.42, 0.6, C.cream);
  for (const x of [-0.6, -0.35, 0.35, 0.6]) b.glow(x, 0.14, 0.652, 0.14, 0.18, 0.01, C.glass);
  b.hip(-0.55, 0.46, 0.35, 0.62, 0.2, 0.68, C.roofGray);
  b.hip(0.55, 0.46, 0.35, 0.62, 0.2, 0.68, C.roofGray);
  b.box(0, 0.04, 0.37, 0.6, 0.72, 0.66, C.cream);
  b.box(0, 0.04, 0.705, 0.26, 0.3, 0.02, C.darkwood);
  b.glow(0, 0.44, 0.703, 0.36, 0.16, 0.01, C.butter);
  b.cyl(0, 0.66, 0.7, 0.07, 0.02, C.white, Math.PI / 2);
  b.hip(0, 0.76, 0.37, 0.92, 0.3, 0.92, C.roofGray);
  b.box(0, 1.0, 0.37, 0.42, 0.14, 0.42, C.cream);
  b.hip(0, 1.14, 0.37, 0.6, 0.26, 0.6, C.roofGray);
  for (const [x, z] of [[-0.46, 0.82], [0.46, 0.82], [-0.46, -0.08], [0.46, -0.08]]) b.cone(x, 0.76, z, 0.03, 0.16, C.roofGray, z > 0.37 ? -0.8 : 0.8, x > 0 ? -0.8 : 0.8);
  b.ball(0, 1.42, 0.37, 0.04, C.gold);
  return 1.46;
};

// 澄清湖：湖面、貼水的白色九曲橋、湖邊紅柱亭與細高的中興塔
L["cheng-ching-lake"] = (b) => {
  pad(b, 1.18, C.grass, 0.04);
  b.cyl(0.1, 0.02, -0.1, 0.95, 0.04, C.water);
  zigzag(b, [[-1.0, 0.75], [-0.65, 0.6], [-0.5, 0.3], [-0.15, 0.25], [-0.05, -0.05], [0.25, -0.12]], 0.05, 0.14, C.white, C.white);
  b.hex(0.4, 0.05, -0.2, 0.3, 0.07, C.stone, Math.PI / 6);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    b.cyl(0.4 + Math.cos(a) * 0.22, 0.12, -0.2 + Math.sin(a) * 0.22, 0.022, 0.3, C.red);
  }
  b.cone(0.4, 0.42, -0.2, 0.36, 0.22, C.orange);
  b.ball(0.4, 0.66, -0.2, 0.04, C.gold);
  let y = 0.04;
  for (let i = 0; i < 6; i++) {
    const r = 0.12 - i * 0.012;
    b.oct(-0.75, y, -0.6, r, 0.2, C.cream, Math.PI / 8);
    y += 0.2;
    b.cone(-0.75, y - 0.01, -0.6, r * 1.6, 0.08, C.roofDark);
    y += 0.05;
  }
  b.cone(-0.75, y, -0.6, 0.04, 0.22, C.gold);
  for (const [x, z] of [[0.95, 0.75], [-0.95, 0.0], [0.9, -0.85]]) tree(b, x, z, 1.1, C.leafDark);
  return y + 0.22;
};

const EGG_LIFT = 1.15;

// 大佛與台座（dy 為整體抬高量）：石台座、粉紅蓮座、金色身軀與頭部、兩側手
function buddhaOnPedestal(b, dy) {
  b.box(0, 0.05 + dy, -0.98, 0.6, 0.36, 0.4, C.stone2);
  b.cyl(0, 0.41 + dy, -0.98, 0.3, 0.1, C.pink);
  b.blob(0, 0.6 + dy, -0.98, 0.3, 0.14, 0.24, C.gold);
  b.blob(0, 0.86 + dy, -1.0, 0.18, 0.24, 0.15, C.gold);
  b.ball(0, 1.18 + dy, -0.98, 0.13, C.gold);
  b.ball(0, 1.33 + dy, -1.0, 0.055, C.gold);
  b.ball(-0.14, 0.7 + dy, -0.9, 0.06, C.gold);
  b.ball(0.14, 0.7 + dy, -0.9, 0.06, C.gold);
}

// 彩蛋宇宙戰艦：懸浮在塔頂之上的圓滾滾戰艦。厚楔形船身（薄荷色、薰衣草底）、珊瑚色艦首、兩側斜翼與翼尖小翅、艦橋圓頂、兩座圓炮塔，
// 艦底三具推進器噴出向下的暖色火焰，下方一圈淡淡的懸浮光圈
function spaceship(b) {
  b.box(0, 0.88, -0.475, 1.0, 0.32, 1.45, 0xa9e3dc);
  b.blob(0, 1.04, 0.25, 0.5, 0.16, 0.34, 0xa9e3dc);
  b.box(0, 0.76, -0.5, 0.72, 0.14, 1.2, C.lilac);
  b.cone(0, 1.04, 0.5, 0.15, 0.36, C.coral, Math.PI / 2);
  b.ball(0, 1.04, 0.88, 0.035, C.gold);
  for (const s of [1, -1]) {
    b.box(s * 0.75, 1.0, -0.55, 0.5, 0.05, 0.55, C.lilac, s * 0.25);
    b.box(s * 0.97, 1.08, -0.6, 0.04, 0.22, 0.3, C.coral);
    for (let z = -1.05; z < 0.1; z += 0.19) b.glow(s * 0.505, 1.02, z, 0.014, 0.08, 0.08, C.butter);
  }
  b.box(0, 1.2, -0.5, 0.34, 0.2, 0.26, C.white);
  b.glow(0, 1.3, -0.5 + 0.132, 0.24, 0.07, 0.012, C.sky);
  b.cyl(0, 1.4, -0.5, 0.1, 0.07, C.mint);
  b.dome(0, 1.47, -0.5, 0.1, C.coral);
  b.rod([0, 1.57, -0.5], [0, 1.8, -0.5], 0.012, C.metal);
  b.ball(0, 1.82, -0.5, 0.035, C.gold);
  for (const z of [-0.12, 0.14]) {
    b.cyl(0, 1.2, z, 0.12, 0.06, C.mint);
    b.blob(0, 1.28, z, 0.1, 0.085, 0.1, C.coral);
    b.cyl(0, 1.285, z + 0.06, 0.026, 0.26, C.metal, Math.PI / 2);
  }
  for (const x of [-0.25, 0, 0.25]) {
    b.cyl(x, 0.68, -0.95, 0.08, 0.1, C.teal);
    b.gcyl(x, 0.46, -0.95, 0.065, 0.24, C.orange);
    b.bulb(x, 0.42, -0.95, 0.075, C.butter);
    b.bulb(x, 0.32, -0.95, 0.045, C.orange);
  }
  b.gcyl(0, 0.3, -0.55, 0.5, 0.025, C.butter);
  b.gcyl(0, 0.22, -0.55, 0.36, 0.02, C.butter);
}

// 佛陀紀念館：後方高台金色大佛，大佛前白色印度式塔形本館（圓頂加四小塔），中軸兩側各四座多層塔，前方橘頂禮敬大廳
L["fo-guang-shan-buddha-museum"] = (b, opt = {}) => {
  pad(b, 1.2, C.stone);
  b.box(0, 0.05, 0.1, 0.34, 0.012, 1.7, C.cream);
  for (let i = 0; i < 4; i++) {
    const z = 0.45 - i * 0.28;
    for (const x of [-0.5, 0.5]) {
      let y = 0.05;
      for (let k = 0; k < 7; k++) {
        const w = 0.17 - k * 0.014;
        b.box(x, y, z, w, 0.07, w, 0xe9cf9e);
        b.box(x, y + 0.07, z, w + 0.07, 0.022, w + 0.07, C.orange);
        y += 0.092;
      }
      b.cone(x, y, z, 0.03, 0.1, C.gold);
    }
  }
  b.box(0, 0.05, 0.92, 1.4, 0.24, 0.3, 0xe9cf9e);
  b.glow(0, 0.09, 1.072, 1.2, 0.12, 0.01, C.butter);
  b.hip(0, 0.29, 0.92, 1.55, 0.18, 0.45, C.orange);
  b.cyl(0, 0.05, -0.55, 0.32, 0.18, C.white);
  b.dome(0, 0.23, -0.55, 0.3, C.white, 0.85);
  b.cone(0, 0.48, -0.55, 0.05, 0.16, C.gold);
  for (const [x, z] of [[-0.32, -0.3], [0.32, -0.3], [-0.32, -0.8], [0.32, -0.8]]) {
    b.cyl(x, 0.05, z, 0.07, 0.2, C.white);
    b.cone(x, 0.25, z, 0.06, 0.2, C.white);
  }
  b.tag("buddha");
  buddhaOnPedestal(b, 0);
  if (opt.egg) {
    // 彩蛋：大佛連同台座升高，坐在黏土風宇宙戰艦上（預設隱藏，由 poi.js 切換）
    b.tag("buddhaEgg");
    buddhaOnPedestal(b, EGG_LIFT);
    b.tag("egg");
    spaceship(b);
  }
  b.tag("");
  return opt.egg ? 1.4 + EGG_LIFT : 1.4;
};

// 旗山老街：巴洛克山牆連棟街屋，一樓灰色石砌拱圈騎樓；尖頂舊旗山車站
L["qishan-old-street"] = (b) => {
  pad(b, 1.18, 0xd9cfc2);
  const cols = [C.cream, C.pink, 0xf3d2b8, C.butter];
  for (let i = 0; i < 4; i++) {
    const x = -0.95 + i * 0.36;
    const h = 0.62 + (i % 2) * 0.1;
    b.box(x, 0.05, -0.38, 0.34, h, 0.55, cols[i]);
    b.box(x, 0.05, -0.08, 0.34, 0.26, 0.08, 0xb9b4ae);
    b.arch(x, 0.2, -0.035, 0.1, 0x9e9a94, 0, 0.6);
    b.glow(x, 0.05, -0.1, 0.16, 0.14, 0.01, C.butter);
    b.box(x, 0.05 + h, -0.12, 0.34, 0.16, 0.06, C.white);
    b.arch(x, 0.21 + h, -0.1, 0.1, C.white);
    b.ball(x, 0.36 + h, -0.1, 0.03, C.coral);
    b.glow(x, 0.42, -0.11, 0.14, 0.12, 0.01, C.glass);
  }
  const s = b.sub(0.72, 0.3, -0.3);
  s.box(0, 0.05, 0, 0.62, 0.38, 0.42, C.white);
  for (let i = 0; i < 5; i++) s.hbox(-0.25 + i * 0.125, 0.1, 0.212, 0.03, 0.3, 0.01, C.darkwood);
  s.gable(0, 0.43, 0, 0.7, 0.22, 0.5, C.roofGray);
  s.oct(-0.18, 0.05, 0.05, 0.13, 0.62, C.white, Math.PI / 8);
  s.cone(-0.18, 0.67, 0.05, 0.17, 0.5, C.roofGray);
  s.ball(-0.18, 1.19, 0.05, 0.03, C.gold);
  s.glow(0.12, 0.14, 0.215, 0.2, 0.16, 0.01, C.butter);
  tree(b, 0.95, 0.85, 1, C.leaf);
  tree(b, -0.95, 0.85, 1, C.leaf);
  return 1.45;
};

// 美濃客家文物館：灰白牆、深灰斜屋頂，主屋頂上再疊氣窗小屋頂（菸樓），前方水池；彩色油紙傘
L["meinong-hakka-museum"] = (b) => {
  pad(b, 1.15, C.grass, 0.04);
  water(b, 0.25, 0.6, 0.35);
  b.box(-0.2, 0.04, -0.3, 1.1, 0.5, 0.7, 0xdedbd4);
  for (const x of [-0.55, -0.2, 0.15]) b.glow(x, 0.14, 0.052, 0.18, 0.2, 0.01, C.butter);
  b.gable(-0.2, 0.54, -0.3, 1.22, 0.28, 0.84, 0x6f7480);
  b.box(-0.2, 0.76, -0.3, 0.42, 0.16, 0.3, 0xdedbd4);
  b.gable(-0.2, 0.92, -0.3, 0.5, 0.17, 0.38, 0x6f7480);
  b.box(0.7, 0.04, -0.4, 0.4, 0.38, 0.4, 0xdedbd4);
  b.gable(0.7, 0.42, -0.4, 0.46, 0.18, 0.46, 0x6f7480);
  const cols = [C.red, C.butter, C.teal, C.peach];
  [[0.75, 0.25, 0.22], [-0.3, 0.7, 0.2], [0.85, 0.75, 0.2], [-0.75, 0.45, 0.18]].forEach(([x, z, r], i) => {
    b.cyl(x, 0.04, z, 0.012, 0.35, C.darkwood);
    umbrella(b, x, 0.36, z, r, cols[i], (i % 2 ? 1 : -1) * 0.25);
  });
  return 1.1;
};

// 田寮月世界：灰白泥岩尖脊小丘群，山脊頂綠色植被，谷底水池與木棧道
L["tianliao-moon-world"] = (b) => {
  pad(b, 1.18, 0xd8d0c4, 0.04);
  const hills = [[-0.45, -0.35, 0.55, 1.0], [0.25, -0.5, 0.45, 0.8], [0.65, 0.05, 0.38, 0.62], [-0.8, 0.25, 0.35, 0.55], [-0.15, 0.1, 0.32, 0.5]];
  hills.forEach(([x, z, r, h], i) => {
    b.crag(x, 0.04, z, r, h, i % 2 ? C.mud2 : C.mud, i);
    b.crag(x + r * 0.35, 0.04, z + r * 0.2, r * 0.6, h * 0.7, C.mud, i + 2);
    b.leaf(x - r * 0.2, h * 0.75, z - r * 0.1, r * 0.22, C.leafDark, 0.6);
  });
  water(b, 0.35, 0.65, 0.3);
  zigzag(b, [[-0.9, 0.85], [-0.3, 0.75], [0.0, 0.95]], 0.04, 0.12, C.woodLight, C.darkwood);
  return 1.05;
};

// 日式木造眷舍：木牆加白灰泥、黑瓦人字屋頂（屋簷外挑）、深木門與暖色窗
function kuhouse(b, x, z, w, d, ry, wall = C.cream, roof = 0x4b4a55) {
  const h = b.sub(x, z, ry);
  h.box(0, 0.04, 0, w, 0.2, d, wall);
  h.hbox(0, 0.04, 0, w + 0.02, 0.045, d + 0.02, C.darkwood);
  h.gable(0, 0.24, 0, w + 0.1, 0.17, d + 0.12, roof);
  h.hbox(0, 0.24, d / 2 + 0.05, w + 0.1, 0.022, 0.025, C.darkwood);
  h.glow(-w * 0.25, 0.1, d / 2 + 0.006, w * 0.26, 0.09, 0.01, C.butter);
  h.hbox(w * 0.2, 0.05, d / 2 + 0.008, w * 0.16, 0.14, 0.012, C.darkwood);
}

// 北極亭玄天上帝神像：蓮池潭水面上的長橋，通往石台上的巨大立像（披髮、金甲黑袍、手持寶劍、足踏龜蛇），身後是兩層紅柱樓閣
L["beiji-pavilion-xuantian-statue"] = (b) => {
  b.cyl(0, 0, 0, 1.18, 0.05, C.water);
  for (const [x, z, r] of [[-0.8, 0.5, 0.11], [0.85, 0.2, 0.09], [-0.6, -0.55, 0.08], [0.75, 0.75, 0.1]]) {
    b.cyl(x, 0.05, z, r, 0.02, C.leafDark);
    b.ball(x, 0.08, z, r * 0.4, C.pink);
  }
  b.cyl(0, 0.05, -0.25, 0.62, 0.14, C.stone);
  b.cyl(0, 0.19, -0.25, 0.55, 0.03, C.stone2);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    b.cyl(Math.cos(a) * 0.58, 0.19, -0.25 + Math.sin(a) * 0.58, 0.018, 0.1, C.white);
  }
  b.box(0, 0.19, -0.92, 1.1, 0.3, 0.3, C.red);
  for (const x of [-0.45, -0.15, 0.15, 0.45]) b.glow(x, 0.25, -0.76, 0.1, 0.14, 0.01, C.butter);
  b.hip(0, 0.49, -0.92, 1.3, 0.2, 0.48, C.orange);
  b.box(0, 0.67, -0.92, 0.6, 0.2, 0.24, C.red);
  b.hip(0, 0.87, -0.92, 0.82, 0.22, 0.38, C.orange);
  b.ball(0, 1.1, -0.92, 0.04, C.gold);
  // 龜蛇
  b.blob(0, 0.26, -0.25, 0.3, 0.07, 0.22, 0x4b6b5d);
  b.ball(0.28, 0.27, -0.05, 0.05, 0x4b6b5d);
  b.ring2(0, 0.3, -0.25, 0.26, 0.19, 0x6aa66f, 1.4);
  b.ball(-0.24, 0.36, -0.05, 0.04, 0x6aa66f);
  // 神像：黑袍、金甲、紅腰帶、披髮與金色頭光
  b.cyl(-0.1, 0.3, -0.25, 0.08, 0.3, 0x2f3340);
  b.cyl(0.1, 0.3, -0.25, 0.08, 0.3, 0x2f3340);
  b.cone(0, 0.55, -0.25, 0.26, 0.45, 0x2f3340);
  b.torus(0, 0.58, -0.25, 0.23, C.gold, 0, 0, 0.7);
  b.cyl(0, 0.94, -0.25, 0.17, 0.07, C.red);
  b.blob(0, 1.1, -0.25, 0.19, 0.2, 0.14, C.gold);
  b.ball(-0.2, 1.22, -0.25, 0.07, C.gold);
  b.ball(0.2, 1.22, -0.25, 0.07, C.gold);
  b.cyl(0, 1.26, -0.25, 0.055, 0.08, 0xf6d5b8);
  b.ball(0, 1.42, -0.25, 0.115, 0xf6d5b8);
  b.blob(0, 1.43, -0.31, 0.15, 0.15, 0.1, 0x2b2b33);
  b.cone(0, 0.9, -0.33, 0.15, 0.45, 0x2b2b33, Math.PI);
  b.hbox(0, 1.52, -0.25, 0.2, 0.05, 0.12, C.gold);
  b.torus(0, 1.46, -0.37, 0.2, C.butter, Math.PI / 2, 0, 0.35);
  // 右手持劍、左手結印
  b.rod([0.2, 1.22, -0.25], [0.34, 0.95, -0.12], 0.035, C.gold);
  for (const x of [-0.045, 0.045]) b.ball(x, 1.44, -0.145, 0.014, C.ink);
  b.rod([0.34, 0.95, -0.12], [0.4, 1.7, -0.12], 0.02, C.metal);
  b.hbox(0.4, 0.95, -0.12, 0.12, 0.025, 0.04, C.gold);
  b.rod([-0.2, 1.22, -0.25], [-0.3, 1.0, -0.1], 0.035, C.gold);
  // 長橋與護法
  b.box(0, 0.06, 0.62, 0.22, 0.05, 1.05, C.stone);
  for (let i = 0; i < 6; i++) {
    for (const s of [1, -1]) b.cyl(s * 0.12, 0.1, 0.18 + i * 0.18, 0.016, 0.11, C.red);
  }
  for (const s of [1, -1]) b.hbox(s * 0.12, 0.2, 0.62, 0.02, 0.025, 1.0, C.red);
  [[-1, 0.5, C.coral], [1, 0.74, C.blue], [-1, 0.98, C.butter]].forEach(([s, z, col]) => {
    b.cyl(s * 0.3, 0.05, z, 0.04, 0.12, col);
    b.ball(s * 0.3, 0.2, z, 0.045, 0xf6d5b8);
  });
  b.bulb(-0.12, 0.34, 1.1, 0.03, C.orange);
  b.bulb(0.12, 0.34, 1.1, 0.03, C.orange);
  return 1.75;
};

// 旗山車站（糖鐵故事館）：白灰泥加雨淋板的擬洋風木造站房，紅磚牆基、深色屋頂；東側八角錐頂候車室像哥德教堂尖塔；月台邊停著糖鐵小火車
L["cishan-station-sugar-railway-house"] = (b) => {
  pad(b, 1.18, 0xe6d8c5, 0.04);
  b.box(-0.05, 0.04, -0.2, 1.3, 0.12, 0.62, C.brickDark);
  b.box(-0.05, 0.16, -0.2, 1.26, 0.34, 0.58, C.white);
  for (let i = 0; i < 12; i++) b.hbox(-0.62 + i * 0.1, 0.18, 0.093, 0.012, 0.3, 0.008, 0xe0dad0);
  b.gable(-0.05, 0.5, -0.2, 1.42, 0.3, 0.7, 0x55606e);
  b.gable(-0.05, 0.5, 0.15, 0.42, 0.26, 0.2, 0x55606e, Math.PI / 2);
  b.box(-0.05, 0.16, 0.12, 0.42, 0.34, 0.12, C.white);
  b.arch(-0.05, 0.3, 0.19, 0.12, C.stone2, 0, 0.4);
  b.glow(-0.05, 0.18, 0.19, 0.16, 0.12, 0.01, C.butter);
  for (const x of [-0.45, 0.35, -0.25, 0.15]) b.glow(x, 0.26, 0.095, 0.1, 0.13, 0.012, C.glass);
  // 八角錐頂候車室與尖頂
  b.oct(0.78, 0.04, -0.2, 0.2, 0.5, C.white, Math.PI / 8);
  b.oct(0.78, 0.04, -0.2, 0.215, 0.1, C.brickDark, Math.PI / 8);
  b.glow(0.78, 0.22, -0.2 + 0.19, 0.12, 0.18, 0.012, C.butter);
  b.oct(0.78, 0.54, -0.2, 0.25, 0.04, C.darkwood, Math.PI / 8);
  b.cone(0.78, 0.58, -0.2, 0.26, 0.5, 0x55606e);
  b.cone(0.78, 1.04, -0.2, 0.06, 0.32, 0x55606e);
  b.ball(0.78, 1.38, -0.2, 0.035, C.gold);
  // 月台、鐵軌與糖鐵小火車（黑色車頭、冒煙、兩節裝甘蔗的平車）
  b.box(0, 0.04, 0.47, 2.0, 0.07, 0.22, C.stone);
  for (const s of [0.74, 0.92]) b.hbox(0, 0.04, s, 2.1, 0.025, 0.025, C.metal);
  for (let i = 0; i < 16; i++) b.hbox(-0.98 + i * 0.13, 0.03, 0.83, 0.03, 0.012, 0.26, C.darkwood);
  b.box(-0.4, 0.07, 0.83, 0.38, 0.14, 0.17, 0x3d3f48);
  b.box(-0.55, 0.21, 0.83, 0.14, 0.17, 0.17, C.red);
  b.cyl(-0.28, 0.21, 0.83, 0.035, 0.12, C.metal);
  b.ball(-0.28, 0.4, 0.83, 0.06, C.white);
  for (const x of [-0.5, -0.3]) for (const s of [1, -1]) b.cyl(x, 0.045, 0.83 + s * 0.09, 0.045, 0.02, C.darkwood, Math.PI / 2);
  [0.1, 0.52].forEach((x) => {
    b.box(x, 0.07, 0.83, 0.34, 0.08, 0.17, C.wood);
    for (let j = 0; j < 4; j++) b.cyl(x - 0.12 + j * 0.08, 0.15, 0.83, 0.03, 0.2, C.leafDark, 0, 0.35);
  });
  tree(b, -0.95, -0.7, 1.1, C.leaf);
  tree(b, 0.5, -0.78, 0.9, C.leafDark);
  return 1.45;
};

// 維格餅家黃金菠蘿城堡：金黃色歐洲童話城堡，四座圓塔各頂一顆小鳳梨，主堡正中央頂著大鳳梨與綠葉冠，正面拱門與旗幟
L["vigor-pineapple-castle"] = (b) => {
  pad(b, 1.18, C.sand, 0.04);
  const gold = 0xf7c948;
  const pine = (x, y, z, r) => {
    b.blob(x, y + r * 1.1, z, r, r * 1.25, r, 0xf2b53a);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      b.cone(x + Math.cos(a) * r * 0.35, y + r * 2.2, z + Math.sin(a) * r * 0.35, r * 0.28, r * 1.3, C.leafDark, Math.sin(a) * 0.5, -Math.cos(a) * 0.5);
    }
    b.cone(x, y + r * 2.2, z, r * 0.3, r * 1.5, C.leaf);
  };
  b.box(0, 0.04, -0.1, 1.2, 0.58, 0.85, gold);
  for (let i = 0; i < 9; i++) b.box(-0.55 + i * 0.137, 0.62, 0.3, 0.09, 0.09, 0.09, gold);
  b.box(0, 0.62, -0.1, 0.62, 0.36, 0.5, 0xffd45e);
  b.hip(0, 0.98, -0.1, 0.78, 0.38, 0.66, C.red);
  pine(0, 1.3, -0.1, 0.17);
  for (const [x, z] of [[-0.68, 0.32], [0.68, 0.32], [-0.68, -0.52], [0.68, -0.52]]) {
    b.cyl(x, 0.04, z, 0.17, 0.82, gold);
    b.torus(x, 0.5, z, 0.18, C.white, 0, 0, 0.4);
    b.cone(x, 0.86, z, 0.23, 0.36, C.teal);
    pine(x, 1.2, z, 0.07);
    b.glow(x, 0.58, z + 0.168, 0.07, 0.12, 0.012, C.butter);
  }
  b.box(0, 0.04, 0.4, 0.4, 0.4, 0.12, C.white);
  b.arch(0, 0.3, 0.462, 0.14, 0xb86f3a, 0, 0.5);
  b.glow(0, 0.04, 0.466, 0.22, 0.28, 0.01, C.butter);
  for (let i = 0; i < 3; i++) b.box(0, 0.04 + i * 0.02, 0.62 - i * 0.06, 0.34 + i * 0.1, 0.02, 0.08, C.stone2);
  for (const x of [-0.42, 0.42]) for (const y of [0.22, 0.42]) b.glow(x, y, 0.34, 0.12, 0.1, 0.01, C.butter);
  for (const x of [-0.3, 0.3]) {
    b.cyl(x, 1.22, -0.1, 0.01, 0.4, C.metal);
    b.hbox(x + 0.06, 1.5, -0.1, 0.12, 0.08, 0.01, C.coral);
  }
  tree(b, -0.95, 0.85, 1, C.leaf);
  tree(b, 0.95, 0.85, 1, C.leaf);
  return 1.78;
};

// AWAKE 醒村文化景觀園區：L 形排開的日式木造眷舍加黑瓦，中庭一棵大榕樹，彩色市集帳篷與燈串
L["awake-xingcun"] = (b) => {
  pad(b, 1.18, 0xe9ddc8, 0.04);
  kuhouse(b, -0.45, -0.7, 1.0, 0.42, 0);
  kuhouse(b, -0.82, 0.0, 0.9, 0.42, Math.PI / 2, 0xf3e1c2);
  kuhouse(b, 0.75, -0.55, 0.62, 0.4, 0, 0xf1d9d0);
  b.box(0.55, 0.04, 0.45, 0.5, 0.18, 0.36, C.wood);
  b.hip(0.55, 0.22, 0.45, 0.7, 0.14, 0.5, 0x4b4a55);
  b.glow(0.55, 0.1, 0.632, 0.3, 0.1, 0.01, C.butter);
  // 中庭榕樹
  b.cyl(0.0, 0.04, 0.0, 0.07, 0.5, C.trunk);
  b.leaf(0.0, 0.7, 0.0, 0.34, C.leafDark, 0.8);
  b.leaf(-0.24, 0.62, 0.08, 0.22, C.leaf);
  b.leaf(0.25, 0.64, -0.06, 0.24, C.leaf2);
  b.leaf(0.0, 0.88, 0.05, 0.2, C.leaf);
  // 市集帳篷
  [[-0.3, 0.55, C.coral], [0.0, 0.7, C.butter], [-0.58, 0.62, C.teal]].forEach(([x, z, col]) => {
    b.cyl(x - 0.1, 0.04, z, 0.012, 0.22, C.darkwood);
    b.cyl(x + 0.1, 0.04, z, 0.012, 0.22, C.darkwood);
    b.hip(x, 0.25, z, 0.3, 0.1, 0.22, col);
    b.box(x, 0.04, z, 0.2, 0.1, 0.1, C.woodLight);
  });
  // 燈串
  const poles = [[-0.8, 0.5], [0.3, 0.5], [0.3, -0.2], [-0.8, -0.35]];
  for (const [x, z] of poles) b.cyl(x, 0.04, z, 0.014, 0.4, C.darkwood);
  for (let i = 0; i < poles.length; i++) {
    const a = poles[i];
    const c = poles[(i + 1) % poles.length];
    b.rod([a[0], 0.42, a[1]], [c[0], 0.42, c[1]], 0.006, C.ink);
    for (let t = 0.2; t < 1; t += 0.2) b.bulb(a[0] + (c[0] - a[0]) * t, 0.4, a[1] + (c[1] - a[1]) * t, 0.022, C.butter);
  }
  tree(b, 0.95, 0.5, 1, C.leaf);
  return 1.25;
};

// 岡山樂群村：兩排整齊對望的日式木造眷舍夾著一條小巷，巷口木造門樓掛匾，巷底一棵老樟樹與長椅
L["lequn-village"] = (b) => {
  pad(b, 1.18, 0xe6dcc8, 0.04);
  b.box(0, 0.04, -0.05, 0.34, 0.012, 1.9, C.sand);
  for (let i = 0; i < 3; i++) {
    const z = -0.5 + i * 0.45;
    kuhouse(b, -0.55, z, 0.62, 0.38, Math.PI / 2, i % 2 ? 0xf3e1c2 : C.cream);
    kuhouse(b, 0.55, z, 0.62, 0.38, -Math.PI / 2, i % 2 ? C.cream : 0xefd8bd);
  }
  // 巷口木造門樓
  b.cyl(-0.24, 0.04, 0.85, 0.035, 0.42, C.darkwood);
  b.cyl(0.24, 0.04, 0.85, 0.035, 0.42, C.darkwood);
  b.box(0, 0.44, 0.85, 0.64, 0.05, 0.1, C.darkwood);
  b.gable(0, 0.49, 0.85, 0.76, 0.14, 0.2, 0x4b4a55);
  b.glow(0, 0.34, 0.89, 0.22, 0.08, 0.012, C.butter);
  // 巷底老樟樹與長椅
  b.cyl(0, 0.04, -0.7, 0.09, 0.6, C.trunk);
  b.leaf(0, 0.85, -0.7, 0.33, C.leafDark, 0.85);
  b.leaf(-0.27, 0.75, -0.64, 0.2, C.leaf);
  b.leaf(0.27, 0.78, -0.72, 0.22, C.leaf2);
  b.box(0, 0.04, -0.5, 0.28, 0.05, 0.08, C.woodLight);
  for (const s of [-0.1, 0.1]) b.hbox(s, 0.04, -0.5, 0.02, 0.05, 0.06, C.darkwood);
  for (let i = 0; i < 3; i++) {
    const z = -0.5 + i * 0.45;
    b.cyl(-0.26, 0.04, z + 0.22, 0.012, 0.2, C.darkwood);
    b.bulb(-0.26, 0.28, z + 0.22, 0.03, C.butter);
  }
  return 1.35;
};

export function buildLandmark(key, b, opt = {}) {
  const fn = L[key];
  return fn ? fn(b, opt) : 0;
}

// 光之穹頂的放射彩繪玻璃：同心圈 × 放射格，藍為主、夾紅黃綠紫，格與格之間是深色鉛條
function domeTexture() {
  const D = FORMOSA_DOME;
  const size = D.texture;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const g = cv.getContext("2d");
  const c = size / 2;
  g.fillStyle = D.lead;
  g.fillRect(0, 0, size, size);
  const rings = D.rings;
  for (let ri = 0; ri < rings.length; ri++) {
    const r0 = (ri === 0 ? 0 : rings[ri - 1][0]) * c;
    const r1 = rings[ri][0] * c;
    const n = rings[ri][1];
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2 + ri * 0.21;
      const a1 = ((i + 1) / n) * Math.PI * 2 + ri * 0.21;
      g.beginPath();
      g.arc(c, c, r1, a0, a1);
      g.arc(c, c, r0, a1, a0, true);
      g.closePath();
      g.fillStyle = D.colors[(i * 7 + ri * 3) % D.colors.length];
      g.fill();
      g.lineWidth = size / 160;
      g.strokeStyle = D.lead;
      g.stroke();
    }
  }
  // 中央的放射光芒與一圈金色光暈
  const glow = g.createRadialGradient(c, c, 0, c, c, rings[0][0] * c * 1.4);
  glow.addColorStop(0, "rgba(255,244,200,0.95)");
  glow.addColorStop(1, "rgba(255,244,200,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// 北海坑道（南竿）夜間的藍色光點（藍眼淚意象）：水道與坑道口一帶的小發光球，白天隱藏，夜間才亮；座標為地標設計空間，與 landmarks-matsu.js 的水道位置對應
const BEIHAI_BLUE = { color: 0x39c6ff, intensity: 2.2, radius: 0.022, pts: [
  [0.02, 0.07, -0.55], [-0.1, 0.07, -0.4], [0.12, 0.07, -0.3], [-0.04, 0.07, -0.15], [0.1, 0.07, -0.02], [-0.13, 0.07, 0.06],
  [0.0, 0.07, 0.2], [0.14, 0.07, 0.28], [-0.1, 0.07, 0.34], [0.05, 0.07, 0.48], [-0.2, 0.07, 0.56], [0.22, 0.07, 0.62],
  [0.0, 0.07, 0.72], [-0.3, 0.07, 0.78], [0.3, 0.07, 0.8], [0.12, 0.07, 0.9], [-0.12, 0.07, 0.95], [-0.02, 0.1, -0.62],
] };

function beihaiBlue({ x, y, z, k, rot, isl }) {
  const B = BEIHAI_BLUE;
  const geo = new THREE.SphereGeometry(B.radius, 10, 8);
  floatIsland(geo, isl);
  const mat = applyFloat(new THREE.MeshStandardMaterial({ color: 0x0a2a3a, emissive: B.color, emissiveIntensity: 0, roughness: 0.4, transparent: true, opacity: 0 }));
  const group = new THREE.Group();
  group.position.set(x, y, z);
  group.rotation.y = rot;
  group.scale.setScalar(k);
  group.visible = false;
  group.name = "beihai-blue-tears";
  for (const [px, py, pz] of B.pts) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(px, py, pz);
    m.frustumCulled = false;
    group.add(m);
  }
  return {
    meshes: [group],
    setNight(night) {
      group.visible = night > 0.02;
      mat.opacity = Math.min(1, night);
      mat.emissiveIntensity = night * B.intensity;
    },
  };
}

// 零件庫畫不出的部分：北海坑道的夜間藍光（beihaiBlue）、美麗島站的半透明彩繪玻璃穹頂（扁圓球冠，貼圖以俯視平面投影，放射紋才會從頂點散開）
export function landmarkExtras(key, { x, y, z, k, rot, isl }) {
  if (key === "beihai-tunnel-nangan") return beihaiBlue({ x, y, z, k, rot, isl });
  if (key !== "formosa-boulevard-station") return null;
  const D = FORMOSA_DOME;
  const geo = new THREE.SphereGeometry(D.radius, 56, 14, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, D.flat, 1);
  const pos = geo.getAttribute("position");
  const uv = geo.getAttribute("uv");
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.5 + pos.getX(i) / (2 * D.radius), 0.5 - pos.getZ(i) / (2 * D.radius));
  floatIsland(geo, isl);
  const tex = domeTexture();
  const mat = applyFloat(new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: D.dayGlow, roughness: 0.25, metalness: 0.05, transparent: true, opacity: D.opacity }));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y + D.baseY * k, z);
  mesh.rotation.y = rot;
  mesh.scale.setScalar(k);
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.name = "formosa-dome";
  return {
    meshes: [mesh],
    setNight(night) {
      mat.emissiveIntensity = D.dayGlow + night * (D.nightGlow - D.dayGlow);
    },
  };
}

