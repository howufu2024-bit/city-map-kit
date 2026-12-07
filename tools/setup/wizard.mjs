// 選型精靈（第 6 階段計畫 2.3 節，平台規格 7.1）：第一題四選一，之後依型別追問；答案檔與互動共用同一組驗證。
// 本檔只處理問答與驗證，不寫檔、不啟動子行程。
import { reservedConflict } from "./reserved.mjs";
import { parseOrigin } from "../../worker/src/visit-shared.js";

// 第一題的選項順序固定（docs/SETUP.md 與測試都依此順序）
export const TYPES = [
  { type: "visit-static", label: "只要串門子，有靜態網站" },
  { type: "visit-worker", label: "只要串門子，要後台" },
  { type: "islands", label: "島嶼風格" },
  { type: "city", label: "旅遊地圖換城市" },
];
export const FIRST_QUESTION = { text: "你要做哪一種網站？", options: TYPES.map((t) => t.label) };

export const ID_RE = /^[a-z][a-z0-9-]{1,30}$/;
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const KINDS = ["travel-map", "policy", "community", "portfolio", "other"];
export const CITY_MODES = ["merge", "archipelago"];

const isStr = (v) => typeof v === "string" && v.trim() !== "";
const httpsOrEmpty = (v) => v === "" || (typeof v === "string" && v.startsWith("https://"));

// 回傳錯誤字串陣列，空陣列代表通過。reserved 為 loadReserved 的結果（可省略）
export function validateAnswers(a, reserved = []) {
  const errs = [];
  const bad = (key, why) => errs.push(`答案：${key}：${why}`);
  if (!a || typeof a !== "object" || Array.isArray(a)) return ["答案：根：必須是物件"];
  const t = TYPES.find((x) => x.type === a.type);
  if (!t) bad("type", `必須是 ${TYPES.map((x) => x.type).join("、")} 之一`);
  const s = a.site;
  if (!s || typeof s !== "object" || Array.isArray(s)) {
    bad("site", "必須是物件");
    return errs;
  }
  const needId = a.type === "islands" || a.type === "city";
  if (s.id === undefined || s.id === "") {
    if (needId) bad("site.id", "必填");
  } else if (typeof s.id !== "string" || !ID_RE.test(s.id)) bad("site.id", "必須符合 ^[a-z][a-z0-9-]{1,30}$");
  else {
    const c = reservedConflict(s.id, reserved);
    if (c) bad("site.id", c);
  }
  if (!isStr(s.name?.zh)) bad("site.name.zh", "必須是非空字串");
  if (a.type === "city" || a.type === "islands") if (!isStr(s.name?.en)) bad("site.name.en", "必須是非空字串");
  if (s.name?.en !== undefined && typeof s.name.en !== "string") bad("site.name.en", "必須是字串");
  if (s.url === undefined) bad("site.url", "必填（可為空字串）");
  else if (!httpsOrEmpty(s.url)) bad("site.url", "必須是空字串或 https:// 開頭的網址");
  if (a.type === "visit-static" || a.type === "visit-worker") {
    if (!s.url) bad("site.url", "串門子站必須填 https:// 網址（名冊只接受 https 網域）");
    else if (httpsOrEmpty(s.url)) {
      // 與名冊、kits/static/check.mjs 同一份規則（parseOrigin）：寫檔前先擋掉 .invalid、localhost、內網、帶路徑或埠號的網址，避免寫出半成品
      try {
        parseOrigin(s.url, "網址");
      } catch (e) {
        bad("site.url", e.message);
      }
    }
  }
  if (s.api !== undefined && !httpsOrEmpty(s.api)) bad("site.api", "必須是空字串或 https:// 開頭的網址");
  if (s.color !== undefined && !(typeof s.color === "string" && COLOR_RE.test(s.color))) bad("site.color", "必須是 #rrggbb");
  if (a.type === "visit-static" && s.kind !== undefined && !KINDS.includes(s.kind)) bad("site.kind", `必須是 ${KINDS.join("、")} 之一`);
  if (a.type === "islands" && a.shape !== undefined && a.shape !== "hex" && a.shape !== "free") bad("shape", "必須是 hex 或 free");
  if (a.type === "city") {
    const c = a.city;
    if (!c || typeof c !== "object" || Array.isArray(c)) bad("city", "必須是物件");
    else {
      if (!isStr(c.osm_area)) bad("city.osm_area", "必填：OSM 行政區名稱");
      for (const k of ["city_level", "district_level"]) if (!(Number.isInteger(c[k]) && c[k] >= 2 && c[k] <= 11)) bad(`city.${k}`, "必須是 2 至 11 的整數（OSM admin_level）");
      if (!CITY_MODES.includes(c.mode)) bad("city.mode", `必須是 ${CITY_MODES.join("、")} 之一`);
      if (c.mode === "archipelago" && !isStr(c.anchor)) bad("city.anchor", "archipelago 模式必填：錨點鄉");
      if (!isStr(c.address_prefix)) bad("city.address_prefix", "必填：地址前綴");
    }
  }
  if (a.out !== undefined && !isStr(a.out)) bad("out", "必須是非空字串");
  return errs;
}

