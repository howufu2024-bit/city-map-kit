// 動物角色：每座有景點的島一位島主（站在區名牌附近，偶爾揮手或跳一下，點一下說一句介紹該區的話），
// 旅客沿島上道路、小徑與跨島橋在景點之間走動（walk-core.js），到景點停下冒出類別小圖示泡泡；旗津渡輪在鼓山與旗津之間往返。
// 繪製：全部動物一個 InstancedMesh、腳下假影子一個、頭上泡泡一個（billboard，canvas 畫的圖示表），渡輪一個 mesh。
// 位置在 CPU 算好（含浮島高度、道路拱橋弧線、山區小丘），不做視錐剔除。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { ANIMALS, CATEGORY_ICON, ROADS, SEED, TERRAIN, RAIL, TRAINS } from "./config.js";
import { railWidthScale } from "./engine/geo.js";
import { mulberry32 } from "./rand.js";
import { createNet, createTravelers, stepTravelers, walkerPose, archTop, islandTravelers } from "./walk-core.js";
import { SPECIES, SP, ACC, HAT, HAT_OK, PIVOTS, buildAnimalGeometry, animalMaterial } from "./engine/animal-models.js";
import { EN, districtName } from "./i18n.js";

// 英文版島主的物種名
const SPECIES_EN = { macaque: "Formosan macaque", turtle: "Sea turtle", goat: "Goat", rabbit: "White rabbit", butterfly: "Purple crow butterfly sprite", spoonbill: "Black-faced spoonbill", leopardcat: "Leopard cat", shiba: "Shiba", cat: "Ginger cat", otter: "Otter" };

