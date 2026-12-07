// 串門子 Worker 包的進入點（協定 khmap-visit/1）。程式主體在 vendor/（由 build.mjs 從高雄站的 worker/src 複製，請勿手改）；
// 本檔是包自己的轉接層：把 wrangler 的 vars 轉成 visit.js 需要的參數、組出名片、套上 CORS 與 Cloudflare Access 後台。
//   公開（不需登入）：
//     GET  /.well-known/khmap-card.json     名片（由 vars 產生，格式照 visit-shared.js 的 parseCard；設定有誤回 503）
//     GET  /api/visit/status                串門子開關與已加入的站（visit.js 的 handleVisitPublic）；CORS 只允許 ALLOW_ORIGIN 內的來源
//   後台（先驗 Cloudflare Access 的 Cf-Access-Jwt-Assertion；ACCESS_TEAM_DOMAIN 或 ACCESS_AUD 沒設回 503，驗證失敗回 403；POST 必須同站 Origin 與 JSON 內容類型）：
//     GET  /admcenter、/admcenter/                   後台頁
//     GET  /api/admin/visit/state                    開關、本站網址、名冊網址、名片檢查結果
//     POST /api/admin/visit/settings                 { enabled }：開關（打開時向名冊登記）
//     GET  /api/admin/visit/directory?page=&kind=&q= 名冊列表（依類型篩選、搜尋站名城市網址；標示是否已加入）
//     GET  /api/admin/visit/joined                   已加入的站
//     POST /api/admin/visit/join、/leave             { site_url }
//   其他路徑 404。
// 與高雄站的耦合：visit.js 讀的是 env.DB、env.SITE_ORIGIN、env.VISIT_SITE_URL、env.VISIT_DIRECTORY；本包用 SITE_URL 同時供應前兩者，
// 不使用 env.DIRECTORY（service binding，高雄站專用）。visit.js 的管理端函式需要 user.id（只用於操作紀錄），這裡用 Access 的 sub 欄位，不存 email。
import { HttpError, allowedOrigins, jsonNew, randomToken, requireJson } from "./vendor/util.js";
import { all, first } from "./vendor/db.js";
import { DEFAULT_DIRECTORY, handleVisitAdmin, handleVisitPublic } from "./vendor/visit.js";
import { CARD_PATH, KINDS, LIST_MAX_BYTES, PER_PAGE, PROTOCOL, fetchJson, pageParam, parseCard, parseOrigin } from "./vendor/visit-shared.js";
import { createAccessVerifier } from "./vendor/access-jwt.js";
import { adminPage } from "./admin-page.js";

const placeholder = (v) => typeof v === "string" && v.startsWith("REPLACE");
const MAX_SEARCH_PAGES = 20; // 搜尋時最多往名冊讀幾頁（每頁 3 筆，約 60 站）

// ---- 設定轉接 ----

// 轉給 visit.js 的 env：它讀 SITE_ORIGIN（本站網址）與 VISIT_SITE_URL（status 的所有權證明）
const adapt = (env) => ({ ...env, SITE_ORIGIN: env.SITE_URL, VISIT_SITE_URL: env.SITE_URL });

const ownOrigin = (env) => {
  try {
    return parseOrigin(env.SITE_URL, "SITE_URL");
  } catch {
    return null;
  }
};

const directoryBase = (env) => String(env.VISIT_DIRECTORY || DEFAULT_DIRECTORY).replace(/\/+$/, "");

// 由 vars 組名片；設定缺漏或不合格丟 503（fail closed：不對外公布半套名片）
export function buildCard(env, url) {
  const get = (k) => {
    const v = env[k];
    if (v === undefined || v === null || v === "") return undefined;
    if (placeholder(v)) throw new HttpError(503, `${k} 仍是範本的佔位字串，請在 wrangler.toml 填入`);
    return String(v).trim();
  };
  const num = (k) => {
    const v = get(k);
    return v === undefined ? undefined : Number(v);
  };
  const pair = (zhKey, enKey) => {
    const zh = get(zhKey);
    if (zh === undefined) return undefined;
    const en = get(enKey);
    return en === undefined ? { zh } : { zh, en };
  };
  const raw = {
    protocol: PROTOCOL,
    site_url: get("SITE_URL"),
    api_url: get("API_URL") ?? url.origin,
    name: pair("SITE_NAME_ZH", "SITE_NAME_EN"),
    city: pair("CITY_ZH", "CITY_EN"),
    lat: num("LAT"),
    lng: num("LNG"),
    color: get("COLOR"),
    kind: get("KIND"),
    item_count: num("ITEM_COUNT"),
    item_label: pair("ITEM_LABEL_ZH", "ITEM_LABEL_EN"),
    poi_count: num("POI_COUNT"),
  };
  for (const k of Object.keys(raw)) if (raw[k] === undefined) delete raw[k];
  if (!raw.name) throw new HttpError(503, "SITE_NAME_ZH 尚未設定");
  try {
    return parseCard(raw);
  } catch (err) {
    throw new HttpError(503, err instanceof HttpError ? err.message : "名片設定不合格");
  }
}

