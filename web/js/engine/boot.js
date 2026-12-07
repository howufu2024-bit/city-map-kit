// 引擎啟動：載入資料、組場景（地形、浮島、海、環境、名牌、鏡頭）與主迴圈；
// 站台內容（道路、軌道、內容項目、介面）全部由模組（engine/registry.js）以掛鉤提供。
// 生命週期與掛鉤派送順序見 doc/plan-phase2-engine-split-20261127.md 第三節。
import * as THREE from "three";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { CAMERA, NAV, RENDER, SEA, TERRAIN, FLOAT, ENGINE_LABELS as LABELS } from "./params.js";
import { loadData } from "./geo.js";
import { buildTerrain } from "./terrain.js";
import { createFloat } from "./float.js";
import { buildSea } from "./water.js";
import { createEnvironment, taipeiMinutes } from "./env.js";
import { createLabels } from "./labels.js";
import { buildDecor } from "./decor.js";
import { createNav } from "./nav.js";
import { createItems } from "./items.js";
import { tr, applyStatic } from "./lang.js";
import { placeList, createFocus, createGuide } from "../guide.js";
import { readyOrderOf } from "./registry.js";

document.documentElement.dataset.boot = "1";
applyStatic();

const MOBILE = matchMedia(RENDER.mobileQuery).matches || matchMedia("(pointer: coarse)").matches;
const STILL = matchMedia("(prefers-reduced-motion: reduce)");
// 浮島頂面的平均高度：鏡頭 target、全景構圖都以這個高度為地面
const GROUND_Y = TERRAIN.top + FLOAT.lift + FLOAT.vary / 2;
const nextFrame = () => new Promise((r) => setTimeout(r, 16));

// 解析度上限（動態解析度的回升上限，也是初始值）
const maxPixelRatio = () => Math.min(window.devicePixelRatio || 1, MOBILE ? RENDER.pixelRatioMobile : RENDER.pixelRatio);

function createRenderer(stage) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: "high-performance", preserveDrawingBuffer: true });
  } catch {
    throw new Error("這台裝置或瀏覽器無法啟用 WebGL，請換用新版 Chrome、Edge 或 Safari。");
  }
  renderer.setPixelRatio(maxPixelRatio());
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = RENDER.exposure;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // 陰影貼圖不逐幀更新：frame() 在陰影相機改變或超過 RENDER.shadowIntervalMs 時才設 needsUpdate
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  stage.appendChild(renderer.domElement);
  // context lost 超過等待時間仍未恢復時，由 fallback.js 提示改看文字版
  if (window.khFallback) window.khFallback.watchContext(renderer.domElement);
  return renderer;
}

// 全景構圖（俯角 NAV.polarFar、預設方位角）：群島各島外框投影後的寬度，佔「可用區域」寬度的 CAMERA.homeFill，
// 可用區域 = 畫面扣掉品牌卡、工具列、時段 HUD 與小地圖（safe，px）。寬度填滿時若群島超出整個畫面上下緣，改以高度為準。
// 決定距離後，沿畫面左右與前後方向移動 target，讓群島外接框置中於可用區域（上下放不下時夾在畫面內）。
function homeView(camera, pts, safe, az, w, h, fill = CAMERA.homeFill) {
  const polar = NAV.polarFar;
  const dir = new THREE.Vector3(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az));
  const fwd = new THREE.Vector3(-dir.x, 0, -dir.z).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const L = -1 + (2 * safe.left) / w;
  const R = 1 - (2 * safe.right) / w;
  const B = -1 + (2 * safe.bottom) / h;
  const T = 1 - (2 * safe.top) / h;
  const wantW = (R - L) * fill;
  const maxH = 2 - (4 * CAMERA.overflowPad) / h;
  const target = pts.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(pts.length);
  const probe = camera.clone();
  const v = new THREE.Vector3();
  const span = (t, d) => {
    probe.position.copy(t).addScaledVector(dir, d);
    probe.lookAt(t);
    probe.updateMatrixWorld();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const c of pts) {
      v.copy(c).project(probe);
      minX = Math.min(minX, v.x);
      maxX = Math.max(maxX, v.x);
      minY = Math.min(minY, v.y);
      maxY = Math.max(maxY, v.y);
    }
    return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
  };
  // 寬度或高度隨距離單調遞減：二分搜尋讓 key 等於 want 的距離
  const solve = (t, key, want) => {
    let lo = 10;
    let hi = 6000;
    for (let i = 0; i < 44; i++) {
      const m = (lo + hi) / 2;
      if (span(t, m)[key] > want) lo = m;
      else hi = m;
    }
    return hi;
  };
  let dist = 400;
  for (let iter = 0; iter < 6; iter++) {
    dist = solve(target, "w", wantW);
    if (span(target, dist).h > maxH) dist = solve(target, "h", maxH);
    // 城市可指定全景距離下限（CITY.camera.homeMinDist，由 config.js 寫入 CAMERA）：讓全景維持在島名牌的顯示距離以上；缺省不啟用
    if (CAMERA.homeMinDist) dist = Math.max(dist, CAMERA.homeMinDist);
    const s0 = span(target, dist);
    const sx = span(target.clone().add(right), dist);
    const sz = span(target.clone().add(fwd), dist);
    const wantX = (L + R) / 2;
    const half = s0.h / 2;
    const wantY = Math.min(1 - (2 * CAMERA.overflowPad) / h - half, Math.max(-1 + (2 * CAMERA.overflowPad) / h + half, (B + T) / 2));
    const kx = sx.cx - s0.cx;
    const ky = sz.cy - s0.cy;
    if (Math.abs(kx) > 1e-9) target.addScaledVector(right, (wantX - s0.cx) / kx);
    if (Math.abs(ky) > 1e-9) target.addScaledVector(fwd, (wantY - s0.cy) / ky);
  }
  return { target, pos: target.clone().addScaledVector(dir, dist), dist };
}

