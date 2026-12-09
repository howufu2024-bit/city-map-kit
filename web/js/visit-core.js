// 串門子小島的純計算（不依賴 Three.js 與 DOM，node 測試可直接匯入；設計見 doc/design-chuanmenzi-20261116.md 第八節）：
//   parseStatus：驗證 GET /api/visit/status 的回應，只留通過前端再驗證的站（後端已驗證過一次，這裡不信任回應內容）
//   directionOf：對方名片的經緯度相對本站（CHUANMENZI.center）的方向
//   layoutIslands：把小島放在本站陸地外圍的海上（同方向重疊時往外再排一圈；沒有經緯度的站補在空出來的方向）
import { CHUANMENZI } from "./config.js";

const NAME_MAX = 40;
const CITY_MAX = 40;
// 控制字元、零寬與雙向控制字元（避免站名用來偽裝或打亂排版），一律換成空白
const BAD_CHARS = new RegExp("[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]", "g");
const HEX = /^#[0-9a-fA-F]{6}$/;
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

// 純文字：去控制字元、合併空白、依碼點截到 max；不是字串或清完是空的回 ""
export function cleanText(v, max) {
  if (typeof v !== "string") return "";
  return Array.from(v.replace(BAD_CHARS, " ").replace(/\s+/g, " ").trim()).slice(0, max).join("");
}

const pair = (o, max) => {
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const zh = cleanText(o.zh, max);
  const en = cleanText(o.en, max);
  return zh || en ? { zh, en } : null;
};

// 單一站：必須是 https 加網域名稱（無帳密、無埠號）、站名至少有中文或英文；色碼不合格或缺少時回 null（呼叫端改用中性色）；
// 經緯度要成對且在範圍內，否則兩個都是 null。回傳 null 代表這一筆不畫
export function parseSite(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (typeof raw.site_url !== "string" || raw.site_url.length > 200) return null;
  let u;
  try {
    u = new URL(raw.site_url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const labels = u.hostname.split(".");
  if (labels.length < 2 || !TLD.test(labels[labels.length - 1])) return null;
  const name = pair(raw.name, NAME_MAX);
  if (!name) return null;
  const num = (v, lo, hi) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  const lat = num(raw.lat, -90, 90);
  const lng = num(raw.lng, -180, 180);
  const geo = lat !== null && lng !== null;
  return {
    url: u.origin,
    name: { zh: name.zh, en: name.en },
    city: pair(raw.city, CITY_MAX),
    lat: geo ? lat : null,
    lng: geo ? lng : null,
    color: typeof raw.color === "string" && HEX.test(raw.color) ? raw.color.toLowerCase() : null,
  };
}

// status 回應 → 要畫的站（依回應順序、以網址去重，站數不限制）。開關沒打開、joined 不是陣列或沒有合格的站時回空陣列
export function parseStatus(st) {
  if (!st || typeof st !== "object" || st.enabled !== true || !Array.isArray(st.joined)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of st.joined) {
    const s = parseSite(raw);
    if (!s || seen.has(s.url)) continue;
    seen.add(s.url);
    out.push(s);
  }
  return out;
}

// 站名顯示：英文模式有英文名就用，否則中文；中文模式優先中文
export const siteName = (s, en) => (en ? s.name.en || s.name.zh : s.name.zh || s.name.en);
export const siteCity = (s, en) => (s.city ? (en ? s.city.en || s.city.zh : s.city.zh || s.city.en) : "");

// 方向（弧度，世界座標：x 向東、z 向南，atan2(z, x)）：對方相對本站中心的經緯度差換成公尺。沒有經緯度，或與本站相距不到 1 公里（方向沒有意義）回 null
export function directionOf(site, center = CHUANMENZI.center) {
  if (site.lat === null || site.lng === null) return null;
  const dx = (site.lng - center.lng) * Math.cos((center.lat * Math.PI) / 180) * 111320;
  const dz = -(site.lat - center.lat) * 110574;
  if (Math.hypot(dx, dz) < 1000) return null;
  return Math.atan2(dz, dx);
}

const TAU = Math.PI * 2;
// 已用方向（弧度）之間最大的空檔中央；沒有任何已用方向時取正北（z 為負）
export function gapAngle(angles) {
  if (!angles.length) return -Math.PI / 2;
  const a = angles.map((v) => ((v % TAU) + TAU) % TAU).sort((x, y) => x - y);
  let best = -1;
  let mid = 0;
  for (let i = 0; i < a.length; i++) {
    const next = i + 1 < a.length ? a[i + 1] : a[0] + TAU;
    if (next - a[i] > best) {
      best = next - a[i];
      mid = a[i] + (next - a[i]) / 2;
    }
  }
  return mid;
}

// 從 center 沿單位方向 (ux, uz) 射出的射線，穿過所有島外框（rings：[x, z] 點列）的最遠交點距離，也就是這個方向上陸地的盡頭。
// 射線完全沒有碰到任何外框（中心在群島外、方向朝外）時回 0
export function rayExit(rings, [cx, cz], ux, uz) {
  let far = 0;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ex = ring[i][0] - ring[j][0];
      const ez = ring[i][1] - ring[j][1];
      const den = ux * ez - uz * ex;
      if (Math.abs(den) < 1e-12) continue;
      const ax = ring[j][0] - cx;
      const az = ring[j][1] - cz;
      const t = (ax * ez - az * ex) / den;
      const s = (ax * uz - az * ux) / den;
      if (t > far && s >= 0 && s <= 1) far = t;
    }
  }
  return far;
}

