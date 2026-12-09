// 審核後台（網址不寫在公開程式內，見 worker/wrangler.toml 的 ADMIN_PATH）：投稿審核與公開行程申請兩個佇列，加上串門子設定與名冊列表，只有管理者（Worker 的 ADMIN_IDS）能用。
// 所有來自使用者與後端的文字一律用 textContent 或 value 設定，不使用 innerHTML；外部連結只接受 https。
// 後端 API 見 worker/src/api-admin.js、publish.js；資料欄位規則見 worker/src/publish.js 的 validatePublish。
import { AUTH, CATEGORY_ZH, DISTRICT_ORDER } from "./config.js";
import { resolveApi, returnTo, validateCredentials, districtOfAddress } from "./auth-core.js";
import { CITY } from "./city.js";
import { renderAccounts } from "./admin-accounts.js";
import { renderSetupChecklist } from "./admin-setup.js";
import { isLocalHost } from "./transit-live-core.js";
import { revealable } from "./pw-reveal.js";

const base = resolveApi(location.search, location.hostname, AUTH.api);
const local = isLocalHost(location.hostname);
const root = document.getElementById("root");
const who = document.getElementById("who");
const toastEl = document.getElementById("toast");

const STATUS_ZH = { pending: "待審", approved: "已核准（未上架）", publishing: "上架中", failed: "上架失敗", published: "已上架", rejected: "已退回" };
const STATUS_ORDER = ["pending", "approved", "publishing", "failed", "published", "rejected"];
const SLOT_ZH = { breakfast: "早餐", lunch: "午餐", afternoon: "下午", dinner: "晚餐", night: "宵夜" };
// 景點不是餐廳：同樣的五個時段改用一天中的時間稱呼，附上地圖篩選用的時間範圍（web/js/config.js MEAL.slots）
const SLOT_SPOT_ZH = { breakfast: "早上 05:00–10:30", lunch: "中午 10:30–14:00", afternoon: "下午 14:00–17:30", dinner: "傍晚 17:30–21:00", night: "夜間 21:00–02:00" };
const SPOT_CATS = Object.keys(CATEGORY_ZH).slice(0, 12);
const VIS_ZH = { pending: "待審", public: "已公開", rejected: "已退回", link: "僅連結" };

const state = { me: null, tab: "subs", status: "pending", trips: "pending", open: new Set() };
const visit = { enabled: null, joined: [], page: 1, register: null, busy: false };

// ── 小工具 ──
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
const kv = (pairs) => el("dl", { class: "kv" }, pairs.filter(([, v]) => v !== null && v !== undefined && v !== "").flatMap(([k, v]) => [el("dt", { text: k }), el("dd", { class: "val" }, v)]));

function toast(text) {
  toastEl.textContent = text;
  toastEl.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (toastEl.hidden = true), 5000);
}

// 只允許 https 連結（來源網址由使用者提供，不可信）
function safeLink(url, label) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return el("span", { text: url || "（無）" });
  }
  if (u.protocol !== "https:") return el("span", { text: `${url}（不是 https，不提供連結）` });
  return el("a", { href: u.href, target: "_blank", rel: "noopener noreferrer", text: label || u.href });
}

// opts.publicGet：公開端點（例如 /api/visit/status）不帶 cookie、不用快取；這類端點的 CORS 不允許 credentials，帶 cookie 會被瀏覽器擋下
async function api(method, path, body, opts = {}) {
  const init = opts.publicGet ? { method, credentials: "omit", cache: "no-store" } : { method, credentials: "include" };
  if (method !== "GET") {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(base + path, init);
  } catch {
    const e = new Error("無法連線到伺服器");
    e.status = 0;
    throw e;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = new Error(typeof data?.error === "string" ? data.error : `請求失敗（${res.status}）`);
    e.status = res.status;
    throw e;
  }
  return data;
}

const fmt = (t) => (t ? new Date(t).toLocaleString("zh-TW", { hour12: false }) : "");

