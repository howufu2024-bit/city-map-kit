// 截圖與像素比對工具（只在本機使用）。
// 借用外部專案的 playwright-core（本專案沒有 package.json 與 node_modules），路徑不存在時印出明確錯誤。
// 用法：
//   拍攝：node tools/platform/shot.mjs --url http://127.0.0.1:8940/web/ --out <目錄> [--only S01,S04]
//   比對：node tools/platform/shot.mjs --compare <目錄 A> <目錄 B> [--diff <差異圖目錄>] [--report <報告.json>]
// 畫面清單見 doc/plan-phase2-engine-split-20261127.md 第 8.5 節。
// 固定手段：凍結 performance.now 與 Date、載入後逐幀推進固定場景時間（見 shoot 上方說明）；
// 攔截正式 API；軟體繪製（swiftshader）。
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SITE } from "../../web/js/site.js";
import { playwrightPaths } from "./local_paths.mjs";

const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）

function loadPlaywright() {
  if (PW_PROBLEM) {
    console.error(PW_PROBLEM);
    process.exit(2);
  }
  return createRequire(import.meta.url)(PW_DIR);
}

const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const MOBILE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true };

// 每個畫面：query 為網址參數，device 為桌機或手機，motion 為 reduce 或 no-preference，act 為載入後操作。
export const SHOTS = [
  { id: "S01", query: "time=720" },
  { id: "S02", query: "time=1260" },
  { id: "S03", query: "time=720", motion: "no-preference" },
  { id: "S04", query: "time=720&poi=kh-0001" },
  { id: "S05", query: "time=720&route=day-qijin" },
  { id: "S06", query: "time=720", act: async (page) => { await page.click("#btn-stamps"); } },
  { id: "S07", query: "time=720", act: async (page) => { await page.dispatchEvent(".search", "pointerdown"); } },
  { id: "S08", query: "time=720&view=airport" },
  { id: "S09", query: "time=720&view=-42,8,30,0" },
  { id: "S10", query: "time=720&lang=en" },
  { id: "S11", query: "time=720&lang=en&poi=kh-0001" },
  { id: "S12", query: "time=720", mobile: true },
  { id: "S13", query: "time=720&poi=kh-0001", mobile: true },
  { id: "S14", query: "time=720&route=day-qijin", mobile: true },
  { id: "S15", query: "time=720&day=1", act: async (page) => { await page.click("#meal-now"); } },
];

// 固定時間（2026-11-29 改寫，取代 Playwright 時鐘）：
// 頁面的 performance.now 與 Date 凍結在固定值，setTimeout 與 requestAnimationFrame 照實際時間跑（載入照常進行）。
// 凍結期間不論跑了幾幀，dt 都是 0，主迴圈的累加器、飛行、浮動、列車、水面都不動；載入與 onReady 的網路等待快慢因此不影響畫面。
// 載入完成並靜置後，才以每步 STEP_MS、每步等一幀的方式推進固定的場景時間，畫面只取決於步數。
// CSS 動畫與轉場依實際時間，截圖時以 animations: "disabled" 固定到終點。
const T0 = 100000; // 凍結的 performance.now（毫秒）
const EPOCH = Date.parse("2026-11-20T12:00:00+08:00"); // 凍結的 Date
const STEP_MS = 32; // 小於 RENDER.maxDt（80 ms）、大於 1/RENDER.animFps，每步都跑一次動畫節拍
const SETTLE_MS = Number(process.env.SHOT_SETTLE || 3000); // 載入完成後的實際靜置時間（時間凍結中）
const SCENE_MS = 4000; // 載入後推進的場景時間
const ACT_MS = 1000; // 操作後推進的場景時間

async function advance(page, ms) {
  for (let t = 0; t < ms; t += STEP_MS) await page.evaluate((s) => window.__shot.step(s), STEP_MS);
}

async function shoot(browser, base, shot, outDir, log) {
  const dev = shot.mobile ? MOBILE : DESKTOP;
  const ctx = await browser.newContext({ ...dev, reducedMotion: shot.motion || "reduce", locale: "zh-TW", timezoneId: "Asia/Taipei" });
  await ctx.addInitScript(([T0, EPOCH]) => {
    try { localStorage.setItem("khmap.help.v1", "1"); } catch {}
    let vt = T0;
    Object.defineProperty(performance, "now", { value: () => vt, configurable: true });
    const RealDate = Date;
    class FrozenDate extends RealDate {
      constructor(...a) { if (a.length) super(...a); else super(EPOCH + vt - T0); }
      static now() { return EPOCH + vt - T0; }
    }
    window.Date = FrozenDate;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf(() => cb(vt));
    // 推進場景時間一步，等兩個畫格（主迴圈以新時間跑完一幀並繪製）
    window.__shot = { step: (ms) => { vt += ms; return new Promise((r) => raf(() => raf(r))); } };
  }, [T0, EPOCH]);
  const page = await ctx.newPage();
  page.setDefaultTimeout(240000); // 軟體繪製加上多支並行時，goto 與截圖都可能超過預設 30 秒
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  if (SITE.api) await page.route(new URL(SITE.api).origin + "/**", (r) => r.abort());
  const url = `${base}index.html?${shot.query}`;
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || !!document.querySelector("#loading.error"), null, { timeout: 600000, polling: 200 });
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(SETTLE_MS);
  await advance(page, SCENE_MS);
  if (shot.act) {
    await shot.act(page);
    await page.waitForTimeout(500);
    await advance(page, ACT_MS);
  }
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, `${shot.id}.png`), animations: "disabled" });
  await ctx.close();
  log(`${shot.id} 完成${errors.length ? "；主控台錯誤 " + errors.length + " 筆：" + errors.slice(0, 3).join(" | ") : ""}`);
  return errors;
}

