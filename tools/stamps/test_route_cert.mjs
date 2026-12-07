// 路線證書純函式測試（web/js/route-cert-core.js）：章格排列 1 至 9 個、站名折行與截斷、縮字、日期格式、檔名、已蓋章站點篩選；
// 並用真實行程資料驗證每條路線站名都能排進 2 行內且不超寬。用法：node tools/stamps/test_route_cert.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CERT_W, CERT_H, routeCertLayout, wrapName, fitFontPx, routeCertFileName, certStops } from "../../web/js/route-cert-core.js";
import { visitDateText, routesFromItineraries, buildRoutes } from "../../web/js/visits-core.js";

globalThis.location = { search: "", hostname: "localhost", href: "http://localhost/" };
const { categoryGlyph, categoryIcon, stampGlyph } = await import("../../web/js/icons.js");

const root = fileURLToPath(new URL("../../", import.meta.url));
let pass = 0;
const fails = [];
function t(name, fn) {
  try {
    fn();
    pass++;
  } catch (e) {
    fails.push(`${name}: ${e.message}`);
  }
}
const eq = (a, b) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`期望 ${JSON.stringify(b)}，實際 ${JSON.stringify(a)}`);
};
const ok = (c, m) => {
  if (!c) throw new Error(m);
};
// 假的量字：中文字 1 單位寬 = px，其餘 0.55px
const mk = (px) => (s) => [...s].reduce((w, c) => w + (/[\u2e80-\u9fff]/.test(c) ? px : px * 0.55), 0);

t("畫布尺寸 1080×1350", () => eq([CERT_W, CERT_H], [1080, 1350]));

const box = { x: 110, y: 560, w: 860, h: 620 };
for (const n of [1, 3, 6, 7, 8, 9]) {
  t(`章格：${n} 個章都在可用區內、互不重疊`, () => {
    const L = routeCertLayout(n, box);
    eq(L.cells.length, n);
    ok(L.size >= 100, `章太小 ${L.size}`);
    ok(L.size <= 190, `章太大 ${L.size}`);
    for (const c of L.cells) {
      ok(c.x >= box.x && c.x + L.size <= box.x + box.w, `水平溢出 ${JSON.stringify(c)}`);
      ok(c.y >= box.y && c.y + L.size + L.nameH <= box.y + box.h + 1, `垂直溢出 ${JSON.stringify(c)} nameH ${L.nameH}`);
    }
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const a = L.cells[i];
        const b = L.cells[j];
        const sep = Math.abs(a.x - b.x) >= L.size || Math.abs(a.y - b.y) >= L.size + L.nameH;
        ok(sep, `重疊 ${i},${j}`);
      }
  });
}
t("章格：6 個為 3×2、9 個為 3×3", () => {
  eq([...new Set(routeCertLayout(6, box).cells.map((c) => c.y))].length, 2);
  eq([...new Set(routeCertLayout(9, box).cells.map((c) => c.y))].length, 3);
});
t("章格：7 個時最後一列單獨置中", () => {
  const L = routeCertLayout(7, box);
  eq(L.cells[6].cx, box.x + box.w / 2);
});
t("章格：8 個時最後一列兩個對稱置中", () => {
  const L = routeCertLayout(8, box);
  eq(L.cells[6].cx + L.cells[7].cx, 2 * (box.x + box.w / 2));
});
t("章格：0 個與非法值回傳空", () => {
  eq(routeCertLayout(0, box).cells, []);
  eq(routeCertLayout(NaN, box).cells, []);
});
t("章格：站名區高度足夠兩行 26px", () => ok(routeCertLayout(9, box).nameH >= 2 * 26 * 1.25, `nameH ${routeCertLayout(9, box).nameH}`));

