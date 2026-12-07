// 天氣畫面效果（docs/STAGE4-SPEC.md 第四節第 2 條）：
// 晴：明亮、幾朵小雲。多雲：雲多一些。陰：天光偏灰、雲層厚。雨：雨滴、海面變暗、動物撐傘。雷雨：雨加偶爾閃光（一次 120 ms，頻率低，reduced-motion 時不閃）。
// 雲：所有雲朵的球一個 InstancedMesh；雨滴：一個 InstancedBufferGeometry 的 Mesh，位置在 vertex shader 依時間落下並循環（CPU 不逐顆更新）。
import * as THREE from "three";
import { WEATHER, SEED } from "./config.js";
import { mulberry32 } from "./rand.js";

const RAIN_VERT = `attribute vec3 aSeed;
uniform vec3 uCenter;
uniform float uSize;
uniform float uHeight;
uniform float uTime;
uniform float uSpeed;
uniform float uScale;
varying float vA;
void main() {
  float fall = uTime * uSpeed * uScale * (0.8 + 0.4 * aSeed.z);
  float y = mod(aSeed.y * uHeight - fall, uHeight);
  vec3 c = vec3(uCenter.x + (aSeed.x - 0.5) * 2.0 * uSize, uCenter.y + y, uCenter.z + (fract(aSeed.z * 7.13) - 0.5) * 2.0 * uSize);
  vec3 p = c + position * uScale;
  vA = smoothstep(0.0, 0.12, y / uHeight) * (1.0 - smoothstep(0.85, 1.0, y / uHeight));
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const RAIN_FRAG = `uniform vec3 uColor;
uniform float uOpacity;
varying float vA;
void main() {
  gl_FragColor = vec4(uColor, uOpacity * vA);
  #include <colorspace_fragment>
}`;

export function createWeather({ scene, groundY }) {
  const rand = mulberry32(SEED + 900);
  const W = WEATHER;

  // ── 雲：每朵 5 顆球，一個 InstancedMesh。雲層跟著鏡頭：放在 target 後方（畫面上半）與兩側，大小與高度隨鏡頭距離縮放，
  // 任何縮放層級都看得到幾朵雲，又不會擋在鏡頭與景點之間；沿鏡頭左右方向緩慢漂移並循環。castShadow 讓島面有雲影 ──
  const PUFFS = 5;
  const cloudGeo = new THREE.IcosahedronGeometry(1, 2);
  const cloudMat = new THREE.MeshStandardMaterial({ color: W.cloudColor, roughness: 1, emissive: 0xffffff, emissiveIntensity: 0.18 });
  const clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, W.maxClouds * PUFFS);
  clouds.name = "weather-clouds";
  clouds.castShadow = true;
  clouds.frustumCulled = false;
  clouds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  // 每朵雲的固定參數（固定種子）：左右位置 u、前後位置 w、高度 h、大小 s、漂移速度 sp；每顆球相對雲心的偏移
  const spots = [];
  for (let i = 0; i < W.maxClouds; i++) {
    const puffs = [];
    for (let k = 0; k < PUFFS; k++) {
      const a = (k / PUFFS) * Math.PI * 2 + rand();
      const r = k === 0 ? 0 : 0.55 + rand() * 0.35;
      puffs.push({ x: Math.cos(a) * r, y: k === 0 ? 0.2 : -0.15, z: Math.sin(a) * r * 0.6, s: k === 0 ? 1 : 0.55 + rand() * 0.3 });
    }
    spots.push({ u: rand(), w: rand(), h: rand(), s: 0.7 + rand() * 0.6, sp: 0.6 + rand() * 0.8, puffs });
  }
  clouds.count = 0;
  scene.add(clouds);
  const fwd = new THREE.Vector3();
  const side = new THREE.Vector3();
  function placeClouds(time, dist, target, camera) {
    const C = W.cloudLayer;
    fwd.set(target.x - camera.position.x, 0, target.z - camera.position.z).normalize();
    side.set(-fwd.z, 0, fwd.x);
    const span = dist * C.span;
    const n = clouds.count / PUFFS;
    let k = 0;
    for (let i = 0; i < n; i++) {
      const c = spots[i];
      // 左右：-1 至 1 循環漂移；前後：target 前方 near 至 far 倍距離
      const lat = ((((c.u + time * C.drift * c.sp) % 1) + 1) % 1) * 2 - 1;
      const ahead = C.near + c.w * (C.far - C.near);
      const cx = target.x + side.x * lat * span + fwd.x * ahead * dist;
      const cz = target.z + side.z * lat * span + fwd.z * ahead * dist;
      const cy = groundY + dist * (C.height[0] + c.h * (C.height[1] - C.height[0]));
      const size = dist * C.size * c.s;
      for (const p of c.puffs) {
        v.set(cx + (side.x * p.x + fwd.x * p.z) * size, cy + p.y * size, cz + (side.z * p.x + fwd.z * p.z) * size);
        const s = size * p.s;
        sc.set(s, s * 0.62, s * 0.85);
        clouds.setMatrixAt(k++, m4.compose(v, q, sc));
      }
    }
    clouds.instanceMatrix.needsUpdate = true;
  }

  // ── 雨滴 ──
  const N = W.drops.stormCount;
  const base = new THREE.BoxGeometry(W.drops.width, W.drops.length, W.drops.width).translate(0, W.drops.length / 2, 0);
  const rainGeo = new THREE.InstancedBufferGeometry();
  rainGeo.index = base.index;
  rainGeo.setAttribute("position", base.getAttribute("position"));
  const seeds = new Float32Array(N * 3);
  for (let i = 0; i < N * 3; i++) seeds[i] = rand();
  rainGeo.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seeds, 3));
  rainGeo.instanceCount = 0;
  const rainMat = new THREE.ShaderMaterial({
    vertexShader: RAIN_VERT,
    fragmentShader: RAIN_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCenter: { value: new THREE.Vector3() },
      uSize: { value: 60 },
      uHeight: { value: 40 },
      uTime: { value: 0 },
      uSpeed: { value: W.drops.speed },
      uScale: { value: 1 },
      uColor: { value: new THREE.Color(W.drops.color) },
      uOpacity: { value: W.drops.opacity },
    },
  });
  const rain = new THREE.Mesh(rainGeo, rainMat);
  rain.name = "weather-rain";
  rain.frustumCulled = false;
  rain.renderOrder = 50;
  rain.visible = false;
  scene.add(rain);

  let state = "sunny";
  // 閃光排程：下一次閃光的時間（秒）與目前閃光結束的時間
  let nextFlash = 0;
  let flashUntil = 0;
  let flashing = false;
  const darkC = new THREE.Color(W.cloudDark);
  const whiteC = new THREE.Color(W.cloudColor);

  function set(s) {
    state = s;
    const look = W.look[s];
    clouds.count = look.clouds * PUFFS;
    cloudMat.color.copy(whiteC).lerp(darkC, look.gray * 1.4);
    cloudMat.emissiveIntensity = 0.18 * (1 - look.gray);
    const wet = s === "rain" || s === "storm";
    rain.visible = wet;
    rainGeo.instanceCount = wet ? (s === "storm" ? W.drops.stormCount : W.drops.count) : 0;
    flashUntil = 0;
    flashing = false;
    nextFlash = 0;
    return look;
  }

  return {
    clouds,
    rain,
    get state() {
      return state;
    },
    get wet() {
      return state === "rain" || state === "storm";
    },
    set,
    // 每次 render 前：雲層與雨滴方塊跟著鏡頭 target，大小與雨絲長度隨距離縮放
    update(time, dist, target, camera) {
      clouds.visible = dist >= W.cloudLayer.hideBelow;
      if (clouds.count && clouds.visible) placeClouds(time, dist, target, camera);
      if (!rain.visible) return;
      const size = Math.min(W.drops.boxMax, Math.max(W.drops.boxMin, dist * W.drops.boxK));
      const u = rainMat.uniforms;
      u.uCenter.value.set(target.x, groundY - 1, target.z);
      u.uSize.value = size;
      u.uHeight.value = size * W.drops.height;
      u.uScale.value = Math.max(1, dist / 40);
      u.uTime.value = time;
    },
    // 雷雨閃光：now 為秒；still（reduced-motion）時永遠回傳 0。回傳目前閃光強度（0 或 1）與是否有變化
    flash(now, still) {
      if (state !== "storm" || still) {
        const changed = flashing;
        flashing = false;
        return { k: 0, changed };
      }
      if (!nextFlash) nextFlash = now + W.flashGap[0] + rand() * (W.flashGap[1] - W.flashGap[0]);
      if (!flashing && now >= nextFlash) {
        flashing = true;
        flashUntil = now + W.flashMs / 1000;
        nextFlash = now + W.flashGap[0] + rand() * (W.flashGap[1] - W.flashGap[0]);
        return { k: 1, changed: true };
      }
      if (flashing && now >= flashUntil) {
        flashing = false;
        return { k: 0, changed: true };
      }
      return { k: flashing ? 1 : 0, changed: false };
    },
  };
}
