// 對話泡泡（角色的話、站點下一班、載具資訊）：一個 CSS2D 元素，每次 render 前依錨點函式更新位置。
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { SPEECH } from "./params.js";

// opts.panels：固定介面面板的 CSS 選擇器（泡泡避讓），由站台模組注入
export function createSpeech(scene, opts = {}) {
  const PANELS = opts.panels || ":not(*)";
  // 外層是錨點（寬高 0，由 CSS2DRenderer 置中在錨點上），內層泡泡貼在錨點上方
  const root = document.createElement("div");
  root.className = "speech-anchor";
  const el = document.createElement("div");
  el.className = "speech off";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  root.appendChild(el);
  const obj = new CSS2DObject(root);
  obj.visible = false;
  scene.add(obj);
  let anchor = null;
  let owner = null;
  const p = new THREE.Vector3();

  // content：{title, lines: [字串或 {label, value}], note}；anchorFn(out) 回傳錨點世界座標；key 用來辨識同一個對象
  function show(content, anchorFn, key) {
    el.innerHTML = "";
    const t = document.createElement("b");
    t.className = "sp-title";
    t.textContent = content.title;
    el.appendChild(t);
    for (const line of content.lines || []) {
      const row = document.createElement("span");
      row.className = "sp-line";
      if (typeof line === "string") row.textContent = line;
      else {
        const k = document.createElement("i");
        k.textContent = line.label;
        const v = document.createElement("em");
        v.textContent = line.value;
        row.append(k, v);
      }
      el.appendChild(row);
    }
    if (content.note) {
      const n = document.createElement("small");
      n.className = "sp-note";
      n.textContent = content.note;
      el.appendChild(n);
    }
    anchor = anchorFn;
    owner = key;
    obj.visible = true;
    el.classList.remove("off");
    update();
  }
  function hide() {
    anchor = null;
    owner = null;
    obj.visible = false;
    el.classList.add("off");
  }
  function update() {
    if (!anchor) return;
    if (anchor(p) === null) {
      hide();
      return;
    }
    obj.position.copy(p);
  }
  // 視窗邊界夾取與避開固定介面：CSS2DRenderer 在 render 時才把外層 root 移到錨點，所以在 render 之後呼叫（main.js）。
  // 只改內層泡泡的 CSS 變數 --sp-dx、--sp-dy（水平與向下位移，尾巴反向補償，仍指向錨點），不動外層 transform、不改尺寸，也不依賴 hover。
  // 量測時先扣掉目前的位移，得到「未夾取」的自然位置，避免位移反覆震盪；避讓的結果只由自然位置與介面矩形決定。
  let dx = 0;
  let dy = 0;
  // 目前看得到、垂直範圍落在 [top, bottom] 內的固定介面矩形 [左, 上, 右, 下, 權重]（外擴 SPEECH.gap）；隱藏或收合的不算。
  // 權重：一般介面 SPEECH.majorK，輔助浮動件（SPEECH.minor：所在島提示、上一島與下一島按鈕）1
  function obstacles(top, bottom) {
    const g = SPEECH.gap;
    const out = [];
    for (const e of document.querySelectorAll(PANELS)) {
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < top || r.top > bottom) continue;
      const cs = getComputedStyle(e);
      if (cs.visibility === "hidden" || +cs.opacity < 0.05) continue;
      out.push([r.left - g, r.top - g, r.right + g, r.bottom + g, e.matches(SPEECH.minor) ? 1 : SPEECH.majorK]);
    }
    return out;
  }
  const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  // 泡泡自然位置 nat = [左, 上, 右, 下]（未位移）→ 位移 [x, y]。候選位置的代價 = 與介面的加權重疊面積 + 水平位移 x moveCost + 往下位移 x downCost，取代價最小者：
  // 水平位移比往下位移便宜（先水平移開，水平移不開才往下移）；往下移會蓋住錨點，所以輔助浮動件的小面積重疊不值得往下移
  function fit(nat, W, H) {
    const { margin, tailInset, maxDown, moveCost, downCost } = SPEECH;
    const w = nat[2] - nat[0];
    const h = nat[3] - nat[1];
    // 水平範圍（泡泡左緣）：在視窗內；可行時再限縮到位移後錨點仍離泡泡左右緣至少 tailInset（尾巴指得到）。視窗放不下泡泡就不水平位移
    let lo = margin;
    let hi = W - margin - w;
    if (hi < lo) lo = hi = nat[0];
    else {
      const ax = (nat[0] + nat[2]) / 2;
      const tl = Math.max(lo, ax - w + tailInset);
      const th = Math.min(hi, ax - tailInset);
      if (tl <= th) {
        lo = tl;
        hi = th;
      }
    }
    const p0 = Math.min(hi, Math.max(lo, nat[0]));
    // 上緣夾取後的向下位移 dy0；介面的下緣是另外的向下位移候選
    const dy0 = Math.max(0, margin - nat[1]);
    const obs = obstacles(nat[1] + dy0, nat[1] + maxDown + h);
    const dys = [dy0];
    const room = Math.min(maxDown, H - margin - h - nat[1]);
    for (const o of obs) if (o[3] - nat[1] > dy0 && o[3] - nat[1] <= room) dys.push(o[3] - nat[1]);
    let best = null;
    for (const d of dys) {
      const t = nat[1] + d;
      const near = obs.filter((o) => o[1] < t + h && o[3] > t);
      // 水平候選：自然位置（夾進範圍）與每個介面矩形左右兩側剛好貼齊的位置
      const xs = [p0];
      for (const o of near) xs.push(Math.min(hi, Math.max(lo, o[0] - w)), Math.min(hi, Math.max(lo, o[2])));
      for (const x of xs) {
        const q = [x, t, x + w, t + h];
        let cost = Math.abs(x - p0) * moveCost + (d - dy0) * downCost;
        for (const o of near) cost += overlap(q, o) * o[4];
        if (!best || cost < best.cost) best = { cost, x, d };
      }
    }
    return [best.x - nat[0], best.d];
  }
  function clamp() {
    if (!anchor || el.classList.contains("off")) return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const [nx, ny] = fit([r.left - dx, r.top - dy, r.right - dx, r.bottom - dy], document.documentElement.clientWidth, document.documentElement.clientHeight).map((n) => Math.round(n * 2) / 2);
    if (nx !== dx) {
      dx = nx;
      el.style.setProperty("--sp-dx", `${dx}px`);
    }
    if (ny !== dy) {
      dy = ny;
      el.style.setProperty("--sp-dy", `${dy}px`);
      // 往下移太多，泡泡蓋住錨點：隱藏尾巴
      el.classList.toggle("clip-top", dy > SPEECH.tailMaxDy);
    }
  }
  return {
    show,
    hide,
    update,
    clamp,
    get key() {
      return owner;
    },
    get open() {
      return !!anchor;
    },
  };
}
