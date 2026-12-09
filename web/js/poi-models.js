// 19 種類別模型（原 12 種加上歷史與交通類 7 種）：在單位空間設計（底面 ±0.5、高 0 至 1.2，+z 朝南面向鏡頭），只用零件庫的圓潤基本形。
// 每個建模函式回傳模型頂端高度，立牌放在模型後側、高出頂端一點。
import { CLAY as C, POI } from "./config.js";

const pick = (r, list) => list[Math.floor(r() * list.length)];
const WALLS = [C.pink, C.butter, C.mint, C.lilac, C.sky, 0xffd9c4];
const ACCENTS = [C.peach, C.teal, C.coral, C.blue, C.purple, C.orange];

function wheel(b, x, z) {
  b.cyl(x, 0.1, z, 0.085, 0.04, C.ink, Math.PI / 2);
  b.ball(x, 0.1, z + 0.045, 0.03, C.white);
}

function scallops(b, x0, x1, y, z, n, colA, colB) {
  for (let i = 0; i < n; i++) b.ball(x0 + ((i + 0.5) / n) * (x1 - x0), y, z, 0.034, i % 2 ? colB : colA);
}

function tree(b, x, z, s, col) {
  b.cyl(x, 0, z, 0.028 * s, 0.18 * s, C.trunk);
  b.leaf(x, 0.26 * s, z, 0.13 * s, col);
  b.leaf(x + 0.05 * s, 0.37 * s, z - 0.02 * s, 0.09 * s, col);
}

const M = {};

// 店面：粉彩小店、條紋遮雨棚加圓點花邊、招牌、櫥窗
M.shop = (b, r) => {
  const wall = pick(r, WALLS);
  const acc = pick(r, ACCENTS);
  b.box(0, 0, -0.05, 0.8, 0.56, 0.6, wall);
  b.box(0, 0.54, -0.05, 0.88, 0.08, 0.68, C.cream);
  b.box(0, 0.62, 0.2, 0.52, 0.15, 0.07, C.white);
  b.hbox(0, 0.655, 0.236, 0.4, 0.07, 0.01, acc);
  for (let i = 0; i < 6; i++) b.hbox(-0.4 + (i + 0.5) * (0.8 / 6), 0.4, 0.25, 0.8 / 6, 0.03, 0.22, i % 2 ? C.white : acc, 0, 0.45);
  scallops(b, -0.4, 0.4, 0.35, 0.43, 6, acc, C.white);
  b.glow(-0.18, 0.08, 0.255, 0.28, 0.2, 0.02, C.glass);
  b.box(0.2, 0, 0.25, 0.16, 0.3, 0.04, C.darkwood);
  b.cyl(0.36, 0, 0.34, 0.05, 0.07, C.terracotta);
  b.leaf(0.36, 0.12, 0.34, 0.06, C.leaf);
  return 0.77;
};

// 小吃攤車：攤車加條紋頂棚、小招牌、蒸籠冒煙、湯鍋、紅燈籠
M.stall = (b, r) => {
  const body = pick(r, [C.coral, C.peach, C.orange, C.teal]);
  b.box(0, 0.1, 0, 0.72, 0.32, 0.42, body);
  b.hbox(0, 0.22, 0.212, 0.6, 0.06, 0.01, C.white);
  b.box(0, 0.42, 0, 0.78, 0.05, 0.48, C.cream);
  wheel(b, -0.24, 0.2);
  wheel(b, 0.24, 0.2);
  wheel(b, -0.24, -0.24);
  wheel(b, 0.24, -0.24);
  for (const [x, z] of [[-0.33, -0.19], [0.33, -0.19], [-0.33, 0.19], [0.33, 0.19]]) b.cyl(x, 0.46, z, 0.016, 0.4, C.white);
  for (let i = 0; i < 5; i++) b.box(-0.42 + (i + 0.5) * 0.168, 0.86, 0, 0.168, 0.07, 0.56, i % 2 ? C.white : C.red);
  scallops(b, -0.42, 0.42, 0.84, 0.29, 5, C.red, C.white);
  b.box(0, 0.93, 0.04, 0.42, 0.15, 0.05, C.white);
  b.hbox(0, 0.965, 0.066, 0.32, 0.07, 0.01, C.red);
  b.cyl(-0.16, 0.47, 0.03, 0.12, 0.08, C.wood);
  b.cyl(-0.16, 0.55, 0.03, 0.12, 0.08, C.woodLight);
  b.dome(-0.16, 0.63, 0.03, 0.12, C.wood, 0.7);
  b.ball(-0.13, 0.78, 0.03, 0.04, C.steam);
  b.ball(-0.19, 0.83, 0.01, 0.034, C.steam);
  b.cyl(0.16, 0.47, 0.04, 0.1, 0.1, C.metal);
  b.cyl(0.16, 0.565, 0.04, 0.085, 0.012, C.butter);
  b.cyl(-0.1, 0, 0.38, 0.05, 0.12, C.red);
  b.cyl(0.12, 0, 0.38, 0.05, 0.12, C.red);
  b.bulb(0.34, 0.76, 0.22, 0.05, C.red);
  return 1.02;
};

