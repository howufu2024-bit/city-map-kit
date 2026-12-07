// 天氣資料來源（docs/STAGE4-SPEC.md 第四節第 5 條）：統一介面 get() 回傳
// { state: sunny | cloudy | overcast | rain | storm, temp（°C）, pop（降雨機率 %）, source: demo | cwa, desc, updated }。
// DemoSource：預設，狀態由使用者手動切換，溫度與降雨機率取 config 的示範值（非實測）。
// CwaSource：讀取 Worker 的 /api/weather?district=…（worker/src/weather.js 已轉成同一格式）。
// createWeatherSource：依 config 選來源，CwaSource 取不到、逾時、格式不符或資料過期時自動退回 DemoSource。
// 本機位址（localhost 等）預設不連線（Worker 的 CORS 只放行正式網域），網址加 ?live=1 才連，並可用 &weatherUrl= 指向本機測試端點（僅本機接受）。
import { WEATHER } from "./config.js";
import { isLocalHost } from "./transit-live-core.js";

const STATES = new Set(WEATHER.states);

export function createDemoSource(initial = "sunny") {
  let state = STATES.has(initial) ? initial : "sunny";
  return {
    kind: "demo",
    async get() {
      const [temp, pop] = WEATHER.demo[state];
      return { state, temp, pop, source: "demo", desc: "", updated: null };
    },
    set(s) {
      if (STATES.has(s)) state = s;
    },
    get state() {
      return state;
    },
  };
}

// Worker 回應的檢查與正規化：缺欄位或狀態不在五種之內時丟例外（由呼叫端退回示範天氣）
export function normalizeWeather(j) {
  if (!j || !STATES.has(j.state)) throw new Error("天氣資料格式不符");
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const o = j.obs && typeof j.obs === "object" ? j.obs : null;
  return {
    state: j.state,
    temp: num(j.temp),
    pop: num(j.pop),
    source: "cwa",
    desc: String(j.desc || ""),
    updated: j.updated || null,
    station: o && o.station ? String(o.station) : "",
    obsTime: o && o.time ? String(o.time) : null,
    nearby: !!(o && o.nearby),
  };
}

// 回應是否仍新鮮：updated 距今不超過 maxAge 秒；沒有 updated 或時間無法解析視為過期
export function isFresh(w, nowMs, maxAge = WEATHER.maxAge) {
  const t = Date.parse(w && w.updated);
  return Number.isFinite(t) && nowMs - t <= maxAge * 1000 && t - nowMs < 300000;
}

// 決定要連的網址；回傳 null 代表不連線（config 關閉，或本機沒加 ?live=1）
export function resolveWeatherUrl(cfg = WEATHER, loc = globalThis.location) {
  if (!cfg.cwa || !cfg.url) return null;
  let url = cfg.url;
  if (loc && isLocalHost(loc.hostname)) {
    const q = new URLSearchParams(loc.search);
    if (q.get("live") !== "1") return null;
    if (q.get("weatherUrl")) url = q.get("weatherUrl");
  }
  return url;
}

// 觀測時間（台北時間 HH:mm）；無法解析回傳空字串
export function obsClock(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(t));
}

export function createCwaSource({ url = WEATHER.url, district = WEATHER.district, fetchImpl = (...a) => fetch(...a), timeout = WEATHER.timeout, now = () => Date.now() } = {}) {
  return {
    kind: "cwa",
    async get() {
      const ac = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ac ? setTimeout(() => ac.abort(), timeout * 1000) : null;
      try {
        const r = await fetchImpl(`${url}?district=${encodeURIComponent(district)}`, { headers: { accept: "application/json" }, signal: ac ? ac.signal : undefined });
        if (!r.ok) throw new Error(`天氣端點回應 ${r.status}`);
        const w = normalizeWeather(await r.json());
        if (!isFresh(w, now())) throw new Error("天氣資料已過期");
        return w;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

// 依 config 選來源；回傳 { demo, get() }，get() 回傳資料並附上 fallback（CwaSource 失敗時為 true）
export function createWeatherSource(loc = globalThis.location) {
  const demo = createDemoSource();
  const url = resolveWeatherUrl(WEATHER, loc);
  const live = url ? createCwaSource({ url }) : null;
  let useLive = !!live;
  return {
    demo,
    get live() {
      return useLive;
    },
    // 使用者在 HUD 手動切換狀態：改用示範天氣
    pick(state) {
      useLive = false;
      demo.set(state);
    },
    async get() {
      if (useLive) {
        try {
          return { ...(await live.get()), fallback: false };
        } catch {
          return { ...(await demo.get()), fallback: true };
        }
      }
      return { ...(await demo.get()), fallback: false };
    },
  };
}
