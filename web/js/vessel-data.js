// 機場與船隻的資料與純計算（不依賴 Three.js，node 驗算腳本也可匯入）：
// 機場布局（由經緯度換算到所在島）、飛機一個週期的 3D 路徑與速度、各港口船隻的航線與取樣、航線與島面的檢查。
// 世界單位：1 = 100 公尺；x 向東、z 向南、y 向上。島是被重新排列過的拼圖，各港口的位置依該島實際的岸線決定（見 ROUTES 註解）。
import { GEO_ORIGIN, VESSELS } from "./config.js";
import { CITY } from "./city.js";

// 港口與船隻的顯示名（貨輪航線的港名與船名）在城市設定 CITY.vessels.names
const VN = CITY.vessels?.names ?? {};
const HARBOR_PORT = VN.harbor_port ?? ["", ""];
const HARBOR_CARGO = VN.harbor_cargo ?? ["", ""];

// ── 座標與幾何 ──
// 經緯度 → 世界座標：與 tools/geo/corridors.py 的 to_world 相同
export function toWorld(lat, lng, xf) {
  const x = ((lng - GEO_ORIGIN.lng) * Math.cos((GEO_ORIGIN.lat * Math.PI) / 180) * 111320) / 100;
  const z = (-(lat - GEO_ORIGIN.lat) * 110574) / 100;
  return [(x - xf.origin[0]) * xf.scale + xf.offset[0], (z - xf.origin[1]) * xf.scale + xf.offset[1]];
}

function pointInRing([x, z], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

// 所有島頂面的外環與內環（islands 含核心島與外圍區域島，polys 為 [外環, ...內環]；退出區域島的獨立小島 satellites 的 rings 同，目前沒有）
export function landRings(scene) {
  const out = scene.islands.flatMap((d) => d.polys.map((p) => ({ outer: p[0], holes: p.slice(1) })));
  for (const s of scene.satellites ?? []) out.push({ outer: s.rings[0], holes: s.rings.slice(1) });
  return out;
}

export function makeLand(scene) {
  const rings = landRings(scene);
  const isLand = (p) => rings.some((r) => pointInRing(p, r.outer) && !r.holes.some((h) => pointInRing(p, h)));
  // 離最近岸線（任一環的邊）的距離
  const shoreDist = (p) => {
    let best = Infinity;
    for (const r of rings) {
      for (const ring of [r.outer, ...r.holes]) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [ax, az] = ring[j];
          const [bx, bz] = ring[i];
          const dx = bx - ax;
          const dz = bz - az;
          const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz || 1)));
          best = Math.min(best, Math.hypot(p[0] - (ax + dx * t), p[1] - (az + dz * t)));
        }
      }
    }
    return best;
  };
  return { isLand, shoreDist };
}

// Catmull-Rom（均勻，張力 0.5）：控制點可為 2 或 3 維；回傳密集取樣與每個控制點對應的取樣索引
function splineDense(pts, closed, per) {
  const n = pts.length;
  const get = (i) => (closed ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const segs = closed ? n : n - 1;
  const out = [];
  const ctrl = [];
  for (let s = 0; s < segs; s++) {
    const [p0, p1, p2, p3] = [get(s - 1), get(s), get(s + 1), get(s + 2)];
    ctrl.push(out.length);
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push(p1.map((_, d) => 0.5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3)));
    }
  }
  if (!closed) {
    ctrl.push(out.length);
    out.push(pts[n - 1].slice());
  }
  return { pts: out, ctrl };
}

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 航線：取樣成等弧長的 N 點折線（closed 時最後一點接回第一點）
export function sampleRoute(waypoints, closed, n = 160) {
  const { pts } = splineDense(waypoints, closed, 20);
  const dense = closed ? [...pts, pts[0]] : pts;
  const cum = [0];
  for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + dist2(dense[i - 1], dense[i]));
  const len = cum[cum.length - 1];
  const count = closed ? n : n + 1;
  const out = [];
  let k = 1;
  for (let i = 0; i < count; i++) {
    const d = closed ? (i / n) * len : (i / n) * len;
    while (k < cum.length - 1 && cum[k] < d) k++;
    const f = (d - cum[k - 1]) / Math.max(1e-9, cum[k] - cum[k - 1]);
    out.push([dense[k - 1][0] + (dense[k][0] - dense[k - 1][0]) * f, dense[k - 1][1] + (dense[k][1] - dense[k - 1][1]) * f]);
  }
  return { pts: out, len, closed };
}