t("折行：短名一行", () => eq(wrapName("駁二藝術特區", 300, mk(26)), ["駁二藝術特區"]));
t("折行：長中文名兩行且不超寬", () => {
  const ls = wrapName("高雄市立歷史博物館暨附設紀念特展區域", 260, mk(26));
  eq(ls.length, 2);
  ok(ls.every((l) => mk(26)(l) <= 260), "超寬");
});
t("截斷：超過兩行以「…」結尾且不超寬", () => {
  const ls = wrapName("這是一個非常非常非常非常非常非常非常非常長的站名測試用字串", 200, mk(26));
  eq(ls.length, 2);
  ok(ls[1].endsWith("…"), "沒有省略號");
  ok(ls.every((l) => mk(26)(l) <= 200), "超寬");
});
t("折行：收尾標點不落在行首", () => {
  const ls = wrapName("美麗島站（光之穹頂）", 9 * 26, mk(26));
  eq(ls.length, 2);
  ok(!/^[）)」]/.test(ls[1]), `行首是標點：${JSON.stringify(ls)}`);
});
t("折行：英文在空白處斷行", () => {
  const ls = wrapName("Pier-2 Art Center Warehouse", 130, mk(20));
  eq(ls.length, 2);
  ok(ls.every((l) => mk(20)(l) <= 130), "超寬");
  ok(!ls[0].endsWith(" ") && ls[0].split(" ").every((w) => "Pier-2 Art Center Warehouse".includes(w)), "單字被切開");
});
t("折行：空字串與 null", () => {
  eq(wrapName("", 100, mk(20)), []);
  eq(wrapName(null, 100, mk(20)), []);
});
t("折行：恰好一行寬度不加省略號", () => eq(wrapName("一二三四", 4 * 20, mk(20)), ["一二三四"]));
t("縮字：超寬時縮到不超寬，下限為 minPx", () => {
  const f = (px, s) => mk(px)(s);
  const px = fitFontPx("一二三四五六七八九十", 500, f, 64, 40);
  ok(px < 64 && f(px, "一二三四五六七八九十") <= 500, `px ${px}`);
  eq(fitFontPx("一二三四五六七八九十", 10, f, 64, 40), 40);
});

t("日期：台北時區（UTC 16:30 已是隔天）", () => eq(visitDateText(Date.UTC(2026, 9, 29, 16, 30)), "2026-10-30"));
t("檔名：一般路線 id", () => eq(routeCertFileName("day-yancheng"), "kaohsiung-route-day-yancheng.png"));
t("檔名：危險字元被清掉", () => eq(routeCertFileName("../a b/C?"), "kaohsiung-route-a-b-c.png"));
t("檔名：空值退回 route", () => eq(routeCertFileName(""), "kaohsiung-route-route.png"));

t("站點：只留已蓋章的站、依路線順序、帶時段", () => {
  const route = { pois: ["a", "b", "c", "d"] };
  const vs = { a: { t: 1, s: "lunch" }, c: { t: 2, s: "" }, d: { t: 3, s: "night" } };
  eq(certStops(route, (id) => vs[id] ?? null, (id) => id.toUpperCase()), [
    { id: "a", name: "A", slot: "lunch", category: "" },
    { id: "c", name: "C", slot: "", category: "" },
    { id: "d", name: "D", slot: "night", category: "" },
  ]);
});

// 真實資料：每條路線排得進證書、站名折行不超寬
const its = JSON.parse(readFileSync(root + "data/itineraries.json", "utf8")).itineraries;
const seed = new Map(JSON.parse(readFileSync(root + "data/poi/seed.json", "utf8")).map((p) => [p.id, p]));
const routes = routesFromItineraries(its);
t("真實資料：9 條路線，每條 6 至 9 站", () => {
  eq(routes.length, 9);
  ok(routes.every((r) => r.pois.length >= 6 && r.pois.length <= 9), "站數超出 6 至 9");
});
for (const r of routes) {
  t(`真實資料：${r.id} 排版不溢出`, () => {
    const L = routeCertLayout(r.pois.length, box);
    ok(L.cells.length === r.pois.length && L.size >= 100, "排版失敗");
    ok(seed.size > 0, "seed 為空");
    for (const id of r.pois) {
      const d = seed.get(id);
      for (const nm of [d?.name, d?.name_en]) {
        if (!nm) continue;
        const px = 26;
        const ls = wrapName(nm, 280, mk(px));
        ok(ls.length >= 1 && ls.length <= 2 && ls.every((l) => mk(px)(l) <= 280), `${nm} 溢出`);
      }
    }
  });
}

