// 今天吃什麼第二版（設計稿 doc/design-draw-v2-20261125.md）的純函式：起點、依距離與種類篩候選、放寬距離、不重複紀錄。
// 不碰 DOM 與 Three.js；對話框與接線在 draw.js、main.js。
// 條目格式與側欄 entries 相同：{ p: { id, kind, district, wx, wz }, d: seed.json 一筆（lat、lng、district、meal_slots、best_time） }。
import { DRAW } from "./config.js";
import { slotsOf } from "./filter.js";
import { haversineM } from "./visits-core.js";

export const DISTRICT_ONLY = "district";

const validLat = (n) => Number.isFinite(n) && n >= -90 && n <= 90;
const validLng = (n) => Number.isFinite(n) && n >= -180 && n <= 180;
const hasCoord = (e) => !!e.d && validLat(e.d.lat) && validLng(e.d.lng);

// ── 起點 ──

// 世界座標（x、z）最近的一筆景點或美食；不直接把畫面座標換回經緯度，因為島與島之間有拉開的接縫。回傳條目，沒有條目回傳 null
export function nearestEntryTo(entries, x, z) {
  let best = null;
  let bd = Infinity;
  for (const e of entries) {
    const d = (e.p.wx - x) ** 2 + (e.p.wz - z) ** 2;
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

// 畫面中心起點：{ kind: "center", lat, lng, entry }；最近的條目沒有座標時回傳 null
export function centerOrigin(entries, x, z) {
  const entry = nearestEntryTo(entries, x, z);
  return entry && hasCoord(entry) ? { kind: "center", lat: entry.d.lat, lng: entry.d.lng, entry } : null;
}

// 行政區起點：該區所有景點與美食經緯度的平均；該區沒有任何有座標的條目回傳 null
export function districtOrigin(entries, district) {
  let n = 0;
  let sLat = 0;
  let sLng = 0;
  for (const e of entries) {
    if ((e.d?.district ?? e.p.district) !== district || !hasCoord(e)) continue;
    n++;
    sLat += e.d.lat;
    sLng += e.d.lng;
  }
  return n ? { kind: "district", district, lat: sLat / n, lng: sLng / n, count: n } : null;
}

// 定位點離最近一筆景點或美食的距離（公尺）；沒有任何有座標的條目回傳 Infinity
export function nearestDistanceM(entries, lat, lng) {
  let best = Infinity;
  for (const e of entries) {
    if (!hasCoord(e)) continue;
    const m = haversineM(lat, lng, e.d.lat, e.d.lng);
    if (m < best) best = m;
  }
  return best;
}

// 我的位置起點：pos 為 { lat, lng }。座標異常回傳 { ok: false, reason: "invalid" }；
// 離最近一筆景點或美食超過 outsideKm 回傳 { ok: false, reason: "outside", km }（呼叫端退回畫面中心）；否則 { ok: true, origin }
export function positionOrigin(pos, entries, outsideKm = DRAW.outsideKm) {
  if (!pos || !validLat(pos.lat) || !validLng(pos.lng)) return { ok: false, reason: "invalid" };
  const km = nearestDistanceM(entries, pos.lat, pos.lng) / 1000;
  if (!(km <= outsideKm)) return { ok: false, reason: "outside", km };
  return { ok: true, origin: { kind: "me", lat: pos.lat, lng: pos.lng } };
}

// 起點到某條目的直線距離（公尺）；任一邊沒有座標回傳 null
export function distanceFrom(origin, e) {
  if (!origin || !hasCoord(e)) return null;
  return haversineM(origin.lat, origin.lng, e.d.lat, e.d.lng);
}

// ── 候選 ──

// 種類：food 只美食、spot 只景點、both 都抽
export function kindOk(e, kind) {
  return kind === "both" ? e.p.kind === "food" || e.p.kind === "spot" : e.p.kind === kind;
}

// 時段規則（與舊版抽籤相同）：側欄有勾時段 chips（explicit）時，時段已由側欄篩選處理；否則限定目前用餐時段（nowSlot 為 null 時不限定）。
// 景點用 best_time（slotsOf 處理）
export function slotOk(e, nowSlot, explicit) {
  return explicit || !nowSlot || slotsOf(e.d).includes(nowSlot);
}

// 依種類、時段、範圍篩候選。list：側欄篩選結果（panel.result）。
// range：公尺數（Infinity 為不限）或 DISTRICT_ONLY（只抽 origin.district 這一區，不看距離）
export function pickCandidates(list, { origin, kind, nowSlot, explicit, range }) {
  const byDistrict = range === DISTRICT_ONLY;
  return list.filter((e) => {
    if (!kindOk(e, kind) || !slotOk(e, nowSlot, explicit)) return false;
    if (byDistrict) return (e.d?.district ?? e.p.district) === origin.district;
    if (range === Infinity) return true;
    const m = distanceFrom(origin, e);
    return m !== null && m <= range;
  });
}

// 放寬順序中，從 range 往後的各段（含自己）；range 不在順序中時只有自己
export function relaxSteps(range, order = DRAW.relaxOrder) {
  const i = order.indexOf(range);
  return i < 0 ? [range] : order.slice(i);
}

// 找候選：0 家時只放寬距離（500 m、1 km、3 km、不限）；行政區模式與側欄篩選都不放寬。
// 回傳 { list, range（實際使用）, requested, relaxed（是否放寬過）, empty（沒有候選時為 "district" 或 "all"，否則 null） }
export function resolveCandidates(list, opts, order = DRAW.relaxOrder) {
  const requested = opts.range;
  if (requested === DISTRICT_ONLY) {
    const out = pickCandidates(list, opts);
    return { list: out, range: requested, requested, relaxed: false, empty: out.length ? null : "district" };
  }
  for (const range of relaxSteps(requested, order)) {
    const out = pickCandidates(list, { ...opts, range });
    if (out.length) return { list: out, range, requested, relaxed: range !== requested, empty: null };
  }
  return { list: [], range: Infinity, requested, relaxed: false, empty: "all" };
}

// ── 不重複 ──

// 條件的比對字串：任何一項不同就視為另一組條件
export const conditionKey = (parts) => JSON.stringify(parts);

// 同一組條件下抽過的不再抽，抽完重置；條件（key）一變就清空。只放記憶體。
// pick(list, key, rand)：回傳 { entry, restarted }；list 為空回傳 { entry: null, restarted: false }。restarted 表示這次是抽完一輪後重新開始
export function createNoRepeat() {
  let curKey = null;
  let seen = new Set();
  return {
    pick(list, key, rand) {
      if (key !== curKey) {
        curKey = key;
        seen = new Set();
      }
      if (!list.length) return { entry: null, restarted: false };
      let pool = list.filter((e) => !seen.has(e.p.id));
      let restarted = false;
      if (!pool.length) {
        seen = new Set();
        pool = list;
        restarted = true;
      }
      const entry = pool[Math.floor(rand() * pool.length)];
      seen.add(entry.p.id);
      return { entry, restarted };
    },
    reset() {
      curKey = null;
      seen = new Set();
    },
    get size() {
      return seen.size;
    },
  };
}