// ── 泡泡圖示表：4 × 4 格、每格 128 px，白圓加珊瑚色外環與小尾巴，中間是類別圖示 ──
const ICONS = ["dumpling", "icecream", "coffee", "camera", "bowl", "boba", "temple", "tree", "bag", "fish", "art", "bread", "pot", "beach", "star", "heart"];
function iconAtlas() {
  const cell = 128;
  const cv = document.createElement("canvas");
  cv.width = cv.height = cell * 4;
  const g = cv.getContext("2d");
  const ink = "#5a4a44";
  ICONS.forEach((name, i) => {
    g.save();
    g.translate((i % 4) * cell, Math.floor(i / 4) * cell);
    g.fillStyle = "#fffaf3";
    g.strokeStyle = "#ff8fab";
    g.lineWidth = 7;
    g.beginPath();
    g.arc(64, 58, 48, 0, Math.PI * 2);
    g.moveTo(52, 102);
    g.lineTo(64, 122);
    g.lineTo(76, 102);
    g.fill();
    g.beginPath();
    g.arc(64, 58, 48, Math.PI * 0.62, Math.PI * 0.38 + Math.PI * 2);
    g.stroke();
    g.lineWidth = 4;
    g.lineJoin = g.lineCap = "round";
    g.strokeStyle = ink;
    drawIcon(g, name, ink);
    g.restore();
  });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function drawIcon(g, name, ink) {
  const fill = (c) => {
    g.fillStyle = c;
    g.fill();
  };
  const P = (fn) => {
    g.beginPath();
    fn();
  };
  switch (name) {
    case "dumpling": // 小籠包
      P(() => {
        g.moveTo(34, 76);
        g.quadraticCurveTo(34, 44, 64, 38);
        g.quadraticCurveTo(94, 44, 94, 76);
        g.closePath();
      });
      fill("#fff3dc");
      g.stroke();
      for (const x of [52, 64, 76]) P(() => (g.moveTo(64, 40), g.quadraticCurveTo(x, 56, x + (x - 64) * 0.6, 74))), g.stroke();
      P(() => (g.moveTo(44, 32), g.quadraticCurveTo(40, 24, 46, 18))), g.stroke();
      break;
    case "icecream":
      P(() => (g.moveTo(50, 60), g.lineTo(78, 60), g.lineTo(64, 96), g.closePath()));
      fill("#f2c27e");
      g.stroke();
      P(() => g.arc(64, 50, 17, 0, Math.PI * 2));
      fill("#ffb3c6");
      g.stroke();
      P(() => g.arc(64, 34, 11, 0, Math.PI * 2));
      fill("#bfe8d6");
      g.stroke();
      break;
    case "coffee":
      P(() => g.roundRect(38, 46, 40, 42, 8));
      fill("#fffaf3");
      g.stroke();
      P(() => g.arc(82, 64, 9, -Math.PI / 2, Math.PI / 2)), g.stroke();
      P(() => g.roundRect(41, 52, 34, 10, 4));
      fill("#c98e6a");
      for (const x of [50, 64]) P(() => (g.moveTo(x, 40), g.quadraticCurveTo(x - 6, 32, x, 24))), g.stroke();
      break;
    case "camera":
      P(() => g.roundRect(32, 44, 64, 40, 9));
      fill("#7fb2e5");
      g.stroke();
      P(() => g.roundRect(44, 36, 18, 10, 3));
      fill("#7fb2e5");
      g.stroke();
      P(() => g.arc(64, 64, 13, 0, Math.PI * 2));
      fill("#fffaf3");
      g.stroke();
      P(() => g.arc(64, 64, 6, 0, Math.PI * 2));
      fill(ink);
      break;
    case "bowl": // 麵
      for (const x of [56, 68]) P(() => (g.moveTo(x, 30), g.lineTo(x + 22, 58))), g.stroke();
      P(() => (g.moveTo(30, 60), g.lineTo(98, 60), g.arc(64, 60, 34, 0, Math.PI), g.closePath()));
      fill("#ff9fb5");
      g.stroke();
      P(() => (g.moveTo(40, 60), g.quadraticCurveTo(48, 50, 56, 60), g.quadraticCurveTo(64, 50, 72, 60), g.quadraticCurveTo(80, 50, 88, 60))), g.stroke();
      break;
    case "boba": // 珍奶
      P(() => (g.moveTo(44, 42), g.lineTo(84, 42), g.lineTo(78, 94), g.lineTo(50, 94), g.closePath()));
      fill("#f2d9b6");
      g.stroke();
      for (const [x, y] of [[56, 86], [66, 88], [74, 84], [61, 79], [70, 78]]) P(() => g.arc(x, y, 3.6, 0, Math.PI * 2)), fill(ink);
      P(() => (g.moveTo(68, 42), g.lineTo(78, 18))), (g.strokeStyle = "#ff6f93"), g.stroke(), (g.strokeStyle = ink);
      P(() => (g.moveTo(40, 42), g.lineTo(88, 42))), g.stroke();
      break;
    case "temple": // 廟
      P(() => (g.moveTo(28, 52), g.quadraticCurveTo(64, 30, 100, 52), g.lineTo(90, 56), g.lineTo(38, 56), g.closePath()));
      fill("#ec6a5e");
      g.stroke();
      P(() => g.rect(42, 56, 44, 32));
      fill("#ffe08a");
      g.stroke();
      P(() => g.rect(56, 68, 16, 20));
      fill("#c96e55");
      break;
    case "tree":
      P(() => g.rect(60, 70, 8, 22));
      fill("#a77a5a");
      P(() => g.arc(64, 54, 24, 0, Math.PI * 2));
      fill("#8fd18b");
      g.stroke();
      break;
    case "bag":
      P(() => g.roundRect(38, 50, 52, 42, 7));
      fill("#ffb26b");
      g.stroke();
      P(() => g.arc(64, 50, 12, Math.PI, 0)), g.stroke();
      P(() => g.arc(64, 70, 5, 0, Math.PI * 2));
      fill("#fffaf3");
      break;
    case "fish":
      P(() => g.ellipse(58, 62, 24, 15, 0, 0, Math.PI * 2));
      fill("#7fb2e5");
      g.stroke();
      P(() => (g.moveTo(80, 62), g.lineTo(98, 48), g.lineTo(98, 76), g.closePath()));
      fill("#7fb2e5");
      g.stroke();
      P(() => g.arc(48, 58, 3.5, 0, Math.PI * 2));
      fill(ink);
      break;
    case "art":
      P(() => g.rect(34, 38, 60, 46));
      fill("#ffe08a");
      g.stroke();
      P(() => (g.moveTo(40, 78), g.lineTo(56, 56), g.lineTo(68, 70), g.lineTo(76, 62), g.lineTo(88, 78), g.closePath()));
      fill("#8fd18b");
      P(() => g.arc(78, 48, 5, 0, Math.PI * 2));
      fill("#ff8a7a");
      break;
    case "bread":
      P(() => g.ellipse(64, 66, 32, 20, 0, 0, Math.PI * 2));
      fill("#f2c27e");
      g.stroke();
      for (const x of [52, 64, 76]) P(() => (g.moveTo(x - 4, 58), g.lineTo(x + 4, 72))), g.stroke();
      break;
    case "pot": // 火鍋、餐廳
      P(() => (g.moveTo(32, 58), g.lineTo(96, 58), g.lineTo(90, 88), g.lineTo(38, 88), g.closePath()));
      fill("#ff8a7a");
      g.stroke();
      P(() => (g.moveTo(28, 58), g.lineTo(100, 58))), g.stroke();
      for (const x of [50, 64, 78]) P(() => (g.moveTo(x, 50), g.quadraticCurveTo(x - 6, 40, x, 30))), g.stroke();
      break;
    case "beach":
      P(() => g.arc(82, 40, 10, 0, Math.PI * 2));
      fill("#ffd36e");
      P(() => (g.moveTo(30, 74), g.quadraticCurveTo(40, 64, 50, 74), g.quadraticCurveTo(60, 84, 70, 74), g.quadraticCurveTo(80, 64, 90, 74), g.quadraticCurveTo(96, 80, 100, 76)));
      g.strokeStyle = "#4fa8d8";
      g.lineWidth = 6;
      g.stroke();
      g.strokeStyle = ink;
      g.lineWidth = 4;
      P(() => (g.moveTo(30, 88), g.quadraticCurveTo(64, 80, 98, 88))), g.stroke();
      break;
    case "star":
      P(() => {
        for (let k = 0; k < 10; k++) {
          const r = k % 2 ? 14 : 32;
          const a = -Math.PI / 2 + (k * Math.PI) / 5;
          g.lineTo(64 + Math.cos(a) * r, 60 + Math.sin(a) * r);
        }
        g.closePath();
      });
      fill("#ffd36e");
      g.stroke();
      break;
    default: // heart
      P(() => {
        g.moveTo(64, 88);
        g.bezierCurveTo(30, 66, 36, 34, 64, 48);
        g.bezierCurveTo(92, 34, 98, 66, 64, 88);
      });
      fill("#ff8fab");
      g.stroke();
  }
}

function bubbleMaterial(map) {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map } },
    transparent: true,
    depthWrite: false,
    vertexShader: `attribute float aIcon; attribute float aAlpha; varying vec2 vUv; varying float vA;
      void main() {
        vec4 c = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float s = length(instanceMatrix[0].xyz);
        c.xy += position.xy * s;
        gl_Position = projectionMatrix * c;
        float col = mod(aIcon, 4.0);
        float row = floor(aIcon / 4.0);
        vUv = vec2((col + uv.x) / 4.0, 1.0 - (row + 1.0 - uv.y) / 4.0);
        vA = aAlpha;
      }`,
    fragmentShader: `uniform sampler2D uMap; varying vec2 vUv; varying float vA;
      void main() {
        vec4 c = texture2D(uMap, vUv);
        if (c.a * vA < 0.02) discard;
        gl_FragColor = vec4(c.rgb, c.a * vA);
        #include <colorspace_fragment>
      }`,
  });
}

