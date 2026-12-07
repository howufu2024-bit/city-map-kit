// 道路：像模型上壓出的路痕，沒有描邊，顏色取所在島色再往白色混一點（同等級合併成一個 mesh，頂點色）。
// 十條數字路用降低飽和的蜜桃粉。全景與中距離只畫 primary 以上與數字路，較小的道路在近距離依 ROADS.fade 淡入。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { ROADS, TERRAIN } from "./config.js";
import { ribbonGeometry, applyWidthScale, overlay, polylineLength, pointAlong, widthScale, numWidthScale, archBridgeGeometry } from "./engine/geo.js";
import { applyFloat, floatDepth } from "./engine/float.js";

const NUM_RE = new RegExp(`^(${ROADS.numPrefixes.join("|")})`);
const WHITE = new THREE.Color(0xffffff);

function classOf(highway) {
  return highway in ROADS.widths ? highway : "other";
}

export function numKey(road) {
  if (road.num) return road.num;
  const m = NUM_RE.exec(road.name || "");
  return m ? m[1] : null;
}

function roadMaterial(color, layer, uniform, vertexColors) {
  // transparent 讓道路依 renderOrder 疊在島面之上，也讓較小的道路可以淡入淡出
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9, emissive: ROADS.nightGlow, emissiveIntensity: 0, transparent: true, opacity: ROADS.opacity, vertexColors });
  return applyFloat(overlay(applyWidthScale(m, uniform), layer));
}

// roadColor(road)：道路所在區的頂面色（THREE.Color；同一座島各區底色不同，依道路的 district 取色）
// roadEn：英文模式的路名對照（中文路名 → 英文），沒有就維持中文名牌
export function buildRoads(scene, roadsData, bridges, roadColor, roadEn = null) {
  const group = new THREE.Group();
  group.name = "roads";
  scene.add(group);
  const y = TERRAIN.top + 0.01;
  const buckets = new Map();
  const numBest = new Map();
  const nameBest = new Map();

  for (const r of roadsData.roads) {
    const num = numKey(r);
    const cls = classOf(r.highway);
    const key = num ? "num" : cls;
    if (!buckets.has(key)) buckets.set(key, { lines: [], isl: [], colors: [] });
    buckets.get(key).lines.push(r.coords);
    buckets.get(key).isl.push(r.isl);
    buckets.get(key).colors.push(roadColor(r).clone().lerp(WHITE, ROADS.tint));
    const len = polylineLength(r.coords);
    if (num) {
      if (!numBest.has(num) || numBest.get(num).len < len) numBest.set(num, { len, coords: r.coords, isl: r.isl });
    } else if (r.name && ROADS.labelClasses.includes(cls)) {
      if (!nameBest.has(r.name) || nameBest.get(r.name).len < len) nameBest.set(r.name, { len, coords: r.coords, isl: r.isl });
    }
  }

  const mats = [];
  const fading = [];
  const order = Object.keys(ROADS.rank).sort((a, b) => ROADS.rank[a] - ROADS.rank[b]);
  for (const cls of [...order, "num"]) {
    const bucket = buckets.get(cls);
    if (!bucket) continue;
    const { lines, isl, colors } = bucket;
    const isNum = cls === "num";
    const w = isNum ? ROADS.numWidth : ROADS.widths[cls];
    const rank = isNum ? order.length : ROADS.rank[cls];
    // 每條路的頂點色 = 所在區的底色往白色混 tint（數字路用固定的蜜桃粉）
    const geo = ribbonGeometry(lines, w / 2, y, { miterLimit: ROADS.miterLimit, isl, colors: isNum ? null : colors });
    // 數字路用自己的加寬係數，全景時仍是十條清楚的粉色線
    const mat = roadMaterial(isNum ? ROADS.numFill : 0xffffff, 3, isNum ? numWidthScale : widthScale, !isNum);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = isNum ? 21 : 11 + rank * 0.01;
    mesh.receiveShadow = true;
    mesh.name = `road-${cls}`;
    group.add(mesh);
    mats.push(mat);
    if (ROADS.fade[cls]) fading.push({ mesh, mat, range: ROADS.fade[cls] });
  }

  // 跨水道的小拱橋：奶油白橋面
  const roadBridges = bridges.filter((b) => b.kind === "road");
  if (roadBridges.length) {
    const width = (b) => (b.num ? ROADS.bridge.numWidth : ROADS.bridge.width);
    const deck = new THREE.Mesh(mergeGeometries(archBridgeGeometry(roadBridges, { width, baseY: TERRAIN.top + 0.02, thick: ROADS.bridge.thick, maxRise: 1.2 }), false), applyFloat(new THREE.MeshStandardMaterial({ color: ROADS.bridge.color, roughness: 0.7, emissive: ROADS.nightGlow, emissiveIntensity: 0 })));
    deck.castShadow = deck.receiveShadow = true;
    deck.customDepthMaterial = floatDepth();
    deck.name = "road-bridges";
    group.add(deck);
    mats.push(deck.material);
  }

  const labels = [];
  const nameOf = (zh) => roadEn?.[zh] ?? zh;
  for (const prefix of ROADS.numPrefixes) {
    const best = numBest.get(prefix);
    if (!best) continue;
    const [x, z] = pointAlong(best.coords, 0.5);
    labels.push({ kind: "num", text: nameOf(`${prefix}路`), isl: best.isl, pos: new THREE.Vector3(x, y + 0.05, z), maxDist: ROADS.numLabelMaxDist });
  }
  for (const [name, best] of nameBest) {
    const [x, z] = pointAlong(best.coords, 0.5);
    labels.push({ kind: "road", text: nameOf(name), isl: best.isl, pos: new THREE.Vector3(x, y + 0.05, z), maxDist: ROADS.labelMaxDist });
  }

  let lastDist = -1;
  return {
    group,
    labels,
    numCount: numBest.size,
    bridgeCount: roadBridges.length,
    // 依鏡頭距離淡入較小的道路；完全透明時不畫
    setDistance(dist) {
      if (Math.abs(dist - lastDist) < 1e-3) return;
      lastDist = dist;
      for (const f of fading) {
        const [off, on] = f.range;
        const t = Math.min(1, Math.max(0, (off - dist) / (off - on)));
        f.mat.opacity = ROADS.opacity * t * t * (3 - 2 * t);
        f.mesh.visible = t > 0.001;
      }
    },
    setNight(night, glow) {
      for (const m of mats) m.emissiveIntensity = night * glow.road;
    },
  };
}
