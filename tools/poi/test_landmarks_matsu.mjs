// 馬祖地標函式（web/js/landmarks-matsu.js）的靜態檢查：不需要 Three.js，用記錄呼叫的假建構器驗證
//   1. 代號為預期十一座（既有 6 座加第二批已 commit 者），且不與 landmarks.js 內的高雄地標代號重複
//   2. 只呼叫零件庫（engine/kit.js）已有的零件方法，所有數值有限
//   3. 回傳的高度合理
// 用法：node --test tools/poi/test_landmarks_matsu.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";

globalThis.location ??= { search: "", hostname: "localhost", href: "http://localhost/" };
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (f) => readFileSync(ROOT + f, "utf8").split("\r\n").join("\n");
const kit = read("web/js/engine/kit.js");
const api = (() => {
  const i = kit.indexOf("return {\n      k,");
  const j = kit.indexOf("rod:", i);
  assert.ok(i > 0 && j > i, "找不到 at() 回傳物件");
  return new Set([...kit.slice(i, j + 4).matchAll(/^\s{6}(\w+):?/gm)].map((m) => m[1]));
})();
const { MATSU } = await import(new URL("../../web/js/landmarks-matsu.js", import.meta.url).href);

function run(fn) {
  const calls = [];
  const make = () => new Proxy({}, { get: (_, name) => (...args) => { calls.push([name, args]); return name === "sub" ? make() : undefined; } });
  return { calls, h: fn(make(), { egg: true }) };
}

const OLD6 = ["beihai-tunnel-nangan", "dongju-lighthouse", "dongyong-lighthouse", "mazu-giant-statue", "qinbi-village", "tunnel-88"];
// 第二批已 commit 的代號（之後的步驟新增時在此列表加入）
const BATCH2 = ["daqiu-deer", "jinsha-village", "kunqiu-beach", "niujiao-village", "northern-frontier", "yixiantian"];

test("馬祖地標代號為既有 6 座加第二批已 commit 者，不與 landmarks.js 的 L[...] 指派重複", () => {
  assert.deepEqual(Object.keys(MATSU).sort(), [...OLD6, ...BATCH2].sort());
  const src = read("web/js/landmarks.js");
  for (const k of Object.keys(MATSU)) assert.ok(!src.includes(`L["${k}"] =`), `${k} 與 landmarks.js 重複`);
  assert.ok(/import \{ MATSU \} from "\.\/landmarks-matsu\.js";/.test(src));
  assert.ok(/const L = \{ \.\.\.MATSU \};/.test(src));
});

for (const [key, fn] of Object.entries(MATSU)) {
  test(`${key}：只用零件庫方法、數值有限、高度合理`, () => {
    const { calls, h } = run(fn);
    assert.ok(Number.isFinite(h) && h > 0.9 && h < 3, `高度 ${h}`);
    assert.ok(calls.length >= 20 && calls.length < 400, `零件數 ${calls.length}`);
    for (const [name, args] of calls) {
      assert.ok(api.has(name), `${key} 用了零件庫沒有的方法 ${name}`);
      for (const a of args) if (typeof a === "number") assert.ok(Number.isFinite(a), `${key}.${name} 有非有限數值`);
    }
  });
}

// 既有 6 座的呼叫紀錄與基準版逐筆相同：以基準 commit（環境變數 D10_START 或 shots/d10/start.txt）的舊版原始碼動態匯入比對
test("既有 6 座呼叫紀錄與基準版逐筆相同", async (t) => {
  let src;
  try {
    const startFile = ROOT + "shots/d10/start.txt";
    const ref = (process.env.D10_START || (existsSync(startFile) ? readFileSync(startFile, "utf8") : "")).trim();
    if (!ref) return t.skip("找不到基準 commit（D10_START 或 shots/d10/start.txt）");
    src = execFileSync("git", ["show", `${ref}:web/js/landmarks-matsu.js`], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (e) {
    return t.skip(`git 或基準檔不可得：${e.message.split("\n")[0]}`);
  }
  const cfg = pathToFileURL(ROOT + "web/js/config.js").href;
  const tmp = mkdtempSync(tmpdir() + "/landmarks-old-") + "/old.mjs";
  writeFileSync(tmp, src.split("\r\n").join("\n").replace('"./config.js"', JSON.stringify(cfg)));
  const old = (await import(pathToFileURL(tmp).href)).MATSU;
  for (const k of OLD6) {
    const a = run(old[k]);
    const c = run(MATSU[k]);
    assert.deepEqual(c.calls, a.calls, `${k} 呼叫紀錄與基準版不同`);
    assert.equal(c.h, a.h, `${k} 高度與基準版不同`);
  }
});

// 北海坑道夜間藍光：landmarks.js 的 landmarkExtras 只對 beihai-tunnel-nangan 回傳藍光，其他代號（含高雄地標）回傳 null，
// 且藍光實作為純新增（不改既有 glow 零件與 poi.js 的 emissive 色）
test("landmarkExtras 對北海坑道加藍色夜間光點，且不碰其他地標", () => {
  const src = read("web/js/landmarks.js");
  assert.ok(src.includes('if (key === "beihai-tunnel-nangan") return beihaiBlue('));
  assert.ok(src.includes('if (key !== "formosa-boulevard-station") return null;'));
  const m = src.match(/const BEIHAI_BLUE = \{ color: (0x[0-9a-f]{6}), intensity: ([\d.]+), radius: ([\d.]+), pts: \[([\s\S]*?)\n\] \};/);
  assert.ok(m, "找不到 BEIHAI_BLUE");
  const color = parseInt(m[1], 16);
  assert.ok((color & 0xff) > ((color >> 16) & 0xff) + 0x40, "光點色應偏藍");
  const pts = [...m[4].matchAll(/\[(-?[\d.]+), (-?[\d.]+), (-?[\d.]+)\]/g)].map((p) => p.slice(1).map(Number));
  assert.ok(pts.length >= 12);
  for (const [x, y, z] of pts) assert.ok(Math.abs(x) <= 1.2 && y > 0 && y < 0.3 && Math.abs(z) <= 1.2, "光點在設計空間內且貼近水面");
  const poi = read("web/js/poi.js");
  assert.ok(poi.includes("emissive: POI.glow.color"), "poi.js 的 glow 材質不應被改動");
});
