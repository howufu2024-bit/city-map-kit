// 登入與使用者 API 測試的共用裝置：D1 替身、記憶體 KV、mock fetch（LINE、Google、主站景點清單）、可用 WebCrypto 簽出真 JWT 的 Google 金鑰。
import { createHandler } from "../src/index.js";
import { JWKS_URL } from "../src/auth.js";
import { b64url } from "../src/util.js";
import { MemoryKV, mockFetch, clock } from "./helpers.mjs";
import { makeD1 } from "./d1.mjs";

export const ORIGIN = "http://localhost:8940";
export const SITE = "https://khmap.test";
// 帳號密碼登入測試用的環境變數（預設的 setupApp 不含這些，既有測試不受影響）。Turnstile 金鑰是官方公開測試值；siteverify 在測試中由 mockFetch 回應，不連外
export const PW_ENV = { AUTH_PASSWORD: "1", TURNSTILE_SITE_KEY: "1x00000000000000000000AA", TURNSTILE_SECRET_KEY: "test-secret", SETUP_CODE: "setup-code-for-tests-0001" };
export const POIS = ["kh-0001", "kh-0002", "kh-0003", "kh-0004"];
const enc = new TextEncoder();

export async function makeKeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  return { privateKey: pair.privateKey, jwk: await crypto.subtle.exportKey("jwk", pair.publicKey) };
}