// 咖啡館：小屋加斜屋頂、屋頂大咖啡杯、戶外小桌與陽傘
M.cafe = (b, r) => {
  const roof = pick(r, [C.teal, C.peach, C.blue, C.purple]);
  b.box(-0.13, 0, -0.12, 0.56, 0.48, 0.46, C.cream);
  b.gable(-0.13, 0.48, -0.12, 0.64, 0.22, 0.56, roof);
  b.glow(-0.24, 0.1, 0.115, 0.2, 0.22, 0.02, C.glass);
  b.box(0.02, 0, 0.11, 0.12, 0.28, 0.03, C.wood);
  b.hbox(-0.13, 0.34, 0.12, 0.5, 0.025, 0.13, roof, 0, 0.4);
  b.cyl(-0.13, 0.66, -0.12, 0.08, 0.12, C.white);
  b.cyl(-0.13, 0.775, -0.12, 0.07, 0.012, C.darkwood);
  b.torus(-0.04, 0.72, -0.12, 0.035, C.white, Math.PI / 2, Math.PI / 2);
  for (const [x, z, c] of [[0.32, 0.27, C.peach], [0.32, -0.16, C.butter]]) {
    b.cyl(x, 0, z, 0.012, 0.17, C.ink);
    b.cyl(x, 0.17, z, 0.08, 0.02, C.white);
    b.cyl(x, 0.19, z, 0.01, 0.22, C.white);
    b.cone(x, 0.36, z, 0.16, 0.09, c);
    b.ball(x, 0.46, z, 0.02, C.white);
    b.box(x - 0.12, 0, z, 0.07, 0.1, 0.07, C.wood);
    b.box(x + 0.12, 0, z, 0.07, 0.1, 0.07, C.wood);
  }
  return 0.82;
};

// 冰品車：小推車頂著一支超大雙球冰淇淋
M.icecart = (b, r) => {
  const body = pick(r, [C.mint, C.pink, C.sky, C.butter]);
  b.box(0, 0.1, 0, 0.62, 0.3, 0.38, body);
  b.hbox(0, 0.2, 0.191, 0.5, 0.05, 0.01, C.white);
  b.box(0, 0.4, 0, 0.66, 0.05, 0.42, C.white);
  wheel(b, -0.2, 0.18);
  wheel(b, 0.2, 0.18);
  wheel(b, -0.2, -0.22);
  wheel(b, 0.2, -0.22);
  b.rod([0.31, 0.3, -0.12], [0.44, 0.42, -0.12], 0.015, C.ink);
  b.rod([0.31, 0.3, 0.12], [0.44, 0.42, 0.12], 0.015, C.ink);
  b.cone(0, 0.78, 0, 0.13, 0.34, C.wood, Math.PI);
  b.ball(0, 0.84, 0, 0.15, pick(r, [C.pink, C.peach, C.butter]));
  b.ball(0, 0.99, 0, 0.12, pick(r, [C.mint, C.lilac, C.sky]));
  b.ball(0.08, 0.8, 0.09, 0.04, C.pink);
  b.ball(0, 1.13, 0, 0.04, C.red);
  return 1.17;
};

