// 登入：LINE Login 與 Google 的 OAuth 2.0 授權碼流程（PKCE S256 加 nonce），以及本機測試用的模擬登入。
//   GET  /auth/{line|google}/start?return_to=…    產生 state、PKCE、nonce 存 oauth_states，轉址到供應商授權頁
//   GET  /auth/{line|google}/callback              驗 state、換 token、驗 id_token、建立使用者與工作階段，轉址回前端
//   GET  /auth/mock/login?name=&sub=&return_to=    只在 env.AUTH_MOCK=1 且主機是 localhost／127.0.0.1 時可用，否則 404
//   POST /auth/logout                              刪除工作階段
//   GET /auth/methods、POST /auth/password/{login|register|reset}、POST /auth/setup   帳號密碼登入（第 3 階段，env.AUTH_PASSWORD=1 才啟用），見 auth-password.js
// 回前端的方式：轉址到 return_to 並加上 URL 片段 #login=ok，失敗為 #login=error&reason=denied|state|provider。
// 不收 email：scope 只有 openid profile（維護者決定 L4）。
import { HttpError, allowedOrigins, b64urlDecode, checkOrigin, clean, clientIp, randomToken, sha256B64url } from "./util.js";
import { first, rateLimit, run } from "./db.js";
import { cached } from "./cache.js";
import { createSession, destroySession, readCookie, sessionCookie } from "./session.js";
import { effectiveMethods } from "./auth-settings.js";
import { handlePasswordAuth } from "./auth-password.js";

export const STATE_TTL_MS = 10 * 60 * 1000;
export const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";

export const PROVIDERS = {
  line: {
    authorize: "https://access.line.me/oauth2/v2.1/authorize",
    token: "https://api.line.me/oauth2/v2.1/token",
    verify: "https://api.line.me/oauth2/v2.1/verify",
    id: "LINE_CHANNEL_ID",
    secret: "LINE_CHANNEL_SECRET",
  },
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    id: "GOOGLE_CLIENT_ID",
    secret: "GOOGLE_CLIENT_SECRET",
  },
};

// 至少一種登入方式（LINE、Google 金鑰齊全、帳密功能 AUTH_PASSWORD=1，或本機模擬登入）設定完成才算啟用登入；否則使用者路由一律回 503，前端隱藏登入介面
export const loginConfigured = (env) => env.AUTH_MOCK === "1" || env.AUTH_PASSWORD === "1" || Object.values(PROVIDERS).some((p) => env[p.id] && env[p.secret]);

// return_to 只接受名單內的來源，否則用名單第一個；一律丟掉原本的片段
export function resolveReturnTo(raw, env) {
  const allow = allowedOrigins(env);
  try {
    const u = new URL(raw);
    if (allow.includes(u.origin)) return u.origin + u.pathname + u.search;
  } catch {
    // 不是合法網址：用預設
  }
  return `${allow[0]}/`;
}

// 登入 CSRF 防護：start 時把 state 放進短效 HttpOnly cookie（只送往 /auth/），callback 要求 cookie 與 query 的 state 相同
export const STATE_COOKIE = "khmap_oauth";
const stateCookie = (value, maxAge) => `${STATE_COOKIE}=${value}; Max-Age=${maxAge}; Path=/auth/; HttpOnly; Secure; SameSite=Lax`;

const redirect = (location, ...cookies) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) if (c) headers.append("set-cookie", c);
  return new Response(null, { status: 302, headers });
};
// callback 的每種結果都清除 state cookie（用過即清）
const done = (returnTo, result, cookie) => redirect(`${returnTo}#login=${result}`, cookie, stateCookie("", 0));

// 單一安全的 sub／名稱／頭像整理
function profile(sub, name, picture) {
  const avatar = typeof picture === "string" && /^https:\/\//.test(picture) && picture.length <= 500 ? picture : null;
  return { sub: String(sub), name: clean(name, 60, 1) || "使用者", avatar };
}