// 主題路線（S4）：6 至 7 站，同樣排得進證書、站名折行不超寬
const themeRoutes = buildRoutes(its, JSON.parse(readFileSync(root + "data/stamp-routes.json", "utf8")).routes).filter((r) => r.theme);
t("真實資料：7 條主題路線，每條 6 至 7 站", () => {
  eq(themeRoutes.length, 7);
  ok(themeRoutes.every((r) => r.pois.length >= 6 && r.pois.length <= 7), "站數超出 6 至 7");
});
for (const r of themeRoutes) {
  t(`真實資料：主題路線 ${r.id} 排版不溢出、證書站點與檔名正確`, () => {
    const L = routeCertLayout(r.pois.length, box);
    ok(L.cells.length === r.pois.length && L.size >= 100, "排版失敗");
    for (const id of r.pois) {
      const d = seed.get(id);
      for (const nm of [d?.name, d?.name_en]) {
        if (!nm) continue;
        const ls = wrapName(nm, 280, mk(26));
        ok(ls.length >= 1 && ls.length <= 2 && ls.every((l) => mk(26)(l) <= 280), `${nm} 溢出`);
      }
      ok(categoryGlyph(seed.get(id)?.category).length > 10, id);
    }
    const vs = Object.fromEntries(r.pois.map((id) => [id, { t: 1, s: "" }]));
    eq(certStops(r, (id) => vs[id] ?? null, (id) => id).map((x) => x.id), r.pois);
    eq(routeCertFileName(r.id), `kaohsiung-route-${r.id}.png`);
  });
}

t("分類圖示：已知分類各有不同內層 SVG", () => {
  const cats = ["noodle", "museum", "temple", "park", "beach", "market"];
  const gs = cats.map(categoryGlyph);
  ok(gs.every((x) => typeof x === "string" && x.length > 10), "空圖示");
  eq(new Set(gs).size, cats.length);
});
t("分類圖示：未知與空分類退回 landmark", () => {
  eq(categoryGlyph("no-such-cat"), categoryGlyph("landmark"));
  eq(categoryGlyph(undefined), categoryGlyph("landmark"));
  ok(!categoryGlyph("park").includes("<svg"), "應只回內層");
  ok(categoryIcon("park").includes(categoryGlyph("park")), "categoryIcon 與 glyph 不一致");
});
t("站點：帶 category，未提供時為空字串", () => {
  const route = { pois: ["a", "b"] };
  const vs = { a: { t: 1, s: "" }, b: { t: 2, s: "" } };
  eq(certStops(route, (id) => vs[id], (id) => id, (id) => (id === "a" ? "park" : "")).map((x) => x.category), ["park", ""]);
  eq(certStops(route, (id) => vs[id], (id) => id).map((x) => x.category), ["", ""]);
});
t("真實資料：每個路線站點的分類都有圖示（不退回也不報錯）", () => {
  for (const r of routes) for (const id of r.pois) ok(categoryGlyph(seed.get(id)?.category).length > 10, id);
});
t("章上圖示：深褐線條與褐色改為淺色，其餘結構不變；網頁與證書共用 stampGlyph", () => {
  for (const cat of ["restaurant", "drink", "park", "landmark", "noodle", "unknown-cat"]) {
    const g = stampGlyph(cat);
    ok(g.length > 10 && !g.includes("#6d5a50") && !g.includes("#c98e5f"), cat);
  }
  ok(stampGlyph("restaurant").includes("#fffaf3"), "餐廳叉匙改為白色");
  ok(stampGlyph("landmark") === categoryGlyph("landmark"), "地標星形不變");
});
t("證書與網頁章圖都改用共用章色與章圖示函式", () => {
  const cert = readFileSync(root + "web/js/route-cert.js", "utf8");
  const ui = readFileSync(root + "web/js/visits-ui.js", "utf8");
  ok(cert.includes("stampColor(routeColor)") && cert.includes("stampGlyph(cat)"));
  ok(ui.includes("stampColor(color)") && ui.includes("stampGlyph(category)"));
});

console.log(`route-cert-core：${pass} 通過，${fails.length} 失敗`);
for (const f of fails) console.log("  FAIL " + f);
process.exit(fails.length ? 1 : 0);
