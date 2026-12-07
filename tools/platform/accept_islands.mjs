// 第二型站總驗收（第 4 階段計畫 8.1）：複製 templates/policy-islands/ 到暫存目錄，只改資料（新增第 13 島、2 項、1 條線），
// 以 build_islands.mjs 組站、dev-server 供站、Chrome 載入後逐項斷言；最後以真實滑鼠點擊（page.mouse.click）驗證選島、開卡、點水面清除。
// 用法：node tools/platform/accept_islands.mjs [--port 8963] [--override <鍵>=<值>]
//   --override 只供「故意改錯一項預期值、確認 exit 非 0」的自我驗證，鍵見 EXPECT（例：--override bridges=24）。
// 全部相符 exit 0，不符 exit 1，環境或用法錯誤 exit 2。輸出一行 JSON 摘要。需要網路（three.js 由 CDN 載入）、Chrome 與外部專案的 playwright-core（同 shot.mjs）。
import { createRequire } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hexNeighbors } from "../layout/hex.mjs";
import { playwrightPaths } from "./local_paths.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）

// 計畫 8.1 第 7 點的預期常數
export const EXPECT = {
  errors: 0,
  islands: 13,
  labels: 13,
  items: 50,
  rendered: 50,
  bridges: 25,
  links: 9,
  linksInitial: 0,
  linksLeisure: 2,
  linksEarly: 2,
  linksKit01: 2,
  linksAll: 9,
};

const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const port = Number(arg("--port", "8963"));
const overrides = process.argv.flatMap((a, i) => (process.argv[i - 1] === "--override" ? [a] : []));
for (const o of overrides) {
  const [k, v] = o.split("=");
  if (!(k in EXPECT) || !Number.isFinite(Number(v))) {
    console.error(`--override 不認得：${o}（可用鍵：${Object.keys(EXPECT).join("、")}）`);
    process.exit(2);
  }
  EXPECT[k] = Number(v);
}
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("--port 必須是 1024 至 65535 的整數");
  process.exit(2);
}
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}

const portFree = (p) =>
  new Promise((ok) => {
    const s = createServer();
    s.once("error", () => ok(false));
    s.listen(p, "127.0.0.1", () => s.close(() => ok(true)));
  });
if (!(await portFree(port))) {
  console.error(`埠 ${port} 已被占用，請先釋放或以 --port 指定其他埠。`);
  process.exit(2);
}

