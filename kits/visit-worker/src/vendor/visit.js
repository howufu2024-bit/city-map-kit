// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/visit.js 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。
// 串門子「站的功能」（設計見 doc/design-chuanmenzi-20261116.md、doc/design-platform-20261125.md 第 4.6 節）：各站管理員自願打開，透過中央名冊互相發現，在自己的地圖上加入對方的小島。
// 名冊功能（登記、列表、封鎖）已拆到 visit-directory.js，由獨立 Worker khmap-directory 使用；本檔不再擔任名冊。共用工具在 visit-shared.js。
//   公開端點（index.js 的 handleVisit 接線）：
//     GET  /api/visit/status                本站開關與已加入的站（公開資料；順手重新確認最多 1 個超過 24 小時沒確認的已加入站）
//   管理者端點（handleVisitAdmin，由 api-admin.js 呼叫；Origin 檢查與登入驗證在 index.js 的 handleUser）：
//     POST /api/admin/visit/settings        { enabled }：打開時向名冊登記
//     GET  /api/admin/visit/directory       ?page=1：可加入的站（呼叫名冊的 list：有 env.DIRECTORY service binding 就走 binding，否則 HTTP 打 VISIT_DIRECTORY）
//     POST /api/admin/visit/join、/leave    { site_url }
//     POST /api/admin/visit/directory/block 回 410：封鎖已移到名冊後台
// 讀別人名片的防護見 visit-shared.js。不交換任何使用者資料：只讀對方公開名片與公開狀態。
import { HttpError, jsonNew, readJson } from "./util.js";
import { SITE } from "./city.js";
import { all, audit, first, run } from "./db.js";
import { CARD_PATH, DAY, FETCH_TIMEOUT_MS, HOUR, LIST_MAX_BYTES, PER_PAGE, PROTOCOL, fetchJson, pageParam, parseCard, parseOrigin, verifySite as verifySiteShared } from "./visit-shared.js";

export { PROTOCOL, CARD_PATH, PER_PAGE, parseCard, parseOrigin };
export const DEFAULT_DIRECTORY = SITE.visit?.directory ?? "";
const RECONFIRM_AFTER = DAY; // 已加入的站超過 24 小時沒確認就重讀
const RECONFIRM_RETRY = HOUR; // 同一個站兩次嘗試至少間隔 1 小時（讀不到的站不反覆重讀）

// 讀並驗證一個站（共用的 verifySite 加上本機 status 捷徑：名片的 api_url 主機等於本次請求主機時直接讀本機 D1）
const verifySite = (env, d, site, host) => verifySiteShared(env, d, site, host, localStatus);

// ---- 本站狀態（公開） ----

// 本站網站網址：env.VISIT_SITE_URL，預設正式站（與名片的 site_url 對應；status 回應帶它作為所有權證明）
const DEFAULT_SITE_URL = SITE.url.replace(/\/+$/, "");
export const statusSite = (env) => {
  try {
    return parseOrigin(env.VISIT_SITE_URL || DEFAULT_SITE_URL, "VISIT_SITE_URL");
  } catch {
    return null;
  }
};

// 本機讀自己的 status（內容與 GET /api/visit/status 的 protocol、enabled、site_url 相同）
async function localStatus(env) {
  return { protocol: PROTOCOL, enabled: await isEnabled(env.DB), site_url: statusSite(env) };
}

