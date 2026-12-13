// 串門子小島（設計見 doc/design-chuanmenzi-20261116.md 第一、三、八節）：把本站已加入的其他網站畫成群島外圍海上的小浮島，點選後開船或坐飛機去對方網站。
// 只在 GET /api/visit/status 有已加入的站時才由 main.js 動態載入（沒有加入任何站時完全不載入這支檔案）。
// 效能：所有小島共用一支材質（vessels.js 的 vesselMaterial：頂點色、夜間窗光）與一個 InstancedMesh（一次 draw call），旗面取實例色（名片的主題色）；
// 名牌走 labels.js（CSS2D，站名一律 textContent）；出發動畫用兩個預先建好的飛機與船 Mesh（共用同一材質，動畫外隱藏）。
// 位置：visit-core.js 的 layoutIslands（依對方名片的經緯度相對本站的方向，放在整個群島凸包之外、全景畫面內的海上）；大小隨場景尺寸放大（islandScale），名牌、點選、出發動畫同步換算。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CHUANMENZI, DECOR, SEA, TERRAIN } from "./config.js";
import { EN, VISIT_TXT } from "./i18n.js";
import { layoutIslands, siteName, sceneRadius, islandScale, scaleIsland } from "./visit-core.js";
import { part, finish, box, ball, BOX, CYL, BALL, C, planeGeometry, vesselMaterial, KINDS } from "./vessels.js";
import { createVisitCard } from "./visit-card.js";

const PI = Math.PI;
const UP = new THREE.Vector3(0, 1, 0);
const CONE = new THREE.ConeGeometry(0.5, 1, 10);
const ROOF = new THREE.ConeGeometry(0.5, 1, 4);
const TCONE = new THREE.ConeGeometry(0.5, 1, 9).translate(0, 0.5, 0); // 樹用錐（decor.js 同款）

// 小浮島（模型座標：y = 0 為島面）。剖面比例仿主群島：薄薄的島面、淺色側邊、較厚的棕色土層、明顯的倒錐岩塊。
// 島面用本專案浮島的粉彩地面色（TERRAIN.palette 的淺綠），主題色（名片 color）只用在旗面（實例色）與名牌圓點。
// 島上：一棟小房子、3 棵樹（decor.js 的圓冠樹與錐形樹造型與配色）、一面旗
function islandGeometry() {
  const R = CHUANMENZI.island.radius * 2;
  const T = TERRAIN;
  const p = [];
  p.push(part(CYL, { y: -0.25, sx: R, sy: 0.5, sz: R }, T.palette[2]));
  p.push(part(CYL, { y: -0.75, sx: R * 0.97, sy: 0.5, sz: R * 0.97 }, T.landSide));
  p.push(part(CYL, { y: -1.6, sx: R * 0.93, sy: 1.2, sz: R * 0.93 }, T.soil.color));
  p.push(part(CYL, { y: -2.3, sx: R * 0.9, sy: 0.25, sz: R * 0.9 }, T.soil.dark));
  p.push(part(CONE, { y: -5.1, rx: PI, sx: R * 0.88, sy: 5.6, sz: R * 0.88 }, T.rock.color));
  p.push(part(CONE, { y: -6.9, rx: PI, sx: R * 0.4, sy: 2.4, sz: R * 0.4 }, T.rock.dark));
  // 小房子：奶油牆、珊瑚紅四角錐屋頂、夜間亮的門窗
  p.push(part(BOX, box(-1.4, 0.65, 0.6, 1.9, 1.3, 1.6), C.cream));
  p.push(part(ROOF, { x: -1.4, y: 1.85, z: 0.6, ry: PI / 4, sx: 3.0, sy: 1.1, sz: 2.7 }, C.coral));
  p.push(part(BOX, box(-1.4, 0.4, 1.42, 0.42, 0.62, 0.04), C.yellow, 1));
  p.push(part(BOX, box(-0.42, 0.78, 0.6, 0.04, 0.36, 0.5), C.glass, 1));
  // 樹（decor.js 的圓冠樹：樹幹加兩團樹冠；錐形樹：樹幹加兩層錐）
  const round = (x, z, s, leaf, leaf2) => {
    p.push(part(CYL, { x, y: 0.42 * s, z, sx: 0.1 * s, sy: 0.42 * s, sz: 0.1 * s }, 0xa77a5a));
    p.push(part(BALL, { x, y: 0.58 * s + 0.4, z, sx: 0.56 * s, sy: 0.52 * s, sz: 0.56 * s }, leaf));
    p.push(part(BALL, { x: x + 0.1 * s, y: 0.8 * s + 0.4, z: z - 0.06 * s, sx: 0.34 * s, sy: 0.32 * s, sz: 0.34 * s }, leaf2));
  };
  round(2.4, 1.5, 2.6, DECOR.leaf[0], DECOR.leaf[1]);
  round(-3.0, -0.9, 2.2, DECOR.leaf[2], DECOR.leaf[3]);
  p.push(part(CYL, { x: 0.4, y: 0.35, z: 2.6, sx: 0.22, sy: 0.7, sz: 0.22 }, 0xa77a5a));
  p.push(part(TCONE, { x: 0.4, y: 0.55, z: 2.6, sx: 1.4, sy: 1.3, sz: 1.4 }, DECOR.leaf[2]));
  p.push(part(TCONE, { x: 0.4, y: 1.3, z: 2.6, sx: 1.05, sy: 1.2, sz: 1.05 }, DECOR.leaf[2]));
  // 旗：旗桿、旗面（實例色，名片的主題色；沒有就是中性色）加白色橫條、桿頂小球
  p.push(part(CYL, { x: 1.4, y: 1.5, z: -1.1, sx: 0.12, sy: 3.0, sz: 0.12 }, C.grey));
  p.push(part(BOX, box(2.2, 2.6, -1.1, 1.6, 0.95, 0.07), C.white, 0, 1));
  p.push(part(BOX, box(2.2, 2.6, -1.1, 1.62, 0.28, 0.09), C.white));
  p.push(part(BALL, ball(1.4, 3.1, -1.1, 0.26), C.yellow, 1));
  return finish(p);
}