// 市場棚：大屋頂下一排攤位，攤上堆滿彩色蔬果
M.market = (b, r) => {
  const roof = pick(r, [C.roof, C.teal, C.blue, C.orange]);
  b.box(0, 0, 0, 0.96, 0.04, 0.72, C.stone);
  for (const [x, z] of [[-0.42, -0.28], [0.42, -0.28], [-0.42, 0.28], [0.42, 0.28]]) b.cyl(x, 0.04, z, 0.025, 0.46, C.white);
  b.gable(0, 0.5, 0, 1.0, 0.22, 0.78, roof);
  b.box(0, 0.6, 0.38, 0.38, 0.11, 0.03, C.white);
  const fruit = [C.orange, C.red, C.leaf, C.butter, C.purple];
  for (const x of [-0.3, 0, 0.3]) {
    b.box(x, 0.04, 0.06, 0.26, 0.18, 0.3, C.wood);
    for (let i = 0; i < 3; i++) b.ball(x - 0.07 + i * 0.07, 0.26, 0.08, 0.045, fruit[Math.floor(r() * fruit.length)]);
    b.hbox(x, 0.36, 0.22, 0.26, 0.025, 0.12, pick(r, ACCENTS), 0, 0.4);
    b.bulb(x, 0.44, -0.02, 0.03, C.butter);
  }
  return 0.74;
};

// 老街：三棟連棟騎樓，二樓外推、拱形山牆、直立招牌
M.oldstreet = (b, r) => {
  const hs = [0.62, 0.8, 0.7].sort(() => r() - 0.5);
  [-0.32, 0, 0.32].forEach((x, i) => {
    const h = hs[i];
    const col = pick(r, [C.cream, C.pink, C.butter, C.mint, 0xf3d2b8]);
    b.box(x, 0, -0.1, 0.3, h, 0.46, col);
    b.box(x, 0.25, 0.18, 0.3, h - 0.25, 0.13, col);
    b.box(x - 0.125, 0, 0.215, 0.045, 0.25, 0.045, C.white);
    b.box(x + 0.125, 0, 0.215, 0.045, 0.25, 0.045, C.white);
    b.glow(x, 0.03, 0.135, 0.15, 0.17, 0.01, C.glass);
    b.glow(x, 0.34, 0.246, 0.13, 0.12, 0.01, C.glass);
    if (h > 0.68) b.glow(x, 0.52, 0.246, 0.13, 0.1, 0.01, C.glass);
    b.box(x, h - 0.02, 0.18, 0.3, 0.08, 0.14, C.white);
    b.arch(x, h + 0.06, 0.24, 0.08, C.white);
    if (i !== 1) b.box(x + 0.14, 0.3, 0.27, 0.04, 0.2, 0.04, i ? C.red : C.teal);
  });
  return Math.max(...hs) + 0.14;
};

// 展館：基座、一排立柱、三角山牆屋頂
M.museum = (b, r) => {
  const roof = pick(r, [C.roofGray, C.teal, C.roof]);
  b.box(0, 0, 0, 0.92, 0.08, 0.74, C.stone);
  b.box(0, 0, 0.37, 0.5, 0.05, 0.12, C.stone2);
  b.box(0, 0.08, -0.08, 0.8, 0.42, 0.5, C.cream);
  for (let i = 0; i < 5; i++) b.cyl(-0.3 + i * 0.15, 0.08, 0.26, 0.034, 0.4, C.white);
  b.box(0, 0.48, 0.03, 0.86, 0.07, 0.64, C.white);
  b.gable(0, 0.55, 0.03, 0.68, 0.26, 0.9, roof, Math.PI / 2);
  b.glow(-0.15, 0.16, 0.172, 0.08, 0.2, 0.01, C.glass);
  b.glow(0.15, 0.16, 0.172, 0.08, 0.2, 0.01, C.glass);
  b.ball(0, 0.68, 0.36, 0.04, C.gold);
  return 0.84;
};

// 觀景塔：細高塔身、一層層窗光、圓形觀景台、天線紅燈
M.tower = (b, r) => {
  const col = pick(r, [C.sky, C.lilac, C.mint, C.pink]);
  b.box(0, 0, 0, 0.52, 0.14, 0.52, C.stone);
  b.box(0, 0.14, 0, 0.34, 0.68, 0.34, col);
  for (let y = 0.22; y < 0.76; y += 0.13) {
    b.glow(0, y, 0.171, 0.24, 0.06, 0.01, C.glass);
    b.glow(0.171, y, 0, 0.01, 0.06, 0.24, C.glass);
  }
  b.cyl(0, 0.8, 0, 0.25, 0.06, C.white);
  b.gcyl(0, 0.86, 0, 0.24, 0.08, C.glass);
  b.cyl(0, 0.94, 0, 0.26, 0.04, C.white);
  b.dome(0, 0.98, 0, 0.2, C.peach, 0.6);
  b.cyl(0, 1.08, 0, 0.012, 0.1, C.white);
  b.bulb(0, 1.19, 0, 0.026, C.red);
  return 1.2;
};

