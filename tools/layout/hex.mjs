// 第二型抽象群島：版型驗證與六角幾何（純函式，Node 與瀏覽器皆可匯入）。
// 座標慣例同引擎：x 向東、z 向南；外環不重複首點，帶號面積為正。
export const MAX_ISLANDS = 48;
export const HEX_DEFAULTS = { radius: 2.02, spacing: 2.28, path: 1.8, inner: 1.36 };
export const FREE_DEFAULTS = { baseRadius: 1.6, perItem: 0.12, noise: 0.18, points: 48, gap: 0.45 };
export const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const HEX_DIRS = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isInt = (v) => Number.isInteger(v);
const isPos = (v) => isNum(v) && v > 0;

// 合併預設值，回傳 { scale, radius, spacing, path, inner }（長度已乘以 scale）
export function hexOpts(layout = {}) {
  const scale = layout.scale ?? 10;
  const h = { ...HEX_DEFAULTS, ...(layout.hex || {}) };
  return { scale, radius: h.radius * scale, spacing: h.spacing * scale, path: h.path * scale, inner: h.inner * scale };
}

// 未乘 scale 的格距與步道環半徑，供 hexCenter、hexBridges 的 opts 使用
export function hexUnits(layout = {}) {
  const h = { ...HEX_DEFAULTS, ...(layout.hex || {}) };
  return { scale: layout.scale ?? 10, spacing: h.spacing, path: h.path };
}

// 軸向座標 → 世界座標。opts 可為 { scale, spacing }（spacing 為未乘 scale 的格距）
export function hexCenter(q, r, opts = {}) {
  const scale = opts.scale ?? 10;
  const s = (opts.spacing ?? HEX_DEFAULTS.spacing) * scale;
  return [Math.sqrt(3) * s * (q + r / 2), 1.5 * s * r];
}

// 六角外框：pointy-top，頂點角度 30、90、...、330 度，radius 為已換算後的長度
export function hexRing(center, radius) {
  const ring = [];
  for (let k = 0; k < 6; k++) {
    const a = ((30 + 60 * k) * Math.PI) / 180;
    ring.push([center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)]);
  }
  return ring;
}

// 帶號面積（與計畫 1.3 節同式）：Σ (x[j] + x[i]) × (z[j] − z[i]) / 2
export function signedArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    s += ((ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1])) / 2;
  }
  return s;
}

// 相鄰格對：list 為 [[q, r], ...]，回傳 [[i, j], ...]（i < j，依 i 再 j 排序）
export function hexNeighbors(list) {
  const at = new Map(list.map((h, i) => [`${h[0]},${h[1]}`, i]));
  const pairs = [];
  list.forEach((h, i) => {
    for (const [dq, dr] of HEX_DIRS) {
      const j = at.get(`${h[0] + dq},${h[1] + dr}`);
      if (j !== undefined && j > i) pairs.push([i, j]);
    }
  });
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return pairs;
}

// 每對相鄰格一座橋：端點為兩島步道環（半徑 path 的六角形）朝向對方的邊中點
export function hexBridges(islands, opts = {}) {
  const scale = opts.scale ?? 10;
  const path = (opts.path ?? HEX_DEFAULTS.path) * scale;
  const apothem = (path * Math.sqrt(3)) / 2;
  const centers = islands.map((i) => hexCenter(i.hex[0], i.hex[1], opts));
  return hexNeighbors(islands.map((i) => i.hex)).map(([ia, ib]) => {
    const [ax, az] = centers[ia];
    const [bx, bz] = centers[ib];
    const d = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / d;
    const uz = (bz - az) / d;
    return { kind: "bridge", ia, ib, a: [ax + ux * apothem, az + uz * apothem], b: [bx - ux * apothem, bz - uz * apothem] };
  });
}

function connected(list) {
  if (!list.length) return true;
  const at = new Map(list.map((h, i) => [`${h[0]},${h[1]}`, i]));
  const seen = new Set([0]);
  const stack = [0];
  while (stack.length) {
    const u = stack.pop();
    for (const [dq, dr] of HEX_DIRS) {
      const j = at.get(`${list[u][0] + dq},${list[u][1] + dr}`);
      if (j !== undefined && !seen.has(j)) {
        seen.add(j);
        stack.push(j);
      }
    }
  }
  return seen.size === list.length;
}

