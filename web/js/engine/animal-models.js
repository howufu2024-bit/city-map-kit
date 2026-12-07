// 擬人化動物（chibi 大頭）：10 種動物共用一個合併幾何，一個 InstancedMesh 畫完全部（1 個 draw call）。
// 設計空間：腳底 y = 0、頭頂約 y = 1，面向 +z；頭半徑 0.23、頭佔身高約 45%。實際大小由實例矩陣縮放（ANIMALS.height）。
// 每個頂點的屬性 aPart（vec4）：
//   x 色槽：0 = 實例主色（毛色）、1 = 實例副色（臉、口鼻、內耳）、2 = 固定色（頂點色）、3 = 實例衣服色
//   y 物種遮罩（第 i 位元 = 第 i 種要畫），共用零件為全部位元
//   z 配件編號（-1 = 一律畫；0 至 7 = 手持或背的配件，須等於實例的配件；8 以上 = 帽子，須等於實例的帽子 + 8）
//   w 動畫部位（0 不動、1 左腿、2 右腿、3 左手、4 右手、5 尾巴、6 左翅、7 右翅），vertex shader 依實例的動畫參數旋轉
// 物種之間的差異靠耳朵、口鼻、尾巴、花紋、翅膀或喙表現；零件不合的頂點在 shader 收成一點。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export const SPECIES = [
  { key: "macaque", name: "台灣獼猴", main: 0xb39a86, second: 0xf7b8a6 },
  { key: "turtle", name: "海龜", main: 0x9ddc9c, second: 0xeef6c8 },
  { key: "goat", name: "山羊", main: 0xfbf7ef, second: 0xf2d6c1 },
  { key: "rabbit", name: "白兔", main: 0xfdfbf8, second: 0xffc2cf },
  { key: "butterfly", name: "紫斑蝶精靈", main: 0xffe1cb, second: 0x6a4a92 },
  { key: "spoonbill", name: "黑面琵鷺", main: 0xfbfbf8, second: 0x302c30 },
  { key: "leopardcat", name: "石虎", main: 0xd6b383, second: 0xfff3e0 },
  { key: "shiba", name: "柴犬", main: 0xf2a259, second: 0xfff6ea },
  { key: "cat", name: "橘貓", main: 0xffb25f, second: 0xfff1dc },
  { key: "otter", name: "水獺", main: 0x8a6a52, second: 0xf3dfc4 },
];
export const SP = Object.fromEntries(SPECIES.map((s, i) => [s.key, i]));
const ALL = (1 << SPECIES.length) - 1;
const only = (...keys) => keys.reduce((m, k) => m | (1 << SP[k]), 0);
const except = (...keys) => ALL & ~only(...keys);

// 配件：0 無、1 背包、2 相機、3 珍奶、4 冰淇淋、5 雨傘（下雨時）；帽子：1 遮陽帽
export const ACC = { none: 0, backpack: 1, camera: 2, boba: 3, icecream: 4, umbrella: 5 };
export const HAT = { none: 0, sunhat: 1 };
// 戴得下帽子的物種（耳朵、角、觸角、冠羽會頂到帽子的不戴）
export const HAT_OK = only("macaque", "turtle", "otter");

// 動畫部位的旋轉軸心（設計空間）
export const PIVOTS = [
  [0, 0, 0],
  [0.075, 0.17, 0],
  [-0.075, 0.17, 0],
  [0.165, 0.41, 0],
  [-0.165, 0.41, 0],
  [0, 0.24, -0.15],
  [0.04, 0.42, -0.14],
  [-0.04, 0.42, -0.14],
];

const C = {
  eye: 0x2f2624, shine: 0xffffff, blush: 0xff9db0, nose: 0x4a3530, pinkNose: 0xff8fa3, mouth: 0x6b4a40,
  horn: 0xc8b196, shell: 0x6fb98a, shellPlate: 0x9fd68e, shellRim: 0xe0be7a, wing: 0x7559d6, wingEdge: 0x3f3378, wingDot: 0xfffaf0,
  antenna: 0x3f3378, antennaTip: 0xffe08a, beak: 0x35302e, crest: 0xfff0c4, spot: 0x5a4032, stripe: 0xe4843a, catNose: 0xff9aa8,
  whisker: 0x8a6a5a, otterNose: 0x3a2a22, bag: 0xff8fab, bagFlap: 0xffe08a, camBody: 0x4c5260, camLens: 0x9cc6e4,
  tea: 0xf2d9b6, pearl: 0x5b4034, lid: 0xffffff, straw: 0xff8fab, cone: 0xe9b97a, scoop: 0xffc9d6, scoop2: 0xbfe8d6,
  umbrella: 0xff9fb5, umbrellaTop: 0xffe08a, handle: 0x8a6a5a, hat: 0xffe7a3, hatBand: 0xff8fab,
};