// ── 登入與權限 ──
const CRED_ERR = {
  badUsername: "帳號名稱須為 3 至 32 個英文字母、數字或 _ . -",
  pwShort: "密碼長度須為 8 至 128 個字元",
  pwLong: "密碼長度須為 8 至 128 個字元",
  pwControl: "密碼不可含控制字元",
  pwSameAsUser: "密碼不可與帳號名稱相同",
  nameLong: "顯示名稱最多 60 字",
};

// 登入畫面：先讀 /auth/methods。需要首次設定時顯示「建立管理員帳號」；否則依生效的登入方式顯示帳密表單與 LINE、Google 按鈕
async function renderLogin(note) {
  let info = null;
  try {
    info = await api("GET", "/auth/methods");
  } catch {
    info = null; // 舊後端沒有這個端點：只顯示 LINE、Google
  }
  if (info?.setup_needed) return renderSetup();
  const methods = Array.isArray(info?.methods) ? info.methods : ["line", "google"];
  const rt = encodeURIComponent(returnTo(location.origin, location.pathname, location.search));
  const kids = [el("p", { text: note })];
  if (methods.includes("password")) kids.push(passwordForm());
  const buttons = [];
  if (methods.includes("line")) buttons.push(el("button", { class: "primary", onclick: () => location.assign(`${base}/auth/line/start?return_to=${rt}`), text: "用 LINE 登入" }));
  if (methods.includes("google")) buttons.push(el("button", { onclick: () => location.assign(`${base}/auth/google/start?return_to=${rt}`), text: "用 Google 登入" }));
  if (buttons.length) kids.push(el("div", { class: "login" }, ...buttons));
  if (local) kids.push(mockForm());
  root.replaceChildren(...kids);
}

function passwordForm() {
  const u = el("input", { type: "text", autocomplete: "username", autocapitalize: "none", maxlength: "64" });
  const p = el("input", { type: "password", autocomplete: "current-password", maxlength: "256" });
  const msg = el("p", { class: "msg err", hidden: true });
  return el("form", { class: "fields", onsubmit: async (ev) => {
    ev.preventDefault();
    msg.hidden = true;
    try {
      await api("POST", "/auth/password/login", { username: u.value.trim(), password: p.value });
      boot();
    } catch (e) {
      msg.textContent = e.message;
      msg.hidden = false;
    }
  } },
  el("label", { class: "f" }, el("span", { text: "帳號名稱" }), u),
  el("label", { class: "f" }, el("span", { text: "密碼" }), revealable(p)),
  el("div", { class: "actions" }, el("button", { class: "primary", type: "submit", text: "登入" })), msg);
}

// 首次設定：建立第一位管理員（需要 Worker 的 SETUP_CODE）
function renderSetup() {
  const code = el("input", { type: "password", autocomplete: "off", maxlength: "128" });
  const u = el("input", { type: "text", autocomplete: "username", autocapitalize: "none", maxlength: "64" });
  const dn = el("input", { type: "text", autocomplete: "off", maxlength: "60" });
  const p1 = el("input", { type: "password", autocomplete: "new-password", maxlength: "256" });
  const p2 = el("input", { type: "password", autocomplete: "new-password", maxlength: "256" });
  const msg = el("p", { class: "msg err", hidden: true });
  const fail = (t) => {
    msg.textContent = t;
    msg.hidden = false;
  };
  root.replaceChildren(
    el("h2", { text: "建立管理員帳號" }),
    el("p", { class: "muted", text: "這個站台還沒有管理員。請輸入設定碼並建立第一個管理員帳號；建立後這個畫面不會再出現。" }),
    el("form", { class: "fields", onsubmit: async (ev) => {
      ev.preventDefault();
      msg.hidden = true;
      const { values, errors } = validateCredentials({ username: u.value, password: p1.value, display_name: dn.value });
      const first = errors.username || errors.password || errors.display_name;
      if (!code.value) return fail("請輸入設定碼");
      if (first) return fail(CRED_ERR[first] || first);
      if (p1.value !== p2.value) return fail("兩次輸入的密碼不一致");
      try {
        await api("POST", "/auth/setup", { setup_code: code.value, username: u.value, password: p1.value, display_name: values.display_name || values.username });
        boot();
      } catch (e) {
        fail(e.message);
      }
    } },
    el("label", { class: "f" }, el("span", { text: "設定碼（架站時產生、存在 Worker 的 SETUP_CODE）" }), revealable(code)),
    el("label", { class: "f" }, el("span", { text: "帳號名稱" }), u),
    el("label", { class: "f" }, el("span", { text: "顯示名稱" }), dn),
    el("label", { class: "f" }, el("span", { text: "密碼" }), revealable(p1)),
    el("label", { class: "f" }, el("span", { text: "再輸入一次密碼" }), revealable(p2)),
    el("div", { class: "actions" }, el("button", { class: "primary", type: "submit", text: "建立並登入" })), msg));
}

