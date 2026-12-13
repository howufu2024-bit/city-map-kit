// 景點系統：類別模型與精選地標（實例化零件庫）、三層 LOD（遠層：地標加行政區計數；中、近層：類別模型與立牌）、
// 滑鼠停留高亮與名稱、點選飛行與介紹卡、網址參數 ?poi= 與 ?stress=。
// 放置規則（docs/PLACEMENT-SPEC.md）：每筆依 poi-scene.json 的 scale 縮放模型；pin 的只畫圖釘；
// group 的多家店在顯示上合成一點：收合時只畫一支圖釘加數字標記，拉近（近層）或點擊標記才依真實方向圍成一圈展開。
// 群組只在顯示上合併，每家店仍是獨立的景點（點選、介紹卡、搜尋、篩選都照常）。
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { POI, SEED, TERRAIN, MEAL, NAV } from "./config.js";
import { CITY } from "./city.js";
import { createKit } from "./engine/kit.js";
import { buildModel, buildSign, buildPin } from "./poi-models.js";
import { tr, poiName } from "./i18n.js";
import { toast } from "./store.js";
import { buildLandmark, landmarkExtras } from "./landmarks.js";
import { mulberry32, pointInRing } from "./engine/geo.js";
import { applyFloat, floatDepth, floatIsland, floatInstances } from "./engine/float.js";

// 壓力測試：以固定種子在核心島面上隨機撒點，類別依真實資料的分布抽樣
function stressItems(n, scene0, real) {
  const rand = mulberry32(SEED ^ n);
  const [x0, z0, x1, z1] = scene0.core.bounds;
  const pool = real.filter((p) => !p.featured);
  const out = [];
  let guard = 0;
  while (out.length < n && guard++ < n * 400) {
    const x = x0 + rand() * (x1 - x0);
    const z = z0 + rand() * (z1 - z0);
    const isl = scene0.districts.find((d) => d.polys.some((rings) => pointInRing([x, z], rings[0]) && !rings.slice(1).some((h) => pointInRing([x, z], h))));
    if (!isl) continue;
    const src = pool[Math.floor(rand() * pool.length)];
    out.push({ id: `stress-${out.length + 1}`, name: `壓力測試 ${out.length + 1}`, kind: src.kind, category: src.category, model: src.model, featured: false, district: isl.name, isl: isl.isl, wx: x, wz: z, fake: true });
  }
  return out;
}

