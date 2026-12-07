// 模組與開站清單的共用判定（第 6 階段計畫 2.6 節）：純函式，不讀檔、不連網、不含城市字面值。
// Worker 端點（api-setup.js）與 tools/setup/doctor.mjs 都匯入這一份；兩邊只差「某個金鑰或綁定是否存在」的來源：
//   Worker 以 env 判定，doctor 以 wrangler.toml、.dev.vars 的鍵名與環境變數判定。
// has(name) 只回答「存在與否」（boolean）；val(name) 為可選，只供判定旗標用（例如 AUTH_PASSWORD 是否為 "1"），絕不輸出。

const GUIDE = "docs/setup/keys.md";

// 站台設定與城市設定的取值輔助（缺欄位時視為空）
const apiOf = (site) => String(site?.api ?? "").trim();
const hasSiteModule = (site, id) => Array.isArray(site?.modules) && site.modules.includes(id);
const featureOn = (city, key) => city?.features?.[key] === true;

// 旗標：有 val 時比對值為 "1"，沒有 val 時退回 has（只知道存在）
const flag = (ctx, name) => (typeof ctx.val === "function" ? ctx.val(name) === "1" : ctx.has(name));
const anyHas = (ctx, names) => names.some((n) => ctx.has(n));

// id：模組代號；when(ctx)：啟用條件；need：需要的鍵名；guide：教學錨點
export const MODULES = [
  { id: "api", title: "資料 API（Worker、資料庫、快取）", when: (c) => apiOf(c.site) !== "", need: ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN"], guide: `${GUIDE}#cloudflare` },
  { id: "password", title: "帳號密碼登入", when: (c) => apiOf(c.site) !== "" && flag(c, "AUTH_PASSWORD"), need: ["DB"], guide: `${GUIDE}#password` },
  { id: "setup_code", title: "第一位管理員設定碼", when: (c) => apiOf(c.site) !== "" && flag(c, "AUTH_PASSWORD"), need: ["SETUP_CODE"], guide: `${GUIDE}#setup-code` },
  { id: "turnstile", title: "Turnstile 人機驗證", when: (c) => apiOf(c.site) !== "" && flag(c, "AUTH_PASSWORD"), need: ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY"], guide: `${GUIDE}#turnstile` },
  { id: "line", title: "LINE 登入（選用）", when: (c) => apiOf(c.site) !== "" && anyHas(c, ["LINE_CHANNEL_ID", "LINE_CHANNEL_SECRET"]), need: ["LINE_CHANNEL_ID", "LINE_CHANNEL_SECRET"], guide: `${GUIDE}#line` },
  { id: "google", title: "Google 登入（選用）", when: (c) => apiOf(c.site) !== "" && anyHas(c, ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]), need: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"], guide: `${GUIDE}#google` },
  { id: "weather", title: "天氣（氣象署）", when: (c) => featureOn(c.city, "weather"), need: ["CWA_API_KEY"], guide: `${GUIDE}#cwa` },
  { id: "transit", title: "捷運輕軌即時（TDX）", when: (c) => featureOn(c.city, "transit"), need: ["TDX_CLIENT_ID", "TDX_CLIENT_SECRET"], guide: `${GUIDE}#tdx` },
  { id: "visit", title: "串門子", when: (c) => hasSiteModule(c.site, "visit"), need: ["DB"], guide: `${GUIDE}#visit` },
  { id: "publish", title: "自動上架（GitHub）", when: (c) => apiOf(c.site) !== "" && c.has("GITHUB_REPO"), need: ["GITHUB_TOKEN", "PUBLISH_TOKEN"], guide: `${GUIDE}#publish` },
];

// 每個模組一列：state 為 "on"（條件成立且鍵齊全）、"off"（條件不成立）、"missing"（條件成立但缺鍵）
// ctx：{ site, city, has(name) → boolean, val?(name) → string | undefined }
export function moduleStatus(ctx) {
  const c = { site: ctx?.site ?? {}, city: ctx?.city ?? {}, has: typeof ctx?.has === "function" ? ctx.has : () => false, val: ctx?.val };
  return MODULES.map((m) => {
    if (!m.when(c)) return { id: m.id, title: m.title, state: "off", missing: [], guide: m.guide };
    const missing = m.need.filter((n) => !c.has(n));
    return { id: m.id, title: m.title, state: missing.length ? "missing" : "on", missing, guide: m.guide };
  });
}

// 城市功能旗標：city.features 每個鍵一列（無金鑰需求），true 為 on，其餘為 off
export function featureStatus(city) {
  return Object.entries(city?.features ?? {}).map(([k, v]) => ({ id: `feature:${k}`, title: k, state: v === true ? "on" : "off", missing: [], guide: "" }));
}

const DONE = "done";
const TODO = "todo";
const NA = "na";
const UNKNOWN = "unknown";

// 開站清單八項（城市套件設計 7.1；分組依平台設計 7.2）
// facts：{ hasAdmin, adminIds, poiCount, loginSet, visitEnabled, visitJoined, legalPending }，沒有資料的欄位給 undefined 或 null
//   hasAdmin：資料庫有 role 為 admin 且未刪除的使用者；adminIds：ADMIN_IDS 非空；poiCount：items.json 筆數（抓不到為 null）
//   loginSet：auth_settings.updated_at > 0；visitEnabled、visitJoined：串門子開關與已加入站數；legalPending：法律條款檔中含「【待填：」的檔數
// acks：{ site_identity, map_preview, legal } 手動勾選（boolean）
// mods：moduleStatus 的結果（可省略，省略時以 ctx 重算不到，keys 一項回 unknown）
export function checklist({ site = {}, city = {}, facts = {}, acks = {}, mods = null } = {}) {
  const f = facts ?? {};
  const a = acks ?? {};
  const has3d = hasSiteModule(site, "real-terrain");
  const hasLogin = apiOf(site) !== "";
  const isTravel = hasSiteModule(site, "travel");
  const hasVisit = hasSiteModule(site, "visit");
  const tri = (v) => (v === true ? DONE : v === false ? TODO : UNKNOWN);
  const na = (id, title, group) => ({ id, title, group, state: NA, note: "" });
  const items = [];

  items.push({ id: "admin", title: "已建立管理員帳號", group: "each", state: f.hasAdmin === true || f.adminIds === true ? DONE : f.hasAdmin === undefined && f.adminIds === undefined ? UNKNOWN : TODO, note: "" });

  const identityOk = String(site?.url ?? "").trim() !== "" && String(site?.name?.zh ?? "").trim() !== "" && String(site?.city?.zh ?? city?.name ?? "").trim() !== "";
  items.push({ id: "site_identity", title: "站名、網址、城市名稱確認", group: "each", state: identityOk && a.site_identity === true ? DONE : TODO, note: identityOk ? "" : "站名、網址或城市名稱尚未填寫" });

  items.push(has3d ? { id: "map_preview", title: "地圖預覽看過（分島合理）", group: "3d", state: a.map_preview === true ? DONE : TODO, note: "" } : na("map_preview", "地圖預覽看過（分島合理）", "3d"));

  if (has3d) {
    const n = f.poiCount;
    items.push({ id: "poi10", title: "已上架至少 10 筆景點", group: "3d", state: typeof n === "number" ? (n >= 10 ? DONE : TODO) : UNKNOWN, note: typeof n === "number" ? `目前 ${n} 筆` : "" });
  } else items.push(na("poi10", "已上架至少 10 筆景點", "3d"));

  items.push(hasLogin ? { id: "login", title: "登入方式與註冊模式已選", group: "login", state: tri(f.loginSet), note: "" } : na("login", "登入方式與註冊模式已選", "login"));

  if (!isTravel) items.push(na("keys", "選配：天氣、捷運金鑰", "travel"));
  else if (!Array.isArray(mods)) items.push({ id: "keys", title: "選配：天氣、捷運金鑰", group: "travel", state: UNKNOWN, note: "" });
  else {
    const rel = mods.filter((m) => m.id === "weather" || m.id === "transit");
    if (rel.every((m) => m.state === "off")) items.push(na("keys", "選配：天氣、捷運金鑰", "travel"));
    else {
      const miss = rel.filter((m) => m.state === "missing").flatMap((m) => m.missing);
      items.push({ id: "keys", title: "選配：天氣、捷運金鑰", group: "travel", state: miss.length ? TODO : DONE, note: miss.length ? `缺：${miss.join("、")}` : "" });
    }
  }

  if (!hasVisit) items.push(na("visit", "選配：串門子", "visit"));
  else {
    const on = f.visitEnabled === true;
    const joined = typeof f.visitJoined === "number" ? f.visitJoined : null;
    items.push({ id: "visit", title: "選配：串門子", group: "visit", state: f.visitEnabled === undefined && joined === null ? UNKNOWN : on && joined !== null && joined >= 1 ? DONE : TODO, note: "" });
  }

  const pending = typeof f.legalPending === "number" ? f.legalPending : null;
  items.push({ id: "legal", title: "法律條款已改成自己的資料", group: "each", state: a.legal === true && (pending === 0 || pending === null) ? DONE : TODO, note: pending > 0 ? `${pending} 份條款仍含「待填」佔位符` : "" });
  return items;
}