function mockForm() {
  const name = el("input", { type: "text", value: "Boss", "aria-label": "模擬登入名稱" });
  const sub = el("input", { type: "text", value: "boss", "aria-label": "模擬登入代號（sub）" });
  return el("form", { class: "fields", onsubmit: (ev) => {
    ev.preventDefault();
    location.assign(`${base}/auth/mock/login?name=${encodeURIComponent(name.value.trim() || "tester")}&sub=${encodeURIComponent(sub.value.trim() || "tester")}&return_to=${encodeURIComponent(returnTo(location.origin, location.pathname, location.search))}`);
  } },
  el("p", { class: "muted", text: "本機模擬登入（只在 localhost 顯示）" }),
  el("div", { class: "two" }, el("label", { class: "f" }, el("span", { text: "名稱" }), name), el("label", { class: "f" }, el("span", { text: "代號（sub）" }), sub)),
  el("div", { class: "actions" }, el("button", { type: "submit", text: "模擬登入" })));
}

async function boot() {
  try {
    state.me = await api("GET", "/api/me");
  } catch (e) {
    who.replaceChildren();
    if (e.status === 401) return renderLogin("請先登入管理者帳號。");
    if (e.status === 503) return root.replaceChildren(el("p", { text: "後端尚未啟用登入功能。" }));
    return root.replaceChildren(el("p", { class: "msg err", text: e.message }), el("button", { onclick: boot, text: "重試" }));
  }
  who.replaceChildren(el("span", { text: state.me.display_name }), el("button", { class: "chip", text: "登出", onclick: async () => {
    try {
      await api("POST", "/auth/logout", {});
    } catch {
      // 登出失敗也回到登入畫面重新檢查
    }
    boot();
  } }));
  if (!state.me.is_admin) return root.replaceChildren(el("h2", { text: "無權限" }), el("p", { text: "這個帳號不是管理者，不能使用審核後台。" }));
  renderShell();
}

// ── 版面 ──
let listBox;
let visitBox;
function renderShell() {
  const tab = (id, text) => el("button", { role: "tab", "aria-selected": String(state.tab === id), text, onclick: () => { state.tab = id; renderShell(); } });
  listBox = el("div", { "aria-live": "polite" });
  const chips = state.tab === "subs"
    ? STATUS_ORDER.map((s) => el("button", { class: "chip", "aria-pressed": String(state.status === s), text: STATUS_ZH[s], onclick: () => { state.status = s; renderShell(); } }))
    : ["pending", "public", "rejected"].map((s) => el("button", { class: "chip", "aria-pressed": String(state.trips === s), text: VIS_ZH[s], onclick: () => { state.trips = s; renderShell(); } }));
  const tabs = el("div", { class: "tabs", role: "tablist" }, tab("subs", "景點投稿"), tab("trips", "公開行程申請"), tab("visit", "串門子"), tab("accounts", "帳號與登入"), tab("setup", "開站清單"));
  // 開站清單（第 6 階段）：獨立分支提前 return，不落入 loadList（loadList 對非 subs 的分頁一律打行程端點）
  if (state.tab === "setup") {
    const setupBox = el("div", { "aria-live": "polite" });
    root.replaceChildren(tabs, setupBox);
    renderSetupChecklist(setupBox, api, el, toast);
    return;
  }
  if (state.tab === "accounts") {
    const accBox = el("div", { "aria-live": "polite" });
    root.replaceChildren(tabs, accBox);
    renderAccounts(accBox, api, el, toast);
    return;
  }
  if (state.tab === "visit") {
    visitBox = el("div", { "aria-live": "polite" });
    root.replaceChildren(tabs, visitBox);
    loadVisit();
    return;
  }
  root.replaceChildren(
    tabs,
    el("div", { class: "chips" }, chips, el("button", { class: "chip", text: "重新整理", onclick: loadList })),
    listBox);
  loadList();
}

