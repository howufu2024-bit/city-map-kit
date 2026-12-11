// 分區導覽（兩層：島 → 區）：判斷畫面中心下方的區（目前所在島與區、對焦高度）、飛到某座島或某區讓它入鏡、
// 上一島與下一島按鈕（依導覽清單的地理順序走 6 座核心島，再走 5 座外圍區域島）、島內各區的切換按鈕、
// 右下小地圖（島外框加島內區界細線、目前所在島高亮、視野四邊形，可點擊或拖曳）、右上指北針。
import * as THREE from "three";
import { CAMERA, NAV, TERRAIN, MINIMAP, LABELS, STAMP_DISTRICTS } from "./config.js";
import { placeList } from "./places-core.js";
import { pointInRing } from "./engine/geo.js";
import { tr, districtName, stText } from "./i18n.js";
import { isMobile } from "./engine/sheet.js";

const hex = (n) => `#${n.toString(16).padStart(6, "0")}`;

export { placeList };

const inside = (d, x, z) => x >= d.bbox[0] && x <= d.bbox[2] && z >= d.bbox[1] && z <= d.bbox[3] && d.rings.some((r) => pointInRing([x, z], r));
const boxDist = (d, x, z) => Math.hypot(Math.max(d.bbox[0] - x, 0, x - d.bbox[2]), Math.max(d.bbox[1] - z, 0, z - d.bbox[3]));

// 點到外框（所有外環）的最短距離
function ringDist(d, x, z) {
  let best = Infinity;
  for (const r of d.rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [ax, az] = r[j];
      const dx = r[i][0] - ax;
      const dz = r[i][1] - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1e-9)));
      best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
    }
  }
  return best;
}

// 對焦：(x, z) 所在的區；在海上時取離這一點最近的區（到外框的距離，外接框距離先篩選）
export function createFocus(places, float) {
  const list = places.districts;
  let last = list[0];
  let lx = NaN;
  let lz = NaN;
  function at(x, z) {
    if (x !== lx || z !== lz) {
      lx = x;
      lz = z;
      const hit = inside(last, x, z) ? last : list.find((d) => inside(d, x, z));
      if (hit) last = hit;
      else {
        let best = last;
        let bd = Infinity;
        for (const d of [...list].sort((a, b) => boxDist(a, x, z) - boxDist(b, x, z))) {
          if (boxDist(d, x, z) >= bd) break;
          const v = ringDist(d, x, z);
          if (v < bd) {
            bd = v;
            best = d;
          }
        }
        last = best;
      }
    }
    return { y: TERRAIN.top + float.Y[last.isl], isl: last.isl, district: last, island: last.island };
  }
  return at;
}

// 名牌與導覽用的島、區名稱：獨立小島只有區名；其餘各區（核心與區域島）為「島名・區名」
export const placeLabel = (d) => (d.island.single ? districtName(d.name) : `${districtName(d.island.name)}・${districtName(d.name)}`);

