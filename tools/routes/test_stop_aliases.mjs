// 驗證搜尋別名：行程站名（中英文）併入景點搜尋索引（web/js/itinerary-core.js stopAliases、web/js/filter.js haystack/matches）。
// 用法：node tools/routes/test_stop_aliases.mjs（零依賴）
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { stopAliases } from "../../web/js/itinerary-core.js";
import { haystack, matches, emptyFilter } from "../../web/js/filter.js";

const root = new URL("../../", import.meta.url);
const itin = JSON.parse(readFileSync(new URL("data/itineraries.json", root), "utf8"));
const seed = new Map(JSON.parse(readFileSync(new URL("data/poi/seed.json", root), "utf8")).map((p) => [p.id, p]));
const al = stopAliases(itin.itineraries);
const d = seed.get("kh-0005");
const find = (q) => {
  const f = { ...emptyFilter(), q };
  return matches(d, f, new Set(), haystack(d, al.get("kh-0005") || ""), null);
};
for (const q of ["旗津燈塔", "Cijin Lighthouse", "cijin lighthouse", "旗後燈塔"]) assert.ok(find(q), `搜尋「${q}」應找到 kh-0005`);
assert.ok(!matches(d, { ...emptyFilter(), q: "旗津燈塔" }, new Set(), haystack(d), null), "沒有別名時找不到旗津燈塔（確認測試有效）");
assert.equal(stopAliases(null).get("kh-0005"), "旗津燈塔");
// 每個行程站都有別名，且英文站名都搜得到
let n = 0;
for (const it of itin.itineraries) for (const s of it.schedule) {
  const dd = seed.get(s.poi);
  assert.ok(matches(dd, { ...emptyFilter(), q: s.name_en }, new Set(), haystack(dd, al.get(s.poi) || ""), null), `${s.poi} ${s.name_en}`);
  n++;
}
console.log(`PASS 行程站名別名：${n} 站的英文站名都搜得到；旗津燈塔、Cijin Lighthouse 命中 kh-0005`);