async function loadList() {
  listBox.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
  try {
    if (state.tab === "subs") {
      const { submissions } = await api("GET", `/api/admin/submissions?status=${state.status}`);
      listBox.replaceChildren(...(submissions.length ? submissions.map(subCard) : [el("p", { class: "muted", text: `沒有「${STATUS_ZH[state.status]}」的投稿。` })]));
    } else {
      const { trips } = await api("GET", `/api/admin/trips?visibility=${state.trips}`);
      listBox.replaceChildren(...(trips.length ? trips.map(tripCard) : [el("p", { class: "muted", text: `沒有「${VIS_ZH[state.trips]}」的行程。` })]));
    }
  } catch (e) {
    listBox.replaceChildren(el("p", { class: "msg err", text: e.message }));
  }
}

// ── 投稿卡 ──
function badge(status) {
  return el("span", { class: `badge ${status === "published" ? "ok" : status === "failed" || status === "rejected" ? "bad" : ""}`, text: STATUS_ZH[status] || status });
}

function subCard(s) {
  const open = state.open.has(s.id);
  const card = el("article", { class: "card" });
  const detail = el("div", { hidden: !open });
  const toggle = el("button", { class: "chip", "aria-expanded": String(open), text: open ? "收合" : "展開檢視與審核", onclick: () => {
    const now = detail.hidden;
    detail.hidden = !now;
    toggle.setAttribute("aria-expanded", String(now));
    toggle.textContent = now ? "收合" : "展開檢視與審核";
    if (now) state.open.add(s.id); else state.open.delete(s.id);
  } });
  card.append(
    el("h3", { text: s.name }),
    el("div", { class: "row" }, badge(s.status), el("span", { text: CATEGORY_ZH[s.category] || s.category }), el("span", { text: s.address }), el("span", { text: `投稿者：${s.submitter}` }), el("span", { text: fmt(s.created_at) })),
    el("div", { class: "actions" }, toggle),
    detail);
  detail.append(kv([
    ["投稿編號", s.id], ["店名", s.name], ["地址", s.address], ["分類", `${CATEGORY_ZH[s.category] || s.category}（${s.category}）`],
    ["一句推薦", s.note || "（無）"], ["來源網址", safeLink(s.source_url)], ["投稿者", s.submitter], ["投稿時間", fmt(s.created_at)],
    ["審核備註", s.review_note], ["景點編號", s.poi_id], ["失敗原因", s.publish_error],
  ]));
  if (s.run_url) detail.append(el("p", {}, "Actions 執行：", safeLink(s.run_url)));
  if (s.status === "published" && s.poi_id) detail.append(el("p", {}, el("a", { href: `../?poi=${encodeURIComponent(s.poi_id)}`, target: "_blank", rel: "noopener", text: `在地圖上查看 ${s.poi_id}` })));
  if (s.status === "publishing") detail.append(el("p", { class: "msg", text: "GitHub Actions 上架中，通常 5 到 10 分鐘完成。按上方「重新整理」查看結果。" }));
  if (s.status === "pending" || s.status === "approved" || s.status === "failed") detail.append(publishForm(s));
  return card;
}

const guessDistrict = districtOfAddress;

