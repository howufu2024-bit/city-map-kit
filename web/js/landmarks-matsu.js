// 馬祖地標：依 docs/landmarks/features.md「馬祖」段的外觀特徵建模。
// 設計空間、座標與只用零件庫基本形的規則同 landmarks.js（±1.2、地面 y = 0、+z 朝南面向鏡頭），每個函式回傳模型高度。
import { CLAY as C } from "./config.js";

// 圓形燈塔共用：石基座、略收的圓筒塔身（分兩段）、外挑維修平台加欄杆、發光燈室、圓頂與風向標。回傳塔頂高度
function lighthouseTower(b, o) {
  const { x, z, r0, r1, h, body, base, dome, rail, rails = 12 } = o;
  b.cyl(x, 0, z, r0 * 1.45, 0.07, base);
  b.cyl(x, 0.07, z, r0 * 1.2, 0.06, C.stone);
  const y0 = 0.13;
  const rm = (r0 + r1) / 2;
  b.cyl(x, y0, z, r0, h * 0.5, body);
  b.cyl(x, y0 + h * 0.5, z, rm, h * 0.5, body);
  const yb = y0 + h;
  // 維修平台：底下一圈石塊托架，上面是欄杆
  b.cyl(x, yb, z, r1 * 1.38, 0.045, base);
  b.cyl(x, yb + 0.045, z, r1 * 1.3, 0.025, C.stone);
  for (let i = 0; i < rails; i++) {
    const a = (i / rails) * Math.PI * 2;
    b.cyl(x + Math.cos(a) * r1 * 1.3, yb + 0.07, z + Math.sin(a) * r1 * 1.3, 0.008, 0.08, rail);
  }
  b.torus(x, yb + 0.15, z, r1 * 1.3, rail, Math.PI / 2, 0, 0.12);
  // 燈室
  const yl = yb + 0.07;
  b.gcyl(x, yl, z, r1 * 0.9, 0.2, C.butter);
  b.cyl(x, yl + 0.2, z, r1 * 1.05, 0.03, dome);
  b.dome(x, yl + 0.23, z, r1 * 0.98, dome, 1.15);
  b.cyl(x, yl + 0.23 + r1 * 1.1, z, 0.01, 0.1, dome);
  b.ball(x, yl + 0.34 + r1 * 1.1, z, 0.022, C.gold);
  return yl + 0.34 + r1 * 1.1;
}

// 霧砲：石砌小基座上斜指向海面的黑色短砲管
function fogCannon(b, x, z, ry) {
  const f = b.sub(x, z, ry);
  f.box(0, 0, 0, 0.2, 0.08, 0.26, C.stone2);
  f.cyl(0, 0.08, 0, 0.05, 0.06, C.ink);
  f.cyl(0, 0.13, 0.04, 0.032, 0.2, C.ink, 1.05, 0);
}

// 東湧燈塔：白色圓塔（紅磚砌、外刷白）立在扇形花崗石平台上，頂層外繞環形陽台，塔旁兩門霧砲與白色平房
export const MATSU = {};

MATSU["dongyong-lighthouse"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.grass);
  // 扇形花崗石鋪面平台，開口朝海（+z）
  b.cyl(-0.1, 0.04, -0.12, 0.78, 0.04, C.stone2);
  b.box(-0.1, 0.04, 0.3, 1.1, 0.04, 0.5, C.stone2);
  const top = lighthouseTower(b, { x: -0.1, z: -0.2, r0: 0.3, r1: 0.23, h: 1.12, body: C.white, base: C.stone2, dome: C.ink, rail: C.white });
  b.arch(-0.1, 0.26, 0.1, 0.07, C.ink);
  b.glow(-0.1, 0.78, 0.04, 0.06, 0.12, 0.012, C.glass);
  b.glow(-0.1, 1.05, 0.0, 0.05, 0.1, 0.012, C.glass);
  fogCannon(b, -0.62, 0.52, -0.5);
  fogCannon(b, 0.42, 0.62, 0.25);
  // 塔旁白色平房
  b.box(0.7, 0.04, -0.3, 0.62, 0.3, 0.46, C.white);
  b.gable(0.7, 0.34, -0.3, 0.7, 0.2, 0.52, C.roofGray, 0);
  b.glow(0.55, 0.14, -0.065, 0.12, 0.12, 0.012, C.glass);
  b.glow(0.85, 0.14, -0.065, 0.12, 0.12, 0.012, C.glass);
  b.box(0.7, 0.04, -0.065, 0.1, 0.18, 0.012, C.darkwood);
  return top;
};