// 點到所有島外框（線段）的最短距離
export function distToRings(rings, x, z) {
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const ax = ring[j][0];
      const az = ring[j][1];
      const ex = ring[i][0] - ax;
      const ez = ring[i][1] - az;
      const l2 = ex * ex + ez * ez;
      const f = l2 ? Math.min(1, Math.max(0, ((x - ax) * ex + (z - az) * ez) / l2)) : 0;
      const d = Math.hypot(x - (ax + ex * f), z - (az + ez * f));
      if (d < best) best = d;
    }
  }
  return best;
}

function inRing([x, z], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

// 群島版型（archipelago）的本站位置：群島的 core.center 是各浮島外接框的中心（常落在海上），不是本站的地理位置。
// geo 是本站名片的經緯度；toWorld(lat, lng, xform) 把經緯度換成世界座標。各浮島用自己的 xform 換算一次，
// 取落在自己那座島頂面內的那個點；都不在島內（名片座標在海邊）時取離自己那座島外框最近的點。沒有島時回 null
export function archipelagoCenter(islands, geo, toWorld) {
  let best = null;
  for (const isl of islands) {
    const p = toWorld(geo.lat, geo.lng, isl.xform);
    if (isl.polys.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h)))) return p;
    const d = distToRings(isl.polys.map((poly) => poly[0]), p[0], p[1]);
    if (!best || d < best.d) best = { p, d };
  }
  return best ? best.p : null;
}

// 點集合的凸包（逆時針，單調鏈）；少於 3 個點時原樣回傳
export function convexHull(points) {
  const pts = points.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

// 小島配置。sites 依序放（先放的位置不受後放的影響，新增一站時既有小島不會搬家）：
//   有經緯度：方向 = directionOf；沒有：放在目前已用方向最大的空檔中央。
//   沿該方向從本站陸地的盡頭（rayExit，左右 spread 弧度內取最遠；整個扇形都沒碰到陸地時改取全部島外框凸包的外緣）外 gap 處起，每圈往外加 spacing，直到：離任何島外框至少 clear、離已放的小島至少 spacing、離每個航線取樣點至少 avoid。
//   同方向的第二座以後自然排到更外圈（ring 1、2…）；同圈相鄰但方向只差一點的也因為 spacing 而往外排。
// rings：各島外框 [x, z] 點列；avoid：船隻航線取樣點 [x, z]；center：群島中心 [x, z]。
// 回傳每座島 { x, z, angle, ring, exit }：exit 為該方向上陸地的盡頭距離（出發動畫從 center + u × exit 起跑）
export function layoutIslands(sites, { rings, center, avoid = [], island = CHUANMENZI.island, geo = CHUANMENZI.center }) {
  const used = [];
  const placed = [];
  // 中心在群島外、射線沒碰到任何島外框（rayExit 回 0）時，改用全部島外框頂點的凸包，沿同一方向求凸包外緣的距離（第一次用到才計算）
  let hull = null;
  const hullExit = (ux, uz) => {
    hull ??= [convexHull(rings.flat())];
    return rayExit(hull, center, ux, uz);
  };
  const free = (x, z) =>
    placed.every((p) => Math.hypot(p.x - x, p.z - z) >= island.spacing) &&
    avoid.every(([ax, az]) => Math.hypot(ax - x, az - z) >= island.avoid) &&
    distToRings(rings, x, z) >= island.clear;
  for (const s of sites) {
    const angle = directionOf(s, geo) ?? gapAngle(used);
    used.push(angle);
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    const exit = rayExit(rings, center, ux, uz);
    // 外圈起點取「左右各 spread 弧度內各方向陸地盡頭的最遠者」：避免小島塞進兩座島之間的凹口（凹口在海灣裡，不算外圍）
    let reach = exit;
    for (let d = -3; d <= 3; d++) reach = Math.max(reach, rayExit(rings, center, Math.cos(angle + (d * island.spread) / 3), Math.sin(angle + (d * island.spread) / 3)));
    if (reach === 0) for (let d = -3; d <= 3; d++) reach = Math.max(reach, hullExit(Math.cos(angle + (d * island.spread) / 3), Math.sin(angle + (d * island.spread) / 3)));
    const base = reach + island.gap;
    let ring = 0;
    let x = center[0] + ux * base;
    let z = center[1] + uz * base;
    // 先貼著陸地外緣往外找第一個放得下的點（1 單位一步），再算它是第幾圈
    let r = base;
    for (let k = 0; k < 4000; k++, r += k < 200 ? 1 : island.spacing) {
      x = center[0] + ux * r;
      z = center[1] + uz * r;
      if (free(x, z)) break;
    }
    ring = Math.max(0, Math.round((r - base) / island.spacing));
    placed.push({ x, z, angle, ring, exit });
  }
  return placed;
}