// ── 水面航線 ──
// 每條航線的路點是世界座標，依場景實際岸線人工擬定：離最近岸線至少 MARGIN（驗算時逐點檢查）。
// loop：封閉環形，船沿環繞行；shuttle：兩端來回，端點停靠 dwell 秒並掉頭。
export const MARGIN = 1.1;
export const ROUTES = {
  // 左營軍港：北高島西側海岸（左營區）外海。首頁全景從東南偏南斜視，名牌（北高島、港灣老城島、市中心島）密集壓在島的西側，
  // 離島太近的海面不是被名牌蓋住就是被島的懸崖與島底擋住，所以兩艘巡邏艇各走一個小圈（zuoying、zuoyingOut）放在西邊開闊海面，
  // 離岸約 25 與 50；圈寬約 3、長約 7，手機全景下一圈只有約 20 像素寬，兩圈相距夠遠才不會重疊。
  // 已用桌機 1440x900 與手機 375x812 的首頁畫面逐一比對所有可見名牌（見 docs/screenshots/vessels）
  zuoying: { loop: true, port: "左營軍港", portEn: "Zuoying Naval Harbor", pts: [[-71.9, -94.9], [-72.5, -90.7], [-72.2, -87.4], [-69.8, -87.4], [-69.5, -90.7], [-70.1, -94.3]] },
  zuoyingOut: { loop: true, port: "左營軍港", portEn: "Zuoying Naval Harbor", pts: [[-98.9, -91.9], [-99.5, -87.7], [-99.2, -84.4], [-96.8, -84.4], [-96.5, -87.7], [-97.1, -91.3]] },
  // 旗津漁港：旗津島南端外海，兩艘漁船各走一個小圈（qijin、qijinOut），沿島的長軸方向。全景時旗津島名牌落在島的西南側海面上，
  // 所以圈放在名牌投影範圍之外；兩圈在桌機與手機的全景畫面上包圍盒全程不相交
  qijin: { loop: true, port: "旗津漁港", portEn: "Cijin Fishing Port", pts: [[-56.7, 47.5], [-53.4, 51.7], [-50.1, 55.9], [-51.3, 56.8], [-54.6, 52.4], [-57.7, 48.3]] },
  qijinOut: { loop: true, port: "旗津漁港", portEn: "Cijin Fishing Port", pts: [[-29.7, 44.5], [-26.4, 48.7], [-23.1, 52.9], [-24.3, 53.8], [-27.6, 49.4], [-30.7, 45.3]] },
  // 鼓山與旗津之間的水道：鼓山輪渡站到旗津輪渡站（水面渡輪，空中渡輪另在 animals.js）
  ferryGushan: { loop: false, port: "鼓山輪渡站・旗津輪渡站", portEn: "Gushan Ferry Pier / Cijin Ferry Pier", pts: [[-50.5, 12.3], [-46.5, 12.4], [-42.8, 12.6], [-39.2, 13.8]] },
  // 旗津與前鎮中洲之間的內港
  ferryZhongzhou: { loop: false, port: "旗津・中洲", portEn: "Cijin / Zhongzhou", pts: [[-23, 33], [-20, 38], [-17, 43], [-15, 48]] },
  // 前鎮漁港：前鎮區北側水口
  qianzhen: { loop: true, port: "前鎮漁港", portEn: "Cianjhen Fishing Port", pts: [[-8, 35], [-4, 34.2], [0.2, 35.2], [-0.4, 37.3], [-3.6, 38.3], [-7.5, 37.3]] },
  // 興達港：茄萣區與北高島之間的海峽
  xingda: { loop: false, port: "興達港", portEn: "Xingda Fishing Port", pts: [[-66, -158.2], [-52, -158.3], [-38, -158.5], [-31, -160.5]] },
  // 興達港外海的小圈：海峽東口外的開闊海面
  xingdaOut: { loop: true, port: "興達港", portEn: "Xingda Fishing Port", pts: [[-37, -160], [-31.5, -159.8], [-29, -163], [-34, -165.5], [-39, -164.2]] },
  // 蚵仔寮漁港：梓官區西側外海
  kezailiao: { loop: true, port: "蚵仔寮漁港", portEn: "Kezailiao Fishing Port", pts: [[-60.5, -148], [-64, -138], [-64.5, -128], [-62.5, -121], [-60.8, -128], [-60.5, -138]] },
  // 港口外海：旗津與港灣老城島西側，貨輪來回（基準城市的貨輪港）
  harbor: { loop: true, port: HARBOR_PORT[0], portEn: HARBOR_PORT[1], pts: [[-62, 16], [-58, 28], [-48, 41], [-38, 53], [-33, 50.5], [-43, 38], [-53, 26], [-57, 15]] },
  // 林園港：南港島與林園區之間的水道
  linyuan: { loop: true, port: "林園港", portEn: "Linyuan Port", pts: [[83, 131], [84.5, 140], [84, 150], [87.5, 151.5], [88, 140], [86.5, 131.5]] },
  // 前鎮與鳳山之間的海灣：遊艇
  bay: { loop: true, port: "前鎮海灣", portEn: "Cianjhen Bay", pts: [[55, 50], [75, 46], [92, 50], [90, 56], [73, 57], [57, 56]] },
};

