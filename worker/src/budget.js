// TDX 資料 API 的呼叫額度保護（LiveBoard、LivePosition 共用同一組計數；取 token 的端點不算）。
// 背景：TDX 免費（基礎）會員每月約 4,500 次基礎服務呼叫（3 點 × 1,500 次；每分鐘 5 次），用到 105% 時當月所有 TDX 服務停用，用到 80% 會寄提醒信。
// 做法：每次「真的要呼叫上游」之前先檢查並累加計數；超過上限就不呼叫，由呼叫端回傳舊快取（標示 stale、budget: "exceeded"）或 503。KV 快取命中不計數。
// 計數存在 KV，鍵依台北時間的日與月：tdx-usage:d:2026-11-03、tdx-usage:m:2026-11。
// 計數允許少量漏算，誤差來源有三（上限已為 4,500 次與 105% 門檻留出餘裕，不另做鎖）：
//   1. KV 是最終一致，讀改寫並非原子操作，同一瞬間的多個請求可能讀到同一個舊值、各自加 1 後寫回，結果只加了 1。
//   2. 快取沒有 single-flight：同一系統快取過期的瞬間，同時到達的多個請求都會判定未命中，各自呼叫上游並各算一次（或同時漏算，見第 1 點）。
//   3. KV 同一個 key 每秒最多寫入 1 次（https://developers.cloudflare.com/kv/platform/limits/），超過時 put 會丟錯（假設：回 429）。
//      有兩個捷運系統的站，前端會同時請求兩個系統，兩次 reserveCall 相隔僅數百毫秒，第二次寫日鍵、月鍵就可能被拒。
//      所以寫入失敗時照樣放行上游呼叫（reserveCall 回 ok: true），該次計數漏算；寧可少算也不能讓使用者拿不到即時資料。

// 每日上限：4,200 ÷ 30 天 = 140 次（每 30 秒最多 1 次的連續呼叫只能撐約 70 分鐘，所以用量主要靠前端按需讀取）
export const TDX_DAILY_MAX = 140;
// 每月上限：4,500 次的 93%，低於 105% 停用門檻與 80% 提醒信之後的緩衝
export const TDX_MONTHLY_MAX = 4200;

const DAY_TTL = 3 * 86400; // 涵蓋當日加時區與延遲誤差
const MONTH_TTL = 35 * 86400; // 涵蓋整個月

export const usageKeys = (nowMs) => {
  const tp = new Date(nowMs + 8 * 3600 * 1000).toISOString(); // 台北時間（UTC+8，無日光節約）
  return { day: `tdx-usage:d:${tp.slice(0, 10)}`, month: `tdx-usage:m:${tp.slice(0, 7)}` };
};

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

// 目前用量（不累加）；沒有 KV 綁定時回 0
export async function readUsage(env, nowMs) {
  const k = usageKeys(nowMs);
  const kv = env.CACHE;
  const [d, m] = kv ? await Promise.all([kv.get(k.day), kv.get(k.month)]) : [0, 0];
  return { day: num(d), month: num(m), dayMax: TDX_DAILY_MAX, monthMax: TDX_MONTHLY_MAX };
}

// 呼叫上游前使用：未超過上限就累加並回傳 { ok: true, usage }（累加後的值）；超過回傳 { ok: false, usage, scope: "day" | "month" }，不累加
export async function reserveCall(env, nowMs) {
  const usage = await readUsage(env, nowMs);
  if (!env.CACHE) return { ok: true, usage }; // 沒有 KV 無從計數（本機開發），不擋
  if (usage.day >= TDX_DAILY_MAX) return { ok: false, usage, scope: "day" };
  if (usage.month >= TDX_MONTHLY_MAX) return { ok: false, usage, scope: "month" };
  const next = { ...usage, day: usage.day + 1, month: usage.month + 1 };
  const kv = env.CACHE;
  if (kv) {
    const k = usageKeys(nowMs);
    // 寫入失敗（同鍵每秒 1 次的限制、KV 暫時故障）不擋上游呼叫：兩個 put 各自 try/catch，失敗的那次計數漏算，見檔頭第 3 點
    const safePut = async (key, value, ttl) => {
      try {
        await kv.put(key, value, { expirationTtl: ttl });
      } catch {}
    };
    await Promise.all([safePut(k.day, String(next.day), DAY_TTL), safePut(k.month, String(next.month), MONTH_TTL)]);
  }
  return { ok: true, usage: next };
}

export const budgetMessage = (scope) => (scope === "month" ? "本月即時資料額度已用完" : "今日即時資料額度已用完");

// 包裝上游載入函式：額度內才執行 loader；超過上限丟 HttpError(503)，cached() 會在有舊快取時改回 stale。
// ctx：{ usage, exceeded } 由呼叫端建立，用來把用量與是否因額度攔截帶回回應
export function withBudget(env, nowFn, ctx, HttpError, loader) {
  return async () => {
    const r = await reserveCall(env, nowFn());
    ctx.usage = r.usage;
    if (!r.ok) {
      ctx.exceeded = true;
      throw new HttpError(503, budgetMessage(r.scope));
    }
    return loader();
  };
}
