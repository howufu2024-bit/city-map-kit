// build_city.mjs：多城市組站（計畫 2.5 節）。高雄組站與現行 web、data 逐位元組相同；示範市組站不含高雄用語；輸出目錄保護；站台設定檢查。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { renderFooter } from "./build_brand.mjs";
import { renderBrandAssets } from "./make_brand.mjs";
import { buildCity, isBackupName, rewriteStampLabel } from "./build_city.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "tools", "platform", "build_city.mjs");
const run = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const tmp = (p) => mkdtempSync(join(tmpdir(), p));

// 遞迴比較兩個目錄（位元組），回傳差異清單；skip 為要略過的相對路徑開頭
function diffDirs(a, b, skip = () => false, rel = "") {
  const out = [];
  const names = new Set([...readdirSync(join(a, rel)), ...(existsSync(join(b, rel)) ? readdirSync(join(b, rel)) : [])]);
  for (const n of [...names].sort()) {
    const r = rel ? `${rel}/${n}` : n;
    if (skip(r)) continue;
    const pa = join(a, r), pb = join(b, r);
    if (!existsSync(pa)) { out.push(`只在輸出：${r}`); continue; }
    if (!existsSync(pb)) { out.push(`只在來源：${r}`); continue; }
    if (statSync(pa).isDirectory() !== statSync(pb).isDirectory()) { out.push(`型別不同：${r}`); continue; }
    if (statSync(pa).isDirectory()) out.push(...diffDirs(a, b, skip, r));
    else if (!readFileSync(pa).equals(readFileSync(pb))) out.push(`內容不同：${r}`);
  }
  return out;
}

// 示範市：由高雄設定改出（id、名稱），推導欄位明列以免讀 groups.json
function makeDemo(base) {
  const dir = join(base, "demo");
  mkdirSync(join(dir, "data", "raw"), { recursive: true });
  const cfg = JSON.parse(readFileSync(join(ROOT, "cities", "kaohsiung", "city.config.json"), "utf8"));
  cfg.id = "demo";
  cfg.name = "示範市";
  cfg.name_en = "Demo City";
  cfg.data_dir = "data";
  cfg.order = { islands: ["中心島"], districts: ["中心區"] };
  cfg.names_en = { districts: { 中心區: "Central" }, islands_short: {} };
  writeFileSync(join(dir, "city.config.json"), JSON.stringify(cfg, null, 2));
  const site = {
    version: 1,
    id: "demo",
    url: "https://demo.example.test/",
    api: "",
    endpoints: {},
    name: { zh: "示範市地圖", zhShort: "示範地圖", en: "Demo Map", enHeading: "Demo Heading", enCert: "Demo Cert", sub: "DEMO MAP" },
    city: { zh: "示範", en: "Demoville" },
    description: { zh: "示範市的描述。", en: "A demo description." },
    card: { center: { lat: 1, lng: 2 } },
    modules: [],
  };
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site, null, 2));
  writeFileSync(join(dir, "data", "items.json"), "[]");
  writeFileSync(join(dir, "data", "raw", "big.json"), "{}");
  return { dir, site };
}

test("高雄組站：web 與現行 web 逐位元組相同，data 與現行 data（排除 raw）相同", () => {
  const out = join(tmp("bc-k-"), "out");
  const r = run(["--city", join(ROOT, "cities", "kaohsiung"), "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  // 備份檔（.gitignore 排除、組站不輸出）只存在本機工作目錄，比對時略過
  assert.deepEqual(diffDirs(join(ROOT, "web"), join(out, "web"), (p) => isBackupName(p.split("/").pop())), []);
  // 研究檔與備份檔不對外發布：比對時排除與組站相同的規則（raw、任何 research 目錄、備份檔）
  assert.deepEqual(diffDirs(join(ROOT, "data"), join(out, "data"), (p) => p === "raw" || p.startsWith("raw/") || p.split("/").includes("research") || isBackupName(p.split("/").pop())), []);
  assert.ok(!existsSync(join(out, "data", "poi", "research")));
  assert.ok(existsSync(join(out, ".city-build")));
  assert.ok(!existsSync(join(out, "data", "raw")));
  rmSync(join(out, ".."), { recursive: true, force: true });
});

test("示範市組站：index.html 不含高雄用語、含示範站名；city.js 為示範市；data 排除 raw", () => {
  const base = tmp("bc-d-");
  const { dir } = makeDemo(base);
  const out = join(base, "out");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "web", "index.html"), "utf8");
  for (const w of ["高雄", "Kaohsiung", "愛河", "捷運", "08009527"]) assert.ok(!html.includes(w), `index.html 仍含「${w}」`);
  assert.ok(html.includes("示範市地圖"));
  assert.ok(html.includes("示範市的描述。"));
  assert.ok(html.includes("A demo description."));
  assert.ok(html.includes("https://demo.example.test/"));
  assert.ok(readFileSync(join(out, "web", "js", "city.js"), "utf8").includes('"id": "demo"'));
  assert.ok(readFileSync(join(out, "web", "js", "site.js"), "utf8").includes('"id": "demo"'));
  assert.ok(existsSync(join(out, "data", "items.json")));
  assert.ok(!existsSync(join(out, "data", "raw")));
  rmSync(base, { recursive: true, force: true });
});

