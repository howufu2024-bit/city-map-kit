import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, validateContent, placeItems, buildItemsJson, contentNotices } from "./place.mjs";
import { buildScene } from "./scene.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const hexLayout = () => load("hex-3.json");
const hexContent = () => load("content-hex-3.json");
const freeLayout = () => load("free-5.json");
const freeContent = () => load("content-free-5.json");

// 射線法：點是否在外環內
function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i];
    const [xj, zj] = ring[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

test("MODELS 與 poi-models.js 的 12 種模型相等（另有 7 種歷史與交通類專用模型只給第三型城市的 subcategory 用）", () => {
  const src = readFileSync(new URL("../../web/js/poi-models.js", import.meta.url), "utf8");
  const found = [...src.matchAll(/^M\.(\w+) = /gm)].map((m) => m[1]);
  const CITY_ONLY = ["tunnel", "fort", "village", "monument", "lighthouse", "pier", "airport"]; // 馬祖內容擴充步驟 7b
  assert.equal(MODELS.length, 12);
  assert.deepEqual([...found].filter((m) => !CITY_ONLY.includes(m)).sort(), [...MODELS].sort());
  assert.deepEqual([...found].filter((m) => CITY_ONLY.includes(m)).sort(), [...CITY_ONLY].sort());
});

test("固定資料通過內容驗證", () => {
  assert.deepEqual(validateContent(hexContent(), hexLayout()), []);
  assert.deepEqual(validateContent(freeContent(), freeLayout()), []);
});

for (const [label, lay, con] of [["hex-3", hexLayout, hexContent], ["free-5", freeLayout, freeContent]]) {
  test(`${label}：每島第 1 項為主建物，位置為中心加 (0, −5.8)`, () => {
    const layout = lay();
    const content = con();
    const { scene } = buildScene(layout, content);
    const { placed, errors } = placeItems(scene, layout, content);
    assert.deepEqual(errors, []);
    assert.equal(placed.length, content.items.length);
    for (const sat of scene.satellites) {
      const mine = placed.filter((p) => p.place.island_id === sat.id);
      assert.equal(mine[0].place.main, true);
      assert.ok(Math.abs(mine[0].place.x - sat.center[0]) < 1e-6);
      assert.ok(Math.abs(mine[0].place.z - (sat.center[1] - 5.8)) < 1e-6);
      assert.ok(mine.slice(1).every((p) => p.place.main === false));
    }
  });

  test(`${label}：所有項目中心在島外框內，同島項目互相不重疊`, () => {
    const layout = lay();
    const content = con();
    const { scene } = buildScene(layout, content);
    const { placed } = placeItems(scene, layout, content);
    for (const { place } of placed) {
      const sat = scene.satellites[place.isl];
      assert.ok(pointInRing([place.x, place.z], sat.rings[0]), `${place.island_id} 項目在外框外`);
    }
    for (const sat of scene.satellites) {
      const rest = placed.filter((p) => p.place.island_id === sat.id && !p.place.main);
      for (let i = 0; i < rest.length; i++) {
        for (let j = i + 1; j < rest.length; j++) {
          const d = Math.hypot(rest[i].place.x - rest[j].place.x, rest[i].place.z - rest[j].place.z);
          // 其餘項目 scale = cell × 0.8 × 10，最小間距為 cell × 10
          assert.ok(d >= (rest[i].place.scale / 0.8) * 0.9, `${sat.id} 兩項目過近`);
        }
      }
    }
  });
}

test("一島放 30 個項目時回傳格點不足錯誤", () => {
  const layout = hexLayout();
  const content = hexContent();
  content.items = [];
  for (let i = 0; i < 30; i++) content.items.push({ id: `x-${i}`, island: "early", title: `項目${i}`, type: "policy", model: "shop", content: {} });
  const { scene } = buildScene(layout, content);
  const { errors } = placeItems(scene, layout, content);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^place：early：項目 29 個，可用格點 \d+ 個$/);
});

test("buildItemsJson：regions[].count 加總等於項目總數，欄位順序固定", () => {
  const layout = hexLayout();
  const content = hexContent();
  const { scene } = buildScene(layout, content);
  const { items, errors } = buildItemsJson(scene, layout, content);
  assert.deepEqual(errors, []);
  assert.equal(items.regions.reduce((s, r) => s + r.count, 0), items.items.length);
  assert.equal(items.meta.counts.items, content.items.length);
  assert.equal(items.meta.counts.islands, 3);
  assert.deepEqual(Object.keys(items), ["schema", "version", "meta", "regions", "groups", "items"]);
  assert.deepEqual(Object.keys(items.items[0]), ["id", "title", "type", "model", "place", "content"]);
  assert.deepEqual(items.regions[0].countByType, { policy: 4 });
});

test("model 為 rocket 時回傳錯誤", () => {
  const content = hexContent();
  content.items[0].model = "rocket";
  const errs = validateContent(content, hexLayout());
  assert.ok(errs.some((e) => e.includes("items[0].model") && e.includes("rocket")));
});

test("內容驗證：重複 id、未知島、缺項目的島、type 不在 schema", () => {
  const content = hexContent();
  content.items[1].id = content.items[0].id;
  content.items[2].island = "nowhere";
  assert.ok(validateContent(content, hexLayout()).some((e) => e.includes("重複的 id")));
  assert.ok(validateContent(content, hexLayout()).some((e) => e.includes("找不到島 id")));
  const c2 = hexContent();
  assert.ok(validateContent(c2, hexLayout(), { types: { other: {} } }).some((e) => e.includes("schema 沒有型態")));
  const c3 = hexContent();
  c3.items = c3.items.filter((it) => it.island !== "sleep");
  assert.ok(validateContent(c3, hexLayout()).some((e) => e.includes("島「sleep」至少要有 1 個項目")));
});

test("內容驗證：links 規則與 dayCycle 保留鍵、未知頂層鍵", () => {
  const layout = hexLayout();
  const c = hexContent();
  c.links = [{ id: "L1", from: "island:early", to: "island:early", evidence: "official" }];
  assert.ok(validateContent(c, layout).some((e) => e.includes("兩端不得相同")));
  c.links = [{ id: "L1", from: "island:early", to: "item:nope", evidence: "rumor" }];
  const errs = validateContent(c, layout);
  assert.ok(errs.some((e) => e.includes("找不到")));
  assert.ok(errs.some((e) => e.includes("evidence")));
  const d = hexContent();
  d.dayCycle = {};
  assert.deepEqual(validateContent(d, layout), []);
  assert.deepEqual(contentNotices(d), ["content：dayCycle 第 4 階段不處理"]);
  d.mystery = 1;
  assert.ok(validateContent(d, layout).some((e) => e.includes("mystery")));
});
