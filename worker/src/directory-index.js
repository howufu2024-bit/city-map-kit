// 串門子名冊 Worker（khmap-directory）的進入點；設計見 doc/design-platform-20261125.md 第 4.6 節。
//   公開（不需登入）：
//     POST /api/visit/directory/register    其他站的資料代理登記（body { site_url }；JSON 內容類型使瀏覽器跨站請求先預檢；同一 IP 每小時 10 次）
//     GET  /api/visit/directory/list        名冊列表（?protocol=khmap-visit/1&self=<站網址>&page=1&kind=<類型>），每頁 3，只列已核准的站，KV 快取 5 分鐘
//     GET  /、/register                     公開登記頁（同一個 HTML；說明登記前置條件、輸入網址送出登記）
//   後台（一律先驗 Cloudflare Access 的 Cf-Access-Jwt-Assertion，見 access-jwt.js；env 缺 ACCESS_TEAM_DOMAIN 或 ACCESS_AUD 回 503，驗證失敗回 403）：
//     GET  /admcenter、/admcenter/                  名冊後台頁（登記方式開關、待審核分頁、搜尋與類型篩選、核准、封鎖、解封）
//     GET  /api/admin/directory?page=1&q=&kind=&tab=pending   全部（含已封鎖與理由、待審）
//     POST /api/admin/directory/block       { site_url, blocked, reason? }（拒絕待審站）
//     POST /api/admin/directory/approve     { site_url }
//     GET、POST /api/admin/directory/settings   登記方式 directory_review
//   其他路徑 404。環境：D1 綁定 DB、KV 綁定 CACHE、ALLOW_ORIGIN、ACCESS_TEAM_DOMAIN、ACCESS_AUD（見 wrangler.directory.toml）。
import { HttpError, jsonNew, randomToken, requireJson } from "./util.js";
import { handleDirectoryAdmin, handleDirectoryPublic } from "./visit-directory.js";
import { createAccessVerifier } from "./access-jwt.js";
import { adminPage } from "./directory-admin-page.js";
import { registerPage } from "./directory-register-page.js";

function cors(request, env) {
  const allow = (env.ALLOW_ORIGIN || "*").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = request.headers.get("origin") || "";
  const ok = allow.includes("*") ? "*" : allow.includes(origin) ? origin : allow[0];
  return { "access-control-allow-origin": ok, "access-control-allow-methods": "GET, OPTIONS", vary: "origin" };
}

const isAdminPath = (p) => p === "/admcenter" || p.startsWith("/admcenter/") || p.startsWith("/api/admin/");
const isPublicPath = (p) => p === "/api/visit/directory/register" || p === "/api/visit/directory/list";
const isRegisterPage = (p) => p === "/" || p === "/register";
const errorOut = (err, headers) => {
  const status = err instanceof HttpError ? err.status : 500;
  return jsonNew({ error: status === 500 ? "伺服器錯誤" : err.message }, status, headers);
};

// deps：fetchImpl（讀外部名片與 Access 公鑰；測試換成 mock）、now
export function createDirectoryHandler(deps = {}) {
  const d = { fetchImpl: deps.fetchImpl || ((...a) => fetch(...a)), now: deps.now || (() => Date.now()), visitTimeoutMs: deps.visitTimeoutMs };
  const verifyAccess = createAccessVerifier({ fetchImpl: d.fetchImpl, now: d.now });

  async function handleAdmin(request, url, env) {
    const noindex = { "x-robots-tag": "noindex, nofollow" };
    try {
      await verifyAccess(request, env);
      if (url.pathname === "/admcenter" || url.pathname === "/admcenter/") {
        if (request.method !== "GET") throw new HttpError(405, "只接受 GET");
        const nonce = randomToken(16);
        return new Response(adminPage(nonce), {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
            "x-content-type-options": "nosniff",
            ...noindex,
          },
        });
      }
      if (!url.pathname.startsWith("/api/admin/")) throw new HttpError(404, "找不到這個頁面");
      if (!env.DB) throw new HttpError(503, "名冊尚未啟用");
      if (request.method !== "GET") {
        // Access 以 cookie 登入，寫入要防跨站請求：Origin 必須是本站自己，內容類型必須是 JSON
        if (request.headers.get("origin") !== url.origin) throw new HttpError(403, "來源不被允許");
        requireJson(request);
      }
      const res = await handleDirectoryAdmin({ request, url, env, d });
      if (!res) throw new HttpError(404, "找不到這個端點");
      for (const [k, v] of Object.entries(noindex)) res.headers.set(k, v);
      return res;
    } catch (err) {
      return errorOut(err, noindex);
    }
  }

  async function handlePublic(request, url, env) {
    const h = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    try {
      if (request.method === "POST") requireJson(request);
      const r = await handleDirectoryPublic(request, url, env, d);
      if (!r) throw new HttpError(404, "找不到這個端點");
      return jsonNew(r.data, 200, h);
    } catch (err) {
      return errorOut(err, h);
    }
  }

  // 公開登記頁：不經 Access（isAdminPath 只比對 /admcenter 與 /api/admin/），不需要 DB
  function handleRegisterPage(request) {
    if (request.method !== "GET") return jsonNew({ error: "只接受 GET" }, 405);
    const nonce = randomToken(16);
    return new Response(registerPage(nonce), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        "x-content-type-options": "nosniff",
      },
    });
  }

  return async function handle(request, env) {
    const url = new URL(request.url);
    if (isAdminPath(url.pathname)) return handleAdmin(request, url, env);
    if (isRegisterPage(url.pathname)) return handleRegisterPage(request);
    if (isPublicPath(url.pathname)) return handlePublic(request, url, env);
    return jsonNew({ error: "找不到這個端點" }, 404);
  };
}

const handler = createDirectoryHandler();
export default {
  fetch: (request, env) => handler(request, env),
};