// 東莒島燈塔：花崗石砌的白色直筒圓塔，拱門入口、方窗，維修平台下一圈石塊托架；塔前草地上一道白色低矮防風牆，旁邊是辦公房舍
MATSU["dongju-lighthouse"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.grass);
  const top = lighthouseTower(b, { x: -0.25, z: -0.25, r0: 0.28, r1: 0.25, h: 1.28, body: C.white, base: C.stone2, dome: C.ink, rail: C.stone2 });
  // 石砌的痕跡：塔身下段一圈石帶
  b.cyl(-0.25, 0.13, -0.25, 0.285, 0.1, C.stone2);
  b.cyl(-0.25, 0.7, -0.25, 0.267, 0.03, C.stone2);
  b.arch(-0.25, 0.22, 0.03, 0.075, C.stone2);
  b.box(-0.25, 0.13, 0.03, 0.09, 0.15, 0.012, C.darkwood);
  b.glow(-0.25, 0.62, 0.02, 0.06, 0.08, 0.012, C.glass);
  b.glow(-0.25, 1.0, -0.01, 0.06, 0.08, 0.012, C.glass);
  // 防風牆：由塔前橫向延伸的白色矮牆
  b.box(0.2, 0.04, 0.5, 1.5, 0.14, 0.06, C.white);
  b.box(0.2, 0.18, 0.5, 1.54, 0.02, 0.09, C.stone);
  // 辦公房舍：白色長屋加灰瓦屋頂
  b.box(0.68, 0.04, -0.3, 0.7, 0.3, 0.42, C.white);
  b.gable(0.68, 0.34, -0.3, 0.78, 0.18, 0.48, C.roofGray, 0);
  b.glow(0.5, 0.14, -0.085, 0.12, 0.12, 0.012, C.glass);
  b.glow(0.86, 0.14, -0.085, 0.12, 0.12, 0.012, C.glass);
  b.box(0.68, 0.04, -0.085, 0.1, 0.18, 0.012, C.darkwood);
  return top;
};

// 媽祖巨神像：馬港天后宮右側山丘上的白色花崗石立像，前方有船型觀景平台（平台長約 32.5 m、寬約 26 m）。
// 模型：草丘上兩層石台座，立像（長袍圓錐加肩、頭戴冕冠、手持如意），台座前方是木色船型平台（船頭朝海 +z），台下留坑道口
MATSU["mazu-giant-statue"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.grass);
  b.cyl(0, 0.04, -0.35, 0.8, 0.08, C.leaf);
  // 船型觀景平台：長方甲板加菱形船頭，兩側護欄，台下坑道口
  b.box(0, 0.05, 0.5, 0.95, 0.07, 0.7, C.woodLight);
  b.box(0, 0.05, 0.98, 0.5, 0.07, 0.5, C.woodLight, Math.PI / 4);
  b.hbox(-0.46, 0.12, 0.5, 0.025, 0.07, 0.7, C.darkwood);
  b.hbox(0.46, 0.12, 0.5, 0.025, 0.07, 0.7, C.darkwood);
  b.arch(0, 0.04, 0.16, 0.1, C.ink);
  // 台座兩層
  b.box(0, 0.08, -0.35, 0.78, 0.2, 0.62, C.stone2);
  b.box(0, 0.28, -0.35, 0.56, 0.18, 0.44, C.stone);
  // 立像：寬袍、披肩、雙手持如意、頭與冕冠
  b.cone(0, 0.46, -0.35, 0.3, 0.78, C.white);
  b.blob(0, 1.1, -0.35, 0.2, 0.13, 0.13, C.white);
  b.ball(0, 1.3, -0.35, 0.095, C.white);
  b.box(0, 1.38, -0.35, 0.26, 0.025, 0.16, C.white);
  for (const x of [-0.11, -0.055, 0, 0.055, 0.11]) b.cyl(x, 1.25, -0.24, 0.007, 0.13, C.gold);
  b.rod([0.12, 0.78, -0.2], [0.2, 0.98, -0.18], 0.018, C.gold);
  b.ball(0.2, 1.0, -0.18, 0.04, C.gold);
  b.glow(0, 0.1, -0.035, 0.32, 0.06, 0.012, C.butter);
  return 1.55;
};

// 芹壁聚落：依山呈階梯狀排列的閩東石屋，花崗石壁加瓦屋頂（屋頂壓石），前方海面上的龜島
function stoneHouse(b, x, y, z, w, d, wall, roof, ry = 0) {
  const h = b.sub(x, z, ry);
  h.box(0, y, 0, w, 0.2, d, wall);
  h.gable(0, y + 0.2, 0, w + 0.06, 0.15, d + 0.06, roof, 0);
  h.hbox(0, y + 0.35, 0, w * 0.5, 0.025, 0.03, C.stone2);
  h.glow(-w * 0.2, y + 0.08, d / 2 + 0.006, w * 0.22, 0.08, 0.01, C.butter);
}

