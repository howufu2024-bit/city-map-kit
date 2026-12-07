import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateLayout, hexCenter, hexRing, hexNeighbors, hexBridges, hexOpts, signedArea } from "./hex.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/hex-3.json", import.meta.url), "utf8"));
const has = (errs, text) => errs.some((e) => e.includes(text));

test("hex-3 固定資料通過驗證", () => {
  assert.deepEqual(validateLayout(fixture()), []);
});

test("hexCenter：scale 10 時 (1, 0) 的 x = √3 × 22.8、z = 0", () => {
  const [x, z] = hexCenter(1, 0, { scale: 10 });
  assert.ok(Math.abs(x - Math.sqrt(3) * 22.8) < 1e-9);
  assert.equal(z, 0);
  const [x2, z2] = hexCenter(0, 1, { scale: 10 });
  assert.ok(Math.abs(x2 - (Math.sqrt(3) * 22.8) / 2) < 1e-9);
  assert.ok(Math.abs(z2 - 34.2) < 1e-9);
});

test("hexRing：6 點、帶號面積為正、首尾不重複", () => {
  const ring = hexRing([5, 7], 20.2);
  assert.equal(ring.length, 6);
  assert.ok(signedArea(ring) > 0);
  assert.notDeepEqual(ring[0], ring[5]);
  for (const [x, z] of ring) assert.ok(Math.abs(Math.hypot(x - 5, z - 7) - 20.2) < 1e-9);
});

test("相鄰兩島外框最近距離 = √3 × (2.28 − 2.02) × 10", () => {
  const o = hexOpts({ scale: 10 });
  const a = hexRing(hexCenter(0, 0, { scale: 10 }), o.radius);
  const b = hexRing(hexCenter(1, 0, { scale: 10 }), o.radius);
  const gap = Math.min(...b.map((p) => p[0])) - Math.max(...a.map((p) => p[0]));
  assert.ok(Math.abs(gap - Math.sqrt(3) * (2.28 - 2.02) * 10) < 1e-6);
});

test("hexNeighbors：12 座標的相鄰對數為 23", () => {
  const list = [[0, 0], [1, 0], [2, -1], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1], [1, 1], [-2, 1], [2, 0], [-2, 2]];
  assert.equal(hexNeighbors(list).length, 23);
});

test("hexBridges：每對相鄰格一座，端點在步道環邊中點", () => {
  const layout = fixture();
  const bridges = hexBridges(layout.islands, { scale: 10 });
  assert.equal(bridges.length, 3);
  const apothem = (18 * Math.sqrt(3)) / 2;
  for (const b of bridges) {
    const ca = hexCenter(...layout.islands[b.ia].hex, { scale: 10 });
    assert.ok(Math.abs(Math.hypot(b.a[0] - ca[0], b.a[1] - ca[1]) - apothem) < 1e-9);
    assert.ok(Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]) > 0);
  }
});

test("驗證：不連通", () => {
  const l = fixture();
  l.islands[2].hex = [5, 5];
  assert.ok(has(validateLayout(l), "連通"));
});

test("驗證：重複 hex", () => {
  const l = fixture();
  l.islands[2].hex = [0, 0];
  assert.ok(has(validateLayout(l), "重複的座標"));
});

test("驗證：重複 id", () => {
  const l = fixture();
  l.islands[1].id = "early";
  assert.ok(has(validateLayout(l), "重複的 id"));
});

test("驗證：color 為 6", () => {
  const l = fixture();
  l.islands[0].color = 6;
  assert.ok(has(validateLayout(l), "color"));
});

test("驗證：島數 49", () => {
  const l = fixture();
  l.islands = Array.from({ length: 49 }, (_, i) => ({ id: `i${i}`, name: `島${i}`, color: 0, hex: [i, 0] }));
  assert.ok(has(validateLayout(l), "島數 49 超過上限 48"));
});

test("驗證：districts 不支援", () => {
  const l = fixture();
  l.islands[0].districts = [];
  assert.ok(has(validateLayout(l), "islands[0].districts：第 4 階段不支援分區"));
});

test("驗證：錯誤格式為 layout：欄位：原因", () => {
  const l = fixture();
  l.version = 2;
  assert.ok(validateLayout(l).every((e) => /^layout：.+：.+/.test(e)));
});

test("hex.mjs 不引用外部語言腳本", () => {
  const src = readFileSync(new URL("./hex.mjs", import.meta.url), "utf8");
  const banned = new RegExp(["pyth" + "on", "\\.p" + "y\\b"].join("|"));
  assert.equal(banned.test(src), false);
});
