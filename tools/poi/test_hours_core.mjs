// 「現在營業中」判斷函式測試（N4）：web/js/hours-core.js
// 用固定時間點測：普通時段、跨午夜、公休日、partial、unknown、always、即將打烊、午夜整點相接、週日接週一、台北星期、真實資料全掃。
// 自我驗證：另帶 3 個故意寫壞的版本（不看前一天跨午夜、即將打烊門檻錯、partial 當營業），測試必須對它們回報失敗，否則這支測試本身無效。
// 用法：node tools/poi/test_hours_core.mjs（全部通過且壞版本都被抓到 exit 0，否則 exit 1）
//       node tools/poi/test_hours_core.mjs --mutant（只跑第一個壞版本，預期 exit 1，用來展示會抓到）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openStatus, hmToMin, taipeiWeekday, keepWhenOpenNow, isConfirmedOpen, setSimWeekday, parseDayParam, dayParamOf } from "../../web/js/hours-core.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const hoursAll = JSON.parse(readFileSync(root + "data/poi/hours.json", "utf8")).items;
const same = (seg) => Array.from({ length: 7 }, () => seg);
const T = (s) => hmToMin(s);

const normal = { status: "parsed", week: same([["10:00", "21:00"]]) };
const closedMon = { status: "parsed", week: [[], ...Array.from({ length: 6 }, () => [["10:00", "21:00"]])] };
const night = { status: "parsed", week: same([["21:00", "27:00"]]) }; // 每天 21:00 至隔天 03:00
const split = { status: "parsed", week: same([["11:00", "14:00"], ["17:00", "21:00"]]) };
const wrap = { status: "parsed", week: [[["00:00", "24:00"]], [["00:00", "24:00"]], [], [], [], [["00:00", "24:00"]], [["00:00", "24:00"]]] }; // 週六日一二全天，週三到五休
const partial = { status: "partial", week: same([["10:00", "21:00"]]), note: "約" };
const unknown = { status: "unknown", week: same([]) };
const always = { status: "always", week: same([["00:00", "24:00"]]) };
const MON = 0, TUE = 1, SUN = 6;

// [說明, item, 星期, "HH:MM", 預期欄位]
const CASES = [
  ["普通時段內", normal, MON, "12:00", { state: "open", closeAt: "21:00", closeDay: 0, minLeft: 540 }],
  ["開門當分鐘算營業", normal, MON, "10:00", { state: "open" }],
  ["開門前一分鐘休息", normal, MON, "09:59", { state: "closed", next: { day: 0, weekday: MON, time: "10:00" } }],
  ["打烊當分鐘算休息", normal, MON, "21:00", { state: "closed", next: { day: 1, weekday: TUE, time: "10:00" } }],
  ["打烊後顯示明天開門", normal, MON, "22:30", { state: "closed", next: { day: 1, weekday: TUE, time: "10:00" } }],
  ["即將打烊（剩 30 分鐘，含門檻）", normal, MON, "20:30", { state: "closing", closeAt: "21:00", minLeft: 30 }],
  ["即將打烊（剩 1 分鐘）", normal, MON, "20:59", { state: "closing", minLeft: 1 }],
  ["剩 31 分鐘仍是營業中", normal, MON, "20:29", { state: "open", minLeft: 31 }],
  ["跨午夜：前一天 21:00-27:00，隔天 01:00 營業中", night, TUE, "01:00", { state: "open", closeAt: "03:00", closeDay: 0, minLeft: 120 }],
  ["跨午夜：當晚 23:00 營業中，隔日打烊", night, MON, "23:00", { state: "open", closeAt: "03:00", closeDay: 1, minLeft: 240 }],
  ["跨午夜：02:30 即將打烊", night, TUE, "02:30", { state: "closing", closeAt: "03:00", minLeft: 30 }],
  ["跨午夜：03:00 休息，今天 21:00 開", night, TUE, "03:00", { state: "closed", next: { day: 0, weekday: TUE, time: "21:00" } }],
  ["跨午夜：週一公休但週日夜跨到週一 01:00 仍營業", { status: "parsed", week: [[], [], [], [], [], [], [["21:00", "27:00"]]] }, MON, "01:00", { state: "open", closeAt: "03:00" }],
  ["公休日：週一休，週一 12:00 休息並指向週二", closedMon, MON, "12:00", { state: "closed", next: { day: 1, weekday: TUE, time: "10:00" } }],
  ["公休日前一天打烊後：週日 22:00 指向週二（跳過週一）", closedMon, SUN, "22:00", { state: "closed", next: { day: 2, weekday: TUE, time: "10:00" } }],
  ["分段：午休時間休息，今天 17:00 開", split, MON, "15:00", { state: "closed", next: { day: 0, weekday: MON, time: "17:00" } }],
  ["分段：晚段營業", split, MON, "18:00", { state: "open", closeAt: "21:00" }],
  ["24:00 接隔天 00:00：週一 23:45 營業", wrap, MON, "23:45", { state: "open" }],
  ["週日接週一：週日 23:50 營業", wrap, SUN, "23:50", { state: "open" }],
  ["週三休：週二 23:59 即將打烊（24:00 後隔天不開）", wrap, TUE, "23:59", { state: "closing", closeAt: "24:00", closeDay: 0, minLeft: 1 }],
  ["週二 12:00 營業且連續（週一接週二）", wrap, TUE, "12:00", { state: "open", closeAt: "24:00", closeDay: 0 }],
  ["週三休：週三 00:00 休息，下次週六 00:00", wrap, 2, "00:00", { state: "closed", next: { day: 3, weekday: 5, time: "00:00" } }],
  ["partial 一律未確認（即使落在時段內）", partial, MON, "12:00", { state: "unconfirmed", reason: "partial" }],
  ["partial 時段外也是未確認，不當休息", partial, MON, "03:00", { state: "unconfirmed" }],
  ["unknown 未確認", unknown, MON, "12:00", { state: "unconfirmed", reason: "unknown" }],
  ["沒有 hours 資料視為未確認", undefined, MON, "12:00", { state: "unconfirmed" }],
  ["always 全天開放", always, MON, "03:00", { state: "always" }],
  ["parsed 但整週沒有時段：休息且無下次", { status: "parsed", week: same([]) }, MON, "12:00", { state: "closed", next: null }],
];