// 公園：圓形草地、樹、小池、長椅、路燈與花
M.park = (b, r) => {
  b.cyl(0, 0, 0, 0.5, 0.04, C.grass);
  b.cyl(0.14, 0.04, 0.12, 0.17, 0.012, C.water);
  b.torus(0.14, 0.05, 0.12, 0.17, C.stone, 0, 0, 0.25);
  tree(b, -0.26, -0.16, 1.15, C.leaf);
  tree(b, 0.12, -0.28, 0.95, C.leafDark);
  tree(b, -0.3, 0.2, 0.85, C.leaf2);
  b.box(-0.03, 0.08, 0.32, 0.2, 0.025, 0.07, C.wood);
  b.box(-0.03, 0.1, 0.29, 0.2, 0.07, 0.015, C.wood);
  b.hbox(-0.11, 0.04, 0.32, 0.02, 0.05, 0.06, C.ink);
  b.hbox(0.05, 0.04, 0.32, 0.02, 0.05, 0.06, C.ink);
  b.cyl(0.37, 0.04, -0.06, 0.012, 0.26, C.ink);
  b.bulb(0.37, 0.32, -0.06, 0.032, C.butter);
  for (const [x, z, c] of [[0.34, 0.3, C.pink], [-0.04, 0.0, C.butter], [0.3, -0.12, C.white]]) {
    b.leaf(x, 0.08, z, 0.05, C.leafDark, 0.8);
    b.ball(x, 0.13, z, 0.025, c);
  }
  return 0.58;
};

// 廟宇：台基、紅柱、燕尾翹脊的屋頂、屋脊寶珠、紅燈籠、香爐
M.temple = (b, r) => {
  b.box(0, 0, 0, 0.94, 0.08, 0.74, C.stone);
  b.box(0, 0.08, -0.06, 0.7, 0.34, 0.44, 0xf3d9b8);
  for (const x of [-0.28, -0.1, 0.1, 0.28]) b.cyl(x, 0.08, 0.2, 0.03, 0.34, C.red);
  b.box(0, 0.08, 0.165, 0.2, 0.24, 0.02, C.red);
  b.glow(-0.2, 0.18, 0.166, 0.1, 0.1, 0.01, C.butter);
  b.glow(0.2, 0.18, 0.166, 0.1, 0.1, 0.01, C.butter);
  b.gable(0, 0.42, -0.02, 0.86, 0.2, 0.62, C.orange);
  b.box(0, 0.6, -0.02, 0.8, 0.055, 0.07, C.roofDark);
  b.cone(0.42, 0.6, -0.02, 0.04, 0.22, C.roofDark, 0, -0.95);
  b.cone(-0.42, 0.6, -0.02, 0.04, 0.22, C.roofDark, 0, 0.95);
  b.ball(0, 0.69, -0.02, 0.05, C.gold);
  b.ball(0.2, 0.68, -0.02, 0.035, C.teal);
  b.ball(-0.2, 0.68, -0.02, 0.035, C.teal);
  b.bulb(0.25, 0.32, 0.27, 0.05, C.red);
  b.bulb(-0.25, 0.32, 0.27, 0.05, C.red);
  b.cyl(0, 0.08, 0.32, 0.06, 0.08, C.gold);
  b.ball(0.02, 0.23, 0.32, 0.03, C.steam);
  return 0.74;
};

// 小山：綠色圓丘、步道石階、山頂小旗
M.mountain = (b, r) => {
  const H = 0.6;
  b.dome(0, 0, 0, 0.5, C.leaf, H / 0.5);
  b.dome(-0.22, 0, 0.14, 0.26, C.leaf2, 1.0);
  b.dome(0.24, 0, -0.14, 0.24, C.leafDark, 1.3);
  for (let i = 0; i < 9; i++) {
    const t = i / 9;
    const a = -0.6 + t * 4.2;
    const rr = 0.44 * (1 - t);
    const y = H * Math.sqrt(Math.max(0, 1 - (rr / 0.5) ** 2));
    b.box(Math.sin(a) * rr, y - 0.02, Math.cos(a) * rr, 0.07, 0.04, 0.05, C.stone, a);
  }
  b.leaf(-0.2, 0.36, -0.12, 0.07, C.leafDark);
  b.leaf(0.16, 0.4, 0.14, 0.06, C.leafDark);
  b.cyl(0, H - 0.02, 0, 0.012, 0.3, C.white);
  b.box(0.075, H + 0.18, 0, 0.13, 0.08, 0.012, C.red);
  return H + 0.3;
};

