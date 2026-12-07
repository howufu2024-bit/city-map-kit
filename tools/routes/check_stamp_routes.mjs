// 集章主題路線檢查（S4）：data/stamp-routes.json
// 1. 路線 id：格式 [a-z0-9-]{1,40}、不重複、不與一日行程（data/itineraries.json）及推薦路線（data/routes.json）的 id 衝突
//    （衝突會讓進度與完成紀錄、雲端同步的 visit_routes 互相覆蓋）。
// 2. 雙語：name、intro、weekdays_note、notes 都有中英文；英文欄位不含中文字；notes 與 notes_en 筆數相同；每站 note 與 note_en 成對。
// 3. 景點：每站的 poi 都在 data/poi/seed.json（有座標才能到場蓋章），且已放上地圖（data/poi/poi-scene.json）；同一路線不重複。
// 4. 時間：time 為 HH:MM 且嚴格遞增、minutes 為正整數；每站抵達不早於上一站離開加上 from.min（交通分鐘）；不跨午夜。
// 5. 交通：第二站起必須有 from.mode（在 ITINERARY.modes）與 from.min（正整數）；from.note 與 from.note_en 成對。
// 6. weekdays：0 至 6 的不重複整數（0 為週一）。
// 用法：node tools/routes/check_stamp_routes.mjs [--file 另一份 json]（全部通過 exit 0，否則 exit 1）；函式 checkStampRoutes 供測試以變異資料驗證。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { toMin } from "../../web/js/itinerary-core.js";
import { ITINERARY } from "../../web/js/config.js";

const CJK = /[㐀-鿿＀-￯　-〿]/;
const ROUTE_ID = /^[a-z0-9-]{1,40}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const str = (v) => typeof v === "string" && v.trim().length > 0;
const posInt = (v) => Number.isInteger(v) && v > 0;

