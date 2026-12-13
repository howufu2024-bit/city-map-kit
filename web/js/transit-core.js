// 捷運紅線、橘線與環狀輕軌的班表推算（純函式，不依賴 Three.js；前端與 tools/transit/check_trains.mjs 共用）。
// 依據 data/transit/schedule.json：終端站逐班發車時刻（origin_departures）、站間行駛秒數（segments，推算）、停靠秒數（推算）。
// 時間一律以「營運日」的秒數表示：0 = 營運日 00:00，凌晨過午夜的班次記為 24 時以後（例：24:21 = 87660 秒）。
// 某一時刻在線的班次 = 發車時刻 d 滿足 d ≤ t < d + 全程時間（與 tools/transit/check_schedule.mjs 的推算方式相同）。

export const LINE_IDS = ["R", "O", "C"];
const DAY = 86400;

// 星期（0 = 週日）對應班表日型：捷運分平常日、假日前一日（週五）、週六、週日；輕軌只分平常日與假日。國定假日未納入
export function dayType(line, dow) {
  if (line === "C") return dow === 0 || dow === 6 ? "holiday" : "weekday";
  if (dow === 0) return "sunday";
  if (dow === 6) return "saturday";
  if (dow === 5) return "before_holiday";
  return "weekday";
}

// {小時: [分...]} 展開成排序後的秒數
function flatten(map) {
  const out = [];
  for (const [h, ms] of Object.entries(map)) for (const m of ms) out.push((Number(h) * 60 + m) * 60);
  return out.sort((a, b) => a - b);
}

// 一個行駛方向：站序、各段行駛秒數（依官方全程時間等比校正，使行駛加停靠剛好等於全程）、每站的到站與離站偏移秒數
function direction(id, label, toward, order, runSec, dwell, totalMin, loop, departures) {
  const n = order.length;
  const segs = loop ? n : n - 1;
  // 停靠：直線在中途站停；環狀每站都停（含回到起點，停靠算在全程內）
  const stops = loop ? n : n - 2;
  const total = totalMin * 60;
  const sum = runSec.reduce((a, b) => a + b, 0);
  const k = (total - dwell * stops) / sum;
  const run = runSec.map((s) => s * k);
  // arrive[i]、depart[i]：第 i 站（環狀時 i = n 為回到起點）距發車的秒數
  const arrive = [0];
  const depart = [0];
  let t = 0;
  for (let i = 0; i < segs; i++) {
    t += run[i];
    arrive.push(t);
    const last = i === segs - 1;
    if (!last || loop) t += dwell;
    depart.push(t);
  }
  return { id, label, toward, order, run, dwell, total, loop, arrive, depart, departures };
}

// 由 schedule.json 建立各線各方向的推算表
export function buildTimetable(sch) {
  const L = sch.lines;
  const days = (map) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, flatten(v)]));
  const name = (line, ref) => L[line].stations.find((s) => s.ref === ref)?.name ?? ref;
  const R = L.R;
  const rDown = R.segments.order_down;
  const O = L.O;
  const oUp = O.segments.order_up;
  const C = L.C;
  const lines = {
    R: {
      id: "R",
      name: R.name,
      names: Object.fromEntries(R.stations.map((s) => [s.ref, s.name])),
      dirs: [
        direction("down", "下行", name("R", rDown.at(-1)), rDown, R.segments.run_sec, R.dwell_sec.value, R.run_time.full_trip_min, false, days(R.origin_departures.down_from_RK1)),
        direction("up", "上行", name("R", rDown[0]), rDown.slice().reverse(), R.segments.run_sec.slice().reverse(), R.dwell_sec.value, R.run_time.full_trip_min, false, days(R.origin_departures.up_from_R3)),
      ],
    },
    O: {
      id: "O",
      name: O.name,
      names: Object.fromEntries(O.stations.map((s) => [s.ref, s.name])),
      dirs: [
        direction("up", "上行", name("O", oUp.at(-1)), oUp, O.segments.run_sec, O.dwell_sec.value, O.run_time.full_trip_min, false, days(O.origin_departures.up_from_O1)),
        direction("down", "下行", name("O", oUp[0]), oUp.slice().reverse(), O.segments.run_sec.slice().reverse(), O.dwell_sec.value, O.run_time.full_trip_min, false, days(O.origin_departures.down_from_OT1)),
      ],
    },
    C: {
      id: "C",
      name: C.name,
      names: Object.fromEntries(C.stations.map((s) => [s.ref, s.name])),
      dirs: [
        direction("cw", "順行", "", C.directions.cw.order, C.segments.run_sec_cw, C.dwell_sec.value, C.run_time.full_loop_min.cw, true, days(C.origin_departures.cw)),
        direction("ccw", "逆行", "", C.directions.ccw.order, C.segments.run_sec_ccw, C.dwell_sec.value, C.run_time.full_loop_min.ccw, true, days(C.origin_departures.ccw)),
      ],
    },
  };
  return { lines, verified: sch.meta?.verified ?? "" };
}

