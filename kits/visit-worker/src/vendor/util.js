// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/util.js 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。
// 登入與使用者 API 共用的小工具：回應、CORS、Origin 檢查、請求本文讀取、字串清理、路徑比對、隨機值與雜湊。
import { HttpError } from "./transit.js";
export { HttpError };

const enc = new TextEncoder();

export const allowedOrigins = (env) => (env.ALLOW_ORIGIN || "").split(",").map((s) => s.trim()).filter((s) => s && s !== "*");

// 新端點的 CORS：只對名單內來源回明確來源與 credentials（不得是 *）；名單外不回任何 access-control 標頭
export function corsNew(request, env) {
  const origin = request.headers.get("origin") || "";
  const h = { vary: "origin" };
  if (origin && allowedOrigins(env).includes(origin)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-credentials"] = "true";
    h["access-control-allow-methods"] = "GET, POST, PUT, DELETE, OPTIONS";
    h["access-control-allow-headers"] = "content-type";
  }
  return h;
}

export const jsonNew = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

// 改變狀態的請求必須帶 Origin 且在名單內（CSRF 防護的第二層，第一層是 SameSite=Lax）
export function checkOrigin(request, env) {
  const origin = request.headers.get("origin") || "";
  if (!origin || !allowedOrigins(env).includes(origin)) throw new HttpError(403, "來源不被允許");
}

export function requireJson(request) {
  if (!/^application\/json(\s*;|$)/i.test(request.headers.get("content-type") || "")) throw new HttpError(415, "內容類型必須是 application/json");
}

// 讀 JSON 本文（空本文視為 {}）；上限 20 KB
export async function readJson(request) {
  if (Number(request.headers.get("content-length")) > 20000) throw new HttpError(413, "請求內容過大");
  const text = await request.text();
  if (text.length > 20000) throw new HttpError(413, "請求內容過大");
  if (!text.trim()) return {};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "JSON 格式錯誤");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "請求內容必須是 JSON 物件");
  return data;
}

// 控制字元、雙向文字控制（U+202A-202E、U+2066-2069）、零寬字元（U+200B-200F、U+FEFF）、行分隔符（U+2028-2029）
const hex = (n) => String.fromCharCode(n);
const CONTROL = new RegExp("[\x00-\x1f\x7f-\x9f" + [[0x200b, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]].map(([a, b]) => hex(a) + "-" + hex(b)).join("") + "]", "g");
// 去除控制字元、頭尾空白；不是字串、過短或超過 max 回傳 null
export function clean(v, max, min = 0) {
  if (typeof v !== "string") return null;
  const s = v.replace(CONTROL, "").trim();
  return s.length < min || s.length > max ? null : s;
}

// 比對路徑樣式 "/api/trips/:id" → { id } 或 null
export function matchPath(pattern, path) {
  const a = pattern.split("/");
  const b = path.split("/");
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(":")) {
      if (!b[i]) return null;
      try {
        params[a[i].slice(1)] = decodeURIComponent(b[i]);
      } catch {
        return null;
      }
    } else if (a[i] !== b[i]) return null;
  }
  return params;
}

export function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s) {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(t + "=".repeat((4 - (t.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export const randomToken = (bytes = 32) => b64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256B64url(text) {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

export const clientIp = (request) => request.headers.get("cf-connecting-ip") || "unknown";
