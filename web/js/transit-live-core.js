// 即時到站看板的解析與判斷（純函式，不依賴 Three.js 與瀏覽器；前端 transit-source.js 與 tools/transit/test_live.mjs 共用）。
// 輸入是 Worker /api/transit 的回應（worker/src/transit.js）：
//   {source:"tdx", updated: 毫秒時間戳（Worker 回應當下）, systems:{<系統代碼>:[看板列], …}, arrivals:{站號:[...]}, trains:[]}
//   看板列：{line, station, stationName, dest, destName, min, status, updated: ISO 時間字串（TDX 更新時間）}
// 欄位意義（2026-10-28 以真實回應核對）：
//   line：各系統的路線代碼見 CITY.transit.systems（基準城市：捷運 "R"、"O"，輕軌 "C"）。station：站號，與 data/transit/schedule.json、scene.json 的 ref 完全一致（77 站全部對得上）。
//   min：預估幾分鐘後到站，0 為進站或停靠中；沒有預估時為 null。status：0 為正常，其餘（1 尚未發車等）沒有預估。
//   同站同終點最多兩列（前後兩班車）；紅線有往巨蛋（R10）的區間車。輕軌每站兩列，終點欄一律是 C1（環狀線沒有終點，終點欄不含方向）；
//   但兩列的順序有規律（2026-10-28 06:30 至 07:10 九份真實樣本、38 站共 342 站次核對）：第一列是逆行（站號遞減）、第二列是順行（站號遞增），
//   相鄰站同一班車的分鐘數差零至四分鐘（328 站次有明確證據，327 站次符合、1 站次相反）。第二列分鐘數看似不動是取樣間隔（5 分鐘）與班距（10 分鐘）的混疊，不是卡住的值。
//   列的順序是 TDX 的排列而非欄位保證，所以每次解析都用 klrtOrientation 重新檢驗，證據不足或矛盾時不標方向。
// 第二層：data/transit/schedule.json 的班表判斷此刻該系統不在營運時段內（首班前 SERVICE_MARGIN_SEC 之前、末班車到終點之後）時一律不採用即時資料（inService，由 transit-source.js 傳入）。
// 假設：營運時段外 TDX 會對多數站回報 min = 0、status = 0 的佔位值（2026-10-28 01:36 實測紅橘線 60 多列皆為 0）。
//   一個系統內 min = 0 的比例超過 ZERO_RATIO_MAX 時，整個系統視為佔位資料不採用，退回班表（真實營運時段不可能多數站同時有車停在月台）。

import { CITY } from "./city.js";

