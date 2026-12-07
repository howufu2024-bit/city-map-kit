import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createNet } from "../../web/js/walk-core.js";
import { buildScene } from "./scene.mjs";
import { buildItemsJson } from "./place.mjs";
import { buildWalknet, routeLinks, buildLinksJson, PER_ISLAND } from "./net.mjs";

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

function setup(layoutFile, contentFile, links) {
  const layout = load(layoutFile);
  const content = load(contentFile);
  const { scene } = buildScene(layout, content);
  const { items } = buildItemsJson(scene, layout, content);
  const ctx = { islandIds: layout.islands.map((i) => i.id), itemIds: items.items.map((i) => i.id) };
  return { layout, content, scene, items: items.items, ctx, links: links || [] };
}

const hexLinks = [
  { id: "L1", from: "island:sleep", to: "island:early", carry: { zh: "枕頭", en: "Pillow" }, evidence: "official" },
  { id: "L2", from: "item:ear-02", to: "item:slp-03", evidence: "pending" },
];

test("createNet(buildWalknet(...)) 不丟例外；節點數 = 島數 × 13 + 項目數 + 橋數 × 2", () => {
  for (const [lf, cf] of [["hex-3.json", "content-hex-3.json"], ["free-5.json", "content-free-5.json"]]) {
    const s = setup(lf, cf);
    const json = buildWalknet(s.scene, s.items, s.layout);
    const net = createNet(json);
    assert.equal(net.n, s.scene.satellites.length * PER_ISLAND + s.items.length + s.scene.bridges.length * 2);
    assert.equal(json.nodes.length / 3, net.n);
  }
});

for (const [lf, cf] of [["hex-3.json", "content-hex-3.json"], ["free-5.json", "content-free-5.json"]]) {
  test(`${lf}：全部節點同一連通區`, () => {
    const s = setup(lf, cf);
    const net = createNet(buildWalknet(s.scene, s.items, s.layout));
    assert.ok(net.comp.every((c) => c === net.comp[0] && c >= 0));
  });
}

test("hex 步道環節點：偶數序為邊中點、奇數序為頂點，且在外框內", () => {
  const s = setup("hex-3.json", "content-hex-3.json");
  const net = createNet(buildWalknet(s.scene, s.items, s.layout));
  const c = s.scene.satellites[0].center;
  for (let k = 0; k < 12; k++) {
    const d = Math.hypot(net.x[1 + k] - c[0], net.z[1 + k] - c[1]);
    assert.ok(Math.abs(d - (k % 2 === 0 ? (18 * Math.sqrt(3)) / 2 : 18)) < 0.01);
  }
});

test("routeLinks：path 首末點為端點座標，相鄰兩點是網上的鄰居", () => {
  const s = setup("hex-3.json", "content-hex-3.json");
  const net = createNet(buildWalknet(s.scene, s.items, s.layout));
  const { links, errors } = routeLinks(net, hexLinks, s.ctx);
  assert.deepEqual(errors, []);
  assert.equal(links.length, 2);
  const a = s.ctx.islandIds.indexOf("sleep") * PER_ISLAND;
  const b = s.ctx.islandIds.indexOf("early") * PER_ISLAND;
  const l1 = links[0];
  assert.ok(Math.abs(l1.path[0][0] - net.x[a]) < 0.01 && Math.abs(l1.path[0][1] - net.z[a]) < 0.01);
  const last = l1.path[l1.path.length - 1];
  assert.ok(Math.abs(last[0] - net.x[b]) < 0.01 && Math.abs(last[1] - net.z[b]) < 0.01);
  assert.equal(l1.fromIsland, "sleep");
  assert.equal(l1.toIsland, "early");
  assert.deepEqual(l1.carry, { zh: "枕頭", en: "Pillow" });
  assert.ok(l1.length > 0);
  // 相鄰兩點是網上的鄰居（橋端點與步道環邊中點座標重合，以座標找出所有候選節點）
  const nodesAt = (p) => {
    const hit = [];
    for (let n = 0; n < net.n; n++) if (Math.abs(net.x[n] - p[0]) < 0.01 && Math.abs(net.z[n] - p[1]) < 0.01 && net.isl[n] === p[2]) hit.push(n);
    return hit;
  };
  const adjacent = (u, v) => {
    for (let j = net.start[u]; j < net.start[u + 1]; j++) if (net.nbr[j] === v) return true;
    return false;
  };
  for (const l of links) {
    for (let i = 1; i < l.path.length; i++) {
      const us = nodesAt(l.path[i - 1]);
      const vs = nodesAt(l.path[i]);
      assert.ok(us.length && vs.length);
      assert.ok(us.some((u) => vs.some((v) => adjacent(u, v))), l.id + " 第 " + i + " 段不是網上的鄰居");
    }
  }
  assert.equal(l1.path[0][2], s.ctx.islandIds.indexOf("sleep"));
  assert.deepEqual(Object.keys(buildLinksJson(links)), ["version", "levels", "links"]);
});

test("移除橋使兩島不連通時回傳「兩端不連通」", () => {
  const s = setup("hex-3.json", "content-hex-3.json");
  const net = createNet(buildWalknet({ ...s.scene, bridges: [] }, s.items, s.layout));
  const { links, errors } = routeLinks(net, hexLinks.slice(0, 1), s.ctx);
  assert.equal(links.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^links：L1：兩端不連通$/);
});

test("evidence 為 rumor 時回傳錯誤", () => {
  const s = setup("hex-3.json", "content-hex-3.json");
  const net = createNet(buildWalknet(s.scene, s.items, s.layout));
  const { links, errors } = routeLinks(net, [{ id: "L9", from: "island:sleep", to: "island:early", evidence: "rumor" }], s.ctx);
  assert.equal(links.length, 0);
  assert.ok(errors[0].includes("rumor"));
});

test("端點不存在時回傳錯誤", () => {
  const s = setup("hex-3.json", "content-hex-3.json");
  const net = createNet(buildWalknet(s.scene, s.items, s.layout));
  const { errors } = routeLinks(net, [{ id: "L9", from: "island:sleep", to: "item:nope", evidence: "official" }], s.ctx);
  assert.ok(errors[0].includes("item:nope"));
});

test("free-5：跨多座橋的協作線可尋路", () => {
  const s = setup("free-5.json", "content-free-5.json");
  const net = createNet(buildWalknet(s.scene, s.items, s.layout));
  const { links, errors } = routeLinks(net, [{ id: "F1", from: "island:delta", to: "island:echo", evidence: "thematic" }], s.ctx);
  assert.deepEqual(errors, []);
  assert.ok(new Set(links[0].path.map((p) => p[2])).size >= 3);
});
