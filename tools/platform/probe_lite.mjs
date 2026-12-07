// 降級測試站（tools/platform/fixtures/city-lite：features 全關、api 為空字串）的瀏覽器探針（本機用，需要 Chrome 與外部專案的 playwright-core，同 shot.mjs 與 smoke.mjs）。
// 載入 <網址前綴>index.html?debug=1&time=720，等載入完成後斷言：
//   __kh.rail.stub、__kh.trains.stub、__kh.vessels.stub 皆為 true；
//   主控台錯誤 0（不排除 Failed to load resource）、頁面例外 0、請求失敗 0、HTTP >= 400 的回應 0；
//   對 /auth/、/api/ 開頭路徑的請求數 0（不分來源網域）；
//   #btn-stamps、#btn-routes、#btn-login 的 hidden 皆為 true。
// 用法：node tools/platform/probe_lite.mjs --url http://127.0.0.1:8964/web/
// 全部相符 exit 0，不符 exit 1，用法或環境錯誤 exit 2。輸出一行 JSON。
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { playwrightPaths } from "./local_paths.mjs";

const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const base = arg("--url");
if (!base) {
  console.error("用法：--url <網址前綴，結尾含 />");
  process.exit(2);
}
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)(PW_DIR);

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
await ctx.addInitScript(() => {
  try {
    localStorage.setItem("khmap.help.v1", "1");
  } catch {}
});
const page = await ctx.newPage();
const errors = [];
const bad = [];
const apiReqs = [];
page.on("pageerror", (e) => errors.push("pageerror " + e));
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("requestfailed", (r) => errors.push("requestfailed " + r.url()));
page.on("request", (r) => {
  const p = new URL(r.url()).pathname;
  if (p.startsWith("/auth/") || p.startsWith("/api/")) apiReqs.push(r.url());
});
page.on("response", (r) => {
  if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
});

let actual = null;
let fatal = null;
try {
  await page.goto(`${base}index.html?debug=1&time=720`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || document.querySelector("#loading.error"), null, { timeout: 180000 });
  await page.waitForTimeout(2500);
  actual = await page.evaluate(() => {
    const kh = window.__kh || {};
    const hid = (id) => document.getElementById(id)?.hidden === true;
    return {
      error: !!document.querySelector("#loading.error"),
      ready: document.documentElement.dataset.ready === "1",
      railStub: kh.rail?.stub === true,
      trainsStub: kh.trains?.stub === true,
      vesselsStub: kh.vessels?.stub === true,
      hidden: { stamps: hid("btn-stamps"), routes: hid("btn-routes"), login: hid("btn-login") },
    };
  });
} catch (e) {
  fatal = String(e);
}
await browser.close();

const checks = actual
  ? {
      ready: actual.ready && !actual.error,
      railStub: actual.railStub,
      trainsStub: actual.trainsStub,
      vesselsStub: actual.vesselsStub,
      consoleErrors0: errors.length === 0,
      http400_0: bad.length === 0,
      apiRequests0: apiReqs.length === 0,
      hiddenStamps: actual.hidden.stamps,
      hiddenRoutes: actual.hidden.routes,
      hiddenLogin: actual.hidden.login,
    }
  : {};
const ok = !fatal && Object.keys(checks).length > 0 && Object.values(checks).every(Boolean);
console.log(JSON.stringify({ url: base, checks, errors, http400: bad, apiRequests: apiReqs, fatal, ok }));
process.exit(ok ? 0 : 1);
