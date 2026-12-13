// CSS2D 標籤：依鏡頭距離決定顯示範圍，依優先序做碰撞避讓（含 hysteresis 防閃爍）。
// 同時顯示的標籤總數與區名牌數都有上限（LABELS.maxVisible、依畫面大小的區名牌上限），區名牌依島在螢幕上的面積排序。
// 每個標籤記住所屬浮島（isl），島上下浮動時一起移動；行政區名牌可附項目計數（遠景時顯示）。
// 觸控裝置的名牌彼此至少相隔 LABELS.touchGap px（手指不易點錯）；遠景的群組數字標記排在所有名牌之後，放不下就隱藏。
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { ENGINE_LABELS as LABELS, TERRAIN } from "./params.js";
import { EN } from "./lang.js";

const PAGE_MARGIN = 8;
const PANEL_GAP = 4;
// 島名牌的字級層級表：[縮小字級 tight, 改用短名 short, 疊成兩列 stack]。英文版有短名（LABELS.islandShortEn）時依序為
// 標準 → 縮小 → 縮小並改用短名（單列）→ 縮小、短名、疊兩列（最後手段）；沒有短名（中文版）就跳過短名那一級
const STEPS_SHORT = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [1, 1, 1]];
const STEPS_PLAIN = [[0, 0, 0], [1, 0, 0], [1, 0, 1]];
const isDistrict = (it) => it.kind === "district" || it.kind === "satellite";
const hex = (n) => `#${n.toString(16).padStart(6, "0")}`;

function makeElement(item, o) {
  const el = document.createElement("div");
  el.className = `lb lb-${item.kind}`;
  if (item.kind === "district" || item.kind === "satellite") {
    el.style.setProperty("--c", hex(TERRAIN.palette[item.color % TERRAIN.palette.length]));
    const name = document.createElement("span");
    name.textContent = o.nameOf(item.text);
    el.appendChild(name);
    if (item.count) {
      const n = document.createElement("b");
      n.className = "cnt";
      el.appendChild(n);
      setCount(el, item, item.count, o);
    }
  } else if (item.kind === "station") {
    const dots = item.lines.map((l) => `<i style="background:${hex(o.lineColor(l))}"></i>`).join("");
    el.innerHTML = `${dots}<span></span>`;
    el.querySelector("span").textContent = item.display ?? item.text;
  } else {
    el.textContent = item.text;
  }
  if (item.cls) el.classList.add(item.cls);
  return el;
}

// 區名牌的項目計數（篩選時只算符合的項目）
function setCount(el, item, n, o) {
  const b = el.querySelector(".cnt");
  if (!b) return;
  b.textContent = n;
  b.classList.toggle("zero", n === 0);
  el.setAttribute("aria-label", o.countText(item.text, n));
}