// ---- CORS（status 與名片：只回名單內來源，名單來自 ALLOW_ORIGIN，不接受 *） ----
function cors(request, env) {
  const origin = request.headers.get("origin") || "";
  const h = { vary: "origin" };
  if (origin && allowedOrigins(env).includes(origin)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-methods"] = "GET, OPTIONS";
    h["access-control-max-age"] = "600";
  }
  return h;
}

const errorOut = (err, headers = {}) => {
  const status = err instanceof HttpError ? err.status : 500;
  return jsonNew({ error: status === 500 ? "伺服器錯誤" : err.message }, status, headers);
};

const isAdminPath = (p) => p === "/admcenter" || p.startsWith("/admcenter/") || p.startsWith("/api/admin/");
const ADMIN_ROUTES = new Set(["POST /api/admin/visit/settings", "POST /api/admin/visit/join", "POST /api/admin/visit/leave"]);

// 名冊列表（後台用）：依 kind 篩選、q 搜尋。名冊端只支援 kind，所以 q 是讀回來後在本地篩選（最多讀 MAX_SEARCH_PAGES 頁）。
// 不信任名冊回來的內容：逐筆 parseCard，不合格的丟掉；排除本站自己；標示是否已加入。
async function directoryList(env, d, url) {
  const db = env.DB;
  if (!(await first(db, "SELECT enabled FROM visit_settings WHERE id = 1"))?.enabled) throw new HttpError(409, "請先打開串門子");
  const page = pageParam(url);
  const kind = url.searchParams.get("kind") || null;
  if (kind && !KINDS.includes(kind)) throw new HttpError(400, `kind 只接受 ${KINDS.join("、")}`);
  const qRaw = (url.searchParams.get("q") || "").trim();
  if (qRaw.length > 100) throw new HttpError(400, "q 最多 100 字");
  const q = qRaw.toLowerCase();
  const self = ownOrigin(env);
  const fetchPage = async (p) => {
    const qs = new URLSearchParams({ protocol: PROTOCOL, page: String(p) });
    if (self) qs.set("self", self);
    if (kind) qs.set("kind", kind);
    try {
      return await fetchJson(d, `${directoryBase(env)}/api/visit/directory/list?${qs}`, { what: "名冊", maxBytes: LIST_MAX_BYTES });
    } catch {
      throw new HttpError(502, "名冊暫時無法連線，請稍後再試");
    }
  };
  const joined = new Set((await all(db, "SELECT site_url FROM visit_joined")).map((r) => r.site_url));
  const clean = (list) => {
    const out = [];
    for (const s of Array.isArray(list?.sites) ? list.sites : []) {
      try {
        const card = parseCard(s);
        if (card.site_url === self || (kind && card.kind !== kind)) continue;
        out.push({ ...card, joined: joined.has(card.site_url) });
      } catch {}
    }
    return out;
  };
  const int = (v, dflt) => (Number.isInteger(v) && v >= 0 ? v : dflt);
  if (!q) {
    const list = await fetchPage(page);
    const sites = clean(list);
    return { protocol: PROTOCOL, page, per_page: PER_PAGE, total: int(list?.total, sites.length), total_pages: Math.max(1, int(list?.total_pages, 1)), sites };
  }
  const hit = (s) => [s.site_url, s.name?.zh, s.name?.en, s.city?.zh, s.city?.en].some((t) => typeof t === "string" && t.toLowerCase().includes(q));
  const found = [];
  const first1 = await fetchPage(1);
  const pages = Math.min(Math.max(1, int(first1?.total_pages, 1)), MAX_SEARCH_PAGES);
  found.push(...clean(first1).filter(hit));
  for (let p = 2; p <= pages; p++) found.push(...clean(await fetchPage(p)).filter(hit));
  const totalPages = Math.max(1, Math.ceil(found.length / PER_PAGE));
  return { protocol: PROTOCOL, page, per_page: PER_PAGE, total: found.length, total_pages: totalPages, sites: found.slice((page - 1) * PER_PAGE, page * PER_PAGE) };
}