// 船隻：kind 為船型（fishing 漁船、ferry 渡輪、patrol 海巡艇、cargo 小貨輪、yacht 遊艇）；speed 為每秒世界單位；phase 為起點在航線上的比例；tint 為船身色（可略）
export const BOATS = [
  { id: "zy-patrol-1", kind: "patrol", route: "zuoying", speed: 2.2, phase: 0, name: ["左營軍港海巡艇", "Zuoying Harbor Patrol Boat"] },
  { id: "zy-patrol-2", kind: "patrol", route: "zuoyingOut", speed: 2.2, phase: 0.5, name: ["左營軍港海巡艇", "Zuoying Harbor Patrol Boat"] },
  { id: "qj-fishing-1", kind: "fishing", route: "qijin", speed: 1, phase: 0, name: ["旗津漁港漁船", "Cijin Fishing Boat"] },
  { id: "qj-fishing-2", kind: "fishing", route: "qijinOut", speed: 1, phase: 0.5, name: ["旗津漁港漁船", "Cijin Fishing Boat"] },
  { id: "gs-ferry", kind: "ferry", route: "ferryGushan", speed: 1.3, phase: 0, name: ["鼓山旗津渡輪", "Gushan-Cijin Ferry"] },
  { id: "zz-ferry", kind: "ferry", route: "ferryZhongzhou", speed: 1.3, phase: 0.5, name: ["旗津中洲渡輪", "Cijin-Zhongzhou Ferry"] },
  { id: "qz-fishing", kind: "fishing", route: "qianzhen", speed: 0.9, phase: 0.2, name: ["前鎮漁港漁船", "Cianjhen Fishing Boat"] },
  { id: "xd-fishing-1", kind: "fishing", route: "xingda", speed: 1.1, phase: 0, name: ["興達港漁船", "Xingda Fishing Boat"] },
  { id: "xd-fishing-2", kind: "fishing", route: "xingdaOut", speed: 1.1, phase: 0.5, name: ["興達港漁船", "Xingda Fishing Boat"] },
  { id: "kz-fishing-1", kind: "fishing", route: "kezailiao", speed: 1, phase: 0, name: ["蚵仔寮漁港蚵船", "Kezailiao Oyster Boat"] },
  { id: "kz-fishing-2", kind: "fishing", route: "kezailiao", speed: 1, phase: 0.5, name: ["蚵仔寮漁港蚵船", "Kezailiao Oyster Boat"] },
  { id: "kh-cargo-1", kind: "cargo", route: "harbor", speed: 1.2, phase: 0, name: [...HARBOR_CARGO] },
  { id: "kh-cargo-2", kind: "cargo", route: "harbor", speed: 1.2, phase: 0.5, name: [...HARBOR_CARGO] },
  { id: "ly-cargo", kind: "cargo", route: "linyuan", speed: 1.1, phase: 0.1, name: ["林園港小貨輪", "Linyuan Port Freighter"] },
  { id: "bay-yacht", kind: "yacht", route: "bay", speed: 1.7, phase: 0, name: ["海灣遊艇", "Bay Yacht"] },
];

