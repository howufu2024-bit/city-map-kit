// 推薦路線（docs/STAGE4-SPEC.md 第二節）：沿路網的折線（route-core.js）做成 TubeGeometry，ShaderMaterial 畫流動虛線，
// 頂點依所屬浮島（或橋兩端的島）的高度抬升，跟著島上下浮動。預設隱藏；選取路線時顯示該條、停靠點編號牌、導遊動物；
// HUD「路線」開關可一次顯示全部路線（未選取的路線變細變淡）。每條路線一個 mesh，第一次顯示時才建立。
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { ROUTE, ROADS, RAIL, TERRAIN } from "./config.js";
import { createNet } from "./walk-core.js";
import { buildRoute, createRouteGraph } from "./route-core.js";
import { islandY, MAX_ISLANDS } from "./engine/float.js";
import { tr, EN } from "./i18n.js";
import { clusterPins, placePanel } from "./route-pins-core.js";

const VERT = `attribute vec3 aFloat;
uniform float uIslandY[${MAX_ISLANDS}];
uniform float uGrow;
varying vec2 vUv;
varying vec3 vN;
void main() {
  float lift = mix(uIslandY[int(aFloat.x + 0.5)], uIslandY[int(aFloat.y + 0.5)], aFloat.z);
  vec3 p = position + normal * uGrow;
  p.y += lift;
  vUv = uv;
  vN = normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;
const FRAG = `uniform vec3 uColor;
uniform vec3 uGap;
uniform float uTime;
uniform float uLen;
uniform float uDash;
uniform float uFlow;
uniform float uGapK;
uniform float uMix;
varying vec2 vUv;
varying vec3 vN;
void main() {
  float u = vUv.x * uLen * uDash - uTime * uFlow;
  vec3 base = fract(u) > uGapK ? uGap : uColor;
  base = mix(base, uGap, uMix);
  float shade = 0.72 + 0.28 * clamp(vN.y * 0.5 + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(base * shade, 1.0);
  #include <colorspace_fragment>
}`;

// 拱橋橋面高度（與 geo.js archBridgeGeometry、walk-core.js archTop 相同的弧線）
function deckY(p) {
  if (p.kind === "ferry") return TERRAIN.top + ROUTE.ferryY;
  if (p.kind !== "bridge") return TERRAIN.top;
  const rail = p.deck === "rail";
  const base = rail ? RAIL.y - RAIL.radius : TERRAIN.top + 0.02;
  const rise = Math.min(rail ? 0.9 : 1.2, 0.18 + p.span * 0.06);
  return base + Math.sin(Math.PI * p.bt) * rise + (rail ? RAIL.bridge.thick : ROADS.bridge.thick) / 2;
}

// 兩個折線點的浮島插值換成同一組 (a, b)：島上的點 (C, C, 0) 接在橋 (A, B) 旁時，改寫成 (A, B, 0 或 1)
function pairOf(p, q) {
  if (p.a === q.a && p.b === q.b) return [p, q];
  const conv = (s, o) => (s.a !== s.b || o.a === o.b ? s : s.a === o.b ? { a: o.a, b: o.b, t: 1 } : s.a === o.a ? { a: o.a, b: o.b, t: 0 } : s);
  return [conv(p, q), conv(q, p)];
}

// ── 編號牌重疊處理：以螢幕座標偵測，重疊的牌合併成一顆「1・2」或「3–5」的合併牌（純函式在 route-pins-core.js）。
//    不選「錯開加引線」的理由：一日行程十站擠在同一街區時，引線會互相交叉並蓋住路線；合併牌保留順序資訊，
//    拉近鏡頭後自動分開。位置用 CSS 個別屬性 translate 偏移，不碰 CSS2DRenderer 寫在外層的 transform，也不用 scale。
//    站點清單是 #app 層的 fixed 面板（不在 CSS2D 圖層內，才不會被 HUD、工具列蓋住）。

export function createRoutes({ scene, routes, walknet, bridges, pois, onPick }) {
  const group = new THREE.Group();
  group.name = "routes";
  scene.add(group);
  let G = null;
  const built = new Map();
  let selected = null;
  let showAll = false;
  let time = 0;
  let scale = 1;
  const _v = new THREE.Vector3();
  // 取得每顆可見編號牌的螢幕座標並分群；結果記在 b.prev 當作下一幀的遲滯依據
  function layoutPins(b, rend, cam) {
    const { width: W, height: H } = rend.getSize();
    const items = [];
    b.pins.forEach((o, i) => {
      if (!o.visible) return;
      _v.copy(o.position).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
      if (_v.z < -1 || _v.z > 1) return;
      items.push({ i, x: _v.x * (W / 2) + W / 2, y: -_v.y * (H / 2) + H / 2 });
    });
    const lay = clusterPins(items, b.prev, coarse());
    b.prev = new Map([...lay].map(([i, L]) => [i, L.ids.length > 1 ? L.lead : -1 - i]));
    return lay;
  }
  // 觸控裝置（粗略指標）：合併判斷改用 44 px 觸控範圍，確保觸控區不重疊
  const coarse = () => !!window.matchMedia?.("(pointer: coarse)").matches;
  // 合併牌的站點清單：#app 層的 fixed 面板（z-index 高於 HUD、工具列、卡片），位置依合併牌的螢幕矩形計算，
  // 避開 ROUTE.avoid（手機用 ROUTE.avoidMobile，與 main.js 的 avoidChrome 同一份設定）。開啟期間相機移動或縮放（牌的位置變動）就直接關閉。
  const panel = document.createElement("div");
  panel.className = "rt-pop";
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", tr("合併的站點", "Merged stops"));
  panel.hidden = true;
  document.getElementById("app")?.append(panel) ?? document.body.append(panel);
  let openPin = null; // { el, rect, raf }
  function closePops(refocus = false) {
    if (!openPin) return;
    const { el, raf } = openPin;
    cancelAnimationFrame(raf);
    openPin = null;
    panel.hidden = true;
    panel.replaceChildren();
    el.setAttribute("aria-expanded", "false");
    if (refocus && el.isConnected) el.focus({ preventScroll: true });
  }
  function openPops(el, items) {
    closePops();
    panel.replaceChildren(...items);
    panel.hidden = false;
    const mobile = window.matchMedia?.("(max-width: 800px)").matches;
    const avoid = [];
    for (const sel of mobile ? ROUTE.avoidMobile : ROUTE.avoid) {
      for (const n of document.querySelectorAll(sel)) {
        if (n === panel || el.closest(sel) === n) continue;
        const q = n.getBoundingClientRect();
        if (q.width > 0 && q.height > 0) avoid.push({ l: q.left, t: q.top, r: q.right, b: q.bottom });
      }
    }
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    panel.style.maxHeight = `${vh - 16}px`;
    panel.style.left = "0px";
    panel.style.top = "0px";
    const pr = panel.getBoundingClientRect();
    const rc = el.getBoundingClientRect();
    const hitbox = { l: rc.left - (coarse() ? 10 : 0), t: rc.top - (coarse() ? 10 : 0), r: rc.right + (coarse() ? 10 : 0), b: rc.bottom + (coarse() ? 10 : 0) };
    const pos = placePanel(hitbox, { w: pr.width, h: pr.height }, { w: vw, h: vh }, avoid, ROUTE.avoidGap + 2);
    panel.style.left = `${pos.x}px`;
    panel.style.top = `${pos.y}px`;
    el.setAttribute("aria-expanded", "true");
    openPin = { el, rect: rc, raf: 0 };
    const watch = () => {
      if (!openPin) return;
      const q = el.getBoundingClientRect();
      if (!el.isConnected || q.width === 0 || el.dataset.merged !== "1" || Math.abs(q.left - openPin.rect.left) > 14 || Math.abs(q.top - openPin.rect.top) > 14) {
        closePops();
        return;
      }
      openPin.raf = requestAnimationFrame(watch);
    };
    openPin.raf = requestAnimationFrame(watch);
    panel.querySelector("button")?.focus({ preventScroll: true });
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (openPin && !e.target.closest?.(".rt-pop") && !e.target.closest?.(".rt-pin")) closePops();
    },
    true
  );
  document.addEventListener("keydown", (e) => e.key === "Escape" && openPin && closePops(true));

  // 第一次需要時才建路網與折線（約數十毫秒）
  function info(r) {
    if (built.has(r.id)) return built.get(r.id);
    G ||= createRouteGraph(createNet(walknet), bridges);
    const res = buildRoute(G, walknet, pois, r);
    const pts = res.pts;
    const v3 = pts.map((p) => new THREE.Vector3(p.x, deckY(p) + ROUTE.lift, p.z));
    // 以弦長近似弧長：每個折線點在整條路線上的比例
    const cum = [0];
    for (let i = 1; i < v3.length; i++) cum.push(cum[i - 1] + v3[i].distanceTo(v3[i - 1]));
    const total = cum[cum.length - 1] || 1;
    const frac = cum.map((c) => c / total);
    // 比例 u 的浮島插值 (a, b, t)
    const floatAt = (u, out) => {
      let k = 0;
      let hi = frac.length - 1;
      while (hi - k > 1) {
        const m = (k + hi) >> 1;
        if (frac[m] <= u) k = m;
        else hi = m;
      }
      const span = frac[k + 1] - frac[k] || 1;
      const f = Math.min(1, Math.max(0, (u - frac[k]) / span));
      const [p, q] = pairOf(pts[k], pts[Math.min(k + 1, pts.length - 1)]);
      out[0] = p.a;
      out[1] = p.b;
      out[2] = p.t + (q.t - p.t) * f;
      if (p.a !== q.a || p.b !== q.b) {
        const src = f < 0.5 ? p : q;
        out[0] = src.a;
        out[1] = src.b;
        out[2] = src.t;
      }
      return out;
    };
    const curve = new THREE.CatmullRomCurve3(v3, false, "centripetal");
    const segments = Math.min(ROUTE.maxSegments, Math.max(64, Math.round(total * ROUTE.perUnit)));
    const geo = new THREE.TubeGeometry(curve, segments, ROUTE.radius, ROUTE.radial, false);
    const ring = ROUTE.radial + 1;
    const fl = new Float32Array(geo.getAttribute("position").count * 3);
    const tmp = [0, 0, 0];
    for (let i = 0; i <= segments; i++) {
      floatAt(i / segments, tmp);
      for (let j = 0; j < ring; j++) fl.set(tmp, (i * ring + j) * 3);
    }
    geo.setAttribute("aFloat", new THREE.BufferAttribute(fl, 3));
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        uIslandY: islandY,
        uGrow: { value: 0 },
        uColor: { value: new THREE.Color(r.color) },
        uGap: { value: new THREE.Color(ROUTE.gapColor) },
        uTime: { value: 0 },
        uLen: { value: total },
        uDash: { value: ROUTE.dash },
        uFlow: { value: ROUTE.flow },
        uGapK: { value: ROUTE.gap },
        uMix: { value: 0 },
      },
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `route-${r.id}`;
    // 頂點在 shader 抬升，包圍球不準：不做視錐剔除（L-113）
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    mesh.visible = false;
    group.add(mesh);
    // 導遊用的弧長取樣表（世界座標另加浮島高度）
    const M = Math.max(200, Math.round(total * 4));
    const samples = [];
    for (let k = 0; k <= M; k++) {
      const u = k / M;
      samples.push({ p: curve.getPointAt(u), f: floatAt(u, [0, 0, 0]).slice() });
    }
    // 停靠點在路線上的比例（導遊在此停一下）與編號牌
    const stopU = res.stops.filter((s) => s.type === "poi" && s.pt >= 0).map((s) => frac[s.pt]);
    const pins = [];
    const stopInfo = [];
    const out = { pins, seen: new Set(), layout: null, prev: new Map() };
    let n = 0;
    for (const s of res.stops) {
      if (s.type !== "poi" || s.pt < 0) continue;
      n++;
      const num0 = n; // 迴圈變數 n 會繼續增加，閉包要用固定值
      const idx = num0 - 1;
      const name = pois.get(s.id)?.name ?? s.id;
      const nameEn = pois.get(s.id)?.name_en || name;
      const wrap = document.createElement("div");
      wrap.className = "rt-pinwrap";
      const el = document.createElement("button");
      el.type = "button";
      el.className = "rt-pin";
      el.style.setProperty("--rc", r.color);
      el.textContent = String(n);
      el.setAttribute("aria-label", tr(`第 ${n} 站：${name}`, `Stop ${n}: ${nameEn}`));
      wrap.append(el);
      let curIds = [];
      stopInfo.push({ n: num0, id: s.id, name, nameEn });
      const setDefault = () => {
        if (el.dataset.merged !== "1") return;
        el.dataset.merged = "0";
        el.dataset.key = "";
        el.classList.remove("merged");
        el.textContent = String(num0);
        el.setAttribute("aria-label", tr(`第 ${num0} 站：${name}`, `Stop ${num0}: ${nameEn}`));
        el.removeAttribute("aria-expanded");
        wrap.style.translate = "";
        if (openPin?.el === el) closePops();
      };
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (el.dataset.merged === "1") {
          if (openPin?.el === el) {
            closePops(true);
            return;
          }
          const items = curIds.map((i) => {
            const st = stopInfo[i];
            const b = document.createElement("button");
            b.type = "button";
            b.className = "rt-pop-item";
            const num = document.createElement("i");
            num.style.background = r.color;
            num.textContent = String(st.n);
            const label = document.createElement("span");
            label.textContent = EN ? st.nameEn : st.name;
            b.append(num, label);
            b.addEventListener("click", (ev) => {
              ev.stopPropagation();
              closePops();
              onPick(st.id);
            });
            return b;
          });
          openPops(el, items);
        } else onPick(s.id);
      });
      el.addEventListener("pointerdown", (e) => e.stopPropagation());
      const obj = new CSS2DObject(wrap);
      // CSS2DRenderer 在寫外層 transform 之前呼叫：依螢幕座標決定這顆牌是單顆、合併牌代表，還是被併入別顆而隱藏
      obj.onBeforeRender = (rend, _sc, cam) => {
        if (out.seen.has(idx)) {
          out.seen.clear();
          out.layout = null;
        }
        out.seen.add(idx);
        out.layout ||= layoutPins(out, rend, cam);
        const L = out.layout.get(idx);
        if (!L || L.ids.length === 1) {
          setDefault();
          return;
        }
        if (L.lead !== idx) {
          wrap.style.display = "none";
          setDefault();
          return;
        }
        const key = L.ids.join(",");
        if (el.dataset.merged !== "1" || el.dataset.key !== key) {
          if (openPin?.el === el) closePops();
          el.dataset.merged = "1";
          el.dataset.key = key;
          el.classList.add("merged");
          el.textContent = L.label;
          const nums = L.ids.map((i) => i + 1).join(tr("、", ", "));
          el.setAttribute("aria-label", tr(`第 ${nums} 站，共 ${L.ids.length} 站，點開看各站`, `Stops ${nums}: ${L.ids.length} stops, open the list`));
          el.setAttribute("aria-expanded", "false");
        }
        curIds = L.ids;
        wrap.style.translate = `${L.dx.toFixed(1)}px ${L.dy.toFixed(1)}px`;
      };
      obj.visible = false;
      const p = pts[s.pt];
      obj.userData = { x: p.x, z: p.z, y: deckY(p) + ROUTE.lift + 0.55, isl: p.a };
      group.add(obj);
      pins.push(obj);
    }
    Object.assign(out, { route: r, res, mesh, mat, total, samples, stopU, frame: v3.map((v, i) => ({ x: v.x, y: v.y, z: v.z, isl: pts[i].a })) });
    built.set(r.id, out);
    return out;
  }

  function sync() {
    for (const r of routes) {
      // 「顯示全部路線」只含推薦路線；一日行程（r.day）涵蓋郊區長途、使用者行程（r.user）是個人或分享的，只在選取時顯示
      const on = (showAll && !r.day && !r.user) || (selected && selected.id === r.id);
      if (!on && !built.has(r.id)) continue;
      const b = info(r);
      b.mesh.visible = on;
      const dim = showAll && selected && selected.id !== r.id;
      b.mat.uniforms.uMix.value = dim ? ROUTE.dimMix : 0;
      b.dim = dim;
      for (const p of b.pins) p.visible = !!selected && selected.id === r.id;
      b.pins.forEach((p) => (p.element.hidden = !p.visible));
      if (!on) b.prev = new Map();
      if (!on) closePops();
    }
    group.visible = showAll || !!selected;
  }

  // 導遊：依時間走在路線上；每站停 stopPause 秒，終點停 endPause 秒後重來
  const guideRun = { t0: 0, b: null, plan: null };
  function planGuide(b) {
    const dur = Math.min(ROUTE.guideTime[1], Math.max(ROUTE.guideTime[0], b.total / 1.6));
    const legs = [];
    let at = 0;
    let u0 = 0;
    for (const u of b.stopU) {
      if (u > u0) {
        legs.push({ start: at, end: at + (u - u0) * dur, u0, u1: u });
        at += (u - u0) * dur;
      }
      legs.push({ start: at, end: at + ROUTE.stopPause, u0: u, u1: u, stop: true });
      at += ROUTE.stopPause;
      u0 = u;
    }
    if (u0 < 1) {
      legs.push({ start: at, end: at + (1 - u0) * dur, u0, u1: 1 });
      at += (1 - u0) * dur;
    }
    return { legs, cycle: at + ROUTE.endPause };
  }
  function guideAt(t, out) {
    const b = guideRun.b;
    if (!b) return false;
    const { legs, cycle } = guideRun.plan;
    const tt = (((t - guideRun.t0) % cycle) + cycle) % cycle;
    let u = 1;
    let moving = false;
    for (const l of legs) {
      if (tt < l.end) {
        const f = l.end > l.start ? (tt - l.start) / (l.end - l.start) : 1;
        u = l.u0 + (l.u1 - l.u0) * Math.max(0, f);
        moving = !l.stop;
        break;
      }
    }
    const S = b.samples;
    const x = u * (S.length - 1);
    const k = Math.min(S.length - 2, Math.floor(x));
    const f = x - k;
    const a = S[k];
    const c = S[k + 1];
    const ya = a.p.y + islandY.value[a.f[0]] + (islandY.value[a.f[1]] - islandY.value[a.f[0]]) * a.f[2];
    const yc = c.p.y + islandY.value[c.f[0]] + (islandY.value[c.f[1]] - islandY.value[c.f[0]]) * c.f[2];
    out.x = a.p.x + (c.p.x - a.p.x) * f;
    out.z = a.p.z + (c.p.z - a.p.z) * f;
    out.y = ya + (yc - ya) * f - ROUTE.lift + 0.02;
    if (moving && (Math.abs(c.p.x - a.p.x) > 1e-5 || Math.abs(c.p.z - a.p.z) > 1e-5)) out.heading = Math.atan2(c.p.x - a.p.x, c.p.z - a.p.z);
    else if (out.heading === undefined) out.heading = 0;
    out.moving = moving;
    // 在同一座島的地面上時給島編號（動物從高架軌道下方穿過時壓低身子用）；橋上、渡輪上為 undefined
    out.isl = a.f[0] === a.f[1] && c.f[0] === c.f[1] && a.f[0] === c.f[0] ? a.f[0] : undefined;
    return true;
  }

  return {
    group,
    list: routes,
    get selected() {
      return selected;
    },
    get showAll() {
      return showAll;
    },
    // 選取路線（null 取消）；回傳該路線的折線結果
    select(id, now = 0) {
      selected = routes.find((r) => r.id === id) || null;
      sync();
      if (!selected) {
        guideRun.b = null;
        return null;
      }
      const b = info(selected);
      guideRun.b = b;
      guideRun.plan = planGuide(b);
      guideRun.t0 = now;
      return b;
    },
    setShowAll(v) {
      showAll = v;
      sync();
    },
    info: (id) => info(routes.find((r) => r.id === id)),
    // 移除已建好的路線（使用者行程換內容時）：釋放折線、編號牌；呼叫端要先取消選取並自己從陣列移除
    forget(id) {
      const b = built.get(id);
      if (!b) return;
      closePops();
      if (guideRun.b === b) guideRun.b = null;
      group.remove(b.mesh, ...b.pins);
      b.mesh.geometry.dispose();
      b.mat.dispose();
      built.delete(id);
    },
    guideAt,
    // 框住整條路線用的點（含浮島高度）
    framePoints(id) {
      const b = info(routes.find((r) => r.id === id));
      return b.frame.map((p) => new THREE.Vector3(p.x, p.y + islandY.value[p.isl], p.z));
    },
    // 各停靠點編號牌的世界座標（含浮島高度與牌子抬升），框選與驗收用
    stopPoints(id) {
      const b = info(routes.find((r) => r.id === id));
      return b.pins.map((o) => new THREE.Vector3(o.userData.x, o.userData.y + islandY.value[o.userData.isl], o.userData.z));
    },
    // 每次 render 前：虛線流動、半徑依鏡頭距離加粗、編號牌跟著浮島高度
    update(t, dist) {
      if (!group.visible) return;
      time = t;
      scale = Math.min(ROUTE.scaleMax, Math.max(1, dist / ROUTE.scaleRef));
      for (const b of built.values()) {
        if (!b.mesh.visible) continue;
        b.layout = null;
        const k = b.dim ? scale * ROUTE.dimScale : scale;
        b.mat.uniforms.uGrow.value = ROUTE.radius * (k - 1);
        b.mat.uniforms.uTime.value = time;
        b.mat.uniforms.uDash.value = ROUTE.dash / scale;
        for (const p of b.pins) {
          if (!p.visible) continue;
          const d = p.userData;
          p.position.set(d.x, d.y + islandY.value[d.isl] + ROUTE.radius * (scale - 1), d.z);
        }
      }
    },
    // 路線卡的英文名稱
    name: (r) => (EN ? r.name_en : r.name),
    intro: (r) => (EN ? r.intro_en : r.intro),
  };
}
