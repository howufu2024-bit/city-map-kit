// 串門子名冊（獨立 Worker khmap-directory 使用；設計見 doc/design-platform-20261125.md 第 4.6 節）。
//   公開端點（directory-index.js 接線；路徑沿用舊版，既有站只需換網域）：
//     POST /api/visit/directory/register    其他站的資料代理登記（body { site_url }）
//     GET  /api/visit/directory/list        名冊列表（?protocol=khmap-visit/1&self=<站網址>&page=1&kind=<類型>，每頁 3；只列已核准的站，kind 不合法回 400）
//   後台（handleDirectoryAdmin，Access 驗證在 directory-index.js）：
//     GET  /api/admin/directory             ?page=1&q=<站名或網址>&kind=<類型>&tab=pending：全部（含已封鎖與理由、停用、待審）；tab=pending 只列待審且未封鎖的站
//     POST /api/admin/directory/block       { site_url, blocked, reason? }（拒絕待審站也用這個，理由寫進 block_reason）
//     POST /api/admin/directory/approve     { site_url }：待審站核准，之後才出現在公開列表
//     GET、POST /api/admin/directory/settings   登記方式：directory_review 0 自動通過（預設）、1 手動審核（設計 4.5 節）
// 名冊不讀本機站狀態：登記時一律以 HTTP 讀對方的名片與 status（verifySite 不傳 localStatus）。
import { HttpError, clean, clientIp, readJson, jsonNew } from "./util.js";
import { all, first, rateLimit, run } from "./db.js";
import { cached } from "./cache.js";
import { DAY, HOUR, KINDS, PER_PAGE, PROTOCOL, pageParam, parseOrigin, verifySite } from "./visit-shared.js";

export const LIST_TTL_SEC = 300; // 列表 KV 快取 5 分鐘
export const LIST_KEY = "visit:dir:list:v1";
export const REGISTER_LIMIT = 10; // 同一來源 IP 每小時登記次數
const LISTED_WITHIN = 7 * DAY; // 7 天沒確認成功的不列出
const RECONFIRM_AFTER = DAY; // 超過 24 小時沒確認就重讀
const RECONFIRM_RETRY = HOUR; // 同一個站兩次嘗試至少間隔 1 小時（讀不到的站不反覆重讀）
const RECONFIRM_GIVE_UP = 30 * DAY; // 超過 30 天沒確認成功的站不再重讀，要等對方重新登記
const RECONFIRM_BATCH = 3;

const dropListCache = async (env) => {
  if (env.CACHE) {
    try {
      await env.CACHE.delete(LIST_KEY);
    } catch {}
  }
};

export const PENDING_MESSAGE = "已收到，等待名冊管理員審核";
export const MAX_QUERY = 100; // 後台搜尋字串長度上限

// 登記方式：0 自動通過（預設）、1 手動審核。沒有設定列時視為 0
export async function getReview(env) {
  return (await first(env.DB, "SELECT directory_review AS r FROM directory_settings WHERE id = 1"))?.r === 1 ? 1 : 0;
}

// kind 查詢參數：沒給回 null，不合法回 400
function kindParam(url) {
  const k = url.searchParams.get("kind");
  if (k === null || k === "") return null;
  if (!KINDS.includes(k)) throw new HttpError(400, `kind 只接受 ${KINDS.join("、")}`);
  return k;
}

// 登記或更新（名冊端）。開關沒打開時，已在名冊的站標成停用並回 409。
// 手動審核模式：新站寫入 approved = 0 並回 pending: true；已在名冊的站重新登記不改 approved（已核准維持 1，待審維持 0）。
export async function registerSite(env, d, siteRaw) {
  const db = env.DB;
  const site = parseOrigin(siteRaw, "site_url");
  const now = d.now();
  const existing = await first(db, "SELECT blocked FROM visit_directory WHERE site_url = ?", site);
  if (existing?.blocked) throw new HttpError(403, "這個網站已被名冊封鎖");
  const { card, enabled } = await verifySite(env, d, site);
  if (!enabled) {
    if (existing) {
      await run(db, "UPDATE visit_directory SET status = 'inactive', checked_at = ? WHERE site_url = ?", now, site);
      await dropListCache(env);
    }
    throw new HttpError(409, "對方的串門子開關沒有打開");
  }
  const review = await getReview(env);
  const row = await first(
    db,
    `INSERT INTO visit_directory (site_url, card, status, registered_at, checked_at, confirmed_at, approved, kind) VALUES (?, ?, 'active', ?, ?, ?, ?, ?)
     ON CONFLICT (site_url) DO UPDATE SET card = excluded.card, kind = excluded.kind, status = 'active', checked_at = excluded.checked_at, confirmed_at = excluded.confirmed_at
     RETURNING approved`,
    site, JSON.stringify(card), now, now, now, review ? 0 : 1, card.kind ?? null,
  );
  await dropListCache(env);
  const out = { ok: true, site_url: site, name: card.name };
  if (row.approved === 0) {
    out.pending = true;
    out.message = PENDING_MESSAGE;
  }
  return out;
}

