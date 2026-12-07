// 列車資料來源的統一介面：getTrains(clock) 回傳在線列車、getArrivals(ref, clock, real) 回傳該站各方向的下一班、isLive(ref, real) 回傳該站此刻是否採用即時資料。
// clock = {sec: 當地 00:00 起的秒數, dow: 星期（0 = 週日）}；real = 目前是不是「台北現在」模式（模擬時刻時即時資料不適用，一律用班表）。
//   ScheduleSource：依官方班表推算（transit-core.js）。
//   LiveSource：讀取 TRAINS.liveUrl（Worker 代理 TDX 的本城捷運與輕軌到離站看板，解析見 transit-live-core.js）。
//     TDX 沒有列車位置，所以列車位置（getTrains）一律沿用班表推算；只有車站資訊的「下一班」用看板的分鐘數。
//     不嘗試用看板分鐘數去修正列車位置：看板每站只有前後兩班預估、沒有車號，無法把預估對回班表上的哪一班，硬套會讓列車跳位或與站內數字互相矛盾。
//     取不到、逾時、CORS 錯誤、格式不符、資料超過 2 分鐘沒更新或營運時段外的佔位值，該站自動退回班表，不拋錯、不寫主控台。
//     按需讀取（2026-11-03，F40）：TDX 免費會員每月只有約 4,500 次呼叫，所以不在網站載入時輪詢。
//       只有車站泡泡開著時才讀，而且只讀該站所屬系統（watch([<系統代碼>])，請求 liveUrl?system=…）；泡泡關掉（watch([])）就停。
//       泡泡開著時每 refresh 秒重讀；距上次請求同系統不到重試間隔 nextDelay（正常 refresh 秒、失敗退避中為加倍後的間隔）不重讀；分頁在背景時暫停、回到前景補讀（同樣看 nextDelay，退避中頻繁切回前景不會每次都請求）。
//       泡泡內容由呼叫端定時重算（main.js 每秒），資料回來後下一次重算自然換成即時，這裡不需通知。
import { SITE } from "./site.js";
import { trainsAt, arrivalsAt, taipeiClock } from "./transit-core.js";
import { parseLive, liveArrivals, liveUsable, systemInService, isLocalHost, SYSTEM_OF, LOOP_LINE } from "./transit-live-core.js";

export class ScheduleSource {
  constructor(timetable) {
    this.tt = timetable;
    this.kind = "schedule";
  }
  getTrains(clock) {
    return trainsAt(this.tt, clock);
  }
  getArrivals(ref, clock) {
    return arrivalsAt(this.tt, ref, clock);
  }
  isLive() {
    return false;
  }
  // 與 LiveSource 同介面：班表不需要讀任何東西
  watch() {}
  systemsOf() {
    return [];
  }
}

