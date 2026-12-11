// 故意失敗測試：對 data/itineraries.json 做 15 種破壞（寫成暫存檔，不動原檔），確認 check_itineraries.mjs 都 exit 1 且訊息指出對的原因。
// 另以合成的馬祖行程（福澳港 → 渡輪 nb → 白沙港 → 芹壁聚落，--city cities/matsu --file <暫存檔>）測城市設定 research.itineraries：1 個正例、10 個反例。
// 用法：node tools/routes/test_check_itineraries.mjs（全部被抓到 exit 0，有漏網 exit 1）
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const tmp = join(mkdtempSync(join(tmpdir(), "kh-itin-")), "mut.json");
const base = JSON.parse(readFileSync(root + "data/itineraries.json", "utf8"));
const byId = (d, id) => d.itineraries.find((x) => x.id === id);
const cases = [
  ["景點 id 不存在", (d) => (byId(d, "day-yancheng").schedule[2].poi = "kh-9999"), "不在 seed.json"],
  ["時間重疊（上一站還沒離開）", (d) => (byId(d, "day-yancheng").schedule[3].arrive = "12:00"), "早於上一站離開"],
  ["時間倒退", (d) => (byId(d, "day-classic").schedule[4].arrive = "09:10"), "沒有晚於上一站抵達"],
  ["午餐排在 09:00（用餐時段外）", (d) => (byId(d, "day-yancheng").schedule[2].arrive = "09:00"), "不在用餐時段"],
  ["營業時間外（駁二 19:30 之後）", (d) => { const s = byId(d, "day-yancheng").schedule[3]; s.arrive = "19:30"; s.stay = 80; }, "不在營業時段內"],
  ["出遊日包含公休日（鴨肉珍週二休）", (d) => byId(d, "day-yancheng").weekdays.push(1), "不在營業時段內"],
  ["缺英文欄位 intro_en", (d) => delete byId(d, "day-qijin").intro_en, "缺英文欄位 intro_en"],
  ["英文欄位含中文字", (d) => (byId(d, "day-qijin").schedule[0].name_en = "旗後燈塔"), "name_en 含中文字"],
  ["來源網址不合法", (d) => (byId(d, "day-fgs").sources[0].url = "not-a-url"), "來源缺名稱"],
  // 旗後燈塔的 hours.json 已是 parsed（2026-11 以 Google 地圖查證補入），標記改成 unconfirmed 才與 hours.json 不符
  ["hours 標記與 hours.json 不符", (d) => (byId(d, "day-qijin").schedule[0].hours = "unconfirmed"), "hours 應為 confirmed"],
  ["交通估計太快（步行 1.5 公里 2 分鐘）", (d) => (byId(d, "day-qijin").schedule[2].from.min = 2), "太快"],
  ["渡輪段兩站同島", (d) => (byId(d, "day-qijin").schedule[1].from.mode = "ferry"), "渡輪段兩站在同一座浮島"],
  ["跨過中午卻沒有午餐站", (d) => delete byId(d, "day-qijin").schedule[4].meal, "沒有午餐站"],
  ["tip 缺英文", (d) => delete byId(d, "day-qijin").schedule[2].tip_en, "tip 與 tip_en 必須成對"],
  ["行程少於 6 條", (d) => (d.itineraries = d.itineraries.slice(0, 4)), "行程數"],
];
let bad = 0;
for (const [name, mut, expect] of cases) {
  const d = JSON.parse(JSON.stringify(base));
  mut(d);
  writeFileSync(tmp, JSON.stringify(d));
  const r = spawnSync("node", [root + "tools/routes/check_itineraries.mjs", "--file", tmp], { encoding: "utf8" });
  const ok = r.status === 1 && r.stdout.includes(expect);
  if (!ok) bad++;
  const line = r.stdout.split("\n").find((l) => l.startsWith("- ") && l.includes(expect)) ?? "(沒找到預期訊息)";
  console.log(`${ok ? "PASS" : "FAIL"} exit=${r.status} ${name}\n     ${line.slice(0, 150)}`);
}