// doc：{ routes: [...] }；ctx：{ seedIds: Set、sceneIds: Set（可省略）、takenIds: Set（一日行程與推薦路線的 id） }。回傳錯誤字串陣列
export function checkStampRoutes(doc, ctx) {
  const errors = [];
  const list = Array.isArray(doc?.routes) ? doc.routes : null;
  if (!list || !list.length) return ["routes 必須是非空陣列"];
  const seen = new Set();
  for (const [ri, r] of list.entries()) {
    const id = typeof r?.id === "string" ? r.id : `#${ri}`;
    const fail = (msg) => errors.push(`${id}: ${msg}`);
    if (!r || typeof r !== "object") {
      fail("路線不是物件");
      continue;
    }
    if (!ROUTE_ID.test(id)) fail("id 格式必須是 [a-z0-9-]{1,40}");
    if (seen.has(id)) fail("id 重複");
    seen.add(id);
    if (ctx.takenIds?.has(id)) fail("id 與一日行程或推薦路線衝突");
    for (const k of ["name", "name_en", "intro", "intro_en", "weekdays_note", "weekdays_note_en"]) if (!str(r[k])) fail(`${k} 缺少`);
    for (const k of ["name_en", "intro_en", "weekdays_note_en"]) if (str(r[k]) && CJK.test(r[k])) fail(`${k} 含中文字`);
    if (str(r.name) && !CJK.test(r.name)) fail("name 應為中文");
    if (!COLOR.test(r.color ?? "")) fail("color 必須是 #rrggbb");
    if (!Array.isArray(r.weekdays) || !r.weekdays.length || r.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || new Set(r.weekdays).size !== r.weekdays.length) fail("weekdays 必須是 0 至 6 的不重複整數陣列");
    if (!Array.isArray(r.notes) || !Array.isArray(r.notes_en) || r.notes.length !== r.notes_en.length) fail("notes 與 notes_en 必須是筆數相同的陣列");
    else {
      r.notes.forEach((n, i) => {
        if (!str(n) || !str(r.notes_en[i])) fail(`notes[${i}] 中英文都要有內容`);
        else if (CJK.test(r.notes_en[i])) fail(`notes_en[${i}] 含中文字`);
      });
    }
    const sch = r.schedule;
    if (!Array.isArray(sch) || sch.length < 3) {
      fail("schedule 至少 3 站");
      continue;
    }
    const pois = new Set();
    let prevEnd = null;
    sch.forEach((s, i) => {
      const at = `第 ${i + 1} 站`;
      if (!s || typeof s !== "object") return fail(`${at} 不是物件`);
      if (!str(s.poi)) fail(`${at} 缺 poi`);
      else {
        if (!ctx.seedIds.has(s.poi)) fail(`${at} 的 poi ${s.poi} 不在 data/poi/seed.json`);
        else if (ctx.sceneIds && !ctx.sceneIds.has(s.poi)) fail(`${at} 的 poi ${s.poi} 沒有放上地圖（poi-scene.json）`);
        if (pois.has(s.poi)) fail(`${at} 的 poi ${s.poi} 重複`);
        pois.add(s.poi);
      }
      if (!str(s.note) || !str(s.note_en)) fail(`${at} 的 note 與 note_en 都要有內容`);
      else if (CJK.test(s.note_en)) fail(`${at} 的 note_en 含中文字`);
      if (s.name_en !== undefined && (!str(s.name_en) || CJK.test(s.name_en))) fail(`${at} 的 name_en 不可為空或含中文字`);
      const t = toMin(s.time);
      if (!Number.isFinite(t)) fail(`${at} 的 time 必須是 HH:MM`);
      if (!posInt(s.minutes)) fail(`${at} 的 minutes 必須是正整數`);
      let move = 0;
      if (i > 0) {
        const f = s.from;
        if (!f || typeof f !== "object") fail(`${at} 缺 from（交通）`);
        else {
          if (!ITINERARY.modes.includes(f.mode)) fail(`${at} 的 from.mode 不在 ${ITINERARY.modes.join("、")}`);
          if (!posInt(f.min)) fail(`${at} 的 from.min 必須是正整數`);
          else move = f.min;
          if ((f.note === undefined) !== (f.note_en === undefined)) fail(`${at} 的 from.note 與 from.note_en 必須成對`);
          if (f.note_en !== undefined && (!str(f.note_en) || CJK.test(f.note_en))) fail(`${at} 的 from.note_en 不可為空或含中文字`);
        }
      }
      if (Number.isFinite(t) && posInt(s.minutes)) {
        if (prevEnd !== null && t < prevEnd + move) fail(`${at} 抵達 ${s.time} 早於上一站離開加交通（${prevEnd + move} 分鐘）`);
        if (t + s.minutes > 24 * 60) fail(`${at} 跨午夜`);
        prevEnd = t + s.minutes;
      }
    });
  }
  return errors;
}

// 由檔案讀入真實資料的檢查（命令列用）
export function loadAndCheck(file, root) {
  const load = (p) => JSON.parse(readFileSync(p, "utf8"));
  const doc = load(file);
  const seed = load(root + "data/poi/seed.json");
  const scene = load(root + "data/poi/poi-scene.json");
  const taken = new Set([...load(root + "data/itineraries.json").itineraries.map((i) => i.id), ...load(root + "data/routes.json").routes.map((r) => r.id)]);
  return { doc, errors: checkStampRoutes(doc, { seedIds: new Set(seed.map((d) => d.id)), sceneIds: new Set(scene.pois.map((p) => p.id)), takenIds: taken }) };
}

if (process.argv[1]?.endsWith("check_stamp_routes.mjs")) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const argFile = process.argv.indexOf("--file");
  const file = argFile > 0 ? process.argv[argFile + 1] : root + "data/stamp-routes.json";
  const { doc, errors } = loadAndCheck(file, root);
  if (errors.length) {
    process.stdout.write(errors.map((e) => `失敗：${e}`).join("\n") + `\n未通過（${errors.length} 項）\n`);
    process.exit(1);
  }
  process.stdout.write(`主題路線 ${doc.routes.length} 條、共 ${doc.routes.reduce((n, r) => n + r.schedule.length, 0)} 站，檢查通過\n`);
}