export function buildPoi({ scene, data, scene0, float, labels, camera, canvas, card, mobile, onFly, onPickOther, markDirty, stress = 0 }) {
  const real = data.pois;
  // features.landmarks 為 false 的城市：景點一律用類別模型（featured 與 landmark_key 清掉，其他模組讀同一份資料也不顯示地標）
  if (!CITY.features?.landmarks) for (const p of real) { p.featured = false; delete p.landmark_key; }
  const items = real.concat(stress > 0 ? stressItems(Math.min(stress, POI.stressMax), scene0, real) : []);
  const top = TERRAIN.top;
  const rand = mulberry32(SEED + 2);

  const mats = {
    // 底色略大於 1：粉彩零件在 ACES 色調映射下才不會被壓成灰
    solid: applyFloat(new THREE.MeshStandardMaterial({ color: new THREE.Color().setScalar(POI.brightness), roughness: POI.roughness })),
    glow: applyFloat(new THREE.MeshStandardMaterial({ roughness: 0.45, emissive: POI.glow.color, emissiveIntensity: 0 })),
    depth: floatDepth(),
  };
  const gkit = createKit();
  const lkit = createKit();
  const extras = [];
  items.forEach((p, i) => {
    p.index = i;
    if (p.featured) {
      const k = p.footprint / POI.landmarkDesign;
      lkit.setOwner(i, p.isl);
      p.h = buildLandmark(p.landmark_key, lkit.at(p.wx, top, p.wz, p.rot ?? 0, k), { egg: true }) * k;
      const ex = landmarkExtras(p.landmark_key, { x: p.wx, y: top, z: p.wz, k, rot: p.rot ?? 0, isl: p.isl });
      if (ex) extras.push(ex);
      p.size = p.footprint;
    } else if (p.pin) {
      // 放不下模型的店家只剩圖釘
      const size = POI.pin.size;
      gkit.setOwner(i, p.isl);
      const b = gkit.at(p.wx, top, p.wz, 0, size);
      p.h = buildPin(b, p.kind) * size;
      p.signX = p.wx;
      p.signZ = p.wz;
      p.size = size;
      p.pick = POI.pin.pick;
    } else {
      // 擁擠處的一般景點依 poi-scene.json 的 scale 等比縮小
      const size = (POI.modelSizeBy[p.model] ?? POI.modelSize) * (p.scale ?? 1);
      gkit.setOwner(i, p.isl);
      const b = gkit.at(p.wx, top, p.wz, (rand() - 0.5) * 0.7, size);
      const modelTop = buildModel(p.model, b, rand);
      gkit.setTag("sign");
      p.h = buildSign(b, p.kind, modelTop) * size;
      gkit.setTag("");
      // 立牌位置（buildSign 的立柱在區域座標 (0.4, -0.36)）：用餐時段光點放在立牌正上方
      [p.signX, p.signZ] = b.world(0.4, -0.36);
      p.size = size;
      p.pick = size * 0.9;
    }
    p.cx = p.wx;
    p.cz = p.wz;
    if (p.featured) p.pick = p.size * 0.9;
  });
  const general = new THREE.Group();
  general.name = "poi-general";
  const landmarks = new THREE.Group();
  landmarks.name = "poi-landmarks";
  scene.add(general, landmarks);
  const gk = gkit.build(general, mats);
  const lk = lkit.build(landmarks, mats);
  for (const ex of extras) landmarks.add(...ex.meshes);

  // 點選用的隱形方塊（每個景點一個實例），不加進場景，只拿來 raycast
  const proxy = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshBasicMaterial(), items.length);
  const m4 = new THREE.Matrix4();
  items.forEach((p, i) => proxy.setMatrixAt(i, m4.makeScale(p.pick, p.h, p.pick).setPosition(p.wx, top + float.lift(p.isl), p.wz)));
  proxy.computeBoundingSphere();

  // 名牌：地標在中、近距離顯示；一般景點平常只有立牌，滑鼠停留且距離小於 POI.lod.names 時才顯示名稱（壓力測試的假點不加名牌）
  for (const p of real) {
    if (p.featured) p.label = labels.add({ kind: "landmark", text: poiName(p), isl: p.isl, pos: new THREE.Vector3(p.wx, top + p.h + 0.3, p.wz), maxDist: POI.lod.far });
    else {
      p.label = labels.add({ kind: "poi", cls: p.kind, text: poiName(p), isl: p.isl, pos: new THREE.Vector3(p.wx, top + p.h + 0.12, p.wz), maxDist: POI.lod.names });
      p.label.hidden = true;
    }
  }

  // ── 選取標示：地面粉色圓環（名稱與介紹由介紹卡顯示） ──
  const ringGeo = floatIsland(new THREE.RingGeometry(0.62, 0.8, 48).rotateX(-Math.PI / 2), 0);
  const ring = new THREE.Mesh(ringGeo, applyFloat(new THREE.MeshBasicMaterial({ color: POI.ring.color, transparent: true, opacity: POI.ring.opacity, depthWrite: false })));
  ring.visible = false;
  ring.renderOrder = 30;
  scene.add(ring);

  // ── 用餐時段光點：每個真實景點一個實例（不亮時縮放成 0），立牌上方（地標在模型頂上方）緩慢上下跳動 ──
  const D = MEAL.dot;
  const dotMat = applyFloat(new THREE.MeshStandardMaterial({ color: D.color, emissive: D.emissive, emissiveIntensity: D.intensity, roughness: 0.4 }));
  const dots = floatInstances(new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10), dotMat, real.length), real.map((p) => p.isl));
  dots.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  dots.frustumCulled = false;
  dots.name = "poi-meal-dots";
  const dotRand = mulberry32(SEED + 3);
  for (const p of real) {
    p.dotPhase = dotRand() * Math.PI * 2;
    p.dotX = p.dotX0 = p.featured ? p.wx : p.signX;
    p.dotZ = p.dotZ0 = p.featured ? p.wz : p.signZ;
    p.dotY = top + p.h + (p.featured ? D.lift * 2 : D.lift);
  }
  scene.add(dots);
  // 狀態：dim（不符合篩選）、lit（符合目前用餐時段）
  const dim = new Uint8Array(items.length);
  const lit = new Uint8Array(items.length);
  let dotScale = 1;
  let dotTime = 0;
  const dm = new THREE.Matrix4();
  function layoutDots() {
    let n = 0;
    real.forEach((p, i) => {
      const on = litOf(i) && !dimOf(i) && !p.gone && (p.featured || layer !== "far");
      if (!on) dm.makeScale(0, 0, 0);
      else {
        const r = D.radius * dotScale * (p.featured ? 1.6 : Math.max(0.8, p.size));
        dm.makeScale(r, r, r).setPosition(p.dotX, p.dotY + r + D.bob * dotScale * Math.sin((dotTime / D.period) * Math.PI * 2 + p.dotPhase), p.dotZ);
        n++;
      }
      dots.setMatrixAt(i, dm);
    });
    dots.instanceMatrix.needsUpdate = true;
    dots.visible = n > 0;
  }

  // ── 群組：座標相同或極近、放不下的店家合成一點（poi-scene.json 的 groups，成員 id 依序，領頭為第一家）──
  const groups = [];
  const groupOf = new Int32Array(items.length).fill(-1);
  const idxById = new Map(items.map((p, i) => [p.id, i]));
  const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
  // 展開時依真實方向排成一圈：角度取成員真實座標相對於群組真實重心的方向，彼此至少相隔 groupArc 弧長；
  // 座標相同（方向不明）的成員依 id 順序均分
  function arrange(idx) {
    const n = idx.length;
    const R = Math.max(POI.pin.groupR, (n * POI.pin.groupArc) / (Math.PI * 2));
    const gap = (POI.pin.groupArc / R) * 0.999;
    const cx = idx.reduce((s, i) => s + items[i].rx, 0) / n;
    const cz = idx.reduce((s, i) => s + items[i].rz, 0) / n;
    const ang = idx.map((i) => {
      const dx = items[i].rx - cx;
      const dz = items[i].rz - cz;
      return Math.hypot(dx, dz) > 0.03 ? Math.atan2(dz, dx) : null;
    });
    const order = idx.map((_, k) => k).sort((a, b) => (ang[a] ?? 9) - (ang[b] ?? 9) || a - b);
    const out = new Array(n);
    let ok = ang.every((a) => a !== null);
    if (ok) {
      const a = order.map((k) => ang[k]);
      for (let k = 1; k < n; k++) a[k] = Math.max(a[k], a[k - 1] + gap);
      ok = a[n - 1] - a[0] <= Math.PI * 2 - gap;
      if (ok) order.forEach((k, j) => (out[k] = a[j]));
    }
    if (!ok) {
      const start = ang.find((a) => a !== null) ?? -Math.PI / 2;
      order.forEach((k, j) => (out[k] = start + (j / n) * Math.PI * 2));
    }
    return out.map((a) => [Math.cos(a) * R, Math.sin(a) * R]);
  }
  for (const g of data.groups ?? []) {
    const idx = g.members.map((id) => idxById.get(id)).filter((i) => i !== undefined);
    if (idx.length < 2) continue;
    const gi = groups.length;
    idx.forEach((i) => (groupOf[i] = gi));
    const lead = items[idx[0]];
    const el = document.createElement("button");
    el.type = "button";
    el.className = "gp-badge";
    el.textContent = String(idx.length);
    el.setAttribute("aria-label", tr(`這裡有 ${idx.length} 家店，點一下展開`, `${idx.length} places here, click to expand`));
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      expand(gi);
      // 遠景的標記：展開後拉近到群組，否則展開的店家在遠層看不到
      if (layer === "far") flyToGroup(groups[gi]);
    });
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    const obj = new CSS2DObject(el);
    obj.position.set(lead.wx, top + lead.h + 0.3, lead.wz);
    obj.visible = false;
    scene.add(obj);
    groups.push({ id: g.id, idx, x: lead.wx, z: lead.wz, isl: lead.isl, obj, el, manual: false, open: false, offsets: arrange(idx) });
  }
  function flyToGroup(g) {
    const lead = items[g.idx[0]];
    const target = new THREE.Vector3(g.x, top + float.lift(g.isl), g.z);
    const off = new THREE.Vector3(...POI.flyOffset);
    if (mobile) target.add(new THREE.Vector3(off.x, 0, off.z).normalize().multiplyScalar(off.length() * POI.mobileShift));
    onFly(target, target.clone().add(off), lead.district);
  }
  const isCollapsed = (i) => groupOf[i] >= 0 && !groups[groupOf[i]].open;
  const isLead = (i) => groupOf[i] >= 0 && groups[groupOf[i]].idx[0] === i;
  // 收合的群組領頭代表整組：任一家符合時段才亮、全部不符合篩選才淡
  function litOf(i) {
    return isCollapsed(i) && isLead(i) ? groups[groupOf[i]].idx.some((k) => lit[k]) : lit[i];
  }
  function dimOf(i) {
    return isCollapsed(i) && isLead(i) ? groups[groupOf[i]].idx.every((k) => dim[k]) : dim[i];
  }
  // 把景點 i 移到 (x, z)（gone 為 true 時整組縮成 0）：模型零件、點選方塊、名牌、光點一起動
  function moveTo(i, x, z, gone) {
    const p = items[i];
    if (p.cx === x && p.cz === z && !!p.gone === gone) return;
    gk.shift(i, x - p.wx, z - p.wz, gone);
    p.cx = x;
    p.cz = z;
    p.gone = gone;
    proxy.setMatrixAt(i, gone ? ZERO : m4.makeScale(p.pick, p.h, p.pick).setPosition(x, top + float.lift(p.isl), z));
    proxy.instanceMatrix.needsUpdate = true;
    proxy.computeBoundingSphere();
    if (p.label) {
      p.label.pos.x = x;
      p.label.pos.z = z;
      p.label.obj.position.x = x;
      p.label.obj.position.z = z;
    }
    p.dotX = p.dotX0 + (x - p.wx);
    p.dotZ = p.dotZ0 + (z - p.wz);
  }
  function applyGroup(gi) {
    const g = groups[gi];
    g.open = g.manual || layer === "near" || (selected >= 0 && groupOf[selected] === gi);
    g.idx.forEach((i, k) => {
      if (g.open) moveTo(i, g.x + g.offsets[k][0], g.z + g.offsets[k][1], false);
      else moveTo(i, g.x, g.z, k > 0);
      showName(i);
      paint(i);
    });
    // 遠層也顯示數字標記（放得下與否由 labels.layout 決定，放不下的加 far-off）
    g.obj.visible = !g.open;
    g.el.hidden = !g.obj.visible;
    paintBadge(gi);
    if (selected >= 0 && groupOf[selected] === gi) placeRing();
  }
  function paintBadge(gi) {
    const g = groups[gi];
    const allDim = g.idx.every((k) => dim[k]);
    g.el.classList.toggle("dim", allDim);
    g.el.classList.toggle("lit", !allDim && g.idx.some((k) => lit[k]));
  }
  // 畫面上互相疊住的標記往上錯開（每個標記都要點得到）
  const bv = new THREE.Vector3();
  function spreadBadges() {
    const w = canvas.clientWidth;
    const pts = [];
    for (const g of groups) {
      if (!g.obj.visible) continue;
      bv.copy(g.obj.position).project(camera);
      pts.push({ g, x: (bv.x * 0.5 + 0.5) * w, y: (-bv.y * 0.5 + 0.5) * canvas.clientHeight });
    }
    pts.sort((a, b) => a.y - b.y || a.x - b.x);
    const done = [];
    // 遠景不錯開（放不下的標記由 labels.layout 隱藏）
    const spots = layer === "far" ? [[0, 0]] : [[0, 0], [30, 0], [-30, 0], [0, -26], [30, -26], [-30, -26], [60, 0], [-60, 0]];
    for (const p of pts) {
      const k = spots.find(([sx, sy]) => !done.some((q) => Math.abs(q.x - (p.x + sx)) < 28 && Math.abs(q.y - (p.y + sy)) < 24)) ?? spots[0];
      done.push({ x: p.x + k[0], y: p.y + k[1] });
      if (p.g.dx !== k[0] || p.g.dy !== k[1]) {
        p.g.dx = k[0];
        p.g.dy = k[1];
        p.g.el.style.marginLeft = k[0] ? `${k[0]}px` : "";
        p.g.el.style.marginTop = k[1] ? `${k[1]}px` : "";
      }
    }
  }
  function expand(gi) {
    groups[gi].manual = true;
    applyGroup(gi);
    layoutDots();
    markDirty();
  }
  function applyGroups() {
    groups.forEach((_, gi) => applyGroup(gi));
    layoutDots();
    markDirty();
  }

  // ── 分層：遠層只有地標；中、近層加上類別模型與立牌 ──
  const labelRoot = document.getElementById("labels");
  let layer = "";
  function setLayer(l) {
    if (l === layer) return;
    // 拉遠（離開近層）時，點擊展開的群組一併收合，回到數字標記
    if (l === "far" || (layer === "near" && l === "mid")) for (const g of groups) g.manual = false;
    layer = l;
    general.visible = l !== "far";
    if (labelRoot) labelRoot.dataset.lod = l;
    labels.remeasure();
    if (l === "far" && hovered >= 0 && !items[hovered].featured) setHover(-1);
    applyGroups();
  }

  function layerFor(dist) {
    const { far, near, hysteresis: h } = POI.lod;
    if (layer === "near") return dist > near * (1 + h) ? (dist > far * (1 + h) ? "far" : "mid") : "near";
    if (layer === "far") return dist < far * (1 - h) ? (dist < near * (1 - h) ? "near" : "mid") : "far";
    if (layer === "mid") return dist < near * (1 - h) ? "near" : dist > far * (1 + h) ? "far" : "mid";
    return dist < near ? "near" : dist > far ? "far" : "mid";
  }

  // ── 高亮與選取 ──
  let hovered = -1;
  let selected = -1;
  const kitOf = (i) => (items[i].featured ? lk : gk);
  // 顏色依序疊加：不符合篩選往淡奶灰（降飽和）或符合用餐時段往奶油黃，再疊滑鼠停留、選取的粉色
  function paint(i) {
    if (i < 0) return;
    const t = i === selected ? POI.selectMix : i === hovered ? POI.hoverMix : 0;
    const base = dimOf(i) ? [MEAL.dimColor, MEAL.dimMix] : litOf(i) ? [MEAL.litColor, MEAL.litMix] : [0, 0];
    kitOf(i).mix(i, [base, [POI.highlight, t]]);
    markDirty();
  }
  // 名牌：地標平常顯示（不符合篩選時隱藏）；一般景點只在滑鼠停留時顯示；選取中的景點由詳情卡顯示名稱
  function labelHidden(i) {
    const p = items[i];
    if (i === selected || p.gone) return true;
    return p.featured ? !!dim[i] && i !== hovered : i !== hovered;
  }
  function showName(i) {
    const p = items[i];
    if (p && p.label) p.label.hidden = labelHidden(i);
  }
  function setHover(i) {
    if (i === hovered) return;
    const prev = hovered;
    hovered = i;
    if (prev >= 0) showName(prev);
    if (i >= 0) showName(i);
    paint(prev);
    paint(i);
    canvas.style.cursor = i >= 0 ? "pointer" : "";
  }
  function placeRing() {
    const p = items[selected];
    ring.position.set(p.cx, top + 0.03, p.cz);
  }
  function select(i, fly = true) {
    if (i >= 0 && isCollapsed(i)) expand(groupOf[i]);
    const prev = selected;
    selected = i;
    paint(prev);
    if (prev >= 0) showName(prev);
    if (i >= 0) showName(i);
    if (i < 0) {
      ring.visible = false;
      card.hide();
      markDirty();
      return;
    }
    paint(i);
    const p = items[i];
    const a = ringGeo.getAttribute("aFloat");
    for (let k = 0; k < a.count; k++) a.setXY(k, p.isl, p.isl);
    a.needsUpdate = true;
    placeRing();
    ring.scale.setScalar(p.size * (p.featured ? 0.62 : 0.85));
    ring.visible = true;
    card.show(p);
    if (fly) {
      // 地標看向約三分之一高度，高樓才不會被切掉上半
      const target = new THREE.Vector3(p.cx, top + float.lift(p.isl) + (p.featured ? p.h * 0.32 : 0), p.cz);
      const off = new THREE.Vector3(...POI.flyOffset).multiplyScalar(p.featured ? POI.landmarkFlyScale : 1);
      // 手機的介紹卡從底部滑出：target 沿地面往鏡頭方向移一點，景點就落在畫面上半
      if (mobile) target.add(new THREE.Vector3(off.x, 0, off.z).normalize().multiplyScalar(off.length() * POI.mobileShift));
      onFly(target, target.clone().add(off), p.district);
    }
    markDirty();
  }

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function pick(clientX, clientY) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    // 游標射線穿過多個景點的選取盒（相鄰景點、一前一後）時，取離射線最近的盒中心，不取離鏡頭最近的盒：
    // 否則前面那個景點的立牌會擋住後面的景點，指著後面的景點卻選到前面的。只有一個命中時與舊行為相同
    let best = -1;
    let bestD = Infinity;
    for (const hit of raycaster.intersectObject(proxy)) {
      const p = items[hit.instanceId];
      if (!(p.featured || layer !== "far")) continue;
      proxy.getMatrixAt(hit.instanceId, pickM);
      pickC.setFromMatrixPosition(pickM);
      pickC.y += p.h / 2;
      const d = raycaster.ray.distanceToPoint(pickC);
      if (d < bestD) {
        best = hit.instanceId;
        bestD = d;
      }
    }
    return best;
  }
  const pickM = new THREE.Matrix4();
  const pickC = new THREE.Vector3();
  const localRay = new THREE.Ray();
  const BOX_C = new THREE.Vector3(0, 0.5, 0);

  const canHover = matchMedia("(hover: hover) and (pointer: fine)").matches;
  let hoverAt = null;
  let down = null;
  canvas.addEventListener("pointermove", (e) => {
    if (canHover && e.pointerType === "mouse") hoverAt = [e.clientX, e.clientY];
  });
  canvas.addEventListener("pointerleave", () => {
    hoverAt = null;
    setHover(-1);
  });
  canvas.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
  canvas.addEventListener("pointerup", (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
    down = null;
    // 觸控與 nav 的拖曳門檻對齊：未進入拖曳的移動都算點擊，避免「不開卡也不平移」的死區
    if (moved > (e.pointerType === "mouse" ? POI.pickMovePx : NAV.dragPxTouch)) return;
    // 島主、列車、車站優先（由 main.js 處理），沒點到才選景點
    if (onPickOther && onPickOther(e.clientX, e.clientY)) return;
    const k = pick(e.clientX, e.clientY);
    if (k >= 0 && k === eggIdx) eggTap();
    // 收合的群組：點到就展開（再點個別店家才開介紹卡）
    if (k >= 0 && isCollapsed(k)) expand(groupOf[k]);
    else select(k);
  });
  // 名牌點擊區延伸部分的點擊（main.js labelTap）：與 canvas 點選相同的順序判斷島主、列車、車站、景點，有點到就處理並回傳 true；
  // 沒點到回傳 false（不關對話泡泡、不取消選取，交回名牌自己的動作）
  function tapThrough(x, y) {
    if (onPickOther && onPickOther(x, y, true)) return true;
    const k = pick(x, y);
    if (k < 0) return false;
    if (k === eggIdx) eggTap();
    if (isCollapsed(k)) expand(groupOf[k]);
    else select(k);
    return true;
  }

  const byId = new Map(items.map((p) => [p.id, p.index]));

  // 彩蛋：佛光山大佛坐上宇宙戰艦。連點大佛 3 下（1.8 秒內）或網址 ?egg=1 開啟，再連點 3 下恢復
  const eggIdx = items.findIndex((p) => p.landmark_key === "fo-guang-shan-buddha-museum");
  let egg = false;
  let eggTaps = [];
  function setEgg(on, say = true) {
    egg = on;
    lk.show(eggIdx, "buddha", !on);
    lk.show(eggIdx, "buddhaEgg", on);
    lk.show(eggIdx, "egg", on);
    if (say) toast(on ? tr("彩蛋：大佛搭上宇宙戰艦出航了！再連點 3 下回到地面", "Easter egg: the Great Buddha sets sail on a space battleship! Triple-tap again to land.") : tr("宇宙戰艦降落，大佛回到原位", "The battleship has landed. The Buddha is back home."));
    markDirty();
  }
  function eggTap() {
    const now = performance.now();
    eggTaps = eggTaps.filter((t) => now - t < 1800).concat(now);
    if (eggTaps.length >= 3) {
      eggTaps = [];
      setEgg(!egg);
    }
  }
  if (eggIdx >= 0) setEgg(new URLSearchParams(location.search).get("egg") === "1", false);

  return {
    items: real,
    tapThrough,
    // 游標下景點選取盒被射線穿過的深淺：射線換到盒子自身的單位座標（各邊長 1）後到盒中心的距離，0 為正中心、0.5 約為貼邊；
    // 沒點到景點回傳 Infinity。main 用來和車站比較（transit-core.js 的 yieldsToPoi）
    pickDepth(x, y) {
      const k = pick(x, y);
      if (k < 0) return Infinity;
      proxy.getMatrixAt(k, pickM);
      localRay.copy(raycaster.ray).applyMatrix4(pickM.invert());
      localRay.direction.normalize();
      return localRay.distanceToPoint(BOX_C);
    },
    get layer() {
      return layer;
    },
    get selected() {
      return selected >= 0 ? items[selected] : null;
    },
    // 每個 animation frame 呼叫：處理滑鼠停留（一幀最多 raycast 一次）
    tick() {
      if (!hoverAt) return;
      const [x, y] = hoverAt;
      hoverAt = null;
      const k = pick(x, y);
      setHover(k >= 0 && isCollapsed(k) ? -1 : k);
      if (k >= 0 && isCollapsed(k)) canvas.style.cursor = "pointer";
    },
    // 每次 render 前呼叫：決定 LOD 層級；光點依鏡頭距離放大（變化超過 5% 才重排）
    update(dist) {
      setLayer(layerFor(dist));
      for (const g of groups) g.obj.position.y = top + items[g.idx[0]].h + 0.3 + float.Y[g.isl];
      spreadBadges();
      const s = Math.min(D.scaleMax, Math.max(1, dist / D.scaleDist));
      if (Math.abs(s - dotScale) > dotScale * 0.05) {
        dotScale = s;
        layoutDots();
      }
    },
    // 光點上下跳動：由主迴圈在動畫節拍（RENDER.animFps）呼叫，reduced-motion 時不呼叫
    bob(time) {
      dotTime = time;
      if (egg) {
        const dy = 0.05 * Math.sin(time * 1.6);
        lk.lift(eggIdx, "buddhaEgg", dy);
        lk.lift(eggIdx, "egg", dy);
        markDirty();
      }
      if (dots.visible) layoutDots();
    },
    // 清單滑鼠停留時，地圖上的景點高亮（id 為 null 時取消）
    hover(id) {
      const i = id === null ? -1 : byId.get(id) ?? -1;
      setHover(i);
    },
    // 篩選結果同步：ids 為符合的 id Set（null = 沒有篩選，全部正常顯示）
    setFilter(ids) {
      real.forEach((p, i) => {
        const d = ids ? (ids.has(p.id) ? 0 : 1) : 0;
        if (d === dim[i]) return;
        dim[i] = d;
        paint(i);
        showName(i);
        if (!p.featured) gk.show(i, "sign", !d);
      });
      groups.forEach((g, gi) => {
        paintBadge(gi);
        paint(g.idx[0]);
      });
      layoutDots();
      markDirty();
    },
    // 島下沉或恢復到位後：點選用的隱形方塊跟著島的目標高度重排（顯示層的模型由 shader 即時抬高，不需處理）
    syncFloat() {
      items.forEach((p, i) => {
        if (!p.gone) proxy.setMatrixAt(i, m4.makeScale(p.pick, p.h, p.pick).setPosition(p.cx ?? p.wx, top + float.lift(p.isl), p.cz ?? p.wz));
      });
      proxy.instanceMatrix.needsUpdate = true;
      proxy.computeBoundingSphere();
    },
    // 用餐時段亮燈：ids 為符合目前時段的 id Set
    setLit(ids) {
      real.forEach((p, i) => {
        const l = ids.has(p.id) ? 1 : 0;
        if (l === lit[i]) return;
        lit[i] = l;
        paint(i);
      });
      groups.forEach((g, gi) => {
        paintBadge(gi);
        paint(g.idx[0]);
      });
      layoutDots();
      markDirty();
    },
    select,
    selectById(id, fly = true) {
      const i = byId.get(id);
      if (i === undefined) return false;
      select(i, fly);
      return true;
    },
    setNight(night) {
      mats.glow.emissiveIntensity = night * POI.glow.intensity;
      for (const ex of extras) ex.setNight(night);
    },
  };
}
