// places-core.js 的 placeList：高雄場景注入排序、區數檢查、order 為 null 的衛星島場景。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { placeList } from "../../web/js/places-core.js";
import { DISTRICT_ORDER, ISLAND_ORDER } from "../../web/js/config.js";

const scene = JSON.parse(readFileSync(new URL("../../data/geo/scene.json", import.meta.url), "utf8"));
const order = { districts: DISTRICT_ORDER, islands: ISLAND_ORDER };

test("高雄場景：島名順序等於 ISLAND_ORDER，區數 38", () => {
  const p = placeList(scene, order);
  assert.deepEqual(p.islands.map((i) => i.name), ISLAND_ORDER);
  assert.equal(p.districts.length, 38);
  assert.equal(p.districts.length, DISTRICT_ORDER.length);
});

test("高雄場景：每島區序依 DISTRICT_ORDER", () => {
  const p = placeList(scene, order);
  for (const isl of p.islands) {
    const ranks = isl.districts.map((d) => DISTRICT_ORDER.indexOf(d.name));
    assert.ok(ranks.every((r) => r >= 0));
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
    isl.districts.forEach((d, k) => assert.equal(d.sub, k));
  }
  assert.deepEqual(p.districts.map((d) => d.name), p.islands.flatMap((i) => i.districts.map((d) => d.name)));
});

test("排序清單少一區：丟出現行例外訊息", () => {
  const short = { districts: DISTRICT_ORDER.slice(0, 37), islands: ISLAND_ORDER };
  assert.throws(() => placeList(scene, short), { message: "DISTRICT_ORDER 有 37 區，場景有 38 區" });
});

test("order 為 null 且場景只有 3 個衛星島：3 島 3 區、single、順序同場景", () => {
  const sq = (x) => [[x, 0], [x + 1, 0], [x + 1, 1], [x, 1]];
  const sats = ["丙", "乙", "甲"].map((name, i) => ({ name, isl: i, color: i, label: [i, 0], rings: [sq(i * 3)] }));
  const p = placeList({ islands: [], districts: [], satellites: sats }, null);
  assert.equal(p.islands.length, 3);
  assert.equal(p.districts.length, 3);
  assert.ok(p.islands.every((i) => i.single === true));
  assert.deepEqual(p.islands.map((i) => i.name), ["丙", "乙", "甲"]);
  assert.deepEqual(p.islands.map((i) => i.order), [0, 1, 2]);
  assert.ok(p.byName.has("乙"));
});