const LABEL_GAP_PX = 28;
const easeInOut = (f) => f * f * (3 - 2 * f);

export function createVisitIslands({ scene, labels, sites, center, rings, avoid, frame = null, groundY, flyTo, markDirty, tap, isStill, onOpen = () => {} }) {
  if (!sites.length) return null;
  // 倍率：小島模型以基準半徑建立，實例矩陣乘 scale；其餘尺寸（命中半徑、名牌高度、出發動畫）同乘
  const scale = islandScale(sceneRadius(rings));
  const I = scaleIsland(CHUANMENZI.island, scale);
  const T0 = CHUANMENZI.trip;
  const T = { ...T0, plane: T0.plane * scale, boat: T0.boat * scale, overshoot: T0.overshoot * scale, side: T0.side * scale };
  const group = new THREE.Group();
  group.name = "visit-islands";
  scene.add(group);
  const uniforms = { uNight: { value: 0 }, uTime: { value: 0 }, uGlowK: { value: 2.4 }, uFar: { value: new THREE.Vector2(1, 1) } };
  const mat = vesselMaterial(uniforms);

  // ── 配置 ──
  const spots = layoutIslands(sites, { rings, center, avoid, island: I, frame });
  const islands = sites.map((site, i) => {
    const s = spots[i];
    const ux = Math.cos(s.angle);
    const uz = Math.sin(s.angle);
    return { i, site, name: siteName(site, EN), x: s.x, z: s.z, angle: s.angle, dir: s.dir, fit: s.fit, ring: s.ring, ux, uz, edge: [center[0] + ux * s.exit, center[1] + uz * s.exit], phase: (i * 2.399) % (PI * 2), period: 6 + ((i * 7) % 5), yaw: (i * 1.7) % (PI * 2) };
  });

  // ── 小島：一個 InstancedMesh ──
  const mesh = new THREE.InstancedMesh(islandGeometry(), mat, islands.length);
  mesh.name = "visit-island-mesh";
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  const tint = new THREE.Color();
  for (const isl of islands) mesh.setColorAt(isl.i, tint.set(isl.site.color || CHUANMENZI.neutral));
  group.add(mesh);
  const m4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const qq = new THREE.Quaternion();
  const size = new THREE.Vector3(scale, scale, scale);
  function place(time) {
    for (const isl of islands) {
      const y = groundY + Math.sin((time / isl.period) * PI * 2 + isl.phase) * I.bob;
      mesh.setMatrixAt(isl.i, m4.compose(pos.set(isl.x, y, isl.z), qq.setFromAxisAngle(UP, isl.yaw), size));
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
  place(0);

  // ── 名牌（站名一律 textContent）與鍵盤入口 ──
  const nav = document.createElement("nav");
  nav.className = "vnav";
  nav.setAttribute("aria-label", VISIT_TXT.nav);
  for (const isl of islands) {
    // alt：名牌被擋住時可錯開到名牌點正上方或正下方（手機全景小島名牌常緊貼最外圈的島名牌，只試原位會被收起來，使用者就看不到這座小島是誰）
    const it = labels.add({ kind: "visit", text: isl.name, pos: new THREE.Vector3(isl.x, groundY + 3.4 * scale, isl.z), alt: true });
    it.el.style.setProperty("--c", isl.site.color || CHUANMENZI.neutral);
    it.el.classList.add("lb-link");
    it.el.setAttribute("role", "button");
    it.el.setAttribute("aria-label", VISIT_TXT.islandLabel(isl.name));
    it.el.title = VISIT_TXT.islandTitle(isl.name);
    it.el.addEventListener("click", (e) => tap(it, e, () => select(isl)));
    isl.label = it;
    // 名牌在擁擠時會被收起來，鍵盤與讀屏使用者改由這份按鈕清單進入（平常視覺隱藏，取得焦點時才顯示）
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = isl.name;
    b.setAttribute("aria-label", VISIT_TXT.islandLabel(isl.name));
    b.addEventListener("click", () => select(isl));
    nav.appendChild(b);
  }
  document.getElementById("app").appendChild(nav);

  // ── 出發動畫：飛機或船（隨機各半）從本站島邊朝小島的方向開出畫面 ──
  let planeMesh = null;
  let boatMesh = null;
  const vehicle = (geo) => {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.visible = false;
    group.add(m);
    return m;
  };
  const trip = { on: false, t: 0, kind: "boat", mesh: null, isl: null, len: 0 };
  const eul = new THREE.Euler();
  function startTrip(isl, kind) {
    planeMesh ||= vehicle(planeGeometry());
    boatMesh ||= vehicle(KINDS.ferry.make());
    trip.on = true;
    trip.t = 0;
    trip.kind = kind;
    trip.isl = isl;
    trip.mesh = kind === "plane" ? planeMesh : boatMesh;
    trip.len = Math.hypot(isl.x - isl.edge[0], isl.z - isl.edge[1]) + T.overshoot;
    trip.mesh.visible = true;
    poseTrip(0);
    markDirty();
  }
  function poseTrip(t) {
    const { isl, mesh: m, kind } = trip;
    const plane = kind === "plane";
    const e = plane ? t ** 1.7 : easeInOut(t);
    const d = trip.len * e;
    const y = plane ? groundY + 0.7 + 5 * t * t : SEA.level + 0.1 + Math.sin(t * 9) * 0.04;
    eul.set(plane ? -0.24 * Math.min(1, t * 3) : Math.sin(t * 7) * 0.02, Math.atan2(isl.ux, isl.uz), plane ? 0 : Math.sin(t * 6) * 0.03, "YXZ");
    m.position.set(isl.edge[0] + isl.ux * d - isl.uz * T.side, y, isl.edge[1] + isl.uz * d + isl.ux * T.side);
    m.quaternion.setFromEuler(eul);
    m.scale.setScalar(plane ? T.plane : T.boat);
  }
  function endTrip(arrived) {
    if (trip.mesh) trip.mesh.visible = false;
    const kind = trip.kind;
    trip.on = false;
    trip.mesh = null;
    markDirty();
    if (arrived) card.setPhase("arrived", kind);
  }
  // 每幀由 main.js 呼叫；回傳動畫是否進行中（進行中要持續 render）
  function step(dtMs) {
    if (!trip.on) return false;
    trip.t = Math.min(1, trip.t + dtMs / T.ms);
    poseTrip(trip.t);
    if (trip.t >= 1) endTrip(true);
    return true;
  }

  // ── 卡片 ──
  let current = null;
  const card = createVisitCard({
    onClose: () => close(),
    onDepart: () => {
      if (!current || card.phase !== "idle") return;
      const kind = Math.random() < 0.5 ? "plane" : "boat";
      // 減少動態效果：跳過動畫，直接顯示「進入」
      if (isStill()) {
        card.setPhase("arrived", kind);
        return;
      }
      card.setPhase("going", kind);
      startTrip(current, kind);
    },
    // 必須在使用者按下按鈕的當下開啟：動畫結束後才呼叫 window.open 會被瀏覽器當成彈出視窗擋掉
    onEnter: () => {
      if (current) window.open(current.site.url, "_blank", "noopener,noreferrer");
    },
  });
  function select(isl) {
    if (trip.on) endTrip(false);
    current = isl;
    onOpen();
    card.show(isl.site);
    // 鏡頭框住「本站島邊到小島外」這一段，出發動畫看得到
    const len = Math.hypot(isl.x - isl.edge[0], isl.z - isl.edge[1]);
    const mx = isl.edge[0] + isl.ux * (len * 0.7);
    const mz = isl.edge[1] + isl.uz * (len * 0.7);
    flyTo(new THREE.Vector3(mx, groundY, mz), Math.min(260, Math.max(60, len * 1.5 + 35)));
    markDirty();
  }
  function close() {
    if (trip.on) endTrip(false);
    current = null;
    card.hide();
    markDirty();
  }

  // ── 點選：射線到各小島中心的距離小於命中半徑（至少 hitPx 像素，小螢幕與遠景才點得到） ──
  const c3 = new THREE.Vector3();
  function pick(raycaster) {
    const cam = raycaster.camera;
    const halfTan = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    let best = null;
    let bd = Infinity;
    for (const isl of islands) {
      c3.set(isl.x, groundY + 1.5 * scale, isl.z);
      const d = cam.position.distanceTo(c3);
      const ppu = window.innerHeight / (2 * d * halfTan);
      const r = Math.max(I.hit, I.hitPx / ppu);
      if (raycaster.ray.distanceSqToPoint(c3) > r * r) continue;
      if (d < bd) {
        bd = d;
        best = isl;
      }
    }
    return best;
  }

  return {
    group,
    islands,
    scale,
    mesh,
    card,
    get open() {
      return card.open;
    },
    get animating() {
      return trip.on;
    },
    pick,
    select,
    close,
    step,
    // 名牌貼著島頂上方：離樹頂與旗頂約 LABEL_GAP_PX 像素（世界高度隨鏡頭距離換算，近拍貼近、遠景仍離得開），每次 render 前呼叫
    update(camera) {
      const halfTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      for (const isl of islands) {
        c3.set(isl.x, groundY, isl.z);
        const ppu = window.innerHeight / (2 * camera.position.distanceTo(c3) * halfTan);
        const y = groundY + 3.4 * scale + Math.min(10, LABEL_GAP_PX / (ppu * 0.8));
        if (Math.abs(isl.label.pos.y - y) > 0.01) {
          isl.label.pos.y = y;
          isl.label.obj.position.y = y;
        }
      }
    },
    // 小島上下浮動（main.js 在動畫節流內呼叫，reduced-motion 時不呼叫）
    tick(time) {
      uniforms.uTime.value = time;
      place(time);
    },
    setNight(n) {
      uniforms.uNight.value = n;
    },
  };
}
