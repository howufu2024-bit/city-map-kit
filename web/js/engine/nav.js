// 軌道式鏡頭控制（與 three.js OrbitControls 的慣用對應一致，自寫以保留朝游標縮放與慣性）：
// 滑鼠左鍵拖曳旋轉（水平改方位角、垂直改俯角），右鍵、中鍵、Shift 或 Ctrl 加左鍵拖曳平移（游標下的地面點跟著游標走，放開有慣性）；
// 觸控單指拖曳平移，雙指捏合縮放、雙指轉動旋轉、雙指中心移動平移；滾輪、觸控板捏合朝游標縮放（平滑插值），雙擊拉近一級，
// 方向鍵平移、Shift 加方向鍵旋轉與俯角，+ - 縮放。方位角不限（360°）；俯角依距離自動插值，
// 手動調整後保留到下一次大幅縮放；target 的高度平滑跟隨畫面中心下方那座島的頂面（含浮動）。
import * as THREE from "three";
import { CAMERA, NAV } from "./params.js";

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const approach = (dt, tau) => 1 - Math.exp(-dt / tau);
const STILL = matchMedia("(prefers-reduced-motion: reduce)");

export function createNav({ camera, dom, limit, focusAt }) {
  const target = new THREE.Vector3();
  const s = {
    dist: 100,
    distGoal: 100,
    az: 0,
    azGoal: 0,
    polar: NAV.polarFar,
    manual: false,
    manualPolar: NAV.polarFar,
    manualDist: 100,
    lift: 0,
  };
  let homeAz = 0;
  let farDist = CAMERA.maxDist;
  let maxDist = CAMERA.maxDist;
  let anchor = null;
  let fly = null;
  let turn = null;
  const vel = new THREE.Vector2();
  let changed = true;
  const listeners = new Set();
  const notify = (kind) => listeners.forEach((f) => f(kind));

  // ── 幾何 ──
  function autoPolar(dist) {
    const t = clamp(Math.log(dist / CAMERA.minDist) / Math.log(Math.max(farDist, CAMERA.minDist * 1.01) / CAMERA.minDist), 0, 1);
    const k = t * t * (3 - 2 * t);
    return NAV.polarNear + (NAV.polarFar - NAV.polarNear) * k;
  }
  const TAU = Math.PI * 2;
  // 角度差換算到 (-π, π]，回正與飛行都走最短方向
  const wrapAngle = (a) => a - TAU * Math.round(a / TAU);
  const off = new THREE.Vector3();
  function offset(dist, az, polar, out = off) {
    return out.set(Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az)).multiplyScalar(dist);
  }
  function apply() {
    camera.position.copy(target).add(offset(s.dist, s.az, s.polar));
    camera.lookAt(target);
    camera.updateMatrixWorld();
    changed = true;
  }

  // 螢幕點（client 座標或 NDC）射到 y = target.y 的地面；射線朝上時取視線方向上一段距離當替代
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function toNdc(x, y, out = ndc) {
    const r = dom.getBoundingClientRect();
    return out.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  }
  function groundAt(n, out = new THREE.Vector3(), y = target.y) {
    ray.setFromCamera(n, camera);
    const d = ray.ray.direction;
    const o = ray.ray.origin;
    if (d.y > -1e-3) return out.copy(o).addScaledVector(d, s.dist * 6).setY(y);
    return out.copy(o).addScaledVector(d, (y - o.y) / d.y);
  }

  // ── 平移 ──
  const grabbed = new THREE.Vector3();
  const here = new THREE.Vector3();
  function panBy(dx, dz) {
    target.x += dx;
    target.z += dz;
    clampTarget();
  }
  function clampTarget() {
    target.x = clamp(target.x, limit.min.x, limit.max.x);
    target.z = clamp(target.z, limit.min.z, limit.max.z);
  }
  // 讓 grabbed 這個地面點落在螢幕點 n 底下
  function dragTo(n) {
    groundAt(n, here, grabbed.y);
    panBy(grabbed.x - here.x, grabbed.z - here.z);
    apply();
  }

  // ── 縮放 ──
  const before = new THREE.Vector3();
  const after = new THREE.Vector3();
  function zoomTo(goal, n) {
    s.distGoal = clamp(goal, CAMERA.minDist, maxDist);
    anchor = n ? n.clone() : null;
    stopFly();
  }
  // 距離與俯角一起變化，再把 anchor 底下的地面點移回 anchor
  function setDistPolar(dist, polar, n) {
    if (n) groundAt(n, before);
    s.dist = dist;
    s.polar = polar;
    apply();
    if (n) {
      groundAt(n, after, before.y);
      panBy(before.x - after.x, before.z - after.z);
      apply();
    }
  }
  // 手動俯角保留到距離相對手動當時變化超過 manualResetZoom 倍，之後回到依距離的自動俯角
  function wantPolar(dist) {
    if (s.manual && Math.abs(Math.log(dist / s.manualDist)) > Math.log(NAV.manualResetZoom)) s.manual = false;
    return s.manual ? s.manualPolar : autoPolar(dist);
  }

  // ── 飛行與回正 ──
  function stopFly() {
    if (fly) {
      fly = null;
      notify("fly-end");
    }
    turn = null;
  }
  function flyTo({ target: toT, dist, az = s.az, polar, lift = 0, ms = CAMERA.flyMs }) {
    const d = clamp(dist, CAMERA.minDist, maxDist);
    const toAz = s.az + wrapAngle(az - s.az);
    fly = {
      t: 0,
      // prefers-reduced-motion：瞬移（下一幀直接到位）
      ms: STILL.matches ? 0 : ms,
      from: { t: target.clone(), dist: s.dist, az: s.az, polar: s.polar },
      to: { t: toT.clone(), dist: d, az: toAz, polar: polar ?? autoPolar(d) },
    };
    s.manual = polar !== undefined;
    s.manualPolar = fly.to.polar;
    s.manualDist = d;
    s.lift = lift;
    vel.set(0, 0);
    anchor = null;
    turn = null;
    changed = true;
  }
  function resetAzimuth() {
    stopFly();
    const to = s.az + wrapAngle(homeAz - s.az);
    if (STILL.matches) s.az = s.azGoal = homeAz;
    else turn = { t: 0, from: s.az, to };
    changed = true;
  }

  // ── 輸入 ──
  const pointers = new Map();
  let mode = null;
  let start = null;
  let samples = [];
  let gaps = [];
  let pair = null;
  const ignore = (el) => el.closest && el.closest("button, a, input, .minimap, .nav-arrow");
  const dragPx = (type) => (type === "mouse" ? NAV.dragPx : NAV.dragPxTouch);
  // iOS Safari 的網頁捏合縮放走 gesture 事件，touch-action 之外再擋一道
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) dom.addEventListener(type, (e) => e.preventDefault());
  // 中鍵按下會啟動瀏覽器的自動捲動，取消
  dom.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());

  // 輸入事件的時間戳（e.timeStamp 與 performance.now() 同一時基）：低幀率或主執行緒忙碌時，事件處理的時間會比實際輸入晚，
  // 以處理當下的時間算間隔與速度會失真；時間戳異常（0、在未來、超過 stampMaxAgeMs 前）時退回目前時間
  const evTime = (e) => {
    const now = performance.now();
    const t = e && e.timeStamp;
    return t > 0 && t <= now && now - t < NAV.stampMaxAgeMs ? t : now;
  };
  // 取樣：位置取目前 target，時間取輸入事件的時間戳。窗口保留最近 inertiaSampleMs 內的樣本，但丟掉最舊的樣本後若剩下的跨度不足 inertiaMinSpanMs 就不丟
  // （低幀率時同一批事件的時間戳聚在一起，窗口太短會把一小段位移除以極小的時間，速度被高估）。count 為 false 時不計入停住門檻的間隔（起點樣本）
  function sample(t, count = true) {
    samples.push([t, target.x, target.z]);
    while (samples.length > 2 && t - samples[0][0] > NAV.inertiaSampleMs && t - samples[1][0] >= NAV.inertiaMinSpanMs) samples.shift();
    if (!count) return;
    gaps.push(t);
    if (gaps.length > NAV.inertiaGapN + 1) gaps.shift();
  }
  // 放開前停住多久算「停住」：至少 inertiaIdleMs；低幀率時 pointermove 間隔本來就長（45 至 55 ms 一幀、放開與最後一次移動常差 70 至 250 ms），
  // 改為最近 inertiaGapN 次 pointermove 間隔的最大值 x inertiaIdleK，上限 inertiaIdleMaxMs
  function idleMs() {
    let gap = 0;
    for (let i = 1; i < gaps.length; i++) gap = Math.max(gap, gaps[i] - gaps[i - 1]);
    return clamp(gap * NAV.inertiaIdleK, NAV.inertiaIdleMs, NAV.inertiaIdleMaxMs);
  }
  function release(e) {
    const t = evTime(e);
    const last = samples[samples.length - 1];
    const first = samples[0];
    vel.set(0, 0);
    if (last && first && t - last[0] < idleMs() && last !== first) {
      const dt = Math.max(last[0] - first[0], NAV.inertiaMinSpanMs) / 1000;
      vel.set((last[1] - first[1]) / dt, (last[2] - first[2]) / dt);
      const max = s.dist * NAV.inertiaMax;
      if (vel.length() > max) vel.setLength(max);
    }
    samples = [];
    gaps = [];
  }
  function pairState() {
    const [a, b] = [...pointers.values()];
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    return { mid: toNdc(mx, my, new THREE.Vector2()), len: Math.hypot(b.x - a.x, b.y - a.y), ang: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  dom.addEventListener("contextmenu", (e) => e.preventDefault());
  dom.addEventListener("pointerdown", (e) => {
    if (ignore(e.target)) return;
    if (e.pointerType === "mouse" && e.button > 2) return;
    stopFly();
    vel.set(0, 0);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      // 第二根手指：改成雙指捏合、旋轉與平移
      mode = "pair";
      pair = pairState();
      groundAt(pair.mid, grabbed);
      for (const id of pointers.keys()) capture({ pointerId: id });
      samples = [];
      gaps = [];
      return;
    }
    if (pointers.size > 2) return;
    // 滑鼠：左鍵旋轉；右鍵、中鍵、Shift 或 Ctrl（Cmd）加左鍵平移。觸控：單指平移
    const rotate = e.pointerType === "mouse" && e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey;
    mode = rotate ? "rotate-pending" : "pan-pending";
    start = { x: e.clientX, y: e.clientY, id: e.pointerId, az: s.az, polar: s.polar, type: e.pointerType, moved: 0, last: 0 };
    // 不在按下時擷取指標：擷取後 pointerup／click 會改送到 #stage，canvas 選取與名牌點擊收不到。拖曳超過門檻（pointermove）或第二指按下時才擷取
  });
  function capture(e) {
    try {
      dom.setPointerCapture(e.pointerId);
    } catch {
      /* 指標已結束時無法擷取，忽略 */
    }
  }
  dom.addEventListener("pointermove", (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    if (mode === "pair" && pointers.size >= 2) {
      const now = pairState();
      const k = pair.len / Math.max(1, now.len);
      s.az = s.azGoal = s.az + (now.ang - pair.ang);
      const d = clamp(s.dist * k, CAMERA.minDist, maxDist);
      s.distGoal = d;
      setDistPolar(d, wantPolar(d), now.mid);
      // 雙指中心移動：平移
      groundAt(pair.mid, before);
      groundAt(now.mid, after, before.y);
      panBy(before.x - after.x, before.z - after.z);
      apply();
      pair = now;
      return;
    }
    if (!start || e.pointerId !== start.id) return;
    // 拖曳起算前（pending）逐筆掃描原始移動，記下「最後一段連續移動」的起點時間 start.moved：低幀率時瀏覽器把一批原始移動合併成一次 pointermove
    // （時間戳是最後一筆），所以要看合併前的每一筆；相鄰兩筆間隔超過 inertiaIdleMs 視為停過一次，起點重設（按下後微動、停一陣子再甩的情況）：
    // 手在停住期間沒動，開始動的時間落在上一筆與這一筆之間，取這一筆往前 inertiaLeadMs（一個輸入事件間隔），且不早於上一筆
    if (mode === "pan-pending" || mode === "rotate-pending") {
      const raw = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      for (const r of raw && raw.length ? raw : [e]) {
        const t = evTime(r);
        if (!start.moved) start.moved = t;
        else if (t - start.last > NAV.inertiaIdleMs) start.moved = Math.max(start.last, t - NAV.inertiaLeadMs);
        start.last = t;
      }
    }
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (mode === "pan-pending" || mode === "rotate-pending") {
      if (Math.hypot(dx, dy) < dragPx(start.type)) return;
      capture(e);
      if (mode === "pan-pending") {
        mode = "pan";
        s.lift = 0;
        groundAt(toNdc(start.x, start.y), grabbed);
        samples = [];
        gaps = [];
        // 起點樣本：手開始動時的位置（拖曳起算前的 target）。若用第一次移動被處理的時間，起點與第一次移動同時刻，
        // 低幀率時第一次移動前已累積的整段位移會被除以趨近 0 的時間，速度高估數倍
        sample(Math.min(start.moved, evTime(e)), false);
      } else mode = "rotate";
      notify("drag");
    }
    if (mode === "pan") {
      dragTo(toNdc(e.clientX, e.clientY));
      sample(evTime(e));
    } else if (mode === "rotate") {
      s.az = s.azGoal = start.az - dx * NAV.rotateSpeed;
      if (Math.abs(dy) > dragPx(start.type) || s.manual) {
        s.manual = true;
        s.manualPolar = clamp(start.polar - dy * NAV.polarSpeed, NAV.minPolar, NAV.maxPolar);
        s.manualDist = s.dist;
        s.polar = s.manualPolar;
      }
      apply();
    }
  });
  function up(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (mode === "pair") {
      if (pointers.size === 1) {
        // 剩一根手指：接續單指平移
        const [id, p] = [...pointers.entries()][0];
        mode = "pan";
        start = { x: p.x, y: p.y, id, az: s.az, polar: s.polar, type: "touch" };
        groundAt(toNdc(p.x, p.y), grabbed);
        samples = [];
        gaps = [];
      } else if (!pointers.size) mode = null;
      return;
    }
    if (mode === "pan") release(e);
    if (!pointers.size) {
      mode = null;
      start = null;
    }
  }
  dom.addEventListener("pointerup", up);
  dom.addEventListener("pointercancel", up);

  dom.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      let d = e.deltaY;
      if (e.deltaMode === 1) d *= NAV.wheelLinePx;
      else if (e.deltaMode === 2) d *= NAV.wheelPagePx;
      // 觸控板捏合會帶 ctrlKey，每次事件的量很小，放大後才跟得上手指
      if (e.ctrlKey) d *= NAV.pinchWheelK;
      const steps = clamp(d / NAV.wheelPx, -NAV.wheelMaxSteps, NAV.wheelMaxSteps);
      vel.set(0, 0);
      zoomTo(s.distGoal * Math.pow(1 - NAV.wheelStep, -steps), toNdc(e.clientX, e.clientY));
    },
    { passive: false }
  );
  dom.addEventListener("dblclick", (e) => {
    if (ignore(e.target)) return;
    vel.set(0, 0);
    zoomTo(s.distGoal * NAV.dblZoom, toNdc(e.clientX, e.clientY));
  });

  const KEYS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "_"];
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !KEYS.includes(e.key)) return;
    e.preventDefault();
    stopFly();
    const k = e.key;
    if (k === "+" || k === "=") return zoomTo(s.distGoal * NAV.keyZoom, null);
    if (k === "-" || k === "_") return zoomTo(s.distGoal / NAV.keyZoom, null);
    const sx = k === "ArrowLeft" ? -1 : k === "ArrowRight" ? 1 : 0;
    const sy = k === "ArrowUp" ? 1 : k === "ArrowDown" ? -1 : 0;
    if (e.shiftKey) {
      s.azGoal -= sx * NAV.keyRotate;
      if (sy) {
        s.manualPolar = clamp((s.manual ? s.manualPolar : s.polar) - sy * NAV.keyRotate, NAV.minPolar, NAV.maxPolar);
        s.manual = true;
        s.manualDist = s.dist;
      }
      changed = true;
      return;
    }
    // 平移：給一個初速，靠慣性滑行，總位移約 keyPan × 距離
    s.lift = 0;
    const v = (s.dist * NAV.keyPan) / NAV.inertiaTau;
    const fx = -Math.sin(s.az);
    const fz = -Math.cos(s.az);
    vel.set(fx * sy * v + Math.cos(s.az) * sx * v, fz * sy * v - Math.sin(s.az) * sx * v);
  });

  // ── 每幀更新 ──
  function update(dt) {
    if (fly) {
      fly.t = fly.ms > 0 ? fly.t + dt / (fly.ms / 1000) : 1;
      const e = ease(Math.min(1, fly.t));
      const a = fly.from;
      const b = fly.to;
      target.lerpVectors(a.t, b.t, e);
      s.dist = s.distGoal = Math.exp(Math.log(a.dist) + (Math.log(b.dist) - Math.log(a.dist)) * e);
      s.az = s.azGoal = a.az + (b.az - a.az) * e;
      s.polar = a.polar + (b.polar - a.polar) * e;
      apply();
      // 飛行中（含中途被打斷）不累積跟隨基準，結束或中斷後第一幀只記錄、不補跳
      followIsl = -1;
      if (fly.t >= 1) {
        fly = null;
        // 飛到的 target 高度相對所在島頂面的差（例如地標看向三分之一高度），之後跟隨島高時保留
        s.lift = target.y - focusAt(target.x, target.z).y;
        notify("fly-end");
      }
      return consume();
    }
    if (turn) {
      turn.t += dt / (NAV.compassMs / 1000);
      s.az = s.azGoal = turn.from + (turn.to - turn.from) * ease(Math.min(1, turn.t));
      if (turn.t >= 1) {
        s.az = s.azGoal = homeAz;
        turn = null;
      }
      changed = true;
    } else if (Math.abs(s.azGoal - s.az) > 1e-5) {
      s.az += (s.azGoal - s.az) * approach(dt, NAV.rotateTau);
      changed = true;
    }
    if (mode !== "pan" && mode !== "pair" && vel.lengthSq() > 1e-6) {
      panBy(vel.x * dt, vel.y * dt);
      vel.multiplyScalar(Math.exp(-dt / NAV.inertiaTau));
      if (vel.length() < s.dist * 1e-3) vel.set(0, 0);
      changed = true;
    }
    // 縮放（log 空間平滑趨近）與俯角
    let dist = s.dist;
    if (Math.abs(Math.log(s.dist / s.distGoal)) > 1e-4) dist = Math.exp(Math.log(s.distGoal) + (Math.log(s.dist) - Math.log(s.distGoal)) * Math.exp(-dt / NAV.zoomTau));
    else if (s.dist !== s.distGoal) dist = s.distGoal;
    else anchor = null;
    const pw = wantPolar(dist);
    const polar = mode === "rotate" ? s.polar : Math.abs(pw - s.polar) < 1e-5 ? pw : s.polar + (pw - s.polar) * approach(dt, NAV.polarTau);
    if (dist !== s.dist || polar !== s.polar) setDistPolar(dist, polar, anchor);
    // 先判斷使用者操作（拖曳、縮放、旋轉、慣性）是否讓鏡頭移動；只有這種移動回報 true 觸發 render
    apply();
    let userMoved = keyNow() !== lastKey;
    // 對焦高度：跟隨畫面中心下方的島（含浮動），平移時 lift 逐漸歸零。
    // 單純跟隨島浮動的高度變化不回報，交給主迴圈的 RENDER.animFps 節拍 render，避免繞過節流
    const focus = focusAt(target.x, target.z);
    const wantY = focus.y + s.lift;
    // 近距離時，同一座島的浮動與下沉直接跟上（島高以 FLOAT.fps 跳格更新，若也走平滑趨近，近距離會看到島與鏡頭交替移動而抖動）；
    // 距離 FOLLOW_NEAR 以內整段跟上，到 FOLLOW_FAR 線性淡出，遠景維持原本的平滑趨近（畫面與既有基準一致）。
    // 換島與 lift 改變走下面的平滑趨近
    const w = clamp((FOLLOW_FAR - s.dist) / (FOLLOW_FAR - FOLLOW_NEAR), 0, 1);
    if (w > 0 && focus.isl === followIsl && focus.y !== followY) {
      target.y += (focus.y - followY) * w;
      apply();
    }
    followIsl = focus.isl;
    followY = focus.y;
    if (Math.abs(wantY - target.y) > 1e-4) {
      const dy = (wantY - target.y) * approach(dt, NAV.focusTau);
      target.y += dy;
      // 換島後的大幅對焦（每秒 ≥ 0.5 單位）仍逐幀 render，保持平順；浮動（每秒約 0.16 單位以下）不觸發。
      // 以速度而非每幀變化量判斷，避免高更新率螢幕下浮動被誤判
      if (Math.abs(dy) >= 0.5 * dt) userMoved = true;
      apply();
    }
    consume();
    return userMoved;
  }
  let followIsl = -1;
  let followY = 0;
  const FOLLOW_NEAR = 30;
  const FOLLOW_FAR = 60;
  let lastKey = "";
  const keyNow = () => `${camera.position.x.toFixed(4)},${camera.position.y.toFixed(4)},${camera.position.z.toFixed(4)},${target.x.toFixed(4)},${target.z.toFixed(4)}`;
  function consume() {
    const k = keyNow();
    const moved = k !== lastKey;
    lastKey = k;
    changed = false;
    return moved;
  }

  return {
    target,
    state: s,
    autoPolar,
    groundAt,
    toNdc,
    offset: (dist, az, polar) => offset(dist, az, polar, new THREE.Vector3()),
    get homeAz() {
      return homeAz;
    },
    get flying() {
      return !!fly;
    },
    // 設定預設方位、全景距離（自動俯角的遠端）與距離上限
    setHome({ az, far, max }) {
      homeAz = az;
      farDist = far;
      maxDist = max;
    },
    jump({ target: t, dist, az = homeAz }) {
      target.copy(t);
      s.dist = s.distGoal = clamp(dist, CAMERA.minDist, maxDist);
      s.az = s.azGoal = az;
      s.polar = autoPolar(s.dist);
      s.manual = false;
      apply();
    },
    flyTo,
    stopFly,
    resetAzimuth,
    zoomTo,
    // 按鈕縮放：朝畫面中心，factor < 1 拉近
    zoomBy: (factor) => {
      vel.set(0, 0);
      zoomTo(s.distGoal * factor, null);
    },
    // 按鈕旋轉：方位角目標加 d 弧度（負值為右轉），實際方位角平滑趨近
    rotateBy: (d) => {
      stopFly();
      s.azGoal += d;
      changed = true;
    },
    // 按鈕傾斜：手動俯角加 d 弧度（正值更斜、視角更平），限制在 minPolar 至 maxPolar
    tiltBy: (d) => {
      stopFly();
      s.manualPolar = clamp((s.manual ? s.manualPolar : s.polar) + d, NAV.minPolar, NAV.maxPolar);
      s.manual = true;
      s.manualDist = s.dist;
      changed = true;
    },
    panBy: (dx, dz) => {
      stopFly();
      panBy(dx, dz);
      apply();
    },
    on: (f) => listeners.add(f),
    update,
    apply,
  };
}
