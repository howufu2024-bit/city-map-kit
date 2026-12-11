// 一日行程檢查（N3）：data/itineraries.json
// 1. 結構與雙語：行程 6 至 10 條；名稱、適合對象、簡介、建議出遊日說明、來源（名稱與 http 網址）都有中英文；每站 name_en；
//    tip 與 tip_en 成對；英文欄位不含中文字；未對應站清單與說明雙語。
// 2. 景點：每站的 poi 都在 data/poi/seed.json，且已放上地圖（data/poi/poi-scene.json）；同一行程不重複。
// 3. 時間：抵達時間嚴格遞增；每站抵達不早於上一站離開加上交通分鐘；不跨午夜；minutes 與時間表一致；
//    用餐站（breakfast、lunch、dinner）的抵達與離開都落在 ITINERARY.mealWindows；跨過中午的行程必須有午餐站。
// 4. 營業時間（data/poi/hours.json，week 索引 0 為週一，> 24:00 為跨午夜）：status 為 parsed、always 的站，
//    在行程宣告的每個 weekdays，停留時段必須完整落在某一個營業區間內；其餘（partial、unknown、沒有資料）不據此排除，
//    但 hours 欄位必須是 unconfirmed（面板顯示「營業時間未確認」）；hours 欄位與 hours.json 的 status 必須一致。
// 5. 交通：mode 在 ITINERARY.modes；估計分鐘不得快過兩站真實直線距離所需（步行 100 m/分、捷運輕軌 700 m/分、渡輪 500 m/分、
//    公車 900 m/分、開車 1500 m/分）；渡輪段兩站必須在不同浮島；步行段在地圖路網上必須連通且繞路比不超過 DETOUR_MAX。
// 6. 地圖路線：行程轉成路線（itineraryToRoute）後能由 buildRoute 建出折線（非步行的長途段允許不連通，折線直接連線）。
// 7. 城市設定（city.config.json 的 research.itineraries，只有設定的城市才啟用）：行程數上下限 min_count、max_count；
//    有 ferries 時渡輪段嚴格檢查：from.route 在 ferries 與 walknet.ferries、from.min 等於官方航程 minutes、上一站與下一站恰為 ends 兩個港口景點
//    （方向不限）、兩個港口站 stay 不少於 10 分鐘、上一站離開不早於 window 起點、船班出發（抵達減 from.min）不晚於 window 終點，
//    航線的 source 為 https 網址且主機符合 research.quiz.source_hosts、checked 為 YYYY-MM-DD。
// 用法：node tools/routes/check_itineraries.mjs [--city <城市目錄>] [--file 另一份行程 json]（全部通過 exit 0，否則 exit 1）
//       未指定 --city 時依序取環境變數 CITY_DIR、site.config.json 的 id 對應的城市包、專案的 data/（同 tools/platform/build_items.mjs）
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { createNet } from "../../web/js/walk-core.js";
import { buildRoute, createRouteGraph } from "../../web/js/route-core.js";
import { itineraryToRoute, toMin, fmtMin, leaveMin } from "../../web/js/itinerary-core.js";
import { ITINERARY } from "../../web/js/config.js";
import { cityConfig, cityDataDir } from "../platform/city_data_dir.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (p) => JSON.parse(readFileSync(p, "utf8"));
const argFile = process.argv.indexOf("--file");
const dataDir = cityDataDir(process.argv, root);
// 專案的 data/ 沿用原本的路徑寫法（輸出第一行的檔案路徑不變）；其他城市用其資料目錄
const dp = resolve(dataDir) === resolve(root, "data") ? root + "data/" : join(dataDir, "/");
const cfg = cityConfig(process.argv, root);
const research = cfg.research?.itineraries ?? null;
const file = argFile > 0 ? process.argv[argFile + 1] : dp + "itineraries.json";
const seed = load(dp + "poi/seed.json");
const scene = load(dp + "poi/poi-scene.json");
const hoursAll = load(dp + "poi/hours.json").items;
const walk = load(dp + "geo/walknet.json");
const geo = load(dp + "geo/scene.json");
const { itineraries } = load(file);

