// 浮島：每座島一個高度（基準抬升 + 固定種子的高低差 + 上下浮動）。
// 島上的頂點帶 aFloat = (島 A, 島 B, 權重)，vertex shader 取 mix(Y[A], Y[B], 權重) 往上抬；
// 島上物件 A = B、權重 0；橋的頂點依沿橋位置在兩島之間內插，兩端就會跟著兩座島的高度連接。
import * as THREE from "three";
import { FLOAT, SEED } from "./params.js";
import { mulberry32 } from "./geo.js";

export const MAX_ISLANDS = 48;
export const islandY = { value: new Float32Array(MAX_ISLANDS) };
// 篩選下沉程度（0 至 1，已套緩動）：vertex shader 內插成 vFSink，fragment 依此降飽和、提亮
export const islandSink = { value: new Float32Array(MAX_ISLANDS) };
const smooth = (k) => k * k * (3 - 2 * k);

export function createFloat(count) {
  if (count > MAX_ISLANDS) throw new Error(`島的數量 ${count} 超過上限 ${MAX_ISLANDS}`);
  const rand = mulberry32(SEED + 7);
  const islands = Array.from({ length: count }, () => ({
    lift: FLOAT.lift + rand() * FLOAT.vary,
    phase: rand() * Math.PI * 2,
    period: FLOAT.period[0] + rand() * (FLOAT.period[1] - FLOAT.period[0]),
  }));
  const Y = islandY.value;
  const E = islandSink.value;
  // 下沉進度：cur 為目前進度（0 至 1），goal 為目標；位移 = 上下浮動的基準高度減去 drop × 緩動後的進度
  const cur = new Float32Array(count);
  const goal = new Float32Array(count);
  const base = new Float32Array(count);
  let moving = false;
  function apply() {
    for (let i = 0; i < count; i++) {
      E[i] = smooth(cur[i]);
      Y[i] = base[i] - FLOAT.sink.drop * E[i];
    }
  }
  function update(t, amplitude) {
    for (let i = 0; i < count; i++) {
      const s = islands[i];
      base[i] = s.lift + amplitude * Math.sin((t / s.period) * Math.PI * 2 + s.phase);
    }
    apply();
  }
  // 設定要下沉的島（Set 島編號；null 或空集合 = 全部恢復）。immediate 時直接到位（reduced-motion）
  function setSunk(set, immediate = false) {
    for (let i = 0; i < count; i++) goal[i] = set && set.has(i) ? 1 : 0;
    if (immediate) {
      cur.set(goal);
      moving = false;
      apply();
      return;
    }
    moving = true;
  }
  // 每幀呼叫：只在有島正在移動時才運算（靜止時直接返回）；回傳是否有變化
  function step(dtMs) {
    if (!moving) return false;
    const d = dtMs / FLOAT.sink.ms;
    let busy = false;
    for (let i = 0; i < count; i++) {
      const g = goal[i];
      if (cur[i] === g) continue;
      cur[i] = cur[i] < g ? Math.min(g, cur[i] + d) : Math.max(g, cur[i] - d);
      if (cur[i] !== g) busy = true;
    }
    moving = busy;
    apply();
    return true;
  }
  // 該島的目前下沉量（世界單位，向下為正）與緩動後的進度
  const sunk = (i) => FLOAT.sink.drop * E[i];
  update(0, 0);
  // lift：島的靜態基準高度，扣掉目標下沉量，點選用的隱形方塊與飛行目標用
  return { islands, Y, update, setSunk, step, moving: () => moving, sunk, ease: E, isSunk: (i) => goal[i] === 1, lift: (i) => islands[i].lift - FLOAT.sink.drop * goal[i] };
}

// 整個幾何都屬於同一座島
export function floatIsland(geo, isl) {
  const n = geo.getAttribute("position").count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    a[i * 3] = isl;
    a[i * 3 + 1] = isl;
  }
  geo.setAttribute("aFloat", new THREE.BufferAttribute(a, 3));
  return geo;
}

// 橋：每個頂點依在 a→b 上的投影位置，在兩座島的高度之間內插
export function floatBetween(geo, a, b, ia, ib) {
  const pos = geo.getAttribute("position");
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz || 1;
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = ((pos.getX(i) - a[0]) * dx + (pos.getZ(i) - a[1]) * dz) / l2;
    out[i * 3] = ia;
    out[i * 3 + 1] = ib;
    out[i * 3 + 2] = Math.min(1, Math.max(0, t));
  }
  geo.setAttribute("aFloat", new THREE.BufferAttribute(out, 3));
  return geo;
}

// InstancedMesh：每個實例一個島編號
export function floatInstances(mesh, isls) {
  const a = new Float32Array(isls.length * 3);
  isls.forEach((v, i) => {
    a[i * 3] = v;
    a[i * 3 + 1] = v;
  });
  mesh.geometry = mesh.geometry.clone();
  mesh.geometry.setAttribute("aFloat", new THREE.InstancedBufferAttribute(a, 3));
  return mesh;
}

const LIFT = `vFSink = mix(uIslandSink[int(aFloat.x + 0.5)], uIslandSink[int(aFloat.y + 0.5)], aFloat.z);
  float fLift = mix(uIslandY[int(aFloat.x + 0.5)], uIslandY[int(aFloat.y + 0.5)], aFloat.z);
  vec4 mvPosition = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelMatrix * mvPosition;
  mvPosition.y += fLift;
  mvPosition = viewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`;
const WORLD = `vec4 worldPosition = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    worldPosition = instanceMatrix * worldPosition;
  #endif
  worldPosition = modelMatrix * worldPosition;
  worldPosition.y += fLift;`;

// 在既有的 onBeforeCompile（例如 ribbon 加寬）之後再注入浮動；陰影的世界座標也一起抬高
export function applyFloat(material) {
  if (material.userData.floated) return material;
  material.userData.floated = true;
  const prev = material.onBeforeCompile;
  // 在替換 onBeforeCompile 之前先取得原本的快取鍵，不同注入（ribbon、軌道加粗）的材質才不會共用同一支程式
  const baseKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    shader.uniforms.uIslandY = islandY;
    shader.uniforms.uIslandSink = islandSink;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vFSink;")
      .replace("#include <dithering_fragment>", `#include <dithering_fragment>\n  gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(vec3(dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114))), vec3(1.0), ${FLOAT.sink.lighten.toFixed(3)}), vFSink * ${FLOAT.sink.desat.toFixed(3)});`);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec3 aFloat;\nuniform float uIslandY[${MAX_ISLANDS}];\nuniform float uIslandSink[${MAX_ISLANDS}];\nvarying float vFSink;`)
      .replace("#include <project_vertex>", LIFT)
      .replace("#include <worldpos_vertex>", WORLD);
  };
  material.customProgramCacheKey = () => `${baseKey}|float`;
  return material;
}

// 投影用的深度材質也要抬高，否則影子留在原地
let depthMat = null;
export function floatDepth() {
  depthMat ||= applyFloat(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  return depthMat;
}