// 列表請求時順手重讀最多 3 個超過 24 小時沒確認的站；讀不到或開關已關的標成停用，不再列出
async function reconfirm(env, d) {
  const db = env.DB;
  const now = d.now();
  const rows = await all(
    db,
    "SELECT site_url FROM visit_directory WHERE blocked = 0 AND confirmed_at < ? AND confirmed_at >= ? AND checked_at < ? ORDER BY confirmed_at ASC LIMIT ?",
    now - RECONFIRM_AFTER, now - RECONFIRM_GIVE_UP, now - RECONFIRM_RETRY, RECONFIRM_BATCH,
  );
  await Promise.all(
    rows.map(async ({ site_url }) => {
      try {
        const { card, enabled } = await verifySite(env, d, site_url);
        if (!enabled) throw new Error("off");
        await run(db, "UPDATE visit_directory SET card = ?, kind = ?, status = 'active', checked_at = ?, confirmed_at = ? WHERE site_url = ?", JSON.stringify(card), card.kind ?? null, now, now, site_url);
      } catch {
        await run(db, "UPDATE visit_directory SET status = 'inactive', checked_at = ? WHERE site_url = ?", now, site_url);
      }
    }),
  );
}

async function loadList(env, d) {
  await reconfirm(env, d);
  const rows = await all(
    env.DB,
    "SELECT card FROM visit_directory WHERE status = 'active' AND blocked = 0 AND approved = 1 AND confirmed_at >= ? ORDER BY registered_at, site_url",
    d.now() - LISTED_WITHIN,
  );
  return rows.map((r) => JSON.parse(r.card));
}

// 名冊列表（名冊端）：已核准、未封鎖、7 天內確認過、開關打開、協定版本相同；排除 self；kind 有給就只列該類型。page 從 1 起，每頁 PER_PAGE 筆。
// 每站帶名片的欄位，含選填的 kind、item_count、item_label（名片有才有）。
export async function listDirectory(env, d, { protocol, self, page = 1, kind = null }) {
  if (protocol !== PROTOCOL) return { protocol: PROTOCOL, page, per_page: PER_PAGE, total: 0, total_pages: 1, sites: [] };
  const { data } = await cached(env.CACHE, LIST_KEY, LIST_TTL_SEC, () => loadList(env, d), { now: d.now });
  const sites = data.filter((s) => (!self || s.site_url !== self) && (!kind || s.kind === kind));
  return {
    protocol: PROTOCOL,
    page,
    per_page: PER_PAGE,
    total: sites.length,
    total_pages: Math.max(1, Math.ceil(sites.length / PER_PAGE)),
    sites: sites.slice((page - 1) * PER_PAGE, page * PER_PAGE),
  };
}

// 公開端點：回傳 { data, cacheSec } 由呼叫端包成回應；不是名冊端點回 null
export async function handleDirectoryPublic(request, url, env, d) {
  const path = url.pathname;
  const need = (method) => {
    if (request.method !== method) throw new HttpError(405, `只接受 ${method}`);
  };
  if (path === "/api/visit/directory/list") {
    need("GET");
    if (!env.DB) throw new HttpError(503, "名冊尚未啟用");
    const protocol = url.searchParams.get("protocol");
    if (!protocol) throw new HttpError(400, "缺少 protocol 參數");
    let self = null;
    try {
      if (url.searchParams.get("self")) self = parseOrigin(url.searchParams.get("self"), "self");
    } catch {}
    return { data: await listDirectory(env, d, { protocol, self, page: pageParam(url), kind: kindParam(url) }), cacheSec: 0 };
  }
  if (path === "/api/visit/directory/register") {
    need("POST");
    if (!env.DB) throw new HttpError(503, "名冊尚未啟用");
    // 登記頻率限制：同一來源 IP 每小時 10 次（含失敗的嘗試，擋掉用來探測外部網址的濫用）
    await rateLimit(env.DB, `visit:reg:${clientIp(request)}`, REGISTER_LIMIT, HOUR, d.now(), "登記次數過多，請一小時後再試");
    const b = await readJson(request);
    return { data: await registerSite(env, d, b.site_url), cacheSec: 0 };
  }
  return null;
}

// LIKE 的萬用字元（% 與 _）與跳脫字元本身都加反斜線跳脫，搜尋字串一律當純文字子字串
const likeEscape = (t) => t.replace(/[\\%_]/g, "\\$&");

