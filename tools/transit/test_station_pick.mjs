// 車站與景點點選裁決的純計算測試（web/js/transit-core.js 的 yieldsToPoi）。
// 用法：node --test tools/transit/test_station_pick.mjs
// 深淺：0 為正中心、0.5 約為貼邊。車站量到月台頂面中心（月台直徑為 1），景點量到選取盒中心（盒子各邊長為 1）。
// 背景：高雄新光碼頭與星光水岸公園（kh-0367）離高雄展覽館站 0.21 單位，整個被車站選取柱包住；
// 實測指著景點中心時景點深淺約 0、車站約 0.23，指著月台中心時車站約 0、旁邊大型地標 0.36。
import test from "node:test";
import assert from "node:assert/strict";
import { yieldsToPoi } from "../../web/js/transit-core.js";

test("指著緊貼車站的景點中心：讓給景點", () => {
  assert.equal(yieldsToPoi(0.23, 0), true);
  assert.equal(yieldsToPoi(0.45, 0.05), true);
});

test("指著月台中心、射線也穿過旁邊地標的選取盒：車站勝", () => {
  assert.equal(yieldsToPoi(0, 0.36), false);
});

test("同樣深淺時車站勝（維持車站優先的舊順序）", () => {
  assert.equal(yieldsToPoi(0.3, 0.3), false);
});

test("沒點到景點或缺資料：車站勝", () => {
  assert.equal(yieldsToPoi(0.1, Infinity), false);
  assert.equal(yieldsToPoi(0.1, undefined), false);
  assert.equal(yieldsToPoi(undefined, 0.1), false);
});