// 渡輪：船頭朝 +z，甲板 y = 0；船底一朵雲（浮島世界的空中渡輪）
function ferryGeometry() {
  const parts = [];
  const add = (geo, t, color) => {
    const g = geo.clone();
    g.deleteAttribute("uv");
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(t.x ?? 0, t.y ?? 0, t.z ?? 0), new THREE.Quaternion().setFromEuler(new THREE.Euler(t.rx ?? 0, t.ry ?? 0, t.rz ?? 0)), new THREE.Vector3(t.sx ?? 1, t.sy ?? 1, t.sz ?? 1)));
    const n = g.getAttribute("position").count;
    const c = new THREE.Color(color);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const glow = new Float32Array(n).fill(color === 0xcfe9f4 ? 1 : 0);
    g.setAttribute("aGlow", new THREE.BufferAttribute(glow, 1));
    parts.push(g.index ? g.toNonIndexed() : g);
  };
  const box = new THREE.BoxGeometry(1, 1, 1);
  const cap = new THREE.CapsuleGeometry(0.5, 1, 4, 12);
  const ball = new THREE.SphereGeometry(1, 12, 9);
  add(cap, { y: -0.12, rx: Math.PI / 2, sx: 0.62, sy: 0.75, sz: 0.36 }, 0xff8a7a);
  add(box, { y: -0.01, sx: 0.58, sy: 0.04, sz: 1.2 }, 0xfffaf3);
  add(box, { y: 0.17, z: -0.18, sx: 0.44, sy: 0.3, sz: 0.5 }, 0x9fd8c8);
  add(box, { y: 0.34, z: -0.18, sx: 0.5, sy: 0.05, sz: 0.58 }, 0xfffaf3);
  for (const x of [-0.222, 0.222]) add(box, { x, y: 0.2, z: -0.18, sx: 0.01, sy: 0.1, sz: 0.36 }, 0xcfe9f4);
  add(box, { y: 0.2, z: 0.071, sx: 0.32, sy: 0.1, sz: 0.01 }, 0xcfe9f4);
  add(new THREE.CylinderGeometry(0.05, 0.06, 0.2, 10), { y: 0.46, z: -0.3 }, 0xffe08a);
  add(box, { y: 0.62, z: -0.3, sx: 0.01, sy: 0.12, sz: 0.16 }, 0xff8fab);
  // 救生圈
  add(new THREE.TorusGeometry(0.06, 0.02, 6, 14), { x: 0.24, y: 0.16, z: 0.2, ry: Math.PI / 2 }, 0xff6f6f);
  // 雲
  for (const [x, y, z, s] of [[0, -0.4, 0, 0.42], [0.28, -0.36, 0.3, 0.3], [-0.26, -0.38, -0.32, 0.32], [0.25, -0.42, -0.25, 0.27], [-0.25, -0.4, 0.3, 0.28], [0, -0.36, 0.55, 0.24], [0, -0.38, -0.6, 0.25]]) {
    add(ball, { x, y, z, sx: s, sy: s * 0.7, sz: s }, 0xffffff);
  }
  return mergeGeometries(parts, false);
}