function publishForm(s) {
  const p = s.publish || {};
  const f = {};
  const text = (key, label, value, extra = {}) => {
    f[key] = el("input", { type: "text", value: value ?? "", ...extra });
    return el("label", { class: "f" }, el("span", { text: label }), f[key]);
  };
  const area = (key, label, value) => {
    f[key] = el("textarea", { rows: "2" });
    f[key].value = value ?? "";
    return el("label", { class: "f" }, el("span", { text: label }), f[key]);
  };
  const select = (key, label, opts, value) => {
    f[key] = el("select", {}, opts.map(([v, t]) => el("option", { value: v, text: t })));
    f[key].value = value;
    return el("label", { class: "f" }, el("span", { text: label }), f[key]);
  };
  const hl = (key, label, arr) => el("fieldset", {}, el("legend", { text: label }), [0, 1, 2].map((i) => {
    f[`${key}${i}`] = el("input", { type: "text", value: arr?.[i] ?? "", "aria-label": `${label} ${i + 1}` });
    return f[`${key}${i}`];
  }));

  const category = select("category", "分類", Object.entries(CATEGORY_ZH).map(([k, v]) => [k, `${v}（${k}）`]), p.category || (CATEGORY_ZH[s.category] ? s.category : "restaurant"));
  const slotsBox = el("fieldset", {});
  const priceWrap = el("div", {});
  f.price_level = el("select", {}, [1, 2, 3, 4].map((n) => el("option", { value: String(n), text: ["", "1　每人 100 元以下", "2　100 至 300 元", "3　300 至 800 元", "4　800 元以上"][n] })));
  f.price_level.value = String(p.price_level || 2);
  priceWrap.append(el("label", { class: "f" }, el("span", { text: "價位等級（美食必填）" }), f.price_level));
  const slotInputs = {};
  const checked = new Set(p.meal_slots?.length ? p.meal_slots : p.best_time || []);
  function syncKind() {
    const food = !SPOT_CATS.includes(f.category.value);
    slotsBox.replaceChildren(el("legend", { text: food ? "適合的餐期（meal_slots，至少選 1 項）" : "最推薦的造訪時段（best_time，至少選 1 項）" }),
      el("div", { class: "checks" }, Object.entries(food ? SLOT_ZH : SLOT_SPOT_ZH).map(([k, t]) => {
        const box = el("input", { type: "checkbox", value: k });
        box.checked = checked.has(k);
        box.addEventListener("change", () => (box.checked ? checked.add(k) : checked.delete(k)));
        slotInputs[k] = box;
        return el("label", {}, box, t);
      })));
    priceWrap.hidden = !food;
    evidenceWrap.hidden = !food;
  }
  const evidenceWrap = el("div", {}, text("operating_evidence", "營業證據（美食，留空用預設說明）", p.operating_evidence || ""));
  f.indoor = el("input", { type: "checkbox" });
  f.indoor.checked = p.indoor ?? true;
  const msg = el("div", { "aria-live": "polite" });

  const form = el("form", { class: "fields" },
    el("p", { class: "muted", text: "補齊上架欄位：核准時一併送出，Worker 會驗證格式；座標留空由 GitHub Actions 地理編碼。" }),
    text("name", "最終店名（中文）", p.name ?? s.name),
    el("div", { class: "two" }, text("name_en", "英文名（不可含中文）", p.name_en), select("name_src", "英文名來源", [["translit", "音譯（translit）"], ["translated", "意譯（translated）"]], p.name_src || "translit")),
    category,
    el("div", { class: "two" },
      select("district", "行政區", [["", "請選擇"], ...DISTRICT_ORDER.map((d) => [d, d])], p.district || guessDistrict(p.address || s.address)),
      text("address", `地址（需含${CITY.address_prefix}與${CITY.admin.district_suffix}名）`, p.address ?? s.address)),
    area("summary", "中文簡介（80 字內）", p.summary),
    area("summary_en", "英文簡介（選填，留空自動產生）", p.summary_en),
    hl("hl", "中文重點（2 至 3 項）", p.highlights),
    hl("hle", "英文重點（選填，填寫時項數同中文）", p.highlights_en),
    el("label", { class: "checks" }, f.indoor, "室內場所（下雨天推薦用）"),
    slotsBox, priceWrap, evidenceWrap,
    text("hours", "營業時間（原文，可留空）", p.hours || ""),
    text("tags", "標籤（用頓號或逗號分隔，最多 5 個）", (p.tags || []).join("、")),
    el("div", { class: "two" }, text("lat", "緯度（可留空）", p.lat ?? "", { inputmode: "decimal" }), text("lng", "經度（可留空）", p.lng ?? "", { inputmode: "decimal" })),
    area("review_note", "審核備註（退回時必填，會顯示給投稿者）", s.review_note || ""),
    msg);
  f.category.addEventListener("change", syncKind);
  syncKind();

  function collect() {
    const food = !SPOT_CATS.includes(f.category.value);
    const arr = (k) => [0, 1, 2].map((i) => f[`${k}${i}`].value.trim()).filter(Boolean);
    const out = {
      name: f.name.value.trim(), name_en: f.name_en.value.trim(), name_src: f.name_src.value, category: f.category.value, district: f.district.value,
      address: f.address.value.trim(), summary: f.summary.value.trim(), summary_en: f.summary_en.value.trim(), highlights: arr("hl"), highlights_en: arr("hle"),
      indoor: f.indoor.checked, tags: f.tags.value.split(/[、,，]/).map((x) => x.trim()).filter(Boolean),
    };
    const slots = Object.keys(SLOT_ZH).filter((k) => checked.has(k));
    if (food) {
      out.meal_slots = slots;
      out.price_level = Number(f.price_level.value);
      if (f.operating_evidence.value.trim()) out.operating_evidence = f.operating_evidence.value.trim();
    } else out.best_time = slots;
    if (f.hours.value.trim()) out.hours = f.hours.value.trim();
    const lat = f.lat.value.trim();
    const lng = f.lng.value.trim();
    if (lat || lng) {
      out.lat = lat === "" ? null : Number(lat);
      out.lng = lng === "" ? null : Number(lng);
    }
    return out;
  }

  const buttons = [];
  // 送出前先檢查時段：沒勾任何一項時直接提示並移到勾選區，不送到後端
  function slotsMissing() {
    if (checked.size) return false;
    const food = !SPOT_CATS.includes(f.category.value);
    msg.replaceChildren(el("p", { class: "msg err", text: `請在「${food ? "適合的餐期" : "最推薦的造訪時段"}」至少勾選 1 項` }));
    slotsBox.scrollIntoView({ block: "center" });
    Object.values(slotInputs)[0]?.focus({ preventScroll: true });
    return true;
  }
  async function act(label, fn) {
    buttons.forEach((b) => (b.disabled = true));
    msg.replaceChildren();
    try {
      const r = await fn();
      toast(r?.message || label + "完成");
      state.open.delete(s.id);
      await loadList();
    } catch (e) {
      msg.replaceChildren(el("p", { class: "msg err", text: e.message }));
      buttons.forEach((b) => (b.disabled = false));
    }
  }
  const note = () => f.review_note.value.trim();
  const actions = el("div", { class: "actions" });
  if (s.status === "pending") {
    buttons.push(
      el("button", { type: "button", class: "primary", text: "核准並上架", onclick: () => slotsMissing() || act("核准", async () => {
        const r = await api("POST", `/api/admin/submissions/${encodeURIComponent(s.id)}/approve`, { review_note: note(), publish: collect() });
        return { message: r.message || (r.auto_publish === "dispatched" ? "已核准並觸發自動上架，約 5 到 10 分鐘出現在地圖上" : "已核准") };
      }) }),
      el("button", { type: "button", class: "danger", text: "退回", onclick: () => {
        if (!note()) {
          msg.replaceChildren(el("p", { class: "msg err", text: "退回時必須填寫原因（審核備註）" }));
          return;
        }
        act("退回", () => api("POST", `/api/admin/submissions/${encodeURIComponent(s.id)}/reject`, { review_note: note() }));
      } }));
  } else {
    buttons.push(el("button", { type: "button", class: "primary", text: s.status === "failed" ? "儲存並重試上架" : "儲存並上架", onclick: () => slotsMissing() || act("上架", async () => {
      const r = await api("POST", `/api/admin/submissions/${encodeURIComponent(s.id)}/retry`, { publish: collect() });
      return { message: r.message || "已觸發自動上架，約 5 到 10 分鐘出現在地圖上" };
    }) }));
  }
  actions.append(...buttons);
  form.append(actions);
  form.addEventListener("submit", (ev) => ev.preventDefault());
  return form;
}

