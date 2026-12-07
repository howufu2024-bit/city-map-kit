// 協作線模組：依 ctx.data.links 的路徑畫出島與島、項目與項目之間的協作線（預設隱藏，選取島或項目時才顯示相關的線），
// 三種證據等級用實線、虛線、點線區分。依賴 abstract-islands 建立的選取服務 ctx.services.get("islands")。
import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { registerModule } from "../engine/registry.js";
import { applyFloat, floatIsland, floatBetween } from "../engine/float.js";
import { TERRAIN } from "../engine/params.js";
import { EN, tr } from "../engine/lang.js";
import { CLAY } from "../config.js";
import { archTop } from "../walk-core.js";
import { DASH, DASH_PER_SCALE, DASH_SPEED, visibleLinks, splitByIsland } from "./policy-links-core.js";

const LINE = { radius: 0.035, opacity: 0.82, color: CLAY.coral };
// 橋段的拱形參數與 abstract-islands 的橋相同
const BRIDGE = { base: TERRAIN.top + 0.02, thick: 0.3, maxRise: 1.2 };
const BRIDGE_SAMPLES = 10;
const RADIAL = 6;
const SVG_NS = "http://www.w3.org/2000/svg";
const EVIDENCE = Object.keys(DASH);

// 每個證據等級一份材質；各自的快取鍵不同，三份材質才不會共用同一支程式而漏掉各自的 uniform。
// 自訂的 onBeforeCompile 必須先設，applyFloat 才會把浮動注入串在它後面
function lineMaterial(evidence, uniforms) {
  const mat = new THREE.MeshBasicMaterial({ color: LINE.color, transparent: true, opacity: LINE.opacity });
  const keep = DASH[evidence];
  const dashUniform = { value: keep === null ? 0 : keep };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDash = dashUniform;
    shader.uniforms.uTime = uniforms.time;
    shader.uniforms.uScale = uniforms.scale;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aAlong;\nvarying float vAlong;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\n  vAlong = aAlong;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying float vAlong;\nuniform float uDash;\nuniform float uTime;\nuniform float uScale;`)
      .replace("void main() {", `void main() {\n  if (uDash > 0.0 && fract(vAlong / uScale * ${DASH_PER_SCALE.toFixed(1)} - uTime * ${DASH_SPEED.toFixed(3)}) > uDash) discard;`);
  };
  mat.customProgramCacheKey = () => `policy-links|${evidence}`;
  return applyFloat(mat);
}

// 沿 pts（[x, y, z] 陣列）建管狀幾何，aAlong 為累計距離（offset 加上段內長度）。回傳 { geo, length }；不足兩個相異點回傳 null
function tube(pts, radius, offset, tubularPerPoint) {
  const clean = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1], p[2] - pts[i - 1][2]) > 1e-4);
  if (clean.length < 2) return null;
  const curve = new THREE.CatmullRomCurve3(clean.map((p) => new THREE.Vector3(...p)), false, "centripetal");
  const tubular = Math.max(2, clean.length * tubularPerPoint);
  const geo = new THREE.TubeGeometry(curve, tubular, radius, RADIAL, false);
  const length = curve.getLength();
  const n = geo.getAttribute("position").count;
  const along = new Float32Array(n);
  for (let v = 0; v < n; v++) along[v] = offset + (Math.floor(v / (RADIAL + 1)) / tubular) * length;
  geo.setAttribute("aAlong", new THREE.BufferAttribute(along, 1));
  return { geo, length };
}

// 一條 link 的全部幾何：島內段與橋段，aAlong 在整條線上連續
function linkGeometry(path, radius) {
  const geos = [];
  let offset = 0;
  const add = (t, apply) => {
    if (!t) return;
    apply(t.geo);
    geos.push(t.geo);
    offset += t.length;
  };
  const yIsland = archTop({ len: 0 }, 0, BRIDGE) + radius;
  for (const s of splitByIsland(path)) {
    if (s.kind === "island") {
      add(tube(s.pts.map(([x, z]) => [x, yIsland, z]), radius, offset, 4), (g) => floatIsland(g, s.isl));
      continue;
    }
    const br = { len: Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) };
    const pts = Array.from({ length: BRIDGE_SAMPLES }, (_, i) => {
      const t = i / (BRIDGE_SAMPLES - 1);
      return [s.a[0] + (s.b[0] - s.a[0]) * t, archTop(br, t, BRIDGE) + radius, s.a[1] + (s.b[1] - s.a[1]) * t];
    });
    add(tube(pts, radius, offset, 2), (g) => floatBetween(g, s.a, s.b, s.ia, s.ib));
  }
  return geos.length ? mergeGeometries(geos, false) : null;
}

// 圖例的線型示意：dash 為 null 時實線，否則依保留比例畫虛線（週期 10）
function sample(dash) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 36 8");
  svg.setAttribute("aria-hidden", "true");
  const line = document.createElementNS(SVG_NS, "line");
  line.setAttribute("x1", "2");
  line.setAttribute("x2", "34");
  line.setAttribute("y1", "4");
  line.setAttribute("y2", "4");
  line.setAttribute("stroke", "currentColor");
  line.setAttribute("stroke-width", "3");
  line.setAttribute("stroke-linecap", dash !== null && dash <= 0.3 ? "round" : "butt");
  if (dash !== null) line.setAttribute("stroke-dasharray", `${(dash * 10).toFixed(1)} ${((1 - dash) * 10).toFixed(1)}`);
  svg.append(line);
  return svg;
}

registerModule({
  id: "policy-links",
  onSceneReady(ctx) {
    const svc = ctx.services.get("islands");
    const { links, levels } = ctx.data.links;
    const scale = ctx.data.scene.layout?.scale ?? 10;
    const radius = LINE.radius * scale;
    const uniforms = { time: { value: 0 }, scale: { value: scale } };
    const mats = Object.fromEntries(EVIDENCE.map((e) => [e, lineMaterial(e, uniforms)]));
    const group = new THREE.Group();
    group.name = "policy-links";
    ctx.scene.add(group);
    const meshes = new Map();
    for (const l of links) {
      const geo = linkGeometry(l.path, radius);
      if (!geo || !mats[l.evidence]) continue;
      const mesh = new THREE.Mesh(geo, mats[l.evidence]);
      mesh.name = `link-${l.id}`;
      mesh.userData.linkId = l.id;
      mesh.visible = false;
      mesh.frustumCulled = false; // 幾何的包圍球不含浮島抬升量，不能依它裁切
      meshes.set(l.id, mesh);
      group.add(mesh);
    }
    // reduced-motion 時引擎不呼叫 onTick，時間停在 0
    ctx.addRuntime({ onTick: (t) => (uniforms.time.value = t) });

    // 圖例：有任何線可見時才顯示，文字取 links.json 的 levels
    const legend = document.createElement("div");
    legend.className = "links-legend";
    legend.hidden = true;
    legend.setAttribute("role", "group");
    legend.setAttribute("aria-label", tr("協作線圖例", "Collaboration link legend"));
    for (const e of EVIDENCE) {
      const lv = levels[e];
      if (!lv) continue;
      const row = document.createElement("span");
      row.className = `links-key links-${e}`;
      const name = document.createElement("span");
      name.textContent = EN ? lv.en : lv.zh;
      row.append(sample(lv.dash ?? null), name);
      legend.append(row);
    }
    document.getElementById("app").append(legend);

    // 工具列的「協作線」鈕：切換全部顯示
    const btn = document.getElementById("btn-links");
    let all = false;
    if (btn) {
      const label = document.createElement("span");
      label.textContent = tr("協作線", "Links");
      btn.append(sample(null), label);
    }

    let shown = [];
    const refresh = () => {
      shown = visibleLinks(links, { island: svc.selection.island, item: svc.selection.item, all }, svc);
      const on = new Set(shown);
      for (const [id, mesh] of meshes) mesh.visible = on.has(id);
      legend.hidden = shown.length === 0;
      ctx.markDirty();
    };
    const setAll = (on) => {
      all = on;
      btn?.setAttribute("aria-pressed", String(on));
      refresh();
    };
    btn?.addEventListener("click", () => setAll(!all));
    svc.on(refresh);

    const prev = ctx.exposeDebug;
    ctx.exposeDebug = (base) => ({
      ...(prev ? prev(base) : base),
      links: {
        total: links.length,
        visible: () => shown.length,
        ids: () => [...shown],
        evidence: () => Object.fromEntries(EVIDENCE.map((e) => [e, shown.filter((id) => links.find((l) => l.id === id).evidence === e).length])),
        meshes: () => [...meshes.values()].filter((m) => m.visible).length,
        legend: () => !legend.hidden,
        showAll: setAll,
      },
    });
  },
});
