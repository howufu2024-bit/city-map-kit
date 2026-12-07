// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/access-jwt.js 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。
// Cloudflare Access JWT 驗證（只用 Web Crypto，不依賴 npm 套件）。
// 驗證 Cf-Access-Jwt-Assertion：RS256 簽章（公鑰取自 https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs 的 keys，依 JWT header 的 kid 選取）、
// iss === "https://<ACCESS_TEAM_DOMAIN>"、aud 含 ACCESS_AUD、exp 未過、nbf 已到（允許 60 秒時鐘誤差）。
// 公鑰記憶體快取 1 小時；kid 找不到時重抓一次（兩次重抓至少間隔 30 秒，避免亂填 kid 的請求放大成對 Access 的請求）。
// env 缺 ACCESS_TEAM_DOMAIN 或 ACCESS_AUD（或格式不對）：丟 503（fail closed）。任何驗證失敗：丟 403，訊息固定，不洩漏原因。
// certs 只讀 keys（JWK）；public_certs 是 X.509 PEM，Web Crypto 不能直接匯入，而 keys 帶有相同的 kid。
import { HttpError, b64urlDecode } from "./util.js";

const CLOCK_SKEW_MS = 60e3;
const KEYS_TTL_MS = 3600e3;
const REFETCH_MIN_MS = 30e3;
const TEAM_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
const dec = new TextDecoder();
const forbidden = () => new HttpError(403, "未通過 Access 驗證");

// fetchImpl、now 可注入（測試用）。每個驗證器有自己的公鑰快取。
export function createAccessVerifier({ fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  const caches = new Map(); // team domain -> { keys: Map(kid -> CryptoKey), at }
  const lastFetch = new Map(); // team domain -> 上次嘗試抓取的時間

  async function loadKeys(team) {
    lastFetch.set(team, now());
    let body;
    try {
      const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`, { headers: { accept: "application/json" } });
      if (!res.ok) return null;
      body = await res.json();
    } catch {
      return null;
    }
    const keys = new Map();
    for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
      if (!jwk || jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
      try {
        keys.set(jwk.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
      } catch {}
    }
    if (!keys.size) return null;
    const entry = { keys, at: now() };
    caches.set(team, entry);
    return entry;
  }

  async function keyFor(team, kid) {
    let c = caches.get(team);
    if (c && now() - c.at >= KEYS_TTL_MS) c = null;
    if (c?.keys.has(kid)) return c.keys.get(kid);
    const last = lastFetch.get(team);
    if (last !== undefined && now() - last < REFETCH_MIN_MS) return null; // 剛抓過（含抓取失敗），不重抓
    c = await loadKeys(team);
    return c?.keys.get(kid) || null;
  }

  // 回傳通過驗證的 payload（物件）；失敗丟 HttpError
  return async function verifyAccess(request, env) {
    const team = typeof env.ACCESS_TEAM_DOMAIN === "string" ? env.ACCESS_TEAM_DOMAIN.trim().toLowerCase() : "";
    const aud = typeof env.ACCESS_AUD === "string" ? env.ACCESS_AUD.trim() : "";
    if (!team || !aud || !TEAM_RE.test(team) || aud.startsWith("REPLACE_")) throw new HttpError(503, "後台尚未設定");
    const token = request.headers.get("cf-access-jwt-assertion");
    if (!token || token.length > 8192) throw forbidden();
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((p) => !p)) throw forbidden();
    let header, payload, sig;
    try {
      header = JSON.parse(dec.decode(b64urlDecode(parts[0])));
      payload = JSON.parse(dec.decode(b64urlDecode(parts[1])));
      sig = b64urlDecode(parts[2]);
    } catch {
      throw forbidden();
    }
    if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || !payload || typeof payload !== "object") throw forbidden();
    const key = await keyFor(team, header.kid);
    if (!key) throw forbidden();
    let ok = false;
    try {
      ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    } catch {}
    if (!ok) throw forbidden();
    if (payload.iss !== `https://${team}`) throw forbidden();
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) throw forbidden();
    const t = now();
    if (typeof payload.exp !== "number" || payload.exp * 1000 <= t) throw forbidden();
    if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf * 1000 > t + CLOCK_SKEW_MS)) throw forbidden();
    return payload;
  };
}