export const LIVE_STALE_SEC = 120;
export const ZERO_RATIO_MAX = 0.5;
// 有效列少於這個數量時，min = 0 的比例不具代表性（例如末班車時段只剩幾站有車），不判定為佔位值，只對有效列採用
export const MIN_ROWS_FOR_RATIO = 5;
// 首班車發車前幾秒內就視為營運時段（進站預告）；末班車到終點後即視為收班
export const SERVICE_MARGIN_SEC = 900;
// 系統與路線由城市設定給（CITY.transit.systems：[{ id, lines, ref_prefix? }]）；沒有軌道的城市為空表
const SYSTEMS = CITY.transit?.systems ?? [];
export const SYSTEM_LINES = Object.fromEntries(SYSTEMS.map((s) => [s.id, s.lines]));
// 環狀系統：站號以 ref_prefix 開頭、沒有終點方向資訊的系統（基準城市為輕軌）；其餘系統為一般系統
const RING = SYSTEMS.find((s) => s.ref_prefix) ?? null;
export const LOOP_LINE = RING?.lines?.[0] ?? "";
const DEFAULT_SYSTEM = (SYSTEMS.find((s) => !s.ref_prefix) ?? SYSTEMS[0])?.id;
// 環狀系統方向判定：有明確證據的站次至少這麼多、其中至少這個比例同向，且反向的票不超過 LOOP_MAX_MINORITY 張，才標方向。
// 真實樣本（2026-10-28 早晨 11 份）正常票 34 至 38、相反票 0 至 1；站號對應隨機打亂時兩邊票數相近，要求反向票極少可把誤判壓到 0.1% 以下
export const LOOP_MIN_VOTES = 10;
export const LOOP_VOTE_RATIO = 0.9;
export const LOOP_MAX_MINORITY = 1;
// 相鄰兩站同一班車的分鐘數差：0 至這個值（行駛 1 至 3 分鐘加上分鐘取整）
export const LOOP_HOP_MAX_MIN = 4;
export const SYSTEM_OF = (ref) => (SYSTEMS.find((s) => s.ref_prefix && String(ref).startsWith(s.ref_prefix)) ?? { id: DEFAULT_SYSTEM }).id;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// 解析一次回應。receivedAt = 前端收到當下的 Date.now()。
// 回傳 null 表示格式不符；否則 {receivedAt, serverUpdated, systems:{<系統代碼>: {ageSec, rows, zeroRatio, ok, reason}}, byStation:{站號:[{line,toward,min}]}}
// 資料年齡 ageSec = Worker 回應時間 - 該系統看板最新的 TDX 更新時間，之後再加上本機收到後的經過秒數；
// 兩個時間戳都來自伺服器，使用者裝置時鐘快慢不影響判斷。
// opts.loopRing：環狀系統順行的站序（含 C21A，環狀）；有給才會判定環狀系統兩列的行駛方向
export function parseLive(json, receivedAt, opts = {}) {
  if (!json || typeof json !== "object" || !isNum(json.updated)) return null;
  const systems = {};
  const byStation = {};
  let any = false;
  const raw = json.systems && typeof json.systems === "object" ? json.systems : null;
  for (const [sys, rows] of Object.entries(raw ?? {})) {
    if (!Array.isArray(rows)) continue;
    any = true;
    const usable = [];
    const rawOf = {}; // 環狀系統：站號 -> 該站原始各列（依原順序）
    let zero = 0;
    let newest = NaN;
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const t = typeof r.updated === "string" ? Date.parse(r.updated) : NaN;
      if (Number.isFinite(t) && !(t <= newest)) newest = t;
      if (sys === RING?.id && typeof r.station === "string" && r.station) (rawOf[r.station] ||= []).push(r);
      if (typeof r.station !== "string" || !r.station || r.status !== 0 || !isNum(r.min) || r.min < 0) continue;
      if (r.dest === r.station && sys !== RING?.id) continue;
      if (r.min === 0) zero++;
      usable.push(r);
    }
    const ageSec = Number.isFinite(newest) ? Math.max(0, (json.updated - newest) / 1000) : 0;
    const zeroRatio = usable.length ? zero / usable.length : 0;
    let reason = "";
    if (!usable.length) reason = "no-usable-rows";
    else if (usable.length >= MIN_ROWS_FOR_RATIO && zeroRatio > ZERO_RATIO_MAX) reason = "placeholder-zero";
    else if (ageSec > LIVE_STALE_SEC) reason = "stale";
    // 環狀系統方向：只收「原始剛好兩列且兩列都可用」的站
    const slotsOf = {};
    let orient = null;
    if (sys === RING?.id && Array.isArray(opts.loopRing)) {
      for (const [ref, list] of Object.entries(rawOf)) if (list.length === 2 && list.every((r) => usable.includes(r))) slotsOf[ref] = list;
      orient = loopOrientation(Object.fromEntries(Object.entries(slotsOf).map(([k, v]) => [k, [v[0].min, v[1].min]])), opts.loopRing);
    }
    systems[sys] = { ageSec, rows: usable.length, zeroRatio, ok: !reason, reason, ...(sys === RING?.id ? { firstDir: orient?.firstDir ?? null } : {}) };
    if (reason) continue;
    // 每站：一般系統每個終點只留最近一班；環狀系統沒有方向資訊，留最近兩班
    const per = {};
    for (const r of usable) (per[r.station] ||= []).push(r);
    for (const [ref, list] of Object.entries(per)) {
      list.sort((a, b) => a.min - b.min);
      const keep = [];
      const seen = new Set();
      for (const r of list) {
        if (sys === RING?.id) {
          if (keep.length < 2) keep.push({ line: LOOP_LINE, toward: "", dir: "", min: r.min });
        } else if (!seen.has(r.dest)) {
          seen.add(r.dest);
          keep.push({ line: r.line, toward: r.destName || "", min: r.min });
        }
      }
      // 已判定方向且該站兩列都可用：兩列各帶自己的方向
      if (sys === RING?.id && orient?.firstDir && slotsOf[ref]) {
        const other = orient.firstDir === "cw" ? "ccw" : "cw";
        byStation[ref] = slotsOf[ref].map((r, i) => ({ line: LOOP_LINE, toward: "", dir: i === 0 ? orient.firstDir : other, min: r.min }));
      } else byStation[ref] = keep;
    }
  }
  if (!any && json.arrivals && typeof json.arrivals === "object") {
    // 只有 Worker 已轉好的 arrivals：沒有系統層級資訊，年齡只能用 updated
    for (const [ref, list] of Object.entries(json.arrivals)) {
      if (!Array.isArray(list)) continue;
      const keep = list.filter((a) => a && isNum(a.wait) && a.wait >= 0).map((a) => ({ line: a.line, toward: a.toward || "", min: Math.round(a.wait / 60) }));
      if (keep.length) byStation[ref] = keep;
    }
    for (const sys of Object.keys(SYSTEM_LINES)) systems[sys] = { ageSec: 0, rows: Object.keys(byStation).length, zeroRatio: 0, ok: true, reason: "" };
    any = true;
  }
  if (!any) return null;
  return { receivedAt, serverUpdated: json.updated, systems, byStation };
}

