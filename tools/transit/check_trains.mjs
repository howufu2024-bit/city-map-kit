// 驗算前端的列車推算模組（web/js/transit-core.js）：
//   1. 平日 08:00、14:00、23:30、02:00 各線各方向在線列車數，與 check_schedule.mjs 的推算方式（終端站發車後仍在全程時間內的班次數）逐一比對；
//   2. 指定車站與時刻的「下一班」字串（與瀏覽器泡泡同一個函式），可用 ?time=HH:MM 在瀏覽器點同一站比對。
// 平日以週三計（前一天週二也是平日）。零依賴，Node 18+。
// 用法：node tools/transit/check_trains.mjs [站號,站號,... 時刻,時刻,...]，預設 R10,O7,C20 與 07:12,12:00,22:40
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildTimetable, countTrains, arrivalsAt, waitText } from "../../web/js/transit-core.js";
import { CITY } from "../../web/js/city.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CITY_SHORT = CITY.name.replace(/[市縣]$/, ""); // 路線名稱顯示時去掉的城市前綴（如「某某捷運」）
const sch = JSON.parse(fs.readFileSync(path.resolve(here, "../../data/transit/schedule.json"), "utf8"));
const tt = buildTimetable(sch);
const WED = 3;
const toSec = (s) => {
  const [h, m] = s.split(":").map(Number);
  return (h * 60 + m) * 60;
};

// check_schedule.mjs 的推算方式（獨立實作）：發車表展開成分鐘，數 d ≤ t < d + 全程
function flattenMin(map) {
  const out = [];
  for (const [h, ms] of Object.entries(map)) for (const m of ms) out.push(Number(h) * 60 + m);
  return out.sort((a, b) => a - b);
}
const L = sch.lines;
const expected = [
  ["R-up", flattenMin(L.R.origin_departures.up_from_R3.weekday), L.R.run_time.full_trip_min, L.R.headway.nominal_periods.weekday],
  ["R-down", flattenMin(L.R.origin_departures.down_from_RK1.weekday), L.R.run_time.full_trip_min, L.R.headway.nominal_periods.weekday],
  ["O-up", flattenMin(L.O.origin_departures.up_from_O1.weekday), L.O.run_time.full_trip_min, L.O.headway.nominal_periods.weekday],
  ["O-down", flattenMin(L.O.origin_departures.down_from_OT1.weekday), L.O.run_time.full_trip_min, L.O.headway.nominal_periods.weekday],
  ["C-cw", flattenMin(L.C.origin_departures.cw.weekday), L.C.run_time.full_loop_min.cw, L.C.headway.nominal_periods.weekday],
  ["C-ccw", flattenMin(L.C.origin_departures.ccw.weekday), L.C.run_time.full_loop_min.ccw, L.C.headway.nominal_periods.weekday],
];
// check_schedule.mjs 的理論值：視窗 [t − 全程, t] 內每分鐘 1 / 名目班距的累加（名目班距為推算）
const hm = (s) => s.split(":").map(Number).reduce((h, m) => h * 60 + m);
function theory(periods, t, T) {
  let sum = 0;
  for (let s = Math.ceil(t - T); s < t; s++) {
    const p = periods.find(([a, b]) => s >= hm(a) && s < hm(b));
    if (p) sum += 1 / p[2];
  }
  return sum;
}
const times = [["08:00", 8 * 60], ["14:00", 14 * 60], ["23:30", 23 * 60 + 30], ["02:00", 26 * 60]];

let fail = 0;
console.log("一、平日在線列車數（transit-core 推算 / check_schedule 推算在線；括號內為 check_schedule 理論值）");
console.log("時刻   " + expected.map(([k]) => k.padEnd(14)).join("") + "合計");
for (const [label, tMin] of times) {
  const counts = countTrains(tt, { sec: (tMin % 1440) * 60, dow: WED });
  let row = label.padEnd(7);
  let sum = 0;
  for (const [key, deps, T, nominal] of expected) {
    const want = deps.filter((d) => d <= tMin && tMin < d + T).length;
    const got = counts[key] || 0;
    sum += got;
    if (got !== want) fail++;
    row += `${got}/${want}(${theory(nominal, tMin, T).toFixed(1)})${got === want ? "" : "!"}`.padEnd(14);
  }
  console.log(row + sum);
}
if (times.some(([l]) => l === "02:00")) {
  const n = Object.values(countTrains(tt, { sec: 2 * 3600, dow: WED })).reduce((a, b) => a + b, 0);
  if (n !== 0) fail++;
  console.log(`02:00 全線在線列車 ${n} 班（須為 0）`);
}

const args = process.argv.slice(2);
const refs = (args[0] || "R10,O7,C20").split(",");
const at = (args[1] || "07:12,12:00,22:40").split(",");
console.log("\n二、下一班（平日；瀏覽器用 ?time=HH:MM 點同一站比對）");
for (const ref of refs) {
  for (const t of at) {
    const list = arrivalsAt(tt, ref, { sec: toSec(t), dow: WED });
    const name = Object.values(tt.lines).map((l) => l.names[ref]).find(Boolean) || ref;
    const text = list.map((a) => `${a.lineName.replace(`${CITY_SHORT}捷運`, "").replace(CITY_SHORT, "")}${a.label}${a.toward ? `往${a.toward}` : ""}：${waitText(a)}`).join("；");
    console.log(`${ref} ${name} ${t}　${text || "無"}`);
  }
}
console.log(fail ? `\n不一致 ${fail} 項` : "\n全部一致");
process.exit(fail ? 1 : 0);