test("示範市未設選填欄位：以主名稱補預設，仍不含高雄用語", () => {
  const base = tmp("bc-o-");
  const { dir, site } = makeDemo(base);
  delete site.description; delete site.city; delete site.name.zhShort; delete site.name.enHeading; delete site.name.sub;
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "web", "index.html"), "utf8");
  for (const w of ["高雄", "Kaohsiung", "愛河", "捷運", "08009527"]) assert.ok(!html.includes(w), `index.html 仍含「${w}」`);
  rmSync(base, { recursive: true, force: true });
});

test("集章鈕 aria-label 依目標城市改寫：單位數與單位字；來源與目標相同時位元組不變；找不到鈕時不動", () => {
  const html = readFileSync(join(ROOT, "web", "index.html"), "utf8");
  const src = { id: "kaohsiung" }, dst = { id: "matsu" };
  assert.equal(rewriteStampLabel(html, src, src, { n: 8, unit: { zh: "島", en: "island" } }), html);
  const out = rewriteStampLabel(html, src, dst, { n: 8, unit: { zh: "島", en: "island" } });
  const tag = (h) => /<button\b[^>]*\bid="btn-stamps"[^>]*>/.exec(h)[0];
  assert.ok(tag(out).includes('aria-label="打開集章冊：到場打卡集章、主題路線與 8 島知識章"'));
  assert.ok(tag(out).includes('data-en-label="Open the stamp book: on-site check-in stamps, routes and 8 island quiz stamps"'));
  assert.equal(out.replace(tag(out), tag(html)), html, "除集章鈕外不得有任何差異");
  assert.equal(rewriteStampLabel(html, src, dst, { n: 38, unit: { zh: "區", en: "district" } }), html, "38 區時與來源相同");
  assert.equal(rewriteStampLabel("<p>x</p>", src, dst, { n: 1, unit: { zh: "島", en: "island" } }), "<p>x</p>");
});

test("馬祖組站：集章鈕 aria-label 為 8 島知識章", () => {
  const base = tmp("bc-st-");
  const out = join(base, "out");
  const r = run(["--city", join(ROOT, "cities", "matsu"), "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "web", "index.html"), "utf8");
  assert.ok(html.includes("主題路線與 8 島知識章"));
  assert.ok(html.includes("routes and 8 island quiz stamps"));
  assert.ok(!html.includes("38 區") && !html.includes("38 district"));
  rmSync(base, { recursive: true, force: true });
});

test("輸出目錄保護：非空且無標記檔 exit 1 且不動檔案；有標記檔可重建並清掉舊檔", () => {
  const base = tmp("bc-m-");
  const { dir } = makeDemo(base);
  const out = join(base, "out");
  mkdirSync(out);
  writeFileSync(join(out, "keep.txt"), "x");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(".city-build"));
  assert.ok(existsSync(join(out, "keep.txt")));
  rmSync(out, { recursive: true });
  assert.equal(run(["--city", dir, "--out", out]).status, 0);
  writeFileSync(join(out, "stale.txt"), "x");
  assert.equal(run(["--city", dir, "--out", out]).status, 0);
  assert.ok(!existsSync(join(out, "stale.txt")));
  rmSync(base, { recursive: true, force: true });
});

test("輸出目錄不得覆蓋來源（web 的上層）", () => {
  const r = run(["--city", join(ROOT, "cities", "kaohsiung"), "--out", ROOT]);
  assert.equal(r.status, 1);
});

test("站台設定缺必填鍵：exit 1、訊息點名鍵、不建輸出目錄", () => {
  const base = tmp("bc-s-");
  const { dir, site } = makeDemo(base);
  delete site.card;
  delete site.name.enCert;
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("card.center.lat"));
  assert.ok(r.stderr.includes("name.enCert"));
  assert.ok(!existsSync(out));
  rmSync(base, { recursive: true, force: true });
});