// 沙灘：沙地、海水灣、雙色陽傘、浴巾、直立救生圈、小水桶
M.beach = (b, r) => {
  b.cyl(0, 0, 0, 0.5, 0.05, C.sand);
  b.cyl(-0.12, 0.05, -0.2, 0.25, 0.012, C.water);
  b.torus(-0.12, 0.056, -0.2, 0.25, C.white, 0, 0, 0.2);
  b.cyl(0.2, 0.05, 0.1, 0.012, 0.36, C.white);
  b.cone(0.2, 0.36, 0.1, 0.22, 0.12, C.peach);
  b.cone(0.2, 0.42, 0.1, 0.11, 0.06, C.white);
  b.ball(0.2, 0.49, 0.1, 0.024, C.peach);
  b.box(0.03, 0.05, 0.27, 0.24, 0.012, 0.12, C.mint);
  b.hbox(0.03, 0.062, 0.27, 0.06, 0.004, 0.12, C.white);
  b.torus(-0.3, 0.18, 0.22, 0.1, C.red, Math.PI / 2);
  b.ball(-0.4, 0.18, 0.22, 0.03, C.white);
  b.ball(-0.2, 0.18, 0.22, 0.03, C.white);
  b.cyl(0.33, 0.05, 0.3, 0.045, 0.07, C.butter);
  return 0.6;
};


// ── 以下 7 種為歷史與交通類（研究檔 subcategory 決定，見 tools/poi/categories.py 的 SUBCATEGORY_MODEL）──

// 坑道：岩丘正面一座石砌拱形洞口、黑洞、洞前小石階，岩上長幾叢綠
M.tunnel = (b, r) => {
  b.crag(0.02, 0, -0.1, 0.46, 0.78, C.mud2, 0.5);
  b.crag(-0.34, 0, 0.08, 0.2, 0.4, C.mud, 1.3);
  b.crag(0.34, 0, -0.2, 0.2, 0.46, C.mud, 2.2);
  b.leaf(-0.18, 0.62, -0.14, 0.07, C.leafDark);
  b.leaf(0.18, 0.5, -0.22, 0.06, C.leaf);
  b.box(0, 0, 0.2, 0.52, 0.34, 0.14, C.stone2);
  b.arch(0, 0.34, 0.27, 0.26, C.stone2, 0, 0.55);
  b.cyl(0, 0.17, 0.26, 0.14, 0.1, C.ink, Math.PI / 2);
  b.box(0, 0.01, 0.28, 0.28, 0.16, 0.1, C.ink);
  b.box(0, 0, 0.36, 0.34, 0.035, 0.1, C.stone);
  b.box(-0.2, 0.04, 0.34, 0.07, 0.09, 0.07, C.darkwood);
  b.bulb(-0.2, 0.17, 0.34, 0.03, C.butter);
  return 0.8;
};

// 碉堡據點：低矮灰色碉堡、頂板、射口與伸出的砲管、門前沙包、小旗
M.fort = (b, r) => {
  b.box(0, 0, 0, 0.92, 0.08, 0.74, C.mud2);
  b.box(0, 0.08, -0.04, 0.7, 0.32, 0.5, C.roofGray);
  b.box(0, 0.4, -0.04, 0.78, 0.07, 0.58, C.stone2);
  b.box(0, 0.47, -0.08, 0.5, 0.05, 0.3, C.mud);
  b.box(-0.2, 0.24, 0.212, 0.2, 0.07, 0.03, C.ink);
  b.box(0.2, 0.24, 0.212, 0.2, 0.07, 0.03, C.ink);
  b.cyl(0, 0.3, 0.1, 0.05, 0.38, C.ink, Math.PI / 2);
  b.cyl(0, 0.3, 0.46, 0.065, 0.04, C.metal, Math.PI / 2);
  for (let i = 0; i < 6; i++) b.blob(-0.3 + i * 0.12, 0.12, 0.34, 0.06, 0.04, 0.045, C.sand, i * 0.3);
  for (let i = 0; i < 4; i++) b.blob(-0.24 + i * 0.12, 0.19, 0.34, 0.06, 0.04, 0.045, C.woodLight, i * 0.5);
  b.cyl(0.32, 0.47, -0.2, 0.012, 0.32, C.white);
  b.box(0.38, 0.7, -0.2, 0.13, 0.08, 0.012, C.red);
  return 0.82;
};