async function upsertUser(db, provider, p, now) {
  const row = await first(
    db,
    `INSERT INTO users (id, provider, provider_sub, display_name, avatar_url, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (provider, provider_sub) DO UPDATE SET display_name = excluded.display_name, avatar_url = excluded.avatar_url
     RETURNING id`,
    crypto.randomUUID(), provider, p.sub, p.name, p.avatar, now,
  );
  return row.id;
}

const form = (obj) => new URLSearchParams(obj).toString();
async function postForm(d, url, obj) {
  const res = await d.fetchImpl(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(obj) });
  if (!res.ok) throw new Error(`上游回應 ${res.status}`);
  return res.json();
}

// Google JWKS：KV 快取 1 小時
async function loadJwks(env, d, fresh) {
  const load = async () => {
    const res = await d.fetchImpl(JWKS_URL);
    if (!res.ok) throw new Error(`JWKS 回應 ${res.status}`);
    return res.json();
  };
  if (fresh) return load();
  return (await cached(env.CACHE, "google-jwks", 3600, load, { now: d.now })).data;
}

// 以 WebCrypto 驗 Google id_token（RS256）：簽章、iss、aud、exp、nonce。回傳 payload
export async function verifyGoogleIdToken(idToken, { clientId, nonce, env, d }) {
  const parts = String(idToken).split(".");
  if (parts.length !== 3) throw new Error("id_token 格式錯誤");
  const header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
  if (header.alg !== "RS256" || !header.kid) throw new Error("不支援的簽章演算法");
  let jwks = await loadJwks(env, d, false);
  let jwk = (jwks.keys || []).find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) {
    // 金鑰輪替：快取內沒有這把，重抓一次
    jwks = await loadJwks(env, d, true);
    jwk = (jwks.keys || []).find((k) => k.kid === header.kid && k.kty === "RSA");
  }
  if (!jwk) throw new Error("找不到簽章金鑰");
  const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error("簽章驗證失敗");
  const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  if (payload.iss !== "https://accounts.google.com" && payload.iss !== "accounts.google.com") throw new Error("iss 不符");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId)) throw new Error("aud 不符");
  if (!(Number(payload.exp) * 1000 > d.now())) throw new Error("id_token 已過期");
  if (!Number.isFinite(payload.iat) || payload.iat * 1000 > d.now() + 5 * 60 * 1000) throw new Error("iat 不合理");
  if (payload.nonce !== nonce) throw new Error("nonce 不符");
  if (!payload.sub) throw new Error("缺少 sub");
  return payload;
}

// LINE：交給 LINE 的 verify 端點驗（id_token、client_id、nonce），並再核對回傳的 aud 與 nonce
async function verifyLineIdToken(idToken, { clientId, nonce, d }) {
  const payload = await postForm(d, PROVIDERS.line.verify, { id_token: idToken, client_id: clientId, nonce });
  if (payload.aud !== clientId) throw new Error("aud 缺少或不符");
  if (payload.nonce !== nonce) throw new Error("nonce 缺少或不符");
  if (!payload.sub) throw new Error("缺少 sub");
  return payload;
}

async function start(provider, request, url, env, d) {
  const cfg = PROVIDERS[provider];
  const clientId = env[cfg.id];
  if (!clientId || !env[cfg.secret]) throw new HttpError(503, "此登入方式尚未設定");
  if (!allowedOrigins(env).length) throw new HttpError(503, "尚未設定允許的前端來源");
  // 後台（auth_settings）關閉的方式：start 回 404；callback 不擋，進行中的登入讓它完成
  if (!(await effectiveMethods(env)).includes(provider)) throw new HttpError(404, "此登入方式未開放");
  const now = d.now();
  await rateLimit(env.DB, `auth:${clientIp(request)}`, 30, STATE_TTL_MS, now);
  const returnTo = resolveReturnTo(url.searchParams.get("return_to") || "", env);
  const state = randomToken(24);
  const verifier = randomToken(32);
  const nonce = randomToken(16);
  await run(env.DB, "DELETE FROM oauth_states WHERE created_at < ?", now - STATE_TTL_MS);
  await run(env.DB, "INSERT INTO oauth_states (state, code_verifier, nonce, provider, return_to, created_at) VALUES (?, ?, ?, ?, ?, ?)", state, verifier, nonce, provider, returnTo, now);
  const q = form({
    response_type: "code",
    client_id: clientId,
    redirect_uri: `${url.origin}/auth/${provider}/callback`,
    state,
    scope: "openid profile",
    nonce,
    code_challenge: await sha256B64url(verifier),
    code_challenge_method: "S256",
  });
  return redirect(`${cfg.authorize}?${q}`, stateCookie(state, STATE_TTL_MS / 1000));
}

