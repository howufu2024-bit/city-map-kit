// KV 快取（Cloudflare Workers KV）。KV 的 expirationTtl 最小 60 秒，所以新鮮度另外記在值裡：
// 存 { at（毫秒）, data }，讀取時 now - at < ttl 才算命中；過期的值保留 staleTtl 秒，上游失敗時可回傳舊資料。
export const KV_MIN_TTL = 60;

// kv：KV namespace（get(key, "json")、put(key, value, { expirationTtl })）；沒有綁定 KV 時直接呼叫 loader
export async function cached(kv, key, ttlSec, loader, { now = () => Date.now(), staleSec = 3600 } = {}) {
  let old = null;
  if (kv) {
    old = await kv.get(key, "json");
    if (old && now() - old.at < ttlSec * 1000) return { data: old.data, cache: "hit", age: Math.round((now() - old.at) / 1000) };
  }
  try {
    const data = await loader();
    if (kv) {
      // 寫入失敗（KV 同一個 key 每秒最多寫入 1 次，同系統快取過期瞬間的並行請求會撞到）不丟掉剛取得的資料：照常回傳，只是這次沒存進快取
      try {
        await kv.put(key, JSON.stringify({ at: now(), data }), { expirationTtl: Math.max(KV_MIN_TTL, ttlSec + staleSec) });
      } catch {}
    }
    return { data, cache: kv ? "miss" : "none", age: 0 };
  } catch (err) {
    // 上游失敗：有過期的舊資料就回傳並標示 stale
    if (old) return { data: old.data, cache: "stale", age: Math.round((now() - old.at) / 1000), error: String(err.message || err) };
    throw err;
  }
}
