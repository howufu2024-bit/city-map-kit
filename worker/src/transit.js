// /api/transit：代理 TDX 運輸資料流通服務的各捷運系統（系統代碼見 CITY.transit.systems）即時到離站電子看板（LiveBoard）。
// 官方文件（2026-10-25 查證）：
//   Token：POST https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token
//          （application/x-www-form-urlencoded；grant_type=client_credentials、client_id、client_secret；回應 access_token、expires_in 86400、token_type Bearer）
//          https://github.com/tdxmotc/SampleCode
//   資料：GET https://tdx.transportdata.tw/api/basic/v2/Rail/Metro/LiveBoard/{RailSystem}?$format=JSON（RailSystem：捷運系統代碼；Header authorization: Bearer）
//          https://tdx.transportdata.tw/webapi/File/Swagger/V3/268fc230-2e04-471b-a728-a726167c1cfc
// Token 快取在 KV（到期前 10 分鐘重取）；看板資料快取 30 秒。
// 額度保護（budget.js）：每次真的呼叫上游前先累加每日與每月計數，超過上限就不呼叫，有舊快取回 stale（budget: "exceeded"）、沒有回 503；快取命中不計數。
// 回應的 usage 為 { day, month, dayMax, monthMax }。前端（transit-source.js）只在車站泡泡開著時才請求，並指定 system。
// 不帶 system 的請求（舊版前端：瀏覽器快取的舊 JS、尚未重新整理的舊分頁，每 30 秒輪詢兩個系統）只讀 KV 快取（含過期的舊資料），不呼叫上游、不計數；
// 沒有快取就回 503（舊前端視同失敗，退回班表並退避）。否則一個舊分頁約 36 分鐘就會耗盡每日額度。
import { cached } from "./cache.js";
import { withBudget, readUsage } from "./budget.js";
import { CITY } from "./city.js";

export const TDX_TOKEN_URL = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token";
export const TDX_BASE = "https://tdx.transportdata.tw/api/basic";
export const SYSTEMS = CITY.transit?.systems ?? [];
export const TRANSIT_TTL = 30;
const TOKEN_KEY = "tdx:token";
const TOKEN_MARGIN = 600;