// 已加入的站順手重新確認：每次 status 請求最多重讀 1 個超過 24 小時沒確認的站（同一站兩次嘗試至少間隔 1 小時）。
// 讀不到或對方開關已關：active 設為 0，不再回傳；之後確認成功恢復（也會更新名片快照）。沿用 verifySite 與其安全限制。
// 時間：verifySite 依序讀名片與對方 status 兩次，每次逾時縮短為 JOINED_RECONFIRM_TIMEOUT_MS；整體另有期限（有 ctx 背景執行時 6 秒，沒有 ctx 在回應前等待時 3 秒，d.visitReconfirmMs 可覆蓋，測試用）。
// 整體期限內沒完成就放棄、不改 active（不能因為對方慢就把小島標成停用）；開始嘗試時就先更新 checked_at，所以超時的站 1 小時內不會一直重試。
export const JOINED_RECONFIRM_TIMEOUT_MS = 4000;
export const JOINED_RECONFIRM_DEADLINE_BG_MS = 6000;
export const JOINED_RECONFIRM_DEADLINE_INLINE_MS = 3000;
async function reconfirmJoined(env, d, host, deadlineMs) {
  const db = env.DB;
  const now = d.now();
  const row = await first(
    db,
    "SELECT site_url FROM visit_joined WHERE confirmed_at < ? AND checked_at < ? ORDER BY confirmed_at ASC, site_url LIMIT 1",
    now - RECONFIRM_AFTER, now - RECONFIRM_RETRY,
  );
  if (!row) return;
  await run(db, "UPDATE visit_joined SET checked_at = ? WHERE site_url = ?", now, row.site_url);
  const dd = { ...d, visitTimeoutMs: Math.min(d.visitTimeoutMs || FETCH_TIMEOUT_MS, JOINED_RECONFIRM_TIMEOUT_MS) };
  const work = (async () => {
    try {
      const { card, enabled } = await verifySite(env, dd, row.site_url, host);
      return enabled ? { card } : { off: true };
    } catch {
      return { off: true };
    }
  })();
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), deadlineMs);
  });
  const r = await Promise.race([work, late]);
  clearTimeout(timer);
  if (!r) return; // 整體期限已到：不改 active
  if (r.card) await run(db, "UPDATE visit_joined SET card = ?, active = 1, confirmed_at = ?, checked_at = ? WHERE site_url = ?", JSON.stringify(r.card), now, now, row.site_url);
  else await run(db, "UPDATE visit_joined SET active = 0, checked_at = ? WHERE site_url = ?", now, row.site_url);
}

// ctx（Workers 的 ExecutionContext）有 waitUntil 時，重新確認在背景執行，本次回應直接用目前 active 的資料，不被對方的慢速拖住；結果在下一次 status 反映。
// 沒有 ctx（測試或舊呼叫）時在回應前等待，但整體期限只有 3 秒。
export async function visitStatus(db, env = {}, d = null, host = "", ctx = null) {
  const s = await first(db, "SELECT enabled FROM visit_settings WHERE id = 1");
  const enabled = !!(s && s.enabled);
  if (enabled && d) {
    const e = { ...env, DB: db };
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(reconfirmJoined(e, d, host, d.visitReconfirmMs ?? JOINED_RECONFIRM_DEADLINE_BG_MS).catch(() => {}));
    else await reconfirmJoined(e, d, host, d.visitReconfirmMs ?? JOINED_RECONFIRM_DEADLINE_INLINE_MS).catch(() => {});
  }
  // 開關關閉時不列已加入的站（小島消失），資料仍保留，重新打開後恢復；重新確認失敗（active = 0）的站同樣不列
  const rows = enabled ? await all(db, "SELECT card, joined_at FROM visit_joined WHERE active = 1 ORDER BY joined_at, site_url") : [];
  return { protocol: PROTOCOL, enabled, site_url: statusSite(env), joined: rows.map((r) => ({ ...JSON.parse(r.card), joined_at: r.joined_at })) };
}

const isEnabled = async (db) => !!(await first(db, "SELECT enabled FROM visit_settings WHERE id = 1"))?.enabled;

// 公開端點（index.js 呼叫）：回傳 { data, cacheSec } 由呼叫端包成回應。名冊端點已搬到 khmap-directory，舊路徑由 index.js 轉送
export async function handleVisitPublic(request, url, env, d, ctx = null) {
  if (url.pathname !== "/api/visit/status") return null;
  if (request.method !== "GET") throw new HttpError(405, "只接受 GET");
  return { data: env.DB ? await visitStatus(env.DB, env, d, url.host, ctx) : { protocol: PROTOCOL, enabled: false, site_url: statusSite(env), joined: [] }, cacheSec: 300 };
}

// ---- 管理者 ----

const directoryBase = (env) => String(env.VISIT_DIRECTORY || DEFAULT_DIRECTORY).replace(/\/+$/, "");
// 呼叫名冊：有 env.DIRECTORY（service binding）就交給 binding（Worker 對 Worker，不經公開網址），否則 HTTP 打 directoryBase。兩條路都沿用 fetchJson 的安全限制
const directoryCall = (env, d, path, opts) => {
  const dd = env.DIRECTORY && typeof env.DIRECTORY.fetch === "function" ? { ...d, fetchImpl: (u, init) => env.DIRECTORY.fetch(u, init) } : d;
  return fetchJson(dd, `${directoryBase(env)}${path}`, { what: "名冊", ...opts });
};
// 本站網址（env.SITE_ORIGIN，已有的設定）；沒設定或不合格回 null
const ownSite = (env) => {
  try {
    return parseOrigin(env.SITE_ORIGIN, "SITE_ORIGIN");
  } catch {
    return null;
  }
};