// opts（由站台模組注入，皆選填）：
//   nameOf(text, full)      區名與島名的顯示文字（例如英文版換名）
//   lineColor(line)         車站名牌上各路線圓點的顏色（0xRRGGBB）
//   countText(text, n)      區名牌計數的 aria-label
//   shortName(text)         英文版島名牌的短名
//   panels                  固定介面面板的 CSS 選擇器（名牌避讓）
//   priority                { 種類: 優先序 }，補充引擎預設的 always、district、satellite
export function createLabels(scene, opts = {}) {
  const o = {
    nameOf: opts.nameOf ?? ((text) => text),
    lineColor: opts.lineColor ?? (() => 0xffffff),
    countText: opts.countText ?? ((text, n) => `${text}, ${n}`),
    shortName: opts.shortName ?? (() => undefined),
    panels: opts.panels || ":not(*)", // 沒有面板選擇器時用不會匹配任何元素的選擇器
    altOffsets: opts.altOffsets === true, // 城市設定的名牌錯開開關：非區名牌被擋時也試名牌點的正上方、正下方；缺省 false，行為與舊版相同
  };
  // 名牌優先序：引擎只有 always、district、satellite 三級，其餘種類由站台模組以 opts.priority 補上
  const PRIORITY = { ...LABELS.priority, ...opts.priority };
  const items = [];
  const group = new THREE.Group();
  group.name = "labels";
  scene.add(group);

  function add(item) {
    const el = makeElement(item, o);
    const obj = new CSS2DObject(el);
    obj.position.copy(item.pos);
    group.add(obj);
    const it = {
      ...item,
      el,
      obj,
      w: 0,
      h: 0,
      shown: false,
      priority: (item.always ? PRIORITY.always : PRIORITY[item.kind]) + (item.bonus || 0),
      minDist: item.minDist ?? 0,
      maxDist: item.maxDist ?? Infinity,
      y0: item.pos.y,
      isl: item.isl ?? -1,
    };
    it.pos = item.pos.clone();
    // 島名牌的短名：只有英文版的島名牌有；名牌上的字隨層級換，aria-label 與 title 一直是完整名稱
    it.nameEl = isDistrict(it) ? el.querySelector("span") : null;
    it.short = EN && it.always ? o.shortName(item.text) : undefined;
    it.full = it.nameEl?.textContent;
    it.steps = it.short ? STEPS_SHORT : STEPS_PLAIN;
    el.classList.add("off");
    items.push(it);
    return it;
  }

  const v = new THREE.Vector3();
  // 島名牌層級：held = 上一幀採用的層級 { levels: Map 名牌 → { level, slack }（依排的順序）, hidden: Set 隱藏的島名牌 }；
  // job = 正在分攤到多幀做的「找更省排法」工作；nextImprove = 下一次開始這項工作的時間
  let held = null;
  let job = null;
  let nextImprove = 0;

  // ── 介面面板障礙物：只在版面改變時重新量測，layout 每幀只讀快取 ──
  const PANELS = o.panels;
  const stageEl = () => document.getElementById("stage");
  let panels = [];
  let stale = true;
  function measurePanels() {
    const o = stageEl().getBoundingClientRect();
    panels = [];
    for (const el of document.querySelectorAll(PANELS)) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity < 0.05) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      panels.push([r.left - o.left - PANEL_GAP, r.top - o.top - PANEL_GAP, r.right - o.left + PANEL_GAP, r.bottom - o.top + PANEL_GAP]);
    }
    stale = false;
  }
  // 群組標記（站台模組的 .gp-badge，可點擊）的元素與螢幕矩形：中、近層是名牌的避讓障礙，優先序高於所有名牌（車站名牌不可蓋住標記）；
  // 遠景改由 placeBadges 排在所有名牌之後
  function badgeList() {
    const o = stageEl().getBoundingClientRect();
    const out = [];
    for (const el of document.querySelectorAll(".gp-badge")) {
      if (el.hidden || !el.offsetParent) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2) continue;
      out.push({ el, r: [r.left - o.left, r.top - o.top, r.right - o.left, r.bottom - o.top] });
    }
    return out;
  }
  const padded = (r, d) => [r[0] - d, r[1] - d, r[2] + d, r[3] + d];
  // 面板動畫（CSS transition：sheet 高度、HUD 與小地圖的 bottom 等）進行中凍結量測：面板每幀都在移動，若每幀重量，沿用上一幀排法會失敗而完整重排，
  // 重排時被面板蓋住大半的島名牌會被隱藏、動畫一結束又出現，看起來像閃一下。凍結期間島名牌沿用動畫開始前量到的面板矩形（鏡頭照常跟著動），
  // 最後一個動畫結束（或逾時 LABELS.freezeMax ms）才重新量測。running：進行中的動畫數；freezeEnd：逾時時間
  const MOVES = new Set(["height", "max-height", "width", "top", "bottom", "left", "right", "transform"]);
  let running = 0;
  let freezeEnd = 0;
  const frozen = () => {
    if (running > 0 && performance.now() >= freezeEnd) running = 0;
    return running > 0;
  };
  // 監看版面變化（resize、側欄與卡片開合、sheet 高度、轉場結束）：標記面板矩形過期並請主迴圈重畫
  function watch(root, onChange) {
    const stage = stageEl();
    const touch = () => {
      if (!frozen()) stale = true;
      onChange();
    };
    // 會移動或改變面板大小的 transition：目標是面板本身，或是裡面含有面板的容器（例如 .hud）
    const moving = (e) => MOVES.has(e.propertyName) && !stage.contains(e.target) && (e.target.matches(PANELS) || !!e.target.querySelector(PANELS));
    const settle = () => {
      stale = true;
      onChange();
    };
    root.addEventListener(
      "transitionrun",
      (e) => {
        if (!moving(e)) return;
        running++;
        freezeEnd = performance.now() + LABELS.freezeMax;
        setTimeout(() => !frozen() && settle(), LABELS.freezeMax + 30);
      },
      true,
    );
    const done = (e) => {
      if (!moving(e) || running === 0) return;
      if (--running === 0) settle();
    };
    root.addEventListener("transitionend", done, true);
    root.addEventListener("transitioncancel", done, true);
    const ro = new ResizeObserver(touch);
    ro.observe(root);
    for (const el of document.querySelectorAll(PANELS)) ro.observe(el);
    new MutationObserver((recs) => recs.some((r) => !stage.contains(r.target)) && touch()).observe(root, { subtree: true, attributes: true, attributeFilter: ["class", "hidden", "aria-expanded", "data-sheet", "style"] });
    root.addEventListener("transitionend", (e) => !stage.contains(e.target) && touch(), true);
    window.addEventListener("resize", () => {
      running = 0;
      touch();
    });
  }

  const hit = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  // 把矩形平移進畫面（保留邊距）
  function inside(r, width, height) {
    const w = r[2] - r[0];
    const h = r[3] - r[1];
    const x = clamp(r[0], PAGE_MARGIN, Math.max(PAGE_MARGIN, width - PAGE_MARGIN - w));
    const y = clamp(r[1], PAGE_MARGIN, Math.max(PAGE_MARGIN, height - PAGE_MARGIN - h));
    return [x, y, x + w, y + h];
  }
  // 島名牌貼著自己的島：把島外框（islands[].polys 的外環）投影成螢幕座標，供名牌矩形量測到島外框的距離。
  // 只存各環的頂點與各邊（segs：每邊 5 個數 ax, ay, bx, by, n；n 是這條邊在螢幕上每 LABELS.edgeStep px 補一點的點數）；量測時只在名牌附近取點（見 reachOf），
  // 成本與鏡頭距離（邊在螢幕上多長）無關。每幀配置新的緩衝：分攤到多幀的排法工作還握著當幀的 sc
  function islandScreen(it, camera, width, height) {
    const y = TERRAIN.top + (it.pos.y - it.y0);
    const step = LABELS.edgeStep;
    let total = 0;
    for (const ring of it.outline) total += ring.length;
    const rings = [];
    const segs = new Float64Array(total * 5);
    let o = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const ring of it.outline) {
      const m = ring.length;
      const sp = new Float64Array(m * 2);
      for (let i = 0; i < m; i++) {
        v.set(ring[i][0], y, ring[i][1]).project(camera);
        sp[i * 2] = (v.x * 0.5 + 0.5) * width;
        sp[i * 2 + 1] = (-v.y * 0.5 + 0.5) * height;
      }
      rings.push(sp);
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const ax = sp[i * 2];
        const ay = sp[i * 2 + 1];
        const bx = sp[j * 2];
        const by = sp[j * 2 + 1];
        x0 = Math.min(x0, ax);
        x1 = Math.max(x1, ax);
        y0 = Math.min(y0, ay);
        y1 = Math.max(y1, ay);
        segs[o++] = ax;
        segs[o++] = ay;
        segs[o++] = bx;
        segs[o++] = by;
        segs[o++] = Math.floor(Math.hypot(bx - ax, by - ay) / step);
      }
    }
    return { rings, segs, box: [x0, y0, x1, y1] };
  }
  const inPoly = (ring, x, y) => {
    let on = false;
    const m = ring.length / 2;
    for (let i = 0, j = m - 1; i < m; j = i++) {
      const xi = ring[i * 2];
      const yi = ring[i * 2 + 1];
      const xj = ring[j * 2];
      const yj = ring[j * 2 + 1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) on = !on;
    }
    return on;
  };
  // 矩形到島外框的距離（px）：與島面相交為 0；外接框離矩形超過 limit 時直接回傳 Infinity。
  // 距離以「每條邊每 edgeStep px 一點」的取樣點量測；只取樣落在「矩形外擴 limit」內的點（以邊對外擴矩形的線段裁切算出取樣序號範圍），
  // 其餘的點離矩形一定超過 limit，不影響呼叫端的判斷（距離 <= limit 與否）。回傳值在 limit 以內與逐點量測完全相同，超過 limit 時只保證大於 limit
  function reachOf(sc, q, limit) {
    const b = sc.box;
    if (q[2] < b[0] - limit || q[0] > b[2] + limit || q[3] < b[1] - limit || q[1] > b[3] + limit) return Infinity;
    const lx0 = q[0] - limit;
    const lx1 = q[2] + limit;
    const ly0 = q[1] - limit;
    const ly1 = q[3] + limit;
    const s = sc.segs;
    let best = Infinity;
    for (let i = 0; i < s.length; i += 5) {
      const ax = s[i];
      const ay = s[i + 1];
      const bx = s[i + 2];
      const by = s[i + 3];
      const n = s[i + 4];
      // Liang-Barsky：線段 a→b 落在外擴矩形內的參數範圍 [t0, t1]
      let t0 = 0;
      let t1 = 1;
      const dx = bx - ax;
      const dy = by - ay;
      let skip = false;
      for (let e = 0; e < 4 && !skip; e++) {
        const p = e === 0 ? -dx : e === 1 ? dx : e === 2 ? -dy : dy;
        const r = e === 0 ? ax - lx0 : e === 1 ? lx1 - ax : e === 2 ? ay - ly0 : ly1 - ay;
        if (p === 0) {
          if (r < 0) skip = true;
        } else {
          const t = r / p;
          if (p < 0) {
            if (t > t1) skip = true;
            else if (t > t0) t0 = t;
          } else if (t < t0) skip = true;
          else if (t < t1) t1 = t;
        }
      }
      if (skip) continue;
      const k0 = Math.max(0, Math.ceil(t0 * (n + 1) - 1e-9));
      const k1 = Math.min(n, Math.floor(t1 * (n + 1) + 1e-9));
      for (let k = k0; k <= k1; k++) {
        const px = ax + (dx * k) / (n + 1);
        const py = ay + (dy * k) / (n + 1);
        const d = Math.hypot(Math.max(q[0] - px, 0, px - q[2]), Math.max(q[1] - py, 0, py - q[3]));
        if (d < best) {
          if (d === 0) return 0;
          best = d;
        }
      }
    }
    const cx = (q[0] + q[2]) / 2;
    const cy = (q[1] + q[3]) / 2;
    for (const [x, y] of [[q[0], q[1]], [q[2], q[1]], [q[0], q[3]], [q[2], q[3]], [cx, cy]]) if (sc.rings.some((r) => inPoly(r, x, y))) return 0;
    return best;
  }
  // 推不開時的搜尋：島外接框附近每 edgeStep px 一格加上所有障礙物邊緣，取不碰障礙物、離島外框不超過 limit，且離原位最近的位置。
  // 候選座標只需要落在頁面內（頁面外的一律略過），格點從頁面邊界內的第一格起算（格點位置與從外接框起算相同），近景外接框很大時不必走遍整個外接框
  function searchNear(sc, base, w, h, blockers, width, height, limit) {
    const xs = new Set();
    const ys = new Set();
    const lattice = (set, from, to, lo, hi) => {
      const first = from < lo ? from + LABELS.edgeStep * Math.ceil((lo - from) / LABELS.edgeStep) : from;
      for (let t = first; t <= to && t <= hi; t += LABELS.edgeStep) set.add(Math.round(t));
    };
    lattice(xs, sc.box[0] - limit - w, sc.box[2] + limit, PAGE_MARGIN, width - PAGE_MARGIN - w);
    lattice(ys, sc.box[1] - limit - h, sc.box[3] + limit, PAGE_MARGIN, height - PAGE_MARGIN - h);
    for (const o of blockers) {
      xs.add(o[0] - w);
      xs.add(o[2]);
      ys.add(o[1] - h);
      ys.add(o[3]);
    }
    const cands = [];
    for (const x of xs) {
      if (x < PAGE_MARGIN || x + w > width - PAGE_MARGIN) continue;
      for (const y of ys) {
        if (y < PAGE_MARGIN || y + h > height - PAGE_MARGIN) continue;
        const q = [x, y, x + w, y + h];
        if (blockers.some((o) => hit(q, o))) continue;
        cands.push([(x - base[0]) ** 2 + (y - base[1]) ** 2, q]);
      }
    }
    cands.sort((a, b) => a[0] - b[0]);
    for (const [, q] of cands) if (reachOf(sc, q, limit) <= limit) return q;
    return null;
  }

  // 島名牌：在畫面內找離原位最近、不碰任何面板的位置（以面板邊緣為候選座標）
  function pushOut(r, width, height, blockers) {
    const w = r[2] - r[0];
    const h = r[3] - r[1];
    const xs = [r[0]];
    const ys = [r[1]];
    for (const o of blockers) {
      xs.push(o[0] - w, o[2]);
      ys.push(o[1] - h, o[3]);
    }
    let best = null;
    let bd = Infinity;
    for (const x of xs) {
      for (const y of ys) {
        const q = [x, y, x + w, y + h];
        if (q[0] < PAGE_MARGIN || q[1] < PAGE_MARGIN || q[2] > width - PAGE_MARGIN || q[3] > height - PAGE_MARGIN) continue;
        if (blockers.some((o) => hit(q, o))) continue;
        const d = (x - r[0]) ** 2 + (y - r[1]) ** 2;
        if (d < bd) {
          bd = d;
          best = q;
        }
      }
    }
    return best;
  }
  // 島名牌的字級層級（it.steps 的索引）：0 標準、1 縮小字級（tight）、英文版再加 2 縮小並改用短名（short，單列）、
  // 最後一級縮小字級並疊成兩列（stack：名稱可折行、項目數放在下方，窄螢幕的英文島名用；英文版同時用短名）。
  // 只有島名牌推不開時才用 1 以上；各層級的尺寸各量一次並快取
  const setLevel = (it, level) => {
    const [tight, short, stack] = it.steps[level];
    it.el.classList.toggle("tight", !!tight);
    it.el.classList.toggle("short", !!short);
    it.el.classList.toggle("stack", !!stack);
    if (it.short) {
      const text = short ? it.short : it.full;
      if (it.nameEl.textContent !== text) it.nameEl.textContent = text;
    }
  };
  function size(it, level) {
    if (!it.sz[level]) {
      setLevel(it, level);
      it.sz[level] = [it.el.offsetWidth, it.el.offsetHeight];
      setLevel(it, it.level ?? 0);
    }
    return it.sz[level];
  }
  // 名牌實際位置與自然位置（名牌點置中）的差，寫成 margin
  function nudge(it, q, sx, sy) {
    const mx = Math.round(q[0] - (sx - it.w / 2));
    const my = Math.round(q[1] - (sy - it.h / 2));
    if (it.mx !== mx || it.my !== my) {
      it.mx = mx;
      it.my = my;
      it.el.style.marginLeft = mx ? `${mx}px` : "";
      it.el.style.marginTop = my ? `${my}px` : "";
    }
  }

  // 觸控的點擊區：可點名牌用 ::after 擴到至少 LABELS.hitMin px 高、左右各 LABELS.hitSide px，
  // 但每個方向最多延伸到與相鄰名牌（任何已顯示名牌）間距的一半，兩者的點擊區不重疊、也不進入對方的視覺範圍
  const touchMq = matchMedia("(pointer: coarse), (max-width: 800px)");
  function hitZones(list) {
    const on = touchMq.matches;
    for (const [it, r] of list) {
      if (!it.el.classList.contains("lb-link")) continue;
      let u = 0;
      let l = 0;
      if (on) {
        u = Math.max(0, (LABELS.hitMin - (r[3] - r[1])) / 2);
        l = LABELS.hitSide;
        let d = u;
        let rt = l;
        // 以視覺矩形判斷鄰居的方位：上下鄰居限縮上下，左右鄰居限縮左右，斜角或重疊的鄰居兩軸都限縮
        const below = (q) => (q[1] + q[3]) / 2 > (r[1] + r[3]) / 2;
        const right = (q) => (q[0] + q[2]) / 2 > (r[0] + r[2]) / 2;
        for (const [o, q] of list) {
          if (o === it) continue;
          const xv = Math.min(r[2], q[2]) - Math.max(r[0], q[0]) > 0;
          const yv = Math.min(r[3], q[3]) - Math.max(r[1], q[1]) > 0;
          const lim = (gap) => Math.max(0, gap / 2);
          if (!yv) {
            if (below(q)) d = Math.min(d, lim(q[1] - r[3]));
            else u = Math.min(u, lim(r[1] - q[3]));
          }
          if (xv && yv) {
            if (below(q)) d = 0;
            else u = 0;
            if (right(q)) rt = 0;
            else l = 0;
          }
          if (!xv) {
            if (right(q)) rt = Math.min(rt, lim(q[0] - r[2]));
            else l = Math.min(l, lim(r[0] - q[2]));
          }
        }
        const key = [u, d, l, rt].map((n) => n.toFixed(1)).join(",");
        if (it.hit !== key) {
          it.hit = key;
          it.el.style.setProperty("--hu", `${u.toFixed(1)}px`);
          it.el.style.setProperty("--hd", `${d.toFixed(1)}px`);
          it.el.style.setProperty("--hl", `${l.toFixed(1)}px`);
          it.el.style.setProperty("--hr", `${rt.toFixed(1)}px`);
        }
      } else if (it.hit) {
        it.hit = "";
        for (const k of ["--hu", "--hd", "--hl", "--hr"]) it.el.style.removeProperty(k);
      }
    }
  }

  function layout(camera, dist, width, height, lod, focusIsl = -1) {
    if (stale) measurePanels();
    const far = lod === "far";
    const badges = badgeList();
    // 遠景的標記不當障礙（優先序最低）；中、近層的標記擋住名牌
    const blockers0 = far ? panels : panels.concat(badges.map((b) => padded(b.r, PANEL_GAP)));
    // 觸控裝置：名牌之間至少留 touchGap px
    // （多留 1 px：nudge 的位置取整最多差 1 px）
    const gapPx = touchMq.matches ? LABELS.touchGap + 1 : 0;
    // 區名牌：島在螢幕上的面積約為「面積 ÷ 鏡頭距離平方」，依此排名，名次決定優先序（都高於地標名牌）；
    // 目前所在島（focusIsl）的區名牌排在最前面，拉近到某座島時先顯示島上各區（鹽埕、前金這類小區不會被大區擠掉）
    // 一定顯示的名牌（全景時 6 座核心島的島名牌，always）不參與排名與上限，也不會被擠掉
    const ds = items.filter((it) => isDistrict(it) && it.area && !it.always);
    // 手機窄螢幕的全景：外圍名牌只留 LABELS.farCapMobile 個，排序同時看面積與項目數
    const phoneFar = lod === "far" && width <= LABELS.mobileWidth;
    for (const it of ds) it.score = (it.area / Math.max(1, camera.position.distanceToSquared(it.pos))) * (phoneFar ? 1 + (it.count || 0) / LABELS.countK : 1) + (it.isl === focusIsl ? 1e6 : 0);
    // 名次每降一位優先序減 0.5：40 個區名牌都仍高於地標名牌（370），區名牌不會被地標名牌擠掉
    ds.sort((a, b) => b.score - a.score).forEach((it, i) => (it.priority = PRIORITY.district + 60 - i * 0.5));
    const L = LABELS;
    const cap = phoneFar ? L.farCapMobile : Math.round(Math.min(L.districtMax, Math.max(L.districtMin, Math.sqrt(width * height) / L.districtPx)) * (lod === "far" ? 1 : L.midK));
    // 島名牌（一定顯示）：島在螢幕上的外接框越小、可放位置越少，越先排；大島最後排，有大片島面可放
    const scs = new Map();
    items
      .filter((it) => it.always && it.outline)
      .map((it) => {
        const sc = islandScreen(it, camera, width, height);
        scs.set(it, sc);
        return [it, (sc.box[2] - sc.box[0]) * (sc.box[3] - sc.box[1])];
      })
      .sort((a, b) => a[1] - b[1])
      .forEach(([it], i) => (it.priority = PRIORITY.always + 50 - i * 0.1));
    // 島名牌先整批排好：每塊島的名牌先平移進畫面，碰到面板或其他名牌就推開；推開後離自己的島外框不可超過 LABELS.islandReach px
    // （超過就在島附近另找位置，名牌可以壓在自己的島面上）。依序嘗試各字級層級（STEPS_SHORT / STEPS_PLAIN：標準、縮小、英文版的短名、最後疊兩列；縮小以後的層級與其他名牌至少相隔觸控間距，再退到 2 px 間距）。
    // 排不下時把排不下的那塊島移到最前面重排（最多 5 輪）；單獨放（只避面板）也放不下的島（幾乎都在面板下方）直接隱藏，不推到遠處
    const reach = L.islandReach;
    const anchor = new Map();
    for (const it of items) {
      if (!it.always || !scs.has(it) || it.hidden || dist < it.minDist || dist > it.maxDist) continue;
      v.copy(it.pos).project(camera);
      if (v.z < -1 || v.z > 1) continue;
      if (!it.w) {
        it.level = 0;
        setLevel(it, 0);
        it.sz = new Array(it.steps.length).fill(null);
        it.w = it.el.offsetWidth;
        it.h = it.el.offsetHeight;
        it.sz[0] = [it.w, it.h];
      }
      const sx = (v.x * 0.5 + 0.5) * width;
      const sy = (-v.y * 0.5 + 0.5) * height;
      if (it.w === 0 || sx < -it.w || sx > width + it.w || sy < -it.h || sy > height + it.h) continue;
      anchor.set(it, [sx, sy]);
    }
    // slack：新排法收緊的 px 數（離島外框的上限少這麼多、與別的名牌多留這麼多），沿用上一幀層級時為 0（真正的規則）
    const placeIsle = (it, level, blockers, slack = 0) => {
      const [sx, sy] = anchor.get(it);
      const sc = scs.get(it);
      const [w, h] = size(it, level);
      const base = inside([sx - w / 2, sy - h / 2, sx + w / 2, sy + h / 2], width, height);
      const lim = reach - slack;
      const fits = (q) => reachOf(sc, q, lim) <= lim;
      if (!blockers.some((o) => hit(base, o)) && fits(base)) return base;
      const pushed = pushOut(base, width, height, blockers);
      if (pushed && fits(pushed)) return pushed;
      return searchNear(sc, base, w, h, blockers, width, height, lim);
    };
    const g0 = Math.max(2, gapPx);
    // 排一輪所有島名牌：never 是單獨放（只避面板）也放不下的島（隱藏）；stackOk 是准許用最後一級（疊兩列）的島名牌，其他島名牌最多用到倒數第二級。
    // 回傳排不下的島名牌（不含 never）。minLevel：某塊島名牌至少用到的層級（擠不下時，擋住別人的名牌先升一級）
    // 寫成 generator：slice.end 時間一到就先讓出（yield），下一幀由呼叫端接著排（找更省排法的工作分攤到多幀用）；用 solveNow 一口氣排完。回傳排不下的島名牌
    const solveIsles = function* (never, stackOk, solved, slack = L.islandSlack, slice = { end: Infinity }) {
      const cap = (it) => it.steps.length - (stackOk.has(it) ? 1 : 2);
      const minLevel = new Map();
      const tryIsle = (it, rects) => {
        const at = (g) => blockers0.concat(rects.map((r) => padded(r, g + slack)));
        for (let level = minLevel.get(it) ?? 0; level <= cap(it); level++) {
          for (const g of level === 0 ? [g0] : g0 > 2 ? [g0, 2] : [g0]) {
            const q = placeIsle(it, level, at(g), slack);
            if (q) return { q, level, slack };
          }
        }
        return null;
      };
      const order = items.filter((it) => anchor.has(it)).sort((a, b) => b.priority - a.priority);
      const giveUp = new Set(never);
      for (let round = 0; round < 40; round++) {
        solved.clear();
        const rects = [];
        let bad = null;
        for (const it of order) {
          if (giveUp.has(it)) continue;
          if (performance.now() > slice.end) yield;
          const r = tryIsle(it, rects);
          if (r) {
            solved.set(it, r);
            rects.push(r.q);
            continue;
          }
          // 與其他名牌擠不下：這塊島移到最前面先排，並把已排好、擋在這塊島附近（島外接框外擴 reach）且最寬的名牌升一級再重排；
          // 已經排在最前面（附近沒有別的名牌）或重排太多輪仍擠不下就放棄
          if (order[0] === it || round === 39) {
            giveUp.add(it);
            continue;
          }
          const sc = scs.get(it);
          const near = [...solved].filter(([o, s]) => o !== it && s.level < cap(o) && s.q[2] > sc.box[0] - reach && s.q[0] < sc.box[2] + reach && s.q[3] > sc.box[1] - reach && s.q[1] < sc.box[3] + reach);
          if (near.length) {
            const [o, s] = near.sort((a, b) => b[1].q[2] - b[1].q[0] - (a[1].q[2] - a[1].q[0]))[0];
            minLevel.set(o, s.level + 1);
          }
          order.splice(order.indexOf(it), 1);
          order.unshift(it);
          bad = it;
          break;
        }
        if (!bad) break;
      }
      return new Set([...giveUp].filter((it) => !never.has(it)));
    };
    const solveNow = (...args) => {
      const g = solveIsles(...args);
      let r = g.next();
      while (!r.done) r = g.next();
      return r.value;
    };
    // 島名牌層級的決定（效能：每幀只做「沿用上一幀的層級」，位置照常重算；完整排法只在沿用不成時做一次；找更省的排法分攤到多幀）。
    // 疊兩列是最後手段：找更省的排法時，先全部不准疊兩列地排；排不下的才准它疊兩列
    const solved = new Map();
    if (anchor.size) {
      const now = performance.now();
      const last = (it) => it.steps.length - 1;
      const neverOf = () => new Set([...anchor.keys()].filter((it) => !placeIsle(it, last(it), blockers0)));
      // 成本：隱藏一塊 1000、疊兩列一塊 100，其餘依層級
      const cost = (m) => {
        let c = (anchor.size - m.size) * 1000;
        for (const [it, s] of m) c += s.level + (s.level === last(it) ? 100 : 0);
        return c;
      };
      const remember = (m) => ({ levels: new Map([...m].map(([it, s]) => [it, { level: s.level, slack: s.slack }])), hidden: new Set([...anchor.keys()].filter((it) => !m.has(it))) });
      // 沿用：照上一幀的排序順序、層級與收緊量放（位置與上一幀的排法一致），排不下的名牌逐步放鬆收緊量到真正的規則（0）；
      // 新出現的島名牌（不在上一幀紀錄裡）當作不能沿用。上一幀隱藏的島名牌維持隱藏，由找更省排法的工作重新試
      const keep = (h) => {
        for (const it of anchor.keys()) if (!h.levels.has(it) && !h.hidden.has(it)) return null;
        const out = new Map();
        const rects = [];
        for (const [it, { level, slack: s0 }] of h.levels) {
          if (!anchor.has(it)) continue;
          let q = null;
          let used = s0;
          for (; used >= 0 && !q; used--) {
            for (const g of level === 0 ? [g0] : g0 > 2 ? [g0, 2] : [g0]) {
              q = placeIsle(it, level, blockers0.concat(rects.map((r) => padded(r, g + used))), used);
              if (q) break;
            }
          }
          if (!q) return null;
          out.set(it, { q, level, slack: used + 1 });
          rects.push(q);
        }
        return out;
      };
      const kept = held ? keep(held) : null;
      if (kept) for (const [k, s] of kept) solved.set(k, s);
      else {
        // 沿用不成（第一幀、鏡頭或版面改變、島名牌增減）：完整排一次，所有島名牌都准疊兩列（層級由低到高試，疊兩列是最後一級）。
        // 先用收緊量排（下一幀才沿用得住）。有排不下的島名牌時，第一輪花不到 LABELS.fullLooseBelow ms 才在同一幀用真正的規則重排一次（取排不下較少的）；
        // 第一輪已經花得多就先用這一輪的結果，真正規則的重排交給下面找更省排法的工作，在後續幀分攤做，避免單幀卡住
        const never = neverOf();
        const all = new Set(anchor.keys());
        const t1 = performance.now();
        const failed = solveNow(never, all, solved);
        if (failed.size && performance.now() - t1 < L.fullLooseBelow) {
          const loose = new Map();
          if (solveNow(never, all, loose, 0).size < failed.size) {
            solved.clear();
            for (const [k, s] of loose) solved.set(k, s);
          }
        }
        held = remember(solved);
        job = null;
        nextImprove = now;
      }
      // 找更省的排法（較少疊兩列、縮小）：每隔 LABELS.improveEvery ms 開一輪工作，依序試「只准某幾塊疊兩列」的組合（由少到多、少於目前的塊數；
      // 目前沒有疊兩列時只試全部不准疊的一種），每個組合先用收緊量 2 排（與沿用的排法一致），排不下再放鬆到 1、0（真正的規則）。
      // 每幀最多花 LABELS.improveBudget ms，每個候選有時間上限；找到成本更低的排法就改用它（這一幀已排好，是證明排得下），沒有就等一陣子再開下一輪
      if (kept && !job && now >= nextImprove) {
        const never = neverOf();
        const pool = [...anchor.keys()].filter((it) => !never.has(it));
        const stacked = [...solved].filter(([it, s]) => s.level === last(it)).length;
        const combos = function* (arr, k, from = 0, pick = []) {
          if (pick.length === k) yield pick;
          else for (let i = from; i < arr.length; i++) yield* combos(arr, k, i + 1, pick.concat(arr[i]));
        };
        const hidden = pool.some((it) => !solved.has(it));
        const stackedList = [...solved].filter(([it, s]) => s.level === last(it)).map(([it]) => it);
        const slacks = stacked || hidden ? [L.islandSlack, 1, 0] : [L.islandSlack];
        // 候選的順序：有島名牌被隱藏時先試全部都准疊；全部不准疊 → 從目前疊兩列的那幾塊裡拿掉一塊、兩塊…（從現狀一步步往下減）→ 任意少於目前塊數的組合
        const cands = function* () {
          // 有島名牌被隱藏：先試全部都准疊兩列、用較鬆的收緊量（1、0）排（完整排法把這一步延後到這裡）
          if (hidden) for (const slack of [1, 0]) yield [pool, slack];
          for (const pick of combos(pool, 0)) for (const slack of slacks) yield [pick, slack];
          for (let k = stackedList.length - 1; k >= 1; k--) for (const pick of combos(stackedList, k)) for (const slack of slacks) yield [pick, slack];
          for (let k = 1; k < stacked; k++) for (const pick of combos(pool, k)) for (const slack of slacks) yield [pick, slack];
        };
        job = { never, gen: cands(), tries: 0, cur: null, cand: null, slice: { end: 0 } };
      }
      if (kept && job) {
        // 每幀最多花 LABELS.improveBudget ms：先接著排上一幀沒排完的候選，排完就驗收；再取下一個候選
        job.slice.end = performance.now() + L.improveBudget;
        let adopted = false;
        let more = true;
        while (more && !adopted && performance.now() < job.slice.end) {
          if (!job.cur) {
            const nx = job.gen.next();
            if (nx.done || ++job.tries > 90) {
              more = false;
              break;
            }
            const [pick, slack] = nx.value;
            job.cand = new Map();
            job.cur = solveIsles(job.never, new Set(pick), job.cand, slack, job.slice);
          }
          const r = job.cur.next();
          if (!r.done) break;
          job.cur = null;
          // 候選是用開始排的那一幀的版面排的：驗收用這一幀的版面重排一次（沿用的排法），排得下而且成本更低才採用
          const k2 = keep(remember(job.cand));
          if (k2 && cost(k2) < cost(solved)) {
            solved.clear();
            for (const [k, s] of k2) solved.set(k, s);
            held = remember(solved);
            adopted = true;
          }
        }
        if (adopted || !more) {
          job = null;
          nextImprove = adopted ? now : now + 3 * L.improveEvery;
        }
      }
    } else held = null;
    const sorted = items.slice().sort((a, b) => b.priority - a.priority);
    const placed = [];
    const placedIt = [];
    let nDistrict = 0;
    for (const it of sorted) {
      let want = !it.hidden && dist >= it.minDist && dist <= it.maxDist && (it.always || placed.length < L.maxVisible) && (!isDistrict(it) || it.always || nDistrict < cap);
      let rect = null;
      if (want) {
        v.copy(it.pos).project(camera);
        if (v.z < -1 || v.z > 1) want = false;
        else {
          if (!it.w) {
            it.level = 0;
            setLevel(it, 0);
            it.sz = new Array(it.steps.length).fill(null);
            it.w = it.el.offsetWidth;
            it.h = it.el.offsetHeight;
            it.sz[0] = [it.w, it.h];
          }
          const sx = (v.x * 0.5 + 0.5) * width;
          const sy = (-v.y * 0.5 + 0.5) * height;
          if (it.w === 0 || sx < -it.w || sx > width + it.w || sy < -it.h || sy > height + it.h) want = false;
          else if (it.always) {
            const s = solved.get(it);
            if (!s) want = false;
            else {
              if (s.level !== it.level) {
                it.level = s.level;
                setLevel(it, s.level);
                [it.w, it.h] = it.sz[s.level];
              }
              rect = s.q;
              nudge(it, s.q, sx, sy);
            }
          } else {
            // 已顯示的標籤維持原位，隱藏的標籤要多留 8 px 空間才重新出現（已顯示的也不容許重疊）
            const pad = Math.max(gapPx, it.shown ? 0 : LABELS.hysteresis / 2);
            const free = (q) => !placed.some((r) => q[0] - pad < r[2] && q[2] + pad > r[0] && q[1] - pad < r[3] && q[3] + pad > r[1]) && !blockers0.some((o) => hit(q, o));
            // 區名牌被擋住時，改放到名牌點的正上方或正下方再試（目前用的位置優先，避免跳動）；其他名牌只試原位（錯開開關開啟時、或單一名牌加了 alt: true 時，規則與區名牌相同）
            const offsets = isDistrict(it) || o.altOffsets || it.alt === true ? [...new Set([it.dy ?? 0, 0, -(it.h + 4), it.h + 4])] : [0];
            for (const o of offsets) {
              const q = inside([sx - it.w / 2, sy + o - it.h / 2, sx + it.w / 2, sy + o + it.h / 2], width, height);
              if (free(q)) {
                rect = q;
                it.dy = o;
                break;
              }
            }
            // 上下都放不下（例如貼著上一島、下一島按鈕）：區名牌再往左右或上下平移到最近的空位，位移不超過 LABELS.districtShift px
            if (!rect && isDistrict(it)) {
              const base = inside([sx - it.w / 2, sy - it.h / 2, sx + it.w / 2, sy + it.h / 2], width, height);
              const q = pushOut(base, width, height, blockers0.concat(placed.map((r) => padded(r, pad))));
              if (q && Math.hypot(q[0] - base[0], q[1] - base[1]) <= LABELS.districtShift) {
                rect = q;
                it.dy = 0;
              }
            }
            if (rect) nudge(it, rect, sx, sy);
            else want = false;
          }
        }
      }
      if (want) {
        placed.push(rect);
        placedIt.push([it, rect]);
        if (isDistrict(it) && !it.always) nDistrict++;
      }
      if (want !== it.shown) {
        it.shown = want;
        it.el.classList.toggle("off", !want);
      }
    }
    hitZones(placedIt);
    placeBadges(far, badges, placed, blockers0, width, height, gapPx);
  }

  // 群組標記：中、近層全部顯示；遠景排在所有名牌之後，依群組家數由多到少，碰到名牌、面板或已顯示的標記就隱藏（已顯示的免留隱藏緩衝）
  function placeBadges(far, badges, placed, blockers, width, height, gapPx) {
    if (!far) {
      for (const b of badges) b.el.classList.remove("far-off");
      return;
    }
    const taken = placed.map((r) => padded(r, gapPx));
    for (const b of badges.sort((a, c) => Number(c.el.textContent) - Number(a.el.textContent))) {
      const q = b.r;
      const pad = b.el.classList.contains("far-off") ? LABELS.hysteresis / 2 : 0;
      const inView = q[0] >= 0 && q[1] >= 0 && q[2] <= width && q[3] <= height;
      const ok = inView && !taken.some((o) => hit(padded(q, pad), o)) && !blockers.some((o) => hit(q, o));
      b.el.classList.toggle("far-off", !ok);
      if (ok) taken.push(padded(q, gapPx));
    }
  }

  // 島的高度變了：標籤跟著所屬島上下移動
  function float(Y) {
    for (const it of items) {
      if (it.isl < 0) continue;
      it.pos.y = it.y0 + Y[it.isl];
      it.obj.position.y = it.pos.y;
    }
  }

  // 島下沉：該島的名牌降低不透明度（E：各島緩動後的下沉進度 0 至 1；只改透明度，不用 scale 或 transform）
  function sink(E, minOpacity) {
    for (const it of items) {
      if (it.isl < 0) continue;
      const o = (1 - E[it.isl] * (1 - minOpacity)).toFixed(3);
      if (it.sinkO !== o) {
        it.sinkO = o;
        it.el.style.setProperty("--sinko", o);
      }
    }
  }

  // 標籤內容改變寬度後（例如遠景顯示計數），下次 layout 重新量測
  function remeasure() {
    for (const it of items) it.w = 0;
  }

  // 依區名更新計數（counts：Map 區名 → 筆數）；寬度改變，下次 layout 重新量測
  function setCounts(counts) {
    for (const it of items) {
      if (!isDistrict(it) || !it.count) continue;
      setCount(it.el, it, it.members ? it.members.reduce((n, m) => n + (counts.get(m) ?? 0), 0) : counts.get(it.text) ?? 0, o);
      it.w = 0;
    }
  }

  return { add, layout, watch, float, sink, remeasure, setCounts, items, group };
}
