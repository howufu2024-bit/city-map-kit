// 載入地理資料、座標換算與共用幾何工具（形狀、ribbon、虛線、固定種子亂數）。
import * as THREE from "three";
import { floatBetween } from "./float.js";

export const UNIT_M = 100;

export const metersToWorld = ([x, z]) => [x / UNIT_M, z / UNIT_M];

// files：{ 名稱: 網址 }，由站台設定提供；回傳 { 名稱: 解析後的 JSON }
export async function loadData(files, onProgress) {
  const entries = Object.entries(files);
  let done = 0;
  const results = await Promise.all(
    entries.map(async ([key, url]) => {
      let res;
      try {
        res = await fetch(url);
      } catch {
        throw new Error(`連不上資料檔 ${url}`);
      }
      if (!res.ok) throw new Error(`資料檔 ${url} 讀取失敗（HTTP ${res.status}）`);
      const json = await res.json();
      done++;
      onProgress?.(done, entries.length);
      return [key, json];
    })
  );
  return Object.fromEntries(results);
}

export { mulberry32 } from "../rand.js";

// Shape 在 XY 平面，旋轉 -90° 後 shape.y 變成 -z，所以這裡存 (x, -z)
export function ringsToShape(rings, offset = [0, 0]) {
  const pts = (ring) => ring.map(([x, z]) => new THREE.Vector2(x - offset[0], -(z - offset[1])));
  const shape = new THREE.Shape(pts(rings[0]));
  for (const hole of rings.slice(1)) shape.holes.push(new THREE.Path(pts(hole)));
  return shape;
}

export function pointInRing([x, z], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

export function polylineLength(coords) {
  let len = 0;
  for (let i = 1; i < coords.length; i++) len += Math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]);
  return len;
}

export function pointAlong(coords, t) {
  const target = polylineLength(coords) * t;
  let acc = 0;
  for (let i = 1; i < coords.length; i++) {
    const [ax, az] = coords[i - 1];
    const [bx, bz] = coords[i];
    const seg = Math.hypot(bx - ax, bz - az);
    if (acc + seg >= target && seg > 0) {
      const k = (target - acc) / seg;
      return [ax + (bx - ax) * k, az + (bz - az) * k];
    }
    acc += seg;
  }
  return coords[coords.length - 1];
}

// 平面 ribbon：position 是中心線，aSide 是半寬偏移（轉角 miter 並限制長度）。colors 給每條線一個頂點色（THREE.Color）。
// 材質用 applyWidthScale 注入後，寬度可隨鏡頭距離縮放。isl 給每條線所屬的浮島編號（float.js 的 aFloat）。
export function ribbonGeometry(lines, halfWidth, y, { closed = false, miterLimit = 2.2, isl = null, colors = null } = {}) {
  const pos = [];
  const side = [];
  const idx = [];
  const flt = [];
  const col = [];
  for (const [li, raw] of lines.entries()) {
    const pts = [];
    for (const p of raw) {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-4) pts.push(p);
    }
    if (closed && pts.length > 2) {
      const [fx, fz] = pts[0];
      const [lx, lz] = pts[pts.length - 1];
      if (Math.hypot(fx - lx, fz - lz) < 1e-4) pts.pop();
    }
    const n = pts.length;
    if (n < 2) continue;
    const base = pos.length / 3;
    const count = closed ? n + 1 : n;
    for (let k = 0; k < count; k++) {
      const i = k % n;
      const prev = closed ? pts[(i - 1 + n) % n] : pts[Math.max(0, i - 1)];
      const next = closed ? pts[(i + 1) % n] : pts[Math.min(n - 1, i + 1)];
      const cur = pts[i];
      let d0x = cur[0] - prev[0];
      let d0z = cur[1] - prev[1];
      let d1x = next[0] - cur[0];
      let d1z = next[1] - cur[1];
      const l0 = Math.hypot(d0x, d0z) || 1;
      const l1 = Math.hypot(d1x, d1z) || 1;
      d0x /= l0;
      d0z /= l0;
      d1x /= l1;
      d1z /= l1;
      if (!closed && i === 0) {
        d0x = d1x;
        d0z = d1z;
      }
      if (!closed && i === n - 1) {
        d1x = d0x;
        d1z = d0z;
      }
      let mx = -(d0z + d1z);
      let mz = d0x + d1x;
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-6) {
        mx = -d1z;
        mz = d1x;
      } else {
        mx /= ml;
        mz /= ml;
      }
      const dot = mx * -d1z + mz * d1x;
      const len = Math.min(miterLimit, 1 / Math.max(dot, 1e-3)) * halfWidth;
      pos.push(cur[0], y, cur[1], cur[0], y, cur[1]);
      side.push(mx * len, mz * len, -mx * len, -mz * len);
      if (isl) flt.push(isl[li], isl[li], 0, isl[li], isl[li], 0);
      if (colors) col.push(colors[li].r, colors[li].g, colors[li].b, colors[li].r, colors[li].g, colors[li].b);
      if (k > 0) {
        const a = base + (k - 1) * 2;
        idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 2));
  if (isl) g.setAttribute("aFloat", new THREE.Float32BufferAttribute(flt, 3));
  if (colors) g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  g.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

