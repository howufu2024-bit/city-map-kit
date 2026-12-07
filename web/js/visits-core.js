// 到場集章的純函式（不碰 DOM、不碰 localStorage、不碰定位 API）：距離、半徑分級、定位精度門檻、用餐時段判斷、
// 本機紀錄的解析與合併、路線進度與完成判定。由 tools/stamps/test_visits_core.mjs 在 node 下測試，由 visits.js 在瀏覽器使用。
// 設計稿：doc/design-stamps-v2-20261030.md。
// 紀錄格式（版本 1）：{ v: 1, visits: { 景點 id: { t: 蓋章時間 ms, s: 時段代號或空字串 } }, routes: { 路線 id: 第一次集滿的時間 ms } }。
// 座標不屬於紀錄：定位結果只用來算距離，不進任何儲存、不進 console、不進網路請求。
import { MEAL, VISIT } from "./config.js";
import { slotAt, slotsOf } from "./filter.js";

export const VISITS_VERSION = 1;
// 時間下限（專案上線月份）與上限（現在加一天，容許裝置時鐘些微超前）；超出範圍的項目視為壞資料丟棄
export const MIN_T = Date.UTC(2026, 9, 1);
export const MAX_AHEAD_MS = 86400000;
const POI_ID = /^[A-Za-z0-9-]{1,40}$/;
const SLOT_IDS = new Set(MEAL.slots.map((s) => s.id));

export const emptyVisits = () => ({ v: VISITS_VERSION, visits: {}, routes: {} });

// ── 距離與到場判斷 ──

const toRad = (d) => (d * Math.PI) / 180;

// 兩點大圓距離（公尺，haversine，地球半徑 6371008.8 m）
export function haversineM(lat1, lng1, lat2, lng2) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// 到場半徑（公尺）：座標只到路段級（geocode.method 為 road）用大半徑，其餘用小半徑
export const radiusFor = (method) => (method === "road" ? VISIT.roadRadiusM : VISIT.radiusM);

const validLat = (n) => Number.isFinite(n) && n >= -90 && n <= 90;
const validLng = (n) => Number.isFinite(n) && n >= -180 && n <= 180;

// 判斷一次定位結果能不能在這個景點蓋章。pos：{ lat, lng, accuracy }；poi：seed.json 一筆（lat、lng、geocode.method）。
// 回傳 { ok: true, distance, radius } 或 { ok: false, reason: "invalid" | "nodata" | "accuracy" | "far", distance?, radius?, accuracy? }
export function judgeVisit(pos, poi) {
  if (!pos || !validLat(pos.lat) || !validLng(pos.lng)) return { ok: false, reason: "invalid" };
  if (!poi || !validLat(poi.lat) || !validLng(poi.lng)) return { ok: false, reason: "nodata" };
  const radius = radiusFor(poi.geocode?.method);
  const accuracy = pos.accuracy;
  // 沒有精度或精度太差都不判斷（沒有精度就無從得知可信度）
  if (!Number.isFinite(accuracy) || accuracy < 0 || accuracy > VISIT.maxAccuracyM) return { ok: false, reason: "accuracy", accuracy: Number.isFinite(accuracy) ? Math.round(accuracy) : null, radius };
  const distance = Math.round(haversineM(pos.lat, pos.lng, poi.lat, poi.lng));
  return distance <= radius ? { ok: true, distance, radius } : { ok: false, reason: "far", distance, radius };
}

// 距離的顯示用數值：1000 公尺以上換公里（一位小數），否則公尺取到 10 的倍數（定位本來就有誤差，不假裝精確）
export function distanceParts(m) {
  if (!Number.isFinite(m) || m < 0) return { value: 0, unit: "m" };
  if (m >= 1000) return { value: Math.round(m / 100) / 10, unit: "km" };
  return { value: Math.max(10, Math.round(m / 10) * 10), unit: "m" };
}

// ── 時間 ──

// 台北時區的當日分鐘（0 至 1439）
export function taipeiMinutesOf(ms) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour").value) % 24;
  const m = Number(parts.find((p) => p.type === "minute").value);
  return h * 60 + m;
}

