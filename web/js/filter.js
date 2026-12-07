// 篩選與用餐時段的純函式（不碰 DOM 與 Three.js）：側欄清單、地圖淡化、亮燈、今天吃什麼共用同一套判斷。
// 規則：同一組 chips 之間是「或」，不同組之間是「且」；類別組合併美食與景點類別。
import { MEAL } from "./config.js";
import { keepWhenOpenNow } from "./hours-core.js";

// 分鐘（0 至 1439）落在哪個用餐時段；02:00 至 05:00 不屬於任何時段，回傳 null
export function slotAt(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  for (const s of MEAL.slots) {
    if (s.start < s.end ? m >= s.start && m < s.end : m >= s.start || m < s.end) return s.id;
  }
  return null;
}

// 景點的時段：美食看 meal_slots，景點看 best_time
export const slotsOf = (d) => (d ? (d.kind === "food" ? d.meal_slots : d.best_time) || [] : []);

const norm = (s) => String(s ?? "").normalize("NFKC").toLowerCase();

// 搜尋範圍：名稱、英文名、地址、tags、summary、英文 summary
// extra：額外別名（例如行程站名，見 itinerary-core.js stopAliases）
export function haystack(d, extra = "") {
  return norm([d.name, d.name_en || "", d.address || "", (d.tags || []).join(" "), d.summary || "", d.summary_en || "", extra].join("\n"));
}

export function emptyFilter() {
  return { q: "", kinds: new Set(), cats: new Set(), prices: new Set(), indoor: false, slots: new Set(), favs: false, openNow: false };
}

export function isActive(f) {
  return !!(f.q.trim() || f.kinds.size || f.cats.size || f.prices.size || f.indoor || f.slots.size || f.favs || f.openNow);
}

// d：seed.json 的完整資料；hay：預先算好的 haystack；favs：收藏 id 的 Set；open：hours-core.js openStatus 的結果（只在 f.openNow 時使用）
export function matches(d, f, favs, hay, open) {
  if (!d) return false;
  const q = norm(f.q).trim();
  if (q) {
    const h = hay ?? haystack(d);
    for (const t of q.split(/\s+/)) if (!h.includes(t)) return false;
  }
  if (f.kinds.size && !f.kinds.has(d.kind)) return false;
  if (f.cats.size && !f.cats.has(d.category)) return false;
  if (f.prices.size && !f.prices.has(d.price_level)) return false;
  if (f.indoor && d.indoor !== true) return false;
  if (f.slots.size && !slotsOf(d).some((s) => f.slots.has(s))) return false;
  if (f.favs && !favs.has(d.id)) return false;
  // 「現在營業中」：只排除確定休息中的；營業時間未確認的保留（不能把資料不足當成休息）
  if (f.openNow && !keepWhenOpenNow(open)) return false;
  return true;
}
