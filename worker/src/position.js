// /api/transit/position：代理 TDX 輕軌（系統代碼見 CITY.transit.liveposition_system）列車即時位置（LivePosition）。
// 上游：GET https://tdx.transportdata.tw/api/basic/v2/Rail/Metro/LivePosition/{系統代碼}?$format=JSON（Header authorization: Bearer；匿名呼叫回 401，2026-11-03 實測）
// 欄位依 TDX Swagger（尚未用真實回應校正）：TripID、Direction、TrainPosition{PositionLat、PositionLon}、Speed、Azimuth、GPSTime、UpdateTime。
// 假設：回應是陣列；若是物件則取其中的 LivePositions 陣列（其他版本的常見包裝），兩者皆非則回 502。實測後以真實格式校正。
// 快取：KV 30 秒（上游每 30 秒更新一次），key 為 position:{系統代碼}（與 LiveBoard 的 transit:* 分開）。正規化與 ?raw=1 共用同一份快取，所以兩種請求只會打一次上游。
// 額度保護：與 LiveBoard 共用 budget.js 的每日與每月計數（同一個 TDX 帳號額度），超過上限不呼叫上游，有舊快取回 stale（budget: "exceeded"）、沒有回 503；快取命中不計數；回應含 usage。
// 快取的內容含上游回應標頭中的額度欄位（名稱含 ratelimit 或 retry-after），取樣時用來觀察 TDX 的呼叫額度。
import { cached } from "./cache.js";
import { getToken, TDX_BASE, HttpError } from "./transit.js";
import { withBudget, readUsage } from "./budget.js";
import { CITY } from "./city.js";

const POSITION_SYSTEM = CITY.transit?.liveposition_system ?? "";
export const POSITION_SYSTEMS = POSITION_SYSTEM ? [POSITION_SYSTEM] : [];
export const POSITION_TTL = 30;

const RATE_HEADER = /rate-?limit|retry-after/i;

// 有限數字或可轉成有限數字的非空字串，否則 null（不把 null、空字串、布林誤判成 0）
function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const str = (v) => (typeof v === "string" && v !== "" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null);

// 從上游 JSON 取出列車陣列；找不到回 null
export function extractRows(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === "object" && Array.isArray(body.LivePositions)) return body.LivePositions;
  return null;
}

// 一列轉成精簡格式；經緯度不是有限數字回 null（呼叫端丟棄並計數）
export function compactPosition(row) {
  if (!row || typeof row !== "object") return null;
  const pos = row.TrainPosition && typeof row.TrainPosition === "object" ? row.TrainPosition : row;
  const lat = num(pos.PositionLat);
  const lon = num(pos.PositionLon);
  if (lat === null || lon === null) return null;
  return {
    trip: str(row.TripID),
    dir: num(row.Direction),
    lat,
    lon,
    speed: num(row.Speed),
    azimuth: num(row.Azimuth),
    gpsTime: str(row.GPSTime),
    updateTime: str(row.UpdateTime ?? row.SrcUpdateTime),
  };
}

// 上游回應標頭中名稱含 ratelimit 或 retry-after 的，原文照存（名稱為小寫）
export function rateLimitHeaders(headers) {
  const out = {};
  for (const [k, v] of headers.entries()) if (RATE_HEADER.test(k)) out[k] = v;
  return out;
}

async function livePosition(system, env, deps) {
  const token = await getToken(env, deps);
  const url = `${TDX_BASE}/v2/Rail/Metro/LivePosition/${system}?%24format=JSON`;
  const r = await deps.fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
  if (r.status === 401 && env.CACHE) await env.CACHE.delete("tdx:token");
  if (!r.ok) throw new HttpError(502, `TDX LivePosition ${system} 失敗（${r.status}）`);
  let body;
  try {
    body = await r.json();
  } catch {
    throw new HttpError(502, `TDX LivePosition ${system} 回應不是 JSON`);
  }
  const now = deps.now ? deps.now() : Date.now();
  return { fetchedAt: now, upstream: { status: r.status, rateLimit: rateLimitHeaders(r.headers) }, body };
}

// GET /api/transit/position?system=<系統代碼>[&raw=1]；省略 system 視為 CITY.transit.liveposition_system
export async function handlePosition(url, env, deps) {
  const system = (url.searchParams.get("system") || POSITION_SYSTEM).toUpperCase();
  if (!POSITION_SYSTEMS.includes(system)) throw new HttpError(400, `system 只接受 ${POSITION_SYSTEMS.join("、")}`);
  const raw = ["1", "true"].includes((url.searchParams.get("raw") || "").toLowerCase());
  const now = deps.now ?? (() => Date.now());
  const ctx = { usage: null, exceeded: false };
  const r = await cached(env.CACHE, `position:${system}`, POSITION_TTL, withBudget(env, now, ctx, HttpError, () => livePosition(system, env, deps)), { now: deps.now });
  if (raw) return r.data.body;
  const rows = extractRows(r.data.body);
  if (!rows) throw new HttpError(502, `TDX LivePosition ${system} 回應不是陣列`);
  const trains = [];
  let dropped = 0;
  for (const row of rows) {
    const t = compactPosition(row);
    if (t) trains.push(t);
    else dropped++;
  }
  const usage = ctx.usage ?? (await readUsage(env, now()));
  return { source: "tdx", ttl: POSITION_TTL, cache: r.cache, ...(ctx.exceeded ? { budget: "exceeded" } : {}), usage, updated: r.data.fetchedAt, system, trains, dropped, upstream: r.data.upstream };
}
