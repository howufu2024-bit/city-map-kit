// 故意失敗測試：對 data/itineraries.json 做 15 種破壞（寫成暫存檔，不動原檔），確認 check_itineraries.mjs 都 exit 1 且訊息指出對的原因。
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
  ["hours 標記與 hours.json 不符", (d) => (byId(d, "day-qijin").schedule[0].hours = "confirmed"), "hours 應為 unconfirmed"],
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
console.log(bad ? `${bad} 項測試失敗` : "所有故意失敗測試都被抓到（exit 1 且訊息正確）");
process.exit(bad ? 1 : 0);