// 基本形體：detail 為 1 是完整細節；小於 1（例如車頂乘客）時分段數依比例減少，三角形數約降到 detail 的平方
let SPHERE, SMALL, HALF, CAPS, CYL, CONE, CONE4, BOX;
function setDetail(q) {
  const n = (v, min) => Math.max(min, Math.round(v * q));
  SPHERE = new THREE.SphereGeometry(1, n(16, 8), n(12, 6));
  SMALL = new THREE.SphereGeometry(1, n(8, 6), n(6, 4));
  HALF = new THREE.SphereGeometry(1, n(16, 8), n(8, 4), 0, Math.PI * 2, 0, Math.PI / 2);
  CAPS = new THREE.CapsuleGeometry(1, 1, n(4, 2), n(10, 6));
  CYL = new THREE.CylinderGeometry(1, 1, 1, n(14, 6));
  CONE = new THREE.ConeGeometry(1, 1, n(12, 6));
  CONE4 = new THREE.ConeGeometry(1, 1, 4);
  BOX = new THREE.BoxGeometry(1, 1, 1);
}
setDetail(1);

function piece(geo, t, { slot = 2, color = 0xffffff, sp = ALL, acc = -1, limb = 0 } = {}) {
  const g = geo.clone();
  g.deleteAttribute("uv");
  if (!g.index) g.setIndex([...Array(g.getAttribute("position").count).keys()]);
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(t.x ?? 0, t.y ?? 0, t.z ?? 0),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0, "XYZ")),
    new THREE.Vector3(t.sx ?? t.s ?? 1, t.sy ?? t.s ?? 1, t.sz ?? t.s ?? 1)
  );
  g.applyMatrix4(m);
  const n = g.getAttribute("position").count;
  const c = new THREE.Color(color);
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  // 四個屬性合成一個 vec4（頂點屬性上限 16 個，實例矩陣已佔 4 個）
  const part = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) part.set([slot, sp, acc, limb], i * 4);
  g.setAttribute("aPart", new THREE.BufferAttribute(part, 4));
  return g;
}

// 左右對稱的一對零件（s = +1 在 +x）
const pair = (fn) => [fn(1), fn(-1)];

