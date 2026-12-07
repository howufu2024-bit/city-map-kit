// Cloudflare Workers（ES module 格式）：旅遊美食地圖的資料代理（城市設定見 city.js）。
//   GET /api/transit?system=<捷運系統代碼>  捷運、輕軌即時到離站（TDX），KV 快取 30 秒；每日 140 次、每月 4,200 次的上游額度保護（budget.js），超過回舊快取（budget: "exceeded"）或 503；省略 system 只讀快取、不呼叫上游（相容舊版前端）
//   GET /api/transit/position?system=<輕軌系統代碼>[&raw=1]  輕軌列車即時位置 LivePosition（TDX），KV 快取 30 秒、與 LiveBoard 共用額度；raw=1 回上游原始 JSON（取樣分析用）
//   GET /api/weather?district=新興區    鄉鎮預報加即時觀測（中央氣象署），KV 快取 10 分鐘
//   串門子（需要 D1 綁定 DB；不需要登入設定，status 在沒有 DB 時回關閉）：見 visit.js 與 doc/design-chuanmenzi-20261116.md
//     GET  /api/visit/status  本站串門子開關與已加入的站（公開，可快取 5 分鐘）
//     POST /api/visit/directory/register、GET /api/visit/directory/list  舊名冊端點：已搬到獨立 Worker khmap-directory（見 directory-index.js），這裡用 service binding DIRECTORY 原樣轉送，沒有 binding 回 503
//     POST /api/admin/visit/settings、GET /api/admin/visit/directory、POST /api/admin/visit/join|leave  管理者；POST /api/admin/visit/directory/block 回 410（封鎖移到名冊後台）
//     環境變數 VISIT_DIRECTORY：名冊網址（預設值來自 site.config.json 的 visit.directory）；有 service binding DIRECTORY 時優先走 binding
//   登入與使用者功能（需要 D1 綁定 DB 且至少一種登入方式設定完成，否則回 503，上面兩個端點完全不受影響）：
//   /api/setup/status、/api/setup/ack  開站清單與功能狀態（管理者，第 6 階段），見 api-setup.js
//   /auth/*（登入、登出）、/api/me、/api/submissions、/api/favorites、/api/stamps、/api/trips、/api/admin/*、/api/publish/*（給 GitHub Actions），見 auth.js、api-user.js、api-admin.js、publish.js
// 金鑰從 env 讀取（wrangler secret）：TDX_CLIENT_ID、TDX_CLIENT_SECRET、CWA_API_KEY；KV 綁定名稱 CACHE。
// 前端允許的來源由 env.ALLOW_ORIGIN 設定（逗號分隔；未設定時允許任何來源）。
import { handleTransit, HttpError } from "./transit.js";
import { handlePosition } from "./position.js";
import { handleWeather } from "./weather.js";
import { handleAuth, loginConfigured } from "./auth.js";
import { handleUserApi, sharedTrip } from "./api-user.js";
import { handleAdminApi, onSubmissionApproved } from "./api-admin.js";
import { handlePublishApi } from "./publish.js";
import { handleSetupApi } from "./api-setup.js";
import { handleVisitPublic } from "./visit.js";
import { SITE } from "./city.js";
import { getSessionUser, isAdmin } from "./session.js";
import { rateLimit } from "./db.js";
import { checkOrigin, corsNew, jsonNew, matchPath, requireJson } from "./util.js";

function cors(request, env) {
  const origin = request.headers.get("origin") || "";
  const allow = (env.ALLOW_ORIGIN || "*").split(",").map((s) => s.trim()).filter(Boolean);
  const ok = allow.includes("*") ? "*" : allow.includes(origin) ? origin : allow[0];
  return { "access-control-allow-origin": ok, "access-control-allow-methods": "GET, OPTIONS", vary: "origin" };
}

const json = (data, status, headers, maxAge) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": status === 200 ? `public, max-age=${maxAge}` : "no-store", ...headers } });

const isUserRoute = (path) => path.startsWith("/auth/") || /^\/api\/(me|submissions|favorites|stamps|visits|trips|admin|publish|setup)(\/|$)/.test(path);

const isVisitPublic = (path) => path === "/api/visit/status";

// 舊名冊端點（2026-11-26 名冊搬到獨立 Worker khmap-directory）：有 service binding env.DIRECTORY 就把原請求（方法、標頭含 CF-Connecting-IP、body、路徑與查詢字串）原樣交給它並原樣回傳；沒有回 503。
const isLegacyDirectory = (path) => path === "/api/visit/directory/register" || path === "/api/visit/directory/list";
async function forwardDirectory(request, env) {
  if (!env.DIRECTORY || typeof env.DIRECTORY.fetch !== "function") return jsonNew({ error: `名冊已搬到 ${SITE.visit?.directory ?? ""}，本網址不再提供名冊服務` }, 503, cors(request, env));
  return env.DIRECTORY.fetch(request);
}

