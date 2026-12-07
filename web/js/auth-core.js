// 登入與使用者功能的純函式（不碰 DOM、不碰網路）：API 位址解析、登入回傳解析、集章合併前過濾與合併、
// 投稿與行程的前端驗證（規則與 worker/src/api-user.js 相同）、分享網址、使用者行程轉路線。
// 由 tools/auth/test_auth_core.mjs 在 node 下測試，由 auth.js、auth-ui.js、main.js 在瀏覽器使用。
import { isLocalHost } from "./transit-live-core.js";
import { CITY } from "./city.js";

// 從地址取行政區：地址含「<城市前綴><區名>」時回傳區名（前綴與區尾字來自 CITY），否則空字串
const escRe = (s) => s.replace(/[.*+?^${}()|[\\\]]/g, "\\$&");
const ADDR_RE = new RegExp(`${escRe(CITY.address_prefix)}(.{2,3}${escRe(CITY.admin.district_suffix)})`);
export const districtOfAddress = (addr) => (ADDR_RE.exec(addr || "") || [])[1] || "";

// 後端接受的蓋章時間下限（2020-01-01 UTC）與上限（現在加一天）
export const STAMP_T_MIN = Date.parse("2020-01-01T00:00:00Z");
export const STAMP_T_MAX_AHEAD = 86400e3;

export const LIMITS = { name: 60, address: 100, note: 200, url: 500, title: 50, stopsMin: 1, stopsMax: 12, stayMin: 5, stayMax: 600 };

// API 位址：預設 AUTH.api；只有本機頁面（isLocalHost）接受 ?api= 覆寫，且必須是 http(s) 網址，去掉結尾斜線與路徑以外的部分
export function resolveApi(search, hostname, base) {
  if (isLocalHost(hostname)) {
    const v = new URLSearchParams(search).get("api");
    if (v) {
      try {
        const u = new URL(v);
        if (u.protocol === "http:" || u.protocol === "https:") return u.origin;
      } catch {
        // 不是合法網址：用預設
      }
    }
  }
  return base.replace(/\/+$/, "");
}