export function createGuide({ places, nav, camera, float, viewBounds, getHome, fit, onStamp = null }) {
  const { islands } = places;
  const app = document.getElementById("app");
  // ── 飛到某座島或某區：target 放在外接框中心（不在外框內時改用標籤點），距離讓外框落在 fit 範圍內 ──
  const probe = camera.clone();
  const v = new THREE.Vector3();
  // 外框中面積不到最大一塊 3% 的碎片（例如桃源區在甲仙附近的 4.7 平方單位小塊）不算進入鏡範圍，否則鏡頭會為了小碎片拉得很遠
  const ringArea = (r) => Math.abs(r.reduce((a, p, i) => a + (r[(i + 1) % r.length][0] - p[0]) * (r[(i + 1) % r.length][1] + p[1]), 0) / 2);
  function viewFor(d) {
    const big = Math.max(...d.rings.map(ringArea));
    const rings = d.rings.filter((r) => ringArea(r) >= big * 0.03);
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const r of rings) for (const [x, z] of r) {
      x0 = Math.min(x0, x);
      z0 = Math.min(z0, z);
      x1 = Math.max(x1, x);
      z1 = Math.max(z1, z);
    }
    let cx = (x0 + x1) / 2;
    let cz = (z0 + z1) / 2;
    if (!inside(d, cx, cz)) [cx, cz] = d.label;
    const y = TERRAIN.top + float.lift(d.isl);
    const t = new THREE.Vector3(cx, y, cz);
    const az = nav.state.az;
    // 用外框的頂點（最多約 240 點）判斷入鏡，比外接框四角貼近實際形狀
    const corners = [];
    const total = rings.reduce((n, r) => n + r.length, 0);
    const every = Math.max(1, Math.ceil(total / 240));
    for (const r of rings) for (let i = 0; i < r.length; i += every) corners.push(new THREE.Vector3(r[i][0], y, r[i][1]));
    probe.aspect = camera.aspect;
    probe.updateProjectionMatrix();
    const f = fit();
    const ok = (dist) => {
      probe.position.copy(t).add(nav.offset(dist, az, nav.autoPolar(dist)));
      probe.lookAt(t);
      probe.updateMatrixWorld();
      for (const c of corners) {
        v.copy(c).project(probe);
        if (v.z > 1 || Math.abs(v.x) > f.x || v.y > f.top || v.y < f.bottom) return false;
      }
      return true;
    };
    let lo = CAMERA.minDist;
    let hi = getHome().dist;
    for (let i = 0; i < 32; i++) {
      const m = (lo + hi) / 2;
      if (ok(m)) hi = m;
      else lo = m;
    }
    // 上限壓在顯示上下島按鈕的距離以內，連續切換時按鈕不會消失；
    // 飛到單一區時再壓在區名牌的顯示門檻（LABELS.islandNear）以內，區名牌才看得到（窄螢幕放不下整區時，區的邊緣會略出畫面）
    const cap = d.kind === "district" ? Math.min(getHome().dist * NAV.arrowsBelow * 0.94, LABELS.islandNear * 0.9) : getHome().dist * NAV.arrowsBelow * 0.94;
    return { target: t, dist: Math.min(hi, cap), az };
  }
  // 飛到某區（d 為區）或整座島（d 為島）；飛行中先顯示目的地，到了以後依畫面中心下方的區更新
  function flyTo(d) {
    nav.flyTo(viewFor(d));
    setCurrent(d.kind === "island" ? d.districts[0] : d);
  }

  // ── 目前所在島與區：「島名・區名」；島內有多個區時，下方列出各區的切換按鈕 ──
  const hereEl = document.createElement("div");
  hereEl.className = "here";
  hereEl.setAttribute("aria-live", "polite");
  hereEl.innerHTML = `<span>${tr("目前", "Now")}</span><b></b>`;
  // 集章（N5）：在目前所在區進入答題挑戰
  const hereStamp = document.createElement("button");
  hereStamp.type = "button";
  hereStamp.className = "here-stamp";
  hereStamp.textContent = stText("hereBtn");
  hereStamp.addEventListener("click", () => current && onStamp?.(current.name));
  if (onStamp) hereEl.appendChild(hereStamp);
  app.appendChild(hereEl);
  const subEl = document.createElement("div");
  subEl.className = "here-sub";
  subEl.setAttribute("role", "group");
  app.appendChild(subEl);
  let current = null;
  let shownIsland = null;
  let pinned = false;
  let pinAt = null;
  function renderSub(isl) {
    shownIsland = isl;
    subEl.replaceChildren();
    subEl.setAttribute("aria-label", tr(`${isl.name}的區`, `Districts of ${districtName(isl.name)}`));
    app.classList.toggle("has-sub", !isl.single);
    if (isl.single) return;
    for (const d of isl.districts) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = districtName(d.name);
      b.dataset.name = d.name;
      b.style.setProperty("--c", hex(TERRAIN.palette[d.color % TERRAIN.palette.length]));
      b.setAttribute("aria-label", tr(`飛到${d.name}`, `Fly to ${districtName(d.name, true)}`));
      b.addEventListener("click", () => flyTo(d));
      subEl.appendChild(b);
    }
  }
  function setCurrent(d) {
    if (d === current) return;
    current = d;
    const isl = d.island;
    hereEl.querySelector("b").textContent = placeLabel(d);
    hereStamp.setAttribute("aria-label", stText("hereBtnLabel", { name: districtName(d.name, true) }));
    // 該區不在集章單位（stamps.districts）時隱藏「在此集章」；集章單位含全部區時不動樣式
    hereStamp.style.display = STAMP_DISTRICTS.includes(d.name) ? "" : "none";
    hereEl.style.setProperty("--c", hex(TERRAIN.palette[d.color % TERRAIN.palette.length]));
    if (isl !== shownIsland) renderSub(isl);
    for (const b of subEl.children) b.setAttribute("aria-pressed", String(b.dataset.name === d.name));
    const prev = islands[(isl.order - 1 + islands.length) % islands.length];
    const next = islands[(isl.order + 1) % islands.length];
    prevBtn.querySelector("b").textContent = districtName(prev.name);
    nextBtn.querySelector("b").textContent = districtName(next.name);
    prevBtn.setAttribute("aria-label", tr(`上一島：${prev.name}`, `Previous island: ${districtName(prev.name, true)}`));
    nextBtn.setAttribute("aria-label", tr(`下一島：${next.name}`, `Next island: ${districtName(next.name, true)}`));
    mapDirty = true;
  }

  // ── 上一島、下一島 ──
  const arrow = (dir) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `nav-arrow nav-${dir}`;
    const path = dir === "prev" ? "M14.5 5.5 8 12l6.5 6.5" : "M9.5 5.5 16 12l-6.5 6.5";
    b.innerHTML = `<i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></i><b></b>`;
    app.appendChild(b);
    return b;
  };
  const prevBtn = arrow("prev");
  const nextBtn = arrow("next");
  const step = (k) => current && flyTo(islands[(current.island.order + k + islands.length) % islands.length]);
  // 島內換區：島內只有一區時不動
  const stepSub = (k) => {
    if (!current || current.island.single) return;
    const ds = current.island.districts;
    flyTo(ds[(current.sub + k + ds.length) % ds.length]);
  };
  prevBtn.addEventListener("click", () => step(-1));
  nextBtn.addEventListener("click", () => step(1));
  // 鍵盤：[ ] 換島，{ }（Shift + [ ]）換島內的區
  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      step(e.key === "[" ? -1 : 1);
    } else if (e.key === "{" || e.key === "}") {
      e.preventDefault();
      stepSub(e.key === "{" ? -1 : 1);
    }
  });

  // ── 小地圖 ──
  const mm = document.createElement("div");
  mm.className = "minimap";
  mm.innerHTML = `<canvas aria-label="${tr("小地圖：點擊或拖曳移動鏡頭", "Mini map: click or drag to move the camera")}"></canvas><button type="button" class="mm-toggle" aria-expanded="true" aria-label="${tr("收合小地圖", "Collapse mini map")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5 12 15.5 18 9.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
  app.appendChild(mm);
  const cv = mm.querySelector("canvas");
  const g = cv.getContext("2d");
  const toggle = mm.querySelector(".mm-toggle");
  const setMapOpen = (open) => {
    mm.classList.toggle("closed", !open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? tr("收合小地圖", "Collapse mini map") : tr("展開小地圖", "Expand mini map"));
    mapDirty = true;
  };
  toggle.addEventListener("click", () => setMapOpen(mm.classList.contains("closed")));
  const [bx0, bz0, bx1, bz1] = viewBounds;
  const span = Math.max(bx1 - bx0, bz1 - bz0) * (1 + MINIMAP.pad * 2);
  const mcx = (bx0 + bx1) / 2;
  const mcz = (bz0 + bz1) / 2;
  let size = 0;
  let base = null;
  const toMap = (x, z) => [((x - mcx) / span + 0.5) * size, ((z - mcz) / span + 0.5) * size];
  const fromMap = (px, py) => [(px / size - 0.5) * span + mcx, (py / size - 0.5) * span + mcz];
  function trace(ctx, d) {
    ctx.beginPath();
    for (const r of d.rings) {
      r.forEach(([x, z], i) => {
        const [px, py] = toMap(x, z);
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      });
      ctx.closePath();
    }
  }
  // 底圖：各區填自己的底色，島內區界畫細線，島外框畫粗一點
  function drawBase() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    size = cv.clientWidth;
    if (!size) return false;
    cv.width = cv.height = Math.round(size * dpr);
    base = document.createElement("canvas");
    base.width = base.height = cv.width;
    const b = base.getContext("2d");
    b.scale(dpr, dpr);
    b.lineJoin = "round";
    for (const isl of islands) {
      for (const d of isl.districts) {
        trace(b, d);
        b.fillStyle = hex(TERRAIN.palette[d.color % TERRAIN.palette.length]);
        b.fill();
      }
      if (!isl.single) {
        b.lineWidth = MINIMAP.seamWidth;
        b.strokeStyle = MINIMAP.seam;
        for (const d of isl.districts) {
          trace(b, d);
          b.stroke();
        }
      }
      trace(b, isl);
      b.lineWidth = 1;
      b.strokeStyle = MINIMAP.outline;
      b.stroke();
    }
    return true;
  }
  let mapDirty = true;
  // 手機：小地圖預設收合，騰出畫面（點右下角按鈕展開）
  if (isMobile()) setMapOpen(false);
  const corner = new THREE.Vector3();
  const nd = new THREE.Vector2();
  function drawMap() {
    if (mm.classList.contains("closed")) return;
    if (!base || cv.clientWidth !== size) if (!drawBase()) return;
    const dpr = cv.width / size;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(base, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.lineJoin = "round";
    if (current) {
      // 目前所在的島整座高亮
      trace(g, current.island);
      g.fillStyle = MINIMAP.hereFill;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = MINIMAP.here;
      g.stroke();
    }
    // 視野：畫面四角射到地面的四邊形（全景附近視野比整個群島還大，不畫）
    if (nav.state.dist > getHome().dist * MINIMAP.viewBelow) return;
    g.beginPath();
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([x, y], i) => {
      nav.groundAt(nd.set(x, y), corner);
      const [px, py] = toMap(corner.x, corner.z);
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    g.closePath();
    g.fillStyle = MINIMAP.viewFill;
    g.fill();
    g.lineWidth = 1.6;
    g.strokeStyle = MINIMAP.view;
    g.stroke();
    const [tx, ty] = toMap(nav.target.x, nav.target.z);
    g.beginPath();
    g.arc(tx, ty, 2.4, 0, Math.PI * 2);
    g.fillStyle = MINIMAP.view;
    g.fill();
  }
  // 點擊：飛過去（保留目前距離）；拖曳：鏡頭跟著移動
  let mmDrag = null;
  const mapPoint = (e) => {
    const r = cv.getBoundingClientRect();
    return fromMap(e.clientX - r.left, e.clientY - r.top);
  };
  cv.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try {
      cv.setPointerCapture(e.pointerId);
    } catch {
      /* 指標已結束時無法擷取，拖曳仍以 pointermove 處理 */
    }
    mmDrag = { x: e.clientX, y: e.clientY, moved: false };
  });
  cv.addEventListener("pointermove", (e) => {
    if (!mmDrag) return;
    if (!mmDrag.moved && Math.hypot(e.clientX - mmDrag.x, e.clientY - mmDrag.y) < (e.pointerType === "mouse" ? NAV.dragPx : NAV.dragPxTouch)) return;
    mmDrag.moved = true;
    const [x, z] = mapPoint(e);
    nav.panBy(x - nav.target.x, z - nav.target.z);
  });
  cv.addEventListener("pointerup", (e) => {
    if (!mmDrag) return;
    const moved = mmDrag.moved;
    mmDrag = null;
    if (moved) return;
    const [x, z] = mapPoint(e);
    const t = new THREE.Vector3(x, nav.target.y, z);
    nav.flyTo({ target: t, dist: nav.state.dist });
  });
  cv.addEventListener("pointercancel", () => (mmDrag = null));

  // ── 指北針：圖示指向畫面上的北方，按下回到預設方位 ──
  // 手機收合工具列時外顯的 #btn-compass-mini 與 #btn-compass 同步指向與偏離狀態
  const compasses = [document.getElementById("btn-compass"), document.getElementById("btn-compass-mini")];
  for (const b of compasses) b.addEventListener("click", () => nav.resetAzimuth());
  const needles = compasses.map((b) => b.querySelector(".needle"));
  let shownAz = NaN;

  return {
    flyTo,
    viewFor,
    get current() {
      return current;
    },
    // 每次 render 後呼叫：更新目前區、按鈕顯示、指北針、小地圖
    update(focus) {
      // 飛行中維持飛行目的地的區名；飛完依畫面中心判斷（在海上時為離畫面中心最近的區）。
      // 飛到景點時直接指定的區（pinned）保留到使用者移動鏡頭為止（手機版 target 會偏離景點所在島）
      if (!nav.flying) {
        if (pinned) {
          if (!pinAt) pinAt = nav.target.clone();
          else if (nav.target.distanceTo(pinAt) > 0.5) pinned = false;
        }
        if (!pinned) setCurrent(focus.district);
      }
      const near = nav.state.dist < getHome().dist * NAV.arrowsBelow;
      if (near !== app.classList.contains("near")) app.classList.toggle("near", near);
      const az = nav.state.az;
      if (Number.isNaN(shownAz) || Math.abs(az - shownAz) > 1e-4) {
        shownAz = az;
        const turn = `rotate(${((az * 180) / Math.PI).toFixed(2)}deg)`;
        for (const n of needles) n.style.transform = turn;
        const diff = az - nav.homeAz;
        const off = Math.abs(diff - Math.PI * 2 * Math.round(diff / (Math.PI * 2))) > 0.01;
        for (const b of compasses) b.classList.toggle("off-north", off);
      }
      mapDirty = true;
    },
    draw() {
      if (!mapDirty) return;
      mapDirty = false;
      drawMap();
    },
    resize() {
      base = null;
      mapDirty = true;
    },
    // 外部指定目前區（飛到景點時）：保留到鏡頭移動為止
    setCurrent(d) {
      setCurrent(d);
      pinned = true;
      pinAt = null;
    },
  };
}
