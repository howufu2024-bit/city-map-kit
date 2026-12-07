// 浮島：核心島、外圍區域島（docs/REGION-ISLANDS-SPEC.md）與退出區域島的獨立外圍小島同一種造型＝頂面黏土厚片（行政區粉彩色）＋暖棕土壤層（略內收）＋倒錐形岩塊（往島心收尖、垂下幾塊岩石尖）。
// 島在局部座標建模（頂面 y = TERRAIN.top），由 float.js 依島編號抬到海面上方並上下浮動；海面上有每座島的柔和投影。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { TERRAIN, SEA, SEED } from "./params.js";
import { ringsToShape, ribbonGeometry, applyWidthScale, mulberry32, pointInRing } from "./geo.js";
import { applyFloat, floatDepth, floatIsland } from "./float.js";

function slabGeometry(shape, top, bottom, bevel) {
  const depth = Math.max(0.02, top - bottom - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    curveSegments: 1,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: TERRAIN.bevelSegments,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, bottom + bevel, 0);
  return g;
}

// 黏土頂面的細微斑點：灰白底加深淺小點，UV 用世界座標所以花紋跨區連續
function grainTexture(rand) {
  const G = TERRAIN.grain;
  const c = document.createElement("canvas");
  c.width = c.height = G.size;
  const g = c.getContext("2d");
  const base = Math.round(255 * (1 - G.strength * 0.5));
  g.fillStyle = `rgb(${base},${base},${base})`;
  g.fillRect(0, 0, G.size, G.size);
  for (let i = 0; i < G.dots; i++) {
    const light = rand() < 0.45;
    const v = light ? 255 : Math.round(255 * (1 - G.strength * (1.2 + rand())));
    g.fillStyle = `rgba(${v},${v},${v},${0.35 + rand() * 0.5})`;
    g.beginPath();
    g.arc(rand() * G.size, rand() * G.size, 0.6 + rand() * 1.6, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(G.repeat, G.repeat);
  tex.anisotropy = 4;
  return tex;
}

// 河道與湖面的波紋：淺灰底加幾道較亮的細長水紋（可平鋪），UV 為世界座標，前端每幀平移 offset 讓水紋緩慢漂移
function flowTexture(rand) {
  const F = TERRAIN.water.flow;
  const c = document.createElement("canvas");
  c.width = c.height = F.size;
  const g = c.getContext("2d");
  const base = Math.round(255 * F.base);
  g.fillStyle = `rgb(${base},${base},${base})`;
  g.fillRect(0, 0, F.size, F.size);
  g.lineCap = "round";
  for (let i = 0; i < F.streaks; i++) {
    const x = rand() * F.size;
    const y = rand() * F.size;
    const len = F.size * (0.12 + rand() * 0.22);
    g.strokeStyle = `rgba(255,255,255,${0.35 + rand() * 0.45})`;
    g.lineWidth = 1 + rand() * 1.6;
    // 平鋪：跨邊界的水紋在對邊再畫一次
    for (const dx of [0, -F.size, F.size]) {
      for (const dy of [0, -F.size, F.size]) {
        g.beginPath();
        g.moveTo(x + dx, y + dy);
        g.quadraticCurveTo(x + dx + len / 2, y + dy - 2 - rand() * 3, x + dx + len, y + dy);
        g.stroke();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(F.repeat, F.repeat);
  return tex;
}

function shadowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.55, "rgba(255,255,255,0.6)");
  grd.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}

// 沿外框依弧長重新取樣成 n 點，岩塊各層才能一一對應
function resample(ring, n) {
  const pts = ring.concat([ring[0]]);
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    seg.push(l);
    total += l;
  }
  const out = [];
  let k = 0;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const want = (i / n) * total;
    while (k < seg.length - 1 && acc + seg[k] < want) acc += seg[k++];
    const t = seg[k] > 0 ? (want - acc) / seg[k] : 0;
    out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]);
  }
  return out;
}

