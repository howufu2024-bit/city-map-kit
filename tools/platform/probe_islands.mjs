// 第二型站的瀏覽器探針（本機用，需要 Chrome 與外部專案的 playwright-core，同 shot.mjs 與 smoke.mjs）。
// 載入 <網址前綴>index.html?debug=1&time=720，等載入完成後讀 window.__kh 的欄位，與 --expect 的 JSON 比對，輸出一行 JSON。
// 預期鍵：islands（島數）、items（項目數，同時比對 items.rendered）、bridges（橋數）、labels（衛星島名牌數）、
//       links（{ total, initial, select: [{ island, visible }], all, evidence? }：初始可見數、依序選島後的可見數、showAll(true) 後的可見數，evidence 為 showAll 後各等級的可見數；
//       並檢查圖例在初始隱藏、showAll 後顯示、可見的 3D 線數等於 visible()），
//       ui（true：依序點 #btn-zoom-in、#btn-home、#time-seg 第 2 顆、#btn-help，之後時段按鈕為按下狀態、.help 顯示、主控台錯誤為 0），
//       card（{ item, rows }：以 __kh.items.open(item) 開卡後，card.open() 等於該 id、card.rows() 等於 rows，clear() 後 card.open() 為 null）。
// 另外固定檢查：主控台錯誤為 0、__kh.islands.select(第 1 島 id) 後 selected() 等於該 id、clear() 後為 null。
// 用法：node tools/platform/probe_islands.mjs --url http://127.0.0.1:8960/ --expect '{"islands":3,"items":3,"bridges":3,"labels":3}'
// --expect 範例（範本站：12 座島、48 筆內容、23 座橋）：--expect '{"islands":12,"items":48,"bridges":23}'；沒列出的鍵不檢查。
// 環境：PW_DIR 指向 playwright-core 資料夾，CHROME_PATH 指向 Chrome 執行檔（Windows 例：C:/Program Files/Google/Chrome/Application/chrome.exe）。
// 全部相符 exit 0，不符 exit 1，用法或環境錯誤 exit 2；--help 印出用法並 exit 0。
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { playwrightPaths } from "./local_paths.mjs";

const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）
const KEYS = ["islands", "items", "bridges", "labels", "card", "links", "ui"];
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const USAGE = [
  "用法：node tools/platform/probe_islands.mjs --url <網址前綴，結尾含 /> --expect '<JSON 物件>'",
  "",
  "範例（範本站：12 座島、48 筆內容、23 座橋）：",
  `  node tools/platform/probe_islands.mjs --url http://127.0.0.1:8972/ --expect '{"islands":12,"items":48,"bridges":23}'`,
  "",
  `--expect 是 JSON 物件，鍵可用：${KEYS.join("、")}；沒列出的鍵不檢查。另外固定檢查主控台錯誤為 0。`,
  `  只檢查島數與項目數：--expect '{"islands":12,"items":48}'`,
  `  不比對數值，只做固定檢查：--expect '{}'`,
  "",
  "環境：環境變數 PW_DIR 指向 playwright-core 資料夾，CHROME_PATH 指向 Chrome 執行檔（Windows 例：C:/Program Files/Google/Chrome/Application/chrome.exe），",
  "或寫在被忽略的 .local-paths.json。缺值時以結束碼 2 結束並印出設定方式。",
  "結束碼：0 全部相符，1 不符，2 用法或環境錯誤。",
].join(String.fromCharCode(10));
if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const base = arg("--url");
let expect;
try {
  expect = JSON.parse(arg("--expect", "{}"));
} catch {
  expect = null;
}
if (!base || !expect || typeof expect !== "object" || Array.isArray(expect)) {
  console.error(USAGE);
  process.exit(2);
}
const unknown = Object.keys(expect).filter((k) => !KEYS.includes(k));
if (unknown.length) {
  console.error(`不認得的預期鍵：${unknown.join("、")}（支援：${KEYS.join("、")}）`);
  process.exit(2);
}
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)(PW_DIR);

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror " + e));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("requestfailed", (r) => errors.push("requestfailed " + r.url()));
let actual = null;
let selection = null;
let card = null;
let links = null;
let ui = null;
try {
  await page.goto(`${base}index.html?debug=1&time=720`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || document.querySelector("#loading.error"), null, { timeout: 180000 });
  await page.waitForTimeout(1500);
  actual = await page.evaluate(() => {
    const k = window.__kh;
    return {
      islands: k.islands.count,
      items: k.items.count,
      rendered: k.items.rendered,
      bridges: k.bridges.count,
      labels: k.labels.items.filter((i) => i.kind === "satellite").length,
    };
  });
  selection = await page.evaluate(() => {
    const k = window.__kh;
    const first = k.islands.ids[0];
    k.islands.select(first);
    const picked = k.islands.selected();
    k.islands.clear();
    return { first, picked, cleared: k.islands.selected() };
  });
  if (expect.card) {
    card = await page.evaluate(async (id) => {
      const k = window.__kh;
      k.items.open(id);
      const opened = k.card.open();
      const rows = k.card.rows();
      const shown = document.querySelector("#ccard")?.classList.contains("open") === true;
      k.islands.clear();
      return { opened, rows, shown, closed: k.card.open(), hidden: document.querySelector("#ccard")?.classList.contains("open") === false };
    }, expect.card.item);
  }
  if (expect.links) {
    links = await page.evaluate((sels) => {
      const k = window.__kh;
      const out = { total: k.links.total, initial: k.links.visible(), initialLegend: k.links.legend(), select: [] };
      for (const id of sels) {
        k.islands.select(id);
        out.select.push({ island: id, visible: k.links.visible(), meshes: k.links.meshes() });
      }
      k.islands.clear();
      out.cleared = k.links.visible();
      k.links.showAll(true);
      out.all = k.links.visible();
      out.meshes = k.links.meshes();
      out.evidence = k.links.evidence();
      out.legend = k.links.legend();
      out.pressed = document.querySelector("#btn-links")?.getAttribute("aria-pressed");
      k.links.showAll(false);
      out.after = k.links.visible();
      return out;
    }, expect.links.select.map((s) => s.island));
  }
  if (expect.ui) {
    await page.click("#btn-zoom-in");
    await page.click("#btn-home");
    await page.click("#time-seg button:nth-of-type(2)");
    await page.click("#btn-help");
    ui = await page.evaluate(() => ({
      helpHidden: document.querySelector(".help")?.hidden,
      timePressed: document.querySelector("#time-seg button:nth-of-type(2)")?.getAttribute("aria-pressed"),
      steps: document.querySelectorAll(".help .help-dots i").length,
    }));
  }
} catch (e) {
  errors.push("探針例外 " + e.message);
}
await browser.close();