export function buildAnimalGeometry(detail = 1) {
  setDetail(detail);
  const g = [];
  const H = 0.7; // 頭中心高度
  // ── 共用：頭、眼睛、腮紅、身體、衣服、手腳 ──
  g.push(piece(SPHERE, { y: H, s: 0.23, sy: 0.218 }, { slot: 0 }));
  for (const s of [1, -1]) {
    g.push(piece(SMALL, { x: s * 0.085, y: H + 0.01, z: 0.212, s: 0.034, sz: 0.03 }, { color: C.eye }));
    g.push(piece(SMALL, { x: s * 0.085 + 0.011, y: H + 0.024, z: 0.24, s: 0.011 }, { color: C.shine }));
    g.push(piece(SMALL, { x: s * 0.15, y: H - 0.065, z: 0.165, s: 0.036, sy: 0.026, sz: 0.014, ry: s * 0.6 }, { color: C.blush }));
  }
  g.push(piece(SPHERE, { y: 0.29, s: 0.15, sy: 0.17, sz: 0.135 }, { slot: 0 }));
  // 衣服：上窄下寬的短衫；紫斑蝶精靈也用它當小洋裝
  g.push(shirt());
  // 腿與手（黑面琵鷺改用細黑腿與翅膀）
  for (const [s, leg, arm] of [[1, 1, 3], [-1, 2, 4]]) {
    g.push(piece(CAPS, { x: s * 0.075, y: 0.085, s: 0.055, sy: 0.05 }, { slot: 0, sp: except("spoonbill"), limb: leg }));
    g.push(piece(SPHERE, { x: s * 0.075, y: 0.03, z: 0.03, s: 0.06, sy: 0.035, sz: 0.075 }, { slot: 0, sp: except("spoonbill"), limb: leg }));
    g.push(piece(CAPS, { x: s * 0.185, y: 0.33, rz: s * 0.45, s: 0.042, sy: 0.07 }, { slot: 0, sp: except("spoonbill", "turtle"), limb: arm }));
    g.push(piece(SPHERE, { x: s * 0.215, y: 0.27, s: 0.045 }, { slot: 0, sp: except("spoonbill", "turtle"), limb: arm }));
  }

  // ── 台灣獼猴：粉紅愛心臉、側面圓耳、頭頂一撮毛、短尾 ──
  const mac = { sp: only("macaque") };
  g.push(piece(SPHERE, { y: H - 0.035, z: 0.125, s: 0.165, sy: 0.15, sz: 0.11 }, { ...mac, slot: 1 }));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.06, y: H + 0.04, z: 0.15, s: 0.075, sz: 0.06 }, { ...mac, slot: 1 })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.228, y: H + 0.01, s: 0.075, sx: 0.035, sz: 0.065 }, { ...mac, slot: 0 })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.24, y: H + 0.01, s: 0.05, sx: 0.02, sz: 0.042 }, { ...mac, slot: 1 })));
  g.push(piece(CONE, { y: H + 0.24, z: 0.02, s: 0.05, sy: 0.08, rx: 0.2 }, { ...mac, slot: 0 }));
  g.push(...pair((s) => piece(SMALL, { x: s * 0.018, y: H - 0.04, z: 0.24, s: 0.012 }, { ...mac, color: C.nose })));
  g.push(piece(BOX, { y: H - 0.1, z: 0.232, sx: 0.06, sy: 0.01, sz: 0.01 }, { ...mac, color: C.mouth }));
  g.push(piece(CAPS, { y: 0.24, z: -0.16, rx: -0.9, s: 0.03, sy: 0.06 }, { ...mac, slot: 0, limb: 5 }));

  // ── 海龜：龜殼（綠底淺色甲片、金色殼緣）、淺色肚子、鰭狀手 ──
  const tur = { sp: only("turtle") };
  g.push(piece(HALF, { y: 0.34, z: -0.06, rx: -Math.PI / 2, s: 0.2, sy: 0.17, sz: 0.19 }, { ...tur, color: C.shell }));
  g.push(piece(new THREE.TorusGeometry(1, 0.12, 6, 20), { y: 0.34, z: -0.06, s: 0.19, sy: 0.17 }, { ...tur, color: C.shellRim }));
  // 甲片貼在殼面上：殼是 (0.2, 0.17, 0.19) 的半橢球，中心 (0, 0.34, -0.06)
  for (const [x, y] of [[0, 0.34], [0, 0.44], [0, 0.24], [0.11, 0.34], [-0.11, 0.34]]) {
    const z = -0.06 - 0.19 * Math.sqrt(Math.max(0, 1 - (x / 0.2) ** 2 - ((y - 0.34) / 0.17) ** 2)) - 0.004;
    g.push(piece(SPHERE, { x, y, z, s: 0.055, sz: 0.018 }, { ...tur, color: C.shellPlate }));
  }
  g.push(piece(SPHERE, { y: 0.3, z: 0.1, s: 0.11, sy: 0.13, sz: 0.05 }, { ...tur, slot: 1 }));
  for (const [s, arm] of [[1, 3], [-1, 4]]) {
    g.push(piece(SPHERE, { x: s * 0.2, y: 0.32, rz: s * 0.7, s: 0.1, sy: 0.04, sz: 0.06 }, { ...tur, slot: 0, limb: arm }));
  }
  g.push(piece(BOX, { y: H - 0.08, z: 0.225, sx: 0.07, sy: 0.012, sz: 0.01 }, { ...tur, color: C.mouth }));
  g.push(piece(CONE, { y: 0.16, z: -0.15, rx: -2.0, s: 0.03, sy: 0.07 }, { ...tur, slot: 0, limb: 5 }));

  // ── 山羊：往後彎的角、水平垂耳、米色口鼻、小鬍子 ──
  const goat = { sp: only("goat") };
  g.push(...pair((s) => piece(CONE, { x: s * 0.09, y: H + 0.24, z: -0.04, rx: -0.55, rz: -s * 0.25, s: 0.034, sy: 0.15 }, { ...goat, color: C.horn })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.25, y: H + 0.03, rz: -s * 0.35, s: 0.1, sy: 0.035, sz: 0.05 }, { ...goat, slot: 0 })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.255, y: H + 0.035, z: 0.012, rz: -s * 0.35, s: 0.07, sy: 0.02, sz: 0.03 }, { ...goat, slot: 1 })));
  g.push(piece(SPHERE, { y: H - 0.07, z: 0.17, s: 0.1, sy: 0.075, sz: 0.075 }, { ...goat, slot: 1 }));
  g.push(...pair((s) => piece(SMALL, { x: s * 0.025, y: H - 0.05, z: 0.245, s: 0.012, sy: 0.008 }, { ...goat, color: C.nose })));
  g.push(piece(CONE, { y: H - 0.2, z: 0.17, rx: Math.PI, s: 0.03, sy: 0.07 }, { ...goat, slot: 0 }));
  g.push(piece(SPHERE, { y: 0.26, z: -0.15, s: 0.04 }, { ...goat, slot: 0, limb: 5 }));

  // ── 白兔：長耳（粉紅內耳）、粉紅鼻、毛球尾 ──
  const rab = { sp: only("rabbit") };
  g.push(...pair((s) => piece(CAPS, { x: s * 0.085, y: H + 0.33, rz: -s * 0.14, s: 0.052, sy: 0.17, sz: 0.04 }, { ...rab, slot: 0 })));
  g.push(...pair((s) => piece(CAPS, { x: s * 0.086, y: H + 0.33, z: 0.03, rz: -s * 0.14, s: 0.03, sy: 0.14, sz: 0.015 }, { ...rab, slot: 1 })));
  g.push(piece(SMALL, { y: H - 0.04, z: 0.225, s: 0.022, sy: 0.016 }, { ...rab, color: C.pinkNose }));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.035, y: H - 0.07, z: 0.2, s: 0.042, sz: 0.03 }, { ...rab, slot: 0 })));
  g.push(piece(SPHERE, { y: 0.22, z: -0.15, s: 0.06 }, { ...rab, slot: 0, limb: 5 }));

  // ── 紫斑蝶精靈：深紫短髮、觸角、四片紫色翅膀（白點、深色翅緣）──
  const fly = { sp: only("butterfly") };
  g.push(piece(HALF, { y: H + 0.015, z: -0.015, rx: -0.25, s: 0.245 }, { ...fly, slot: 1 }));
  g.push(piece(SPHERE, { y: H + 0.1, z: 0.13, rx: 0.4, s: 0.15, sy: 0.07, sz: 0.09 }, { ...fly, slot: 1 }));
  for (const s of [1, -1]) {
    const tip = [s * 0.13, H + 0.39, 0.06];
    g.push(piece(CYL, { x: s * 0.095, y: H + 0.3, z: 0.05, rz: -s * 0.45, s: 0.009, sy: 0.2 }, { ...fly, color: C.antenna }));
    g.push(piece(SMALL, { x: tip[0] + s * 0.02, y: tip[1], z: tip[2], s: 0.03 }, { ...fly, color: C.antennaTip }));
    const limb = s > 0 ? 6 : 7;
    for (const [y, sy, sx, rz] of [[0.5, 0.21, 0.17, 0.55], [0.3, 0.14, 0.12, -0.35]]) {
      const x = s * (0.04 + sx);
      g.push(piece(SPHERE, { x, y, z: -0.15, rz: s * rz, sx, sy, sz: 0.012 }, { ...fly, color: C.wingEdge, limb }));
      g.push(piece(SPHERE, { x, y, z: -0.14, rz: s * rz, sx: sx * 0.8, sy: sy * 0.8, sz: 0.013 }, { ...fly, color: C.wing, limb }));
      g.push(piece(SMALL, { x: x + s * sx * 0.25, y: y + sy * 0.25, z: -0.125, s: 0.022, sz: 0.006 }, { ...fly, color: C.wingDot, limb }));
      g.push(piece(SMALL, { x: x - s * sx * 0.2, y: y - sy * 0.15, z: -0.125, s: 0.016, sz: 0.006 }, { ...fly, color: C.wingDot, limb }));
    }
  }
  g.push(piece(BOX, { y: H - 0.09, z: 0.228, sx: 0.045, sy: 0.01, sz: 0.01 }, { ...fly, color: C.mouth }));

  // ── 黑面琵鷺：黑色臉罩、長長的黑色琵琶嘴、淡黃冠羽、白色翅膀、細黑腿 ──
  const sb = { sp: only("spoonbill") };
  g.push(piece(SPHERE, { y: H - 0.035, z: 0.165, s: 0.11, sy: 0.085, sz: 0.08 }, { ...sb, slot: 1 }));
  g.push(piece(CYL, { y: H - 0.06, z: 0.33, rx: Math.PI / 2 + 0.25, s: 0.026, sy: 0.24, sz: 0.016 }, { ...sb, color: C.beak }));
  g.push(piece(SPHERE, { y: H - 0.1, z: 0.46, s: 0.055, sy: 0.016, sz: 0.06 }, { ...sb, color: C.beak }));
  for (const k of [-1, 0, 1]) {
    g.push(piece(CONE, { x: k * 0.04, y: H + 0.17, z: -0.2, rx: -1.25 - Math.abs(k) * 0.1, rz: k * 0.3, s: 0.025, sy: 0.14 }, { ...sb, color: C.crest }));
  }
  for (const [s, arm] of [[1, 3], [-1, 4]]) {
    g.push(piece(SPHERE, { x: s * 0.16, y: 0.3, z: -0.01, rz: s * 0.25, s: 0.06, sy: 0.13, sz: 0.11 }, { ...sb, slot: 0, limb: arm }));
    g.push(piece(SPHERE, { x: s * 0.17, y: 0.2, z: -0.06, rz: s * 0.25, s: 0.04, sy: 0.05, sz: 0.06 }, { ...sb, color: C.beak, limb: arm }));
  }
  for (const [s, leg] of [[1, 1], [-1, 2]]) {
    g.push(piece(CYL, { x: s * 0.06, y: 0.08, s: 0.016, sy: 0.17 }, { ...sb, slot: 1, limb: leg }));
    g.push(piece(SPHERE, { x: s * 0.06, y: 0.01, z: 0.03, s: 0.045, sy: 0.012, sz: 0.06 }, { ...sb, slot: 1, limb: leg }));
  }
  g.push(piece(CONE, { y: 0.24, z: -0.15, rx: -2.2, s: 0.06, sy: 0.08, sz: 0.03 }, { ...sb, slot: 0, limb: 5 }));

  // ── 石虎：圓耳、白色口鼻、額頭兩道深色條紋、身上斑點、長尾加環紋 ──
  const lc = { sp: only("leopardcat") };
  // 耳朵：比橘貓圓鈍的三角耳，耳背深色加白斑（石虎的特徵）
  g.push(...pair((s) => piece(CONE, { x: s * 0.135, y: H + 0.2, z: -0.01, rz: -s * 0.32, s: 0.072, sy: 0.1, sz: 0.04 }, { ...lc, color: C.spot })));
  g.push(...pair((s) => piece(CONE, { x: s * 0.135, y: H + 0.19, z: 0.018, rz: -s * 0.32, s: 0.05, sy: 0.07, sz: 0.02 }, { ...lc, slot: 1 })));
  g.push(...pair((s) => piece(SMALL, { x: s * 0.137, y: H + 0.19, z: -0.035, s: 0.022, sz: 0.008 }, { ...lc, color: 0xffffff })));
  g.push(piece(SPHERE, { y: H - 0.07, z: 0.17, s: 0.095, sy: 0.07, sz: 0.07 }, { ...lc, slot: 1 }));
  g.push(piece(SMALL, { y: H - 0.04, z: 0.235, s: 0.02, sy: 0.014 }, { ...lc, color: C.catNose }));
  g.push(...pair((s) => piece(CAPS, { x: s * 0.035, y: H + 0.15, z: 0.17, rx: -0.75, s: 0.012, sy: 0.07, sz: 0.006 }, { ...lc, color: C.spot })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.115, y: H + 0.04, z: 0.18, rz: s * 0.4, s: 0.02, sy: 0.04, sz: 0.008 }, { ...lc, color: 0xfff3e0 })));
  for (const [x, y, z] of [[0.2, H + 0.02, 0.07], [-0.2, H + 0.02, 0.07], [0.21, H - 0.05, -0.02], [-0.21, H - 0.05, -0.02], [0.13, H + 0.13, -0.15], [-0.13, H + 0.13, -0.15], [0, H + 0.21, -0.11], [0.08, 0.1, 0.06], [-0.08, 0.1, 0.06]]) {
    g.push(piece(SMALL, { x, y, z, s: 0.03 }, { ...lc, color: C.spot }));
  }
  g.push(piece(CAPS, { y: 0.3, z: -0.25, rx: -0.6, s: 0.035, sy: 0.13 }, { ...lc, slot: 0, limb: 5 }));
  for (const k of [0.6, 1.1]) g.push(piece(CYL, { y: 0.24 + k * 0.1, z: -0.21 - k * 0.07, rx: -0.6, s: 0.038, sy: 0.02 }, { ...lc, color: C.spot, limb: 5 }));

  // ── 柴犬：三角立耳、凸出的口鼻、白色臉頰與麻呂眉、捲尾巴 ──
  const sh = { sp: only("shiba") };
  g.push(...pair((s) => piece(CONE4, { x: s * 0.125, y: H + 0.21, ry: Math.PI / 4, rz: -s * 0.22, s: 0.075, sy: 0.13, sz: 0.05 }, { ...sh, slot: 0 })));
  g.push(...pair((s) => piece(CONE4, { x: s * 0.125, y: H + 0.2, z: 0.025, ry: Math.PI / 4, rz: -s * 0.22, s: 0.042, sy: 0.08, sz: 0.02 }, { ...sh, slot: 1 })));
  g.push(piece(SPHERE, { y: H - 0.07, z: 0.18, s: 0.09, sy: 0.072, sz: 0.1 }, { ...sh, slot: 1 }));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.11, y: H - 0.06, z: 0.15, s: 0.07, sz: 0.05 }, { ...sh, slot: 1 })));
  g.push(piece(SPHERE, { y: H - 0.04, z: 0.275, s: 0.03, sy: 0.022, sz: 0.022 }, { ...sh, color: C.nose }));
  g.push(...pair((s) => piece(SMALL, { x: s * 0.075, y: H + 0.08, z: 0.2, s: 0.02, sy: 0.014, sz: 0.01 }, { ...sh, slot: 1 })));
  g.push(piece(new THREE.TorusGeometry(1, 0.42, 8, 16, Math.PI * 1.6), { y: 0.36, z: -0.18, ry: Math.PI / 2, rz: -0.5, s: 0.07 }, { ...sh, slot: 0, limb: 5 }));

  // ── 橘貓：尖圓耳、小小的白口鼻、粉紅鼻、鬍鬚、額頭虎斑、長尾加條紋 ──
  const cat = { sp: only("cat") };
  g.push(...pair((s) => piece(CONE, { x: s * 0.13, y: H + 0.2, rz: -s * 0.28, s: 0.08, sy: 0.12, sz: 0.05 }, { ...cat, slot: 0 })));
  g.push(...pair((s) => piece(CONE, { x: s * 0.13, y: H + 0.19, z: 0.025, rz: -s * 0.28, s: 0.05, sy: 0.08, sz: 0.02 }, { ...cat, slot: 1 })));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.03, y: H - 0.07, z: 0.19, s: 0.045, sy: 0.04, sz: 0.04 }, { ...cat, slot: 1 })));
  g.push(piece(SMALL, { y: H - 0.04, z: 0.228, s: 0.018, sy: 0.013 }, { ...cat, color: C.catNose }));
  for (const s of [1, -1]) for (const k of [-1, 1]) g.push(piece(BOX, { x: s * 0.12, y: H - 0.06 + k * 0.018, z: 0.19, rz: k * s * 0.15, sx: 0.09, sy: 0.006, sz: 0.006 }, { ...cat, color: C.whisker }));
  for (const [x, rz] of [[0, 0], [0.055, -0.25], [-0.055, 0.25]]) g.push(piece(CAPS, { x, y: H + 0.17, z: 0.14, rx: -0.6, rz, s: 0.014, sy: 0.05, sz: 0.007 }, { ...cat, color: C.stripe }));
  g.push(piece(CAPS, { y: 0.32, z: -0.24, rx: -0.45, s: 0.035, sy: 0.15 }, { ...cat, slot: 0, limb: 5 }));
  for (const k of [0.5, 1.2]) g.push(piece(CYL, { y: 0.22 + k * 0.11, z: -0.205 - k * 0.05, rx: -0.45, s: 0.038, sy: 0.02 }, { ...cat, color: C.stripe, limb: 5 }));

  // ── 水獺：耳朵很小、貼在頭側，奶油色寬臉頰、深色寬鼻、白色長鬍鬚、雙手捧著貝殼、粗尾巴 ──
  const ot = { sp: only("otter") };
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.215, y: H + 0.07, z: -0.02, s: 0.03, sx: 0.018 }, { ...ot, slot: 0 })));
  g.push(piece(SPHERE, { y: H - 0.07, z: 0.12, s: 0.19, sy: 0.1, sz: 0.11 }, { ...ot, slot: 1 }));
  g.push(...pair((s) => piece(SPHERE, { x: s * 0.06, y: H - 0.075, z: 0.205, s: 0.06, sy: 0.045, sz: 0.04 }, { ...ot, slot: 1 })));
  g.push(piece(SPHERE, { y: H - 0.035, z: 0.24, s: 0.045, sy: 0.026, sz: 0.024 }, { ...ot, color: C.otterNose }));
  for (const s of [1, -1]) for (const k of [-1, 0, 1]) g.push(piece(BOX, { x: s * 0.15, y: H - 0.075 + k * 0.02, z: 0.2, rz: k * s * 0.18, ry: -s * 0.35, sx: 0.12, sy: 0.006, sz: 0.006 }, { ...ot, color: 0xffffff }));
  g.push(piece(SPHERE, { y: 0.3, z: 0.1, s: 0.09, sy: 0.12, sz: 0.05 }, { ...ot, slot: 1 }));
  g.push(piece(new THREE.SphereGeometry(1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), { y: 0.3, z: 0.175, rx: 1.3, s: 0.06, sy: 0.03 }, { ...ot, color: 0xffb3c6 }));
  for (const k of [-1, 0, 1]) g.push(piece(BOX, { x: k * 0.022, y: 0.305, z: 0.2, rz: k * 0.4, sx: 0.006, sy: 0.05, sz: 0.006 }, { ...ot, color: 0xf08aa8 }));
  g.push(piece(CONE, { y: 0.12, z: -0.24, rx: -1.95, s: 0.065, sy: 0.24, sz: 0.04 }, { ...ot, slot: 0, limb: 5 }));

  // ── 配件 ──
  // 背包
  g.push(piece(BOX, { y: 0.33, z: -0.15, sx: 0.17, sy: 0.18, sz: 0.08 }, { color: C.bag, acc: ACC.backpack }));
  g.push(piece(BOX, { y: 0.4, z: -0.195, sx: 0.175, sy: 0.07, sz: 0.02 }, { color: C.bagFlap, acc: ACC.backpack }));
  g.push(...pair((s) => piece(BOX, { x: s * 0.075, y: 0.38, z: 0.0, sx: 0.025, sy: 0.16, sz: 0.27 }, { color: C.bag, acc: ACC.backpack })));
  // 相機（掛在胸前）
  g.push(piece(BOX, { y: 0.36, z: 0.165, sx: 0.11, sy: 0.07, sz: 0.05 }, { color: C.camBody, acc: ACC.camera }));
  g.push(piece(CYL, { y: 0.36, z: 0.2, rx: Math.PI / 2, s: 0.026, sy: 0.03 }, { color: C.camLens, acc: ACC.camera }));
  g.push(piece(BOX, { y: 0.48, z: 0.12, rx: -0.5, sx: 0.12, sy: 0.006, sz: 0.006 }, { color: C.camBody, acc: ACC.camera }));
  // 右手（-x）拿的東西：珍奶、冰淇淋、雨傘，跟著右手擺動
  const hand = [-0.225, 0.25, 0.03];
  g.push(piece(CYL, { x: hand[0], y: hand[1] + 0.04, z: hand[2], s: 0.034, sy: 0.085 }, { color: C.tea, acc: ACC.boba, limb: 4 }));
  g.push(piece(SMALL, { x: hand[0], y: hand[1] + 0.012, z: hand[2] + 0.02, s: 0.012 }, { color: C.pearl, acc: ACC.boba, limb: 4 }));
  g.push(piece(HALF, { x: hand[0], y: hand[1] + 0.083, z: hand[2], s: 0.035, sy: 0.018 }, { color: C.lid, acc: ACC.boba, limb: 4 }));
  g.push(piece(CYL, { x: hand[0] + 0.008, y: hand[1] + 0.125, z: hand[2], rz: -0.15, s: 0.007, sy: 0.07 }, { color: C.straw, acc: ACC.boba, limb: 4 }));
  g.push(piece(CONE, { x: hand[0], y: hand[1] + 0.03, z: hand[2], rx: Math.PI, s: 0.03, sy: 0.08 }, { color: C.cone, acc: ACC.icecream, limb: 4 }));
  g.push(piece(SPHERE, { x: hand[0], y: hand[1] + 0.085, z: hand[2], s: 0.038 }, { color: C.scoop, acc: ACC.icecream, limb: 4 }));
  g.push(piece(SPHERE, { x: hand[0], y: hand[1] + 0.13, z: hand[2], s: 0.03 }, { color: C.scoop2, acc: ACC.icecream, limb: 4 }));
  g.push(piece(CYL, { x: hand[0], y: hand[1] + 0.33, z: hand[2], s: 0.008, sy: 0.66 }, { color: C.handle, acc: ACC.umbrella, limb: 4 }));
  g.push(piece(CONE, { x: hand[0], y: hand[1] + 0.71, z: hand[2], s: 0.36, sy: 0.16 }, { color: C.umbrella, acc: ACC.umbrella, limb: 4 }));
  g.push(piece(SMALL, { x: hand[0], y: hand[1] + 0.8, z: hand[2], s: 0.03 }, { color: C.umbrellaTop, acc: ACC.umbrella, limb: 4 }));
  // 遮陽帽
  g.push(piece(CYL, { y: H + 0.19, sx: 0.25, sy: 0.012, sz: 0.25 }, { color: C.hat, acc: 8 + HAT.sunhat }));
  g.push(piece(CYL, { y: H + 0.24, sx: 0.15, sy: 0.09, sz: 0.15 }, { color: C.hat, acc: 8 + HAT.sunhat }));
  g.push(piece(CYL, { y: H + 0.21, sx: 0.153, sy: 0.025, sz: 0.153 }, { color: C.hatBand, acc: 8 + HAT.sunhat }));

  return mergeGeometries(g, false);
}

