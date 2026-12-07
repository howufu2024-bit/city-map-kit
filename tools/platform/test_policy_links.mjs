// 協作線純函式測試：可見規則四條、DASH 三值、dashDiscard 與 shader 同公式、splitByIsland 依島切段。
import test from "node:test";
import assert from "node:assert/strict";
import { DASH, endpointIsland, visibleLinks, splitByIsland, dashDiscard } from "../../web/js/modules/policy-links-core.js";

// 3 島、3 個項目：a-1 在 A 島，b-1 在 B 島，c-1 在 C 島
const HOME = { "a-1": "A", "b-1": "B", "c-1": "C" };
const ctx = { islandOfItem: (id) => HOME[id] ?? null };
const LINKS = [
  { id: "l1", from: "island:A", to: "island:B", evidence: "official" },
  { id: "l2", from: "item:b-1", to: "item:c-1", evidence: "pending" },
  { id: "l3", from: "item:a-1", to: "island:C", evidence: "thematic" },
];
const none = { island: null, item: null, all: false };

test("DASH 三個等級的值", () => {
  assert.deepEqual(DASH, { official: null, thematic: 0.6, pending: 0.3 });
});

test("endpointIsland：island 端點直接取 id，item 端點取所在島，壞格式與不存在回傳 null", () => {
  assert.equal(endpointIsland("island:B", ctx), "B");
  assert.equal(endpointIsland("item:c-1", ctx), "C");
  assert.equal(endpointIsland("item:zzz", ctx), null);
  assert.equal(endpointIsland("nope", ctx), null);
  assert.equal(endpointIsland(undefined, ctx), null);
});

test("可見規則 1：all 為真時全部可見", () => {
  assert.deepEqual(visibleLinks(LINKS, { ...none, all: true }, ctx), ["l1", "l2", "l3"]);
  assert.deepEqual(visibleLinks(LINKS, { island: "A", item: null, all: true }, ctx), ["l1", "l2", "l3"]);
});

test("可見規則 2：選了項目 I，端點為 item:I 或 island:<I 所在島> 的線可見", () => {
  assert.deepEqual(visibleLinks(LINKS, { island: "B", item: "b-1", all: false }, ctx), ["l1", "l2"]);
  assert.deepEqual(visibleLinks(LINKS, { island: "A", item: "a-1", all: false }, ctx), ["l1", "l3"]);
  assert.deepEqual(visibleLinks(LINKS, { island: "C", item: "c-1", all: false }, ctx), ["l2", "l3"]);
});

test("可見規則 3：只選了島 S，任一端點所在島為 S 的線可見", () => {
  assert.deepEqual(visibleLinks(LINKS, { island: "A", item: null, all: false }, ctx), ["l1", "l3"]);
  assert.deepEqual(visibleLinks(LINKS, { island: "B", item: null, all: false }, ctx), ["l1", "l2"]);
  assert.deepEqual(visibleLinks(LINKS, { island: "C", item: null, all: false }, ctx), ["l2", "l3"]);
});

test("可見規則 4：都沒選時 0 條；沒有任何線時也是 0 條", () => {
  assert.deepEqual(visibleLinks(LINKS, none, ctx), []);
  assert.deepEqual(visibleLinks([], { island: "A", item: null, all: false }, ctx), []);
  assert.deepEqual(visibleLinks([], { ...none, all: true }, ctx), []);
});

test("dashDiscard：official 恆為 false", () => {
  for (const along of [0, 0.7, 1.4, 123.456]) assert.equal(dashDiscard("official", along, 0, 10), false);
  assert.equal(dashDiscard("official", 1.4, 99, 10), false);
});

test("dashDiscard：thematic 在 fract(along × 0.5) 為 0.7 時捨棄、0.5 時保留", () => {
  assert.equal(dashDiscard("thematic", 1.4, 0, 10), true);
  assert.equal(dashDiscard("thematic", 1.0, 0, 10), false);
});

test("dashDiscard：pending 在 0.35 時捨棄、0.25 時保留", () => {
  assert.equal(dashDiscard("pending", 0.7, 0, 10), true);
  assert.equal(dashDiscard("pending", 0.5, 0, 10), false);
});

test("dashDiscard：週期隨沿線距離重複；時間讓虛線流動；未知等級不捨棄", () => {
  assert.equal(dashDiscard("thematic", 1.4 + 2, 0, 10), true);
  assert.equal(dashDiscard("thematic", 1.0 + 2, 0, 10), false);
  assert.notEqual(dashDiscard("thematic", 1.4, 0, 10), dashDiscard("thematic", 1.4, 2, 10));
  assert.equal(dashDiscard("nope", 1.4, 0, 10), false);
  // 倍率改變時週期同比例縮放：scale 20 下 along 2.8 等於 scale 10 下 along 1.4
  assert.equal(dashDiscard("thematic", 2.8, 0, 20), true);
});

test("splitByIsland：跨 3 島的路徑得 3 段島內段加 2 段橋段", () => {
  const path = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 1], [4, 0, 1], [5, 0, 2], [6, 0, 2]];
  const segs = splitByIsland(path);
  assert.deepEqual(segs.map((s) => s.kind), ["island", "bridge", "island", "bridge", "island"]);
  assert.deepEqual(segs.filter((s) => s.kind === "island").map((s) => [s.isl, s.pts.length]), [[0, 3], [1, 2], [2, 2]]);
  assert.deepEqual(segs[1], { kind: "bridge", ia: 0, ib: 1, a: [2, 0], b: [3, 0] });
  assert.deepEqual(segs[3], { kind: "bridge", ia: 1, ib: 2, a: [4, 0], b: [5, 0] });
});

test("splitByIsland：單島路徑 1 段、空路徑 0 段、同島不連續回到原島時各自成段", () => {
  assert.equal(splitByIsland([[0, 0, 3], [1, 1, 3]]).length, 1);
  assert.deepEqual(splitByIsland([]), []);
  const back = splitByIsland([[0, 0, 0], [1, 0, 1], [2, 0, 0]]);
  assert.deepEqual(back.map((s) => s.kind), ["island", "bridge", "island", "bridge", "island"]);
});
