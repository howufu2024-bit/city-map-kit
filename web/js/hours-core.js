// 「現在營業中」判斷（N4）：純函式，不碰 DOM、Three.js 與 config.js，node 可直接 import 測試。
// 輸入是 data/poi/hours.json 的單筆 items[id]（week 索引 0 為週一；時段 ["HH:MM","HH:MM"]；跨午夜的結束時間 > 24:00，歸屬開始那天）。
// 做法：把一週的所有時段攤成「從週一 00:00 起算的絕對分鐘」區間，前後各複製一週並合併相接的區間，
// 因此「前一天跨午夜的時段仍涵蓋現在」「24:00 接隔天 00:00」「週日接週一」都由同一套邏輯處理。
const WEEK = 7 * 1440;
const WD = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

// 模擬星期（0 = 週一 … 6 = 週日；null = 不模擬）。只影響「沒帶 date 參數」的 taipeiWeekday()，
// 也就是 main.js 取「現在是星期幾」的那一條路；帶 date 的呼叫（測試、換算）永遠依該日期計算。
let simDay = null;
export function setSimWeekday(d) {
  simDay = Number.isInteger(d) && d >= 0 && d <= 6 ? d : null;
}
export const getSimWeekday = () => simDay;

// ?day= 網址參數：1 = 週一 … 7 = 週日，換成 0 至 6；不合法回傳 null
export function parseDayParam(v) {
  if (typeof v !== "string" || !/^[1-7]$/.test(v.trim())) return null;
  return Number(v) - 1;
}
// 0 至 6 換回 ?day= 的值（1 至 7）
export const dayParamOf = (d) => String(d + 1);

// 台北時區的星期（0 = 週一 … 6 = 週日）；沒帶 date 且有模擬星期時回傳模擬值
export function taipeiWeekday(date, tz = "Asia/Taipei") {
  if (date === undefined && simDay !== null) return simDay;
  const w = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(date ?? new Date());
  return WD[w];
}

export function hmToMin(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

export function fmtHM(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

// 一週的絕對區間，已合併；回傳 [[start, end], ...]，涵蓋 -1 週 至 +2 週，供任何時刻查詢
function intervals(week) {
  const base = [];
  for (let d = 0; d < 7; d++) {
    for (const seg of week?.[d] || []) {
      const s = hmToMin(seg[0]);
      const e = hmToMin(seg[1]);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) base.push([d * 1440 + s, d * 1440 + e]);
    }
  }
  const all = [];
  for (const k of [-1, 0, 1, 2]) for (const [s, e] of base) all.push([s + k * WEEK, e + k * WEEK]);
  all.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const iv of all) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

// 回傳 { state, ... }
//   always       全天開放
//   unconfirmed  營業時間未確認（status 為 partial 或 unknown，或沒有資料）；reason 為原 status
//   open         營業中；closeAt 為打烊時刻 "HH:MM"，closeDay 為幾天後（0 = 當天，1 = 隔天），minLeft 為剩餘分鐘（連續營業超過一週則 closeAt 為 null）
//   closing      營業中且 minLeft <= soonMin
//   closed       休息中；next = { day: 幾天後, weekday: 0 至 6, time: "HH:MM" }，一週內都不開則 next 為 null
// day：現在是週幾（0 = 週一）；min：現在是當天第幾分鐘（0 至 1439）
export function openStatus(item, day, min, soonMin = 30) {
  if (!item) return { state: "unconfirmed", reason: "none" };
  if (item.status === "always") return { state: "always" };
  if (item.status !== "parsed") return { state: "unconfirmed", reason: item.status };
  const now = day * 1440 + min;
  const ivs = intervals(item.week);
  for (const [s, e] of ivs) {
    if (now >= s && now < e) {
      if (e - now > WEEK) return { state: "open", closeAt: null, closeDay: null, minLeft: Infinity };
      const left = e - now;
      const endMin = ((e % 1440) + 1440) % 1440;
      const closeAt = e % 1440 === 0 ? "24:00" : fmtHM(endMin);
      // 午夜整點打烊以「24:00」顯示，歸屬當天；其餘跨午夜者算隔天
      const closeDay = e % 1440 === 0 ? Math.floor(e / 1440) - Math.floor(now / 1440) - 1 : Math.floor(e / 1440) - Math.floor(now / 1440);
      return { state: left <= soonMin ? "closing" : "open", closeAt, closeDay, minLeft: left };
    }
  }
  for (const [s] of ivs) {
    if (s > now) {
      const dayN = Math.floor(s / 1440) - Math.floor(now / 1440);
      return { state: "closed", next: { day: dayN, weekday: (((Math.floor(s / 1440)) % 7) + 7) % 7, time: fmtHM(s) } };
    }
  }
  return { state: "closed", next: null };
}

// 「現在營業中」篩選是否保留：休息中的隱藏；營業中、即將打烊、全天開放、未確認都保留（未確認不能當成休息）
export const keepWhenOpenNow = (st) => !st || st.state !== "closed";
// 確定營業（用於排序：確定營業排在未確認前面）
export const isConfirmedOpen = (st) => !!st && (st.state === "open" || st.state === "closing" || st.state === "always");