// ── 馬祖（research.itineraries：行程數 1 至 4、渡輪段港對港）──
const mz = (poi, arrive, stay, name_en, from, extra = {}) => ({ poi, arrive, stay, name_en, from, hours: "unconfirmed", ...extra });
const mzBase = {
  itineraries: [
    {
      id: "day-test-nangan-beigan",
      name: "測試跳島行程", name_en: "Test island hop",
      audience: "測試", audience_en: "Test",
      intro: "福澳港搭船到白沙港，再到芹壁聚落。", intro_en: "Take the ferry from Fuao Harbor to Baisha Harbor, then Qinbi Village.",
      time: ["morning"], color: "#2a7ab0", weekdays: [0, 1, 2, 3, 4, 5, 6],
      weekdays_note: "每日", weekdays_note_en: "Daily",
      sources: [{ name: "馬祖國家風景區島際交通", name_en: "Matsu National Scenic Area: inter-island transport", url: "https://www.matsu-nsa.gov.tw/zh-TW/transport/island" }],
      unmatched: [], unmatched_note: "無", unmatched_note_en: "None",
      schedule: [
        mz("mz-0097", "08:00", 10, "Fuao Harbor", { mode: "walk", min: 0, label: "住宿處", label_en: "Lodging" }),
        mz("mz-0056", "08:30", 15, "Baisha Harbor", { mode: "ferry", min: 20, route: "nb", label: "福澳港", label_en: "Fuao Harbor" }, { tip: "官方航程約 20 分鐘。", tip_en: "Official sailing time is about 20 minutes." }),
        mz("mz-0006", "08:55", 60, "Qinbi Village", { mode: "drive", min: 10 }),
      ],
      minutes: 115,
    },
  ],
};
const shift = (d, delta) => {
  for (const s of d.itineraries[0].schedule) {
    const [h, m] = s.arrive.split(":").map(Number);
    const t = h * 60 + m + delta;
    s.arrive = `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
  }
};
const mzCases = [
  ["馬祖正例（港對港、20 分鐘、07:00 至 17:30 內）", () => {}, "全部通過", 0],
  ["渡輪 route 不在設定", (d) => (d.itineraries[0].schedule[1].from.route = "zz"), "不在 research.itineraries.ferries"],
  ["渡輪段缺 route", (d) => delete d.itineraries[0].schedule[1].from.route, "渡輪段缺 from.route"],
  ["渡輪 from.min 不等於官方 20 分鐘", (d) => { const s = d.itineraries[0].schedule; s[1].from.min = 25; s[1].arrive = "08:35"; s[2].arrive = "09:00"; }, "不等於官方航程 20 分鐘"],
  ["渡輪下一站不是港口", (d) => (d.itineraries[0].schedule[1].poi = "mz-0007"), "必須是兩個港口"],
  ["港口站停留少於 10 分鐘", (d) => (d.itineraries[0].schedule[0].stay = 5), "少於 10 分鐘"],
  ["首班船之前離開（06:20 出發）", (d) => shift(d, -100), "早於首班船 07:00"],
  ["船班出發晚於 17:30", (d) => shift(d, 570), "晚於末班船 17:30"],
  ["行程數超過 max_count", (d) => { const t = d.itineraries[0]; d.itineraries = [1, 2, 3, 4, 5].map((n) => ({ ...JSON.parse(JSON.stringify(t)), id: `${t.id}-${n}` })); }, "行程數 5 不在 1 至 4 之間"],
  ["行程數少於 min_count", (d) => (d.itineraries = []), "行程數 0 不在 1 至 4 之間"],
  ["行程內景點不在 seed", (d) => (d.itineraries[0].schedule[2].poi = "mz-9999"), "不在 seed.json"],
];
for (const [name, mut, expect, code = 1] of mzCases) {
  const d = JSON.parse(JSON.stringify(mzBase));
  mut(d);
  writeFileSync(tmp, JSON.stringify(d));
  const r = spawnSync("node", [root + "tools/routes/check_itineraries.mjs", "--city", "cities/matsu", "--file", tmp], { encoding: "utf8", cwd: root });
  const ok = r.status === code && r.stdout.includes(expect);
  if (!ok) bad++;
  const line = r.stdout.split("\n").find((l) => l.includes(expect)) ?? "(沒找到預期訊息)";
  console.log(`${ok ? "PASS" : "FAIL"} exit=${r.status} 馬祖：${name}\n     ${line.slice(0, 150)}`);
}
console.log(bad ? `${bad} 項測試失敗` : "所有故意失敗測試都被抓到（exit 1 且訊息正確）");
process.exit(bad ? 1 : 0);