test("缺引數 exit 2；城市目錄不存在 exit 1；--site 可指定站台設定", () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(["--city", join(tmpdir(), "no-such-city-dir"), "--out", join(tmpdir(), "bc-x")]).status, 1);
  const base = tmp("bc-p-");
  const { dir, site } = makeDemo(base);
  rmSync(join(dir, "site.config.json"));
  const alt = join(base, "alt.json");
  site.name.zh = "另一個地圖";
  writeFileSync(alt, JSON.stringify(site));
  const out = join(base, "out");
  const r = run(["--city", dir, "--site", alt, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(join(out, "web", "index.html"), "utf8").includes("另一個地圖"));
  rmSync(base, { recursive: true, force: true });
});

test("目標 url 為空字串：index.html 不殘留來源網域，改用站內根路徑", () => {
  const base = tmp("bc-u-");
  const { dir, site } = makeDemo(base);
  site.url = "";
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "web", "index.html"), "utf8");
  assert.ok(!html.includes("08009527"));
  assert.ok(html.includes('<link rel="canonical" href="/">'));
  assert.ok(html.includes('content="/og-image.png"'));
  rmSync(base, { recursive: true, force: true });
});

// ---- 第 6 階段步驟 2：品牌套用 ----
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const BRAND_REL = ["favicon.ico", "img/logo-132.png", "img/logo.png", "img/icon-192.png", "img/icon-512.png", "img/apple-touch-icon.png", "og-image.png"];

