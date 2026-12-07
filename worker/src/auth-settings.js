// 登入方式與註冊方式設定（第 3 階段，設計見 doc/plan-phase3-password-login-20261127.md 4.7）。
// 生效的登入方式 = 後台設定（auth_settings.methods，意願）∩ 環境可用（金鑰齊全，能力）。
// 帳密功能預設關閉：env.AUTH_PASSWORD 不是 "1" 時 password 永遠不可用，既有站台行為不變。
import { first } from "./db.js";
import { PROVIDERS } from "./auth.js";

export const METHODS = ["password", "line", "google"];
export const REGISTRATIONS = ["closed", "turnstile", "open"];
const DEFAULTS = { methods: METHODS, registration: "turnstile", setup_done: 0 };

export const passwordEnabled = (env) => env.AUTH_PASSWORD === "1";

// 環境可用的方式（依序：password、line、google）
export function availableMethods(env) {
  return METHODS.filter((m) => (m === "password" ? passwordEnabled(env) : !!(env[PROVIDERS[m].id] && env[PROVIDERS[m].secret])));
}

// 讀 auth_settings；資料表不存在（尚未套用 0006）或沒有這一列時用預設值，不讓登入整個壞掉
export async function getSettings(db) {
  let row = null;
  try {
    row = await first(db, "SELECT methods, registration, setup_done FROM auth_settings WHERE id = 1");
  } catch {
    row = null;
  }
  if (!row) return { ...DEFAULTS };
  let methods = DEFAULTS.methods;
  try {
    const m = JSON.parse(row.methods);
    if (Array.isArray(m)) methods = m.filter((x) => METHODS.includes(x));
  } catch {
    // 設定損毀：用預設
  }
  return { methods, registration: REGISTRATIONS.includes(row.registration) ? row.registration : "turnstile", setup_done: row.setup_done ? 1 : 0 };
}

// 生效的方式 = 設定 ∩ 環境可用
export async function effectiveMethods(env) {
  const s = await getSettings(env.DB);
  const avail = availableMethods(env);
  return METHODS.filter((m) => s.methods.includes(m) && avail.includes(m));
}

// 第一位管理員設定流程是否開放（POST /auth/setup 與 /auth/methods 的 setup_needed 共用）：
// 帳密能力開啟、SETUP_CODE 至少 16 字元、setup_done 為 0、資料庫沒有 role 為 admin 的未刪除使用者。
// ADMIN_IDS 名單內的管理員沒有 role，不算數；既有站台沒有設 SETUP_CODE，這個流程不會出現。
export async function setupOpen(env) {
  if (!passwordEnabled(env)) return false;
  if (typeof env.SETUP_CODE !== "string" || env.SETUP_CODE.length < 16) return false;
  const s = await getSettings(env.DB);
  if (s.setup_done) return false;
  return !(await first(env.DB, "SELECT 1 AS x FROM users WHERE role = 'admin' AND deleted_at IS NULL LIMIT 1"));
}
