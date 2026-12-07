// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/visit-shared.js 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。
// 串門子共用工具：站的功能（visit.js）與名冊功能（visit-directory.js，獨立 Worker khmap-directory）都使用。
// 內容：協定常數、網址驗證（parseOrigin）、讀外部資源的安全封裝（fetchJson）、名片驗證（parseCard）、站台驗證（verifySite）、page 參數。
// 讀別人名片的防護（設計第五節）：只接受 https 與網域名稱（拒絕 IP、localhost、內網與保留網域）、10 秒逾時、最多 16 KB、不跟轉址、欄位逐一驗證。
import { HttpError, clean } from "./util.js";

export const PROTOCOL = "khmap-visit/1";
export const CARD_PATH = "/.well-known/khmap-card.json";
export const PER_PAGE = 3; // 維護者 2026-11-16 指定：後台列表每頁 3 筆（名冊列表同一個值）
export const MAX_CARD_BYTES = 16 * 1024;
export const FETCH_TIMEOUT_MS = 10000;
export const LIST_MAX_BYTES = 64 * 1024; // 名冊列表一頁的回應上限，比單張名片大（站端讀名冊時使用）
export const HOUR = 3600e3;
export const DAY = 24 * HOUR;

// ---- 網址驗證 ----

// 保留或內網用的頂級網域（RFC 6761、RFC 6762、RFC 8375 與常見內網慣例）
const RESERVED_TLD = new Set(["localhost", "local", "internal", "lan", "home", "corp", "intranet", "localdomain", "invalid", "test", "example", "onion", "arpa"]);
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/; // 頂級網域必須是字母：數字結尾的一律視為 IP（含 1.2.3.4、0x7f.1 等寫法，URL 會先正規化）

// 只接受「https 加網域名稱」的站台來源（origin）：無帳密、無埠號、無路徑與查詢。回傳正規化後的 origin。status 是不合格時的 HTTP 狀態碼。
export function parseOrigin(raw, label = "網址", status = 400) {
  const bad = (why) => new HttpError(status, `${label}不合格：${why}`);
  if (typeof raw !== "string" || !raw || raw.length > 200) throw bad("必須是 200 字以內的字串");
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw bad("不是有效網址");
  }
  if (u.protocol !== "https:") throw bad("只接受 https");
  if (u.username || u.password) throw bad("不可帶帳號密碼");
  if (u.port) throw bad("不可指定埠號");
  if (u.pathname !== "/" || u.search || u.hash) throw bad("只能是網站根網址，不可帶路徑、查詢或錨點");
  const host = u.hostname;
  if (host.includes(":") || host.startsWith("[")) throw bad("不接受 IP 位址");
  if (host.length > 253) throw bad("網域過長");
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((l) => !LABEL.test(l))) throw bad("必須是網域名稱");
  const tld = labels[labels.length - 1];
  if (!TLD.test(tld)) throw bad("不接受 IP 位址");
  if (RESERVED_TLD.has(tld) || host === "home.arpa") throw bad("不接受本機、內網或保留網域");
  return u.origin;
}

// ---- 讀取外部資源（名片、狀態、名冊） ----

// 10 秒逾時、最多 maxBytes（預設 16 KB）、redirect: "manual"（3xx 一律當失敗）、必須是 JSON。url 必須已通過 parseOrigin 或來自本站設定。
export async function fetchJson(d, url, { method = "GET", body, maxBytes = MAX_CARD_BYTES, what = "對方" } = {}) {
  const fail = (why) => new HttpError(502, `${what}讀取失敗：${why}`);
  const ctl = new AbortController();
  let timer;
  const timeout = new Promise((_, rej) => {
    timer = setTimeout(() => {
      ctl.abort();
      rej(fail("逾時"));
    }, d.visitTimeoutMs || FETCH_TIMEOUT_MS);
  });
  const work = (async () => {
    let res;
    try {
      res = await d.fetchImpl(url, {
        method,
        redirect: "manual",
        signal: ctl.signal,
        headers: { accept: "application/json", "cache-control": "no-cache", ...(body ? { "content-type": "application/json" } : {}) },
        body,
      });
    } catch {
      throw fail("連線失敗");
    }
    if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) throw fail("對方回應轉址（不跟隨轉址）");
    if (res.status < 200 || res.status >= 300) {
      // 登記端點用 4xx 回報原因（例如版本不符）：把對方 JSON 的 error 帶回，其餘只回狀態碼
      let reason = `HTTP ${res.status}`;
      try {
        const t = await readLimited(res, 4096);
        const j = JSON.parse(t);
        if (j && typeof j.error === "string") reason = clean(j.error, 120) || reason;
      } catch {}
      const e = fail(reason);
      e.upstreamStatus = res.status;
      throw e;
    }
    const len = Number(res.headers.get("content-length"));
    if (len > maxBytes) throw fail(`回應超過 ${Math.round(maxBytes / 1024)} KB`);
    let text;
    try {
      text = await readLimited(res, maxBytes);
    } catch (err) {
      throw err instanceof HttpError ? err : fail("讀取中斷");
    }
    try {
      return JSON.parse(text);
    } catch {
      throw fail("不是 JSON");
    }
  })();
  work.catch(() => {}); // 逾時先贏時，work 之後的失敗不再回報
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// 串流讀取本文，超過上限就中止
async function readLimited(res, maxBytes) {
  const tooBig = new HttpError(502, `對方讀取失敗：回應超過 ${Math.round(maxBytes / 1024)} KB`);
  if (!res.body) {
    const t = await res.text();
    if (new TextEncoder().encode(t).length > maxBytes) throw tooBig;
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw tooBig;
    }
    chunks.push(value);
  }
  const all_ = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    all_.set(c, off);
    off += c.length;
  }
  return new TextDecoder().decode(all_);
}

