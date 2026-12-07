// 檢查 data/transit/schedule.json：依官方終端站發車時刻推算在線列車數，
// 並與「全程行駛時間 ÷ 班距」理論值比較。零依賴，Node 18+。
// 用法：node tools/transit/check_schedule.mjs [schedule.json 路徑]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] || path.resolve(here, '../../data/transit/schedule.json');
const sch = JSON.parse(fs.readFileSync(file, 'utf8'));

const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const fmt = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

// 把 {小時:[分...]} 展開成排序後的分鐘陣列
function flatten(map) {
  const out = [];
  for (const [h, ms] of Object.entries(map)) for (const m of ms) out.push(Number(h) * 60 + m);
  return out.sort((a, b) => a - b);
}

// 名目班距（nominal_periods）在第 s 分鐘的班距；不在任何時段回傳 null
function headwayAt(periods, s) {
  for (const [a, b, h] of periods) if (s >= toMin(a) && s < toMin(b)) return h;
  return null;
}

// 理論值：把視窗 [t-T, t] 內每分鐘的 1/班距 累加（只計營運時段內）
function theory(periods, t, T) {
  let sum = 0;
  for (let s = Math.ceil(t - T); s < t; s++) {
    const h = headwayAt(periods, s);
    if (h) sum += 1 / h;
  }
  return sum;
}

// 每個項目：線、方向、發車表、全程分鐘
function entries() {
  const L = sch.lines;
  const res = [];
  const mk = (line, dir, label, deps, T, nominal) => res.push({ line, dir, label, deps, T, nominal });
  const dayKeys = { weekday: 'weekday', sunday: 'sunday' };
  for (const [dayName, dk] of Object.entries(dayKeys)) {
    mk0(dayName, dk);
  }
  function mk0(dayName, dk) {
    const R = L.R, O = L.O, C = L.C;
    const lk = dk === 'weekday' ? 'weekday' : 'holiday';
    mk('R', 'up', '紅線 上行 R3→RK1', flatten(R.origin_departures.up_from_R3[dk]), R.run_time.full_trip_min, R.headway.nominal_periods[dk]);
    res.at(-1).day = dayName;
    mk('R', 'down', '紅線 下行 RK1→R3', flatten(R.origin_departures.down_from_RK1[dk]), R.run_time.full_trip_min, R.headway.nominal_periods[dk]);
    res.at(-1).day = dayName;
    mk('O', 'up', '橘線 上行 O1→OT1', flatten(O.origin_departures.up_from_O1[dk]), O.run_time.full_trip_min, O.headway.nominal_periods[dk]);
    res.at(-1).day = dayName;
    mk('O', 'down', '橘線 下行 OT1→O1', flatten(O.origin_departures.down_from_OT1[dk]), O.run_time.full_trip_min, O.headway.nominal_periods[dk]);
    res.at(-1).day = dayName;
    mk('C', 'cw', '輕軌 順行', flatten(C.origin_departures.cw[lk]), C.run_time.full_loop_min.cw, C.headway.nominal_periods[lk]);
    res.at(-1).day = dayName;
    mk('C', 'ccw', '輕軌 逆行', flatten(C.origin_departures.ccw[lk]), C.run_time.full_loop_min.ccw, C.headway.nominal_periods[lk]);
    res.at(-1).day = dayName;
  }
  return res;
}

const times = [['08:00', 8 * 60], ['14:00', 14 * 60], ['23:30', 23 * 60 + 30], ['02:00', 26 * 60]];
let failures = 0;
const rows = [];
for (const e of entries()) {
  for (const [label, t] of times) {
    const count = e.deps.filter((d) => d <= t && t < d + e.T).length;
    const th = theory(e.nominal, t, e.T);
    const diff = count - th;
    let status = 'OK';
    if (label === '02:00') status = count === 0 ? 'OK' : 'FAIL';
    else if (Math.abs(diff) > Math.max(1, 0.2 * th)) status = 'WARN';
    if (status === 'FAIL') failures++;
    rows.push({ day: e.day, line: e.label, time: label, T: e.T, count, th: th.toFixed(2), diff: diff.toFixed(2), status });
  }
}

const pad = (s, n) => { s = String(s); const w = [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0); return s + ' '.repeat(Math.max(0, n - w)); };
console.log(`schedule: ${file}`);
console.log(`verified: ${sch.meta.verified}`);
console.log(pad('日型', 8) + pad('線與方向', 24) + pad('時刻', 7) + pad('全程(分)', 10) + pad('推算在線', 10) + pad('理論值', 8) + pad('差', 7) + '狀態');
for (const r of rows) {
  console.log(pad(r.day, 8) + pad(r.line, 24) + pad(r.time, 7) + pad(r.T, 10) + pad(r.count, 10) + pad(r.th, 8) + pad(r.diff, 7) + r.status);
}
const first = [];
for (const [ln, key] of [['R', 'up_from_R3'], ['R', 'down_from_RK1'], ['O', 'up_from_O1'], ['O', 'down_from_OT1']]) {
  const f = flatten(sch.lines[ln].origin_departures[key].weekday);
  first.push(`${ln}/${key} 首 ${fmt(f[0])} 末 ${fmt(f.at(-1))}`);
}
console.log('平日首末班發車：' + first.join('；'));
console.log('說明：推算在線=終端站發車後尚在全程行駛時間內的班次數；理論值=視窗內名目班距倒數積分（名目班距為推算）。WARN 表示差距超過 max(1, 20%)，不影響 exit code；02:00 必須為 0，否則 exit 1。');
process.exit(failures ? 1 : 0);
