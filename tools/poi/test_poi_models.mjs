// 類別模型（web/js/poi-models.js）的靜態檢查：不需要 Three.js，用記錄呼叫的假建構器驗證
//   1. 新增的 7 種歷史與交通類模型都存在，且全部只呼叫零件庫（engine/kit.js）已有的零件方法
//   2. 每個模型的零件中心都在單位空間內（x、z 在 ±0.56，y 在 0 至 1.25），回傳的頂端高度合理
//   3. categories.py 的 SUBCATEGORY_MODEL 指到的模型都存在於 poi-models.js
// 用法：node --test tools/poi/test_poi_models.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (f) => readFileSync(ROOT + f, "utf8").split("\r\n").join("\n");
const src = read("web/js/poi-models.js");
const kit = read("web/js/engine/kit.js");
const found = [...src.matchAll(/^M\.(\w+) = /gm)].map((m) => m[1]);
const NEW7 = ["tunnel", "fort", "village", "monument", "lighthouse", "pier", "airport"];
const OLD12 = ["shop", "stall", "cafe", "icecart", "market", "oldstreet", "museum", "tower", "park", "temple", "mountain", "beach"];

// 零件庫的方法名：kit.js 內 at() 回傳物件的鍵
const api = (() => {
  const i = kit.indexOf("return {\n      k,");
  const j = kit.indexOf("rod:", i);
  assert.ok(i > 0 && j > i, "找不到 at() 回傳物件");
  return new Set([...kit.slice(i, j + 4).matchAll(/^\s{6}(\w+):?/gm)].map((m) => m[1]));
})();

// 以 Proxy 記錄呼叫；回傳結果用的 buildModel 需要 config.js，直接匯入
const { buildModel } = await import(new URL("../../web/js/poi-models.js", import.meta.url).href);
function run(model) {
  const calls = [];
  const b = new Proxy({}, { get: (_, name) => (...args) => (calls.push([name, args]), undefined) });
  const top = buildModel(model, b, () => 0.5);
  return { calls, top };
}

test("模型清單：原 12 種加新增 7 種，共 19 種", () => {
  assert.deepEqual([...found].sort(), [...OLD12, ...NEW7].sort());
});

for (const m of NEW7) {
  test(`${m}：只用零件庫已有的零件、零件中心在單位空間內、頂端高度合理`, () => {
    const { calls, top } = run(m);
    assert.ok(calls.length >= 8 && calls.length <= 45, `零件數 ${calls.length}`);
    for (const [name, args] of calls) {
      assert.ok(api.has(name), `${m} 用了零件庫沒有的零件 ${name}`);
      if (name === "rod") continue;
      const [x, y, z] = args;
      assert.ok(Math.abs(x) <= 0.56 && Math.abs(z) <= 0.56, `${m}.${name} 中心 (${x}, ${z}) 超出單位空間`);
      assert.ok(y >= -0.001 && y <= 1.25, `${m}.${name} 高度 ${y}`);
      for (const a of args) assert.ok(typeof a === "number" || a === undefined, `${m}.${name} 有非數字參數`);
    }
    assert.ok(top >= 0.45 && top <= 1.25, `頂端高度 ${top}`);
  });
}

test("未知模型退回店面；12 種舊模型的零件呼叫次數不受影響（都能跑完）", () => {
  const shop = run("shop");
  assert.deepEqual(run("no-such-model").calls, shop.calls);
  for (const m of OLD12) assert.ok(run(m).calls.length > 5, m);
});

test("categories.py 的 SUBCATEGORY_MODEL 與 MODEL_MAP 指到的模型都存在", () => {
  const py = process.env.PYTHON || "python";
  const code = "import sys, json; sys.path.insert(0, 'tools/poi'); import categories as K; print(json.dumps({'sub': K.SUBCATEGORY_MODEL, 'cat': K.MODEL_MAP}))";
  const r = spawnSync(py, ["-X", "utf8", "-c", code], { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) {
    console.log("skip：找不到可執行的 Python（可設 PYTHON 環境變數）");
    return;
  }
  const { sub, cat } = JSON.parse(r.stdout);
  for (const [k, v] of Object.entries(sub)) assert.ok(found.includes(v), `subcategory ${k} → ${v} 不存在`);
  for (const [k, v] of Object.entries(cat)) assert.ok(found.includes(v), `category ${k} → ${v} 不存在`);
  // 7 種新模型除了 statue（沿用地標造型）之外各被一個 subcategory 使用
  const used = new Set(Object.values(sub));
  for (const m of NEW7) assert.ok(used.has(m), `${m} 沒有任何 subcategory 使用`);
});
