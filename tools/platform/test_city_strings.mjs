// 第 5 階段步驟 4：前端常數與字串改讀 CITY 後，高雄的值必須與改前（commit 544f554）完全相同。
// 做法：把 544f554 的 web/js 解出到暫存目錄，與工作目錄的 web/js 各在子行程載入，逐項比對
// config.js 與 i18n.js 的全部匯出值、集章冊與證書字串（中英文）、districtName（中英文、全名與短名）。
import realTest from "node:test";
import assert from "node:assert/strict";
import { execSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BASE = "544f554";
import { requireExternal } from "./local_paths.mjs";
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
if (!hasBase) {
  const msg = `改前基準 commit ${BASE} 不存在於此 repo（公開 repo 不含私人歷史），整檔略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg + "（設 KHMAP_REQUIRE_EXTERNAL=1 可改為失敗）");
}
const test = hasBase ? realTest : Object.assign(() => {}, { after: () => {} });
const tmp = mkdtempSync(join(tmpdir(), "city-strings-"));
const oldTree = join(tmp, "old");
if (hasBase) {
  mkdirSync(oldTree);
  execSync(`git archive --format=tar ${BASE} web/js | tar -x -C "${oldTree}"`, { cwd: ROOT, stdio: "pipe" });
}

// 改前（BASE）i18n.js 的字面 DISTRICT_EN 區名清單；字面表已於步驟 10 刪除，之後以改前 commit 為準
const OLD_I18N = hasBase ? execSync(`git show ${BASE}:web/js/i18n.js`, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 }) : "";
const OLD_TABLE = hasBase ? Object.fromEntries([...OLD_I18N.match(/const DISTRICT_EN = \{(.*?)\};/s)[1].matchAll(/(\S+?區):\s*"([A-Za-z]+)"/g)].map((m) => [m[1], m[2]])) : {};
const OLD_NAMES = Object.keys(OLD_TABLE);

const DUMP = String.raw`
const [tree, lang] = process.argv.slice(2);
globalThis.location = { search: lang === "en" ? "?lang=en" : "", hostname: "localhost", href: "http://localhost/" };
const norm = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x === Infinity ? "__Infinity__" : x === -Infinity ? "__-Infinity__" : typeof x === "function" ? "__fn__" : x)));
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const url = (f) => pathToFileURL(join(tree, "web", "js", f)).href;
const cfg = await import(url("config.js"));
const i18n = await import(url("i18n.js"));
const keys = ["btn", "btnLabel", "title", "hint", "certTitle", "certTitleFull", "rcTitle", "rcShareTitle"];
const stamp = Object.fromEntries(keys.map((k) => [k, (k.startsWith("rc") ? i18n.vText : i18n.stText)(k, { name: "X" })]));
const names = JSON.parse(process.argv[4]);
const dn = Object.fromEntries(names.map((n) => [n, [i18n.districtName(n), i18n.districtName(n, true)]]));
process.stdout.write(JSON.stringify({ cfg: norm(cfg), i18n: norm(i18n), stamp, dn, nNames: names.length }));
`;
const script = join(tmp, "dump.mjs");
writeFileSync(script, DUMP);
const dump = (tree, lang) => {
  const r = spawnSync(process.execPath, [script, tree, lang, JSON.stringify(OLD_NAMES)], { encoding: "utf8", maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

for (const lang of ["zh", "en"]) {
  test(`config.js 與 i18n.js 全部匯出值改前改後相同（${lang}）`, () => {
    const a = dump(oldTree, lang);
    const b = dump(ROOT, lang);
    assert.equal(a.nNames, 38);
    // 有意的變更（馬祖 D8 步驟 5）：config.js 新增匯出 STAMP_DISTRICTS（集章單位；高雄未設 stamps.districts，值等於 DISTRICT_ORDER），其餘匯出不變
    assert.deepStrictEqual(Object.keys(b.cfg).filter((k) => k !== "STAMP_DISTRICTS"), Object.keys(a.cfg));
    assert.deepStrictEqual(b.cfg.STAMP_DISTRICTS, a.cfg.DISTRICT_ORDER);
    // 有意的變更（馬祖步驟 10）：POI.modelSizeBy 補登步驟 7 新增的 7 種模型（沿用各自原替代模型的值），高雄不使用這些模型
    const poiNew = { tunnel: 1.6, fort: 1.3, village: 1.4, monument: 1.45, lighthouse: 1.4, pier: 1.45, airport: 1.3 };
    // 有意的變更（D9 步驟 2）：串門子小島外移放大，CHUANMENZI.island 刪 gap、spread，新增 sizeK、scaleMin、scaleMax、gapK、minGapK、devFull、maxDev，其餘欄位與 trip 不變
    const { gap, spread, ...islandKept } = a.cfg.CHUANMENZI.island;
    assert.deepStrictEqual([gap, spread], [8, 0.45]);
    const islandNew = { sizeK: 0.045, scaleMin: 1.3, scaleMax: 3, gapK: 0.2, minGapK: 0.1, devFull: 0.45, maxDev: 1.75 };
    const want = { ...a.cfg, POI: { ...a.cfg.POI, modelSizeBy: { ...a.cfg.POI.modelSizeBy, ...poiNew } }, CHUANMENZI: { ...a.cfg.CHUANMENZI, island: { ...islandKept, ...islandNew } } };
    for (const k of Object.keys(a.cfg)) assert.deepStrictEqual(b.cfg[k], want[k], `config.js 的 ${k}`);
    for (const k of Object.keys(a.i18n)) assert.deepStrictEqual(b.i18n[k], a.i18n[k], `i18n.js 的 ${k}`);
    assert.deepStrictEqual(b.stamp, a.stamp);
    assert.deepStrictEqual(b.dn, a.dn);
  });
}

test("集章冊與證書字串等於改前字面值（中英文）", () => {
  const zh = dump(ROOT, "zh").stamp;
  const en = dump(ROOT, "en").stamp;
  assert.equal(zh.title, "高雄集章冊");
  assert.equal(en.title, "Kaohsiung stamp book");
  assert.equal(zh.btnLabel, "打開集章冊：到場打卡集章、主題路線與 38 區知識章");
  assert.equal(en.btnLabel, "Open the stamp book: on-site check-in stamps, routes and 38 district quiz stamps");
  assert.equal(zh.certTitle, "高雄集章證書");
  assert.equal(en.certTitle, "Kaohsiung Stamp Certificate");
  assert.equal(zh.certTitleFull, "全區制霸");
  assert.equal(en.certTitleFull, "All 38 districts conquered");
  assert.equal(zh.rcTitle, "高雄路線證書");
  assert.equal(en.rcTitle, "Kaohsiung Route Certificate");
  assert.equal(zh.rcShareTitle, "高雄路線證書：X");
  assert.equal(en.rcShareTitle, "Kaohsiung Route Certificate: X");
});

test("CITY.names_en.districts 與改前 i18n.js 的字面 DISTRICT_EN 相同；現行 i18n.js 已無字面表", async () => {
  assert.equal(Object.keys(OLD_TABLE).length, 38);
  const { CITY } = await import(pathToFileURL(join(ROOT, "web/js/city.js")).href);
  assert.deepStrictEqual(CITY.names_en.districts, OLD_TABLE);
  assert.ok(!/const DISTRICT_EN = /.test(readFileSync(join(ROOT, "web/js/i18n.js"), "utf8")));
});

// ── 步驟 5：第二批前端檔（transit-live-core、stamps-core、route-cert-core、weather-station-en、auth-core、vessel-data）──
// 改前改後各在子行程載入，對同一組輸入逐項比對輸出（klrt 命名改為 loop 命名，值與行為不變）。
const DUMP2 = String.raw`
const [tree, mode, root] = process.argv.slice(2);
const old = mode === "old";
globalThis.location = { search: "", hostname: "localhost", href: "http://localhost/" };
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const fs = await import("node:fs");
const url = (f) => pathToFileURL(join(tree, "web", "js", f)).href;
const norm = (v) => JSON.parse(JSON.stringify(v ?? null, (k, x) => (x === Infinity ? "__Inf__" : typeof x === "function" ? "__fn__" : x)));
const live = await import(url("transit-live-core.js"));
const sc = await import(url("stamps-core.js"));
const rc = await import(url("route-cert-core.js"));
const ws = await import(url("weather-station-en.js"));
const ac = await import(url("auth-core.js"));
const vd = await import(url("vessel-data.js"));
const tc = await import(url("transit-core.js"));
const out = {};
const nm = (a, b) => (old ? a : b);
out.live = {
  consts: { LIVE_STALE_SEC: live.LIVE_STALE_SEC, ZERO_RATIO_MAX: live.ZERO_RATIO_MAX, MIN_ROWS_FOR_RATIO: live.MIN_ROWS_FOR_RATIO, SERVICE_MARGIN_SEC: live.SERVICE_MARGIN_SEC, SYSTEM_LINES: live.SYSTEM_LINES,
    minVotes: live[nm("KLRT_MIN_VOTES", "LOOP_MIN_VOTES")], voteRatio: live[nm("KLRT_VOTE_RATIO", "LOOP_VOTE_RATIO")], maxMinority: live[nm("KLRT_MAX_MINORITY", "LOOP_MAX_MINORITY")], hopMax: live[nm("KLRT_HOP_MAX_MIN", "LOOP_HOP_MAX_MIN")] },
  systemOf: ["C1", "C3", "C21A", "R10", "O5", "OT1", "RK1", "", "X", undefined, null, 5].map((r) => live.SYSTEM_OF(r)),
};
const sch = JSON.parse(fs.readFileSync(join(root, "data/transit/schedule.json"), "utf8"));
const tt = tc.buildTimetable(sch);
const ring = tt.lines.C.dirs.find((d) => d.id === "cw").order;
const fixDir = join(root, "tools/transit/fixtures");
const orient = live[nm("klrtOrientation", "loopOrientation")];
out.live.parse = {};
for (const f of fs.readdirSync(fixDir)) {
  const j = JSON.parse(fs.readFileSync(join(fixDir, f), "utf8"));
  const o = { [nm("klrtRing", "loopRing")]: ring };
  const p = live.parseLive(j, j.updated, o);
  out.live.parse[f] = { withRing: norm(p), noRing: norm(live.parseLive(j, j.updated)), arr: ["R10", "C5", "R3", "C20"].map((r) => norm(live.liveArrivals(p, r, j.updated, 43200, () => true))) };
}
out.live.orient = norm(orient({ C1: [1, 5], C2: [2, 4] }, ring));
out.live.inService = ["KRTC", "KLRT", "ZZ"].map((s) => live.systemInService(tt, s, { sec: 12 * 3600, dow: 3 }, tc.trainsAt, tc.arrivalsAt));
out.cert = [{ full: true, total: 38 }, { full: false, n: 5, total: 38 }, { full: false, n: 0, total: 38 }].map((i) => sc.certFileName(i));
out.rcert = ["x", "Abc Def", "", null, "a/b?c", "路線", "y".repeat(60)].map((i) => rc.routeCertFileName(i));
out.scKeys = Object.keys(sc).sort();
out.rcKeys = Object.keys(rc).sort();
const src = fs.readFileSync(join(process.argv[5], "web/js/weather-station-en.js"), "utf8"); // 改前樹（git archive）
const names = [...src.match(/const STATION_EN = \{([\s\S]*?)\n\};/)[1].matchAll(/([^\s:,]+): "/g)].map((m) => m[1]);
const probes = [...names, ...names.map((n) => n + "區"), ...names.map((n) => n + "站"), "", "未知", null, undefined, " 高雄 "];
out.wsN = names.length;
out.ws = probes.map((n) => ws.stationEn(n));
out.acKeys = Object.keys(ac).filter((k) => k !== "districtOfAddress").sort();
// 步驟 7（馬祖內容擴充）新增的匯出：多機場、資料航線與船隻、裝飾清空；原有匯出的值與改前相同由 tools/geo/test_vessel_data.mjs 逐項比對
const VD_ADDED = new Set(["airportConfigs", "airportLayouts", "buildBoats", "clearKeepout", "DESIGN_RUNWAY_LEN"]);
out.vd = { MARGIN: vd.MARGIN, ROUTES: norm(vd.ROUTES), BOATS: norm(vd.BOATS), keys: Object.keys(vd).filter((k) => !VD_ADDED.has(k)).sort() };
process.stdout.write(JSON.stringify(out));
`;
const script2 = join(tmp, "dump2.mjs");
writeFileSync(script2, DUMP2);
const dump2 = (tree, mode) => {
  const r = spawnSync(process.execPath, [script2, tree, mode, ROOT, oldTree], { encoding: "utf8", maxBuffer: 1 << 28, cwd: ROOT });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("第二批前端檔：transit-live-core、stamps-core、route-cert-core、weather-station-en、auth-core、vessel-data 改前改後輸出相同", () => {
  const a = dump2(oldTree, "old");
  const b = dump2(ROOT, "new");
  assert.ok(a.wsN >= 49, "測站名對照表至少 49 筆");
  assert.deepStrictEqual(b.live, a.live);
  assert.deepStrictEqual(b.cert, a.cert);
  assert.deepStrictEqual(b.rcert, a.rcert);
  assert.deepStrictEqual(b.scKeys, a.scKeys);
  assert.deepStrictEqual(b.rcKeys, a.rcKeys);
  assert.deepStrictEqual(b.ws, a.ws);
  assert.deepStrictEqual(b.acKeys, a.acKeys);
  assert.deepStrictEqual(b.vd, a.vd);
});

test("高雄設定下的組字結果等於改前字面值（檔名、系統代碼、測站英文名、地址取區）", async () => {
  const j = (f) => import(pathToFileURL(join(ROOT, "web/js", f)).href);
  const sc = await j("stamps-core.js");
  const rc = await j("route-cert-core.js");
  const live = await j("transit-live-core.js");
  const ws = await j("weather-station-en.js");
  const ac = await j("auth-core.js");
  assert.equal(sc.certFileName({ full: true, total: 38 }), "kaohsiung-stamps-all-38.png");
  assert.equal(sc.certFileName({ full: false, n: 5, total: 38 }), "kaohsiung-stamps-5-of-38.png");
  assert.equal(rc.routeCertFileName("x"), "kaohsiung-route-x.png");
  assert.equal(live.SYSTEM_OF("C3"), "KLRT");
  assert.equal(live.SYSTEM_OF("R10"), "KRTC");
  assert.deepStrictEqual(live.SYSTEM_LINES, { KRTC: ["R", "O"], KLRT: ["C"] });
  assert.equal(ws.stationEn("高雄"), "Kaohsiung");
  assert.equal(ac.districtOfAddress("高雄市苓雅區四維三路2號"), "苓雅區");
  assert.equal(ac.districtOfAddress("高雄市那瑪夏區某路1號"), "那瑪夏區");
  assert.equal(ac.districtOfAddress("台北市大安區某路1號"), "");
  assert.equal(ac.districtOfAddress(""), "");
  assert.equal(ac.districtOfAddress(undefined), "");
});

test("沒有軌道、天氣、船隻的城市設定：transit-live-core、weather-station-en、auth-core 不拋錯", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-bare-"));
  try {
    mkdirSync(join(dir, "web/js"), { recursive: true });
    for (const f of ["transit-live-core.js", "weather-station-en.js", "auth-core.js", "stamps-core.js", "route-cert-core.js"]) {
      writeFileSync(join(dir, "web/js", f), readFileSync(join(ROOT, "web/js", f)));
    }
    const bare = 'export const CITY = { id: "bare", name_en: "Bare", address_prefix: "某縣", admin: { district_suffix: "鄉", district_suffix_en: "" }, order: { islands: [], districts: [] }, names_en: { districts: {}, islands_short: {} }, features: {} };\n';
    writeFileSync(join(dir, "web/js/city.js"), bare);
    const imp = (f) => JSON.stringify(pathToFileURL(join(dir, "web/js", f)).href);
    const probe = `
      const live = await import(${imp("transit-live-core.js")});
      const ws = await import(${imp("weather-station-en.js")});
      const ac = await import(${imp("auth-core.js")});
      const sc = await import(${imp("stamps-core.js")});
      const rc = await import(${imp("route-cert-core.js")});
      console.log(JSON.stringify([live.SYSTEM_LINES, live.SYSTEM_OF("C1") ?? null, live.parseLive({ updated: 1, arrivals: {} }, 1), ws.stationEn("某站"), ac.districtOfAddress("某縣南竿鄉某路"), sc.certFileName({ full: true, total: 4 }), rc.routeCertFileName("x")]));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout), [{}, null, { receivedAt: 1, serverUpdated: 1, systems: {}, byStation: {} }, "某站", "南竿鄉", "bare-stamps-all-4.png", "bare-route-x.png"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("auth-core.js 的 escRe 正確轉義特殊字元，address_prefix 含特殊字元時 districtOfAddress 仍正確", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-esc-"));
  try {
    mkdirSync(join(dir, "web/js"), { recursive: true });
    for (const f of ["transit-live-core.js", "auth-core.js"]) writeFileSync(join(dir, "web/js", f), readFileSync(join(ROOT, "web/js", f)));
    // 前綴含 . ( ) + * ? [ ] \ ^ $ |，區尾字含 ( ，若沒轉義會誤判或拋 SyntaxError
    const cityJs = (prefix, suffix) => `export const CITY = { id: "x", address_prefix: ${JSON.stringify(prefix)}, admin: { district_suffix: ${JSON.stringify(suffix)}, district_suffix_en: "" }, order: { islands: [], districts: [] }, names_en: { districts: {}, islands_short: {} }, features: {} };\n`;
    // escRe 在模組內不匯出：以讀原始碼取出該函式（同一份程式）後求值
    const src = readFileSync(join(dir, "web/js/auth-core.js"), "utf8");
    const line = src.split(/\r?\n/).find((l) => l.startsWith("const escRe"));
    assert.ok(line, "找不到 escRe");
    const escRe = new Function(line.replace(/^const escRe = /, "return ").replace(/;\s*$/, ""))();
    assert.equal(escRe("a.b(c)"), "a\\.b\\(c\\)");
    assert.equal(escRe("x\\y]z"), "x\\\\y\\]z");
    assert.equal(escRe("^$|*+?{}[]"), "\\^\\$\\|\\*\\+\\?\\{\\}\\[\\]");
    assert.equal(escRe("連江縣"), "連江縣");
    writeFileSync(join(dir, "web/js/city.js"), cityJs("示.範(縣)", "鄉"));
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const m = await import(${JSON.stringify(pathToFileURL(join(dir, "web/js/auth-core.js")).href)}); console.log(JSON.stringify([m.districtOfAddress("示.範(縣)甲乙鄉某路"), m.districtOfAddress("示x範(縣)甲乙鄉某路"), m.districtOfAddress("示.範縣甲乙鄉某路")]));`], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(r.stdout), ["甲乙鄉", "", ""]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ── 馬祖 D8 步驟 5：集章引擎通用化。高雄的集章字串、章面圖示、章面 SVG、集章單位、章數必須與 D8 起點（START）逐項相同 ──
const D8_START = "1edc1718d4ce1d59f18be2b8bc6ea8c0b5d99bc0";
const hasStart = spawnSync("git", ["cat-file", "-e", `${D8_START}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
const old8 = join(tmp, "old-d8");
if (hasStart) {
  mkdirSync(old8);
  execSync(`git archive --format=tar ${D8_START} web/js | tar -x -C "${old8}"`, { cwd: ROOT, stdio: "pipe" });
} else {
  const msg = `D8 起點 commit ${D8_START} 不存在於此 repo，步驟 5 恆等案例略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg);
}
const test8 = hasStart ? realTest : Object.assign(() => {}, { after: () => {} });
const DUMP8 = String.raw`
const [tree, lang, keysJson] = process.argv.slice(2);
globalThis.location = { search: lang === "en" ? "?lang=en" : "", hostname: "localhost", href: "http://localhost/" };
const norm = (v) => JSON.parse(JSON.stringify(v ?? null, (k, x) => (x === Infinity ? "__Inf__" : typeof x === "function" ? "__fn__" : x)));
const { pathToFileURL } = await import("node:url");
const { join } = await import("node:path");
const url = (f) => pathToFileURL(join(tree, "web", "js", f)).href;
const cfg = await import(url("config.js"));
const i18n = await import(url("i18n.js"));
const art = await import(url("stamp-art.js"));
const { stKeys, vKeys } = JSON.parse(keysJson);
const vars = { name: "X", n: 3, total: 38, date: "2026-01-02", slot: "S", slots: "S1、S2", dist: "10 m", r: 150, title: "T", id: "i", min: 5, label: "L" };
const out = {};
out.stText = Object.fromEntries(stKeys.map((k) => [k, i18n.stText(k, vars)]));
out.vText = Object.fromEntries(vKeys.map((k) => [k, i18n.vText(k, vars)]));
const D = cfg.DISTRICT_ORDER;
out.icons = norm(art.STAMP_ICON);
out.iconKeysOrder = Object.keys(art.STAMP_ICON);
out.svg = Object.fromEntries(D.map((d) => [d, art.stampSvg(d, i18n.stampLabel(d))]));
out.svgFull = Object.fromEntries(D.map((d) => [d, art.stampSvg(d, i18n.districtName(d, true))]));
out.label = D.map((d) => [i18n.stampLabel(d), i18n.districtName(d), i18n.districtName(d, true)]);
out.color = D.map((d, i) => art.stampColor(i, cfg.STAMPS.palette));
out.total = cfg.STAMPS.total;
out.palette = cfg.STAMPS.palette;
out.stampDistricts = cfg.STAMP_DISTRICTS ?? cfg.DISTRICT_ORDER;
out.order = D;
process.stdout.write(JSON.stringify(out));
`;
const script8 = join(tmp, "dump8.mjs");
writeFileSync(script8, DUMP8);
const textKeys = (name) => [...OLD_I18N8.match(new RegExp(`const ${name} = \\{(.*?)\\n\\};`, "s"))[1].matchAll(/^  (\w+): \[/gm)].map((m) => m[1]);
const OLD_I18N8 = hasStart ? readFileSync(join(old8, "web/js/i18n.js"), "utf8") : "";
const dump8 = (tree, lang) => {
  const keys = JSON.stringify({ stKeys: textKeys("STAMP_TEXT"), vKeys: textKeys("VISIT_TEXT") });
  const r = spawnSync(process.execPath, [script8, tree, lang, keys], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

for (const lang of ["zh", "en"]) {
  test8(`D8 步驟 5 高雄恆等：STAMP_TEXT 與 VISIT_TEXT 全部鍵、STAMP_ICON、38 區 stampSvg、區名與章色、STAMPS（${lang}）`, () => {
    const a = dump8(old8, lang);
    const b = dump8(ROOT, lang);
    assert.ok(Object.keys(a.stText).length >= 40, "STAMP_TEXT 鍵數");
    assert.ok(Object.keys(a.vText).length >= 40, "VISIT_TEXT 鍵數");
    assert.equal(a.order.length, 38);
    assert.deepStrictEqual(b.stText, a.stText);
    assert.deepStrictEqual(b.vText, a.vText);
    assert.deepStrictEqual(b.icons, a.icons);
    assert.deepStrictEqual(b.iconKeysOrder, a.iconKeysOrder);
    assert.deepStrictEqual(b.svg, a.svg);
    assert.deepStrictEqual(b.svgFull, a.svgFull);
    assert.deepStrictEqual(b.label, a.label);
    assert.deepStrictEqual(b.color, a.color);
    assert.deepStrictEqual(b.total, a.total);
    assert.deepStrictEqual(b.palette, a.palette);
    assert.deepStrictEqual(b.order, a.order);
    assert.deepStrictEqual(b.stampDistricts, a.order, "STAMP_DISTRICTS 與舊 DISTRICT_ORDER 相同");
    assert.equal(b.total, 38);
  });
}

// 非高雄設定：以暫存樹（複製現行 web/js，換掉 city.js）驗證單位字、章數、圖示覆寫
// 以高雄的 city.js 為底，換成 4 個集章單位（甲乙丙丁）並疊上 stamps 設定
const withStamps = (stamps) => {
  const text = readFileSync(join(ROOT, "web/js/city.js"), "utf8");
  const c = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  c.order = { islands: c.order.islands, districts: ["甲", "乙", "丙", "丁"] };
  c.names_en = { districts: { 甲: "Jia", 乙: "Yi", 丙: "Bing", 丁: "Ding" }, islands_short: {} };
  if (stamps) c.stamps = stamps;
  return `export const CITY = ${JSON.stringify(c, null, 2)};\n`;
};
test("集章設定：stamps.districts、unit、icons 生效；未設 unit 時沿用「區」「district」", () => {
  const dir = mkdtempSync(join(tmpdir(), "city-stamps-"));
  try {
    cpSync(join(ROOT, "web", "js"), join(dir, "web", "js"), { recursive: true, filter: (s) => !/\.bak-/.test(s) });
    const probe = `
      globalThis.location = { search: process.argv[1] === "en" ? "?lang=en" : "", hostname: "localhost", href: "http://localhost/" };
      const cfg = await import(${JSON.stringify(pathToFileURL(join(dir, "web/js/config.js")).href)});
      const i = await import(${JSON.stringify(pathToFileURL(join(dir, "web/js/i18n.js")).href)});
      const a = await import(${JSON.stringify(pathToFileURL(join(dir, "web/js/stamp-art.js")).href)});
      console.log(JSON.stringify({ sd: cfg.STAMP_DISTRICTS, total: cfg.STAMPS.total, btn: i.stText("btnLabel"), hint: i.stText("hint"), full: i.stText("certTitleFull"), icon: a.STAMP_ICON["甲"] ?? null, icon38: a.STAMP_ICON["旗津區"] ?? null, svg: a.stampSvg("甲", "甲").includes("<path") }));
    `;
    const run = (extra, lang = "zh") => {
      writeFileSync(join(dir, "web/js/city.js"), withStamps(extra));
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe, lang], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    const none = run(null);
    assert.deepStrictEqual(none.sd, ["甲", "乙", "丙", "丁"]);
    assert.equal(none.total, 4);
    assert.equal(none.btn, "打開集章冊：到場打卡集章、主題路線與 4 區知識章");
    assert.equal(none.full, "全區制霸");
    assert.equal(none.icon, null);
    assert.equal(none.icon38, "lighthouse");
    const set = run({ districts: ["甲", "丙", "丁"], unit: { zh: "島", en: "island" }, icons: { 甲: "temple" } });
    assert.deepStrictEqual(set.sd, ["甲", "丙", "丁"]);
    assert.equal(set.total, 3);
    assert.equal(set.btn, "打開集章冊：到場打卡集章、主題路線與 3 島知識章");
    assert.equal(set.hint, "選一島答題，答對就蓋章。");
    assert.equal(set.full, "全島制霸");
    assert.equal(set.icon, "temple");
    assert.equal(set.icon38, "lighthouse");
    const en = run({ unit: { zh: "島", en: "island" } }, "en");
    assert.equal(en.btn, "Open the stamp book: on-site check-in stamps, routes and 4 island quiz stamps");
    assert.equal(en.hint, "Pick an island and answer a question to earn its stamp.");
    assert.equal(en.full, "All 4 islands conquered");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test.after(() => rmSync(tmp, { recursive: true, force: true }));