export const widthScale = { value: 1 };

export const numWidthScale = { value: 1 };
export const railWidthScale = { value: 1 };

export function applyWidthScale(material, uniform = widthScale) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWidthScale = uniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aSide;\nuniform float uWidthScale;")
      .replace("#include <begin_vertex>", "vec3 transformed = vec3(position);\ntransformed.xz += aSide * uWidthScale;");
  };
  material.customProgramCacheKey = () => "ribbon";
  return material;
}

// 平面疊層（色塊、道路、區界）：不寫深度、用 polygonOffset 壓過下層，renderOrder 決定彼此先後
export function overlay(material, layer) {
  material.depthWrite = false;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -1;
  material.polygonOffsetUnits = -4 - layer * 4;
  return material;
}

// 拱橋：沿 a→b 的弧線排一串薄板（每段一個 box），橋頭貼在 baseY，正中拱起 rise；長橋分段較多、拱得較高。
// width 可為函式 (橋, 第幾段, 總段數) → 該段寬度（軌道橋急彎處加寬用；段數公式與 rail-clearance-core.js bridgeSegments 相同）。
// 每個頂點依沿橋位置在兩端島（b.ia、b.ib）的浮動高度之間內插，橋頭永遠錨在島邊。
export function archBridgeGeometry(bridges, { width, baseY, thick = 0.08, maxRise = 2.4 }) {
  const geos = [];
  const up = new THREE.Vector3(0, 1, 0);
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3();
  const m = new THREE.Matrix4();
  for (const b of bridges) {
    const [ax, az] = b.a;
    const [bx, bz] = b.b;
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const rise = Math.min(maxRise, 0.18 + len * 0.06);
    const segments = Math.min(48, Math.max(10, Math.round(len / 1.2)));
    const at = (t, out) => out.set(ax + (bx - ax) * t, baseY + Math.sin(Math.PI * t) * rise, az + (bz - az) * t);
    for (let i = 0; i < segments; i++) {
      const w = typeof width === "function" ? width(b, i, segments) : width;
      at(i / segments, p0);
      at((i + 1) / segments, p1);
      dir.subVectors(p1, p0);
      const segLen = dir.length() * 1.04;
      dir.normalize();
      side.crossVectors(up, dir).normalize();
      const normal = new THREE.Vector3().crossVectors(side, dir).normalize();
      mid.addVectors(p0, p1).multiplyScalar(0.5);
      m.makeBasis(dir, normal, side).setPosition(mid);
      geos.push(floatBetween(new THREE.BoxGeometry(segLen, thick, w).applyMatrix4(m), b.a, b.b, b.ia, b.ib));
    }
  }
  return geos;
}
