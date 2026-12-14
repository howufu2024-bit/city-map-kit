// 島面裝飾恆等探針（本機用，需要 Chrome 與外部專案的 playwright-core，同 shot.mjs；three.js 由套件 CDN 載入，需要網路）。
// 對兩個供站（A、B）各自在頁面內動態匯入 three 與 /web/js/engine/decor.js，以同一份裝飾資料呼叫 buildDecor，
// 對 decor 群組每個 mesh 的名稱、count、幾何全部屬性陣列與 index、instanceMatrix、instanceColor、
// 材質 customProgramCacheKey() 與材質基本參數取 SHA-256，逐項比對兩邊。遠景（setLod("far")）與 tick(0) 後再各取一次。
// 用法：node tools/platform/probe_decor_parity.mjs --a <網址前綴> --b <網址前綴> --data <decor.json> --out <報告.json>
//        [--keepout none|box|both（預設 both）] [--strip <鍵>] [--expect-diff <mesh 名稱前綴>]
//   --keepout：none 為不設 keepout；box 為 {x0:-5,x1:5,z0:-5,z1:5}；both 兩案都測。
//   --strip：先從資料頂層刪掉該鍵再比。
//   --expect-diff：名稱以該前綴開頭的 mesh 必須兩邊雜湊不同，其餘 mesh 必須相同；沒給時全部必須相同。
// 報告不含時間戳（重跑可逐位元組比對）。結束碼：0 判準成立，1 不成立，2 用法或環境錯誤。
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { playwrightPaths } from "./local_paths.mjs";

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const USAGE = "用法：node tools/platform/probe_decor_parity.mjs --a <網址前綴> --b <網址前綴> --data <decor.json> --out <報告.json> [--keepout none|box|both] [--strip <鍵>] [--expect-diff <mesh 名稱前綴>]";
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const A = arg("--a");
const B = arg("--b");
const dataPath = arg("--data");
const out = arg("--out");
const keepoutMode = arg("--keepout", "both");
const strip = arg("--strip");
const expectDiff = arg("--expect-diff");
if (!A || !B || !dataPath || !out || !["none", "box", "both"].includes(keepoutMode)) {
  console.error(USAGE);
  process.exit(2);
}
const { PW_DIR, CHROME, problem } = playwrightPaths();
if (problem) {
  console.error(problem);
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)(PW_DIR);
const data = JSON.parse(readFileSync(dataPath, "utf8"));
if (strip) delete data[strip];
const cases = keepoutMode === "both" ? ["none", "box"] : [keepoutMode];
const trim = (u) => u.replace(/\/+$/, "");

// 取 importmap：直接讀該站 web/index.html 內的設定，不在工具內寫死函式庫網址
async function importMap(base) {
  const html = await (await fetch(`${trim(base)}/web/index.html`)).text();
  const m = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  if (!m) throw new Error(`${base}/web/index.html 找不到 importmap`);
  return m[1];
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

async function run(base, keepCase) {
  const origin = trim(base);
  const map = await importMap(base);
  const ctx = await browser.newContext({ viewport: { width: 640, height: 480 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.route(`${origin}/__probe__.html`, (r) => r.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html><head><script type="importmap">${map}</script></head><body></body></html>` }));
  try {
    await page.goto(`${origin}/__probe__.html`);
    const res = await page.evaluate(
      async ({ data, keepCase }) => {
        const THREE = await import("three");
        const { buildDecor } = await import("/web/js/engine/decor.js");
        const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
        const sha = async (arr) => (arr ? hex(await crypto.subtle.digest("SHA-256", new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength))) : null);
        const keepout = keepCase === "box" ? { x0: -5, x1: 5, z0: -5, z1: 5 } : null;
        const scene = new THREE.Scene();
        const d = buildDecor(scene, JSON.parse(JSON.stringify(data)), keepout);
        const snap = async () => {
          const o = {};
          for (const m of d.meshes) {
            const g = m.geometry;
            const attrs = {};
            for (const k of Object.keys(g.attributes).sort()) attrs[k] = await sha(g.attributes[k].array);
            const mat = m.material;
            o[m.name] = {
              count: m.count,
              total: m.userData.total,
              visible: m.visible,
              castShadow: m.castShadow,
              index: g.index ? await sha(g.index.array) : null,
              attrs,
              matrix: await sha(m.instanceMatrix.array),
              color: m.instanceColor ? await sha(m.instanceColor.array) : null,
              cacheKey: mat.customProgramCacheKey(),
              mat: [mat.type, mat.roughness, mat.metalness, mat.vertexColors, mat.color.getHex()].join("|"),
            };
          }
          return o;
        };
        const result = { counts: d.counts, near: await snap() };
        d.setLod("far");
        result.far = await snap();
        d.setLod("near");
        d.tick(0);
        result.tick0 = await snap();
        return result;
      },
      { data, keepCase }
    );
    if (errors.length) throw new Error(`頁面錯誤：${errors.join("；")}`);
    return res;
  } finally {
    await ctx.close();
  }
}

const report = { data: dataPath.split(/[\\/]/).slice(-1)[0], strip: strip || null, expectDiff: expectDiff || null, cases: {} };
let fail = 0;
try {
  for (const kc of cases) {
    const [ra, rb] = [await run(A, kc), await run(B, kc)];
    const rows = [];
    for (const phase of ["near", "far", "tick0"]) {
      const names = [...new Set([...Object.keys(ra[phase]), ...Object.keys(rb[phase])])].sort();
      for (const n of names) {
        const same = JSON.stringify(ra[phase][n]) === JSON.stringify(rb[phase][n]);
        const wantDiff = !!expectDiff && n.startsWith(expectDiff);
        const ok = wantDiff ? !same : same;
        if (!ok) fail++;
        rows.push({ phase, mesh: n, same, expected: wantDiff ? "diff" : "same", ok });
      }
    }
    if (JSON.stringify(ra.counts) !== JSON.stringify(rb.counts) && !expectDiff) fail++;
    report.cases[kc] = { countsA: ra.counts, countsB: rb.counts, rows };
    console.log(`keepout=${kc}：mesh 比對 ${rows.length} 項，不符預期 ${rows.filter((r) => !r.ok).length} 項；same=${rows.filter((r) => r.same).length}，diff=${rows.filter((r) => !r.same).length}`);
  }
} catch (e) {
  console.error(`探針失敗：${e.message}`);
  await browser.close();
  process.exit(2);
}
await browser.close();
report.fail = fail;
writeFileSync(out, JSON.stringify(report, null, 1) + "\n");
console.log(fail === 0 ? "判準成立（exit 0）" : `判準不成立：${fail} 項（exit 1）`);
process.exit(fail === 0 ? 0 : 1);