function check(fn, label) {
  let fail = 0;
  for (const [name, item, d, hm, want] of CASES) {
    const got = fn(item, d, T(hm), 30);
    const bad = Object.entries(want).filter(([k, v]) => JSON.stringify(got[k]) !== JSON.stringify(v));
    if (bad.length) {
      fail++;
      console.log(`  失敗 [${label}] ${name}：${hm} 週${d + 1} 預期 ${JSON.stringify(want)} 實得 ${JSON.stringify(got)}`);
    }
  }
  return fail;
}

function extra(fn, label) {
  let fail = 0;
  const eq = (name, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      fail++;
      console.log(`  失敗 [${label}] ${name}：預期 ${JSON.stringify(b)} 實得 ${JSON.stringify(a)}`);
    }
  };
  // 週六全天接週日全天：週六 23:45 不可能即將打烊
  eq("連續全天不報即將打烊", fn(wrap, 5, T("23:45"), 30).state, "open");
  // 每天 10:00 至 24:00：23:50 即將打烊，打烊時刻顯示 24:00 並歸屬當天
  const to24 = { status: "parsed", week: same([["10:00", "24:00"]]) };
  const o = fn(to24, MON, T("23:50"), 30);
  eq("24:00 打烊顯示 24:00 歸當天", [o.state, o.closeAt, o.closeDay], ["closing", "24:00", 0]);
  eq("門檻參數可調（60 分鐘）", fn(normal, MON, T("20:00"), 60).state, "closing");
  eq("篩選保留規則：休息中隱藏、其餘保留", [fn(normal, MON, T("03:00")), fn(partial, MON, T("03:00")), fn(unknown, MON, T("03:00")), fn(always, MON, T("03:00")), fn(normal, MON, T("12:00"))].map(keepWhenOpenNow), [false, true, true, true, true]);
  eq("確定營業判定", [fn(partial, MON, T("12:00")), fn(normal, MON, T("12:00")), fn(always, MON, T("12:00")), fn(normal, MON, T("03:00"))].map(isConfirmedOpen), [false, true, true, false]);
  // 台北時區（UTC+8）
  eq("台北星期（UTC 週一 17:00 = 台北週二）", taipeiWeekday(new Date("2026-10-26T17:00:00Z")), 1);
  eq("台北星期（UTC 週日 15:59 = 台北週日）", taipeiWeekday(new Date("2026-10-25T15:59:00Z")), 6);
  eq("台北星期（UTC 週日 16:00 = 台北週一）", taipeiWeekday(new Date("2026-10-25T16:00:00Z")), 0);
  return fail;
}

// 真實資料全掃：每筆 × 7 天 × 每 30 分鐘都要算出合法 state，且只有 parsed 會得到 open / closing / closed
function realData(fn) {
  let fail = 0;
  const states = new Set(["open", "closing", "closed", "unconfirmed", "always"]);
  const count = { open: 0, closing: 0, closed: 0, unconfirmed: 0, always: 0 };
  for (const [id, it] of Object.entries(hoursAll)) {
    for (let d = 0; d < 7; d++) {
      for (let m = 0; m < 1440; m += 30) {
        const st = fn(it, d, m, 30);
        if (!states.has(st.state)) { fail++; console.log(`  失敗 [真實資料] ${id} 週${d + 1} ${m}：非法狀態 ${st.state}`); }
        else if (it.status !== "parsed" && ["open", "closing", "closed"].includes(st.state) && it.status !== "always") { fail++; console.log(`  失敗 [真實資料] ${id}：${it.status} 不應給出 ${st.state}`); }
        else count[st.state]++;
      }
    }
  }
  console.log(`  真實資料 ${Object.keys(hoursAll).length} 筆 x 336 個時間點：${JSON.stringify(count)}`);
  return fail;
}