const cA = new THREE.Color();
const cB = new THREE.Color();

// 島底：土壤兩圈（暖棕、略內收）→ 岩塊數圈往 anchor 收、加起伏 → 尖端；外加幾根垂下的岩石尖。頂點色區分土與岩。
function underGeometry(ring, anchor, rand) {
  const S = TERRAIN.soil;
  const R = TERRAIN.rock;
  const area = ringArea(ring);
  const req = Math.sqrt(area / Math.PI);
  const depth = Math.min(R.maxDepth, Math.max(R.minDepth, req * R.depthK));
  const pts = resample(ring, Math.round(Math.min(180, Math.max(24, perimeter(ring) / R.resample))));
  const n = pts.length;
  const y0 = TERRAIN.top - TERRAIN.slab + 0.02;
  const ph = [rand() * 6.28, rand() * 6.28, rand() * 6.28];
  const f = [2 + Math.floor(rand() * 3), 5 + Math.floor(rand() * 4), 11 + Math.floor(rand() * 5)];
  const levels = [
    { s: S.inset, y: y0, col: S.color, j: 0 },
    { s: S.inset * 0.985, y: y0 - S.depth, col: S.dark, j: 0 },
    { s: S.inset * 0.95, y: y0 - S.depth - 0.02, col: R.color, j: 0.35 },
    { s: 0.74, y: y0 - S.depth - depth * 0.3, col: R.color, j: 1 },
    { s: 0.5, y: y0 - S.depth - depth * 0.6, col: R.dark, j: 1.2 },
    { s: 0.24, y: y0 - S.depth - depth * 0.86, col: R.dark, j: 1.4 },
  ];
  const ring3 = levels.map((L, li) =>
    pts.map(([x, z], i) => {
      const a = (i / n) * Math.PI * 2;
      const wob = L.j * (0.1 * Math.sin(a * f[0] + ph[0] + li) + 0.06 * Math.sin(a * f[1] + ph[1]) + 0.035 * Math.sin(a * f[2] + ph[2]) + (rand() - 0.5) * 0.05);
      const s = L.s * (1 + wob);
      const dy = L.j ? (rand() - 0.5) * 0.12 * depth * L.j * 0.5 : 0;
      return [anchor[0] + (x - anchor[0]) * s, L.y + dy, anchor[1] + (z - anchor[1]) * s];
    })
  );
  const tip = [anchor[0], y0 - S.depth - depth, anchor[1]];
  const pos = [];
  const col = [];
  const push = (p, c) => {
    pos.push(p[0], p[1], p[2]);
    col.push(c.r, c.g, c.b);
  };
  for (let l = 0; l < levels.length - 1; l++) {
    cA.set(levels[l].col);
    cB.set(levels[l + 1].col);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = ring3[l][i];
      const b = ring3[l][j];
      const c = ring3[l + 1][i];
      const d = ring3[l + 1][j];
      push(a, cA), push(c, cB), push(b, cA);
      push(b, cA), push(c, cB), push(d, cB);
    }
  }
  const last = ring3[levels.length - 1];
  cA.set(R.dark);
  for (let i = 0; i < n; i++) push(last[i], cA), push(tip, cA), push(last[(i + 1) % n], cA);
  let g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  // 外框方向不固定：依法線與「離開 anchor 的方向」判斷是否整體翻面
  const nrm = g.getAttribute("normal");
  const p = g.getAttribute("position");
  let outward = 0;
  for (let i = 0; i < Math.min(p.count, n * 6); i++) outward += nrm.getX(i) * (p.getX(i) - anchor[0]) + nrm.getZ(i) * (p.getZ(i) - anchor[1]);
  if (outward < 0) {
    const arr = p.array;
    const ca = g.getAttribute("color").array;
    for (let i = 0; i < p.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        [arr[(i + 1) * 3 + k], arr[(i + 2) * 3 + k]] = [arr[(i + 2) * 3 + k], arr[(i + 1) * 3 + k]];
        [ca[(i + 1) * 3 + k], ca[(i + 2) * 3 + k]] = [ca[(i + 2) * 3 + k], ca[(i + 1) * 3 + k]];
      }
    }
    g.computeVertexNormals();
  }

  // 垂下的岩石尖：從中層岩面往下的小圓錐
  const geos = [g];
  const count = R.spikes[0] + Math.floor(rand() * (R.spikes[1] - R.spikes[0] + 1));
  cA.set(R.dark);
  for (let k = 0; k < count; k++) {
    const src = ring3[4][Math.floor(rand() * n)];
    const t = 0.35 + rand() * 0.5;
    const x = anchor[0] + (src[0] - anchor[0]) * t;
    const z = anchor[1] + (src[2] - anchor[1]) * t;
    const len = depth * (0.22 + rand() * 0.25);
    const r = Math.min(req * 0.18, 0.5 + rand() * req * 0.08);
    const cone = new THREE.ConeGeometry(r, len, 7, 1).toNonIndexed();
    cone.deleteAttribute("uv");
    cone.rotateX(Math.PI);
    cone.translate(x, src[1] - len / 2 + depth * 0.15, z);
    const cc = new Float32Array(cone.getAttribute("position").count * 3);
    for (let i = 0; i < cc.length; i += 3) cc.set([cA.r, cA.g, cA.b], i);
    cone.setAttribute("color", new THREE.BufferAttribute(cc, 3));
    geos.push(cone);
  }
  return mergeGeometries(geos, false);
}

