// 天空、霧、光線、日夜 keyframes、太陽方位與台北時鐘。
import * as THREE from "three";
import { DAY_KEYS, NOON_WATER, ENV, RENDER, TIMEZONE, SKY_GRAY } from "./params.js";

const ca = new THREE.Color();
const cb = new THREE.Color();
const mixC = (a, b, t, out) => out.copy(ca.set(a)).lerp(cb.set(b), t);
const lerpN = (a, b, t) => a + (b - a) * t;
const noonWater = new THREE.Color(NOON_WATER);
const grayW = new THREE.Color(SKY_GRAY);

export function taipeiMinutes(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === "hour").value) % 24;
  const m = Number(parts.find((p) => p.type === "minute").value);
  return h * 60 + m;
}

export function nightAt(min) {
  const m = ((min % 1440) + 1440) % 1440;
  let i = 0;
  while (i < DAY_KEYS.length - 2 && DAY_KEYS[i + 1][0] <= m) i++;
  const a = DAY_KEYS[i];
  const b = DAY_KEYS[i + 1];
  const t = Math.min(1, Math.max(0, (m - a[0]) / Math.max(1, b[0] - a[0])));
  return a[8] + (b[8] - a[8]) * t;
}

export function formatMinutes(min) {
  const m = Math.floor(((min % 1440) + 1440) % 1440);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function createEnvironment(scene, center) {
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(ENV.skyRadius, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSun: { value: new THREE.Color() },
        uNight: { value: 0 },
      },
      vertexShader: `varying vec3 vP;
        void main() { vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSun; uniform float uNight;
        varying vec3 vP;
        float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
        void main() {
          vec3 dir = normalize(vP);
          vec3 col = mix(uHorizon, uTop, smoothstep(-0.02, 0.55, dir.y));
          col += uSun * pow(max(dot(dir, normalize(uSunDir)), 0.0), 18.0) * 0.35 * (1.0 - uNight * 0.7);
          float star = step(0.9965, hash(floor(dir * 180.0))) * smoothstep(0.05, 0.35, dir.y) * uNight;
          col += star * 0.9;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);
  scene.fog = new THREE.Fog(0xf4eee3, 400, 1200);

  const hemi = new THREE.HemisphereLight(0xeef6fa, 0x8f8270, 1.3);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1de, 2.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(RENDER.shadowMap, RENDER.shadowMap);
  sun.shadow.bias = ENV.shadow.bias;
  sun.shadow.normalBias = ENV.shadow.normalBias;
  sun.shadow.radius = ENV.shadow.radius;
  scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(ENV.fill.color, ENV.fill.intensity);
  fill.position.set(center[0] - 200, 160, center[1] + 260);
  fill.target.position.set(center[0], 0, center[1]);
  scene.add(fill, fill.target);

  const out = { top: new THREE.Color(), horizon: new THREE.Color(), sun: new THREE.Color(), hs: new THREE.Color(), hg: new THREE.Color(), water: new THREE.Color() };
  const sunDir = new THREE.Vector3();
  const state = { minutes: 720, night: 0 };
  // 天氣修正（weather.js 設定）：天光往灰色混 gray、太陽與天光乘 dim、海面亮度乘 sea；閃光時天光與太陽乘 (1 + flash)
  const weather = { gray: 0, dim: 1, sea: 1 };
  let flash = 0;
  let baseHemi = 1;
  let baseSun = 1;

  function sample(min) {
    let i = 0;
    while (i < DAY_KEYS.length - 2 && DAY_KEYS[i + 1][0] <= min) i++;
    const a = DAY_KEYS[i];
    const b = DAY_KEYS[i + 1];
    const t = Math.min(1, Math.max(0, (min - a[0]) / Math.max(1, b[0] - a[0])));
    mixC(a[1], b[1], t, out.top);
    mixC(a[2], b[2], t, out.horizon);
    mixC(a[3], b[3], t, out.sun);
    mixC(a[5], b[5], t, out.hs);
    mixC(a[6], b[6], t, out.hg);
    mixC(a[9], b[9], t, out.water);
    // 陰天與雨天：天空、天光、陽光往灰色混（夜晚混得少一點，避免整片泛灰）
    const g = weather.gray * (1 - lerpN(a[8], b[8], t) * 0.5);
    if (g > 0) for (const c of [out.top, out.horizon, out.hs, out.sun]) c.lerp(grayW, g);
    const lerp = (k) => a[k] + (b[k] - a[k]) * t;
    return { sunI: lerp(4) * weather.dim, hemiI: lerp(7) * (1 - (1 - weather.dim) * 0.45), night: lerp(8) };
  }

  function setTime(min, sea) {
    state.minutes = ((min % 1440) + 1440) % 1440;
    const k = sample(state.minutes);
    state.night = k.night;
    const u = sky.material.uniforms;
    u.uTop.value.copy(out.top);
    u.uHorizon.value.copy(out.horizon);
    u.uSun.value.copy(out.sun);
    u.uNight.value = k.night;
    scene.fog.color.copy(out.horizon);
    hemi.color.copy(out.hs);
    hemi.groundColor.copy(out.hg);
    baseHemi = k.hemiI;
    hemi.intensity = baseHemi * (1 + flash);
    sun.color.copy(out.sun);
    baseSun = k.sunI;
    sun.intensity = baseSun * (1 + flash * 0.5);
    fill.intensity = ENV.fill.intensity * (1 - k.night * 0.5);

    // 太陽方位：先量化到 10 分鐘；太陽永遠在鏡頭這一側的上方
    const q = Math.round(state.minutes / ENV.sunQuantize) * ENV.sunQuantize;
    const t = Math.min(1, Math.max(0, (q - 360) / 720));
    const az = Math.PI * (0.15 + 0.7 * t);
    const el = 0.35 + Math.sin(t * Math.PI) * 0.75;
    sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), 0.55 * Math.cos(el) + 0.35).normalize();
    u.uSunDir.value.copy(sunDir);

    if (sea) {
      const w = weather.sea;
      sea.mat.uniforms.uTint.value.set((out.water.r / noonWater.r) * w, (out.water.g / noonWater.g) * w, (out.water.b / noonWater.b) * w);
      sea.mat.uniforms.uNight.value = k.night;
    }
    return k;
  }

  // 陰影相機跟著目前視野：中心在鏡頭 target，範圍隨距離縮放
  function follow(camera, target) {
    const dist = camera.position.distanceTo(target);
    sky.position.copy(camera.position);
    const half = Math.min(ENV.shadow.maxHalf, Math.max(ENV.shadow.minHalf, dist * ENV.shadow.distK));
    sun.target.position.copy(target);
    sun.position.copy(target).addScaledVector(sunDir, ENV.sunDistance);
    const cam = sun.shadow.camera;
    cam.left = cam.bottom = -half;
    cam.right = cam.top = half;
    cam.near = 1;
    cam.far = ENV.sunDistance * 2 + 50;
    cam.updateProjectionMatrix();
    sun.target.updateMatrixWorld();
    const F = ENV.fog;
    scene.fog.near = dist * F.nearK + F.nearAdd;
    scene.fog.far = dist * F.farK + F.farAdd;
  }

  // 天氣修正：設定後由呼叫端重新 setTime 套用
  function setWeather(w) {
    Object.assign(weather, w);
  }
  // 雷雨閃光：k 為 0 至 1（只改光強，不重算日夜）
  function setFlash(k) {
    flash = k;
    hemi.intensity = baseHemi * (1 + flash);
    sun.intensity = baseSun * (1 + flash * 0.5);
  }

  return { sky, sun, hemi, fill, state, setTime, follow, setWeather, setFlash };
}
