// 串門子小島的純計算（不依賴 Three.js 與 DOM，node 測試可直接匯入；設計見 doc/design-chuanmenzi-20261116.md 第八節）：
//   parseStatus：驗證 GET /api/visit/status 的回應，只留通過前端再驗證的站（後端已驗證過一次，這裡不信任回應內容）
//   directionOf：對方名片的經緯度相對本站（CHUANMENZI.center）的方向
//   layoutIslands：把小島放在整個島群外圈之外的海上、全景畫面內（同方向重疊時往外再排一圈；沒有經緯度的站補在空出來的方向）；islandScale、scaleIsland：小島隨場景尺寸放大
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

// 場景尺寸：全部島外框凸包的外接半徑（凸包頂點外接框的中心到最遠頂點的距離，世界單位）。小島大小與島群的間隔都按這個值等比例縮放
export function sceneRadius(rings) {
  const h = convexHull(rings.flat());
  if (!h.length) return 0;
  const xs = h.map((p) => p[0]);
  const zs = h.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  return Math.max(...h.map((p) => Math.hypot(p[0] - cx, p[1] - cz)));
}

// 小島的放大倍率：島面半徑取 sizeK × 場景尺寸（大場景的全景拉得遠，小島才不會縮成一個點），但不小於 scaleMin 倍（場景小的城市也要比基準大一些），最多 scaleMax 倍
export function islandScale(R, I = CHUANMENZI.island) {
  return Math.min(I.scaleMax, Math.max(I.scaleMin, (I.sizeK * R) / I.radius));
}

// 全景配置時要避讓的介面元件：只算常駐元件。暫時的全螢幕遮罩（寬高都佔畫面九成以上，例如首次造訪的操作說明）與互動式對話框（modal）內的元件不算，
// 否則說明還開著時每個候選點都會被判定壓到介面，小島就被退讓到畫面外。r 為相對畫面的外框 { left, top, right, bottom }，w、h 為畫面寬高
export function isAvoidUi(r, w, h, modal = false) {
  if (modal) return false;
  const rw = r.right - r.left;
  const rh = r.bottom - r.top;
  if (!(rw > 0 && rh > 0)) return false;
  return !(rw >= w * 0.9 && rh >= h * 0.9);
}

// 依倍率換算小島的各項尺寸（半徑、同圈間距、離島外框、離航線、點選命中半徑）；其餘欄位原樣保留
export function scaleIsland(I, s) {
  return { ...I, radius: I.radius * s, spacing: I.spacing * s, clear: I.clear * s, avoid: I.avoid * s, hit: I.hit * s };
}

// 點是否在多邊形內。畫面範圍用：visit.js 把全景鏡頭的可視範圍換成地面上的四邊形（凸多邊形）當 frame
export function polyContains(poly, x, z) {
  return inRing([x, z], poly);
}

