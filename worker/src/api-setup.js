// 開站清單與功能狀態端點（第 6 階段步驟 9；呼叫端 index.js 已確認登入、管理者、POST 的 Origin 與 JSON 內容類型）：
//   GET  /api/setup/status  { version, checklist（八項）, modules（靜態模組）, features（城市功能旗標）, setup: { code_open }, migration_needed }
//   POST /api/setup/ack     body { item, done }：item 只限 site_identity、map_preview、legal；寫 setup_ack 與稽核紀錄（setup.ack）
// 判定邏輯全部在 setup-status.js（與 tools/setup/doctor.mjs 共用），這裡只負責蒐集「某個金鑰或綁定是否存在」與資料庫事實。
// 回應只含鍵名與狀態，絕不輸出任何金鑰值或 ADMIN_IDS 內容。
import { CITY, SITE } from "./city.js";
import { HttpError, jsonNew, readJson } from "./util.js";
import { audit, batch, first, run, stmt } from "./db.js";
import { checklist, featureStatus, moduleStatus } from "./setup-status.js";
import { setupOpen } from "./auth-settings.js";

export const ACK_ITEMS = ["site_identity", "map_preview", "legal"];
const ITEMS_PATH = "/data/items.json";

// 金鑰或綁定是否存在：字串要非空，綁定（DB、CACHE、service）只要不是 null 或 undefined
const hasKey = (env) => (name) => {
  const v = env?.[name];
  return v !== undefined && v !== null && v !== "";
};

// 以 try 包住的查詢：資料表或欄位不存在時回 fallback（舊版遷移的庫不應讓整個端點失敗）
async function safe(fn, fallback) {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

// 讀 SITE_ORIGIN/data/items.json 的筆數（沿用 poi.js 的抓取方式）；抓不到回 null
async function countItems(env, d) {
  if (!env.SITE_ORIGIN) return null;
  try {
    const res = await d.fetchImpl(String(env.SITE_ORIGIN).replace(/\/+$/, "") + ITEMS_PATH);
    if (!res.ok) return null;
    const j = await res.json();
    return Array.isArray(j?.items) ? j.items.length : null;
  } catch {
    return null;
  }
}

// 讀手動勾選：回 { acks, migration_needed }
async function readAcks(db) {
  try {
    const rows = (await db.prepare("SELECT item, done FROM setup_ack").bind().all()).results || [];
    return { acks: Object.fromEntries(rows.filter((r) => ACK_ITEMS.includes(r.item)).map((r) => [r.item, r.done === 1])), migration_needed: false };
  } catch {
    return { acks: {}, migration_needed: true };
  }
}

// 資料庫與環境事實（沒有資料的欄位為 undefined 或 null，由 checklist 判定為 unknown）
async function gatherFacts(env, d) {
  const db = env.DB;
  const hasAdmin = await safe(async () => !!(await first(db, "SELECT 1 AS x FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1")), undefined);
  const adminIds = (env.ADMIN_IDS || "").split(",").some((s) => s.trim() !== "");
  const loginRow = await safe(() => first(db, "SELECT updated_at FROM auth_settings WHERE id = 1"), undefined);
  const visitRow = await safe(() => first(db, "SELECT enabled FROM visit_settings WHERE id = 1"), undefined);
  const joined = await safe(async () => (await first(db, "SELECT COUNT(*) AS n FROM visit_joined")).n, null);
  return {
    hasAdmin,
    adminIds: adminIds || undefined,
    poiCount: await countItems(env, d),
    loginSet: loginRow === undefined ? undefined : (loginRow?.updated_at ?? 0) > 0,
    visitEnabled: visitRow === undefined ? undefined : !!visitRow?.enabled,
    visitJoined: joined,
    legalPending: null, // Worker 讀不到本機的法律條款檔；doctor 另檢查
  };
}

// 套用 setup-status.js 所需的站台與城市輸入：Worker 能服務請求就代表有資料 API，故 api 以非空字串表示
const siteInput = () => ({ ...SITE, api: "worker", city: { zh: CITY.address_prefix } });

export async function setupStatus(env, d) {
  const site = siteInput();
  const has = hasKey(env);
  const ctx = { site, city: CITY, has, val: (n) => (n === "AUTH_PASSWORD" ? String(env.AUTH_PASSWORD ?? "") : undefined) };
  const modules = moduleStatus(ctx);
  const { acks, migration_needed } = await readAcks(env.DB);
  const facts = await gatherFacts(env, d);
  return {
    version: 1,
    checklist: checklist({ site, city: CITY, facts, acks, mods: modules }),
    modules,
    features: featureStatus(CITY),
    setup: { code_open: await safe(() => setupOpen(env), false) },
    migration_needed,
  };
}

export async function handleSetupApi({ request, url, env, d, user }) {
  const path = url.pathname;
  if (path === "/api/setup/status") {
    if (request.method !== "GET") throw new HttpError(405, "只接受 GET");
    return jsonNew(await setupStatus(env, d));
  }
  if (path === "/api/setup/ack") {
    if (request.method !== "POST") throw new HttpError(405, "只接受 POST");
    const b = await readJson(request);
    if (typeof b.item !== "string" || !ACK_ITEMS.includes(b.item)) throw new HttpError(400, `item 必須是 ${ACK_ITEMS.join("、")} 其中之一`);
    if (typeof b.done !== "boolean") throw new HttpError(400, "done 必須是 true 或 false");
    const now = d.now();
    try {
      await batch(env.DB, [
        stmt(env.DB, "INSERT INTO setup_ack (item, done, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT (item) DO UPDATE SET done = excluded.done, updated_at = excluded.updated_at, updated_by = excluded.updated_by", b.item, b.done ? 1 : 0, now, user.id),
        audit(env.DB, user.id, "setup.ack", b.item, { done: b.done }, now),
      ]);
    } catch {
      // 資料表不存在（尚未套用遷移 0007）：先確認 setup_ack 真的不在，避免把其他錯誤誤報為缺遷移
      const missing = await safe(async () => { await run(env.DB, "SELECT 1 FROM setup_ack LIMIT 1"); return false; }, true);
      if (missing) throw new HttpError(503, "需要先套用遷移 0007");
      throw new HttpError(500, "伺服器錯誤");
    }
    return jsonNew({ ok: true, item: b.item, done: b.done });
  }
  return null;
}
