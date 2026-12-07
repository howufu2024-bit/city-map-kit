// 引擎單獨啟動的煙霧測試（本機用，需要 Chrome 與外部專案的 playwright-core，同 shot.mjs）。
// 以 ?modules= 覆寫啟用清單（只有本機頁面接受）：空字串為只有引擎；也可指定 real-terrain 等。
// 檢查：載入完成（#loading 不是 error 且 data-ready 為 1）、主控台沒有錯誤、截圖有浮島與海（不是全黑或單色）。
// 用法：node tools/platform/smoke.mjs --url http://127.0.0.1:8940/web/ [--modules ""] [--out <截圖路徑>]
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SITE } from "../../web/js/site.js";
import { playwrightPaths } from "./local_paths.mjs";

const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)(PW_DIR);
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const base = arg("--url");
if (!base) { console.error("用法：--url <網址前綴，結尾含 /> [--modules <id,id>] [--out <png>]"); process.exit(2); }
const modules = arg("--modules", "");
const out = arg("--out", null);

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 640, height: 420 }, reducedMotion: "reduce" });
await ctx.addInitScript(() => { try { localStorage.setItem("khmap.help.v1", "1"); } catch {} });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror " + e));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
if (SITE.api) await page.route(new URL(SITE.api).origin + "/**", (r) => r.abort());
await page.goto(`${base}index.html?time=720&modules=${encodeURIComponent(modules)}`);
await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || document.querySelector("#loading.error"), null, { timeout: 180000 });
await page.waitForTimeout(2500);
const state = await page.evaluate(() => ({ error: !!document.querySelector("#loading.error"), ready: document.documentElement.dataset.ready === "1" }));
const png = await page.screenshot({ timeout: 170000 });
if (out) { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, png); }
// 非全黑或單色：以空白頁 canvas 統計不同顏色的數量與平均亮度
const stat = await page.evaluate(async (b64) => {
  const blob = await (await fetch("data:image/png;base64," + b64)).blob();
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext("2d");
  g.drawImage(bmp, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const seen = new Set();
  let sum = 0;
  for (let i = 0; i < d.length; i += 4 * 7) { seen.add((d[i] >> 3) * 1024 + (d[i + 1] >> 3) * 32 + (d[i + 2] >> 3)); sum += d[i] + d[i + 1] + d[i + 2]; }
  return { colors: seen.size, mean: sum / (d.length / 4 / 7) / 3 };
}, png.toString("base64"));
await browser.close();
const ok = state.ready && !state.error && errors.length === 0 && stat.colors > 50 && stat.mean > 30;
console.log(JSON.stringify({ modules, ...state, errors, ...stat, ok }));
process.exit(ok ? 0 : 1);