// 環狀系統兩列的行駛方向：slots = {站號: [第一列 min, 第二列 min]}，ring = 順行站序（環狀，最後一站接回第一站）。
// 每站次看相鄰站：逆行的班車先經過站號較大的鄰站（鄰站 min 在 0 至 LOOP_HOP_MAX_MIN 之間且不大於本站），順行的班車先經過站號較小的鄰站。
// 第一列符合逆行（或第二列符合順行）而不符合反向者算「正常」一票，反之算「相反」一票；兩種都符合或都不符合的站次不計票。
// 回傳 {firstDir: "ccw" | "cw" | null, normal, reversed}：票數太少、一邊不夠多或反向票偏多就是 null（不標方向）。
export function loopOrientation(slots, ring) {
  let normal = 0;
  let reversed = 0;
  const n = Array.isArray(ring) ? ring.length : 0;
  if (n < 3 || !slots || typeof slots !== "object") return { firstDir: null, normal, reversed };
  const hop = (nb, v) => isNum(nb) && isNum(v) && nb >= v - LOOP_HOP_MAX_MIN && nb <= v;
  for (let i = 0; i < n; i++) {
    const c = slots[ring[i]];
    const prev = slots[ring[(i + n - 1) % n]];
    const next = slots[ring[(i + 1) % n]];
    if (!c || !prev || !next) continue;
    const s0ccw = hop(next[0], c[0]);
    const s0cw = hop(prev[0], c[0]);
    const s1ccw = hop(next[1], c[1]);
    const s1cw = hop(prev[1], c[1]);
    const a = (s0ccw && !s0cw) || (s1cw && !s1ccw);
    const b = (s0cw && !s0ccw) || (s1ccw && !s1cw);
    if (a && !b) normal++;
    else if (b && !a) reversed++;
  }
  const votes = normal + reversed;
  if (votes < LOOP_MIN_VOTES) return { firstDir: null, normal, reversed };
  if (reversed <= LOOP_MAX_MINORITY && normal / votes >= LOOP_VOTE_RATIO) return { firstDir: "ccw", normal, reversed };
  if (normal <= LOOP_MAX_MINORITY && reversed / votes >= LOOP_VOTE_RATIO) return { firstDir: "cw", normal, reversed };
  return { firstDir: null, normal, reversed };
}

// 該系統此刻是否在班表營運時段內：有任一班在線，或首班車在 marginSec 內發車（以各方向第一站的下一班計）。
// tt = buildTimetable 的結果；trainsAt、arrivalsAt 由呼叫端傳入（維持本檔只 import 城市設定 city.js）
export function systemInService(tt, sys, clock, trainsAt, arrivalsAt, marginSec = SERVICE_MARGIN_SEC) {
  const lines = SYSTEM_LINES[sys];
  if (!tt || !lines) return true;
  if (trainsAt(tt, clock).some((t) => lines.includes(t.line))) return true;
  for (const id of lines) {
    for (const dir of tt.lines[id].dirs) {
      if (arrivalsAt(tt, dir.order[0], clock).some((a) => a.line === id && a.wait <= marginSec)) return true;
    }
  }
  return false;
}

// 該站在 now（Date.now()）時是否有可用的即時資料；inService（選用）：(系統代號) => 是否在營運時段
export function liveUsable(parsed, ref, now, inService) {
  if (!parsed) return false;
  if (inService && !inService(SYSTEM_OF(ref))) return false;
  const sys = parsed.systems[SYSTEM_OF(ref)];
  if (!sys || !sys.ok) return false;
  const age = sys.ageSec + Math.max(0, (now - parsed.receivedAt) / 1000);
  if (age > LIVE_STALE_SEC) return false;
  return !!parsed.byStation[ref]?.length;
}

// 轉成與 transit-core.js arrivalsAt 相同欄位的陣列（多一個 live: true）；收到後經過的秒數從預估扣掉，進站（min = 0）維持停靠中。
// clockSec = 現在的當地秒數，用來補 at
export function liveArrivals(parsed, ref, now, clockSec, inService) {
  if (!liveUsable(parsed, ref, now, inService)) return null;
  const elapsed = Math.max(0, (now - parsed.receivedAt) / 1000);
  return parsed.byStation[ref]
    .map((a) => {
      const dwelling = a.min === 0;
      const wait = dwelling ? 0 : Math.max(60, a.min * 60 - elapsed);
      return { line: a.line, dir: a.dir ?? "", label: "", toward: a.toward, wait, dwelling, at: clockSec + wait, live: true };
    })
    .sort((x, y) => x.wait - y.wait);
}

// 本機開發位址：Worker 的 CORS 不放行，預設不連線
export function isLocalHost(hostname) {
  const h = hostname || "";
  return h === "" || h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
}
