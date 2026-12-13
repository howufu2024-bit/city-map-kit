// 名牌錯開（city.config.json 的 labels.poi_offsets → travel.js 傳給 labels.js 的 opts.altOffsets）的無瀏覽器測試：
// 開啟時，景點名牌被擋住會改試正上方、正下方；關閉（false 或缺省）時，輸出與改前的 labels.js 逐幀相同。
// 每個版本在各自的子行程載入一次（見 labels_harness.mjs），避免模組快取；改前版本取自基準 commit，缺它時略過（KHMAP_REQUIRE_EXTERNAL=1 時改為失敗）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireExternal } from "./local_paths.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HARNESS = join(ROOT, "tools", "platform", "labels_harness.mjs");
const ENGINE = join(ROOT, "web", "js", "engine");
const BASE = "9db93eb"; // 加入 poi_offsets 之前的 HEAD
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
const baseSkip = hasBase ? false : `改前基準 commit ${BASE} 不存在於此 repo`;
if (baseSkip && requireExternal()) throw new Error(baseSkip + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");

const tmp = mkdtempSync(join(tmpdir(), "labels-offsets-"));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

function run(labelsPath, scene, name) {
  const f = join(tmp, `${name}.json`);
  writeFileSync(f, JSON.stringify(scene));
  return JSON.parse(execFileSync(process.execPath, [HARNESS, labelsPath, f], { encoding: "utf8", maxBuffer: 1 << 26 }));
}

// 三個名牌點幾乎重疊（清水澳、靜伏鱷魚、后澳的情形）：優先序 A > B > C
const stacked = (opts) => ({
  width: 1000, height: 700, opts,
  items: [
    { kind: "poi", text: "A", x: 500, y: 300, bonus: 3 },
    { kind: "poi", text: "B", x: 503, y: 302, bonus: 2 },
    { kind: "poi", text: "C", x: 498, y: 299, bonus: 1 },
  ],
  frames: [{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }, { dx: 0, dy: 0 }],
});

test("poi_offsets 開啟：被擋的景點名牌改放正上方、正下方（高 20 px + 4 px），逐幀位置不跳動", () => {
  const out = run(join(ENGINE, "labels.js"), stacked({ altOffsets: true }), "on");
  for (const frame of out) {
    const by = Object.fromEntries(frame.map((x) => [x.t, x]));
    assert.ok(by.A.on && by.B.on && by.C.on, "三個名牌都顯示");
    assert.equal(by.A.dy, 0);
    assert.equal(by.B.dy, 24, "B 在正下方");
    assert.equal(by.C.dy, -24, "C 在正上方");
    assert.equal(by.B.my, "24px");
    assert.equal(by.C.my, "-24px");
  }
  assert.deepStrictEqual(out[1], out[0]);
  assert.deepStrictEqual(out[2], out[0]);
});

test("poi_offsets 開啟：上下仍被擋住就隱藏，不會疊在別的名牌上", () => {
  const sc = stacked({ altOffsets: true });
  sc.items.push({ kind: "poi", text: "D", x: 501, y: 301, bonus: 0 });
  const frame = run(join(ENGINE, "labels.js"), sc, "on4")[0];
  assert.deepStrictEqual(frame.map((x) => x.on), [true, true, true, false]);
});

test("poi_offsets 關閉（false 或缺省）：只試原位，被擋的名牌隱藏、不記位移", () => {
  for (const [name, opts] of [["off-false", { altOffsets: false }], ["off-undef", {}], ["off-truthy", { altOffsets: "yes" }]]) {
    for (const frame of run(join(ENGINE, "labels.js"), stacked(opts), name)) {
      assert.deepStrictEqual(frame.map((x) => x.on), [true, false, false], name);
      assert.ok(frame.every((x) => x.dy === null || x.dy === 0), name);
    }
  }
});

// 固定亂數的隨機場景：景點、地標與區名牌混合，多幀、鏡頭位移
function randomScene(opts) {
  let s = 12345;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const items = [];
  for (let i = 0; i < 60; i++) items.push({ kind: i % 7 === 0 ? "landmark" : "poi", text: `P${i}`, x: 100 + rnd() * 800, y: 80 + rnd() * 540, bonus: rnd() * 10 });
  for (let i = 0; i < 8; i++) items.push({ kind: "district", text: `D${i}`, x: 100 + rnd() * 800, y: 80 + rnd() * 540, area: 1000 + rnd() * 9000 });
  const frames = [];
  for (let i = 0; i < 30; i++) frames.push({ dx: Math.round((rnd() - 0.5) * 40), dy: Math.round((rnd() - 0.5) * 40), dist: 100 });
  return { width: 1000, height: 700, opts, items, frames };
}

test("poi_offsets 關閉：與改前的 labels.js 逐幀輸出相同；開啟則不同（場景確實有被擋的名牌）", { skip: baseSkip }, () => {
  const dir = join(tmp, "base");
  execFileSync(process.execPath, ["-e", `require("fs").mkdirSync(${JSON.stringify(dir)})`]);
  for (const f of ["params.js", "lang.js"]) copyFileSync(join(ENGINE, f), join(dir, f));
  const old = execFileSync("git", ["show", `${BASE}:web/js/engine/labels.js`], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  writeFileSync(join(dir, "labels.js"), old);
  const before = run(join(dir, "labels.js"), randomScene({}), "base");
  assert.ok(before.flat().some((x) => !x.on), "場景要有被擋住而隱藏的名牌");
  assert.deepStrictEqual(run(join(ENGINE, "labels.js"), randomScene({ altOffsets: false }), "new-false"), before);
  assert.deepStrictEqual(run(join(ENGINE, "labels.js"), randomScene({}), "new-undef"), before);
  const on = run(join(ENGINE, "labels.js"), randomScene({ altOffsets: true }), "new-true");
  assert.notDeepStrictEqual(on, before);
  assert.ok(on.flat().some((x) => x.on && x.dy && /^P/.test(x.t)), "開啟後有景點名牌改放上下");
  assert.ok(!before.flat().some((x) => x.dy), "改前沒有任何名牌位移");
});

test("單一名牌 alt: true（串門子小島名牌）：錯開開關關閉時，只有它被擋會改放上下，其他名牌仍只試原位", () => {
  const sc = stacked({});
  sc.items[2].alt = true; // C 可錯開，B 不可
  for (const frame of run(join(ENGINE, "labels.js"), sc, "alt-item")) {
    const by = Object.fromEntries(frame.map((x) => [x.t, x]));
    assert.ok(by.A.on && !by.B.on && by.C.on, "A 原位、B 被收起、C 錯開後顯示");
    assert.equal(by.C.dy, -24, "C 改放正上方（先試上方，B 被收起不佔位）");
  }
});