// 聚落：三棟花崗石砌的小屋、紅瓦屋頂壓著石塊、木門與窗
M.village = (b, r) => {
  const houses = [[-0.27, -0.12, 0.34, 0.3, 0.3, C.stone2], [0.2, -0.16, 0.4, 0.34, 0.38, C.mud], [0.0, 0.2, 0.3, 0.26, 0.26, C.stone]];
  houses.forEach(([x, z, w, d, h, wall], i) => {
    b.box(x, 0, z, w, h, d, wall);
    b.gable(x, h, z, w + 0.08, 0.16, d + 0.06, i === 1 ? C.roofDark : C.roof);
    for (let k = -1; k <= 1; k++) b.ball(x + k * 0.09, h + 0.075 - Math.abs(k) * 0.02, z + 0.06, 0.025, C.stone2);
    b.glow(x - w * 0.22, h * 0.45, z + d / 2 + 0.005, 0.08, 0.09, 0.012, C.glass);
    b.box(x + w * 0.2, 0, z + d / 2 + 0.005, 0.08, 0.17, 0.012, C.darkwood);
  });
  b.box(0, 0, 0.42, 0.9, 0.04, 0.05, C.stone2);
  b.leaf(-0.4, 0, 0.3, 0.08, C.leafDark);
  return 0.62;
};

// 石碑：草地上的石基座、一塊高立的石碑、碑面三道紅色刻字、碑頂小簷
M.monument = (b, r) => {
  b.cyl(0, 0, 0, 0.5, 0.04, C.grass);
  b.box(0, 0.04, 0, 0.62, 0.1, 0.46, C.stone2);
  b.box(0, 0.14, 0, 0.5, 0.08, 0.34, C.stone);
  b.box(0, 0.22, 0, 0.3, 0.62, 0.12, C.mud2);
  b.box(0, 0.84, 0, 0.36, 0.06, 0.18, C.stone2);
  for (let i = 0; i < 3; i++) b.hbox(-0.07 + i * 0.07, 0.36, 0.062, 0.028, 0.38, 0.01, C.red);
  tree(b, -0.36, 0.18, 1.0, C.leaf);
  tree(b, 0.36, -0.14, 0.85, C.leafDark);
  b.ball(0.2, 0.06, 0.3, 0.04, C.pink);
  return 0.9;
};

// 燈塔：白色圓塔、紅色腰帶、黑色環廊、發光的燈室加紅色圓頂，旁邊一間白色小平房
M.lighthouse = (b, r) => {
  b.cyl(0, 0, 0, 0.42, 0.05, C.stone2);
  b.cyl(0, 0.05, 0, 0.2, 0.06, C.stone);
  b.cyl(0, 0.11, 0, 0.17, 0.3, C.white);
  b.cyl(0, 0.41, 0, 0.145, 0.3, C.white);
  b.cyl(0, 0.3, 0, 0.162, 0.07, C.red);
  b.cyl(0, 0.71, 0, 0.2, 0.035, C.ink);
  b.gcyl(0, 0.745, 0, 0.1, 0.16, C.butter);
  b.cone(0, 0.905, 0, 0.14, 0.13, C.red);
  b.ball(0, 1.05, 0, 0.025, C.gold);
  b.glow(0, 0.5, 0.146, 0.05, 0.08, 0.012, C.glass);
  b.box(0.3, 0, 0.1, 0.28, 0.18, 0.26, C.white);
  b.gable(0.3, 0.18, 0.1, 0.32, 0.1, 0.3, C.roofDark);
  b.glow(0.3, 0.07, 0.232, 0.1, 0.07, 0.012, C.glass);
  return 1.08;
};