// 串門子公開端點：只需要 D1，不需要登入設定。回應不帶 credentials；register 要求 JSON 內容類型，瀏覽器跨站請求會先預檢而被擋下
async function handleVisit(request, url, env, d, ctx) {
  const h = cors(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  try {
    if (request.method === "POST") requireJson(request);
    const r = await handleVisitPublic(request, url, env, d, ctx);
    if (!r) throw new HttpError(404, "找不到這個端點");
    return r.cacheSec ? json(r.data, 200, h, r.cacheSec) : jsonNew(r.data, 200, h);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return jsonNew({ error: status === 500 ? "伺服器錯誤" : err.message }, status, h);
  }
}

// 登入與使用者功能的路由：CORS 帶 credentials、一律 no-store、錯誤不洩漏細節
async function handleUser(request, url, env, d) {
  const h = corsNew(request, env);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
  try {
    if (!env.DB || !loginConfigured(env)) throw new HttpError(503, "登入功能尚未啟用");
    const mutation = request.method !== "GET";
    let res;
    if (url.pathname.startsWith("/auth/")) res = await handleAuth(request, url, env, d, h);
    else if (url.pathname.startsWith("/api/publish/")) res = await handlePublishApi({ request, url, env, d }); // 給 GitHub Actions：Bearer 金鑰驗證，不走 cookie 與 Origin
    else {
      if (mutation) checkOrigin(request, env);
      const shared = request.method === "GET" && matchPath("/api/trips/shared/:token", url.pathname);
      if (shared) res = await sharedTrip(shared.token, env.DB);
      else {
        const user = await getSessionUser(env.DB, request, d.now());
        if (!user) throw new HttpError(401, "請先登入");
        if ((url.pathname.startsWith("/api/admin/") || url.pathname.startsWith("/api/setup/")) && !isAdmin(user, env)) throw new HttpError(403, "需要管理者權限");
        if (request.method === "POST" || request.method === "PUT") requireJson(request);
        if (mutation) await rateLimit(env.DB, `w:${user.id}`, 60, 60e3, d.now());
        const c = { request, url, env, d, user };
        res = await (url.pathname.startsWith("/api/admin/") ? handleAdminApi(c) : url.pathname.startsWith("/api/setup/") ? handleSetupApi(c) : handleUserApi(c));
      }
    }
    if (!res) throw new HttpError(404, "找不到這個端點");
    for (const [k, v] of Object.entries(h)) if (!res.headers.has(k)) res.headers.set(k, v);
    return res;
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    return jsonNew({ error: status === 500 ? "伺服器錯誤" : err.message }, status, h);
  }
}

// deps：fetchImpl（測試時換成 mock）、now、onSubmissionApproved（核准投稿後的掛鉤）、visitTimeoutMs（串門子讀外部名片的逾時，預設 10 秒，測試用）、visitReconfirmMs（已加入站重新確認的整體期限，測試用）、pbkdf2Iterations（帳密雜湊次數，測試用 1,000 加快；正式環境用 env.PBKDF2_ITERATIONS）
export function createHandler(deps = {}) {
  const d = { fetchImpl: deps.fetchImpl || ((...a) => fetch(...a)), now: deps.now || (() => Date.now()), onSubmissionApproved: deps.onSubmissionApproved || onSubmissionApproved, visitTimeoutMs: deps.visitTimeoutMs, visitReconfirmMs: deps.visitReconfirmMs, pbkdf2Iterations: deps.pbkdf2Iterations };
  return async function handle(request, env, ctx) {
    const url = new URL(request.url);
    if (isUserRoute(url.pathname)) return handleUser(request, url, env, d);
    if (isLegacyDirectory(url.pathname)) return forwardDirectory(request, env);
    if (isVisitPublic(url.pathname)) return handleVisit(request, url, env, d, ctx);
    const h = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (request.method !== "GET") return json({ error: "只接受 GET" }, 405, h);
    try {
      if (url.pathname === "/api/transit") return json(await handleTransit(url, env, d), 200, h, 15);
      if (url.pathname === "/api/transit/position") return json(await handlePosition(url, env, d), 200, h, 15);
      if (url.pathname === "/api/weather") return json(await handleWeather(url, env, d), 200, h, 300);
      return json({ error: "找不到這個端點" }, 404, h);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      return json({ error: status === 500 ? "伺服器錯誤" : err.message }, status, h);
    }
  };
}

const handler = createHandler();
export default {
  fetch: (request, env, ctx) => handler(request, env, ctx),
};