MATSU["qinbi-village"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.grass);
  b.box(0, 0.04, -0.75, 2.2, 0.62, 0.7, C.mud);
  b.box(0, 0.04, -0.3, 2.2, 0.34, 0.5, C.mud2);
  b.box(0, 0.04, 0.12, 2.2, 0.1, 0.4, C.mud);
  // 三層石屋，牆色在青白、黃褐、磚紅之間輪替
  const walls = [C.stone, C.sand, C.brickDark, C.stone2];
  const rows = [
    { y: 0.14, z: 0.12, xs: [-0.78, -0.3, 0.2, 0.7] },
    { y: 0.38, z: -0.3, xs: [-0.9, -0.45, 0.05, 0.5, 0.92] },
    { y: 0.66, z: -0.78, xs: [-0.7, -0.2, 0.3, 0.75] },
  ];
  let n = 0;
  for (const r of rows) for (const x of r.xs) {
    stoneHouse(b, x, r.y, r.z, 0.34 + (n % 3) * 0.04, 0.3, walls[n % 4], n % 2 ? C.roofGray : C.roofDark);
    n++;
  }
  // 前方海面與龜島
  b.cyl(0, 0.02, 0.95, 0.55, 0.04, C.water);
  b.cyl(-0.45, 0.02, 0.9, 0.5, 0.04, C.water);
  b.blob(0.35, 0.08, 0.92, 0.26, 0.1, 0.18, C.stone2);
  b.ball(0.58, 0.1, 0.99, 0.07, C.stone2);
  return 1.1;
};

// 北海坑道（南竿）：花崗岩岩壁開出坑道口，口內是通向外海的水道，水面上有小舢舨，口外步道旁立軍人銅像；
// 夜間的藍色光點由 landmarks.js 的 landmarkExtras 另外加上
MATSU["beihai-tunnel-nangan"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.water);
  // 岩壁：後方與兩側的花崗岩崖體
  b.crag(-0.55, 0.04, -0.8, 0.65, 1.15, C.stone2);
  b.crag(0.6, 0.04, -0.8, 0.6, 1.0, C.mud2);
  b.crag(-0.95, 0.04, -0.2, 0.3, 0.6, C.stone2, 1);
  b.crag(0.95, 0.04, -0.25, 0.3, 0.55, C.mud2, 2);
  b.box(0, 0.04, -0.95, 1.0, 0.7, 0.45, C.stone2);
  // 坑道口與水道
  b.arch(0, 0.04, -0.68, 0.3, C.ink);
  b.box(0, 0.045, -0.2, 0.46, 0.02, 1.1, C.glassBlue);
  b.box(0, 0.045, 0.6, 0.72, 0.02, 0.5, C.glassBlue);
  // 水道兩側岩岸
  b.hbox(-0.3, 0.04, -0.15, 0.1, 0.08, 1.0, C.stone2);
  b.hbox(0.3, 0.04, -0.15, 0.1, 0.08, 1.0, C.stone2);
  // 舢舨
  b.blob(0.05, 0.075, 0.1, 0.1, 0.035, 0.22, C.wood);
  b.hbox(0.05, 0.1, 0.1, 0.12, 0.012, 0.24, C.darkwood);
  b.rod([0.08, 0.1, -0.02], [0.2, 0.18, -0.2], 0.008, C.darkwood);
  // 口外步道旁的軍人銅像（基座加立像）
  b.box(0.58, 0.04, 0.45, 0.2, 0.1, 0.2, C.stone);
  b.cyl(0.58, 0.14, 0.45, 0.04, 0.22, C.metal);
  b.ball(0.58, 0.4, 0.45, 0.04, C.metal);
  b.glow(0, 0.14, -0.62, 0.1, 0.05, 0.01, C.sky);
  // 岸邊步道護欄柱與水邊礁石
  for (const z of [0.2, 0.45, 0.7]) b.cyl(-0.58, 0.04, z, 0.015, 0.14, C.darkwood);
  b.ball(-0.45, 0.07, 0.5, 0.06, C.stone2, 0.7);
  b.ball(0.42, 0.07, 0.15, 0.05, C.stone2, 0.7);
  return 1.2;
};

// 八八坑道：馬祖酒廠後方山壁的戰車坑道口，口內窖藏高粱酒；岩壁開拱門，門楣上有題字牌，門前與道旁成排酒罈
MATSU["tunnel-88"] = (b) => {
  b.cyl(0, 0, 0, 1.15, 0.04, C.grass);
  b.crag(-0.6, 0.04, -0.75, 0.6, 1.05, C.stone2);
  b.crag(0.65, 0.04, -0.75, 0.55, 0.95, C.mud2);
  b.box(0, 0.04, -0.7, 0.95, 0.75, 0.5, C.stone2);
  b.arch(0, 0.04, -0.43, 0.27, C.ink);
  // 門楣題字牌
  b.box(0, 0.62, -0.43, 0.5, 0.1, 0.04, C.darkwood);
  b.glow(0, 0.645, -0.405, 0.38, 0.05, 0.012, C.butter);
  // 門前水泥步道
  b.box(0, 0.04, 0.1, 0.5, 0.025, 1.0, C.stone);
  // 成排酒罈：兩側各三排，罈身米色加紅蓋
  for (const s of [-1, 1]) for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) {
    const x = s * (0.5 + c * 0.17);
    const z = 0.1 + r * 0.22;
    b.blob(x, 0.15, z, 0.07, 0.1, 0.07, C.cream);
    b.cyl(x, 0.22, z, 0.035, 0.03, C.red);
  }
  b.glow(0, 0.14, -0.4, 0.14, 0.12, 0.01, C.butter);
  return 1.1;
};
