// 自動上架（P3）：管理者核准投稿時補齊的上架欄位驗證、觸發 GitHub Actions（workflow_dispatch），以及給 Actions 用的
//   GET  /api/publish/pending   取出 publishing 狀態的投稿與補齊欄位
//   POST /api/publish/result    回寫 published（含 poi_id）或 failed（含原因、Actions 執行網址）
// 兩個端點用 env.PUBLISH_TOKEN 共享金鑰的 Authorization: Bearer 驗證（常數時間比對），不需 cookie、不需 Origin。
// 欄位規則與 tools/poi/add_submissions.py 的驗證一致（Actions 端會再驗一次，不信任資料庫內容）。
import { HttpError, clean, jsonNew, readJson, sha256Hex } from "./util.js";
import { all, audit, first, rateLimit } from "./db.js";
import { CATEGORIES } from "./poi.js";
import { DISTRICTS } from "./weather.js";
import { CITY } from "./city.js";

const BOUNDS = CITY.bounds; // [S, W, N, E]
const SPOT_CATS = CATEGORIES.slice(0, 12);
export const kindOf = (category) => (SPOT_CATS.includes(category) ? "spot" : "food");
const SLOTS = ["breakfast", "lunch", "afternoon", "dinner", "night"];
const SLOT_ZH = { breakfast: "早餐", lunch: "午餐", afternoon: "下午", dinner: "晚餐", night: "宵夜" };
const NAME_SRC = ["translit", "translated"];
const CJK = /[⺀-⿟　-〿぀-ヿ㄀-ㄯ㆐-ㇿ㐀-䶿一-鿿豈-﫿＀-￯]/;
const ANGLE = /[<>]/;
const RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d+(\/[A-Za-z0-9_./-]*)?$/;
const POI_ID = /^kh-\d{4}$/;
export const WORKFLOW_FILE = "publish-submissions.yml";
const bad = (msg) => new HttpError(400, msg);
function nameSrc(v) {
  if (v === undefined || v === null) return "translit";
  if (!NAME_SRC.includes(v)) throw bad("name_src 必須是 translit 或 translated");
  return v;
}
function parseRunUrl(v) {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !RUN_URL.test(v)) throw bad("run_url 必須是 GitHub Actions 的執行網址");
  return v;
}

function text(v, label, max, min = 1, { en = false } = {}) {
  const s = clean(v, max, min);
  if (s === null) throw bad(`${label}必填，長度 ${min} 至 ${max} 字`);
  if (ANGLE.test(s)) throw bad(`${label}不可含 < 或 >`);
  if (en && CJK.test(s)) throw bad(`${label}不可含中文字元`);
  return s;
}

function list(v, label, minN, maxN, max, en) {
  if (!Array.isArray(v) || v.length < minN || v.length > maxN) throw bad(`${label}必須有 ${minN} 至 ${maxN} 項`);
  return v.map((x, i) => text(x, `${label}第 ${i + 1} 項`, max, 1, { en }));
}

// 英文簡介與英文重點選填：未提供、null、空字串、空陣列都視為留空（簡介存空字串、重點存空陣列，由 Actions 上架時補樣板句）
const blank = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

// 驗證並正規化管理者補齊的上架欄位。sub 是投稿列（提供預設的 name、address、category）；回傳可存入 publish_data 的物件
export function validatePublish(input, sub) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("上架欄位必須是物件");
  const category = input.category ?? sub.category;
  if (!CATEGORIES.includes(category)) throw bad("category 不是有效的分類");
  const kind = kindOf(category);
  const district = input.district;
  if (!DISTRICTS.includes(district)) throw bad(`district 必須是${CITY.address_prefix}的行政區，例如 ${CITY.weather?.default_district ?? DISTRICTS[0]}`);
  const address = text(input.address ?? sub.address, "地址", 100, 5);
  if (!address.includes(CITY.address_prefix) || !address.includes(district)) throw bad(`地址必須包含「${CITY.address_prefix}」與「${district}」`);
  const out = {
    name: text(input.name ?? sub.name, "店名", 60),
    name_en: text(input.name_en, "英文名", 100, 1, { en: true }),
    name_src: nameSrc(input.name_src),
    category,
    district,
    address,
    summary: text(input.summary, "中文簡介", 80),
    summary_en: blank(input.summary_en) ? "" : text(input.summary_en, "英文簡介", 200, 1, { en: true }),
    highlights: list(input.highlights, "中文重點", 2, 3, 60, false),
    highlights_en: blank(input.highlights_en) ? [] : list(input.highlights_en, "英文重點", 2, 3, 150, true),
    indoor: input.indoor,
    hours: null,
    meal_slots: [],
    best_time: [],
    price_level: null,
    tags: [],
    lat: null,
    lng: null,
    operating_evidence: null,
  };
  if (typeof input.indoor !== "boolean") throw bad("indoor 必須是 true 或 false");
  if (out.highlights_en.length && out.highlights.length !== out.highlights_en.length) throw bad("英文重點的項數必須與中文重點相同");
  if (input.hours !== undefined && input.hours !== null && input.hours !== "") out.hours = text(input.hours, "營業時間", 200);
  const slots = (v, label) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > 5 || new Set(v).size !== v.length || v.some((x) => !SLOTS.includes(x))) throw bad(`${label}至少勾選 1 項（可選：${SLOTS.map((k) => SLOT_ZH[k]).join("、")}）`);
    return v;
  };
  if (kind === "food") {
    out.meal_slots = slots(input.meal_slots, "適合的餐期（meal_slots）");
    if (!Number.isInteger(input.price_level) || input.price_level < 1 || input.price_level > 4) throw bad("美食必須填 price_level（1 至 4）");
    out.price_level = input.price_level;
    out.operating_evidence = text(input.operating_evidence ?? "使用者投稿，管理者已核對來源仍在營業", "營業證據", 120);
  } else {
    out.best_time = slots(input.best_time, "最推薦的時段（best_time）");
  }
  if (input.tags !== undefined && input.tags !== null) {
    if (!Array.isArray(input.tags) || input.tags.length > 5) throw bad("tags 最多 5 項");
    out.tags = input.tags.map((t, i) => text(t, `標籤第 ${i + 1} 項`, 12));
  }
  const hasLat = input.lat !== undefined && input.lat !== null && input.lat !== "";
  const hasLng = input.lng !== undefined && input.lng !== null && input.lng !== "";
  if (hasLat !== hasLng) throw bad("座標必須同時填 lat 與 lng，或兩者都留空（由 Actions 地理編碼）");
  if (hasLat) {
    const lat = Number(input.lat);
    const lng = Number(input.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < BOUNDS[0] || lat > BOUNDS[2] || lng < BOUNDS[1] || lng > BOUNDS[3]) throw bad(`座標必須在${CITY.address_prefix}範圍內（lat ${BOUNDS[0]} 至 ${BOUNDS[2]}、lng ${BOUNDS[1]} 至 ${BOUNDS[3]}）`);
    out.lat = Math.round(lat * 1e6) / 1e6;
    out.lng = Math.round(lng * 1e6) / 1e6;
  }
  return out;
}

