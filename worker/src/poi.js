// 景點清單：投稿分類常數，以及「地圖上既有景點 id」的取得（收藏與行程只接受既有景點）。
import { HttpError } from "./util.js";
import { cached } from "./cache.js";

// 投稿可選的分類：與 web/js/config.js 的 CATEGORY_ZH 鍵一致（24 類，2026-10-28 抄錄；該檔新增分類時要同步）
export const CATEGORIES = [
  "landmark", "museum", "art", "park", "temple", "historic", "beach", "viewpoint", "market", "nightmarket", "shopping", "nature",
  "breakfast", "snack", "noodle", "rice", "seafood", "hotpot", "dessert", "ice", "cafe", "drink", "bakery", "restaurant",
];

export const POI_TTL = 3600;
export const POI_PATH = "/data/poi/poi-scene.json";

// 從主站 env.SITE_ORIGIN 抓 /data/poi/poi-scene.json（建置時會部署到 dist/data/poi/），取 pois[].id，KV 快取 1 小時。回傳 Set
export async function getPoiIds(env, d) {
  if (!env.SITE_ORIGIN) throw new HttpError(503, "景點清單尚未設定");
  try {
    const { data } = await cached(env.CACHE, "poi-ids", POI_TTL, async () => {
      const res = await d.fetchImpl(env.SITE_ORIGIN.replace(/\/+$/, "") + POI_PATH);
      if (!res.ok) throw new Error(`景點資料回應 ${res.status}`);
      const json = await res.json();
      const ids = (json.pois || []).map((p) => p && p.id).filter((id) => typeof id === "string");
      if (!ids.length) throw new Error("景點資料是空的");
      return ids;
    }, { now: d.now });
    return new Set(data);
  } catch {
    throw new HttpError(503, "暫時無法驗證景點，請稍後再試");
  }
}