// 以空白頁 canvas 逐像素比較兩張 PNG，回傳差異像素數；dumpDiff 為差異圖路徑。
async function comparePng(page, fileA, fileB, dumpDiff) {
  const a = readFileSync(fileA).toString("base64");
  const b = readFileSync(fileB).toString("base64");
  const r = await page.evaluate(async ([a, b]) => {
    const load = async (s) => {
      const blob = await (await fetch("data:image/png;base64," + s)).blob();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      return { w: bmp.width, h: bmp.height, d: g.getImageData(0, 0, bmp.width, bmp.height) };
    };
    const A = await load(a), B = await load(b);
    if (A.w !== B.w || A.h !== B.h) return { size: false, a: [A.w, A.h], b: [B.w, B.h] };
    const out = new ImageData(A.w, A.h);
    let diff = 0, big = 0, maxd = 0, minX = A.w, minY = A.h, maxX = -1, maxY = -1;
    for (let i = 0; i < A.d.data.length; i += 4) {
      const dr = Math.abs(A.d.data[i] - B.d.data[i]), dg = Math.abs(A.d.data[i + 1] - B.d.data[i + 1]), db = Math.abs(A.d.data[i + 2] - B.d.data[i + 2]);
      const d = Math.max(dr, dg, db);
      if (d > 0) {
        diff++; if (d > 8) big++; if (d > maxd) maxd = d;
        const p = i / 4, x = p % A.w, y = (p - x) / A.w;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        out.data[i] = 255; out.data[i + 1] = 0; out.data[i + 2] = 0; out.data[i + 3] = 255;
      } else {
        out.data[i] = A.d.data[i]; out.data[i + 1] = A.d.data[i + 1]; out.data[i + 2] = A.d.data[i + 2]; out.data[i + 3] = 70;
      }
    }
    let png = null;
    if (diff > 0) {
      const c = document.createElement("canvas");
      c.width = A.w; c.height = A.h;
      c.getContext("2d").putImageData(out, 0, 0);
      png = c.toDataURL("image/png").split(",")[1];
    }
    return { size: true, diff, big, maxd, bbox: diff ? [minX, minY, maxX, maxY] : null, png };
  }, [a, b]);
  if (r.png && dumpDiff) { mkdirSync(join(dumpDiff, ".."), { recursive: true }); writeFileSync(dumpDiff, Buffer.from(r.png, "base64")); }
  delete r.png;
  return r;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
}

const { chromium } = loadPlaywright();
const launchOpts = { executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] };

if (process.argv.includes("--compare")) {
  const i = process.argv.indexOf("--compare");
  const dirA = process.argv[i + 1], dirB = process.argv[i + 2];
  const diffDir = arg("--diff");
  const reportFile = arg("--report");
  const browser = await chromium.launch(launchOpts);
  const page = await browser.newPage();
  await page.goto("about:blank");
  const report = {};
  let total = 0, totalBig = 0;
  for (const f of readdirSync(dirA).filter((x) => x.endsWith(".png")).sort()) {
    if (!existsSync(join(dirB, f))) { report[f] = { missing: true }; total++; continue; }
    const r = await comparePng(page, join(dirA, f), join(dirB, f), diffDir ? join(diffDir, `diff-${f}`) : null);
    report[f] = r;
    total += r.size === false ? 1 : r.diff;
    totalBig += r.size === false ? 1 : r.big;
    console.log(`${f}\t${r.size === false ? "尺寸不同" : "差異像素 " + r.diff + (r.diff ? `（通道差>8 者 ${r.big}，最大通道差 ${r.maxd}，範圍 ${r.bbox.join(",")}）` : "")}`);
  }
  await browser.close();
  if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(`差異像素總計 ${total}；通道差>8 的像素總計 ${totalBig}`);
  process.exit(total === 0 ? 0 : 1);
} else {
  const base = arg("--url");
  const out = arg("--out");
  if (!base || !out) { console.error("用法：--url <網址前綴，結尾含 /> --out <目錄> [--only S01,S02]"); process.exit(2); }
  const only = arg("--only")?.split(",");
  const browser = await chromium.launch(launchOpts);
  let bad = 0;
  const jobs = Number(arg("--jobs")) || 3;
  const queue = SHOTS.filter((s) => !only || only.includes(s.id));
  const worker = async () => {
    for (let s; (s = queue.shift());) {
      try {
        let res;
        for (let attempt = 1; ; attempt++) {
          try { res = await shoot(browser, base, s, out, console.log); break; } catch (e) { if (attempt >= 3) throw e; console.log(`${s.id} 第 ${attempt} 次失敗，重試：${String(e.message).split("\n")[0]}`); }
        }
        const errs = res.filter((e) => !e.startsWith("Failed to load resource"));
        if (errs.length) { bad++; console.error(`${s.id} 主控台錯誤：${errs.join(" | ")}`); }
      } catch (e) { console.error(`${s.id} 失敗：${e.message}`); bad++; }
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  await browser.close();
  process.exit(bad ? 1 : 0);
}