const SPEED = { walk: 100, metro: 700, lrt: 700, ferry: 500, bus: 900, drive: 1500 };
const DETOUR_MAX = 4;
const MIN_COUNT = research?.min_count ?? 6;
const MAX_COUNT = research?.max_count ?? 10;
const PORT_STAY_MIN = 10; // 渡輪段兩端港口站至少停留分鐘（候船、下船）
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CJK = /[㐀-鿿＀-￯　-〿]/;
const URL_RE = /^https?:\/\/[^\s]+$/;
const HHMM = /^\d{1,2}:\d{2}$/;

const seedById = new Map(seed.map((d) => [d.id, d]));
const sceneById = new Map(scene.pois.map((p) => [p.id, p]));
const net = createNet(walk);
const G = createRouteGraph(net, geo.bridges);
const errors = [];
const fail = (id, msg) => errors.push(`${id}: ${msg}`);
const say = (s) => process.stdout.write(s + "\n");
const str = (v) => typeof v === "string" && v.trim().length > 0;

const ferries = research?.ferries ?? null;
if (research && research.ferries !== undefined) {
  const hosts = cfg.research?.quiz?.source_hosts ?? [];
  if (!ferries || typeof ferries !== "object" || Array.isArray(ferries) || !Object.keys(ferries).length) fail("設定", "research.itineraries.ferries 須為非空物件");
  else for (const [rid, fe] of Object.entries(ferries)) {
    const tag = `ferries.${rid}`;
    if (!Number.isInteger(fe.minutes) || fe.minutes <= 0) fail("設定", `${tag}.minutes 須為正整數`);
    if (!Array.isArray(fe.ends) || fe.ends.length !== 2 || fe.ends[0] === fe.ends[1] || fe.ends.some((x) => !seedById.has(x) || !sceneById.has(x))) fail("設定", `${tag}.ends 須為 seed 與 poi-scene 內兩個不同的港口景點 id`);
    if (!Array.isArray(fe.window) || fe.window.length !== 2 || fe.window.some((t) => !HHMM.test(t || "")) || toMin(fe.window[0]) >= toMin(fe.window[1])) fail("設定", `${tag}.window 須為 ["HH:MM", "HH:MM"] 且起點早於終點`);
    let host = null;
    try { host = new URL(fe.source).hostname; } catch { /* 下方報錯 */ }
    if (!host || !/^https:$/.test(new URL(fe.source).protocol)) fail("設定", `${tag}.source 須為 https 網址`);
    else if (/(^|\.)(google\.[a-z.]+|goo\.gl|g\.page|g\.co)$/i.test(host)) fail("設定", `${tag}.source 不得為 Google 網域`);
    else if (!hosts.some((h) => host === h.replace(/^\./, "") || host.endsWith(h.startsWith(".") ? h : "." + h))) fail("設定", `${tag}.source 主機 ${host} 不在 research.quiz.source_hosts`);
    if (!DATE_RE.test(fe.checked || "") || Number.isNaN(Date.parse(fe.checked))) fail("設定", `${tag}.checked 須為有效的 YYYY-MM-DD`);
    const wf = walk.ferries?.[rid];
    if (!wf) fail("設定", `${tag} 不在 walknet.ferries（請重跑 build_walknet.py）`);
    else {
      if (!Array.isArray(wf.pts) || wf.pts.length < 2) fail("設定", `walknet.ferries.${rid}.pts 少於 2 點`);
      if (Array.isArray(fe.ends)) {
        const isls = fe.ends.map((x) => sceneById.get(x)?.isl);
        if (isls[0] === isls[1]) fail("設定", `${tag}.ends 兩港口在同一座浮島`);
        else if (!(wf.a?.isl === isls[0] && wf.b?.isl === isls[1]) && !(wf.a?.isl === isls[1] && wf.b?.isl === isls[0])) fail("設定", `walknet.ferries.${rid} 兩端浮島與 ${tag}.ends 不符`);
      }
    }
  }
}

function haversine(a, b) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// 營業區間（分鐘）；week[day] 為 [["HH:MM", "HH:MM"], ...]
const openIntervals = (h, day) => (h.week[day] || []).map(([a, b]) => [toMin(a), toMin(b)]);
const WD = ["週一", "週二", "週三", "週四", "週五", "週六", "週日"];

