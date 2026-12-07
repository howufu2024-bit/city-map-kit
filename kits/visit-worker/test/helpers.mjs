// 測試替身：node:sqlite 實作的 D1（套用 migrations/ 全部遷移）、RSA 金鑰與 JWT 簽章、假的世界（對方站台、名冊、Access 公鑰端點）。不發出真實請求。
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHandler } from "../src/index.js";

export const PROTOCOL = "khmap-visit/1";
export const WORKER = "https://visit-api.example.org";
export const SITE = "https://my.example.org";
export const TEAM = "team.cloudflareaccess.com";
export const AUD = "aud-tag-123";
export const DIRECTORY = "https://directory.example.org";

export function makeD1() {
  const dir = fileURLToPath(new URL("../migrations/", import.meta.url));
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(dir + f, "utf8"));
  const wrap = (sql, params = []) => ({
    bind: (...p) => wrap(sql, p),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: db.prepare(sql).run(...params).changes } }),
  });
  return { prepare: (sql) => wrap(sql), raw: db };
}

const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const part = (o) => b64url(enc.encode(JSON.stringify(o)));
export async function makeKeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  return { privateKey: pair.privateKey, jwk: await crypto.subtle.exportKey("jwk", pair.publicKey) };
}
export async function signJwt(privateKey, header, payload) {
  const data = `${part(header)}.${part(payload)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, enc.encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}

export const cardOf = (host, over = {}) => ({
  protocol: PROTOCOL,
  site_url: `https://${host}`,
  api_url: `https://api.${host}`,
  name: { zh: `站 ${host}`, en: `Site ${host}` },
  city: { zh: "台南", en: "Tainan" },
  color: "#336699",
  kind: "community",
  ...over,
});

const jr = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// 假的世界。peers：host -> { card, status }；registry：名冊收錄的名片陣列（列表每頁 3 筆）
export async function world(extraEnv = {}) {
  let t = Date.now();
  const now = () => t;
  const db = makeD1();
  const keys = await makeKeyPair();
  const peers = new Map();
  const registry = [];
  const calls = [];
  const addPeer = (host, over = {}, st = {}) => {
    const p = { card: cardOf(host, over), status: { protocol: PROTOCOL, enabled: true, ...st } };
    peers.set(host, p);
    return p;
  };
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ url: String(url), method: init.method || "GET", body: init.body });
    if (String(url) === `https://${TEAM}/cdn-cgi/access/certs`) return jr({ keys: [{ ...keys.jwk, kid: "k1", use: "sig", alg: "RS256" }] });
    if (u.origin === DIRECTORY) {
      if (u.pathname === "/api/visit/directory/register") return jr({ ok: true });
      if (u.pathname === "/api/visit/directory/list") {
        const kind = u.searchParams.get("kind");
        const self = u.searchParams.get("self");
        const rows = registry.filter((c) => (!kind || c.kind === kind) && c.site_url !== self);
        const page = Number(u.searchParams.get("page") || 1);
        return jr({ protocol: PROTOCOL, page, per_page: 3, total: rows.length, total_pages: Math.max(1, Math.ceil(rows.length / 3)), sites: rows.slice((page - 1) * 3, page * 3) });
      }
    }
    if (u.pathname === "/.well-known/khmap-card.json") {
      const p = peers.get(u.hostname);
      return p ? jr(p.card) : jr({ error: "nope" }, 404);
    }
    if (u.pathname === "/api/visit/status") {
      const p = [...peers.values()].find((x) => new URL(x.card.api_url).hostname === u.hostname);
      return p ? jr({ site_url: p.card.site_url, ...p.status }) : jr({ error: "nope" }, 404);
    }
    return new Response("not mocked", { status: 599 });
  };
  const env = {
    DB: db,
    SITE_URL: SITE,
    SITE_NAME_ZH: "我的站",
    SITE_NAME_EN: "My Site",
    CITY_ZH: "高雄",
    COLOR: "#2457a6",
    KIND: "policy",
    ITEM_COUNT: "42",
    ITEM_LABEL_ZH: "個政策",
    ALLOW_ORIGIN: SITE,
    VISIT_DIRECTORY: DIRECTORY,
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUD,
    ...extraEnv,
  };
  const handle = createHandler({ fetchImpl, now, visitTimeoutMs: 100 });
  const claims = (over = {}) => ({ iss: `https://${TEAM}`, aud: [AUD], sub: "sub-1", email: "someone@example.org", nbf: Math.floor(t / 1000) - 10, exp: Math.floor(t / 1000) + 3600, ...over });
  const jwt = (over = {}) => signJwt(keys.privateKey, { alg: "RS256", kid: "k1", typ: "JWT" }, claims(over));
  // 後台呼叫：預設帶有效 JWT；POST 預設帶同站 Origin 與 JSON
  async function admin(method, path, { body, jwtOver, token, origin = WORKER, ctype = "application/json", env: e = env } = {}) {
    const headers = {};
    const tk = token === undefined ? await jwt(jwtOver) : token;
    if (tk) headers["cf-access-jwt-assertion"] = tk;
    if (method !== "GET") {
      if (origin) headers.origin = origin;
      if (ctype) headers["content-type"] = ctype;
    }
    const res = await handle(new Request(WORKER + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), e);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }
  async function pub(method, path, { origin, e = env } = {}) {
    const res = await handle(new Request(WORKER + path, { method, headers: origin ? { origin } : {} }), e);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }
  return { env, db, handle, admin, pub, addPeer, registry, calls, advance: (ms) => (t += ms) };
}