// ---- 名片驗證 ----

const bad = (why) => new HttpError(422, `名片格式錯誤：${why}`);

function text2(o, key, max) {
  if (!o || typeof o !== "object" || Array.isArray(o)) throw bad(`${key} 必須是 { zh, en } 物件`);
  const zh = clean(o.zh, max, 1);
  if (zh === null) throw bad(`${key}.zh 必須是 1 至 ${max} 字的文字`);
  const out = { zh };
  if (o.en !== undefined && o.en !== null) {
    const en = clean(o.en, max, 0);
    if (en === null) throw bad(`${key}.en 必須是 ${max} 字以內的文字`);
    if (en) out.en = en;
  }
  return out;
}

export const KINDS = ["travel-map", "policy", "community", "portfolio", "other"]; // 名片選填欄位 kind 的合法值（設計 4.4）

const has = (v) => v !== undefined && v !== null;

// 驗證名片並只保留已知欄位（日後只新增選填欄位不升版：未知欄位直接丟棄）。協定版本不符回 409，其餘格式問題回 422。
// 必填：protocol、site_url、api_url、name.zh。選填（缺少時接受，有提供才檢查）：name.en、city、lat 與 lng（要成對）、color、poi_count。另有 kind、item_count、item_label：不合格時忽略而不報錯。缺少的選填欄位不會出現在輸出。
export function parseCard(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("不是 JSON 物件");
  if (raw.protocol !== PROTOCOL) throw new HttpError(409, `協定版本不符，本名冊只接受 ${PROTOCOL}`);
  const num = (v, lo, hi, key) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw bad(`${key} 必須是 ${lo} 至 ${hi} 的數字`);
    return v;
  };
  const card = {
    protocol: PROTOCOL,
    site_url: parseOrigin(raw.site_url, "site_url", 422),
    api_url: parseOrigin(raw.api_url, "api_url", 422),
    name: text2(raw.name, "name", 40),
  };
  if (has(raw.city)) card.city = text2(raw.city, "city", 40);
  if (has(raw.lat) !== has(raw.lng)) throw bad("lat 與 lng 必須同時提供");
  if (has(raw.lat)) {
    card.lat = num(raw.lat, -90, 90, "lat");
    card.lng = num(raw.lng, -180, 180, "lng");
  }
  if (has(raw.color)) {
    if (typeof raw.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(raw.color)) throw bad("color 只接受 #rrggbb");
    card.color = raw.color.toLowerCase();
  }
  if (has(raw.poi_count)) {
    if (!Number.isInteger(raw.poi_count) || raw.poi_count < 0 || raw.poi_count > 1e6) throw bad("poi_count 必須是 0 至 1000000 的整數");
    card.poi_count = raw.poi_count;
  }
  // 2026-11-27 協定擴充（只加選填欄位、不升版）：kind、item_count、item_label。不合格視為沒填並忽略，不讓整張名片驗證失敗（向後相容）。
  if (typeof raw.kind === "string" && KINDS.includes(raw.kind)) card.kind = raw.kind;
  if (Number.isInteger(raw.item_count) && raw.item_count >= 0 && raw.item_count <= 1e6) card.item_count = raw.item_count;
  if (has(raw.item_label)) {
    try {
      card.item_label = text2(raw.item_label, "item_label", 40); // 格式與 city 相同：{ zh, en? }
    } catch {}
  }
  return card;
}

// 讀並驗證一個站：名片（site 的 /.well-known/khmap-card.json）→ 欄位驗證 → 同網域 → 名片所寫資料代理的 /api/visit/status（協定相同）。
// 回傳 { card, enabled }；開關沒打開不丟錯，由呼叫端決定。site 必須是 parseOrigin 的結果。
// 所有權：status 回應必須帶 site_url，且與名片的 site_url 同一個 origin，否則回 422（防止名片把 api_url 指到別人已打開的站、借用對方的 enabled）。
// 名片的 api_url 主機等於本次請求主機（本站自己的資料代理）且呼叫端提供 localStatus（env → 本機 status）時，直接讀本機 D1，不對自己發 HTTP（避免同區域回圈）。只有站的功能傳 localStatus；名冊不傳，一律走 HTTP。
export async function verifySite(env, d, site, host, localStatus = null) {
  const card = parseCard(await fetchJson(d, site + CARD_PATH, { what: "名片" }));
  if (new URL(card.site_url).hostname !== new URL(site).hostname) throw new HttpError(422, "名片裡的網站網址和登記網址不是同一個網域");
  const st = host && localStatus && new URL(card.api_url).host === host ? await localStatus(env) : await fetchJson(d, card.api_url + "/api/visit/status", { what: "狀態" });
  if (!st || typeof st !== "object" || st.protocol !== PROTOCOL) throw new HttpError(409, `協定版本不符，本名冊只接受 ${PROTOCOL}`);
  if (typeof st.enabled !== "boolean") throw new HttpError(422, "狀態格式錯誤：enabled 必須是布林值");
  let owner = null;
  try {
    owner = parseOrigin(st.site_url, "status.site_url", 422);
  } catch {}
  if (owner !== card.site_url) throw new HttpError(422, "資料代理的 status 沒有證明屬於這個網站（site_url 與名片不同）");
  return { card, enabled: st.enabled };
}


export function pageParam(url) {
  const raw = url.searchParams.get("page");
  if (raw === null) return 1;
  const n = Number(raw);
  if (!/^\d{1,6}$/.test(raw) || n < 1) throw new HttpError(400, "page 必須是 1 以上的整數");
  return n;
}