// ── 公開行程申請 ──
function tripCard(t) {
  const note = el("textarea", { rows: "2", "aria-label": "審核備註" });
  const msg = el("div", { "aria-live": "polite" });
  const detail = el("div", {}, kv([
    ["行程名稱", t.title], ["擁有者", t.owner_name], ["站點數", String(t.stops.length)], ["景點編號", t.stops.map((x) => x.poi).join("、")], ["更新時間", fmt(t.updated_at)], ["審核備註", t.review_note],
  ]), el("p", {}, el("a", { href: `../?trip=${encodeURIComponent(t.share_token)}`, target: "_blank", rel: "noopener", text: "用分享連結預覽行程" })));
  const buttons = [];
  async function act(verb, required) {
    const n = note.value.trim();
    if (required && !n) {
      msg.replaceChildren(el("p", { class: "msg err", text: "退回時必須填寫原因" }));
      return;
    }
    buttons.forEach((b) => (b.disabled = true));
    try {
      await api("POST", `/api/admin/trips/${encodeURIComponent(t.id)}/${verb}`, { review_note: n });
      toast(verb === "approve" ? "已核准，行程已列入公開清單" : "已退回");
      await loadList();
    } catch (e) {
      msg.replaceChildren(el("p", { class: "msg err", text: e.message }));
      buttons.forEach((b) => (b.disabled = false));
    }
  }
  const card = el("article", { class: "card" }, el("h3", { text: t.title }), el("div", { class: "row" }, el("span", { class: "badge", text: VIS_ZH[t.visibility] || t.visibility }), el("span", { text: `擁有者：${t.owner_name}` })), detail);
  if (t.visibility === "pending") {
    buttons.push(el("button", { type: "button", class: "primary", text: "核准公開", onclick: () => act("approve", false) }), el("button", { type: "button", class: "danger", text: "退回", onclick: () => act("reject", true) }));
    card.append(el("label", { class: "f" }, el("span", { text: "審核備註（退回必填）" }), note), msg, el("div", { class: "actions" }, buttons));
  }
  return card;
}

