import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { freeOpts, freeRing, freeRadiusAt, freeIslands, freeOverlaps, freeBridges } from "./free.mjs";
import { validateLayout, signedArea } from "./hex.mjs";

const fixture = () => JSON.parse(readFileSync(new URL("./fixtures/free-5.json", import.meta.url), "utf8"));
const COUNTS = [3, 4, 2, 3, 3];

test("free-5 固定資料通過版型驗證", () => {
  assert.deepEqual(validateLayout(fixture()), []);
});

test("freeRing：同 seed 兩次輸出完全相同，不同 seed 不相等", () => {
  const o = freeOpts({ scale: 10 });
  assert.deepStrictEqual(freeRing(20, o, 7), freeRing(20, o, 7));
  assert.notDeepStrictEqual(freeRing(20, o, 7), freeRing(20, o, 8));
});

test("freeRing：點數等於 points、起伏不超過 noise、帶號面積為正", () => {
  for (const points of [24, 48, 96]) {
    for (const noise of [0, 0.18, 0.4]) {
      const o = { noise, points };
      const R = 20;
      for (const seed of [1, 2, 3, 20261129]) {
        const ring = freeRing(R, o, seed);
        assert.equal(ring.length, points);
        for (const [x, z] of ring) assert.ok(Math.abs(Math.hypot(x, z) / R - 1) <= noise + 1e-9);
        assert.ok(signedArea(ring) > 0);
        assert.notDeepEqual(ring[0], ring[ring.length - 1]);
      }
    }
  }
});

test("freeRadiusAt 與 freeRing 的點一致", () => {
  const o = { noise: 0.18, points: 48 };
  const ring = freeRing(20, o, 5);
  const t = (2 * Math.PI * 5) / 48;
  assert.ok(Math.abs(Math.hypot(...ring[5]) - freeRadiusAt(t, 20, o, 5)) < 1e-9);
});

test("free-5 無重疊", () => {
  const layout = fixture();
  assert.deepEqual(freeOverlaps(freeIslands(layout, COUNTS)), []);
});

test("兩島 pos 相同時回傳重疊錯誤", () => {
  const layout = fixture();
  layout.islands[1].pos = [...layout.islands[0].pos];
  const errs = freeOverlaps(freeIslands(layout, COUNTS));
  assert.ok(errs.length >= 1);
  assert.ok(errs.some((e) => e.includes("重疊") && e.includes("alpha") && e.includes("bravo")));
});

test("橋長 = 中心距 − 兩端半徑，且大於 0", () => {
  const layout = fixture();
  const isl = freeIslands(layout, COUNTS);
  const { bridges, errors } = freeBridges(isl, layout.bridges);
  assert.deepEqual(errors, []);
  assert.equal(bridges.length, layout.bridges.length);
  for (const b of bridges) {
    const A = isl[b.ia];
    const B = isl[b.ib];
    const d = Math.hypot(B.center[0] - A.center[0], B.center[1] - A.center[1]);
    const ra = Math.hypot(b.a[0] - A.center[0], b.a[1] - A.center[1]);
    const rb = Math.hypot(b.b[0] - B.center[0], b.b[1] - B.center[1]);
    const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
    assert.ok(Math.abs(len - (d - ra - rb)) < 1e-6);
    assert.ok(len > 0);
  }
});

test("bridges 指向不存在 id 時回傳錯誤", () => {
  const isl = freeIslands(fixture(), COUNTS);
  const { bridges, errors } = freeBridges(isl, [["alpha", "nope"]]);
  assert.equal(bridges.length, 0);
  assert.ok(errors.some((e) => e.includes("nope")));
});