// 向名冊登記本站；失敗不丟錯，回傳 { ok, reason }（登記失敗時開關仍保持打開，管理員可重試）
async function registerWithDirectory(env, d) {
  const site = ownSite(env);
  if (!site) return { ok: false, reason: "本站沒有設定 SITE_ORIGIN" };
  try {
    const r = await directoryCall(env, d, "/api/visit/directory/register", { method: "POST", body: JSON.stringify({ site_url: site }) });
    if (!r || r.ok !== true) throw new HttpError(502, "名冊回應格式錯誤");
    return { ok: true, reason: null };
  } catch (err) {
    return { ok: false, reason: err instanceof HttpError ? err.message : "登記失敗" };
  }
}

export async function handleVisitAdmin({ request, url, env, d, user }) {
  const db = env.DB;
  const m = request.method;
  const path = url.pathname;
  const now = d.now();

  if (path === "/api/admin/visit/settings" && m === "POST") {
    const b = await readJson(request);
    if (typeof b.enabled !== "boolean") throw new HttpError(400, "enabled 必須是 true 或 false");
    await run(db, "INSERT INTO visit_settings (id, enabled, updated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at", b.enabled ? 1 : 0, now);
    await audit(db, user.id, b.enabled ? "visit.enable" : "visit.disable", null, null, now).run();
    // 打開：登記到名冊。關閉：盡力通知名冊（名冊重讀狀態後會標成停用），失敗不影響關閉
    const register = await registerWithDirectory(env, d);
    return jsonNew({ enabled: b.enabled, register: b.enabled ? register : null });
  }

  if (path === "/api/admin/visit/directory" && m === "GET") {
    if (!(await isEnabled(db))) throw new HttpError(409, "請先打開串門子");
    const page = pageParam(url);
    const self = ownSite(env);
    const q = new URLSearchParams({ protocol: PROTOCOL, page: String(page) });
    if (self) q.set("self", self);
    let list;
    try {
      list = await directoryCall(env, d, `/api/visit/directory/list?${q}`, { maxBytes: LIST_MAX_BYTES });
    } catch {
      throw new HttpError(502, "名冊暫時無法連線，請稍後再試");
    }
    const joined = new Set((await all(db, "SELECT site_url FROM visit_joined")).map((r) => r.site_url));
    // 不信任名冊回來的內容：逐筆重新驗證，不合格的丟掉
    const sites = [];
    for (const s of Array.isArray(list?.sites) ? list.sites : []) {
      try {
        const card = parseCard(s);
        if (card.site_url !== self) sites.push({ ...card, joined: joined.has(card.site_url) });
      } catch {}
    }
    const int = (v, dflt) => (Number.isInteger(v) && v >= 0 ? v : dflt);
    return jsonNew({ protocol: PROTOCOL, page, per_page: PER_PAGE, total: int(list?.total, sites.length), total_pages: Math.max(1, int(list?.total_pages, 1)), sites });
  }

  if (path === "/api/admin/visit/join" && m === "POST") {
    const b = await readJson(request);
    const site = parseOrigin(b.site_url, "site_url");
    if (!(await isEnabled(db))) throw new HttpError(409, "請先打開串門子");
    if (site === ownSite(env)) throw new HttpError(400, "不能加入本站自己");
    const { card, enabled } = await verifySite(env, d, site, url.host);
    if (!enabled) throw new HttpError(409, "對方的串門子開關沒有打開");
    await run(db, "INSERT INTO visit_joined (site_url, card, joined_at, confirmed_at, checked_at, active) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT (site_url) DO UPDATE SET card = excluded.card, confirmed_at = excluded.confirmed_at, checked_at = excluded.checked_at, active = 1", site, JSON.stringify(card), now, now, now);
    await audit(db, user.id, "visit.join", site, null, now).run();
    return jsonNew({ joined: card });
  }

  if (path === "/api/admin/visit/leave" && m === "POST") {
    const b = await readJson(request);
    const site = parseOrigin(b.site_url, "site_url");
    const r = await run(db, "DELETE FROM visit_joined WHERE site_url = ?", site);
    await audit(db, user.id, "visit.leave", site, null, now).run();
    return jsonNew({ ok: true, removed: r.meta?.changes ?? 0 });
  }

  if (path === "/api/admin/visit/directory/block" && m === "POST") throw new HttpError(410, "封鎖功能已移到名冊後台（khmap-directory 的 /admin），本站後台不再提供");

  return null;
}