test("示範市組站套用品牌：頁尾等於 footer 渲染、不含營運者字樣；manifest、後台標題、og 圖為示範市", () => {
  const base = tmp("bc-b-");
  const { dir, site } = makeDemo(base);
  site.footer = [{ zh: "示範頁尾", en: "Demo foot", href: "/demo/" }, { zh: "地圖資料", href: "https://example.test/", external: true }];
  site.brand = { color: "#336699", logo: "/img/logo.png", ogImage: "/og-image.png" };
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  const r = run(["--city", dir, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(join(out, "web", "index.html"), "utf8");
  const m = html.replace(/\r\n/g, "\n").match(/<footer class="foot">[\s\S]*?<\/footer>/);
  assert.equal(m[0], renderFooter(site));
  assert.ok(!html.includes("霍家") && !html.includes("huobest"));
  assert.ok(html.includes('<meta property="og:image" content="https://demo.example.test/og-image.png">'));
  const man = JSON.parse(readFileSync(join(out, "web", "manifest.webmanifest"), "utf8"));
  assert.equal(man.name, "示範市地圖");
  assert.ok(readFileSync(join(out, "web", "admcenter", "index.html"), "utf8").match(/<title>[^<]*示範市地圖[^<]*<\/title>/));
  rmSync(base, { recursive: true, force: true });
});

test("品牌圖示：brand.assets 未設時 7 檔等於 renderBrandAssets(brand.color)，且不同於 web 內的圖", () => {
  const base = tmp("bc-i-");
  const { dir, site } = makeDemo(base);
  site.brand = { color: "#336699" };
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  assert.equal(run(["--city", dir, "--out", out]).status, 0);
  const want = renderBrandAssets({ color: "#336699" });
  for (const rel of BRAND_REL) {
    assert.ok(readFileSync(join(out, "web", rel)).equals(want.get(rel)), `${rel} 不等於產生圖`);
    assert.notEqual(sha256(join(out, "web", rel)), sha256(join(ROOT, "web", rel)), `${rel} 與來源站相同`);
  }
  rmSync(base, { recursive: true, force: true });
});

test("品牌圖示：brand.assets 有設時複製該目錄的檔（雜湊相同），沒給的檔仍為產生圖；目錄不存在 exit 1", () => {
  const base = tmp("bc-a-");
  const { dir, site } = makeDemo(base);
  mkdirSync(join(dir, "brand", "img"), { recursive: true });
  writeFileSync(join(dir, "brand", "og-image.png"), Buffer.from("custom-og"));
  writeFileSync(join(dir, "brand", "img", "logo.png"), Buffer.from("custom-logo"));
  site.brand = { color: "#336699", assets: "brand" };
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const out = join(base, "out");
  assert.equal(run(["--city", dir, "--out", out]).status, 0);
  assert.equal(sha256(join(out, "web", "og-image.png")), sha256(join(dir, "brand", "og-image.png")));
  assert.equal(sha256(join(out, "web", "img", "logo.png")), sha256(join(dir, "brand", "img", "logo.png")));
  assert.ok(readFileSync(join(out, "web", "favicon.ico")).equals(renderBrandAssets({ color: "#336699" }).get("favicon.ico")));
  site.brand.assets = "no-such-dir";
  writeFileSync(join(dir, "site.config.json"), JSON.stringify(site));
  const r = run(["--city", dir, "--out", join(base, "out2")]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("brand.assets"));
  rmSync(base, { recursive: true, force: true });
});

test("組站排除備份檔與研究目錄：data 內 x.bak-20261203、x.bak、research/a.json 與 web 內備份檔都不進輸出，其餘照常", () => {
  const base = tmp("bc-x-");
  const { dir } = makeDemo(base);
  writeFileSync(join(dir, "data", "x.bak-20261203"), "{}");
  writeFileSync(join(dir, "data", "y.bak"), "{}");
  mkdirSync(join(dir, "data", "research"), { recursive: true });
  writeFileSync(join(dir, "data", "research", "a.json"), "{}");
  mkdirSync(join(dir, "data", "poi", "research", "sub"), { recursive: true });
  writeFileSync(join(dir, "data", "poi", "research", "b.json"), "{}");
  writeFileSync(join(dir, "data", "poi", "research", "sub", "c.json"), "{}");
  mkdirSync(join(dir, "data", "poi"), { recursive: true });
  writeFileSync(join(dir, "data", "poi", "seed.json"), "[]");
  writeFileSync(join(dir, "data", "poi", "seed.json.bak-20261203b"), "[]");
  // web 來源：以暫存根目錄（複製 web 與 site.config.json）放備份檔
  const root = join(base, "root");
  mkdirSync(root, { recursive: true });
  cpSync(join(ROOT, "web"), join(root, "web"), { recursive: true });
  cpSync(join(ROOT, "site.config.json"), join(root, "site.config.json"));
  writeFileSync(join(root, "web", "index.html.bak-20261203"), "x");
  writeFileSync(join(root, "web", "js", "z.bak"), "x");
  const out = join(base, "out");
  const r = buildCity({ cityDir: dir, out, sitePath: join(dir, "site.config.json"), root });
  assert.deepEqual(r.errors, []);
  const all = readdirSync(out, { recursive: true }).map((p) => String(p).replace(/\\/g, "/"));
  assert.ok(!all.some((p) => /\.bak(-.*)?$/.test(p)), "輸出含備份檔：" + all.filter((p) => /\.bak/.test(p)).join("、"));
  assert.ok(!all.some((p) => p.split("/").includes("research")), "輸出含 research 目錄");
  assert.ok(existsSync(join(out, "data", "items.json")));
  assert.ok(existsSync(join(out, "data", "poi", "seed.json")));
  assert.ok(existsSync(join(out, "web", "index.html")));
  rmSync(base, { recursive: true, force: true });
});

test("isBackupName：*.bak 與 *.bak-* 為備份檔，其他不是", () => {
  for (const n of ["a.bak", "a.json.bak-20261203", "a.bak-20261203b"]) assert.ok(isBackupName(n), n);
  for (const n of ["a.json", "backup.json", "a.bakery", "bak"]) assert.ok(!isBackupName(n), n);
});