const part = (o) => b64url(enc.encode(JSON.stringify(o)));
export async function signJwt(privateKey, header, payload) {
  const data = `${part(header)}.${part(payload)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, enc.encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}

// opts.realHook：不注入核准掛鉤，使用 src/publish.js 的預設實作（會對 mock 的 api.github.com 發出 workflow_dispatch）
export async function setupApp(extraEnv = {}, opts = {}) {
  const now = clock();
  const db = makeD1();
  const kv = new MemoryKV(now);
  const google = await makeKeyPair();
  const s = { idToken: null, lineFail: false, lineNonce: null, lineSub: "Uline1", lineAud: null, lineOmit: [], approved: [], dispatches: [], ghStatus: 204, turnstile: { success: true, status: 200, action: "register" }, turnstileCalls: [] };
  const env = {
    DB: db,
    CACHE: kv,
    ALLOW_ORIGIN: `${SITE},${ORIGIN}`,
    SITE_ORIGIN: SITE,
    ADMIN_IDS: "mock:boss",
    ADMIN_PATH: "/admcenter/",
    AUTH_MOCK: "1",
    LINE_CHANNEL_ID: "line-id",
    LINE_CHANNEL_SECRET: "line-secret-test",
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret-test",
    ...extraEnv,
  };
  const fetchImpl = mockFetch([
    [(u) => u === `${SITE}/data/poi/poi-scene.json`, () => ({ body: { pois: POIS.map((id) => ({ id })) } })],
    [(u) => u === "https://api.line.me/oauth2/v2.1/token", () => ({ body: { id_token: "line-token", access_token: "x" } })],
    [
      (u) => u === "https://api.line.me/oauth2/v2.1/verify",
      (u, init) => {
        const f = new URLSearchParams(init.body);
        if (s.lineFail) return { status: 400, body: { error: "invalid_request" } };
        const body = { iss: "https://access.line.me", sub: s.lineSub, aud: s.lineAud ?? f.get("client_id"), nonce: s.lineNonce ?? f.get("nonce"), name: "阿明", picture: "https://profile.line-scdn.net/abc" };
        for (const k of s.lineOmit) delete body[k];
        return { body };
      },
    ],
    [
      (u) => u.startsWith("https://api.github.com/"),
      (u, init) => {
        s.dispatches.push({ url: u, init, body: JSON.parse(init.body) });
        return { status: s.ghStatus, body: s.ghStatus === 204 ? "" : { message: "x" } };
      },
    ],
    [
      (u) => u === "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      (u, init) => {
        s.turnstileCalls.push(Object.fromEntries(new URLSearchParams(init.body)));
        const t = s.turnstile;
        return { status: t.status, body: { success: t.success, ...(t.action ? { action: t.action } : {}), "error-codes": t.success ? [] : ["invalid-input-response"], hostname: "upstream-detail.test" } };
      },
    ],
    [(u) => u === "https://oauth2.googleapis.com/token", () => ({ body: { id_token: s.idToken, access_token: "x" } })],
    [(u) => u === JWKS_URL, () => ({ body: { keys: [{ ...google.jwk, kid: "k1", use: "sig", alg: "RS256" }] } })],
  ]);
  const handle = createHandler(opts.realHook ? { fetchImpl, now, pbkdf2Iterations: opts.pbkdf2Iterations ?? 1000 } : { fetchImpl, now, pbkdf2Iterations: opts.pbkdf2Iterations ?? 1000, onSubmissionApproved: async (r) => { s.approved.push(r.id); } });

  // method、path；opts：body（物件）、cookie、origin（預設白名單內來源，null 表示不帶）、ct（覆寫 content-type）、host、ip（cf-connecting-ip）
  async function call(method, path, opts = {}) {
    const headers = {};
    const origin = opts.origin === undefined ? ORIGIN : opts.origin;
    if (origin) headers.origin = origin;
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.ip) headers["cf-connecting-ip"] = opts.ip;
    let body;
    if (method === "POST" || method === "PUT" || opts.body !== undefined) {
      headers["content-type"] = opts.ct || "application/json";
      body = JSON.stringify(opts.body ?? {});
    }
    const res = await handle(new Request(`${opts.host || "https://worker.test"}${path}`, { method, headers, body }), env);
    const isJson = (res.headers.get("content-type") || "").includes("json");
    return { status: res.status, json: isJson ? await res.json() : null, headers: res.headers, res };
  }

  const cookieOf = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

  // 模擬登入，回傳 cookie 字串
  async function loginAs(sub = "alice", name = "愛麗絲") {
    const r = await call("GET", `/auth/mock/login?sub=${encodeURIComponent(sub)}&name=${encodeURIComponent(name)}&return_to=${encodeURIComponent(ORIGIN + "/")}`, { origin: null, host: "http://localhost:8787" });
    return cookieOf(r);
  }

  // 帳密流程輔助：回傳 { status, json, cookie, res }
  const pwResult = (r) => ({ status: r.status, json: r.json, cookie: cookieOf(r.res), setCookie: r.headers.get("set-cookie"), res: r.res });
  const pwRegister = async (fields = {}, o = {}) => pwResult(await call("POST", "/auth/password/register", { ...o, body: { username: "alice", password: "password-alice-1", display_name: "愛麗絲", turnstile_token: "XXXX.DUMMY.TOKEN.XXXX", ...fields } }));
  const pwLogin = async (username, password, o = {}) => pwResult(await call("POST", "/auth/password/login", { ...o, body: { username, password } }));

  const stateCookies = new Map();

  // OAuth start：回傳 { state, nonce, params, location }
  async function start(provider, returnTo = ORIGIN + "/x") {
    const r = await call("GET", `/auth/${provider}/start?return_to=${encodeURIComponent(returnTo)}`, { origin: null });
    const loc = r.headers.get("location");
    const params = loc ? new URL(loc).searchParams : null;
    const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
    if (params) stateCookies.set(params.get("state"), cookie);
    return { status: r.status, location: loc, params, state: params?.get("state"), nonce: params?.get("nonce"), cookie, setCookie: r.headers.get("set-cookie") };
  }

  // 預設帶上 start 發的 state cookie（像真實瀏覽器）；opts.cookie 可覆寫（空字串表示不帶）
  const callback = (provider, qs, opts = {}) => call("GET", `/auth/${provider}/callback?${qs}`, { origin: null, cookie: opts.cookie ?? stateCookies.get(new URLSearchParams(qs).get("state")) });

  return { now, db, kv, env, fetchImpl, handle, call, cookieOf, loginAs, start, callback, google, s, pwRegister, pwLogin };
}