// 模擬星期（?day=、星期選單）：parseDayParam、setSimWeekday、taipeiWeekday 的串接；api 可換成壞版本
function simDay(api, label) {
  let fail = 0;
  const eq = (name, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      fail++;
      console.log(`  失敗 [${label}] ${name}：預期 ${JSON.stringify(b)} 實得 ${JSON.stringify(a)}`);
    }
  };
  const real0 = api.taipeiWeekday(new Date("2026-10-27T04:00:00Z")); // 台北週二
  eq("day=1 為週一（0）、day=7 為週日（6）", [api.parseDayParam("1"), api.parseDayParam("7")], [0, 6]);
  eq("day 不合法一律 null", ["0", "8", "", "abc", "1.5", "-1", null, undefined].map(api.parseDayParam), Array(8).fill(null));
  eq("dayParamOf 與 parseDayParam 互為反函式", [0, 1, 2, 3, 4, 5, 6].map((d) => api.parseDayParam(api.dayParamOf(d))), [0, 1, 2, 3, 4, 5, 6]);
  api.setSimWeekday(null);
  eq("不模擬時，無參數呼叫回傳真實台北星期", api.taipeiWeekday(), api.taipeiWeekday(new Date()));
  api.setSimWeekday(0);
  eq("模擬週一：無參數呼叫回傳 0", api.taipeiWeekday(), 0);
  eq("模擬中，帶 date 的呼叫不受影響", api.taipeiWeekday(new Date("2026-10-27T04:00:00Z")), real0);
  eq("模擬週一：公休週一的店 12:00 休息", openStatus(closedMon, api.taipeiWeekday(), T("12:00"), 30).state, "closed");
  api.setSimWeekday(1);
  eq("改模擬週二：同一家店 12:00 營業", openStatus(closedMon, api.taipeiWeekday(), T("12:00"), 30).state, "open");
  api.setSimWeekday(6);
  eq("模擬週日：週日 22:00 的下次開門是週二", openStatus(closedMon, api.taipeiWeekday(), T("22:00"), 30).next?.weekday, TUE);
  api.setSimWeekday(9);
  eq("不合法的模擬值視為不模擬", api.taipeiWeekday(), api.taipeiWeekday(new Date()));
  api.setSimWeekday(null);
  return fail;
}
const simReal = { taipeiWeekday, setSimWeekday, parseDayParam, dayParamOf };
const simMutants = {
  "taipeiWeekday 忽略模擬星期": { ...simReal, taipeiWeekday: (d, tz) => taipeiWeekday(d ?? new Date(), tz) },
  "day 參數差一位（1 當週二）": { ...simReal, parseDayParam: (v) => (parseDayParam(v) === null ? null : (parseDayParam(v) + 1) % 7) },
  "模擬星期連帶 date 也被蓋掉": { ...simReal, taipeiWeekday: (d, tz) => (d !== undefined && getSim() !== null ? getSim() : taipeiWeekday(d, tz)) },
};
let simVal = null;
const getSim = () => simVal;
simMutants["模擬星期連帶 date 也被蓋掉"].setSimWeekday = (d) => { simVal = Number.isInteger(d) && d >= 0 && d <= 6 ? d : null; setSimWeekday(d); };

const real = openStatus;
const mutants = {
  "不看前一天跨午夜": (item, d, m, soon) =>
    real(item?.status === "parsed" ? { ...item, week: item.week.map((segs) => segs.map(([s, e]) => [s, hmToMin(e) > 1440 ? "24:00" : e])) } : item, d, m, soon),
  "即將打烊門檻少一分鐘": (item, d, m, soon) => real(item, d, m, soon - 1),
  "partial 當成營業時段判斷": (item, d, m, soon) => real(item?.status === "partial" ? { ...item, status: "parsed" } : item, d, m, soon),
};

if (process.argv.includes("--mutant")) {
  const f = check(Object.values(mutants)[0], "壞版本") + simDay(Object.values(simMutants)[0], "壞版本");
  console.log(`壞版本失敗 ${f} 項（預期大於 0，exit 1）`);
  process.exit(f > 0 ? 1 : 0);
}
console.log("正式版本");
const total = check(real, "正式") + extra(real, "正式") + realData(real) + simDay(simReal, "正式");
console.log(`  案例 ${CASES.length} 題，失敗 ${total} 項`);
console.log("故意寫壞的版本（必須被抓到）");
let missed = 0;
for (const [name, fn] of Object.entries(mutants)) {
  const f = check(fn, name) + extra(fn, name);
  console.log(`  ${name}：抓到 ${f} 項失敗${f ? "" : "（沒抓到，測試無效）"}`);
  if (!f) missed++;
}
console.log("模擬星期的壞版本（必須被抓到）");
for (const [name, api] of Object.entries(simMutants)) {
  const f = simDay(api, name);
  console.log(`  ${name}：抓到 ${f} 項失敗${f ? "" : "（沒抓到，測試無效）"}`);
  if (!f) missed++;
}
const ok = total === 0 && missed === 0;
console.log(ok ? "通過" : `未通過：正式版失敗 ${total} 項、壞版本漏抓 ${missed} 個`);
process.exit(ok ? 0 : 1);