// 登入回到頁面時的網址片段：#login=ok、#login=error&reason=denied|state|provider；其他回傳 null
export function parseLoginHash(hash) {
  const h = String(hash || "").replace(/^#/, "");
  if (!h.startsWith("login=")) return null;
  const q = new URLSearchParams(h);
  const r = q.get("login");
  if (r === "ok") return { ok: true };
  if (r === "error") {
    const reason = q.get("reason");
    return { ok: false, reason: ["denied", "state", "provider"].includes(reason) ? reason : "provider" };
  }
  return null;
}

// 分享行程代碼（後端：10 至 64 個字元的 base64url）
export const TOKEN_RE = /^[A-Za-z0-9_-]{10,64}$/;
export function parseTripParam(search) {
  const v = new URLSearchParams(search).get("trip");
  return v && TOKEN_RE.test(v) ? v : null;
}

// 分享連結：{頁面來源與路徑}/?trip=TOKEN；英文版帶 lang=en；本機的 ?api= 一併帶上（否則另一個本機視窗會連到正式 API）
export function shareLink(origin, pathname, token, { en = false, api = "" } = {}) {
  const u = new URL(pathname || "/", origin);
  u.search = "";
  u.searchParams.set("trip", token);
  if (en) u.searchParams.set("lang", "en");
  if (api) u.searchParams.set("api", api);
  return u.toString();
}

// 登入的 return_to：目前頁面來源加路徑與查詢，去掉 trip（登入後回到一般地圖）
export function returnTo(origin, pathname, search) {
  const u = new URL(pathname || "/", origin);
  const q = new URLSearchParams(search);
  q.delete("trip");
  u.search = q.toString();
  return u.toString();
}

// ── 集章 ──
// 送出前過濾：只留區名合法、t 是 STAMP_T_MIN 到 now + 1 天之間的整數的項目；舊格式（t 為 0 等）不送。q 轉成字串並截到 40 字
export function stampsPayload(book, now, valid = null) {
  const stamps = {};
  for (const [name, s] of Object.entries(book?.stamps ?? {})) {
    if (valid && !valid.has(name)) continue;
    if (!s || !Number.isInteger(s.t) || s.t < STAMP_T_MIN || s.t > now + STAMP_T_MAX_AHEAD) continue;
    stamps[name] = { t: s.t, q: typeof s.q === "string" ? s.q.slice(0, 40) : "" };
  }
  return { v: 1, stamps };
}

// 合併本機與雲端：同區取較早的 t（t 不合法的本機項目視為沒有章時間，雲端有同區就用雲端的，否則保留本機）
export function mergeBooks(local, cloud, valid = null) {
  const out = {};
  const put = (name, s) => {
    if (valid && !valid.has(name)) return;
    if (!s || typeof s !== "object") return;
    const t = Number.isFinite(s.t) ? s.t : 0;
    const cur = out[name];
    const curOk = cur && cur.t >= STAMP_T_MIN;
    const tOk = t >= STAMP_T_MIN;
    if (!cur || (tOk && (!curOk || t < cur.t))) out[name] = { t, q: typeof s.q === "string" ? s.q : "" };
  };
  for (const [n, s] of Object.entries(cloud?.stamps ?? {})) put(n, s);
  for (const [n, s] of Object.entries(local?.stamps ?? {})) put(n, s);
  return { v: 1, stamps: out };
}

// 兩本集章冊的內容是否相同（合併後是否需要刷新集章冊）
export function sameBook(a, b) {
  const ka = Object.keys(a?.stamps ?? {}).sort();
  const kb = Object.keys(b?.stamps ?? {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a.stamps[k].t === b.stamps[k].t && a.stamps[k].q === b.stamps[k].q);
}

// ── 投稿 ──
// 來源網址：https、有主機名稱、不含帳密、不是 localhost 或 IP，長度 ≤ 500（同 worker/src/api-user.js validSourceUrl）
export function validSourceUrl(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > LIMITS.url) return null;
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const host = u.hostname;
  if (!host.includes(".") || host === "localhost" || host.startsWith("[") || /^\d+(\.\d+){3}$/.test(host)) return null;
  return u.href;
}

// 投稿欄位驗證：回傳 { values, errors }；errors 是 { 欄位: 錯誤代碼 }，代碼為 required、tooLong、badUrl、badCategory
export function validateSubmission(f, categories) {
  const t = (v) => (typeof v === "string" ? v.trim() : "");
  const values = { name: t(f.name), address: t(f.address), category: t(f.category), note: t(f.note), source_url: t(f.source_url) };
  const errors = {};
  if (!values.name) errors.name = "required";
  else if (values.name.length > LIMITS.name) errors.name = "tooLong";
  if (!values.address) errors.address = "required";
  else if (values.address.length > LIMITS.address) errors.address = "tooLong";
  if (!categories.includes(values.category)) errors.category = "badCategory";
  if (values.note.length > LIMITS.note) errors.note = "tooLong";
  if (!values.source_url) errors.source_url = "required";
  else if (!validSourceUrl(values.source_url)) errors.source_url = "badUrl";
  return { values, errors };
}

// 投稿狀態 → 顯示用代碼（文字在 auth-ui.js）；未知狀態原樣回傳
export const SUBMISSION_STATUS = ["pending", "approved", "rejected", "publishing", "published", "failed"];

// ── 行程 ──
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const POI_ID = /^[A-Za-z0-9_-]{1,40}$/;

// 行程草稿驗證與整理成 API 本文：title 1 至 50 字、1 至 12 站、arrive 為 HH:MM、stay 為 5 至 600 的整數（皆選填，空字串視為沒填）
export function tripPayload(draft) {
  const errors = {};
  const title = typeof draft?.title === "string" ? draft.title.trim() : "";
  if (!title) errors.title = "required";
  else if (title.length > LIMITS.title) errors.title = "tooLong";
  const stops = Array.isArray(draft?.stops) ? draft.stops : [];
  if (stops.length < LIMITS.stopsMin) errors.stops = "tooFew";
  else if (stops.length > LIMITS.stopsMax) errors.stops = "tooMany";
  const out = [];
  const stopErrors = [];
  stops.forEach((s, i) => {
    const o = { poi: s?.poi };
    if (typeof o.poi !== "string" || !POI_ID.test(o.poi)) stopErrors[i] = "badPoi";
    const arrive = s?.arrive === undefined || s?.arrive === null ? "" : String(s.arrive).trim();
    if (arrive) {
      if (HHMM.test(arrive)) o.arrive = arrive;
      else stopErrors[i] = "badTime";
    }
    const stayRaw = s?.stay === undefined || s?.stay === null ? "" : String(s.stay).trim();
    if (stayRaw) {
      const n = Number(stayRaw);
      if (Number.isInteger(n) && n >= LIMITS.stayMin && n <= LIMITS.stayMax) o.stay = n;
      else stopErrors[i] = "badStay";
    }
    out.push(o);
  });
  if (stopErrors.some(Boolean)) errors.stopErrors = stopErrors;
  return { body: { title, stops: out }, errors, ok: Object.keys(errors).length === 0 };
}

// 移動陣列中的一項（dir 為 -1 上移、1 下移）；越界回傳原陣列的複本
export function moveItem(list, i, dir) {
  const j = i + dir;
  const out = list.slice();
  if (i < 0 || i >= out.length || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

// 草稿加入一站：同一景點可重複出現（行程可以回到同一處），但總數不得超過上限；回傳 { draft, added }
export function addStop(draft, poiId) {
  const stops = Array.isArray(draft?.stops) ? draft.stops : [];
  if (stops.length >= LIMITS.stopsMax) return { draft, added: false };
  return { draft: { ...draft, stops: [...stops, { poi: poiId }] }, added: true };
}

// API 的行程資料 → 草稿
export function draftFromTrip(t) {
  return { id: t.id, title: t.title, stops: (t.stops || []).map((s) => ({ poi: s.poi, arrive: s.arrive || "", stay: s.stay ? String(s.stay) : "" })) };
}

// 用來在地圖上顯示的路線物件（與 routes.json 相同形狀，另加 user: true、owner、userStops）。
// id 含站點內容的簽章，內容改變時是新的 id（routes.js 以 id 快取折線）
export function tripToRoute(trip, { owner = "", color = "#e0517a", idKey = "" } = {}) {
  const stops = (trip.stops || []).map((s) => ({ poi: s.poi }));
  const sig = (trip.stops || []).map((s) => s.poi).join("|");
  let h = 0;
  for (const ch of sig + (trip.title || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const title = trip.title || "";
  const minutes = (trip.stops || []).reduce((n, s) => n + (Number(s.stay) || 0), 0);
  return {
    id: `user-${idKey || "trip"}-${h.toString(36)}`,
    user: true,
    owner,
    name: title,
    name_en: title,
    intro: owner ? `作者：${owner}` : "",
    intro_en: owner ? `By ${owner}` : "",
    time: [],
    minutes,
    color,
    stops,
    userStops: (trip.stops || []).map((s) => ({ arrive: s.arrive || "", stay: s.stay ? Number(s.stay) : 0 })),
  };
}

// 行程可見度代碼：link（僅連結）、pending（審核中）、public（已公開）、rejected（未通過）
export const VISIBILITY = ["link", "pending", "public", "rejected"];

// ── 帳號密碼登入（第 3 階段；規則與 worker/src/password.js 相同，由 test_auth_core.mjs 與後端交叉比對）──
export const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
export const PW_MIN = 8;
export const PW_MAX = 128;

// 帳號名稱正規化：NFKC、小寫；格式不合回 null
export function normalizeUsername(s) {
  if (typeof s !== "string") return null;
  const u = s.normalize("NFKC").toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

// 註冊與建立帳號的欄位驗證：回傳 { values, errors }；errors 是 { 欄位: 錯誤代碼 }，代碼為 badUsername、pwShort、pwLong、pwControl、pwSameAsUser、nameLong
export function validateCredentials(f) {
  const values = { username: normalizeUsername(f.username) ?? "", password: typeof f.password === "string" ? f.password : "", display_name: typeof f.display_name === "string" ? f.display_name.trim() : "" };
  const errors = {};
  if (!values.username) errors.username = "badUsername";
  const p = values.password.normalize("NFKC");
  const len = [...p].length;
  if (len < PW_MIN) errors.password = "pwShort";
  else if (len > PW_MAX) errors.password = "pwLong";
  else if (/[\u0000-\u001f\u007f]/.test(p)) errors.password = "pwControl";
  else if (values.username && p.toLowerCase() === values.username) errors.password = "pwSameAsUser";
  if ([...values.display_name].length > LIMITS.name) errors.display_name = "nameLong";
  return { values, errors };
}