function perimeter(ring) {
  let l = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    l += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return l;
}

// 外環的面積重心（多邊形面積加權）；退化（面積 0）時取頂點平均
function ringCentroid(ring) {
  let a = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f;
    cx += (ring[j][0] + ring[i][0]) * f;
    cz += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [cx / (3 * a), cz / (3 * a)];
}

// 點到外環的最短距離
function distToRing(ring, x, z) {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[j];
    const dx = ring[i][0] - ax;
    const dz = ring[i][1] - az;
    const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9)));
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
}

// 區域島陸橋地帶（不屬於任何區）的顏色代號；頂面材質另用 TERRAIN.neutral
const NEUTRAL = -1;
// 面積趨近 0 的碎片（3 點的退化三角形）不做厚片
const SLIVER = 1e-3;

function darker(hex, k) {
  return new THREE.Color(hex).multiplyScalar(k);
}

// avoid：不可被小丘蓋住的點（內容項目等）[{ isl, x, z, r }]，山區小丘依此避開
export function buildTerrain(scene, data, avoid = []) {
  const group = new THREE.Group();
  group.name = "terrain";
  scene.add(group);
  const rand = mulberry32(SEED);
  const T = TERRAIN;
  const grain = grainTexture(rand);
  const sea = SEA.level;

  // 各島的區整理成同一份清單：isl 是 float.js 的浮島編號（同一座島的各區共用）。
  // polys 是頂面厚片（核心區已扣掉河道與湖面），rocks 是岩塊外框（核心區含河道下方，岩塊連成一體）；
  // 區域島（islands[].kind 為 region）的連接兩塊陸地的陸橋地帶不屬於任何區，用中性底色。退出區域島的區（satellites，目前為空）各自一座島
  const satellites = data.satellites ?? [];
  const solid = (polys) => polys.filter((rings) => ringArea(rings[0]) > SLIVER);
  const islands = [
    ...data.districts.map((d) => ({ isl: d.isl, color: d.color, polys: solid(d.polys), rocks: d.rock, anchors: d.anchors })),
    ...data.islands
      .filter((g) => g.neutral?.length)
      .map((g) => {
        const polys = solid(g.neutral);
        return { isl: g.isl, color: NEUTRAL, polys, rocks: polys.map((p) => p[0]), anchors: polys.map((p) => ringCentroid(p[0])) };
      }),
    ...satellites.map((s) => ({ isl: s.isl, color: s.color, polys: [s.rings], rocks: [s.rings[0]], anchors: [s.center] })),
  ];

  // ── 海面上的投影：即時陰影（ShadowMaterial）加每塊島的柔和圓形假影子 ──
  const catcher = new THREE.Mesh(new THREE.CircleGeometry(SEA.radius * 0.6, 64).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ color: 0x1d4a5a, opacity: SEA.shadowOpacity, depthWrite: false }));
  catcher.position.set(data.core.center[0], sea + 0.06, data.core.center[1]);
  catcher.receiveShadow = true;
  catcher.renderOrder = 4;
  group.add(catcher);
  const blobs = [];
  for (const isl of islands) {
    for (const ring of isl.rocks) {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [x, z] of ring) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
      blobs.push([(x0 + x1) / 2, (z0 + z1) / 2, (x1 - x0) * T.shadow.scale, (z1 - z0) * T.shadow.scale]);
    }
  }
  const blobMesh = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: shadowTexture(), color: T.shadow.color, transparent: true, opacity: T.shadow.opacity, depthWrite: false }),
    blobs.length
  );
  const m4 = new THREE.Matrix4();
  blobs.forEach(([x, z, w, d], i) => blobMesh.setMatrixAt(i, m4.makeScale(w, 1, d).setPosition(x, sea + 0.04, z)));
  blobMesh.renderOrder = 3;
  blobMesh.name = "island-shadows";
  group.add(blobMesh);

  // ── 頂面厚片：島色為行政區粉彩色，側面深一階；同色合併成一個 mesh ──
  const glowMats = [];
  // 材質：六種區色之後多一組陸橋用的中性色
  const fills = [...T.palette, T.neutral];
  const slot = (ci) => (ci === NEUTRAL ? T.palette.length : ci % T.palette.length);
  const topMats = fills.map((c) => {
    const m = applyFloat(new THREE.MeshStandardMaterial({ color: c, map: grain, roughness: 0.95, emissive: c, emissiveIntensity: 0 }));
    glowMats.push(m);
    return m;
  });
  const sideMats = fills.map((c) => applyFloat(new THREE.MeshStandardMaterial({ color: darker(c, T.sideDarken).lerp(new THREE.Color(T.landSide), 0.45), roughness: 0.92 })));
  const byColor = new Map();
  const unders = [];
  for (const isl of islands) {
    if (!byColor.has(isl.color)) byColor.set(isl.color, []);
    // 同一座島的各區頂面厚片相接、同步浮動，相接處的倒角形成淺凹槽，再加拼縫線；河道與湖面是厚片上的缺口，倒角就是圓角河岸
    for (const rings of isl.polys) byColor.get(isl.color).push(floatIsland(slabGeometry(ringsToShape(rings), T.top, T.top - T.slab, T.bevel), isl.isl));
    // 岩塊依各區做（整座島的外框做一塊時，凹形外框往錨點收的岩壁會從凹口露出來）
    isl.rocks.forEach((ring, k) => unders.push(floatIsland(underGeometry(ring, isl.anchors[k] ?? isl.anchors[0], rand), isl.isl)));
  }
  for (const [ci, geos] of byColor) {
    const i = slot(ci);
    const mesh = new THREE.Mesh(mergeGeometries(geos, true), [topMats[i], sideMats[i]]);
    // mergeGeometries(useGroups) 會把每塊各成一組，改回「頂底面 / 側面」兩組材質
    mesh.geometry.clearGroups();
    let start = 0;
    for (const g of geos) {
      for (const grp of g.groups) mesh.geometry.addGroup(start + grp.start, grp.count, grp.materialIndex);
      start += g.index ? g.index.count : g.getAttribute("position").count;
    }
    mesh.name = "islands-" + i;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.customDepthMaterial = floatDepth();
    group.add(mesh);
  }

  // ── 拼縫線：同一座島相鄰兩區的區界，比底色深一階的細線，遠景隨距離略加寬；夜裡略提高不透明度 ──
  let seamMat = null;
  if (data.seams.length) {
    seamMat = applyFloat(applyWidthScale(new THREE.MeshBasicMaterial({ color: T.seam.color, transparent: true, opacity: T.seam.opacity, depthWrite: false })));
    const seam = new THREE.Mesh(ribbonGeometry(data.seams.map((s) => s.coords), T.seam.halfWidth, T.top + 0.012, { isl: data.seams.map((s) => s.isl) }), seamMat);
    seam.renderOrder = 1;
    seam.name = "district-seams";
    group.add(seam);
  }

  // ── 島底：土壤層加岩塊，全部島合成一個 mesh（頂點色） ──
  const under = new THREE.Mesh(mergeGeometries(unders, false), applyFloat(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true })));
  under.castShadow = true;
  under.customDepthMaterial = floatDepth();
  under.name = "island-undersides";
  group.add(under);

  // ── 島面上的河道與湖面：頂面厚片的缺口裡放一塊比頂面低 T.top − W.top 的水（凹下的河槽），水面有緩慢漂移的波紋，邊緣一圈泡沫 ──
  const W = T.water;
  let flow = null;
  if (data.water.length) {
    const waterGeos = data.water.map((w) => {
      const g = new THREE.ExtrudeGeometry(ringsToShape(w.rings), { depth: W.top - (T.top - T.slab), bevelEnabled: false, curveSegments: 1 });
      g.rotateX(-Math.PI / 2);
      g.translate(0, T.top - T.slab, 0);
      return floatIsland(g, w.isl);
    });
    flow = flowTexture(mulberry32(SEED + 9));
    const water = new THREE.Mesh(mergeGeometries(waterGeos, false), applyFloat(new THREE.MeshStandardMaterial({ color: W.color, map: flow, roughness: 0.35, metalness: 0 })));
    water.receiveShadow = true;
    water.name = "inland-water";
    group.add(water);
    const foamRings = data.water.flatMap((w) => w.rings);
    const foamIsl = data.water.flatMap((w) => w.rings.map(() => w.isl));
    const foamMat = applyFloat(applyWidthScale(new THREE.MeshBasicMaterial({ color: W.foam, transparent: true, opacity: 0.85, depthWrite: false })));
    const foam = new THREE.Mesh(ribbonGeometry(foamRings, W.foamHalfWidth, W.foamY, { closed: true, isl: foamIsl }), foamMat);
    foam.renderOrder = 1;
    group.add(foam);
  }

  // ── 山區的綠色小丘：山區的區（區域島的 mountain 區，以及退出區域島的山區獨立小島）頂面上放幾座綠色圓丘 ──
  const H = T.hills;
  const hillGeo = new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
  const hillGeos = H.colors.map(() => []);
  // 小丘的位置與大小也交給動物：走上小丘時腳底跟著丘面高度
  const hills = [];
  // 山區的區：radius 是小丘大小的基準（外圍小島為島心到外框最遠點；區域島的區取等效半徑的 1.8 倍，夾在 14 至 24，與外圍小島同級），
  // k 是小丘數量倍率（區的面積相對 300 平方單位，夾在 0.7 至 3）
  const hillSites = [];
  for (const s of satellites) if (s.mountain) hillSites.push({ isl: s.isl, rings: [s.rings[0]], radius: s.radius, k: 1 });
  for (const d of data.districts) {
    if (!d.mountain) continue;
    const rings = d.polys.map((p) => p[0]).filter((r) => ringArea(r) > 1);
    const area = rings.reduce((n, r) => n + ringArea(r), 0);
    hillSites.push({ isl: d.isl, rings, radius: Math.min(24, Math.max(14, 1.8 * Math.sqrt(area / Math.PI))), k: Math.min(3, Math.max(0.7, area / 300)) });
  }
  for (const s of hillSites) {
    const boxes = s.rings.map((ring) => {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (const [x, z] of ring) {
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        z0 = Math.min(z0, z);
        z1 = Math.max(z1, z);
      }
      return [x0, z0, x1, z1, ringArea(ring)];
    });
    const total = boxes.reduce((n, b) => n + b[4], 0);
    // 小丘圓盤（半徑 r 的圓，面積 πr²）加總不超過該區面積的 H.maxCover，山區仍有丘形但不會滿到看不見地面與店家
    let covered = 0;
    const count = Math.round((H.min + Math.floor(rand() * (H.max - H.min + 1))) * s.k);
    const near = avoid.filter((a) => a.isl === s.isl);
    const placed = [];
    for (let tries = 0; placed.length < count && tries < 200 * Math.ceil(s.k); tries++) {
      // 依各塊面積抽一塊，在外接框內取點；小丘要在外框內、離外框至少 0.65 倍半徑（不探出岸外太多），也不蓋住內容項目
      let pick = rand() * total;
      let bi = 0;
      while (bi < boxes.length - 1 && pick > boxes[bi][4]) pick -= boxes[bi++][4];
      const [x0, z0, x1, z1] = boxes[bi];
      const p = [x0 + rand() * (x1 - x0), z0 + rand() * (z1 - z0)];
      const r = s.radius * (H.radius[0] + rand() * (H.radius[1] - H.radius[0]));
      if (!pointInRing(p, s.rings[bi]) || distToRing(s.rings[bi], p[0], p[1]) < r * 0.65) continue;
      if (placed.some((q) => Math.hypot(q.p[0] - p[0], q.p[1] - p[1]) < (q.r + r) * 0.75)) continue;
      if (near.some((a) => Math.hypot(a.x - p[0], a.z - p[1]) < a.r + r)) continue;
      if (covered + Math.PI * r * r > total * H.maxCover) continue;
      covered += Math.PI * r * r;
      placed.push({ p, r });
    }
    for (const { p, r } of placed) {
      const hy = r * (0.7 + rand() * 0.35);
      hills.push({ isl: s.isl, x: p[0], z: p[1], r, hy, y: T.top - 0.04 });
      const g = hillGeo.clone().scale(r, hy, r).translate(p[0], T.top - 0.04, p[1]);
      hillGeos[Math.floor(rand() * H.colors.length)].push(floatIsland(g, s.isl));
    }
  }
  hillGeos.forEach((geos, i) => {
    if (!geos.length) return;
    const hill = new THREE.Mesh(mergeGeometries(geos, false), applyFloat(new THREE.MeshStandardMaterial({ color: H.colors[i], roughness: 0.9 })));
    hill.castShadow = hill.receiveShadow = true;
    hill.customDepthMaterial = floatDepth();
    group.add(hill);
  });

  return {
    group,
    satellites: satellites.map((s) => ({ ...s, top: T.top })),
    hills,
    // 夜裡讓粉彩頂面保留一點自身顏色，不被冷色天光壓成灰濁；拼縫線在夜裡改用夜間的顏色與不透明度，才看得出來
    setNight(night) {
      for (const m of glowMats) m.emissiveIntensity = night * T.nightTint;
      if (seamMat) {
        seamMat.color.setHex(T.seam.color).lerp(new THREE.Color(T.seam.nightColor), night);
        seamMat.opacity = T.seam.opacity + (T.seam.nightOpacity - T.seam.opacity) * night;
      }
    },
    // 河道水紋緩慢漂移（t：秒）
    tick(t) {
      if (flow) flow.offset.set((t * W.flow.speed[0]) % 1, (t * W.flow.speed[1]) % 1);
    },
  };
}