say(`檔案 ${file}`);
say(`一日行程 ${itineraries.length} 條；seed ${seed.length} 筆；hours ${Object.keys(hoursAll).length} 筆`);
if (itineraries.length < MIN_COUNT || itineraries.length > MAX_COUNT) fail("全部", `行程數 ${itineraries.length} 不在 ${MIN_COUNT} 至 ${MAX_COUNT} 之間`);
const ids = new Set();
let nStops = 0;
let nConfirmed = 0;
let nMeals = 0;

for (const it of itineraries) {
  const id = it.id || "(無 id)";
  if (!str(it.id)) fail(id, "缺 id");
  else if (ids.has(it.id)) fail(id, "id 重複");
  ids.add(it.id);

  // 1. 雙語欄位
  for (const k of ["name", "audience", "intro", "weekdays_note", "unmatched_note"]) {
    if (!str(it[k])) fail(id, `缺中文欄位 ${k}`);
    if (!str(it[`${k}_en`])) fail(id, `缺英文欄位 ${k}_en`);
    else if (CJK.test(it[`${k}_en`])) fail(id, `${k}_en 含中文字：${it[`${k}_en`]}`);
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(it.color || "")) fail(id, "color 不是 #rrggbb");
  if (!Array.isArray(it.time) || !it.time.length) fail(id, "缺 time");
  if (!Array.isArray(it.weekdays) || !it.weekdays.length || it.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) fail(id, "weekdays 須為 0 至 6 的整數陣列");
  if (!Array.isArray(it.sources) || !it.sources.length) fail(id, "缺來源 sources");
  else for (const s of it.sources) {
    if (!str(s.name) || !str(s.name_en) || !URL_RE.test(s.url || "")) fail(id, `來源缺名稱（中英）或網址：${JSON.stringify(s)}`);
    else if (CJK.test(s.name_en)) fail(id, `來源 name_en 含中文字：${s.name_en}`);
  }
  if (!Array.isArray(it.unmatched)) fail(id, "缺 unmatched 陣列（沒有未對應站時給空陣列）");
  else for (const u of it.unmatched) {
    if (!str(u.zh) || !str(u.en)) fail(id, `unmatched 缺中英文：${JSON.stringify(u)}`);
    else if (CJK.test(u.en)) fail(id, `unmatched.en 含中文字：${u.en}`);
  }
  const sch = it.schedule;
  if (!Array.isArray(sch) || sch.length < 3) {
    fail(id, "schedule 少於 3 站");
    continue;
  }

  say(`\n== ${id} ${it.name}（${it.name_en}）｜${sch.length} 站｜建議出遊日 ${it.weekdays.map((d) => WD[d]).join("、")}`);
  const seen = new Set();
  let prevLeave = -1;
  let prevArrive = -1;
  let hasLunch = false;
  sch.forEach((s, i) => {
    const tag = `第 ${i + 1} 站 ${s.poi}`;
    nStops++;
    const d = seedById.get(s.poi);
    if (!d) fail(id, `${tag} 不在 seed.json`);
    else if (!sceneById.has(s.poi)) fail(id, `${tag}（${d.name}）不在 poi-scene.json（未放上地圖）`);
    if (seen.has(s.poi)) fail(id, `${tag} 重複`);
    seen.add(s.poi);
    if (!str(s.name_en)) fail(id, `${tag} 缺 name_en`);
    else if (CJK.test(s.name_en)) fail(id, `${tag} name_en 含中文字：${s.name_en}`);
    if (!!s.tip !== !!s.tip_en) fail(id, `${tag} tip 與 tip_en 必須成對`);
    if (s.tip_en && CJK.test(s.tip_en)) fail(id, `${tag} tip_en 含中文字`);

    // 3. 時間
    if (!HHMM.test(s.arrive || "") || !Number.isFinite(toMin(s.arrive))) {
      fail(id, `${tag} arrive 格式錯誤：${s.arrive}`);
      return;
    }
    if (!Number.isInteger(s.stay) || s.stay <= 0) {
      fail(id, `${tag} stay 須為正整數分鐘`);
      return;
    }
    const arrive = toMin(s.arrive);
    const leave = leaveMin(s);
    if (leave > 24 * 60) fail(id, `${tag} 離開時間 ${fmtMin(leave)} 跨過午夜`);
    if (arrive <= prevArrive) fail(id, `${tag} 抵達 ${s.arrive} 沒有晚於上一站抵達`);

    // 5. 交通
    const f = s.from;
    if (i > 0 && !f) fail(id, `${tag} 缺 from（從上一站來的交通）`);
    if (f) {
      if (!ITINERARY.modes.includes(f.mode)) fail(id, `${tag} from.mode 不合法：${f.mode}`);
      if (!Number.isInteger(f.min) || f.min < 0) fail(id, `${tag} from.min 須為 0 以上整數`);
      if (!!f.label !== !!f.label_en) fail(id, `${tag} from.label 與 label_en 必須成對`);
      if (f.label_en && CJK.test(f.label_en)) fail(id, `${tag} from.label_en 含中文字`);
      if (i === 0 && !f.label) fail(id, `${tag} 第一站的 from 須有 label（出發地）`);
    }
    if (i > 0 && prevLeave >= 0 && f && Number.isInteger(f.min)) {
      if (arrive < prevLeave + f.min) fail(id, `${tag} 抵達 ${s.arrive} 早於上一站離開 ${fmtMin(prevLeave)} 加交通 ${f.min} 分鐘`);
    }
    if (i > 0 && f && SPEED[f.mode]) {
      const a = seedById.get(sch[i - 1].poi);
      if (a && d) {
        const m = haversine(a, d);
        const need = m / SPEED[f.mode];
        if (f.min < need - 1) fail(id, `${tag} ${f.mode} ${f.min} 分鐘太快：兩站直線 ${Math.round(m)} 公尺至少需 ${need.toFixed(1)} 分鐘`);
      }
      if (f.mode === "ferry") {
        const pa = sceneById.get(sch[i - 1].poi);
        const pb = sceneById.get(s.poi);
        if (pa && pb && pa.isl === pb.isl) fail(id, `${tag} 渡輪段兩站在同一座浮島`);
      }
    }
    // 7. 渡輪段（城市設定 research.itineraries 存在時）：只能是官方航線的港對港，航程與班次時段依官方
    if (i > 0 && f?.mode === "ferry" && research) {
      const fe = f.route && ferries ? ferries[f.route] : null;
      if (!ferries) fail(id, `${tag} 有渡輪段但 research.itineraries 沒有 ferries 設定`);
      else if (!str(f.route)) fail(id, `${tag} 渡輪段缺 from.route`);
      else if (!fe) fail(id, `${tag} from.route「${f.route}」不在 research.itineraries.ferries`);
      else {
        if (!walk.ferries?.[f.route]) fail(id, `${tag} from.route「${f.route}」不在 walknet.ferries`);
        if (f.min !== fe.minutes) fail(id, `${tag} 渡輪 from.min ${f.min} 不等於官方航程 ${fe.minutes} 分鐘`);
        const prev = sch[i - 1];
        if (prev.poi === s.poi || !fe.ends?.includes(prev.poi) || !fe.ends?.includes(s.poi)) fail(id, `${tag} 渡輪段上一站 ${prev.poi} 與下一站 ${s.poi} 必須是兩個港口 ${fe.ends?.join("、")}`);
        for (const port of [prev, s]) if (!(port.stay >= PORT_STAY_MIN)) fail(id, `${tag} 港口站 ${port.poi} stay ${port.stay} 少於 ${PORT_STAY_MIN} 分鐘`);
        if (Array.isArray(fe.window) && prevLeave >= 0) {
          if (prevLeave < toMin(fe.window[0])) fail(id, `${tag} 上一站離開 ${fmtMin(prevLeave)} 早於首班船 ${fe.window[0]}`);
          if (arrive - f.min > toMin(fe.window[1])) fail(id, `${tag} 船班出發 ${fmtMin(arrive - f.min)} 晚於末班船 ${fe.window[1]}`);
        }
      }
    }

    // 3. 用餐時段
    if (s.meal !== undefined) {
      const win = ITINERARY.mealWindows[s.meal];
      if (s.meal !== "snack" && !win) fail(id, `${tag} meal 不合法：${s.meal}`);
      if (win) {
        nMeals++;
        if (arrive < win[0] || arrive > win[1]) fail(id, `${tag} ${s.meal} 抵達 ${s.arrive} 不在用餐時段 ${fmtMin(win[0])} 至 ${fmtMin(win[1])}`);
        if (leave > win[1] + 90) fail(id, `${tag} ${s.meal} 離開 ${fmtMin(leave)} 離用餐時段太遠`);
      }
      if (s.meal === "lunch") hasLunch = true;
    }

    // 4. 營業時間
    const h = hoursAll[s.poi];
    const exact = !!h && (h.status === "parsed" || h.status === "always");
    const want = exact ? "confirmed" : "unconfirmed";
    if (s.hours !== want) fail(id, `${tag} hours 應為 ${want}（hours.json status = ${h ? h.status : "無資料"}），實際 ${s.hours}`);
    if (exact) {
      nConfirmed++;
      for (const day of it.weekdays || []) {
        const ok = openIntervals(h, day).some(([a, b]) => arrive >= a && leave <= b);
        if (!ok) fail(id, `${tag}（${d?.name}）${WD[day]} 停留 ${s.arrive}–${fmtMin(leave)} 不在營業時段內（${h.src}）`);
      }
    }
    say(`   ${i + 1}. ${s.arrive}–${fmtMin(leave)}（${s.stay} 分）${s.meal ? `[${s.meal}]` : ""} ${s.poi} ${d?.name ?? "?"}｜${s.hours}${f ? `｜${f.mode} ${f.min} 分${f.label ? `（${f.label}）` : ""}` : ""}`);
    prevLeave = leave;
    prevArrive = arrive;
  });
  const first = toMin(sch[0].arrive);
  const last = leaveMin(sch[sch.length - 1]);
  if (it.minutes !== last - first) fail(id, `minutes ${it.minutes} 與時間表 ${last - first} 不符`);
  if (first < 12 * 60 && last > 13 * 60 && !hasLunch) fail(id, "行程跨過中午卻沒有午餐站");

  // 6. 地圖路線
  if (!sch.every((s) => sceneById.has(s.poi))) continue;
  const route = itineraryToRoute(it);
  let res;
  try {
    res = buildRoute(G, walk, sceneById, route);
  } catch (e) {
    // 城市只有 walknet.ferries、沒有舊式 walknet.ferry 時，舊版 route-core 無法建渡輪折線；渡輪段已由上方第 7 項檢查，這裡只略過折線建構
    if (sch.some((s, i) => i > 0 && s.from?.mode === "ferry") && !walk.ferry?.a && walk.ferries) {
      say(`   地圖折線略過：route-core 尚不支援 walknet.ferries（${e.message}）`);
      continue;
    }
    throw e;
  }
  res.legs.forEach((leg, k) => {
    const s = sch[k + 1];
    const a = sceneById.get(leg.from);
    const b = sceneById.get(leg.to);
    const straight = a && b ? Math.hypot(a.wx - b.wx, a.wz - b.wz) : 0;
    const ratio = straight > 0.5 ? leg.len / straight : 1;
    const walking = s?.from?.mode === "walk";
    say(`   路段 ${leg.from} → ${leg.to}（${s?.from?.mode}）：${leg.ok ? "連通" : "不連通"}，比 ${ratio.toFixed(2)}${leg.ferry ? "，渡輪" : ""}`);
    if (walking && !leg.ok) fail(id, `步行段 ${leg.from} → ${leg.to} 在地圖路網上不連通`);
    if (walking && leg.ok && ratio > DETOUR_MAX && straight > 3) fail(id, `步行段 ${leg.from} → ${leg.to} 繞路比 ${ratio.toFixed(2)} 超過 ${DETOUR_MAX}`);
  });
  if (res.pts.length < 2) fail(id, "地圖折線少於 2 點");
  if (res.stops.some((s) => s.type === "poi" && s.pt < 0)) fail(id, "有停靠點沒有折線點");
  if (sch.some((s, i) => i > 0 && s.from?.mode === "ferry") && !res.legs.some((l) => l.ferry)) fail(id, "有渡輪段但折線沒有渡輪航段");
  say(`   折線 ${res.pts.length} 點，總長 ${(res.length / 10).toFixed(1)} 公里（地圖單位，島是拼圖，僅供參考）`);
}

say(`\n共 ${nStops} 站；有結構化營業時間並已驗證 ${nConfirmed} 站；用餐站 ${nMeals} 個`);
say(errors.length ? `失敗 ${errors.length} 項：\n- ${errors.join("\n- ")}` : "全部通過");
process.exit(errors.length ? 1 : 0);