// 班次的發車時刻候選：今天的營運日（t）與前一天的營運日（t + 86400，凌晨仍在跑的末班車）
function services(line, clock) {
  const yesterday = (clock.dow + 6) % 7;
  return [
    { day: dayType(line, clock.dow), t: clock.sec },
    { day: dayType(line, yesterday), t: clock.sec + DAY },
  ];
}

// 二分搜尋：第一個 ≥ x 的索引
function lowerBound(arr, x) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (arr[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

// 行駛中的位置：在第 i 段，k 為段內時間比例（0 至 1）；停靠中：在第 i 站，k = 0
function locate(dir, e) {
  const { arrive, depart } = dir;
  const n = arrive.length;
  let i = 0;
  while (i < n - 1 && depart[i + 1] <= e) i++;
  if (i < n - 1 && e >= depart[i] && e < arrive[i + 1]) {
    return { state: "run", seg: i, from: i, to: i + 1, k: (e - depart[i]) / Math.max(1e-6, arrive[i + 1] - depart[i]) };
  }
  // e 落在第 i + 1 站的停靠時間內（arrive[i + 1] ≤ e < depart[i + 1]），或剛好在起點
  const at = e < arrive[Math.min(n - 1, i + 1)] ? i : i + 1;
  return { state: "dwell", seg: Math.min(at, n - 2), from: at, to: Math.min(n - 1, at + 1), k: 0 };
}

// 某時刻（clock = {sec: 當地 00:00 起的秒數, dow: 星期}）所有在線列車
export function trainsAt(tt, clock, lines = LINE_IDS) {
  const out = [];
  for (const id of lines) {
    const line = tt.lines[id];
    for (const svc of services(id, clock)) {
      for (const dir of line.dirs) {
        const deps = dir.departures[svc.day];
        if (!deps) continue;
        // d ≤ t < d + total
        const hi = lowerBound(deps, svc.t + 1e-9);
        for (let j = lowerBound(deps, svc.t - dir.total + 1e-9); j < hi; j++) {
          const e = svc.t - deps[j];
          if (e < 0 || e >= dir.total) continue;
          const loc = locate(dir, e);
          const stationAt = (i) => dir.order[i % dir.order.length];
          out.push({
            key: `${id}-${dir.id}-${svc.day}-${deps[j]}-${svc.t >= DAY ? 1 : 0}`,
            line: id,
            dir: dir.id,
            dirLabel: dir.label,
            toward: dir.toward,
            depart: deps[j] - (svc.t - clock.sec),
            elapsed: e,
            state: loc.state,
            k: loc.k,
            fromIndex: loc.from,
            toIndex: loc.to,
            from: stationAt(loc.from),
            to: stationAt(loc.to),
            next: loc.state === "dwell" ? stationAt(Math.min(dir.loop ? dir.order.length : dir.order.length - 1, loc.from + 1)) : stationAt(loc.to),
          });
        }
      }
    }
  }
  return out;
}

// 各線各方向在線列車數
export function countTrains(tt, clock) {
  const counts = {};
  for (const t of trainsAt(tt, clock)) {
    const k = `${t.line}-${t.dir}`;
    counts[k] = (counts[k] || 0) + 1;
  }
  return counts;
}

// 某站兩個方向的下一班：回傳 [{line, dir, label, toward, wait（秒，停靠中為 0）, dwelling, at（到站時刻，clock 的秒數）}]。
// 終點站不列入該方向（列車到此結束）；環狀線起點站以發車時刻計。最多往後找 36 小時
export function arrivalsAt(tt, ref, clock) {
  const out = [];
  for (const id of LINE_IDS) {
    const line = tt.lines[id];
    for (const dir of line.dirs) {
      const idx = dir.order.indexOf(ref);
      if (idx < 0) continue;
      if (!dir.loop && idx === dir.order.length - 1) continue;
      const offA = dir.arrive[idx];
      const offD = dir.depart[idx];
      let best = null;
      for (const svc of [...services(id, clock), { day: dayType(id, (clock.dow + 1) % 7), t: clock.sec - DAY }]) {
        const deps = dir.departures[svc.day];
        if (!deps) continue;
        // 第一個「離站時刻 > 現在」的班次
        const j = lowerBound(deps, svc.t - offD + 1e-9);
        if (j >= deps.length) continue;
        const arr = deps[j] + offA - (svc.t - clock.sec);
        const dep = deps[j] + offD - (svc.t - clock.sec);
        if (!best || dep < best.dep) best = { arr, dep };
      }
      if (!best) continue;
      const dwelling = best.arr <= clock.sec;
      out.push({
        line: id,
        lineName: line.name,
        dir: dir.id,
        label: dir.label,
        toward: dir.toward,
        wait: dwelling ? 0 : best.arr - clock.sec,
        dwelling,
        at: best.arr,
      });
    }
  }
  return out;
}

const pad = (n) => String(n).padStart(2, "0");
export function clockText(sec) {
  const s = ((Math.floor(sec) % DAY) + DAY) % DAY;
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}`;
}

// 到站時間的顯示字串（前端泡泡與 node 驗算共用）：停靠中、約 N 分鐘（無條件進位），超過 60 分鐘改顯示時刻
export function waitText(a) {
  if (a.dwelling) return "停靠中";
  const m = Math.max(1, Math.ceil(a.wait / 60));
  if (m > 60) return `下一班 ${clockText(a.at)}`;
  return `約 ${m} 分鐘`;
}

// 營運日 clock：Date 依台北時區換算星期與秒數
export function taipeiClock(date = new Date(), timeZone = "Asia/Taipei") {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  const sec = (Number(get("hour")) % 24) * 3600 + Number(get("minute")) * 60 + Number(get("second")) + (date.getMilliseconds() % 1000) / 1000;
  return { sec, dow };
}

// 點選裁決：游標射線同時穿過車站選取柱與景點選取盒時，比兩者的「穿過深淺」，數值小（較靠中心）的勝出，同值時車站勝。
// 深淺由各物體自己算，0 為正中心、0.5 約為貼邊：車站量到月台頂面中心、以月台直徑為 1；景點把射線換到選取盒自身尺寸的座標（各邊長 1）後量到盒中心。
// 車站選取柱比月台寬又高，離車站約 20 公尺的景點會整個被包住；只看先後順序的話，指著景點也會開到車站。
// 列車不套用：選取盒與車身同大，停在景點上方時畫面上本來就是列車在前。任一方不是有限數值（沒點到景點、缺資料）時車站勝，與舊行為相同
export function yieldsToPoi(station, poi) {
  if (!Number.isFinite(poi) || !Number.isFinite(station)) return false;
  return poi < station;
}