// ── GitHub Actions 觸發 ──
export const githubConfigured = (env) => Boolean(env.GITHUB_TOKEN && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPO || ""));

// POST /repos/{repo}/actions/workflows/{file}/dispatches；成功回 204。回傳 { ok, reason? }
export async function dispatchWorkflow(env, d) {
  if (!githubConfigured(env)) return { ok: false, unconfigured: true, reason: "自動上架未設定" };
  const url = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${WORKFLOW_FILE}/dispatches`;
  const res = await d.fetchImpl(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "khmap-api",
      "content-type": "application/json",
    },
    body: JSON.stringify({ ref: env.GITHUB_REF || "master" }),
  });
  if (res.status === 204) return { ok: true };
  return { ok: false, reason: `觸發 GitHub Actions 失敗（HTTP ${res.status}）` };
}

// 預設的核准掛鉤：有補齊欄位才觸發。回傳 { ok, unconfigured?, reason? }
export async function onSubmissionApproved(row, env, d) {
  if (!row.publish_data) return { ok: false, skipped: true, reason: "沒有上架欄位" };
  return dispatchWorkflow(env, d);
}

// ── 給 Actions 的端點 ──
async function sameSecret(a, b) {
  const [x, y] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let diff = x.length ^ y.length;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

export async function requirePublishToken(request, env) {
  if (!env.PUBLISH_TOKEN) throw new HttpError(503, "自動上架金鑰尚未設定");
  const m = /^Bearer (.{1,200})$/.exec(request.headers.get("authorization") || "");
  if (!m || !(await sameSecret(m[1], env.PUBLISH_TOKEN))) throw new HttpError(401, "金鑰錯誤");
}

export async function handlePublishApi({ request, url, env, d }) {
  const db = env.DB;
  const now = d.now();
  await rateLimit(db, `pub:${request.headers.get("cf-connecting-ip") || "unknown"}`, 200, 600e3, now);
  await requirePublishToken(request, env);
  if (url.pathname === "/api/publish/pending" && request.method === "GET") {
    const rows = await all(db, "SELECT id, name, address, category, note, source_url, created_at, publish_data FROM submissions WHERE status = 'publishing' AND publish_data IS NOT NULL ORDER BY created_at ASC LIMIT 20");
    return jsonNew({ submissions: rows.map((r) => ({ id: r.id, name: r.name, address: r.address, category: r.category, note: r.note, source_url: r.source_url, created_at: r.created_at, publish: JSON.parse(r.publish_data) })) });
  }
  if (url.pathname === "/api/publish/result" && request.method === "POST") {
    const b = await readJson(request);
    const id = typeof b.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(b.id) ? b.id : null;
    if (!id) throw bad("id 格式錯誤");
    const runUrl = parseRunUrl(b.run_url);
    let row;
    if (b.status === "published") {
      if (typeof b.poi_id !== "string" || !POI_ID.test(b.poi_id)) throw bad("poi_id 格式必須是 kh-0000");
      row = await first(db, "UPDATE submissions SET status = 'published', poi_id = ?, publish_error = NULL, run_url = ?, published_at = ?, updated_at = ? WHERE id = ? AND status = 'publishing' RETURNING id, status, poi_id", b.poi_id, runUrl, now, now, id);
    } else if (b.status === "failed") {
      const err = clean(b.error, 800, 1);
      if (!err) throw bad("failed 必須附 error（1 至 800 字）");
      row = await first(db, "UPDATE submissions SET status = 'failed', publish_error = ?, run_url = ?, updated_at = ? WHERE id = ? AND status = 'publishing' RETURNING id, status, poi_id", err, runUrl, now, id);
    } else throw bad("status 必須是 published 或 failed");
    if (!row) {
      if (!(await first(db, "SELECT id FROM submissions WHERE id = ?", id))) throw new HttpError(404, "找不到這筆投稿");
      throw new HttpError(409, "這筆投稿不在上架中");
    }
    await audit(db, null, `publish.${b.status}`, id, { poi_id: row.poi_id, run_url: runUrl }, now).run();
    return jsonNew({ id: row.id, status: row.status, poi_id: row.poi_id });
  }
  return null;
}