// 碼頭：石砌岸壁、伸向水面的木棧橋、橋邊一艘小漁船（紅船身、白艙、小旗）、繫船柱與貨箱
M.pier = (b, r) => {
  b.box(0, 0, -0.24, 0.96, 0.1, 0.44, C.stone2);
  b.cyl(0.2, 0, 0.2, 0.32, 0.022, C.water);
  b.box(-0.16, 0, 0.12, 0.2, 0.07, 0.62, C.woodLight);
  for (let i = 0; i < 4; i++) b.hbox(-0.16, 0.07, -0.1 + i * 0.16, 0.2, 0.008, 0.012, C.darkwood);
  b.box(0.22, 0.03, 0.18, 0.2, 0.08, 0.4, C.coral);
  b.box(0.22, 0.11, 0.14, 0.13, 0.1, 0.14, C.white);
  b.glow(0.22, 0.13, 0.213, 0.07, 0.05, 0.01, C.glass);
  b.cyl(0.22, 0.11, 0.3, 0.01, 0.22, C.white);
  b.box(0.27, 0.29, 0.3, 0.09, 0.05, 0.01, C.red);
  b.cyl(-0.16, 0.07, 0.42, 0.022, 0.06, C.ink);
  b.cyl(-0.26, 0.07, 0.42, 0.022, 0.06, C.ink);
  b.box(-0.36, 0.1, -0.2, 0.15, 0.11, 0.15, C.wood);
  b.box(-0.2, 0.1, -0.3, 0.12, 0.08, 0.12, C.woodLight);
  b.cyl(0.36, 0.1, -0.3, 0.012, 0.3, C.ink);
  b.bulb(0.36, 0.42, -0.3, 0.035, C.butter);
  return 0.5;
};

// 機場：灰色停機坪與一條白色虛線跑道、粉紅屋頂的小航廈、白色塔台加玻璃台頂、跑道上一架小飛機
M.airport = (b, r) => {
  b.box(0, 0, 0, 0.96, 0.04, 0.8, C.mud2);
  b.hbox(0, 0.04, 0.3, 0.94, 0.015, 0.22, C.roofGray);
  for (let i = 0; i < 5; i++) b.hbox(-0.36 + i * 0.18, 0.055, 0.3, 0.1, 0.006, 0.025, C.white);
  b.box(-0.14, 0.04, -0.14, 0.62, 0.2, 0.34, C.cream);
  b.box(-0.14, 0.24, -0.14, 0.7, 0.05, 0.42, C.pink);
  b.glow(-0.14, 0.1, 0.032, 0.5, 0.08, 0.012, C.glass);
  b.cyl(0.34, 0.04, -0.18, 0.045, 0.5, C.white);
  b.gcyl(0.34, 0.54, -0.18, 0.08, 0.1, C.glass);
  b.cyl(0.34, 0.64, -0.18, 0.1, 0.025, C.pink);
  b.cyl(0.34, 0.665, -0.18, 0.008, 0.1, C.white);
  b.box(-0.2, 0.06, 0.3, 0.26, 0.045, 0.065, C.white);
  b.box(-0.2, 0.07, 0.3, 0.06, 0.012, 0.24, C.white);
  b.box(-0.32, 0.08, 0.3, 0.03, 0.075, 0.012, C.red);
  return 0.8;
};


export function buildModel(model, b, r) {
  return (M[model] ?? M.shop)(b, r);
}

// 立牌：模型後側一根白桿，上頭是類別色圓牌（food 蜜桃粉、spot 薄荷）加白色圓心
export function buildSign(b, kind, top) {
  const col = POI.sign[kind] ?? POI.sign.spot;
  const y = top + 0.24;
  b.cyl(0.4, 0, -0.36, 0.016, y, C.white);
  b.cyl(0.4, y, -0.38, 0.12, 0.05, col, Math.PI / 2);
  b.cyl(0.4, y, -0.329, 0.055, 0.012, C.white, Math.PI / 2);
  return y + 0.12;
}

// 圖釘：店家的位置放不下模型時只剩圖釘（細桿加圓頭加白點），單位空間桿高 0.55、圓頭球心 0.72；回傳頂端高度
export function buildPin(b, kind) {
  const col = POI.sign[kind] ?? POI.sign.spot;
  b.cyl(0, 0, 0, 0.03, 0.55, C.white);
  b.ball(0, 0.72, 0, 0.19, col);
  b.ball(0, 0.77, 0.1, 0.055, C.white);
  return 0.91;
}