// 取得 TDX access token：KV 有未過期的就用，否則以 Client Credentials 重取
export async function getToken(env, { fetchImpl, now = () => Date.now() }) {
  if (!env.TDX_CLIENT_ID || !env.TDX_CLIENT_SECRET) throw new HttpError(503, "TDX 金鑰未設定（TDX_CLIENT_ID、TDX_CLIENT_SECRET）");
  const kv = env.CACHE;
  if (kv) {
    const t = await kv.get(TOKEN_KEY, "json");
    if (t && t.exp - TOKEN_MARGIN * 1000 > now()) return t.token;
  }
  const body = new URLSearchParams({ grant_type: "client_credentials", client_id: env.TDX_CLIENT_ID, client_secret: env.TDX_CLIENT_SECRET });
  const r = await fetchImpl(TDX_TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
  if (!r.ok) {
    // 附上 OAuth 錯誤代碼（例如 invalid_client、unauthorized_client），不含金鑰內容，方便判斷是金鑰錯誤還是尚未開通
    let code = "";
    try {
      code = (await r.json()).error || "";
    } catch {}
    throw new HttpError(502, `TDX token 失敗（${r.status}${code ? ` ${code}` : ""}）`);
  }
  const j = await r.json();
  if (!j.access_token) throw new HttpError(502, "TDX token 回應缺少 access_token");
  const ttl = Number(j.expires_in) || 86400;
  if (kv) {
    // KV 同一個 key 每秒最多寫入 1 次：兩個系統同時請求且都沒有 token 時，第二次 put 會被拒；token 已經拿到，寫入失敗不影響這次請求（下次請求再取）
    try {
      await kv.put(TOKEN_KEY, JSON.stringify({ token: j.access_token, exp: now() + ttl * 1000 }), { expirationTtl: Math.max(60, ttl - TOKEN_MARGIN) });
    } catch {}
  }
  return j.access_token;
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// LiveBoard 一筆轉成精簡格式（欄位名依 TDX Swagger：PTX.Service.DTO.Rail.Specification.V2.Metro.LiveBoard）
export function compactLiveBoard(row) {
  return {
    line: row.LineID ?? row.LineNO ?? "",
    station: row.StationID ?? "",
    stationName: row.StationName?.Zh_tw ?? "",
    stationNameEn: row.StationName?.En ?? "",
    dest: row.DestinationStationID ?? row.DestinationStaionID ?? "",
    destName: row.DestinationStationName?.Zh_tw ?? row.TripHeadSign ?? "",
    min: Number.isFinite(row.EstimateTime) ? row.EstimateTime : null,
    status: Number.isFinite(row.ServiceStatus) ? row.ServiceStatus : 0,
    updated: row.UpdateTime ?? row.SrcUpdateTime ?? null,
  };
}

async function liveBoard(system, env, deps) {
  const token = await getToken(env, deps);
  const url = `${TDX_BASE}/v2/Rail/Metro/LiveBoard/${system}?%24format=JSON`;
  const r = await deps.fetchImpl(url, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
  if (r.status === 401 && env.CACHE) await env.CACHE.delete("tdx:token");
  if (!r.ok) throw new HttpError(502, `TDX LiveBoard ${system} 失敗（${r.status}）`);
  const rows = await r.json();
  if (!Array.isArray(rows)) throw new HttpError(502, "TDX LiveBoard 回應不是陣列");
  return rows.map(compactLiveBoard);
}

// 轉成前端 web/js/transit-source.js LiveSource 的格式：{ updated, trains: [], arrivals: { 站號: [...] } }。
// LiveBoard 只有到站分鐘數、沒有列車位置，所以 trains 為空陣列（前端列車位置沿用班表推算），arrivals 欄位比照 transit-core.js arrivalsAt。
export function toLiveView(systems, now) {
  const arrivals = {};
  for (const [sys, rows] of Object.entries(systems)) {
    for (const r of rows) {
      if (!r.station || r.min === null || r.status !== 0) continue;
      const line = CITY.transit?.loop_lines?.[sys] ?? r.line;
      (arrivals[r.station] ||= []).push({ line, dir: "", label: "", toward: r.destName, wait: r.min * 60, dwelling: r.min === 0, at: null });
    }
  }
  return { updated: now, trains: [], arrivals };
}

// GET /api/transit?system=<捷運系統代碼>
// 省略 system 為「只讀快取」模式（相容舊版前端）：兩個系統都只讀 KV 快取，有快取（含 stale）才回，任一系統沒有快取就回 503；永遠不呼叫上游、不累加額度計數。
// 帶 system 才會在快取未命中時呼叫上游（經額度保護）。
export async function handleTransit(url, env, deps) {
  const want = (url.searchParams.get("system") || "").toUpperCase();
  if (want && !SYSTEMS.includes(want)) throw new HttpError(400, `system 只接受 ${SYSTEMS.join("、")}`);
  const systems = want ? [want] : SYSTEMS;
  const now = deps.now ?? (() => Date.now());
  const out = { source: "tdx", ttl: TRANSIT_TTL, systems: {} };
  const ctx = { usage: null, exceeded: false };
  let cache = "hit";
  // 只讀快取：loader 直接丟 503，cached() 命中回 hit、過期但還留著的舊資料回 stale、什麼都沒有就把 503 往外丟；不經 withBudget，所以不會碰額度計數
  const cacheOnly = () => {
    throw new HttpError(503, `未指定 system，只回傳快取，目前沒有可用的快取（請帶 system=${SYSTEMS.join(" 或 ")}）`);
  };
  for (const s of systems) {
    const loader = want ? withBudget(env, now, ctx, HttpError, () => liveBoard(s, env, deps)) : cacheOnly;
    const r = await cached(env.CACHE, `transit:${s}`, TRANSIT_TTL, loader, { now: deps.now });
    out.systems[s] = r.data;
    // stale 優先於 miss：只要有一個系統是舊資料就標 stale
    if (r.cache === "stale") cache = "stale";
    else if (r.cache !== "hit" && cache !== "stale") cache = r.cache;
  }
  out.cache = cache;
  out.usage = ctx.usage ?? (await readUsage(env, now()));
  if (ctx.exceeded) out.budget = "exceeded";
  return { ...out, ...toLiveView(out.systems, now()) };
}