// ── 串門子 ──
// 設計見 doc/design-chuanmenzi-20261116.md；後端見 worker/src/visit.js。名冊與名片的文字都不可信：只用 textContent，顏色只收 #rrggbb，網址只收 https。
const HEX = /^#[0-9a-f]{6}$/i;
const bi = (o) => (o && typeof o.zh === "string" ? (o.en ? `${o.zh}（${o.en}）` : o.zh) : "");
let dirBox;
let joinedBox;

function siteInfo(card) {
  const name = el("h3", { text: bi(card.name) || "（未命名）" });
  const sw = typeof card.color === "string" && HEX.test(card.color) ? el("span", { class: "swatch", role: "img", "aria-label": `主題色 ${card.color}` }) : null;
  if (sw) sw.style.backgroundColor = card.color;
  const city = bi(card.city);
  const meta = el("div", { class: "row" },
    city ? el("span", { text: `城市：${city}` }) : null,
    sw ? el("span", { class: "sw-wrap" }, sw, el("span", { text: card.color })) : null,
    Number.isInteger(card.poi_count) ? el("span", { text: `${card.poi_count} 個景點` }) : null);
  return [name, meta, el("div", { class: "row" }, safeLink(card.site_url))];
}

// 逐站動作：加入、移除（封鎖已移到名冊後台）；執行中停用同頁的動作按鈕，完成後重新整理
async function visitAct(path, body, doneText) {
  const group = [...document.querySelectorAll("#root .visit-act")];
  group.forEach((b) => (b.disabled = true));
  try {
    await api("POST", path, body);
    toast(doneText);
    await loadVisit();
  } catch (e) {
    toast(e.message);
    group.forEach((b) => (b.disabled = false));
  }
}

function leaveBtn(card) {
  return el("button", { type: "button", class: "danger visit-act", text: "移除", onclick: () => visitAct("/api/admin/visit/leave", { site_url: card.site_url }, "已移除") });
}

function dirCard(card) {
  const acts = el("div", { class: "actions" });
  if (card.joined) acts.append(el("span", { class: "badge ok", text: "已加入" }), leaveBtn(card));
  else acts.append(el("button", { type: "button", class: "primary visit-act", text: "加入", onclick: () => visitAct("/api/admin/visit/join", { site_url: card.site_url }, "已加入") }));
  return el("article", { class: "card" }, siteInfo(card), acts);
}