// 取樣好的航線：id → {pts, len, closed, ...航線欄位}
// data 為城市資料檔 decor.json 的 vessel_routes（id → {loop, port, portEn, pts}，pts 為世界座標）；有資料時用資料，沒有時用上面的內建 ROUTES
export function buildRoutes(data = null) {
  const src = usableRoutes(data) ?? ROUTES;
  const out = {};
  for (const [id, r] of Object.entries(src)) out[id] = { id, ...r, ...sampleRoute(r.pts, r.loop, 160) };
  return out;
}

// 資料航線：至少一條、每條至少 2 個路點，否則視為沒有（回 null）
function usableRoutes(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const ids = Object.keys(data);
  if (!ids.length) return null;
  const ok = ids.every((id) => Array.isArray(data[id]?.pts) && data[id].pts.length >= 2 && data[id].pts.every((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])));
  return ok ? data : null;
}

// 船隻清單：data 為 decor.json 的 vessel_boats（陣列，欄位同 BOATS）；有資料時用資料，沒有時用內建 BOATS
export function buildBoats(data = null) {
  return Array.isArray(data) && data.length ? data : BOATS;
}

// 檢查每條航線：取樣點落在島頂面內的點數（必須 0）、離岸線最小距離（至少 MARGIN）
export function checkRoutes(scene, routes = buildRoutes()) {
  const land = makeLand(scene);
  return Object.values(routes).map((r) => {
    let bad = 0;
    let minShore = Infinity;
    for (const p of r.pts) {
      if (land.isLand(p)) bad++;
      minShore = Math.min(minShore, land.shoreDist(p));
    }
    return { id: r.id, port: r.port, points: r.pts.length, land: bad, minShore: Number(minShore.toFixed(2)), length: Number(r.len.toFixed(1)) };
  });
}

// ── 機場 ──
// 設定來源：CITY.vessels.airports（陣列，多座，各自有 heading_deg 跑道方位、planes 飛機數、name、id）；
// 沒有 airports 時用舊格式 CITY.vessels.airport（單座，跑道固定沿東西向，等於 heading_deg 90）。
export function airportConfigs() {
  const V = CITY.vessels ?? {};
  if (Array.isArray(V.airports) && V.airports.length) return V.airports;
  return V.airport ? [V.airport] : [];
}

// 飛機路徑與機場建物的設計尺寸對應的跑道長度；實際跑道長度與它的比值 k 用來等比縮放（基準城市 k 恰為 1）
export const DESIGN_RUNWAY_LEN = 28;

// 跑道方位（羅盤方位角，度，正北 0、順時針）換成世界座標的單位向量 [dx, dz]（x 向東、z 向南）；90 度（正東）回傳精確的 [1, 0]
function headingDir(deg) {
  const r = (deg * Math.PI) / 180;
  const snap = (v) => (Math.abs(v) < 1e-12 ? 0 : v);
  return [snap(Math.sin(r)), snap(-Math.cos(r))];
}

// 一座機場的布局：跑道中心 (cx, cz)、跑道座標 (u 沿跑道方向、v 在跑道右手邊) 換世界座標的 rel(u, v)
// 方位 90 度時 rel(u, v) = [cx + u, cz + v]，與只有單座向東的舊版相同
function layoutOf(scene, A) {
  const isl = scene.islands.find((d) => d.districts.includes(A.district));
  const [cx, cz] = toWorld(A.lat, A.lng, isl.xform);
  const half = A.runwayLen / 2;
  const lane = A.taxiOffset;
  const heading = A.heading_deg ?? 90;
  const [dx, dz] = headingDir(heading);
  const east = dx === 1 && dz === 0;
  const rel = east ? (u, v) => [cx + u, cz + v] : (u, v) => [cx + u * dx - v * dz, cz + u * dz + v * dx];
  // 清空裝飾（房子、樹、路燈）的範圍：跑道、滑行道與航廈（軸對齊外框；跑道斜向時取旋轉後矩形的外接框）
  let keepout;
  if (east) {
    keepout = { x0: cx - half - A.keepoutPad - 1.5, x1: cx + half + A.keepoutPad, z0: cz - A.runwayWidth / 2 - A.keepoutPad, z1: cz + lane + 2.2 };
  } else {
    const u0 = -half - A.keepoutPad - 1.5;
    const u1 = half + A.keepoutPad;
    const v0 = -A.runwayWidth / 2 - A.keepoutPad;
    const v1 = lane + 2.2;
    const cs = [rel(u0, v0), rel(u1, v0), rel(u1, v1), rel(u0, v1)];
    keepout = { x0: Math.min(...cs.map((c) => c[0])), x1: Math.max(...cs.map((c) => c[0])), z0: Math.min(...cs.map((c) => c[1])), z1: Math.max(...cs.map((c) => c[1])) };
  }
  return {
    id: A.id ?? null,
    name: A.name ?? null,
    planes: A.planes ?? VESSELS.plane.planes,
    heading,
    k: A.runwayLen / DESIGN_RUNWAY_LEN,
    // 跑道座標的航向（atan2(du, dv)，向 +u 為 π/2）換成世界航向要加的角度
    yawOff: east ? 0 : Math.PI / 2 - (heading * Math.PI) / 180,
    isl: isl.isl,
    cx,
    cz,
    half,
    width: A.runwayWidth,
    lane,
    rel,
    keepout,
  };
}