const readJson = (f) => JSON.parse(readFileSync(f, "utf8"));
const writeJson = (f, v) => writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`, "utf8");

const mismatch = [];
const check = (name, want, got) => {
  if (JSON.stringify(want) !== JSON.stringify(got)) mismatch.push(`${name}：預期 ${JSON.stringify(want)}，實際 ${JSON.stringify(got)}`);
};

mkdirSync(join(ROOT, "shots", "p4"), { recursive: true });
const T = mkdtempSync(join(ROOT, "shots", "p4", "accept-"));
const SRC = join(T, "src");
const SITE = join(T, "site");
let server = null;
let browser = null;
const summary = {};
let exitCode = 1;

try {
  // 1. 複製範本並只改資料
  cpSync(join(ROOT, "templates", "policy-islands"), SRC, { recursive: true });
  const cfg = readJson(join(SRC, "site.config.json"));
  cfg.id = "accept-demo";
  cfg.name.zh = "驗收群島";
  cfg.url = `http://127.0.0.1:${port}/`;
  writeJson(join(SRC, "site.config.json"), cfg);
  const layout = readJson(join(SRC, "layout.json"));
  layout.islands.push({ id: "stroll", name: "散步島", en: "Stroll Isle", color: 0, hex: [3, -1] });
  writeJson(join(SRC, "layout.json"), layout);
  const content = readJson(join(SRC, "content.json"));
  const base = content.items.find((i) => i.island === "leisure");
  const mk = (id, title, featured) => ({ ...structuredClone(base), id, island: "stroll", title, title_en: `Stroll ${id}`, content: { ...structuredClone(base.content), featured, owner: "示範散步小組" } });
  content.items.push(mk("str-01", "河岸散步", true), mk("str-02", "巷弄散步", false));
  content.links.push({ id: "L9", from: "island:stroll", to: "island:leisure", evidence: "pending", carry: { zh: "運動鞋", en: "Sneakers" } });
  writeJson(join(SRC, "content.json"), content);

  // 2. 由資料獨立算出預期值，並與計畫常數比對
  const schema = readJson(join(SRC, "content-schema.json"));
  const itemIsland = new Map(content.items.map((i) => [i.id, i.island]));
  const endIsland = (e) => (e.startsWith("island:") ? e.slice(7) : itemIsland.get(e.slice(5)));
  const touching = (isl, itemId) => content.links.filter((l) => [l.from, l.to].some((e) => (itemId ? e === `item:${itemId}` || endIsland(e) === itemIsland.get(itemId) : endIsland(e) === isl))).length;
  const fromData = {
    islands: layout.islands.length,
    items: content.items.length,
    bridges: hexNeighbors(layout.islands.map((i) => i.hex)).length,
    links: content.links.length,
    linksLeisure: touching("leisure"),
    linksEarly: touching("early"),
    linksKit01: touching(null, "kit-01"),
  };
  for (const [k, v] of Object.entries(fromData)) check(`資料推算 ${k} 與計畫常數`, v, { islands: 13, items: 50, bridges: 25, links: 9, linksLeisure: 2, linksEarly: 2, linksKit01: 2 }[k]);
  const cardCore = await import(pathToFileURL(join(ROOT, "web/js/modules/content-card-core.js")).href);
  const kit01 = content.items.find((i) => i.id === "kit-01");
  const kitRows = cardCore.cardModel(kit01, schema, { en: false, islandName: "" }).rows.length;

  // 3. 組站
  const bi = join(ROOT, "tools", "platform", "build_islands.mjs");
  try {
    execFileSync(process.execPath, [bi, "--src", SRC, "--out", SITE], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    throw new Error(`build_islands 失敗（exit ${e.status}）：${String(e.stderr || e.stdout).trim()}`);
  }
  check("site.js 含站台 id", true, readFileSync(join(SITE, "js", "site.js"), "utf8").includes('"id": "accept-demo"'));
  const jsFiles = readdirSync(join(SITE, "js"), { recursive: true }).map((f) => String(f).replaceAll("\\", "/"));
  for (const f of ["main.js", "ui.js", "card.js", "poi.js", "modules/travel.js"]) check(`輸出不含 js/${f}`, false, jsFiles.includes(f));
  const outScene = readJson(join(SITE, "data", "scene.json"));
  const outItems = readJson(join(SITE, "data", "items.json")).items;

  // 4. 供站
  server = spawn(process.execPath, [join(ROOT, "tools", "dev-server.mjs")], { env: { ...process.env, ROOT: SITE, PORT: String(port) }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/`;
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try {
      up = (await fetch(url + "index.html")).ok;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (!up) throw new Error("dev-server 未在 5 秒內就緒");

  // 5. 瀏覽器
  const { chromium } = createRequire(import.meta.url)(PW_DIR);
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror " + e));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("requestfailed", (r) => errors.push("requestfailed " + r.url()));
  await page.goto(`${url}index.html?debug=1&time=720`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === "1" || document.querySelector("#loading.error"), null, { timeout: 180000 });
  await page.waitForTimeout(1500);

  const counts = await page.evaluate(() => {
    const k = window.__kh;
    return { islands: k.islands.count, labels: k.labels.items.filter((i) => i.kind === "satellite").length, items: k.items.count, rendered: k.items.rendered, bridges: k.bridges.count, links: k.links.total, linksInitial: k.links.visible() };
  });
  for (const [k, v] of Object.entries(counts)) check(k, EXPECT[k], v);
  check("islands 與資料推算", fromData.islands, counts.islands);
  check("items 與資料推算", fromData.items, counts.items);
  check("bridges 與資料推算", fromData.bridges, counts.bridges);
  check("links 與資料推算", fromData.links, counts.links);
  check("scene.satellites 數", EXPECT.islands, outScene.satellites.length);
  check("items.json 項數", EXPECT.items, outItems.length);

  // 程式選取（debug API）
  const api = await page.evaluate((kitId) => {
    const k = window.__kh;
    const out = {};
    k.islands.select("leisure");
    out.leisure = k.links.visible();
    k.islands.select("early");
    out.early = k.links.visible();
    k.islands.clear();
    k.items.open(kitId);
    out.kit01 = k.links.visible();
    out.cardOpen = k.card.open();
    out.cardRows = k.card.rows();
    k.islands.clear();
    k.links.showAll(true);
    out.all = k.links.visible();
    k.links.showAll(false);
    out.after = k.links.visible();
    return out;
  }, "kit-01");
  check("select(leisure) 後可見線數", EXPECT.linksLeisure, api.leisure);
  check("select(early) 後可見線數", EXPECT.linksEarly, api.early);
  check("items.open(kit-01) 後可見線數", EXPECT.linksKit01, api.kit01);
  check("card.open()", "kit-01", api.cardOpen);
  check("card.rows() 與 cardModel 列數", kitRows, api.cardRows);
  check("showAll(true) 後可見線數", EXPECT.linksAll, api.all);
  check("showAll(false) 後可見線數", 0, api.after);

  // 6. 真實滑鼠點擊（page.mouse.click，座標由 camera 投影與名牌矩形算出）
  const mouse = {};
  const clearAll = () => page.evaluate(() => { window.__kh.islands.clear(); window.__kh.links.showAll(false); });
  const state = () => page.evaluate(() => ({ island: window.__kh.islands.selected(), card: window.__kh.card.open(), cardShown: document.querySelector("#ccard")?.classList.contains("open") === true, links: window.__kh.links.visible() }));
  const topAt = (x, y, cls) => page.evaluate(([px, py, c]) => { const el = document.elementFromPoint(px, py); return !!el && (c === "stage" ? !!el.closest("#stage") && !el.closest(".lb") : !!el.closest(c)); }, [x, y, cls]);

  // 6a. 點衛星名牌選島
  await clearAll();
  await page.waitForTimeout(300);
  const labelPt = await page.evaluate((name) => {
    const it = window.__kh.labels.items.find((i) => i.kind === "satellite" && i.text === name);
    const r = it?.el.getBoundingClientRect();
    return r && r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight ? [r.left + r.width / 2, r.top + r.height / 2] : null;
  }, layout.islands.find((i) => i.id === "leisure").name);
  check("名牌在畫面內", true, !!labelPt);
  if (labelPt) {
    mouse.labelHit = await topAt(labelPt[0], labelPt[1], ".lb");
    await page.mouse.click(labelPt[0], labelPt[1]);
    await page.waitForTimeout(400);
    mouse.island = await state();
    check("滑鼠點名牌後選取的島", "leisure", mouse.island.island);
    check("滑鼠點名牌後可見線數", EXPECT.linksLeisure, mouse.island.links);
  }

  // 6b. 點水面清除
  const waterPt = async () => {
    const pt = await page.evaluate((rings) => {
      const k = window.__kh;
      const T = k.THREE;
      const cv = k.renderer.domElement;
      const r = cv.getBoundingClientRect();
      const inRing = ([x, z], ring) => {
        let on = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, zi] = ring[i], [xj, zj] = ring[j];
          if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) on = !on;
        }
        return on;
      };
      const ray = new T.Raycaster();
      const plane = new T.Plane(new T.Vector3(0, 1, 0), -k.limit.min.y);
      const hit = new T.Vector3();
      for (let gy = 0.12; gy < 0.9; gy += 0.06) {
        for (let gx = 0.1; gx < 0.95; gx += 0.05) {
          const px = r.left + r.width * gx, py = r.top + r.height * gy;
          if ((() => { const el = document.elementFromPoint(px, py); return !el || !el.closest("#stage") || el.closest(".lb"); })()) continue;
          ray.setFromCamera(new T.Vector2(gx * 2 - 1, -(gy * 2 - 1)), k.camera);
          if (!ray.ray.intersectPlane(plane, hit)) continue;
          if (rings.some((ring) => inRing([hit.x, hit.z], ring))) continue;
          return [px, py, hit.x, hit.z];
        }
      }
      return null;
    }, outScene.satellites.map((s) => s.rings[0]));
    return pt;
  };
  const w1 = await waterPt();
  check("畫面內找得到水面點", true, !!w1);
  if (w1) {
    await page.mouse.click(w1[0], w1[1]);
    await page.waitForTimeout(400);
    mouse.water1 = await state();
    check("點水面後選取的島", null, mouse.water1.island);
    check("點水面後可見線數", 0, mouse.water1.links);
  }

  // 6c. 點項目（kit-01）開卡：以 camera 把項目世界座標投影到螢幕
  await clearAll();
  await page.waitForTimeout(300);
  await page.evaluate(() => { const k = window.__kh; const h = k.home(); k.nav.jump({ target: h.target, dist: h.dist }); });
  await page.waitForTimeout(800);
  const kitPlace = outItems.find((i) => i.id === "kit-01").place;
  const itemPt = await page.evaluate(([x, z]) => {
    const k = window.__kh;
    const v = new k.THREE.Vector3(x, k.limit.min.y + 2, z).project(k.camera);
    const r = k.renderer.domElement.getBoundingClientRect();
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height];
  }, [kitPlace.x, kitPlace.z]);
  mouse.itemPt = itemPt.map((n) => Math.round(n));
  mouse.itemEl = await page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? e.tagName + "#" + e.id + "." + e.className : null; }, itemPt);
  check("項目投影在畫面內且最上層是舞台（非名牌與介面）", true, itemPt[0] > 0 && itemPt[0] < 1280 && itemPt[1] > 0 && itemPt[1] < 800 && (await topAt(itemPt[0], itemPt[1], "stage")));
  await page.mouse.click(itemPt[0], itemPt[1]);
  await page.waitForTimeout(600);
  mouse.item = await state();
  check("滑鼠點項目後 card.open()", "kit-01", mouse.item.card);
  check("滑鼠點項目後卡片顯示", true, mouse.item.cardShown);
  check("滑鼠點項目後可見線數", EXPECT.linksKit01, mouse.item.links);

  // 6d. 再點水面清除卡片與選取
  const w2 = await waterPt();
  check("開卡後仍找得到水面點", true, !!w2);
  if (w2) {
    await page.mouse.click(w2[0], w2[1]);
    await page.waitForTimeout(600);
    mouse.water2 = await state();
    check("再點水面後 card.open()", null, mouse.water2.card);
    check("再點水面後卡片顯示", false, mouse.water2.cardShown);
    check("再點水面後可見線數", 0, mouse.water2.links);
  }

  check("主控台錯誤", EXPECT.errors, errors.length);
  Object.assign(summary, { counts, api, kitRows, mouse, errors });
  exitCode = mismatch.length === 0 ? 0 : 1;
} catch (e) {
  mismatch.push(`例外：${e.message}`);
  exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (server) {
    server.kill();
    await new Promise((r) => setTimeout(r, 200));
  }
  rmSync(T, { recursive: true, force: true });
}
console.log(JSON.stringify({ ok: exitCode === 0, port, expect: EXPECT, ...summary, mismatch }));
process.exit(exitCode);