// 台北時區的日期文字 YYYY-MM-DD
export function visitDateText(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : 0);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

// 蓋章當下的時段標記：現在所屬時段（MEAL.slots，夜間跨午夜）在這家店的推薦時段（美食 meal_slots、景點 best_time）內就回傳時段代號，否則空字串
export function slotForVisit(ms, d) {
  const s = slotAt(taipeiMinutesOf(ms));
  return s && slotsOf(d).includes(s) ? s : "";
}

// ── 紀錄解析、序列化、合併 ──

const validT = (t, now) => typeof t === "number" && Number.isFinite(t) && t >= MIN_T && t <= now + MAX_AHEAD_MS;

export function serializeVisits(data) {
  return JSON.stringify({ v: VISITS_VERSION, visits: data.visits, routes: data.routes });
}

// 解析儲存字串。validIds 為合法景點 id 的 Set（可省略，省略時只檢查 id 格式）；now 為現在的毫秒時間。
// 壞 JSON、不是物件、版本比目前新時回傳空紀錄；單筆壞資料（未知景點、時間在未來或太早、時段代號不合法）只丟該筆。
// 回傳 { data, changed }：changed 為 true 表示內容經過清理，呼叫端應寫回。
export function parseVisits(raw, validIds = null, now = Date.now()) {
  if (raw === null || raw === undefined || raw === "") return { data: emptyVisits(), changed: false };
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { data: emptyVisits(), changed: false };
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || !Number.isFinite(obj.v) || obj.v > VISITS_VERSION || obj.v < 1) return { data: emptyVisits(), changed: false };
  const data = emptyVisits();
  const own = (o) => (o && typeof o === "object" && !Array.isArray(o) ? Object.entries(o) : []);
  for (const [id, e] of own(obj.visits)) {
    if (!POI_ID.test(id) || (validIds && !validIds.has(id)) || !e || typeof e !== "object" || !validT(e.t, now)) continue;
    data.visits[id] = { t: Math.round(e.t), s: typeof e.s === "string" && SLOT_IDS.has(e.s) ? e.s : "" };
  }
  for (const [id, t] of own(obj.routes)) {
    if (!POI_ID.test(id) || !validT(t, now)) continue;
    data.routes[id] = Math.round(t);
  }
  return { data, changed: serializeVisits(data) !== raw };
}

// 蓋一次章，回傳新紀錄（不改傳入的物件）。同一景點只記第一次（t 保留最早）；之後在時段內再蓋，補上時段標記。
// 回傳 { data, added, upgraded }：added 為第一次蓋，upgraded 為補上時段標記
export function recordVisit(data, id, ms, slot = "") {
  const s = SLOT_IDS.has(slot) ? slot : "";
  const old = data.visits[id];
  const next = { ...data, visits: { ...data.visits } };
  if (!old) {
    next.visits[id] = { t: Math.round(ms), s };
    return { data: next, added: true, upgraded: false };
  }
  const t = Math.min(old.t, Math.round(ms));
  const upgraded = !old.s && !!s;
  next.visits[id] = { t, s: old.s || s };
  return { data: next, added: false, upgraded };
}

// 合併兩份紀錄（本機與雲端、或兩台裝置）：景點取聯集，同一景點 t 取較早、時段標記取有值的（兩邊都有值時取較早那筆的）；路線完成時間取較早
export function mergeVisits(a, b) {
  const out = emptyVisits();
  for (const id of new Set([...Object.keys(a.visits), ...Object.keys(b.visits)])) {
    const x = a.visits[id];
    const y = b.visits[id];
    if (!x || !y) {
      out.visits[id] = { ...(x || y) };
      continue;
    }
    const first = x.t <= y.t ? x : y;
    const other = first === x ? y : x;
    out.visits[id] = { t: first.t, s: first.s || other.s };
  }
  for (const id of new Set([...Object.keys(a.routes), ...Object.keys(b.routes)])) {
    const x = a.routes[id];
    const y = b.routes[id];
    out.routes[id] = x === undefined ? y : y === undefined ? x : Math.min(x, y);
  }
  return out;
}