// 全景構圖用的取樣點：每座島外框（核心島、外圍區域島，加上退出區域島的獨立小島）約每 step 點取一點，高度取浮島頂面的平均高度
function outlinePoints(scene0, step = 6) {
  const out = [];
  const rings = [...scene0.islands.flatMap((d) => d.polys.map((p) => p[0])), ...(scene0.satellites ?? []).map((s) => s.rings[0])];
  for (const r of rings) for (let i = 0; i < r.length; i += step) out.push(new THREE.Vector3(r[i][0], GROUND_Y, r[i][1]));
  return out;
}

// 多邊形面積（外環減內環，世界單位平方）：區名牌依島在螢幕上的面積排序
function ringArea(ring) {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}
const polyArea = (rings) => ringArea(rings[0]) - rings.slice(1).reduce((n, r) => n + ringArea(r), 0);

export async function boot(opts) {
  const { site, shell, dataFiles, presets, modules } = opts;
  const { setLoading, hideLoading } = shell;
  const params = new URLSearchParams(location.search);
  const readyMods = readyOrderOf(modules);
  const runtime = []; // 模組在執行中登錄的逐幀與時段掛鉤（ctx.addRuntime）
  let currentModule = null;
  const eachModule = async (hook, fn) => {
    for (const m of modules) {
      if (typeof m[hook] !== "function") continue;
      currentModule = m;
      await fn(m, m[hook].bind(m));
    }
    currentModule = null;
  };
  const message = (key, fallback) => modules.map((m) => m.messages?.[key]).filter(Boolean).pop() ?? fallback;
  const ctx = {
    site,
    params,
    modules,
    services: new Map(),
    anim: { time: 0, dt: 0 },
    lodLayer: "mid",
    views: {},
    tapThrough: null,
    still: STILL,
    mobile: MOBILE,
    groundY: GROUND_Y,
    nextFrame,
    setLoading,
    addRuntime: (h) => runtime.push(Object.assign(h, { module: currentModule })),
  };

  setLoading(tr("正在讀取地形資料…", "Loading terrain…"));
  // 各模組在這裡同步送出自己的檔案請求（不得 await），之後在自己的掛鉤內取用
  await eachModule("preload", (m, f) => f(ctx));
  const data = await loadData(dataFiles, (done, total) => setLoading(tr(`正在讀取地形資料…（${done} / ${total}）`, `Loading terrain… (${done} / ${total})`)));
  const items = createItems(data.items);
  ctx.data = data;
  ctx.items = items;
  const scene0 = data.scene;
  setLoading(tr("正在捏陸地與港口…", "Shaping land and harbor…"));
  await nextFrame();

  const stage = document.getElementById("stage");
  const renderer = createRenderer(stage);
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.domElement.id = "labels";
  stage.appendChild(labelRenderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, CAMERA.near, CAMERA.far);
  const center = scene0.core.center;
  const env = createEnvironment(scene, center);
  const sea = buildSea(scene, center);
  ctx.stage = stage;
  ctx.renderer = renderer;
  ctx.labelRenderer = labelRenderer;
  ctx.scene = scene;
  ctx.camera = camera;
  ctx.env = env;
  ctx.sea = sea;
  // 模組先登錄世界資料（例如名稱表）並回報小丘要避開的點
  const avoid = [];
  await eachModule("onWorldStart", async (m, f) => {
    const r = await f(ctx);
    if (r?.avoid) avoid.push(...r.avoid);
  });
  const terrain = buildTerrain(scene, scene0, avoid);
  // 浮島：核心 6 座島加外圍 5 座區域島（再加退出區域島的獨立小島，目前沒有），同一座島的各區一起浮動
  const satellites = scene0.satellites ?? [];
  const float = createFloat(scene0.islands.length + satellites.length);
  ctx.terrain = terrain;
  ctx.float = float;
  ctx.satellites = satellites;
  setLoading(message("world", tr("正在鋪設地面細節…", "Laying out the ground…")));
  await nextFrame();
  // 道路取所在區的頂面色再提亮一階（同一座島各區底色不同）
  const districtColor = new Map([...scene0.districts, ...satellites].map((d) => [d.name, new THREE.Color(TERRAIN.palette[d.color % TERRAIN.palette.length])]));
  ctx.districtColor = (name) => districtColor.get(name);
  const worldLabels = [];
  let keepout = null;
  await eachModule("onWorld", async (m, f) => {
    const r = await f(ctx);
    if (r?.labels) worldLabels.push(...r.labels);
    if (r?.keepout) keepout = r.keepout;
  });
  setLoading(message("decor", tr("正在種樹與蓋房子…", "Planting trees and building houses…")));
  await nextFrame();
  const decor = buildDecor(scene, data.decor, keepout);
  ctx.decor = decor;

  const labelOptions = Object.assign({}, ...modules.map((m) => m.labelOptions ?? {}));
  const labels = createLabels(scene, labelOptions);
  ctx.labels = labels;
  // 名牌分兩層：全景距離（LABELS.islandNear 以上）顯示 11 座島（核心 6 島加外圍 5 座區域島）的島名大字牌（附全島項目數）；
  // 拉近後改顯示各區的區名小字牌（附該區項目數）。area 給名牌依螢幕面積排序。退出區域島的獨立小島（目前沒有）只有區名牌
  const regionCount = new Map(items.regions.map((r) => [r.name, r.count]));
  for (const g of scene0.islands) {
    const area = g.polys.reduce((n, rings) => n + polyArea(rings), 0);
    labels.add({ kind: "district", cls: "isle", always: true, text: g.name, color: g.color, isl: g.isl, count: g.districts.reduce((n, k) => n + (regionCount.get(k) ?? 0), 0), members: g.districts, area, outline: g.polys.map((p) => p[0]), pos: new THREE.Vector3(g.label[0], TERRAIN.top + 0.8, g.label[1]), minDist: LABELS.islandNear });
  }
  for (const d of scene0.districts) {
    const area = d.polys.reduce((n, rings) => n + polyArea(rings), 0);
    labels.add({ kind: "district", cls: "sub", text: d.name, color: d.color, isl: d.isl, count: regionCount.get(d.name), area, pos: new THREE.Vector3(d.label[0], TERRAIN.top + 0.5, d.label[1]), minDist: LABELS.districtMinDist, maxDist: LABELS.islandNear });
  }
  for (const s of terrain.satellites) {
    labels.add({ kind: "satellite", text: s.name, color: s.color, isl: s.isl, count: regionCount.get(s.name), area: polyArea(s.rings), pos: new THREE.Vector3(s.label[0], s.top + 0.9, s.label[1]), minDist: 30 });
  }
  for (const l of worldLabels) labels.add(l);

  // ── 鏡頭與控制 ──
  // 全景範圍：scene.core.bounds 只含核心 6 島，要再加上外圍區域島的外框（與退出區域島的獨立小島）
  const viewBounds = scene0.islands
    .filter((g) => g.kind === "region")
    .flatMap((g) => g.polys.map((p) => p[0]))
    .concat(satellites.map((s) => s.rings[0]))
    .reduce((b, ring) => ring.reduce((c, [x, z]) => [Math.min(c[0], x), Math.min(c[1], z), Math.max(c[2], x), Math.max(c[3], z)], b), scene0.core.bounds.slice());
  const [bx0, bz0, bx1, bz1] = viewBounds;
  const pad = CAMERA.targetPad;
  const limit = new THREE.Box3(new THREE.Vector3(bx0 - pad, GROUND_Y, bz0 - pad), new THREE.Vector3(bx1 + pad, GROUND_Y, bz1 + pad));
  const placeOrder = modules.reduce((o, m) => (m.placeOrder ? m.placeOrder : o), null);
  const places = placeList(scene0, placeOrder);
  const focusAt = createFocus(places, float);
  const nav = createNav({ camera, dom: stage, limit, focusAt });
  const homeAz = Math.atan2(CAMERA.homeDir[0], CAMERA.homeDir[2]);
  const homePts = outlinePoints(scene0);

  let home = null;
  let guide = null;
  let dirty = true;
  const markDirty = () => (dirty = true);
  let portrait = false;

  function resize() {
    const w = stage.clientWidth || window.innerWidth;
    const h = stage.clientHeight || window.innerHeight;
    renderer.setSize(w, h);
    labelRenderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    // 全景：群島寬度填滿可用區域的 homeFill；手機版的可用區域另計（小地圖與時段 HUD 在下方）
    portrait = w / h < 0.8;
    const phone = MOBILE || w <= 800;
    home = homeView(camera, homePts, phone ? CAMERA.homeSafeMobile : CAMERA.homeSafe, homeAz, w, h, phone ? CAMERA.homeFillMobile : CAMERA.homeFill);
    // 全景距離可能超過預設上限，放寬上限讓全景仍然拉得到
    nav.setHome({ az: homeAz, far: home.dist, max: Math.max(CAMERA.maxDist, home.dist * 1.05) });
    limit.expandByPoint(home.target);
    if (guide) guide.resize();
    nav.apply();
    markDirty();
  }
  resize();
  nav.jump({ target: home.target, dist: home.dist, az: homeAz });
  new ResizeObserver(resize).observe(stage);
  ctx.limit = limit;
  ctx.places = places;
  ctx.focusAt = focusAt;
  ctx.nav = nav;
  ctx.viewBounds = viewBounds;
  ctx.home = () => home;
  ctx.homeAz = homeAz;
  ctx.markDirty = markDirty;
  ctx.isPortrait = () => portrait;
  // 時段：?time= 指定時刻（HH:MM、時段按鈕的值、0 至 1439 的分鐘數，或 live）；各模組的時段掛鉤在 onTime
  let mode = parseTime(params.get("time"), presets);
  let shownMinute = -1;
  function applyTime(force) {
    const min = mode === "live" ? taipeiMinutes() : Number(mode);
    if (!force && min === shownMinute) return;
    shownMinute = min;
    const k = env.setTime(min, sea);
    terrain.setNight(k.night);
    decor.setNight(k.night);
    for (const h of runtime) h.onTime?.(min, k, mode);
    markDirty();
  }
  ctx.time = {
    get mode() {
      return mode;
    },
    apply: applyTime,
    set(m) {
      mode = m;
      applyTime(true);
    },
  };
  // 模組在相機建好之後登錄導覽的選用項（例如額外的導覽鈕）
  const camOpts = {};
  await eachModule("onCamera", async (m, f) => {
    const r = await f(ctx);
    if (r?.guide) Object.assign(camOpts, r.guide);
  });
  guide = createGuide({ onStamp: camOpts.onStamp ?? null, places, nav, camera, float, viewBounds, getHome: () => home, fit: () => (portrait ? NAV.districtFitMobile : NAV.districtFit) });
  ctx.guide = guide;
  // 觸控時名牌的點擊區比可見矩形大（labels.js 的 hitZones 補到 44 px）：點在延伸出來的部分時，先看模組有沒有登錄 tapThrough
  // （例如點到角色、載具），有就交給它，沒有才當成點名牌；點在名牌可見矩形內（以及鍵盤觸發的 click，detail 為 0）一律是名牌
  function labelTap(it, e, go) {
    const r = it.el.getBoundingClientRect();
    const inside = e.detail === 0 || (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
    if (!inside && ctx.tapThrough?.(e.clientX, e.clientY)) return;
    go();
  }
  ctx.labelTap = labelTap;
  const nameOf = labelOptions.nameOf ?? ((t) => t);
  // 島名牌、區名牌：點一下飛到整座島或該區
  for (const it of labels.items) {
    if (it.kind !== "district" && it.kind !== "satellite") continue;
    const d = places.byName.get(it.text);
    if (!d) continue;
    it.el.classList.add("lb-link");
    it.el.setAttribute("role", "button");
    it.el.title = tr(`飛到${d.name}`, `Fly to ${nameOf(d.name, true)}`);
    it.el.addEventListener("click", (e) =>
      labelTap(it, e, () => {
        guide.flyTo(d);
        markDirty();
      }),
    );
  }

  // 模組的場景內容（介面、內容項目層、角色、天氣等）在這裡建立；掛鉤內可用 ctx.addRuntime 登錄逐幀與時段掛鉤
  await eachModule("onSceneReady", (m, f) => f(ctx));

  setInterval(() => mode === "live" && applyTime(false), 1000);

  // ── 浮動：每座島不同相位上下浮動，以 FLOAT.fps 更新；prefers-reduced-motion 時停在基準高度 ──
  let floatAcc = Infinity;
  STILL.addEventListener("change", () => {
    float.update(0, 0);
    labels.float(float.Y);
    floatAcc = Infinity;
    markDirty();
  });
  // ── 主迴圈：互動、飛行、時間變化才 render；動物、列車、浮動以 RENDER.animFps 為上限持續更新（分頁在背景時暫停）；
  // prefers-reduced-motion 時浮島停在基準高度、動物停在原位、列車每 TRAINS.stillStep 秒跳一次位置 ──
  const clock = new THREE.Clock();
  let idle = 0;
  let animAcc = 0;
  const anim = ctx.anim;
  document.addEventListener("visibilitychange", () => {
    clock.getDelta();
    markDirty();
  });
  // 陰影更新：太陽位置或陰影相機範圍改變（跟著鏡頭 target 與距離）時立刻更新，其餘（動物、列車、雲、浮動）每 RENDER.shadowIntervalMs 一次
  let shadowKey = "";
  let shadowAt = -Infinity;
  function updateShadow(now) {
    const sun = env.sun;
    const p = sun.position;
    const t = sun.target.position;
    // 太陽方向（位置減 target）、target 水平位置與範圍；target 高度會隨島浮動，不列入
    const key = `${(p.x - t.x).toFixed(2)},${(p.y - t.y).toFixed(2)},${(p.z - t.z).toFixed(2)},${t.x.toFixed(2)},${t.z.toFixed(2)},${sun.shadow.camera.right.toFixed(2)}`;
    if (key === shadowKey && now - shadowAt < RENDER.shadowIntervalMs) return;
    shadowKey = key;
    shadowAt = now;
    renderer.shadowMap.needsUpdate = true;
  }
  // 動態解析度：只統計「連續兩幀都 render」的幀間隔（靜置或只跑動畫節拍時 fps 不代表負載）
  let ratio = maxPixelRatio();
  let prevRendered = false;
  const perf = { start: 0, frames: 0, time: 0, low: 0, high: 0, quiet: 0, holdUntil: 0 };
  function adaptRatio(rawDt, now) {
    if (now < perf.quiet) return;
    if (!perf.start) perf.start = now;
    perf.frames++;
    perf.time += rawDt;
    if (now - perf.start < RENDER.adaptWindowMs) return;
    const fps = perf.frames >= RENDER.adaptMinFrames ? perf.frames / perf.time : 0;
    perf.start = 0;
    perf.frames = 0;
    perf.time = 0;
    if (!fps) return;
    const max = maxPixelRatio();
    perf.low = fps < RENDER.adaptLowFps ? perf.low + 1 : 0;
    perf.high = fps > RENDER.adaptHighFps ? perf.high + 1 : 0;
    let next = ratio;
    if (perf.low >= RENDER.adaptDownWindows && ratio > 1) {
      next = Math.max(1, ratio - RENDER.adaptStep);
      perf.holdUntil = now + RENDER.adaptHoldMs;
    } else if (perf.high >= RENDER.adaptUpWindows && ratio < max && now >= perf.holdUntil) next = Math.min(max, ratio + RENDER.adaptStep);
    if (next === ratio) return;
    ratio = next;
    perf.low = perf.high = 0;
    perf.quiet = now + RENDER.adaptCooldownMs;
    renderer.setPixelRatio(ratio);
  }
  function frame() {
    requestAnimationFrame(frame);
    const rawDt = clock.getDelta();
    const dt = Math.min(RENDER.maxDt, rawDt);
    if (document.hidden) {
      prevRendered = false;
      return;
    }
    for (const h of runtime) if (h.onFrameStart?.(rawDt)) dirty = true;
    if (float.step(rawDt * 1000)) {
      labels.float(float.Y);
      labels.sink(float.ease, FLOAT.sink.labelOpacity);
      dirty = true;
      if (!float.moving()) for (const h of runtime) h.onFloatSettled?.();
    }
    floatAcc += dt;
    animAcc += dt;
    if (animAcc >= 1 / RENDER.animFps) {
      const still = STILL.matches;
      if (!still) {
        anim.time += animAcc;
        anim.dt += animAcc;
        if (floatAcc >= 1 / FLOAT.fps) {
          floatAcc = 0;
          float.update(clock.elapsedTime, FLOAT.amplitude);
          labels.float(float.Y);
        }
        decor.tick(clock.elapsedTime);
        for (const h of runtime) h.onTick?.(clock.elapsedTime);
        dirty = true;
      }
      animAcc = 0;
      for (const h of runtime) if (h.onTickAlways?.(still)) dirty = true;
    }
    if (nav.update(dt)) dirty = true;
    idle += dt;
    if (idle > 1 / SEA.idleFps) dirty = true;
    if (!dirty) {
      prevRendered = false;
      return;
    }
    idle = 0;
    dirty = false;

    const dist = camera.position.distanceTo(nav.target);
    for (const h of runtime) h.onBeforeRender?.(dist);
    anim.dt = 0;
    env.follow(camera, nav.target);
    camera.updateMatrixWorld();
    for (const h of runtime) h.onCameraReady?.(dist);
    decor.setLod(ctx.lodLayer);
    decor.setDistance(dist);
    sea.mat.uniforms.uTime.value = clock.elapsedTime;
    terrain.tick(STILL.matches ? 0 : clock.elapsedTime);
    updateShadow(performance.now());
    renderer.render(scene, camera);
    if (prevRendered) adaptRatio(rawDt, performance.now());
    prevRendered = true;
    labelRenderer.render(scene, camera);
    for (const h of runtime) h.onAfterRender?.();
    labels.layout(camera, dist, renderer.domElement.clientWidth, renderer.domElement.clientHeight, ctx.lodLayer, guide.current?.isl);
    guide.update(focusAt(nav.target.x, nav.target.z));
    guide.draw();
  }
  // ?debug=1：把相機與場景物件掛到 window.__kh，供驗收腳本量測（不影響一般使用）；欄位組成由模組以 ctx.exposeDebug 決定
  if (params.get("debug") === "1") {
    const base = { float, labels, scene, renderer, camera, nav, THREE, home: () => home, limit };
    window.__kh = ctx.exposeDebug ? ctx.exposeDebug(base) : base;
  }
  labels.watch(document.getElementById("app"), markDirty);
  frame();
  hideLoading();
  // 就緒：依模組的 readyOrder 派送 onReady（靜態掛鉤與執行中登錄的掛鉤）
  for (const m of readyMods) {
    currentModule = m;
    if (typeof m.onReady === "function") await m.onReady(ctx);
    for (const h of runtime) if (h.module === m) await h.onReady?.(ctx);
  }
  currentModule = null;
  // ?view=預設名稱 或 ?view=x,z,距離[,方位角度]：直接把鏡頭放在世界座標上（預設名稱由模組以 ctx.views 提供，例如機場）
  const view = params.get("view");
  if (view) {
    const [vx, vz, vd, va] = ctx.views[view] ? ctx.views[view]() : view.split(",").map(Number);
    if ([vx, vz, vd].every(Number.isFinite)) nav.jump({ target: new THREE.Vector3(vx, GROUND_Y, vz), dist: vd, az: Number.isFinite(va) ? (va * Math.PI) / 180 : undefined });
  }
}

// ?time= 的值轉成時段模式：live、時段按鈕的值，或分鐘數字串（非即時，停在該時刻）
function parseTime(v, presets) {
  if (!v || v === "live") return "live";
  if (presets.some((t) => t.id === v)) return v;
  const hm = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (hm && Number(hm[1]) < 24 && Number(hm[2]) < 60) return String(Number(hm[1]) * 60 + Number(hm[2]));
  if (/^\d{1,4}$/.test(v) && Number(v) < 1440) return String(Number(v));
  return "live";
}