// 全部機場的布局（陣列；沒有機場設定時為空陣列）。cfgs 預設讀城市設定，測試可傳入自訂設定
export function airportLayouts(scene, cfgs = airportConfigs()) {
  return cfgs.map((A) => layoutOf(scene, A));
}

// 第一座機場的布局（舊介面；視角與只關心單座機場的呼叫端用）
export function airportLayout(scene, A = airportConfigs()[0]) {
  return layoutOf(scene, A);
}

// 從裝飾資料（decor.json 的 houses、trees、props）清掉落在任一範圍內的項目；篩選條件與 engine/decor.js 的 keepout 相同
export function clearKeepout(decor, boxes) {
  if (!boxes.length) return decor;
  const out = ([x, z]) => boxes.some((b) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1);
  return { ...decor, houses: decor.houses.filter((h) => !out(h)), trees: decor.trees.filter((t) => !out(t)), props: decor.props.filter((q) => !out(q)) };
}

// 飛機一個週期的路徑：停機坪 → 滑行 → 起飛滾行 → 爬升 → 繞一圈（逆時針，每次左轉）→ 進場 → 降落 → 滑回停機坪。
// 控制點：[u, v, 高度, 速度, 階段]；u 向東、v 向南（跑道座標，原點在跑道中心）；階段名描述「由此點到下一點」。
// 起飛向東、降落向東（同一個使用方向）；爬升與下降的高度是相對於島頂面。
const H = 8.6;
export const PLANE_CONTROLS = [
  [-8, 1.7, 0, 0.7, "taxi"],
  [-11.5, 1.7, 0, 1.9, "taxi"],
  [-13.4, 1.7, 0, 1.6, "taxi"],
  [-14.3, 1.25, 0, 1.2, "taxi"],
  [-14.5, 0.85, 0, 1.2, "taxi"],
  [-14.3, 0.45, 0, 1.2, "taxi"],
  [-13.4, 0, 0, 1.5, "taxi"],
  [-11.5, 0, 0, 2.6, "takeoff"],
  [-8, 0, 0, 5, "takeoff"],
  [-3, 0, 0, 8.5, "takeoff"],
  [2.5, 0, 0, 11, "takeoff"],
  [6.5, 0, 0.5, 12, "climb"],
  [11.5, -0.6, 2, 12.5, "climb"],
  [18.5, -2.4, 4.4, 12.5, "climb"],
  [27, -7.5, 6.6, 12.5, "climb"],
  [35, -16, 8, 12.5, "cruise"],
  [38, -27, H, 12.5, "cruise"],
  [31, -34, H, 12.5, "cruise"],
  [16, -36, H, 12.5, "cruise"],
  [-2, -35.5, H, 12.5, "cruise"],
  [-20, -33, H, 12.5, "cruise"],
  [-36, -27, H - 0.4, 12, "cruise"],
  [-47, -17, H - 1.4, 11.5, "approach"],
  [-50, -7, 5.8, 10.5, "approach"],
  [-47, -1.6, 4.2, 9.5, "approach"],
  [-38, 0, 3.1, 9, "approach"],
  [-29, 0, 2.2, 8.5, "approach"],
  [-21, 0, 1.4, 8, "approach"],
  [-15, 0, 0.55, 7.2, "landing"],
  [-10, 0, 0.05, 6.2, "landing"],
  [-5, 0, 0, 5, "landing"],
  [1, 0, 0, 3.6, "landing"],
  [6, 0, 0, 2.4, "landing"],
  [9, 0, 0, 1.8, "taxi"],
  [9.9, 0.4, 0, 1.4, "taxi"],
  [10.1, 0.85, 0, 1.4, "taxi"],
  [9.8, 1.35, 0, 1.4, "taxi"],
  [8.9, 1.7, 0, 1.8, "taxi"],
  [3, 1.7, 0, 2.3, "taxi"],
  [-3, 1.7, 0, 2.3, "taxi"],
];