// 互動問答。ask(題目文字) 回傳 Promise<string>；測試以腳本化的 ask 驅動。
export async function askAnswers(ask, reserved = []) {
  const choose = async (q, options) => {
    for (;;) {
      const lines = options.map((o, i) => `  ${i + 1}. ${o}`).join("\n");
      const r = (await ask(`${q}\n${lines}\n請輸入編號：`)).trim();
      const n = Number(r);
      if (Number.isInteger(n) && n >= 1 && n <= options.length) return n - 1;
      process.stdout.write("輸入無效，請輸入選項編號。\n");
    }
  };
  const text = async (q, def = "") => {
    const r = (await ask(def ? `${q}（預設 ${def}）：` : `${q}：`)).trim();
    return r || def;
  };
  const t = TYPES[await choose(FIRST_QUESTION.text, FIRST_QUESTION.options)];
  const a = { type: t.type, site: { name: {} } };
  if (t.type === "visit-static" || t.type === "visit-worker") {
    a.site.name.zh = await text("站名（中文）");
    a.site.name.en = await text("站名（英文，可空白）");
    a.site.url = await text("網站網址（https://網域）");
    if (t.type === "visit-static") {
      a.site.kind = KINDS[await choose("站型", KINDS)];
      a.site.color = await text("代表色（#rrggbb）", "#ff8fab");
      a.site.city = { zh: await text("所在城市（中文，可空白）"), en: await text("所在城市（英文，可空白）") };
    }
  } else {
    a.site.id = await text("站台代號（小寫英文、數字、連字號）");
    a.site.name.zh = await text("站名（中文）");
    a.site.name.en = await text("站名（英文）");
    a.site.url = await text("站台網址（https:// 開頭，可空白）");
    a.site.color = await text("品牌色（#rrggbb）", "#4fb3d9");
    if (t.type === "islands") a.shape = ["hex", "free"][await choose("島形", ["hex（蜂巢格）", "free（自由座標）"])];
    else {
      a.site.api = await text("API 網址（https:// 開頭，沒有後端留空白）");
      const mode = CITY_MODES[await choose("分島模式", ["merge（合併成一塊）", "archipelago（各島分開）"])];
      a.city = {
        osm_area: await text("OSM 行政區名稱"),
        city_level: Number(await text("城市層級 admin_level", "4")),
        district_level: Number(await text("鄉鎮層級 admin_level", "8")),
        mode,
        address_prefix: await text("地址前綴"),
      };
      if (mode === "archipelago") a.city.anchor = await text("錨點鄉（主島所在的鄉）");
    }
  }
  const errs = validateAnswers(a, reserved);
  return { answers: a, errors: errs };
}
