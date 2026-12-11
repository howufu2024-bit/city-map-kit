// 登入使用者的 API：個人資料與刪除帳號、投稿、收藏、集章同步、使用者行程。
// 呼叫端（index.js）已完成：DB 存在、Origin 檢查、登入驗證、Content-Type 檢查、寫入速率限制。
// 刪除帳號的處理（自行決定）：刪除工作階段、收藏、集章、到場集章、行程；使用者列改為匿名墓碑（名稱「已刪除的使用者」、無頭像、
// provider_sub 改為 deleted:{id}、deleted_at 記時間），投稿內容保留但已無法連回本人；同一個 LINE／Google 帳號之後再登入會是全新使用者。
import { HttpError, clean, jsonNew, matchPath, randomToken, readJson } from "./util.js";
import { all, audit, batch, first, peekLimit, rateLimit, run, stmt } from "./db.js";
import { createSession, isAdmin, sessionCookie } from "./session.js";
import { hashPassword, passwordError, targetIterations, verifyPassword } from "./password.js";
import { LOCK_MS, LOGIN_FAIL_LIMIT } from "./auth-password.js";
import { CATEGORIES, getPoiIds } from "./poi.js";
import { DISTRICTS } from "./weather.js";
import { CITY } from "./city.js";

export const DAILY_SUBMISSIONS = 5;
export const MAX_FAVORITES = 500;
export const MAX_TRIPS = 20;
const POI_ID = /^[A-Za-z0-9_-]{1,40}$/;
const T_MIN = Date.parse("2020-01-01T00:00:00Z");
// 到場集章（格式同 web/js/visits-core.js）：景點 id 正規式、路線 id 正規式、時間下限（專案上線月份）、時段代號、單次上限
const VISIT_POI_ID = /^[A-Za-z0-9-]{1,40}$/;
const VISIT_ROUTE_ID = /^[a-z0-9-]{1,40}$/;
const VISIT_T_MIN = Date.UTC(2026, 9, 1);
const VISIT_SLOTS = ["breakfast", "lunch", "afternoon", "dinner", "night"];
export const MAX_VISITS_PER_REQUEST = 500;
export const MAX_VISIT_ROUTES_PER_REQUEST = 50;
const bad = (msg) => new HttpError(400, msg);
// 集章合法鍵：城市設定有 stamp_districts（集章單位與行政區不同，例如馬祖以島為單位）時用它，否則用行政區
export const STAMP_KEYS = CITY.stamp_districts ?? DISTRICTS;

// 台北日期（UTC+8）：每日投稿上限的計數 key
const dayKey = (now) => new Date(now + 8 * 3600e3).toISOString().slice(0, 10);

// 來源網址：https、有主機名稱、不含帳密、不是 localhost 或 IP，長度 ≤ 500
export function validSourceUrl(v) {
  const s = clean(v, 500, 1);
  if (!s) return null;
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

export const submissionOut = (r) => ({
  id: r.id, name: r.name, address: r.address, category: r.category, note: r.note, source_url: r.source_url,
  status: r.status, review_note: r.review_note, poi_id: r.poi_id, created_at: r.created_at, updated_at: r.updated_at, reviewed_at: r.reviewed_at,
});

export const tripOut = (r) => ({
  id: r.id, title: r.title, stops: JSON.parse(r.stops), share_token: r.share_token, visibility: r.visibility,
  review_note: r.review_note, created_at: r.created_at, updated_at: r.updated_at,
});

// 行程站點：1 至 12 站，poi 必須是地圖上既有景點；arrive 為 HH:MM、stay 為 5 至 600 分鐘（皆可省略）
export function normalizeStops(stops, ids) {
  if (!Array.isArray(stops) || stops.length < 1 || stops.length > 12) throw bad("行程必須有 1 至 12 個站點");
  return stops.map((s, i) => {
    if (!s || typeof s !== "object" || typeof s.poi !== "string" || !POI_ID.test(s.poi)) throw bad(`第 ${i + 1} 站缺少景點`);
    if (!ids.has(s.poi)) throw bad(`第 ${i + 1} 站不是地圖上的景點`);
    const out = { poi: s.poi };
    if (s.arrive !== undefined && s.arrive !== null) {
      if (typeof s.arrive !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.arrive)) throw bad(`第 ${i + 1} 站的抵達時間格式必須是 HH:MM`);
      out.arrive = s.arrive;
    }
    if (s.stay !== undefined && s.stay !== null) {
      if (!Number.isInteger(s.stay) || s.stay < 5 || s.stay > 600) throw bad(`第 ${i + 1} 站的停留分鐘必須是 5 至 600 的整數`);
      out.stay = s.stay;
    }
    return out;
  });
}