// 版型驗證：回傳錯誤字串陣列，空陣列代表通過。格式「layout：<欄位>：<原因>」
export function validateLayout(layout) {
  const errs = [];
  const bad = (field, why) => errs.push(`layout：${field}：${why}`);
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return ["layout：根：必須是物件"];
  if (layout.version !== 1) bad("version", "必須等於 1");
  if (layout.preset !== "hex" && layout.preset !== "free") bad("preset", "必須是 hex 或 free");
  if (layout.seed !== undefined && !isInt(layout.seed)) bad("seed", "必須是整數");
  if (layout.scale !== undefined && !isPos(layout.scale)) bad("scale", "必須是正數");
  if (layout.hex !== undefined) {
    if (!layout.hex || typeof layout.hex !== "object") bad("hex", "必須是物件");
    else for (const k of Object.keys(layout.hex)) {
      if (!(k in HEX_DEFAULTS)) bad(`hex.${k}`, "未知欄位");
      else if (!isPos(layout.hex[k])) bad(`hex.${k}`, "必須是正數");
    }
  }
  if (layout.free !== undefined) {
    const f = layout.free;
    if (!f || typeof f !== "object") bad("free", "必須是物件");
    else {
      for (const k of Object.keys(f)) if (!(k in FREE_DEFAULTS)) bad(`free.${k}`, "未知欄位");
      for (const k of ["baseRadius", "perItem", "gap"]) if (f[k] !== undefined && !isPos(f[k])) bad(`free.${k}`, "必須是正數");
      if (f.noise !== undefined && !(isNum(f.noise) && f.noise >= 0 && f.noise <= 0.4)) bad("free.noise", "必須在 0 至 0.4");
      if (f.points !== undefined && !(isInt(f.points) && f.points >= 24 && f.points <= 96)) bad("free.points", "必須是 24 至 96 的整數");
    }
  }
  const list = layout.islands;
  if (!Array.isArray(list) || list.length < 1) {
    bad("islands", "必須是至少 1 座島的陣列");
    return errs;
  }
  if (list.length > MAX_ISLANDS) bad("islands", `島數 ${list.length} 超過上限 ${MAX_ISLANDS}`);
  const ids = new Set();
  const names = new Set();
  const hexes = new Set();
  list.forEach((isl, i) => {
    const p = `islands[${i}]`;
    if (!isl || typeof isl !== "object") return bad(p, "必須是物件");
    if (typeof isl.id !== "string" || !ID_RE.test(isl.id)) bad(`${p}.id`, "必須符合 ^[a-z][a-z0-9-]{0,31}$");
    else if (ids.has(isl.id)) bad(`${p}.id`, `重複的 id「${isl.id}」`);
    else ids.add(isl.id);
    if (typeof isl.name !== "string" || !isl.name.trim()) bad(`${p}.name`, "必須是非空字串");
    else if (names.has(isl.name)) bad(`${p}.name`, `重複的名稱「${isl.name}」`);
    else names.add(isl.name);
    if (isl.en !== undefined && typeof isl.en !== "string") bad(`${p}.en`, "必須是字串");
    if (!(isInt(isl.color) && isl.color >= 0 && isl.color <= 5)) bad(`${p}.color`, "必須是 0 至 5 的整數");
    if (isl.districts !== undefined) bad(`${p}.districts`, "第 4 階段不支援分區");
    if (layout.preset === "hex") {
      const h = isl.hex;
      if (!(Array.isArray(h) && h.length === 2 && isInt(h[0]) && isInt(h[1]))) bad(`${p}.hex`, "必須是整數座標 [q, r]");
      else if (hexes.has(`${h[0]},${h[1]}`)) bad(`${p}.hex`, `重複的座標 [${h[0]}, ${h[1]}]`);
      else hexes.add(`${h[0]},${h[1]}`);
    } else if (layout.preset === "free") {
      if (!(Array.isArray(isl.pos) && isl.pos.length === 2 && isNum(isl.pos[0]) && isNum(isl.pos[1]))) bad(`${p}.pos`, "必須是數字座標 [x, z]");
    }
  });
  if (layout.preset === "hex") {
    const coords = list.map((i) => i && i.hex);
    if (coords.every((h) => Array.isArray(h) && h.length === 2 && isInt(h[0]) && isInt(h[1])) && !connected(coords)) {
      bad("islands", "各島的 hex 座標必須以六鄰格連通");
    }
    if (layout.bridges !== undefined && layout.bridges !== "auto") bad("bridges", "hex 版型只接受 \"auto\"");
  } else if (layout.preset === "free") {
    const b = layout.bridges;
    if (!Array.isArray(b)) bad("bridges", "free 版型必填，格式為 [[idA, idB], ...]");
    else b.forEach((pair, k) => {
      if (!(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string")) bad(`bridges[${k}]`, "必須是 [idA, idB]");
    });
  }
  return errs;
}
