// 捷運紅線、橘線與環狀輕軌：高架圓管軌道加立柱，車站為略帶線色的白色圓台（中距離以內才顯示）。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { EN } from "./i18n.js";
import { RAIL, TERRAIN } from "./config.js";
import { railWidthScale, archBridgeGeometry } from "./engine/geo.js";
import { segmentHalf } from "./rail-clearance-core.js";
import { applyFloat, floatDepth, floatIsland, floatInstances } from "./engine/float.js";

function tubeMaterial(color) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.45, emissive: color, emissiveIntensity: 0.12 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uWidthScale = railWidthScale;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nuniform float uWidthScale;`)
      .replace("#include <begin_vertex>", `vec3 transformed = position + normal * ${RAIL.radius.toFixed(3)} * (uWidthScale - 1.0);`);
  };
  m.customProgramCacheKey = () => "rail-tube";
  return applyFloat(m);
}

export function buildRail(scene, data) {
  const group = new THREE.Group();
  group.name = "rail";
  scene.add(group);
  const mats = {};
  const pillarPts = [];
  for (const r of data.rail) {
    const pts = r.coords.map(([x, z]) => new THREE.Vector3(x, RAIL.y, z));
    if (pts.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(pts, false, "centripetal");
    const len = curve.getLength();
    const segs = Math.min(1600, Math.max(8, Math.round(len * 3)));
    mats[r.line] ||= tubeMaterial(RAIL.colors[r.line] ?? 0xffffff);
    const tube = new THREE.Mesh(floatIsland(new THREE.TubeGeometry(curve, segs, RAIL.radius, 10, false), r.isl), mats[r.line]);
    tube.castShadow = true;
    tube.customDepthMaterial = floatDepth();
    tube.name = `rail-${r.line}`;
    group.add(tube);
    const n = Math.floor(len / RAIL.pillar.spacing);
    for (let i = 1; i < n; i++) pillarPts.push({ p: curve.getPointAt(i / n), isl: r.isl });
  }

  // 跨水道的軌道拱橋，用線色
  const byLine = new Map();
  for (const b of data.bridges || []) {
    if (b.kind !== "rail") continue;
    if (!byLine.has(b.line)) byLine.set(b.line, []);
    byLine.get(b.line).push(b);
  }
  let bridgeCount = 0;
  for (const [line, list] of byLine) {
    const geos = archBridgeGeometry(list, { width: (b, i) => segmentHalf(b, i, { base: RAIL.bridge.width / 2, flare: RAIL.bridge.flare, wide: RAIL.bridge.wide }) * 2, baseY: RAIL.y - RAIL.radius, thick: RAIL.bridge.thick, maxRise: 0.9 });
    if (!geos.length) continue;
    const color = RAIL.colors[line] ?? 0xffffff;
    const mesh = new THREE.Mesh(mergeGeometries(geos, false), applyFloat(new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: color, emissiveIntensity: 0.12 })));
    mesh.castShadow = true;
    mesh.customDepthMaterial = floatDepth();
    mesh.name = "rail-bridges-" + line;
    group.add(mesh);
    bridgeCount += list.length;
  }

  // 高架立柱（InstancedMesh，隨鏡頭距離和軌道一起加粗）
  const pillarH = RAIL.y - TERRAIN.top;
  const pillarGeo = new THREE.CylinderGeometry(1, 1.3, 1, 8).translate(0, 0.5, 0);
  const pillars = new THREE.InstancedMesh(pillarGeo, applyFloat(new THREE.MeshStandardMaterial({ color: RAIL.pillar.color, roughness: 0.8 })), Math.max(1, pillarPts.length));
  floatInstances(pillars, pillarPts.length ? pillarPts.map((q) => q.isl) : [0]);
  pillars.castShadow = true;
  pillars.customDepthMaterial = floatDepth();
  group.add(pillars);

  // 同名車站（美麗島紅橘兩線）合成一座
  const byName = new Map();
  for (const s of data.stations) {
    const e = byName.get(s.name);
    if (e) {
      e.lines.push(s.line);
      e.pos = [(e.pos[0] + s.pos[0]) / 2, (e.pos[1] + s.pos[1]) / 2];
    } else byName.set(s.name, { name: s.name, en: s.en, lines: [s.line], pos: s.pos.slice(), isl: s.isl });
  }
  const stations = [...byName.values()];
  const P = RAIL.platform;
  const platformMat = applyFloat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, emissive: 0xffc777, emissiveIntensity: 0 }));
  const platformGeo = new THREE.CylinderGeometry(P.radius, P.radius * 0.92, P.height, 24);
  const platforms = new THREE.InstancedMesh(platformGeo, platformMat, stations.length);
  floatInstances(platforms, stations.map((s) => s.isl));
  platforms.castShadow = true;
  platforms.customDepthMaterial = floatDepth();
  const col = new THREE.Color();
  stations.forEach((s, i) => platforms.setColorAt(i, col.set(P.color).lerp(new THREE.Color(RAIL.colors[s.lines[0]] ?? 0xffffff), P.tint)));
  group.add(platforms);

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  let lastScale = -1;
  function setScale(s) {
    if (Math.abs(s - lastScale) < 1e-3) return;
    lastScale = s;
    const pr = RAIL.pillar.radius * s;
    pillarPts.forEach(({ p }, i) => {
      sc.set(pr, pillarH, pr);
      v.set(p.x, TERRAIN.top, p.z);
      pillars.setMatrixAt(i, m4.compose(v, q, sc));
    });
    sc.setScalar(s);
    stations.forEach((st, i) => {
      // 月台頂面與軌道頂齊平（列車在軌道頂上行駛，不會穿過月台）
      v.set(st.pos[0], RAIL.y + RAIL.radius * s - (P.height / 2) * s - 0.004, st.pos[1]);
      platforms.setMatrixAt(i, m4.compose(v, q, sc));
    });
    for (const mesh of [pillars, platforms]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }
  setScale(1);

  const labels = stations.map((s) => ({
    kind: "station",
    text: s.name,
    display: EN && s.en ? s.en : s.name,
    lines: s.lines,
    isl: s.isl,
    pos: new THREE.Vector3(s.pos[0], RAIL.y + RAIL.labelY, s.pos[1]),
    maxDist: RAIL.alwaysShow.includes(s.name) ? RAIL.alwaysMaxDist : RAIL.labelMaxDist,
    always: RAIL.alwaysShow.includes(s.name),
  }));

  return {
    group,
    labels,
    stationCount: stations.length,
    bridgeCount,
    setScale,
    // 月台只在中距離以內顯示
    setDistance(dist) {
      platforms.visible = dist < P.showDist;
    },
    setNight(night, glow) {
      platformMat.emissiveIntensity = night * glow.station;
    },
  };
}