export function buildAnimals({ scene, data, float, hills, camera, rails }) {
  const net = createNet(data.walknet);
  const rand = mulberry32(SEED + 400);
  const A = ANIMALS;

  // ── 旅客 ──
  const pois = data.poi.pois.map((p) => ({ id: p.id, isl: p.isl, node: data.walknet.stops[p.id], x: p.wx, z: p.wz, cat: p.category, name: p.name }));
  // 每座浮島的旅客數：島上各區依景點數各自計算再加總（與 tools/geo/sample_walkers.mjs 相同）
  const perIsland = islandTravelers(data.poi.districts, A.perIsland);
  const travel = createTravelers(net, pois, perIsland, { cap: A.cap, speed: A.speed, stay: A.stay, away: A.away, maxPath: A.maxPath, seed: SEED + 401 });

  // ── 角色清單：島主、旅客、渡輪乘客 ──
  const actors = [];
  const pickSpecies = () => Math.floor(rand() * SPECIES.length);
  const look = (sp, accChance) => {
    const u = rand();
    let acc = ACC.none;
    if (accChance) acc = u < 0.28 ? ACC.backpack : u < 0.42 ? ACC.camera : u < 0.56 ? ACC.boba : u < 0.7 ? ACC.icecream : ACC.none;
    const hat = (HAT_OK >> sp) & 1 && rand() < 0.35 ? HAT.sunhat : HAT.none;
    return { sp, acc, hat, clothes: A.clothes[Math.floor(rand() * A.clothes.length)] };
  };
  // 島主
  const owners = [];
  const ownerRand = mulberry32(SEED + 402);
  for (const [name, pos] of Object.entries(data.walknet.owners)) {
    if (!pos) continue;
    const d = data.poi.districts.find((x) => x.name === name);
    if (!d || !d.count) continue;
    const key = A.ownerSpecies[name] ?? A.ownerPool[Math.floor(ownerRand() * A.ownerPool.length)];
    const sp = SP[key];
    const o = { kind: "owner", ...look(sp, false), x: pos[0], z: pos[1], isl: pos[2], district: d, heading: 0, timer: 1 + ownerRand() * 6, act: null, actT: 0, phase: ownerRand() * 10 };
    o.acc = ACC.none;
    owners.push(o);
    actors.push(o);
  }
  // 旅客
  for (const w of travel.walkers) actors.push({ kind: "walker", w, ...look(pickSpecies(), true), bubble: null, pose: {} });
  // 渡輪乘客
  const riders = [];
  // 沒有渡輪的城市（walknet.ferry 為空物件，例：馬祖）不建渡輪與乘客
  const hasFerry = !!(data.walknet.ferry?.a && data.walknet.ferry?.b);
  for (let i = 0; i < (hasFerry ? A.ferry.riders : 0); i++) {
    const r = { kind: "rider", ...look(i === 0 ? SP.turtle : pickSpecies(), true), slot: i };
    riders.push(r);
    actors.push(r);
  }
  // 推薦路線的導遊（戴遮陽帽、背相機的水獺）：選取路線時沿路線走，平常縮放成 0
  const guide = { kind: "guide", sp: SP.otter, acc: ACC.camera, hat: HAT.sunhat, clothes: 0xffe08a };
  actors.push(guide);
  let guideAt = null;
  const guidePose = {};

  // ── InstancedMesh ──
  const uniforms = { uNight: { value: 0 }, uPivot: { value: PIVOTS.map((p) => new THREE.Vector3(...p)) } };
  const geo = buildAnimalGeometry();
  const N = actors.length;
  const mesh = new THREE.InstancedMesh(geo, animalMaterial(uniforms), N);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const col2 = new Float32Array(N * 3);
  const col3 = new Float32Array(N * 3);
  const kind = new Float32Array(N * 2);
  const anim = new Float32Array(N * 4);
  const c = new THREE.Color();
  actors.forEach((a, i) => {
    const s = SPECIES[a.sp];
    mesh.setColorAt(i, c.set(s.main));
    c.set(s.second).toArray(col2, i * 3);
    c.set(a.clothes).toArray(col3, i * 3);
    kind[i * 2] = a.sp;
    kind[i * 2 + 1] = a.acc + 8 * a.hat;
    a.index = i;
  });
  geo.setAttribute("aColor2", new THREE.InstancedBufferAttribute(col2, 3));
  geo.setAttribute("aColor3", new THREE.InstancedBufferAttribute(col3, 3));
  const kindAttr = new THREE.InstancedBufferAttribute(kind, 2);
  geo.setAttribute("aKind", kindAttr);
  const animAttr = new THREE.InstancedBufferAttribute(anim, 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute("aAnim", animAttr);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.name = "animals";

  // 假影子
  const shadowGeo = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x3a2c28, transparent: true, opacity: A.shadow.opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
  const shadows = new THREE.InstancedMesh(shadowGeo, shadowMat, N);
  shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shadows.frustumCulled = false;
  shadows.renderOrder = 25;
  shadows.name = "animal-shadows";

  // 頭上泡泡（旅客到景點時）
  const maxBubbles = travel.walkers.length;
  const bubbleGeo = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  const bIcon = new THREE.InstancedBufferAttribute(new Float32Array(maxBubbles), 1).setUsage(THREE.DynamicDrawUsage);
  const bAlpha = new THREE.InstancedBufferAttribute(new Float32Array(maxBubbles), 1).setUsage(THREE.DynamicDrawUsage);
  bubbleGeo.setAttribute("aIcon", bIcon);
  bubbleGeo.setAttribute("aAlpha", bAlpha);
  const bubbles = new THREE.InstancedMesh(bubbleGeo, bubbleMaterial(iconAtlas()), Math.max(1, maxBubbles));
  bubbles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  bubbles.frustumCulled = false;
  bubbles.renderOrder = 40;
  bubbles.count = 0;
  bubbles.name = "animal-bubbles";

  // 渡輪
  const F = data.walknet.ferry;
  const ferryMat = new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(1.06), roughness: 0.7, vertexColors: true });
  ferryMat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = uniforms.uNight;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute float aGlow;\nvarying float vGlow;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uNight;\nvarying float vGlow;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.8, 0.45) * vGlow * uNight * 1.6 + vColor * 0.06;");
  };
  ferryMat.customProgramCacheKey = () => "ferry";
  const ferry = new THREE.Mesh(ferryGeometry(), ferryMat);
  ferry.name = "ferry";
  ferry.frustumCulled = false;
  ferry.scale.setScalar(A.ferry.scale);

  const group = new THREE.Group();
  group.name = "animals";
  group.add(mesh, shadows, bubbles);
  if (hasFerry) group.add(ferry);
  scene.add(group);

  // ── 高度：島頂面（含山區小丘）、道路拱橋 ──
  const hillsBy = new Map();
  for (const h of hills) {
    if (!hillsBy.has(h.isl)) hillsBy.set(h.isl, []);
    hillsBy.get(h.isl).push(h);
  }
  const roadY = TERRAIN.top + 0.012;
  const bridgeSpec = { base: TERRAIN.top + 0.02, thick: ROADS.bridge.thick, maxRise: 1.2 };
  function groundY(x, z, isl) {
    let y = roadY;
    const list = hillsBy.get(isl);
    if (list) {
      for (const h of list) {
        const d2 = (x - h.x) ** 2 + (z - h.z) ** 2;
        if (d2 < h.r * h.r) y = Math.max(y, h.y + h.hy * Math.sqrt(1 - d2 / (h.r * h.r)));
      }
    }
    return y + float.Y[isl];
  }
  function poseY(p) {
    if (p.bridge >= 0) {
      const br = net.bridges[p.bridge];
      return archTop(br, p.t, bridgeSpec) + float.Y[br.ia] + (float.Y[br.ib] - float.Y[br.ia]) * p.t;
    }
    return groundY(p.x, p.z, p.isl);
  }

  // 渡輪：單程 oneWay 秒、兩端各停 dwell 秒；高度在兩島之間內插，船底雲朵略低於島頂面
  const fa = hasFerry ? F.a.dock : [0, 0];
  const fb = hasFerry ? F.b.dock : [0, 0];
  const fLen = Math.hypot(fb[0] - fa[0], fb[1] - fa[1]);
  const ferryState = { x: fa[0], z: fa[1], y: 0, heading: 0, k: 0 };
  function placeFerry(time) {
    const { oneWay, dwell } = A.ferry;
    const cycle = 2 * (oneWay + dwell);
    let t = time % cycle;
    let k;
    let dir = 1;
    if (t < dwell) k = 0;
    else if (t < dwell + oneWay) k = (t - dwell) / oneWay;
    else if (t < 2 * dwell + oneWay) k = 1;
    else {
      k = 1 - (t - 2 * dwell - oneWay) / oneWay;
      dir = -1;
    }
    if (t >= dwell + oneWay) dir = -1;
    const e = k * k * (3 - 2 * k);
    ferryState.k = e;
    ferryState.x = fa[0] + (fb[0] - fa[0]) * e;
    ferryState.z = fa[1] + (fb[1] - fa[1]) * e;
    ferryState.heading = Math.atan2((fb[0] - fa[0]) * dir, (fb[1] - fa[1]) * dir);
    const bob = Math.sin(time * 1.4) * 0.05;
    ferryState.y = TERRAIN.top - 0.1 + float.Y[F.a.isl] + (float.Y[F.b.isl] - float.Y[F.a.isl]) * e + bob;
    ferry.position.set(ferryState.x, ferryState.y, ferryState.z);
    ferry.rotation.set(0, ferryState.heading, Math.sin(time * 1.1) * 0.03);
  }

  // ── 高架軌道下方：沿 rail.js 同一條 Catmull-Rom 曲線每 0.1 取樣成線段，以 2 單位見方的格子雜湊（島分開），
  //    動物離軌道中心線太近時壓低身子（頭頂低於軌道底部；列車在軌道頂上，底部更高）。動物路網只在穿越點讓旅客從軌道下方走過 ──
  const U = A.underRail;
  const railSegs = [];
  const railGrid = new Map();
  const RG = 2;
  const reach = 2.0;
  const gkey = (isl, i, j) => `${isl}:${i}:${j}`;
  for (const r of rails || []) {
    if (r.coords.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(r.coords.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, "centripetal");
    const pts = curve.getSpacedPoints(Math.max(2, Math.ceil(curve.getLength() / 0.1)));
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1];
      const b = pts[k];
      const idx = railSegs.length;
      railSegs.push([a.x, a.z, b.x, b.z]);
      for (let i = Math.floor((Math.min(a.x, b.x) - reach) / RG); i <= Math.floor((Math.max(a.x, b.x) + reach) / RG); i++) {
        for (let j = Math.floor((Math.min(a.z, b.z) - reach) / RG); j <= Math.floor((Math.max(a.z, b.z) + reach) / RG); j++) {
          const key = gkey(r.isl, i, j);
          if (!railGrid.has(key)) railGrid.set(key, []);
          railGrid.get(key).push(idx);
        }
      }
    }
  }
  function railDist(x, z, isl) {
    const list = railGrid.get(gkey(isl, Math.floor(x / RG), Math.floor(z / RG)));
    if (!list) return Infinity;
    let best = Infinity;
    for (const idx of list) {
      const [ax, az, bx, bz] = railSegs[idx];
      const dx = bx - ax;
      const dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
    return best;
  }
  // 高度比例 k（1 = 不壓低）：s 為原本身高，ground 為腳底高度（不含浮島高度）
  function underK(x, z, isl, s, ground) {
    // 走在橋面上（導遊沿軌道拱橋）時不壓低
    if (ground > TERRAIN.top + 0.15) return 1;
    const d = railDist(x, z, isl);
    if (d === Infinity) return 1;
    const rs = railWidthScale.value;
    // 水平會重疊的範圍：加粗後的軌道半徑或列車半寬（取大者）加動物最大水平半徑（near × 身高），範圍內一律壓到最低
    const full = Math.max(RAIL.radius * rs, (TRAINS.width / 2) * (rs > 1 ? Math.min(TRAINS.scaleMax, rs) : 1)) + U.near * s;
    if (d >= full + U.ramp) return 1;
    const hMax = Math.max(0.05, (RAIL.y - RAIL.radius * rs - ground - U.margin) / U.top);
    if (hMax >= s) return 1;
    const f = d <= full ? 1 : 1 - (d - full) / U.ramp;
    return 1 + (hMax / s - 1) * f;
  }

  // ── 每幀更新 ──
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const sm4 = new THREE.Matrix4();
  const iconIndex = (cat) => Math.max(0, ICONS.indexOf(CATEGORY_ICON[cat] ?? "heart"));
  let viewScale = 1;
  let visible = true;
  const camPos = new THREE.Vector3();

  function setActor(i, x, y, z, heading, s, ph, walk, wave, t, lift = 0, k = 1) {
    pos.set(x, y + lift, z);
    q.setFromAxisAngle(up, heading);
    // k < 1：從高架軌道下方穿過，身高乘 k、寬度乘 sqrt(k)（蹲低跑過）
    const sw = k < 1 ? s * Math.sqrt(k) : s;
    scl.set(sw, s * k, sw);
    mesh.setMatrixAt(i, m4.compose(pos, q, scl));
    anim[i * 4] = ph;
    anim[i * 4 + 1] = walk;
    anim[i * 4 + 2] = wave;
    anim[i * 4 + 3] = t;
    const r = A.shadow.radius * sw * (1 - Math.min(0.5, lift * 2));
    sm4.makeScale(r, 1, r).setPosition(x, y + 0.004, z);
    shadows.setMatrixAt(i, sm4);
  }

  // dt：模擬步長（reduced-motion 時為 0，動物停在原位）
  function update(time, dt, dist) {
    visible = dist <= A.hideDist;
    group.visible = visible;
    viewScale = Math.min(A.scaleMax, Math.max(1, dist / A.scaleDist));
    const s = A.height * viewScale;
    camera.getWorldPosition(camPos);
    if (dt > 0) {
      for (const w of stepTravelers(travel, dt)) {
        const a = actors.find((x) => x.w === w);
        if (a) a.bubble = { icon: iconIndex(w.poi.cat), t: 0, dur: w.wait };
      }
    }
    // 島主：面向鏡頭，偶爾揮手或跳一下
    for (const o of owners) {
      if (dt > 0) {
        o.timer -= dt;
        if (o.act) {
          o.actT += dt;
          if (o.actT > (o.act === "wave" ? 2.2 : 0.9)) o.act = null;
        } else if (o.timer <= 0) {
          o.act = rand() < 0.6 ? "wave" : "hop";
          o.actT = 0;
          o.timer = A.idle[0] + rand() * (A.idle[1] - A.idle[0]);
        }
      }
      const y = groundY(o.x, o.z, o.isl);
      o.heading = Math.atan2(camPos.x - o.x, camPos.z - o.z) + A.ownerTurn;
      const wave = o.act === "wave" ? Math.min(1, o.actT * 4, (2.2 - o.actT) * 4) : 0;
      const lift = o.act === "hop" ? Math.sin(Math.min(1, o.actT / 0.45) * Math.PI) * A.hop * (o.actT < 0.45 ? 1 : 0) : 0;
      // 島主站位離軌道至少約 0.75，鏡頭拉遠、軌道與列車加粗時也一樣避讓
      const ok = underK(o.x, o.z, o.isl, s, y - float.Y[o.isl]);
      setActor(o.index, o.x, y, o.z, o.heading, s, 0, 0, Math.max(0, wave), time + o.phase, ok < 1 ? 0 : lift * viewScale, ok);
    }
    // 旅客
    let nb = 0;
    for (const a of actors) {
      if (a.kind !== "walker") continue;
      const p = walkerPose(travel, a.w, a.pose);
      const y = poseY(p);
      const ph = time * A.walkFreq + a.w.phase * 20;
      const walk = p.moving ? 1 : 0;
      const k = p.bridge >= 0 ? 1 : underK(p.x, p.z, p.isl, s, y - float.Y[p.isl]);
      const bob = p.moving ? Math.abs(Math.sin(ph)) * A.bob * s * k : 0;
      setActor(a.index, p.x, y + bob, p.z, p.heading, s, ph, walk, 0, time + a.w.phase, 0, k);
      if (a.bubble) {
        a.bubble.t += dt;
        const b = a.bubble;
        if (b.t >= b.dur || p.moving) a.bubble = null;
        else if (nb < maxBubbles) {
          const f = A.bubble.fade;
          const alpha = Math.min(1, b.t / f, (b.dur - b.t) / f);
          const bs = A.bubble.size * viewScale;
          sm4.makeScale(bs, bs, bs).setPosition(p.x, y + s * A.bubble.lift, p.z);
          bubbles.setMatrixAt(nb, sm4);
          bIcon.array[nb] = b.icon;
          bAlpha.array[nb] = Math.max(0, alpha);
          nb++;
        }
      }
    }
    bubbles.count = nb;
    bIcon.needsUpdate = bAlpha.needsUpdate = true;
    bubbles.instanceMatrix.needsUpdate = true;
    // 渡輪與乘客
    if (hasFerry) placeFerry(time);
    const fs = A.ferry.scale;
    riders.forEach((r, i) => {
      const lx = (i - (riders.length - 1) / 2) * 0.2 * fs;
      const lz = (0.18 + (i % 2) * 0.12) * fs;
      const ch = Math.cos(ferryState.heading);
      const shh = Math.sin(ferryState.heading);
      const x = ferryState.x + lx * ch + lz * shh;
      const z = ferryState.z - lx * shh + lz * ch;
      setActor(r.index, x, ferryState.y, z, ferryState.heading + (i - 1) * 0.5, A.height * 0.75 * Math.min(1.25, viewScale), 0, 0, i === 0 ? 0.6 : 0, time + i);
    });
    // 導遊：guideAt(time, out) 回傳世界座標、面向與是否在走
    if (guideAt && guideAt(time, guidePose)) {
      const ph = time * A.walkFreq;
      const gs = s * A.guideScale;
      const gk = guidePose.isl === undefined ? 1 : underK(guidePose.x, guidePose.z, guidePose.isl, gs, guidePose.y - float.Y[guidePose.isl]);
      const bob = guidePose.moving ? Math.abs(Math.sin(ph)) * A.bob * gs * gk : 0;
      setActor(guide.index, guidePose.x, guidePose.y + bob, guidePose.z, guidePose.heading, gs, ph, guidePose.moving ? 1 : 0, guidePose.moving ? 0 : 0.8, time, 0, gk);
    } else setActor(guide.index, 0, -50, 0, 0, 0, 0, 0, 0, time);
    mesh.instanceMatrix.needsUpdate = true;
    animAttr.needsUpdate = true;
    shadows.instanceMatrix.needsUpdate = true;
  }

  // ── 點選島主：射線打在島主的頭身範圍（球）上 ──
  const sphere = new THREE.Sphere();
  const hitP = new THREE.Vector3();
  function pickOwner(raycaster) {
    if (!visible) return null;
    let best = null;
    let bd = Infinity;
    for (const o of owners) {
      const y = groundY(o.x, o.z, o.isl);
      const s = A.height * viewScale;
      sphere.set(pos.set(o.x, y + s * 0.5, o.z), s * 0.6);
      if (raycaster.ray.intersectSphere(sphere, hitP)) {
        const d = hitP.distanceTo(raycaster.ray.origin);
        if (d < bd) {
          bd = d;
          best = o;
        }
      }
    }
    return best;
  }
  // 島主的話：依 poi-scene.json 該區放上地圖的景點數組成（與區名牌的計數相同，不編造）
  function ownerLine(o) {
    const d = o.district;
    const short = d.name.replace(/區$/, "");
    const featured = data.poi.pois.filter((p) => p.district === d.name && p.featured).map((p) => p.name);
    if (EN) {
      const name = districtName(d.name);
      const kinds = [d.food ? `${d.food} food` : "", d.spot ? `${d.spot} sights` : ""].filter(Boolean).join(", ");
      const fen = data.poi.pois.filter((p) => p.district === d.name && p.featured).map((p) => p.name_en || p.name);
      let text = `Welcome to ${name}! This island has ${d.count} tasty and fun places${kinds ? ` (${kinds})` : ""}.`;
      if (fen.length) text += ` Don't miss ${fen.slice(0, 2).join(" and ")}.`;
      return { who: `${name} host · ${SPECIES_EN[SPECIES[o.sp].key] ?? SPECIES[o.sp].key}`, text };
    }
    const parts = [`歡迎來${short}！島上有 ${d.count} 個好吃好玩的地方`];
    const kinds = [d.food ? `美食 ${d.food} 家` : "", d.spot ? `景點 ${d.spot} 處` : ""].filter(Boolean).join("、");
    if (kinds) parts[0] += `（${kinds}）`;
    if (featured.length) parts.push(`別錯過${featured.slice(0, 2).join("、")}`);
    return { who: `${short}島主・${SPECIES[o.sp].name}`, text: parts.join("，") + "。" };
  }
  function ownerAnchor(o, out) {
    const y = groundY(o.x, o.z, o.isl);
    return out.set(o.x, y + A.height * viewScale * 1.02, o.z);
  }
  function greet(o) {
    o.act = "wave";
    o.actT = 0;
  }
  // 離 (x, z) 最近的旅客（maxDist 以內）：回傳錨點函式，泡泡跟著牠走；沒有就回傳 null
  function walkerNear(x, z, maxDist) {
    let best = null;
    let bd = maxDist;
    for (const a of actors) {
      if (a.kind !== "walker" || a.pose.x === undefined) continue;
      const d = Math.hypot(a.pose.x - x, a.pose.z - z);
      if (d < bd) {
        bd = d;
        best = a;
      }
    }
    if (!best) return null;
    return {
      name: SPECIES[best.sp].name,
      key: SPECIES[best.sp].key,
      anchor: (out) => out.set(best.pose.x, poseY(best.pose) + A.height * viewScale * 1.02, best.pose.z),
    };
  }

  return {
    group,
    mesh,
    counts: { owners: owners.length, walkers: travel.walkers.length, riders: riders.length, species: new Set(actors.map((a) => a.sp)).size },
    travel,
    owners,
    update,
    pickOwner,
    ownerLine,
    ownerAnchor,
    greet,
    walkerNear,
    setNight(night) {
      uniforms.uNight.value = night;
    },
    // 下雨時所有動物（島主、旅客、渡輪乘客、導遊）撐傘：手上原本的配件換成雨傘
    setRain(on) {
      actors.forEach((a, i) => {
        kind[i * 2 + 1] = (on ? ACC.umbrella : a.acc) + 8 * a.hat;
      });
      kindAttr.needsUpdate = true;
    },
    // 推薦路線導遊：fn(time, out) 填入 x、y、z、heading、moving 並回傳 true；null 時隱藏
    setGuide(fn) {
      guideAt = fn;
    },
  };
}