async function loadDirectory(page) {
  visit.page = page;
  dirBox.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
  try {
    const r = await api("GET", `/api/admin/visit/directory?page=${page}`);
    const pages = Math.max(1, r.total_pages || 1);
    const nav = el("div", { class: "actions pager" },
      el("button", { type: "button", text: "上一頁", disabled: page <= 1, onclick: () => loadDirectory(page - 1) }),
      el("span", { class: "muted", text: `第 ${page} 頁，共 ${pages} 頁（${r.total} 個站）` }),
      el("button", { type: "button", text: "下一頁", disabled: page >= pages, onclick: () => loadDirectory(page + 1) }));
    dirBox.replaceChildren(
      ...(r.sites.length ? r.sites.map(dirCard) : [el("p", { class: "muted", text: "目前沒有其他可以加入的站。" })]),
      nav);
  } catch (e) {
    dirBox.replaceChildren(el("p", { class: "msg err", text: e.message }), el("button", { type: "button", text: "重試", onclick: () => loadDirectory(page) }));
  }
}

async function setVisit(enabled) {
  visit.busy = true;
  renderVisit();
  try {
    const r = await api("POST", "/api/admin/visit/settings", { enabled });
    visit.register = r.register || null;
    toast(enabled ? (r.register?.ok ? "已打開串門子，並登記到名冊" : "已打開串門子，但名冊登記失敗") : "已關閉串門子");
  } catch (e) {
    toast(e.message);
  }
  visit.busy = false;
  await loadVisit();
}

function renderVisit() {
  if (!visitBox) return;
  if (visit.enabled === null) return visitBox.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
  const on = visit.enabled;
  const sw = el("button", { type: "button", class: "switch", role: "switch", "aria-checked": String(on), disabled: visit.busy, text: on ? "已打開，按此關閉" : "已關閉，按此打開", onclick: () => setVisit(!on) });
  const head = el("section", { class: "card" },
    el("h3", { text: "串門子" }),
    el("p", { class: "muted", text: "打開後，本站會出現在其他站的列表，你也能看到其他打開的站，並逐站決定要不要加進自己的地圖。" }),
    el("div", { class: "actions" }, sw));
  if (on && visit.register) {
    head.append(visit.register.ok
      ? el("p", { class: "msg", text: "名冊登記成功。" })
      : el("div", {}, el("p", { class: "msg err", text: `名冊登記失敗：${visit.register.reason || "原因不明"}` }), el("div", { class: "actions" }, el("button", { type: "button", disabled: visit.busy, text: "重試登記", onclick: () => setVisit(true) }))));
  }
  if (!on) {
    return visitBox.replaceChildren(head, el("section", {}, el("h2", { text: "可以串門子的站" }), el("p", { class: "muted", text: "打開後才會出現在別人的列表，也才看得到別人。" })));
  }
  joinedBox = el("div", {});
  dirBox = el("div", {});
  joinedBox.append(...(visit.joined.length
    ? visit.joined.map((c) => el("article", { class: "card" }, siteInfo(c), el("div", { class: "actions" }, leaveBtn(c))))
    : [el("p", { class: "muted", text: "還沒有加入任何站。" })]));
  visitBox.replaceChildren(head,
    el("section", {}, el("h2", { text: "已加入的站" }), joinedBox),
    el("section", {}, el("h2", { text: "可以串門子的站" }), dirBox));
}

async function loadVisit() {
  if (state.tab !== "visit") return;
  try {
    const st = await api("GET", "/api/visit/status", undefined, { publicGet: true });
    visit.enabled = st.enabled === true;
    visit.joined = Array.isArray(st.joined) ? st.joined : [];
  } catch (e) {
    visit.enabled = null;
    return visitBox.replaceChildren(el("p", { class: "msg err", text: e.message }), el("button", { type: "button", text: "重試", onclick: loadVisit }));
  }
  if (!visit.enabled) visit.register = null;
  renderVisit();
  if (visit.enabled) await loadDirectory(visit.page);
}

boot();
