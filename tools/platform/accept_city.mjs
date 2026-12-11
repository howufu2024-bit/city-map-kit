// 城市瀏覽器驗收（第 5 階段計畫 2.11 節）：對已組站並供站的城市（馬祖）載入頁面，逐項斷言島、區、歸屬、無軌道、景點數、真實滑鼠點選，並截圖。
// 用法：node tools/platform/accept_city.mjs --url http://127.0.0.1:8962/web/ --expect cities/matsu/expect.json --shots shots/p5/matsu [--override <鍵>=<值>]
//   --url     網址前綴（結尾含 /）；站台資料以 <url 的 web/ 上一層>/data/ 的網路請求讀取，不讀本機檔
//   --override 只供自我驗證（故意改錯預期值、確認 exit 1）。鍵可用 expect.json 的頂層鍵或 membership.<鄉名>；
//              原值為陣列時，值以逗號分隔改寫成陣列（例：islands=3 把島名單改成 ["3"]；membership.莒光鄉=東莒 改成只剩東莒）；原值為數字時改寫成數字
// 全部相符 exit 0，不符 exit 1，環境或用法錯誤 exit 2。輸出一行 JSON 摘要。
// 需要 Chrome 與外部專案的 playwright-core（同 shot.mjs、accept_islands.mjs）。three.js 由 CDN 載入，需要網路。
// 景點計數欄位：travel.js 的 ctx.exposeDebug 提供 poi，poi.js 回傳物件的 items 即 data.pois（已建立的景點）；以 __kh.poi.items.length 為準。
// 全部景點開卡檢查：對每筆景點呼叫 __kh.poi.selectById(id)（含沒有 walknet 停靠點的景點），斷言卡片開啟、無例外。
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { countChecks, overviewChecks } from "./accept_expect.mjs";
import { playwrightPaths } from "./local_paths.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
// 路徑由環境變數 PW_DIR（playwright-core 資料夾）、CHROME_PATH（chrome.exe）或被忽略的 .local-paths.json 提供，不必改本檔
const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const usage = () => {
  console.error("用法：node tools/platform/accept_city.mjs --url <網址前綴，結尾含 /> --expect <expect.json> --shots <截圖目錄> [--override 鍵=值]");
  process.exit(2);
};
const base = arg("--url");
const expectPath = arg("--expect");
const shotsDir = arg("--shots");
if (!base || !expectPath || !shotsDir || !base.endsWith("/")) usage();
if (!existsSync(expectPath)) {
  console.error(`找不到預期檔：${expectPath}`);
  process.exit(2);
}
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}

const EXPECT = JSON.parse(readFileSync(expectPath, "utf8"));
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] !== "--override") continue;
  const kv = process.argv[i + 1] || "";
  const eq = kv.indexOf("=");
  if (eq < 0) usage();
  const key = kv.slice(0, eq);
  const raw = kv.slice(eq + 1);
  const [k1, k2] = key.split(".");
  const holder = k2 === undefined ? EXPECT : EXPECT[k1];
  const k = k2 === undefined ? k1 : k2;
  if (!holder || typeof holder !== "object" || !(k in holder)) {
    console.error(`--override 不認得：${kv}`);
    process.exit(2);
  }
  holder[k] = Array.isArray(holder[k]) ? raw.split(",") : typeof holder[k] === "number" ? Number(raw) : raw;
}

const log = (m) => { if (process.env.ACCEPT_LOG) console.error(`[${new Date().toISOString().slice(11, 19)}] ${m}`); };
const mismatch = [];
const check = (name, want, got) => {
  if (JSON.stringify(want) !== JSON.stringify(got)) mismatch.push(`${name}：預期 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`);
};
const sameSet = (a, b) => JSON.stringify([...new Set(a)].sort()) === JSON.stringify([...new Set(b)].sort());

mkdirSync(shotsDir, { recursive: true });
const { chromium } = createRequire(import.meta.url)(PW_DIR);
const ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
let browser = null;
const summary = {};
let exitCode = 1;