function tripFields(body, ids) {
  const title = clean(body.title, 50, 1);
  if (!title) throw bad("行程名稱必填，最多 50 字");
  return { title, stops: normalizeStops(body.stops, ids) };
}

// ── 分享行程（不需登入）：不含擁有者 id，只有顯示名稱 ──
export async function sharedTrip(token, db) {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(token)) throw new HttpError(404, "找不到這個行程");
  const r = await first(
    db,
    `SELECT t.title, t.stops, t.visibility, t.updated_at, u.display_name FROM trips t JOIN users u ON u.id = t.user_id
     WHERE t.share_token = ? AND t.visibility IN ('link', 'pending', 'public')`,
    token,
  );
  if (!r) throw new HttpError(404, "找不到這個行程");
  return jsonNew({ title: r.title, stops: JSON.parse(r.stops), owner_name: r.display_name, visibility: r.visibility, updated_at: r.updated_at }, 200, { "x-robots-tag": "noindex" });
}

export async function handleUserApi(c) {
  const { request, url, env, d, user } = c;
  const db = env.DB;
  const m = request.method;
  const path = url.pathname;
  const now = d.now();
  let p;

  if (path === "/api/me") {
    if (m === "GET") {
      // 後台網址（env.ADMIN_PATH）只回給管理者；公開前端程式不寫死後台路徑，避免被讀原始碼猜到
      const admin = isAdmin(user, env);
      const hasPassword = !!(await first(db, "SELECT 1 AS x FROM password_credentials WHERE user_id = ?", user.id));
      const body = { id: user.id, display_name: user.display_name, avatar_url: user.avatar_url, is_admin: admin, provider: user.provider, has_password: hasPassword };
      if (admin && env.ADMIN_PATH) body.admin_url = String(env.ADMIN_PATH);
      return jsonNew(body);
    }
    if (m === "DELETE") {
      await batch(db, [
        stmt(db, "DELETE FROM sessions WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM password_credentials WHERE user_id = ?", user.id), // 帳號名稱隨之釋出，可再被註冊
        stmt(db, "DELETE FROM password_resets WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM favorites WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM stamps WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM visits WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM visit_routes WHERE user_id = ?", user.id),
        stmt(db, "DELETE FROM trips WHERE user_id = ?", user.id),
        stmt(db, "UPDATE users SET display_name = '已刪除的使用者', avatar_url = NULL, provider_sub = 'deleted:' || id, deleted_at = ? WHERE id = ?", now, user.id),
        audit(db, user.id, "account.delete", user.id, null, now),
      ]);
      return jsonNew({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
    }
    return null;
  }

  // ── 變更密碼（只限有帳密憑證的使用者）：成功後刪除該使用者全部工作階段並換發新 cookie（session 輪替）──
  if (path === "/api/me/password" && m === "POST") {
    const b = await readJson(request);
    const cred = await first(db, "SELECT * FROM password_credentials WHERE user_id = ?", user.id);
    if (!cred) throw new HttpError(404, "此帳號沒有設定密碼");
    const key = `pwchg:${user.id}`;
    if (await peekLimit(db, key, LOGIN_FAIL_LIMIT, LOCK_MS, now)) throw new HttpError(429, "嘗試次數過多，請 15 分鐘後再試");
    const cur = typeof b.current_password === "string" ? b.current_password : "";
    if (!(await verifyPassword(cur, cred))) {
      try {
        await rateLimit(db, key, LOGIN_FAIL_LIMIT, LOCK_MS, now);
      } catch (err) {
        if (!(err instanceof HttpError)) throw err; // 只吞掉超過上限的 429
      }
      throw new HttpError(403, "目前密碼不正確");
    }
    const pwErr = passwordError(b.new_password, cred.username);
    if (pwErr) throw bad(pwErr);
    if (b.new_password.normalize("NFKC") === cur.normalize("NFKC")) throw bad("新密碼不可與目前密碼相同");
    const h = await hashPassword(b.new_password, targetIterations(env, d));
    await batch(db, [
      stmt(db, "UPDATE password_credentials SET hash = ?, salt = ?, algo = ?, iterations = ?, failed_count = 0, locked_until = 0, updated_at = ? WHERE user_id = ?", h.hash, h.salt, h.algo, h.iterations, now, user.id),
      stmt(db, "DELETE FROM sessions WHERE user_id = ?", user.id),
      stmt(db, "DELETE FROM rate_limits WHERE key = ?", key),
      audit(db, user.id, "password.change", user.id, null, now),
    ]);
    return jsonNew({ ok: true }, 200, { "set-cookie": await createSession(db, user.id, now) });
  }

  // ── 投稿 ──
  if (path === "/api/submissions" && m === "POST") {
    const b = await readJson(request);
    const name = clean(b.name, 60, 1);
    const address = clean(b.address, 100, 1);
    const note = b.note === undefined || b.note === null || b.note === "" ? "" : clean(b.note, 200);
    const sourceUrl = validSourceUrl(b.source_url);
    if (!name) throw bad("店名必填，最多 60 字");
    if (!address) throw bad("地址必填，最多 100 字");
    if (typeof b.category !== "string" || !CATEGORIES.includes(b.category)) throw bad("分類不在可選清單內");
    if (note === null) throw bad("一句推薦最多 200 字");
    if (!sourceUrl) throw bad("來源網址必須是 https 開頭的網址（Google 地圖連結或官網）");
    await rateLimit(db, `sub:${user.id}:${dayKey(now)}`, DAILY_SUBMISSIONS, 24 * 3600e3, now, `每人每日最多投稿 ${DAILY_SUBMISSIONS} 筆`);
    const id = crypto.randomUUID();
    await run(db, "INSERT INTO submissions (id, user_id, name, address, category, note, source_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)", id, user.id, name, address, b.category, note, sourceUrl, now, now);
    return jsonNew(submissionOut(await first(db, "SELECT * FROM submissions WHERE id = ?", id)), 201);
  }
  if (path === "/api/submissions/mine" && m === "GET") {
    const rows = await all(db, "SELECT * FROM submissions WHERE user_id = ? ORDER BY created_at DESC LIMIT 200", user.id);
    return jsonNew({ submissions: rows.map(submissionOut) });
  }
  if ((p = matchPath("/api/submissions/:id", path)) && m === "DELETE") {
    const r = await first(db, "SELECT user_id, status FROM submissions WHERE id = ?", p.id);
    if (!r) throw new HttpError(404, "找不到這筆投稿");
    if (r.user_id !== user.id) throw new HttpError(403, "這不是你的投稿");
    if (r.status !== "pending") throw new HttpError(409, "只有審核中的投稿可以刪除");
    await run(db, "DELETE FROM submissions WHERE id = ? AND status = 'pending'", p.id);
    return jsonNew({ ok: true });
  }

  // ── 收藏 ──
  if (path === "/api/favorites" && m === "GET") {
    return jsonNew({ favorites: await all(db, "SELECT poi_id AS poi, created_at FROM favorites WHERE user_id = ? ORDER BY created_at DESC", user.id) });
  }
  if ((p = matchPath("/api/favorites/:poiId", path))) {
    if (!POI_ID.test(p.poiId)) throw bad("景點代碼格式錯誤");
    if (m === "PUT") {
      if (!(await getPoiIds(env, d)).has(p.poiId)) throw new HttpError(404, "地圖上沒有這個景點");
      const n = await first(db, "SELECT COUNT(*) AS n FROM favorites WHERE user_id = ?", user.id);
      if (n.n >= MAX_FAVORITES) throw new HttpError(409, `收藏最多 ${MAX_FAVORITES} 個`);
      await run(db, "INSERT OR IGNORE INTO favorites (user_id, poi_id, created_at) VALUES (?, ?, ?)", user.id, p.poiId, now);
      return jsonNew({ ok: true, poi: p.poiId });
    }
    if (m === "DELETE") {
      await run(db, "DELETE FROM favorites WHERE user_id = ? AND poi_id = ?", user.id, p.poiId);
      return jsonNew({ ok: true });
    }
    return null;
  }

  // ── 集章同步（格式同 web/js/stamps-core.js：{ v: 1, stamps: { 區名: { t, q } } }）──
  if (path === "/api/stamps" && m === "GET") return jsonNew(await stampBook(db, user.id));
  if (path === "/api/stamps/merge" && m === "POST") {
    const b = await readJson(request);
    if (b.v !== 1 || !b.stamps || typeof b.stamps !== "object" || Array.isArray(b.stamps)) throw bad("集章紀錄格式必須是 { v: 1, stamps: {…} }");
    const entries = Object.entries(b.stamps);
    if (entries.length > STAMP_KEYS.length) throw bad("集章數量超過行政區數");
    const stmts = [];
    for (const [district, s] of entries) {
      if (!STAMP_KEYS.includes(district)) throw bad(`不是${CITY.address_prefix}的行政區：${clean(district, 20) || "?"}`);
      if (!s || typeof s !== "object" || !Number.isInteger(s.t) || s.t < T_MIN || s.t > now + 86400e3) throw bad(`${district} 的蓋章時間 t 必須是 2020-01-01 到明天之間的毫秒時間戳`);
      const q = s.q === undefined ? "" : clean(s.q, 40);
      if (q === null) throw bad(`${district} 的題目 id q 必須是 40 字以內的字串`);
      // 同區取較早的章：只在傳入的 t 比雲端更早時覆蓋
      stmts.push(stmt(db, "INSERT INTO stamps (user_id, district, t, q) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, district) DO UPDATE SET t = excluded.t, q = excluded.q WHERE excluded.t < stamps.t", user.id, district, s.t, q));
    }
    if (stmts.length) await batch(db, stmts);
    return jsonNew(await stampBook(db, user.id));
  }

  // ── 到場集章同步（格式同 web/js/visits-core.js：{ v: 1, visits: { 景點 id: { t, s } }, routes: { 路線 id: 完成時間 } }）──
  if (path === "/api/visits" && m === "GET") return jsonNew(await visitBook(db, user.id));
  if (path === "/api/visits/merge" && m === "POST") {
    const b = await readJson(request);
    const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
    if (b.v !== 1 || !isObj(b.visits) || !isObj(b.routes)) throw bad("到場紀錄格式必須是 { v: 1, visits: {…}, routes: {…} }");
    const vEntries = Object.entries(b.visits);
    const rEntries = Object.entries(b.routes);
    if (vEntries.length > MAX_VISITS_PER_REQUEST) throw bad(`單次最多 ${MAX_VISITS_PER_REQUEST} 筆到場紀錄`);
    if (rEntries.length > MAX_VISIT_ROUTES_PER_REQUEST) throw bad(`單次最多 ${MAX_VISIT_ROUTES_PER_REQUEST} 筆路線紀錄`);
    const okT = (t) => Number.isInteger(t) && t >= VISIT_T_MIN && t <= now + 86400e3;
    const ids = vEntries.length ? await getPoiIds(env, d) : null;
    const stmts = [];
    const skipped = []; // 格式正確但地圖上已沒有的景點（例如已下架）：略過該筆，其餘照寫
    for (const [poi, e] of vEntries) {
      if (!VISIT_POI_ID.test(poi)) throw bad("到場紀錄含有格式錯誤的景點代碼");
      if (!e || typeof e !== "object" || Array.isArray(e) || !okT(e.t)) throw bad("到場時間 t 必須是 2026-10-01 到明天之間的毫秒時間戳");
      const s = e.s === undefined ? "" : e.s;
      if (s !== "" && !VISIT_SLOTS.includes(s)) throw bad("時段標記 s 不合法");
      if (!ids.has(poi)) {
        skipped.push(poi);
        continue;
      }
      // t 保留最早；s 只在舊值為空而新值非空時補上（兩邊都有值時留較早那筆的）
      stmts.push(stmt(db, `INSERT INTO visits (user_id, poi, t, s) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, poi) DO UPDATE SET
          s = CASE WHEN excluded.t < visits.t AND excluded.s <> '' THEN excluded.s WHEN visits.s = '' THEN excluded.s ELSE visits.s END,
          t = MIN(visits.t, excluded.t)`, user.id, poi, e.t, s));
    }
    for (const [route, t] of rEntries) {
      if (!VISIT_ROUTE_ID.test(route)) throw bad("路線代碼格式錯誤");
      if (!okT(t)) throw bad("路線完成時間必須是 2026-10-01 到明天之間的毫秒時間戳");
      stmts.push(stmt(db, "INSERT INTO visit_routes (user_id, route, t) VALUES (?, ?, ?) ON CONFLICT (user_id, route) DO UPDATE SET t = excluded.t WHERE excluded.t < visit_routes.t", user.id, route, t));
    }
    if (stmts.length) await batch(db, stmts);
    const book = await visitBook(db, user.id);
    return jsonNew(skipped.length ? { ...book, skipped } : book);
  }

  // ── 使用者行程 ──
  if (path === "/api/trips" && m === "POST") {
    const f = tripFields(await readJson(request), await getPoiIds(env, d));
    const n = await first(db, "SELECT COUNT(*) AS n FROM trips WHERE user_id = ?", user.id);
    if (n.n >= MAX_TRIPS) throw new HttpError(409, `行程最多 ${MAX_TRIPS} 個`);
    const id = crypto.randomUUID();
    await run(db, "INSERT INTO trips (id, user_id, title, stops, share_token, visibility, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'link', ?, ?)", id, user.id, f.title, JSON.stringify(f.stops), randomToken(16), now, now);
    return jsonNew(tripOut(await first(db, "SELECT * FROM trips WHERE id = ?", id)), 201);
  }
  if (path === "/api/trips/mine" && m === "GET") {
    return jsonNew({ trips: (await all(db, "SELECT * FROM trips WHERE user_id = ? ORDER BY created_at DESC", user.id)).map(tripOut) });
  }
  if ((p = matchPath("/api/trips/:id/publish-request", path)) && m === "POST") {
    const t = await ownTrip(db, p.id, user);
    if (t.visibility === "public") throw new HttpError(409, "這個行程已經公開");
    if (t.visibility !== "pending") await run(db, "UPDATE trips SET visibility = 'pending', review_note = NULL, updated_at = ? WHERE id = ?", now, t.id);
    return jsonNew(tripOut(await first(db, "SELECT * FROM trips WHERE id = ?", t.id)));
  }
  if ((p = matchPath("/api/trips/:id", path))) {
    if (m === "PUT") {
      const t = await ownTrip(db, p.id, user);
      const f = tripFields(await readJson(request), await getPoiIds(env, d));
      // 改了內容就回到僅連結可見，要公開需重新申請審核
      await run(db, "UPDATE trips SET title = ?, stops = ?, visibility = 'link', review_note = NULL, updated_at = ? WHERE id = ?", f.title, JSON.stringify(f.stops), now, t.id);
      return jsonNew(tripOut(await first(db, "SELECT * FROM trips WHERE id = ?", t.id)));
    }
    if (m === "DELETE") {
      const t = await ownTrip(db, p.id, user);
      await run(db, "DELETE FROM trips WHERE id = ?", t.id);
      return jsonNew({ ok: true });
    }
  }
  return null;
}

async function ownTrip(db, id, user) {
  const t = await first(db, "SELECT * FROM trips WHERE id = ?", id);
  if (!t) throw new HttpError(404, "找不到這個行程");
  if (t.user_id !== user.id) throw new HttpError(403, "這不是你的行程");
  return t;
}

async function stampBook(db, userId) {
  const stamps = {};
  for (const r of await all(db, "SELECT district, t, q FROM stamps WHERE user_id = ?", userId)) stamps[r.district] = { t: r.t, q: r.q };
  return { v: 1, stamps };
}

async function visitBook(db, userId) {
  const visits = Object.create(null);
  const routes = Object.create(null);
  for (const r of await all(db, "SELECT poi, t, s FROM visits WHERE user_id = ?", userId)) visits[r.poi] = { t: r.t, s: r.s };
  for (const r of await all(db, "SELECT route, t FROM visit_routes WHERE user_id = ?", userId)) routes[r.route] = r.t;
  return { v: 1, visits: { ...visits }, routes: { ...routes } };
}