// deps：fetchImpl（讀對方名片、名冊與 Access 公鑰；測試換成假的）、now、visitTimeoutMs
export function createHandler(deps = {}) {
  const d = { fetchImpl: deps.fetchImpl || ((...a) => fetch(...a)), now: deps.now || (() => Date.now()), visitTimeoutMs: deps.visitTimeoutMs };
  const verifyAccess = createAccessVerifier({ fetchImpl: d.fetchImpl, now: d.now });

  async function handlePublic(request, url, env, ctx) {
    const h = cors(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    try {
      if (request.method !== "GET") throw new HttpError(405, "只接受 GET");
      if (url.pathname === CARD_PATH) return jsonNew(buildCard(env, url), 200, { ...h, "cache-control": "public, max-age=60" });
      const r = await handleVisitPublic(request, url, adapt(env), d, ctx);
      if (!r) throw new HttpError(404, "找不到這個端點");
      // visit.js 在 SITE_URL 沒設或不合格時會退回高雄站的網址（DEFAULT_SITE_URL）；本包不沿用，改回 null，避免替別人的站網址背書
      if (r.data.site_url && r.data.site_url !== ownOrigin(env)) r.data.site_url = null;
      return jsonNew(r.data, 200, { ...h, "cache-control": "public, max-age=60" });
    } catch (err) {
      return errorOut(err, h);
    }
  }

  async function handleAdmin(request, url, env) {
    const noindex = { "x-robots-tag": "noindex, nofollow" };
    try {
      const claims = await verifyAccess(request, env);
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
      if (!env.DB) throw new HttpError(503, "尚未綁定資料庫 DB");
      if (request.method !== "GET") {
        // Access 以 cookie 登入，寫入要防跨站請求：Origin 必須是本站自己，內容類型必須是 JSON
        if (request.headers.get("origin") !== url.origin) throw new HttpError(403, "來源不被允許");
        requireJson(request);
      }
      const key = `${request.method} ${url.pathname}`;
      const e = adapt(env);
      let res = null;
      if (key === "GET /api/admin/visit/state") {
        const enabled = !!(await first(env.DB, "SELECT enabled FROM visit_settings WHERE id = 1"))?.enabled;
        let cardError = null;
        try {
          buildCard(env, url);
        } catch (err) {
          cardError = err.message;
        }
        res = jsonNew({ protocol: PROTOCOL, enabled, site_url: ownOrigin(env), directory: directoryBase(env), card_url: `${url.origin}${CARD_PATH}`, card_error: cardError });
      } else if (key === "GET /api/admin/visit/directory") {
        res = jsonNew(await directoryList(env, d, url));
      } else if (key === "GET /api/admin/visit/joined") {
        const rows = await all(env.DB, "SELECT site_url, card, joined_at, confirmed_at, active FROM visit_joined ORDER BY joined_at, site_url");
        res = jsonNew({ joined: rows.map((r) => ({ site_url: r.site_url, card: JSON.parse(r.card), joined_at: r.joined_at, confirmed_at: r.confirmed_at, active: !!r.active })) });
      } else if (ADMIN_ROUTES.has(key)) {
        // 打開開關前先檢查名片設定：設定有誤就不讓開關打開後才發現登記不了（關閉不檢查）
        if (key === "POST /api/admin/visit/settings" && (await request.clone().json().catch(() => ({}))).enabled === true) buildCard(env, url);
        res = await handleVisitAdmin({ request, url, env: e, d, user: { id: String(claims.sub || "access") } });
      }
      if (!res) throw new HttpError(404, "找不到這個端點");
      for (const [k, v] of Object.entries(noindex)) res.headers.set(k, v);
      return res;
    } catch (err) {
      return errorOut(err, noindex);
    }
  }

  return async function handle(request, env, ctx = null) {
    const url = new URL(request.url);
    if (isAdminPath(url.pathname)) return handleAdmin(request, url, env);
    if (url.pathname === CARD_PATH || url.pathname === "/api/visit/status") return handlePublic(request, url, env, ctx);
    return jsonNew({ error: "找不到這個端點" }, 404);
  };
}

const handler = createHandler();
export default {
  fetch: (request, env, ctx) => handler(request, env, ctx),
};