try {
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ARGS });
  const errors = [];
  const bad = [];
  const apiReqs = [];
  const blocked = [];
  // 站台設定的正式 API 網域：本機驗收時一律攔截（比照 shot.mjs），攔截數另計，不計入 errors 與 requestfailed
  const siteSrc = await (await fetch(new URL("js/site.js", base).href)).text();
  const apiMatch = /"api":\s*"(https?:\/\/[^"]+)"/.exec(siteSrc);
  const apiOrigin = apiMatch ? new URL(apiMatch[1]).origin : null;
  const isBlocked = (u) => !!apiOrigin && new URL(u).origin === apiOrigin;
  const foreign = [];
  const baseOrigin = new URL(base).origin;
  const track = (page, tag) => {
    if (apiOrigin) page.route(apiOrigin + "/**", (r) => { blocked.push(r.request().url()); return r.abort(); });
    page.on("pageerror", (e) => errors.push(`[${tag}] pageerror ${e}`));
    page.on("console", (m) => {
      if (m.type() !== "error") return;
      // 攔截正式 API 造成的載入失敗訊息（訊息帶網址或 ERR_FAILED）：僅排除指向該網域者
      const loc = m.location()?.url || "";
      if (isBlocked(loc || "about:blank") || (apiOrigin && m.text().includes(apiOrigin))) return;
      errors.push(`[${tag}] ${m.text()}`);
    });
    page.on("requestfailed", (r) => { if (!isBlocked(r.url())) errors.push(`[${tag}] requestfailed ${r.url()}`); });
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.protocol === "data:" || u.protocol === "blob:") return;
      if (isBlocked(r.url())) return;
      if (u.origin !== baseOrigin && u.origin !== "https://cdn.jsdelivr.net") foreign.push(r.url()); // 3D 函式庫來自固定的套件 CDN，其餘外部網域一律算違規
      if (u.pathname.startsWith("/api/") || u.pathname.startsWith("/auth/")) apiReqs.push(r.url());
    });
    page.on("response", (r) => {
      if (r.status() >= 400) bad.push(`${r.status()} ${r.url()}`);
    });
  };
  const newCtx = (w, h, mobile = false) =>
    browser.newContext({ viewport: { width: w, height: h }, reducedMotion: "reduce", ...(mobile ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}) }).then(async (c) => {
      await c.addInitScript(() => {
        try {
          localStorage.setItem("khmap.help.v1", "1");
        } catch {}
      });
      return c;
    });
  const load = async (page, qs) => {
    await page.goto(`${base}index.html?debug=1&time=720${qs}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || document.querySelector("#loading.error"), null, { timeout: 180000 });
    await page.waitForTimeout(1500);
    return page.evaluate(() => !document.querySelector("#loading.error") && document.documentElement.dataset.ready === "1");
  };

  const ctx = await newCtx(1440, 900);
  const page = await ctx.newPage();
  track(page, "zh");

  // 1. 中文版載入
  check("中文版載入完成", true, await load(page, ""));

  // 資料檔（經網路，與頁面所讀相同）
  const dataUrl = new URL("../data/", base).href;
  const getJson = async (p) => (await fetch(dataUrl + p)).json();
  const scene = await getJson("geo/scene.json");
  const itemsJson = await getJson("items.json");

  log("// 3. 島名牌");
  // 3. 島名牌
  const labels = await page.evaluate(() => window.__kh.labels.items.map((i) => ({ cls: i.cls || null, kind: i.kind, text: i.text })));
  const isleTexts = labels.filter((l) => l.cls === "isle").map((l) => l.text);
  check("島名牌（cls=isle）", [...EXPECT.islands].sort(), [...new Set(isleTexts)].sort());
  check("島名牌數量等於島數", EXPECT.islands.length, isleTexts.length);

  // 3b. 桌機全景（載入後的預設鏡頭）：顯示 EXPECT.overviewIsles 個鄉名牌（名稱等於島名單）、不顯示區名牌，且每個鄉名牌都在畫面內
  const ov = await page.evaluate(() => {
    const vis = (cls) => window.__kh.labels.items.filter((i) => i.cls === cls && i.shown && !i.el.classList.contains("off")).map((i) => {
      const r = i.el.getBoundingClientRect();
      return { text: i.text, inView: r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight };
    });
    return { isle: vis("isle"), sub: vis("sub"), dist: window.__kh.nav.dist ?? null };
  });
  for (const [n, w, g] of overviewChecks(EXPECT, ov)) check(n, w, g);
  summary.overview = ov;

  // 4. 區名牌與歸屬
  const subTexts = labels.filter((l) => l.cls === "sub").map((l) => l.text);
  for (const d of EXPECT.districtsInclude) check(`區名牌含「${d}」`, true, subTexts.some((t) => t.includes(d)));
  check("區名牌數量等於場景區數", scene.districts.length, subTexts.length);
  for (const [n, w, g] of countChecks(EXPECT, scene)) check(n, w, g);
  const sceneIsland = (n) => scene.islands.find((i) => i.name === n);
  for (const [town, want] of Object.entries(EXPECT.membership)) {
    const isl = sceneIsland(town);
    check(`${town} 存在於 scene.json`, true, !!isl);
    if (!isl) continue;
    // 雙向：預期的每個區都在該鄉，該鄉的每個區也都在預期內（含「含」比對，區名可帶後綴）
    for (const d of want) check(`${town} 含區「${d}」`, true, isl.districts.some((x) => x.includes(d)));
    for (const x of isl.districts) check(`${town} 的區「${x}」在預期內`, true, want.some((d) => x.includes(d)));
    for (const [other, o] of scene.islands.map((i) => [i.name, i])) {
      if (other === town) continue;
      for (const d of want) check(`「${d}」不在 ${other}`, false, o.districts.some((x) => x.includes(d)));
    }
  }

  // 5. 無軌道
  const stubs = await page.evaluate(() => ({ rail: window.__kh.rail?.stub === true, trains: window.__kh.trains?.stub === true, vessels: window.__kh.vessels?.stub === true }));
  check("__kh.rail.stub", true, stubs.rail);
  check("__kh.trains.stub", true, stubs.trains);
  // expect.vesselsEnabled 為 true（馬祖步驟 9 起，features.vessels 開啟）時，船與機場必須真的建立，不得是空物件
  const vesselsOn = EXPECT.vesselsEnabled === true;
  check("__kh.vessels.stub", !vesselsOn, stubs.vessels);
  if (vesselsOn) {
    const pos = await page.evaluate(() => window.__kh.vessels?.positions?.() ?? null);
    check("船隻數量大於 0", true, !!pos && pos.boats.length > 0);
    check("飛機數量大於 0", true, !!pos && pos.planes.length > 0);
  }
  check("scene.rail 長度", 0, scene.rail.length);
  check("scene.stations 長度", 0, scene.stations.length);

  log("// 6. 景點數與全部開卡");
  // 6. 景點數與全部開卡
  check("items.json 項數 >= itemsMin", true, itemsJson.items.length >= EXPECT.itemsMin);
  const poiCount = await page.evaluate(() => window.__kh.poi.items.length);
  check("__kh.poi 景點數等於 items.json", itemsJson.items.length, poiCount);
  const openAll = await page.evaluate(async () => {
    const k = window.__kh;
    const res = { failed: [], noStopOpened: [] };
    for (const p of k.poi.items) {
      try {
        k.poi.selectById(p.id, false);
        await new Promise((r) => setTimeout(r, 60));
        const ok = k.poi.selected?.id === p.id && document.querySelector(".card.open") !== null;
        if (!ok) res.failed.push(p.id);
      } catch (e) {
        res.failed.push(`${p.id}:${e}`);
      }
    }
    k.poi.select(-1);
    return res;
  });
  check("每筆景點都能開卡", [], openAll.failed);
  await page.evaluate(() => window.__kh.poi.select(-1));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  log("// 活性");
  // 活性：動物旅客與動畫持續跑（rAF 不卡死）
  const frames = await page.evaluate(() => new Promise((res) => { let n = 0; const t0 = performance.now(); const f = () => { n++; if (performance.now() - t0 < 4000) requestAnimationFrame(f); else res(n); }; requestAnimationFrame(f); }));
  check("4 秒內 requestAnimationFrame 次數 > 0", true, frames > 0);

  log("// 7. 真實滑鼠點選");
  // 7. 真實滑鼠點選
  const mouse = { isles: {}, subs: {} };
  const goHome = async () => {
    await page.evaluate(() => { const k = window.__kh; const h = k.home(); k.nav.jump({ target: h.target, dist: h.dist }); });
    await page.waitForTimeout(800);
  };
  // 等名牌穩定：main 無 has-sub、所有可見名牌 rect 連續兩次相同、名牌中心的最上層元素屬於名牌；逾時只回傳 false，由後續斷言判不符
  const settle = async (timeout = 15000) => {
    const t0 = Date.now();
    let prev = "";
    while (Date.now() - t0 < timeout) {
      const cur = await page.evaluate(() => {
        if (document.querySelector("main.has-sub, .has-sub")) return null;
        const rs = [];
        for (const i of window.__kh.labels.items) {
          const r = i.el.getBoundingClientRect();
          if (r.width <= 0 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) continue;
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!top || !top.closest(".lb")) return null;
          rs.push([i.text, Math.round(r.left * 10), Math.round(r.top * 10), Math.round(r.width * 10)].join(","));
        }
        return rs.length ? rs.join(";") : null;
      });
      if (cur && cur === prev) return true;
      prev = cur || "";
      await page.waitForTimeout(400);
    }
    return false;
  };
  // 島名牌只在鏡頭距離 >= LABELS.islandNear 時顯示（桌機的全景距離略小於此值，改顯示區名牌）：點島名牌前先退到略大於該值、仍在 nav 上限內的距離
  const goFar = async () => {
    await page.evaluate(async () => {
      const k = window.__kh;
      const c = await import("/web/js/config.js");
      const h = k.home();
      k.nav.jump({ target: h.target, dist: Math.max(h.dist, c.LABELS.islandNear * 1.1) });
    });
    await page.waitForTimeout(3000); // 下限：名牌淡入需要時間，太早點會落在尚未可點的名牌上
    await settle();
  };
  const hereText = () => page.evaluate(() => `${document.querySelector(".here")?.textContent || ""}|${document.querySelector(".here-sub")?.textContent || ""}`);
  const labelPt = (text, cls) =>
    page.evaluate(([t, c]) => {
      const it = window.__kh.labels.items.find((i) => i.cls === c && i.text === t);
      const r = it?.el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return null;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return [x, y, !!top && !!top.closest(".lb")];
    }, [text, cls]);
  for (const town of EXPECT.islands) {
    await goFar();
    const pt = await labelPt(town, "isle");
    check(`${town} 名牌在畫面內`, true, !!pt);
    if (!pt) continue;
    check(`${town} 名牌最上層是名牌`, true, pt[2]);
    await page.mouse.click(pt[0], pt[1]);
    await page.waitForTimeout(1500);
    const here = await hereText();
    mouse.isles[town] = here;
    check(`點 ${town} 名牌後 .here 含鄉名`, true, here.split("|")[0].includes(town));
  }
  // 區名牌：先飛到莒光鄉（點島名牌），再點區名牌
  const subTargets = EXPECT.membership["莒光鄉"] || [];
  for (const d of ["西莒", "東莒"]) {
    if (!subTargets.some((x) => x.includes(d))) continue; // override 改寫過歸屬時，此項已由歸屬斷言判為不符
    await goFar();
    const ip = await labelPt("莒光鄉", "isle");
    if (!ip) { check("莒光鄉名牌在畫面內", true, false); continue; }
    await page.mouse.click(ip[0], ip[1]);
    await page.waitForTimeout(3000);
    const sp = await labelPt(d, "sub");
    check(`${d} 區名牌在畫面內`, true, !!sp);
    if (!sp) continue;
    await page.mouse.click(sp[0], sp[1]);
    await page.waitForTimeout(1500);
    const here = await hereText();
    mouse.subs[d] = here;
    check(`點 ${d} 區名牌後 .here 或 .here-sub 含「${d}」`, true, here.includes(d));
  }
  log("// 真實滑鼠點景點");
  // 真實滑鼠點景點：以 camera 把景點投影到螢幕，逐筆嘗試到成功為止（最多 8 筆）
  mouse.poi = null;
  const cand = await page.evaluate(() => window.__kh.poi.items.slice(0, 12).map((p) => ({ id: p.id, x: p.wx, z: p.wz, h: p.h })));
  for (const c of cand.slice(0, 8)) {
    await page.evaluate(() => window.__kh.poi.select(-1));
    await page.keyboard.press("Escape");
    const pt = await page.evaluate(([x, z, h]) => {
      const k = window.__kh;
      k.nav.jump({ target: new k.THREE.Vector3(x, k.limit.min.y, z), dist: 26 });
      k.camera.updateMatrixWorld();
      const v = new k.THREE.Vector3(x, k.limit.min.y + h + 0.6, z).project(k.camera);
      const r = k.renderer.domElement.getBoundingClientRect();
      return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
    }, [c.x, c.z, c.h ?? 0]);
    await page.waitForTimeout(700);
    await page.mouse.click(pt[0], pt[1]);
    await page.waitForTimeout(900);
    const st = await page.evaluate(() => ({ sel: window.__kh.poi.selected?.id ?? null, card: document.querySelector(".card.open") !== null }));
    if (st.sel && st.card) { mouse.poi = { id: c.id, opened: st.sel }; break; }
  }
  check("真實滑鼠點景點能開卡", true, !!mouse.poi);
  await page.keyboard.press("Escape");

  log("// 集章冊");
  // 選填斷言 stampsEnabled、stampTotal（D8 步驟 5）：stampsEnabled 為 true 時集章鈕未隱藏，點開集章冊、切到知識章分頁，計數文字為「已集 0 / k 章」，
  // 章格數與 data/quiz/quiz.json 的區數都等於 k（k = stampTotal）；為 false 時集章鈕必須隱藏
  if (EXPECT.stampsEnabled !== undefined) {
    const hidden = await page.evaluate(() => document.getElementById("btn-stamps").hidden);
    check("集章鈕顯示狀態（stampsEnabled）", EXPECT.stampsEnabled === true, !hidden);
    if (EXPECT.stampsEnabled === true) {
      const k = EXPECT.stampTotal;
      check("stampTotal 為正整數", true, Number.isInteger(k) && k > 0);
      await page.click("#btn-stamps");
      await page.waitForSelector("#stamps-tab-quiz", { timeout: 15000 });
      await page.click("#stamps-tab-quiz");
      await page.waitForSelector(".stamp-cell", { timeout: 15000 });
      const countText = ((await page.textContent(".stamps-count")) || "").trim();
      check("集章冊知識章計數文字", `已集 0 / ${k} 章`, countText);
      check("知識章章格數等於 stampTotal", k, await page.locator(".stamp-cell").count());
      const quizJson = await getJson("quiz/quiz.json");
      check("quiz.json 區數等於 stampTotal", k, Object.keys(quizJson.districts || {}).length);
      summary.stamps = { hidden, countText, cells: await page.locator(".stamp-cell").count() };
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
    }
  }

  log("// 一日行程");
  // 選填斷言 itineraries（D8 步驟 10）：預期為行程數（整數）。data/itineraries.json 的行程數等於預期；
  // 預期大於 0 時「路線」鈕未隱藏、路線清單（__kh.routes.list）的一日行程項數等於預期、選取第一條後折線 mesh 存在並在場景中；
  // 預期為 0 時「路線」鈕必須隱藏。鍵未提供時整段跳過（既有城市不受影響）
  if (EXPECT.itineraries !== undefined) {
    const want = EXPECT.itineraries;
    check("itineraries 預期為非負整數", true, Number.isInteger(want) && want >= 0);
    const itinFile = await fetch(dataUrl + "itineraries.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const itins = Array.isArray(itinFile?.itineraries) ? itinFile.itineraries : [];
    check("data/itineraries.json 行程數等於 itineraries", want, itins.length);
    const routesHidden = await page.evaluate(() => document.getElementById("btn-routes").hidden);
    check("路線鈕顯示狀態（itineraries 大於 0 時顯示）", want > 0, !routesHidden);
    if (want > 0 && itins.length > 0) {
      const listed = await page.evaluate(() => (window.__kh.routes?.list ?? []).filter((r) => r.day).map((r) => r.id));
      check("路線清單的一日行程項數等於 itineraries", want, listed.length);
      check("路線清單的一日行程 id 等於 itineraries.json", itins.map((i) => i.id), listed);
      const sel = await page.evaluate((id) => {
        const k = window.__kh;
        const b = k.routes.select(id);
        const m = b?.mesh;
        const res = { ok: !!b, name: m?.name ?? null, inScene: !!m && k.routes.group.children.includes(m), pts: b?.res?.pts?.length ?? 0, ferry: !!b?.res?.legs?.some((l) => l.ferry), connected: b?.res?.ok === true };
        k.routes.select(null);
        return res;
      }, itins[0].id);
      check("選取第一條行程後折線 mesh 存在", `route-${itins[0].id}`, sel.name);
      check("折線 mesh 在路線群組內", true, sel.inScene);
      check("折線點數大於 1", true, sel.pts > 1);
      check("第一條行程全部路段連通", true, sel.connected);
      summary.itineraries = { count: itins.length, listed: listed.length, first: itins[0].id, mesh: sel.name, pts: sel.pts, ferry: sel.ferry };
    } else {
      summary.itineraries = { count: itins.length, routesHidden };
    }
  }

  log("// 2. 英文版載入");
  // 2. 英文版載入
  const ctxEn = await newCtx(1440, 900);
  const pageEn = await ctxEn.newPage();
  track(pageEn, "en");
  check("英文版載入完成", true, await load(pageEn, "&lang=en"));
  check("英文版島名牌數", EXPECT.islands.length, await pageEn.evaluate(() => window.__kh.labels.items.filter((i) => i.cls === "isle").length));
  // 選填斷言 poiEnCount（第 6 階段步驟 4）：英文版載入後 __kh.poi.items 中有 name_en 的筆數等於預期，且逐筆等於 poi-en.json（id 與英文名皆相同）
  if (EXPECT.poiEnCount !== undefined) {
    const poiEnFile = (await getJson("poi/poi-en.json")).items ?? {};
    const wantEn = Object.fromEntries(Object.entries(poiEnFile).map(([id, v]) => [id, v.name_en]));
    const gotEn = await pageEn.evaluate(() => Object.fromEntries(window.__kh.poi.items.filter((p) => p.name_en).map((p) => [p.id, p.name_en])));
    check("英文版有 name_en 的景點數等於 poiEnCount", EXPECT.poiEnCount, Object.keys(gotEn).length);
    check("英文版景點 name_en 逐筆等於 poi-en.json", wantEn, gotEn);
    summary.poiEn = Object.keys(gotEn).length;
  }
  // （label.text 恆為中文鍵；英文版顯示字取 el.textContent，其尾端可能帶數量）
  // 選填斷言 districtsEn（第 6 階段步驟 3）：{ 區中文名: 官方英文名 }；scene.json 的 districts[].en 逐區相等，且英文版聚焦莒光鄉後，區名牌含其 2 塊英文名
  if (EXPECT.districtsEn !== undefined) {
    const gotEn = Object.fromEntries(scene.districts.map((d) => [d.name, d.en]));
    check("scene.json districts[].en 等於預期 districtsEn", EXPECT.districtsEn, gotEn);
    const wantSubs = (EXPECT.membership?.["莒光鄉"] || []).map((d) => EXPECT.districtsEn?.[d]).filter((x) => typeof x === "string");
    const enFocus = await (async () => {
      await pageEn.evaluate(async () => {
        const k = window.__kh;
        const c = await import("/web/js/config.js");
        const h = k.home();
        k.nav.jump({ target: h.target, dist: Math.max(h.dist, c.LABELS.islandNear * 1.1) });
      });
      await pageEn.waitForTimeout(3000);
      const pt = await pageEn.evaluate((t) => {
        const it = window.__kh.labels.items.find((i) => i.cls === "isle" && i.text === t);
        const r = it?.el.getBoundingClientRect();
        return r && r.width > 0 ? [r.left + r.width / 2, r.top + r.height / 2] : null;
      }, "莒光鄉");
      if (!pt) return null;
      await pageEn.mouse.click(pt[0], pt[1]);
      await pageEn.waitForTimeout(3000);
      return pageEn.evaluate(() => window.__kh.labels.items.filter((i) => i.cls === "sub" && i.shown && !i.el.classList.contains("off")).map((i) => i.el.textContent));
    })();
    check("英文版莒光鄉名牌在畫面內", true, enFocus !== null);
    for (const en of wantSubs) check(`英文版聚焦莒光鄉後區名牌含「${en}」`, true, (enFocus || []).some((t) => t.includes(en)));
    summary.enFocusSubs = enFocus;
  }
  await ctxEn.close();

  log("// 8. 截圖");
  // 8. 截圖（不列入 exit code）：桌機全景、手機全景、4 鄉聚焦
  const shots = [];
  await goHome();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shotsDir, "matsu-desktop-overview.png") });
  shots.push("matsu-desktop-overview.png");
  const ctxM = await newCtx(390, 844, true);
  const pageM = await ctxM.newPage();
  track(pageM, "mobile");
  check("手機版載入完成", true, await load(pageM, ""));
  await pageM.screenshot({ path: join(shotsDir, "matsu-mobile-overview.png") });
  shots.push("matsu-mobile-overview.png");
  await ctxM.close();
  const slug = { 南竿鄉: "nangan", 北竿鄉: "beigan", 莒光鄉: "juguang", 東引鄉: "dongyin" };
  for (const town of EXPECT.islands) {
    await goFar();
    const pt = await labelPt(town, "isle");
    if (pt) await page.mouse.click(pt[0], pt[1]);
    await page.waitForTimeout(2200);
    const name = `matsu-${slug[town] || encodeURIComponent(town)}.png`;
    await page.screenshot({ path: join(shotsDir, name) });
    shots.push(name);
  }

  // 2. 錯誤與回應
  check("主控台錯誤與頁面例外", EXPECT.errors, errors.length);
  check("HTTP >= 400 回應", EXPECT.badResponses, bad.length);
  check("/api/ 與 /auth/ 請求（不含已攔截的正式 API）", 0, apiReqs.length);
  check("送往非本機網域的請求（不含已攔截的正式 API）", 0, foreign.length);

  Object.assign(summary, { labels: { isle: isleTexts, sub: subTexts }, stubs, poiCount, frames, mouse, shots, errors: errors.slice(0, 10), bad: bad.slice(0, 10), apiReqs, foreign: foreign.slice(0, 10), blockedApi: blocked.length });
  exitCode = mismatch.length === 0 ? 0 : 1;
} catch (e) {
  mismatch.push(`例外：${e.message}`);
  exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
console.log(JSON.stringify({ ok: exitCode === 0, url: base, ...summary, mismatch }));
process.exit(exitCode);