// 後台：全部列出（含已封鎖、停用與待審），依登記時間排序，分頁沿用 PER_PAGE。
// q：站名（中英文）或網址的子字串；kind：類型；tab=pending：只列待審且未封鎖的站
async function adminList(env, url) {
  const page = pageParam(url);
  const kind = kindParam(url);
  const tab = url.searchParams.get("tab");
  if (tab !== null && tab !== "" && tab !== "pending") throw new HttpError(400, "tab 只接受 pending");
  let q = url.searchParams.get("q");
  if (q !== null) {
    q = clean(q, MAX_QUERY);
    if (q === null) throw new HttpError(400, `q 最多 ${MAX_QUERY} 字`);
  }
  const where = [];
  const params = [];
  if (tab === "pending") where.push("approved = 0 AND blocked = 0");
  if (kind) {
    where.push("kind = ?");
    params.push(kind);
  }
  if (q) {
    const like = `%${likeEscape(q)}%`;
    where.push("(site_url LIKE ? ESCAPE '\\' OR json_extract(card, '$.name.zh') LIKE ? ESCAPE '\\' OR json_extract(card, '$.name.en') LIKE ? ESCAPE '\\')");
    params.push(like, like, like);
  }
  const cond = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const total = (await first(env.DB, `SELECT COUNT(*) AS n FROM visit_directory${cond}`, ...params))?.n ?? 0;
  const rows = await all(
    env.DB,
    `SELECT site_url, card, status, registered_at, checked_at, confirmed_at, blocked, block_reason, approved, kind FROM visit_directory${cond} ORDER BY registered_at, site_url LIMIT ? OFFSET ?`,
    ...params, PER_PAGE, (page - 1) * PER_PAGE,
  );
  return {
    page,
    per_page: PER_PAGE,
    total,
    total_pages: Math.max(1, Math.ceil(total / PER_PAGE)),
    sites: rows.map((r) => ({
      site_url: r.site_url,
      card: JSON.parse(r.card),
      status: r.status,
      registered_at: r.registered_at,
      checked_at: r.checked_at,
      confirmed_at: r.confirmed_at,
      blocked: !!r.blocked,
      block_reason: r.block_reason,
      approved: !!r.approved,
      kind: r.kind,
    })),
  };
}

// 核准待審的站：approved 設為 1 並清列表快取。已封鎖的站核准後仍不會列出（封鎖優先）
async function approveSite(env, request) {
  const b = await readJson(request);
  const site = parseOrigin(b.site_url, "site_url");
  const row = await first(env.DB, "UPDATE visit_directory SET approved = 1 WHERE site_url = ? RETURNING site_url", site);
  if (!row) throw new HttpError(404, "名冊裡沒有這個網站");
  await dropListCache(env);
  return { ok: true, site_url: site, approved: true };
}

// 登記方式：body { directory_review: 0 | 1 | false | true }。切換只影響之後的新登記，不動現有列（切回自動不會放出待審站）
async function setReview(env, request) {
  const b = await readJson(request);
  const v = b.directory_review;
  const n = v === true ? 1 : v === false ? 0 : v;
  if (n !== 0 && n !== 1) throw new HttpError(400, "directory_review 必須是 0（自動通過）或 1（手動審核）");
  await run(env.DB, "INSERT INTO directory_settings (id, directory_review) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET directory_review = excluded.directory_review", n);
  return { ok: true, directory_review: n };
}

// 封鎖與解封：body { site_url, blocked, reason? }。封鎖後立即清列表快取
async function setBlocked(env, request) {
  const b = await readJson(request);
  const site = parseOrigin(b.site_url, "site_url");
  if (typeof b.blocked !== "boolean") throw new HttpError(400, "blocked 必須是 true 或 false");
  const reason = b.blocked && b.reason !== undefined && b.reason !== null ? clean(b.reason, 200) : null;
  if (b.blocked && b.reason !== undefined && b.reason !== null && reason === null) throw new HttpError(400, "封鎖原因最多 200 字");
  const row = await first(env.DB, "UPDATE visit_directory SET blocked = ?, block_reason = ? WHERE site_url = ? RETURNING site_url", b.blocked ? 1 : 0, b.blocked ? reason || null : null, site);
  if (!row) throw new HttpError(404, "名冊裡沒有這個網站");
  await dropListCache(env);
  return { ok: true, site_url: site, blocked: b.blocked };
}

// 後台端點（已通過 Access 驗證）：不是後台端點回 null
export async function handleDirectoryAdmin({ request, url, env }) {
  const path = url.pathname;
  if (path === "/api/admin/directory") {
    if (request.method !== "GET") throw new HttpError(405, "只接受 GET");
    return jsonNew(await adminList(env, url));
  }
  if (path === "/api/admin/directory/settings") {
    if (request.method === "GET") return jsonNew({ directory_review: await getReview(env) });
    if (request.method !== "POST") throw new HttpError(405, "只接受 GET 或 POST");
    return jsonNew(await setReview(env, request));
  }
  if (path === "/api/admin/directory/approve") {
    if (request.method !== "POST") throw new HttpError(405, "只接受 POST");
    return jsonNew(await approveSite(env, request));
  }
  if (path === "/api/admin/directory/block") {
    if (request.method !== "POST") throw new HttpError(405, "只接受 POST");
    return jsonNew(await setBlocked(env, request));
  }
  return null;
}
