// 密碼雜湊與輸入規則（第 3 階段帳號密碼登入，設計見 doc/plan-phase3-password-login-20261127.md 第三節）。
// 只用 Web Crypto（PBKDF2、SHA-256），不加 npm 套件。每筆紀錄各自記錄 algo 與 iterations，之後可升級（登入成功時自動重新雜湊）。
import { b64url, b64urlDecode, sha256Hex } from "./util.js";

export const ALGO = "pbkdf2-sha256";
// 預設 100,000 次（規格 5.2 第 2 點）。「Workers 上限 100,000 次」來自社群來源（workerd issue 1346），屬假設；
// 免費方案 CPU 時間是否足夠待部署到測試 Worker 實測（待維護者決定，見計畫第十節第 2 項）。
export const DEFAULT_ITERATIONS = 100000;
export const MIN_ITERATIONS = 10000;
export const MAX_ITERATIONS = 100000;
export const PW_MIN = 8;
export const PW_MAX = 128;
export const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;

// 測試用計數器：確認「帳號不存在」時仍然執行了一次 PBKDF2（P12）
export const stats = { derives: 0 };

const enc = new TextEncoder();

// 目標次數：測試注入（d.pbkdf2Iterations）優先，其次 env.PBKDF2_ITERATIONS（10,000 至 100,000 的整數，超出範圍忽略），否則預設
export function targetIterations(env = {}, d = {}) {
  if (Number.isInteger(d.pbkdf2Iterations) && d.pbkdf2Iterations > 0) return d.pbkdf2Iterations;
  const n = Number(env.PBKDF2_ITERATIONS);
  if (env.PBKDF2_ITERATIONS !== undefined && Number.isInteger(n) && n >= MIN_ITERATIONS && n <= MAX_ITERATIONS) return n;
  return DEFAULT_ITERATIONS;
}

async function derive(password, salt, iterations) {
  stats.derives++;
  const key = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256));
}

// 回傳可直接寫入 password_credentials 的欄位：{ algo, iterations, salt, hash }
export async function hashPassword(password, iterations = DEFAULT_ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { algo: ALGO, iterations, salt: b64url(salt), hash: b64url(await derive(password, salt, iterations)) };
}

// 自寫常數時間比較（不用 crypto.subtle.timingSafeEqual：它是 Workers 專有，Node 測試環境沒有）。長度不同直接 false（雜湊長度固定，不洩漏資訊）
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password, rec) {
  if (!rec || rec.algo !== ALGO) return false; // 未來新增演算法時在此依 algo 分派
  let salt;
  let want;
  try {
    salt = b64urlDecode(rec.salt);
    want = b64urlDecode(rec.hash);
  } catch {
    return false;
  }
  return timingSafeEqual(await derive(password, salt, rec.iterations), want);
}

export const needsRehash = (rec, target) => rec.algo !== ALGO || rec.iterations < target;

// 帳號不存在時用的假紀錄：第一次使用時才計算，讓「帳號不存在」與「密碼錯」的耗時相同
let dummy = null;
export async function dummyVerify(password, iterations) {
  if (!dummy || dummy.iterations !== iterations) dummy = await hashPassword(crypto.randomUUID(), iterations);
  await verifyPassword(typeof password === "string" ? password : "", dummy);
}

// 兩邊各做 SHA-256 後再常數時間比較（SETUP_CODE、重設碼等）
export async function secretEquals(a, b) {
  const [x, y] = await Promise.all([sha256Hex(String(a)), sha256Hex(String(b))]);
  return timingSafeEqual(enc.encode(x), enc.encode(y));
}

// 帳號名稱正規化：NFKC、小寫，只收 3 至 32 字元的英數與 _ . -（避免同形字冒名）；不合回 null
export function normalizeUsername(s) {
  if (typeof s !== "string") return null;
  const u = s.normalize("NFKC").toLowerCase();
  return USERNAME_RE.test(u) ? u : null;
}

// 密碼規則：NFKC、不去頭尾空白、以 code point 計 8 至 128、拒絕控制字元、不可等於帳號。回傳錯誤訊息或 null
export function passwordError(password, username) {
  if (typeof password !== "string") return "密碼長度須為 8 至 128 個字元";
  const p = password.normalize("NFKC");
  const len = [...p].length;
  if (len < PW_MIN || len > PW_MAX) return "密碼長度須為 8 至 128 個字元";
  if (/[\u0000-\u001f\u007f]/.test(p)) return "密碼不可包含控制字元";
  if (username && p.toLowerCase() === username) return "密碼不可與帳號名稱相同";
  return null;
}