// 雲端同步用（對應 worker/src/api-user.js 的 /api/visits/merge）：單次上限與路線 id 格式
export const SYNC_MAX_VISITS = 500;
export const SYNC_MAX_ROUTES = 50;
const ROUTE_ID = /^[a-z0-9-]{1,40}$/;

// 送雲端前的過濾：只留景點 id 合法（validIds 可省略）、t 在範圍內、時段合法的項目，路線 id 須符合格式；超過單次上限的部分截掉。
// 回傳 { v: 1, visits, routes }（新物件，不改傳入的紀錄）
export function visitsPayload(data, now = Date.now(), validIds = null) {
  const out = emptyVisits();
  for (const [id, e] of Object.entries(data?.visits ?? {})) {
    if (Object.keys(out.visits).length >= SYNC_MAX_VISITS) break;
    if (!POI_ID.test(id) || (validIds && !validIds.has(id)) || !e || !validT(e.t, now) || !Number.isInteger(e.t)) continue;
    out.visits[id] = { t: e.t, s: typeof e.s === "string" && SLOT_IDS.has(e.s) ? e.s : "" };
  }
  for (const [id, t] of Object.entries(data?.routes ?? {})) {
    if (Object.keys(out.routes).length >= SYNC_MAX_ROUTES) break;
    if (!ROUTE_ID.test(id) || !validT(t, now) || !Number.isInteger(t)) continue;
    out.routes[id] = t;
  }
  return out;
}

// 兩份紀錄內容是否相同（比對用，決定要不要寫回本機、要不要提示）
export const sameVisits = (a, b) => serializeVisits(sortedVisits(a)) === serializeVisits(sortedVisits(b));
function sortedVisits(d) {
  const sort = (o) => Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
  return { visits: sort(d.visits), routes: sort(d.routes) };
}

export const visitCount = (data) => Object.keys(data.visits).length;
export const hasVisit = (data, id) => Object.prototype.hasOwnProperty.call(data.visits, id);

// ── 路線 ──

// 一日行程轉集章路線：{ id, name, name_en, color, pois }（pois 依行程順序、去重）
export function routesFromItineraries(list) {
  const out = [];
  for (const it of Array.isArray(list) ? list : []) {
    if (!it || typeof it.id !== "string" || !Array.isArray(it.schedule)) continue;
    const pois = [];
    for (const s of it.schedule) if (s && typeof s.poi === "string" && !pois.includes(s.poi)) pois.push(s.poi);
    if (pois.length) out.push({ id: it.id, name: it.name, name_en: it.name_en, color: it.color, pois });
  }
  return out;
}

// 主題路線（data/stamp-routes.json）轉集章路線：欄位同一日行程路線，另帶 theme: true 與時間表（schedule：time、poi、minutes、note、from）。
// 路線 id 與已有路線（takenIds，通常是一日行程）重複、id 格式不合、或重複出現時丟棄該條，避免進度與完成紀錄互相覆蓋。
export function routesFromStampRoutes(list, takenIds = []) {
  const seen = new Set(takenIds);
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || typeof r.id !== "string" || !ROUTE_ID.test(r.id) || seen.has(r.id) || !Array.isArray(r.schedule)) continue;
    const schedule = r.schedule.filter((s) => s && typeof s.poi === "string");
    const pois = [];
    for (const s of schedule) if (!pois.includes(s.poi)) pois.push(s.poi);
    if (!pois.length) continue;
    seen.add(r.id);
    out.push({
      id: r.id, name: r.name, name_en: r.name_en, color: r.color, pois, theme: true, intro: r.intro, intro_en: r.intro_en,
      weekdays: r.weekdays, weekdays_note: r.weekdays_note, weekdays_note_en: r.weekdays_note_en, notes: r.notes, notes_en: r.notes_en, schedule,
    });
  }
  return out;
}

// 全部集章路線：一日行程在前，主題路線在後（id 衝突時主題路線讓位）
export function buildRoutes(itineraries, stampRoutes) {
  const day = routesFromItineraries(itineraries);
  return [...day, ...routesFromStampRoutes(stampRoutes, day.map((r) => r.id))];
}

