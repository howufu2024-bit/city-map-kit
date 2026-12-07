// Cloudflare Turnstile 伺服器端驗證（設計見 doc/plan-phase3-password-login-20261127.md 第五節）。
// 官方文件：https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
// 金鑰全部從 env 讀取（TURNSTILE_SECRET_KEY 為 secret）；程式碼不寫任何金鑰值，本機測試用官方公開測試金鑰只放在 wrangler.dev.toml。
// 待維護者決定第 8 項：回應 hostname 與 ALLOW_ORIGIN 比對。測試金鑰回傳的 hostname 值尚未查證，本階段不做。
import { HttpError, clientIp } from "./util.js";

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ACTION = "register";
const FAIL = "人機驗證未通過，請重新驗證";

// 通過回傳 true；失敗擲 400（token 不合格或驗證失敗）或 503（驗證服務不可用）。不把上游 error-codes 回給使用者
export async function verifyTurnstile(env, d, token, request) {
  if (typeof token !== "string" || token.length < 1 || token.length > 2048) throw new HttpError(400, FAIL);
  const ip = clientIp(request);
  const f = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token, idempotency_key: crypto.randomUUID() });
  if (ip !== "unknown") f.set("remoteip", ip);
  let data;
  try {
    const res = await d.fetchImpl(SITEVERIFY_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: f.toString() });
    if (!res.ok) throw new Error(`上游回應 ${res.status}`);
    data = await res.json();
  } catch {
    throw new HttpError(503, "人機驗證服務暫時無法使用，請稍後再試");
  }
  if (!data || data.success !== true) throw new HttpError(400, FAIL);
  if (data.action && data.action !== TURNSTILE_ACTION) throw new HttpError(400, FAIL);
  return true;
}