// 取樣成逐點表：{x, y, z（相對跑道中心）, t（行進時間，秒，不含停機）, yaw, pitch, bank, phase}
// 另回傳 travel（行進秒數）、cycle（含停機 dwell）、runway（兩段占用跑道的時間區間，供兩架錯開）
// A 為機場設定（跑道長度、寬度）；跑道長度與設計尺寸 DESIGN_RUNWAY_LEN 不同時，水平座標等比縮放 k 倍（高度與速度不變）
export function buildPlanePath(per = 18, A = airportConfigs()[0]) {
  const k = A.runwayLen / DESIGN_RUNWAY_LEN;
  const ctrl = PLANE_CONTROLS.map((c) => [c[0] * k, c[2], c[1] * k]);
  const { pts, ctrl: ci } = splineDense(ctrl, true, per);
  const n = pts.length;
  // 每個取樣點的速度：沿所在線段在兩端控制點的速度之間線性內插
  const speeds = new Array(n);
  const phases = new Array(n);
  const segOf = (i) => {
    let k = ci.length - 1;
    while (ci[k] > i) k--;
    return k;
  };
  for (let i = 0; i < n; i++) {
    const k = segOf(i);
    const a = ci[k];
    const b = k + 1 < ci.length ? ci[k + 1] : n;
    const f = (i - a) / (b - a);
    speeds[i] = PLANE_CONTROLS[k][3] + (PLANE_CONTROLS[(k + 1) % PLANE_CONTROLS.length][3] - PLANE_CONTROLS[k][3]) * f;
    phases[i] = PLANE_CONTROLS[k][4];
    pts[i][1] = Math.max(0, pts[i][1]);
  }
  const t = [0];
  for (let i = 1; i <= n; i++) {
    const a = pts[i - 1];
    const b = pts[i % n];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    t.push(t[i - 1] + (2 * d) / (speeds[i - 1] + speeds[i % n]));
  }
  const travel = t[n];
  const rows = [];
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const nx = pts[(i + 1) % n];
    const pv = pts[(i - 1 + n) % n];
    const dx = nx[0] - pv[0];
    const dy = nx[1] - pv[1];
    const dz = nx[2] - pv[2];
    rows.push({ x: p[0], y: p[1], z: p[2], t: t[i], yaw: Math.atan2(dx, dz), pitch: p[1] > 0.02 ? Math.atan2(dy, Math.hypot(dx, dz)) : 0, bank: 0, phase: phases[i] });
  }
  // 側傾：與航向變化率成正比（左轉為正）
  for (let i = 0; i < n; i++) {
    const a = rows[(i - 1 + n) % n];
    const b = rows[(i + 1) % n];
    let dyaw = b.yaw - a.yaw;
    while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
    while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
    const dt = Math.max(1e-6, t[i + 1] - t[i] + (i === 0 ? t[n] - t[n - 1] : t[i] - t[i - 1]));
    const rate = dyaw / dt;
    rows[i].bank = rows[i].y > 0.3 ? Math.max(-VESSELS.plane.bankMax, Math.min(VESSELS.plane.bankMax, rate * VESSELS.plane.bankGain)) : 0;
  }
  // 占用跑道的時間（|v| ≤ 寬度一半、|u| ≤ 半長、高度 ≤ 0.3）
  const spans = [];
  let from = null;
  for (let i = 0; i <= n; i++) {
    const r = rows[i % n];
    const on = Math.abs(r.z) <= A.runwayWidth / 2 + 0.05 && Math.abs(r.x) <= A.runwayLen / 2 + 0.5 && r.y <= 0.3;
    if (on && from === null) from = i === n ? 0 : t[i];
    if (!on && from !== null) {
      spans.push([from, t[i]]);
      from = null;
    }
  }
  return { rows, travel, cycle: travel + VESSELS.plane.dwell, runway: spans };
}