export class LiveSource {
  constructor({ url, refresh, fallback, fetchImpl, now, timeoutMs = 8000, timers, doc }) {
    this.url = url;
    this.refresh = refresh;
    this.fallback = fallback;
    this.fetchImpl = fetchImpl;
    this.now = now ?? (() => Date.now());
    this.timeoutMs = timeoutMs;
    this.setT = timers?.set ?? ((f, ms) => setTimeout(f, ms));
    this.clearT = timers?.clear ?? ((h) => clearTimeout(h));
    this.doc = doc ?? (typeof document !== "undefined" ? document : null);
    this.parsedBy = {}; // 系統代號 -> parseLive 的結果（各系統各自的收到時間，年齡分開算）
    this.kind = "live";
    this.watched = new Set(); // 目前要讀的系統（泡泡開著的那一站所屬系統；哈瑪星同站有輕軌與橘線，所以可能兩個）
    this.timer = {}; // 系統 -> 待執行的請求計時器；每個系統任何時刻最多一個
    this.fails = {}; // 系統 -> 連續失敗次數
    this.inflight = {}; // 系統 -> 進行中的請求；同一系統同一時間最多一個
    this.lastStart = {}; // 系統 -> 上次請求開始時間
    this.stopped = false;
    this.listening = false;
    this.onVisible = () => {
      // 回到前景：距上次請求已超過該系統的重試間隔（正常為一個週期、失敗退避中為加倍後的間隔，與 watch 同一個 nextDelay）就立刻補一次（取代等待中的計時器），否則維持原排程
      if (this.stopped || this.doc?.hidden) return;
      for (const sys of this.watched) if (this.now() - (this.lastStart[sys] ?? -Infinity) >= this.nextDelay(sys)) this.schedule(sys, 0);
    };
  }
  // 站號對應的系統：站號以環狀系統的 ref_prefix 開頭者屬該系統（基準城市為 C 開頭的輕軌），其餘屬一般系統（見 transit-live-core.js 的 SYSTEM_OF）
  systemsOf(refs) {
    return [...new Set(refs.map(SYSTEM_OF))];
  }
  // 讀一次指定系統（系統代碼，見 CITY.transit.systems），請求 url?system=…。永遠不拋錯：任何失敗都只是清掉（或讓它自然過期）即時資料，並拉長下次重試間隔。進行中時直接回傳同一個請求
  load(sys) {
    if (this.inflight[sys]) return this.inflight[sys];
    this.lastStart[sys] = this.now();
    this.inflight[sys] = this.doLoad(sys).finally(() => {
      this.inflight[sys] = null;
    });
    return this.inflight[sys];
  }
  reqUrl(sys) {
    return `${this.url}${this.url.includes("?") ? "&" : "?"}system=${encodeURIComponent(sys)}`;
  }
  async doLoad(sys) {
    const doFetch = this.fetchImpl ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    if (!doFetch) return false;
    let timer = 0;
    try {
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      if (ctl) timer = setTimeout(() => ctl.abort(), this.timeoutMs);
      const res = await doFetch(this.reqUrl(sys), { cache: "no-store", ...(ctl ? { signal: ctl.signal } : {}) });
      // 503（額度用完、金鑰未設定）與其他非 2xx 都走失敗退避，該站退回班表
      if (!res.ok) throw new Error(String(res.status));
      const json = await res.json();
      const parsed = parseLive(json, this.now(), { loopRing: this.fallback?.tt?.lines?.[LOOP_LINE]?.dirs?.find((d) => d.id === "cw")?.order });
      this.parsedBy[sys] = parsed;
      // Worker 因每日或每月額度用完而回傳舊快取（budget: "exceeded"）：資料照常交給年齡判斷，但視同失敗，拉長下次重試間隔
      const exceeded = json?.budget === "exceeded";
      this.fails[sys] = parsed && !exceeded ? 0 : (this.fails[sys] ?? 0) + 1;
      // 回傳是否取得可用的即時資料（營運時段外的佔位值解析得出來，但不算可用）
      return !!parsed && !exceeded && Object.values(parsed.systems).some((x) => x.ok);
    } catch {
      this.fails[sys] = (this.fails[sys] ?? 0) + 1;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  // 重試間隔：正常為 refresh 秒；連續失敗時每次加倍，最長 refresh 的 10 倍（5 分鐘），避免服務停擺或額度用完時一直打請求、一直產生瀏覽器的網路錯誤紀錄
  nextDelay(sys) {
    return this.refresh * 1000 * Math.min(10, 2 ** Math.min(this.fails[sys] ?? 0, 4));
  }
  // 唯一的排程入口：先清掉該系統舊計時器再設新的，所以成功、失敗、回到前景等任何路徑都不會疊出第二個計時器
  schedule(sys, ms) {
    if (this.stopped || !this.watched.has(sys)) return;
    if (this.timer[sys] != null) this.clearT(this.timer[sys]);
    this.timer[sys] = this.setT(() => this.tick(sys), ms);
  }
  async tick(sys) {
    this.timer[sys] = null;
    if (this.stopped || !this.watched.has(sys)) return;
    // 分頁在背景時不打請求（onVisible 在回到前景時補）
    if (!this.doc?.hidden) await this.load(sys);
    // 讀取期間若被取消關注或已由 watch 重新排程（timer 已有值），這裡不再排
    if (this.watched.has(sys) && this.timer[sys] == null) this.schedule(sys, this.nextDelay(sys));
  }
  // 設定現在要讀哪些系統（泡泡開啟時傳該站所屬系統，關閉傳 []）。新加入的系統：距上次請求不到一個週期（失敗時為退避間隔）就等到期滿再讀，否則立刻讀；移出的系統：取消計時器，不再請求
  watch(systems) {
    if (this.stopped) return;
    const next = new Set(systems);
    for (const sys of [...this.watched]) {
      if (next.has(sys)) continue;
      this.watched.delete(sys);
      if (this.timer[sys] != null) this.clearT(this.timer[sys]);
      this.timer[sys] = null;
    }
    if (next.size === 0) this.unlisten();
    for (const sys of next) {
      if (this.watched.has(sys)) continue;
      this.watched.add(sys);
      if (!this.listening) {
        this.listening = true;
        this.doc?.addEventListener?.("visibilitychange", this.onVisible);
      }
      const wait = (this.lastStart[sys] ?? -Infinity) + this.nextDelay(sys) - this.now();
      this.schedule(sys, Math.max(0, Math.min(wait, this.nextDelay(sys))));
    }
  }
  unlisten() {
    if (!this.listening) return;
    this.listening = false;
    this.doc?.removeEventListener?.("visibilitychange", this.onVisible);
  }
  stop() {
    this.stopped = true;
    for (const sys of Object.keys(this.timer)) if (this.timer[sys] != null) this.clearT(this.timer[sys]);
    this.timer = {};
    this.watched.clear();
    this.unlisten();
  }
  // 此刻該系統在班表營運時段內（沒有班表時視為在營運時段）
  inService(sys) {
    const tt = this.fallback?.tt;
    if (!tt) return true;
    return systemInService(tt, sys, taipeiClock(new Date(this.now())), trainsAt, arrivalsAt);
  }
  getTrains(clock) {
    return this.fallback.getTrains(clock);
  }
  isLive(ref, real = true) {
    return real && liveUsable(this.parsedBy[SYSTEM_OF(ref)], ref, this.now(), (s) => this.inService(s));
  }
  getArrivals(ref, clock, real = true) {
    const list = real ? liveArrivals(this.parsedBy[SYSTEM_OF(ref)], ref, this.now(), clock.sec, (s) => this.inService(s)) : null;
    return list ?? this.fallback.getArrivals(ref, clock);
  }
}

// 本機位址（localhost 等）預設不連線：Worker 的 CORS 只放行正式網域，連了只會在主控台留下 CORS 錯誤。
// 本機驗證即時畫面時加 ?live=1，並可用 &liveUrl= 指向本機的測試端點（只有本機位址接受這個覆寫，正式網域不接受，避免被連結帶去假資料）。
// 建立時不發出任何請求：讀取由車站泡泡開關觸發（watch）。
export function createTransitSource(timetable, cfg, loc = globalThis.location) {
  const schedule = new ScheduleSource(timetable);
  // SITE.api 為空字串的城市沒有後端：不請求即時看板，一律用班表
  if (!cfg.live || !SITE.api) return schedule;
  let url = cfg.liveUrl;
  if (loc && isLocalHost(loc.hostname)) {
    const q = new URLSearchParams(loc.search);
    if (q.get("live") !== "1") return schedule;
    if (q.get("liveUrl")) url = q.get("liveUrl");
  }
  return new LiveSource({ url, refresh: cfg.liveRefresh, fallback: schedule });
}