// 短衫：上窄下寬的圓台，頂部略收
function shirt() {
  return piece(new THREE.CylinderGeometry(0.128, 0.162, 0.17, 16), { y: 0.33 }, { slot: 3 });
}

// ── 材質：實例色槽、物種與配件遮罩、手腳擺動 ──
export function animalMaterial(uniforms) {
  const m = new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(1.08), roughness: 0.78, vertexColors: true });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec4 aPart;
        attribute vec3 aColor2; attribute vec3 aColor3; attribute vec2 aKind; attribute vec4 aAnim;
        uniform vec3 uPivot[8];
        mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
        mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }
        mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }`
      )
      .replace(
        "#include <beginnormal_vertex>",
        `float aAcc = aPart.z;
        float spBit = mod(floor(aPart.y / exp2(aKind.x)), 2.0);
        float accOk = aAcc < -0.5 ? 1.0 : (aAcc < 7.5 ? step(abs(aAcc - mod(aKind.y, 8.0)), 0.5) : step(abs(aAcc - 8.0 - floor(aKind.y / 8.0)), 0.5));
        float limbVis = spBit * accOk;
        int li = int(aPart.w + 0.5);
        float ph = aAnim.x;
        float walk = aAnim.y;
        float wave = aAnim.z;
        mat3 limbR = mat3(1.0);
        if (li == 1) limbR = rotX(sin(ph) * 0.55 * walk);
        else if (li == 2) limbR = rotX(-sin(ph) * 0.55 * walk);
        else if (li == 3) limbR = rotX(-sin(ph) * 0.45 * walk);
        else if (li == 4) limbR = rotZ(-wave * (2.3 + 0.35 * sin(aAnim.w * 9.0))) * rotX(sin(ph) * 0.45 * walk);
        else if (li == 5) limbR = rotY(sin(aAnim.w * 3.0) * 0.35);
        else if (li == 6) limbR = rotY(0.25 + 0.4 * (0.5 + 0.5 * sin(aAnim.w * 7.0)));
        else if (li == 7) limbR = rotY(-(0.25 + 0.4 * (0.5 + 0.5 * sin(aAnim.w * 7.0))));
        vec3 limbP = uPivot[li];
        vec3 objectNormal = limbR * normal;
        #ifdef USE_TANGENT
          vec3 objectTangent = vec3(tangent.xyz);
        #endif`
      )
      .replace("#include <begin_vertex>", "vec3 transformed = limbVis < 0.5 ? vec3(0.0) : limbR * (position - limbP) + limbP;")
      .replace(
        "#include <color_vertex>",
        "vColor = aPart.x < 0.5 ? instanceColor.rgb : (aPart.x < 1.5 ? aColor2 : (aPart.x < 2.5 ? color.rgb : aColor3));"
      );
    // 粉彩黏土：一點自身亮度，夜裡也看得清楚
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor * (0.08 + 0.22 * uNight);");
  };
  m.customProgramCacheKey = () => "animal";
  return m;
}