const mismatch = [];
if (!actual) mismatch.push("載入失敗");
else {
  for (const k of Object.keys(expect)) if (k !== "card" && k !== "links" && k !== "ui" && actual[k] !== expect[k]) mismatch.push(`${k}：預期 ${expect[k]}，實際 ${actual[k]}`);
  if ("items" in expect && actual.rendered !== expect.items) mismatch.push(`items.rendered：預期 ${expect.items}，實際 ${actual.rendered}`);
  if (expect.card) {
    if (!card || card.opened !== expect.card.item) mismatch.push(`card.open：預期 ${expect.card.item}，實際 ${card?.opened}`);
    else if (card.rows !== expect.card.rows) mismatch.push(`card.rows：預期 ${expect.card.rows}，實際 ${card.rows}`);
    if (card && (!card.shown || card.closed !== null || !card.hidden)) mismatch.push(`卡片顯示與關閉：${JSON.stringify(card)}`);
  }
  if (expect.ui && (!ui || ui.helpHidden !== false || ui.timePressed !== "true" || ui.steps !== 3)) mismatch.push(`ui：${JSON.stringify(ui)}`);
  if (expect.links) {
    const L = expect.links;
    const bad = (what, want, got) => mismatch.push(`links.${what}：預期 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`);
    if (!links) mismatch.push("links：未取得");
    else {
      if (links.total !== L.total) bad("total", L.total, links.total);
      if (links.initial !== L.initial) bad("initial", L.initial, links.initial);
      if (links.initialLegend !== false) bad("initialLegend", false, links.initialLegend);
      L.select.forEach((s, i) => {
        if (links.select[i].visible !== s.visible) bad(`select[${s.island}]`, s.visible, links.select[i].visible);
        if (links.select[i].meshes !== s.visible) bad(`select[${s.island}].meshes`, s.visible, links.select[i].meshes);
      });
      if (links.cleared !== 0) bad("cleared", 0, links.cleared);
      if (links.all !== L.all) bad("all", L.all, links.all);
      if (links.meshes !== L.all) bad("meshes", L.all, links.meshes);
      if (L.evidence && JSON.stringify(links.evidence) !== JSON.stringify(L.evidence)) bad("evidence", L.evidence, links.evidence);
      if (links.legend !== true || links.pressed !== "true" || links.after !== 0) bad("圖例與按鈕", { legend: true, pressed: "true", after: 0 }, { legend: links.legend, pressed: links.pressed, after: links.after });
    }
  }
  if (!selection || selection.picked !== selection.first || selection.cleared !== null) mismatch.push(`選取：${JSON.stringify(selection)}`);
}
const ok = mismatch.length === 0 && errors.length === 0;
console.log(JSON.stringify({ url: base, expect, actual, selection, card, links, ui, errors, mismatch, ok }));
process.exit(ok ? 0 : 1);