// 路線目前的進度，完全由「已蓋章的景點」即時算出。
// earned：曾經集滿過（紀錄裡有完成時間）；extra：已拿到完成但路線後來加了站，目前還缺幾站；next：依路線順序第一個未蓋的景點 id
export function routeState(route, data) {
  const missing = route.pois.filter((id) => !hasVisit(data, id));
  const total = route.pois.length;
  const done = total - missing.length;
  const complete = total > 0 && missing.length === 0;
  const doneAt = data.routes[route.id];
  const earned = doneAt !== undefined;
  return { done, total, complete, missing, next: missing[0] ?? null, earned, doneAt: doneAt ?? null, extra: earned && !complete ? missing.length : 0 };
}

// 第一次集滿的路線寫入完成時間（已有紀錄的不動，之後路線加站也不撤銷）。
// 完成時間取該路線各站蓋章時間的最大值（不晚於 now），這樣補算舊紀錄時日期仍是實際集滿那天。回傳 { data, completed: [路線 id] }
export function completeRoutes(data, routes, now = Date.now()) {
  const next = { ...data, routes: { ...data.routes } };
  const completed = [];
  for (const r of routes) {
    if (next.routes[r.id] !== undefined) continue;
    const st = routeState(r, data);
    if (!st.complete) continue;
    const t = Math.min(now, Math.max(...r.pois.map((id) => data.visits[id].t)));
    next.routes[r.id] = t;
    completed.push(r.id);
  }
  return { data: next, completed };
}

// 某景點屬於哪些路線（依傳入順序）
export const routesOfPoi = (id, routes) => routes.filter((r) => r.pois.includes(id));

// ── 本機測試用的定位覆寫（只在 localhost、127.0.0.1、[::1] 生效，正式網域一律回傳 null） ──
// ?__geo=緯度,經度,精度（公尺，省略時 10）→ { kind: "pos", lat, lng, accuracy }；?__geo=deny → 拒絕權限；?__geo=timeout → 逾時；?__geo=unavailable → 無法取得位置
export function parseGeoOverride(search, hostname) {
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(String(hostname))) return null;
  const v = new URLSearchParams(search || "").get("__geo");
  if (!v) return null;
  if (v === "deny" || v === "timeout" || v === "unavailable") return { kind: v };
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?))?$/.exec(v);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!validLat(lat) || !validLng(lng)) return null;
  return { kind: "pos", lat, lng, accuracy: m[3] === undefined ? 10 : Number(m[3]) };
}

// ── 章色（網頁集章冊與路線證書共用，兩邊必須同一個函式）──
// 章上的白色分類圖示要與底色達 WCAG 圖形對比 3:1。路線色太淺時，保持色相與飽和度、降低 HSL 亮度到達標為止。
export const STAMP_MIN_CONTRAST = 3;
// 不屬於任何路線的章（足跡、景點卡片）的原本配色
export const STAMP_DEFAULT_COLOR = "#c43a63";
const HEX6 = /^#[0-9a-f]{6}$/i;

function relLuminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

// 兩個 #rrggbb 色的 WCAG 對比值（1 到 21）
export function contrastRatio(a, b) {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexToHsl(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const v = (u) => Math.round((u + m) * 255).toString(16).padStart(2, "0");
  return `#${v(r)}${v(g)}${v(b)}`;
}

// 章上實際使用的顏色：輸入路線色（#rrggbb），輸出與白色對比至少 3:1 的顏色；已達標者原樣（轉小寫）回傳，格式不合退回 STAMP_DEFAULT_COLOR 的處理結果
export function stampColor(color) {
  const hex = HEX6.test(String(color)) ? String(color).toLowerCase() : STAMP_DEFAULT_COLOR;
  if (contrastRatio(hex, "#ffffff") >= STAMP_MIN_CONTRAST) return hex;
  const [h, s, l0] = hexToHsl(hex);
  for (let l = l0; l > 0; l -= 0.005) {
    const out = hslToHex(h, s, l);
    if (contrastRatio(out, "#ffffff") >= STAMP_MIN_CONTRAST) return out;
  }
  return "#000000";
}