// 小島配置。sites 依序放（先放的位置不受後放的影響，新增一站時既有小島不搬家）：
//   有經緯度：方向 = directionOf；沒有：放在目前已用方向最大的空檔中央。
//   起點：沿該方向，離「全部島外框凸包」至少 radius + gapK × 場景尺寸（偏好間隔）；小島一定落在整個島群的外圈之外，不會擠進島與島之間的凹口。
//   由內往外找第一個放得下的點（1 單位一步）：離任何島外框至少 clear、離已放的小島至少 spacing、離每個航線取樣點至少 avoid、且在 frame（全景畫面範圍，可省略）內。
//   同方向的第二座以後自然排到更外圈（ring 1、2…）。
//   畫面放不下時依序退讓（回傳的 fit 記錄採用哪一種）：
//     full   偏好間隔，方向偏離 devFull 弧度內（含正向）
//     tight  偏離最小者優先（maxDev 弧度內），沿該方向往內收，但仍在凸包外且至少 radius + minGapK × 場景尺寸
//     frame  兩者都不成立時以「在畫面內」優先：同方向取畫面內最遠、放得下的點（可能在凸包內，離島外框仍至少 clear）
//     free   沒有 frame 或畫面內完全放不下：不限畫面，沿同方向往外找
// rings：各島外框 [x, z] 點列；avoid：船隻航線取樣點 [x, z]；center：群島中心 [x, z]；frame：(x, z) => 是否在畫面內（可省略）。
// 回傳每座島 { x, z, angle, dir, ring, exit, fit }：angle 為本站中心到小島的實際方向，dir 為對方的實際方向（兩者不同代表為了留在畫面內而偏離）；
// exit 為 angle 方向上陸地的盡頭距離（出發動畫從 center + u × exit 起跑）
export function layoutIslands(sites, { rings, center, avoid = [], island = CHUANMENZI.island, geo = CHUANMENZI.center, frame = null }) {
  const used = [];
  const placed = [];
  const hullPts = convexHull(rings.flat());
  const hull = [hullPts];
  const R = sceneRadius(rings);
  const needFull = island.radius + island.gapK * R;
  const needMin = island.radius + island.minGapK * R;
  const free = (x, z) =>
    placed.every((p) => Math.hypot(p.x - x, p.z - z) >= island.spacing) &&
    avoid.every(([ax, az]) => Math.hypot(ax - x, az - z) >= island.avoid) &&
    distToRings(rings, x, z) >= island.clear;
  // 在凸包內為負，外面為到凸包邊的距離
  const hullGap = (x, z) => (inRing([x, z], hullPts) ? -1 : distToRings(hull, x, z));
  // 沿 angle 方向由內往外掃，回傳 { r, tier, base } 或 null。tier：full（間隔 >= need）或 tight（>= min 但不足 need）；base 為第一個達到 need 的距離（算圈數用）
  const scan = (angle, need, min, useFrame) => {
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    const e = rayExit(hull, center, ux, uz);
    let tight = null;
    let base = null;
    // 有畫面範圍時只掃到全景畫面一定放不下的距離（畫面範圍不一定是凸的：會閃避工具列、小地圖等介面）；沒有時掃到 4000 步
    const limit = useFrame && frame ? e + 2 * R : Infinity;
    let r = e;
    for (let k = 0; k < 4000 && r <= limit; k++, r += k < 200 ? 1 : island.spacing) {
      const x = center[0] + ux * r;
      const z = center[1] + uz * r;
      const hg = hullGap(x, z);
      const inView = !useFrame || !frame || frame(x, z);
      if (base === null && hg >= need) base = r;
      if (!inView || hg < min || !free(x, z)) continue;
      if (hg >= need) return { r, tier: "full", base };
      tight = { r, tier: "tight", base: base ?? r };
    }
    return tight;
  };
  const step = 0.05;
  const offsets = [0];
  for (let k = 1; k * step <= island.maxDev + 1e-9; k++) offsets.push(k * step, -k * step);
  for (const s of sites) {
    const dir = directionOf(s, geo) ?? gapAngle(used);
    used.push(dir);
    let pick = null;
    // 第一輪：方向偏離不大（devFull 內）且有偏好間隔
    for (const d of offsets) {
      if (Math.abs(d) > island.devFull + 1e-9) continue;
      const c = scan(dir + d, needFull, needMin, true);
      if (c && c.tier === "full") {
        pick = { ...c, d, fit: "full" };
        break;
      }
    }
    // 第二輪：偏離小者優先，間隔放寬到最小間隔
    if (!pick) {
      for (const d of offsets) {
        const c = scan(dir + d, needFull, needMin, true);
        if (c) {
          pick = { ...c, d, fit: c.tier };
          break;
        }
      }
    }
    // 第三輪：在畫面內優先（同方向，不要求在凸包外）
    if (!pick && frame) {
      const c = scan(dir, Infinity, -Infinity, true);
      if (c) pick = { ...c, d: 0, fit: "frame" };
    }
    // 最後：不限畫面
    if (!pick) {
      const c = scan(dir, needFull, needMin, false) ?? { r: 4000 * island.spacing, base: 0 };
      pick = { ...c, d: 0, fit: "free" };
    }
    const angle = dir + pick.d;
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    placed.push({
      x: center[0] + ux * pick.r,
      z: center[1] + uz * pick.r,
      angle,
      dir,
      ring: Math.max(0, Math.round((pick.r - pick.base) / island.spacing)),
      exit: rayExit(rings, center, ux, uz),
      fit: pick.fit,
    });
  }
  return placed;
}