async function callback(provider, request, url, env, d) {
  const cfg = PROVIDERS[provider];
  const now = d.now();
  const fallback = `${allowedOrigins(env)[0] || ""}/`;
  const state = url.searchParams.get("state") || "";
  // 用過即刪：同一個 state 只能用一次
  const row = state && state.length <= 100 ? await first(env.DB, "DELETE FROM oauth_states WHERE state = ? RETURNING *", state) : null;
  if (!row || row.provider !== provider || now - row.created_at > STATE_TTL_MS || readCookie(request, STATE_COOKIE) !== state) return done(fallback, "error&reason=state");
  const returnTo = row.return_to;
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return done(returnTo, "error&reason=denied");
  try {
    const clientId = env[cfg.id];
    const tok = await postForm(d, cfg.token, {
      grant_type: "authorization_code",
      code,
      redirect_uri: `${url.origin}/auth/${provider}/callback`,
      client_id: clientId,
      client_secret: env[cfg.secret],
      code_verifier: row.code_verifier,
    });
    if (!tok.id_token) throw new Error("缺少 id_token");
    const claims = provider === "line"
      ? await verifyLineIdToken(tok.id_token, { clientId, nonce: row.nonce, d })
      : await verifyGoogleIdToken(tok.id_token, { clientId, nonce: row.nonce, env, d });
    const userId = await upsertUser(env.DB, provider, profile(claims.sub, claims.name, claims.picture), now);
    return done(returnTo, "ok", await createSession(env.DB, userId, now));
  } catch {
    // 不把上游錯誤細節帶給使用者
    return done(returnTo, "error&reason=provider");
  }
}

async function mockLogin(url, env, d) {
  if (env.AUTH_MOCK !== "1" || !["localhost", "127.0.0.1"].includes(url.hostname)) throw new HttpError(404, "找不到這個端點");
  if (!allowedOrigins(env).length) throw new HttpError(503, "尚未設定允許的前端來源");
  const sub = clean(url.searchParams.get("sub") || "tester", 60, 1) || "tester";
  const name = clean(url.searchParams.get("name") || "測試使用者", 60, 1) || "測試使用者";
  const now = d.now();
  const userId = await upsertUser(env.DB, "mock", profile(sub, name, null), now);
  return done(resolveReturnTo(url.searchParams.get("return_to") || "", env), "ok", await createSession(env.DB, userId, now));
}

// 回傳 Response；不是 /auth/ 下的已知路徑回傳 null
export async function handleAuth(request, url, env, d, headers) {
  const m = /^\/auth\/(line|google)\/(start|callback)$/.exec(url.pathname);
  if (m && request.method === "GET") return m[2] === "start" ? start(m[1], request, url, env, d) : callback(m[1], request, url, env, d);
  if (url.pathname === "/auth/mock/login" && request.method === "GET") return mockLogin(url, env, d);
  const pw = await handlePasswordAuth(request, url, env, d); // /auth/methods、/auth/password/*、/auth/setup：見 auth-password.js
  if (pw) return pw;
  if (url.pathname === "/auth/logout" && request.method === "POST") {
    checkOrigin(request, env);
    await destroySession(env.DB, request);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "set-cookie": sessionCookie("", 0), ...headers } });
  }
  return null;
}
