// setup 骨架、精靈、保留名稱、第一型靜態與第二型分支測試：node --test tools/setup/test_setup.mjs
// 子行程一律經注入的執行器；需要真正建站的案例只執行本機 Node 指令（kits/static/check.mjs、build_islands.mjs），不連網。
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_QUESTION, TYPES, askAnswers, validateAnswers } from "./wizard.mjs";
import { loadReserved, reservedConflict } from "./reserved.mjs";
import { createRunner } from "./runner.mjs";
import { main, parseArgs } from "./setup.mjs";
import { buildCardFiles } from "./type1.mjs";
import { toFreeLayout } from "./type2.mjs";
import { validateLayout } from "../layout/hex.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const FIX = join(ROOT, "tools", "setup", "fixtures");
const tmp = () => mkdtempSync(join(tmpdir(), "khmap-setup-"));
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));

function stubRunner() {
  const calls = [];
  const spawnImpl = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status: 0, stdout: "", stderr: "" };
  };
  return { runner: createRunner({ env: {}, spawnImpl }), calls };
}
async function run(argv, extra = {}) {
  let out = "";
  let err = "";
  const code = await main(argv, { root: ROOT, write: (s) => (out += s), err: (s) => (err += s), ...extra });
  return { code, out, err };
}
const listing = (d) => (existsSync(d) ? readdirSync(d, { recursive: true }).sort() : null);
const okAnswers = (o = {}) => ({ type: "islands", site: { id: "my-isles", name: { zh: "我的群島", en: "My Isles" }, url: "", color: "#4fb3d9" }, ...o });

test("精靈第一題選項依序為四型", () => {
  assert.deepEqual(FIRST_QUESTION.options, ["只要串門子，有靜態網站", "只要串門子，要後台", "島嶼風格", "旅遊地圖換城市"]);
  assert.deepEqual(TYPES.map((t) => t.type), ["visit-static", "visit-worker", "islands", "city"]);
});

test("validateAnswers：拒絕 id 為 Bad_ID、網址 http://x、色碼 red", () => {
  const a = okAnswers();
  assert.deepEqual(validateAnswers(a), []);
  assert.ok(validateAnswers({ ...a, site: { ...a.site, id: "Bad_ID" } }).some((e) => e.includes("site.id")));
  assert.ok(validateAnswers({ ...a, site: { ...a.site, url: "http://x" } }).some((e) => e.includes("site.url")));
  assert.ok(validateAnswers({ ...a, site: { ...a.site, color: "red" } }).some((e) => e.includes("site.color")));
  assert.ok(validateAnswers({ ...a, type: "nope" }).some((e) => e.includes("type")));
});

test("validateAnswers：串門子站必須填 https 網址；第三型必填欄位與 archipelago 錨點", () => {
  assert.ok(validateAnswers({ type: "visit-static", site: { name: { zh: "x" }, url: "" } }).some((e) => e.includes("https")));
  const city = { type: "city", site: { id: "abc", name: { zh: "甲", en: "A" }, url: "" }, city: { osm_area: "甲縣", city_level: 4, district_level: 8, mode: "archipelago", address_prefix: "甲縣" } };
  assert.ok(validateAnswers(city).some((e) => e.includes("city.anchor")));
  assert.deepEqual(validateAnswers({ ...city, city: { ...city.city, mode: "merge" } }), []);
});

test("保留名稱：khmap、kaohsiung、kh-travel、khmap-directory 各被拒（setup exit 1）", async () => {
  for (const id of ["khmap", "kaohsiung", "kh-travel", "khmap-directory"]) {
    const dir = tmp();
    try {
      const f = join(dir, "a.json");
      writeFileSync(f, JSON.stringify(okAnswers({ site: { ...okAnswers().site, id } })));
      const { runner, calls } = stubRunner();
      const r = await run(["--answers", f, "--out", join(dir, "out")], { runner });
      assert.equal(r.code, 1, id);
      assert.match(r.err, /與既有資源名稱 .+ 衝突，請換一個代號/);
      assert.equal(calls.length, 0);
      assert.ok(!existsSync(join(dir, "out")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test("保留名稱：暫存根目錄的設定檔有 name = foo-api 時，id 為 foo 衝突、id 為 bar 通過", () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, "worker"), { recursive: true });
    mkdirSync(join(dir, "templates", "city-kit"), { recursive: true });
    cpSync(join(ROOT, "templates", "city-kit", "reserved-names.json"), join(dir, "templates", "city-kit", "reserved-names.json"));
    writeFileSync(join(dir, "worker", "wrangler.toml"), 'name = "foo-api"\n[[d1_databases]]\ndatabase_name = "foo-db"\n');
    const reserved = loadReserved(dir);
    assert.ok(reserved.some((r) => r.name === "foo-api" && r.source === "worker/wrangler.toml"));
    assert.match(reservedConflict("foo", reserved), /與既有資源名稱 foo-(api|db) 衝突/);
    assert.equal(reservedConflict("bar", reserved), null);
    assert.ok(validateAnswers(okAnswers({ site: { ...okAnswers().site, id: "foo" } }), reserved).some((e) => e.includes("衝突")));
    assert.deepEqual(validateAnswers(okAnswers({ site: { ...okAnswers().site, id: "bar" } }), reserved), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("保留名稱：衍生名稱（id-cache、id-db、id-api、id-map）也比對", () => {
  const reserved = [{ name: "zed-map" }, { name: "zed-cache" }];
  assert.ok(reservedConflict("zed", reserved));
  assert.equal(reservedConflict("zeta", reserved), null);
});

test("parseArgs：未知參數回錯誤；旗標與帶值參數分開", () => {
  assert.ok(parseArgs(["--nope"]).error);
  const a = parseArgs(["--dry-run", "--answers", "x.json", "--out", "o"]);
  assert.ok(a.flags.has("--dry-run"));
  assert.equal(a.values["--answers"], "x.json");
});

test("--dry-run：輸出目錄前後清單相同、子行程替身呼叫數 0、列出將寫入的檔與三段清單", async () => {
  const dir = tmp();
  try {
    const out = join(dir, "o");
    const before = listing(dir);
    const { runner, calls } = stubRunner();
    for (const fx of ["visit-static.json", "islands.json"]) {
      const r = await run(["--answers", join(FIX, fx), "--out", out, "--dry-run"], { runner });
      assert.equal(r.code, 0);
      assert.match(r.out, /將寫入的檔：/);
      assert.match(r.out, /將執行的本機指令：/);
      assert.match(r.out, /將執行的雲端指令/);
      assert.ok(r.out.includes(".well-known/khmap-card.json") || r.out.includes("site.config.json"));
    }
    assert.equal(calls.length, 0);
    assert.deepEqual(listing(dir), before);
    assert.ok(!existsSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("visit-worker：只印雲端指令入口，不寫檔、不啟動子行程", async () => {
  const dir = tmp();
  try {
    const f = join(dir, "a.json");
    writeFileSync(f, JSON.stringify({ type: "visit-worker", site: { name: { zh: "後台站" }, url: "https://visit.example.org" } }));
    const { runner, calls } = stubRunner();
    const r = await run(["--answers", f], { runner });
    assert.equal(r.code, 0);
    assert.match(r.out, /cloud\.mjs plan --kit visit-worker/);
    assert.equal(calls.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("visit-static：產生名片與狀態檔，名片 name.zh 等於答案，kits/static/check.mjs --local 通過", async () => {
  const dir = tmp();
  try {
    const out = join(dir, "static");
    const a = readJson(join(FIX, "visit-static.json"));
    const r = await run(["--answers", join(FIX, "visit-static.json"), "--out", out], { runner: createRunner({ env: {} }) });
    assert.equal(r.code, 0, r.err + r.out);
    const card = readJson(join(out, ".well-known", "khmap-card.json"));
    assert.equal(card.name.zh, a.site.name.zh);
    assert.equal(card.site_url, "https://my-portfolio.example.org");
    assert.equal(card.kind, "portfolio");
    assert.equal(readJson(join(out, "api", "visit", "status")).site_url, card.site_url);
    assert.ok(existsSync(join(out, ".nojekyll")));
    // 目錄已存在且非空：不覆寫
    const again = await run(["--answers", join(FIX, "visit-static.json"), "--out", out], { runner: createRunner({ env: {} }) });
    assert.equal(again.code, 1);
    assert.match(again.err, /已存在且非空/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildCardFiles：英文名留空時沿用中文；沒有城市與座標時不寫 city、lat、lng", () => {
  const { card, status } = buildCardFiles({ type: "visit-static", site: { name: { zh: "甲站" }, url: "https://a.example.org/" } });
  assert.deepEqual(card.name, { zh: "甲站", en: "甲站" });
  assert.equal(card.city, undefined);
  assert.equal(card.lat, undefined);
  assert.equal(card.site_url, "https://a.example.org");
  assert.deepEqual(status, { protocol: "khmap-visit/1", enabled: true, site_url: "https://a.example.org", joined: [] });
});

test("islands（hex）：src 的 site.config 換成答案內容，site/ 由 build_islands 組出", async () => {
  const dir = tmp();
  try {
    const out = join(dir, "isles");
    const r = await run(["--answers", join(FIX, "islands.json"), "--out", out], { runner: createRunner({ env: {} }) });
    assert.equal(r.code, 0, r.err + r.out);
    const cfg = readJson(join(out, "src", "site.config.json"));
    assert.equal(cfg.id, "my-isles");
    assert.equal(cfg.name.zh, "我的群島");
    assert.equal(cfg.name.sub, "MY ISLES");
    assert.equal(cfg.brand.color, "#4fb3d9");
    assert.ok(existsSync(join(out, "site", "index.html")));
    assert.ok(existsSync(join(out, "site", "data", "scene.json")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("islands（free）：toFreeLayout 通過 validateLayout，橋接為六鄰格相鄰對；setup 可組站", async () => {
  const tpl = readJson(join(ROOT, "templates", "policy-islands", "layout.json"));
  const free = toFreeLayout(tpl);
  assert.deepEqual(validateLayout(free), []);
  assert.equal(free.islands.length, tpl.islands.length);
  assert.ok(free.bridges.length >= tpl.islands.length - 1);
  const dir = tmp();
  try {
    const f = join(dir, "a.json");
    writeFileSync(f, JSON.stringify(okAnswers({ shape: "free" })));
    const r = await run(["--answers", f, "--out", join(dir, "o")], { runner: createRunner({ env: {} }) });
    assert.equal(r.code, 0, r.err + r.out);
    assert.equal(readJson(join(dir, "o", "src", "layout.json")).preset, "free");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("askAnswers：腳本化問答走島嶼風格分支，第一題選 3", async () => {
  const script = ["3", "my-isles", "我的群島", "My Isles", "", "#4fb3d9", "2"];
  const asked = [];
  const ask = async (q) => {
    asked.push(q);
    return script.shift() ?? "";
  };
  const { answers, errors } = await askAnswers(ask, []);
  assert.deepEqual(errors, []);
  assert.equal(answers.type, "islands");
  assert.equal(answers.shape, "free");
  assert.ok(asked[0].includes("1. 只要串門子，有靜態網站") && asked[0].includes("4. 旅遊地圖換城市"));
});

test("答案檔不存在或不是 JSON：exit 1", async () => {
  const r = await run(["--answers", join(tmp(), "nope.json"), "--out", "x"], { runner: stubRunner().runner });
  assert.equal(r.code, 1);
});

test("第三型尚未提供時，--type city 回 exit 2（步驟 6 之前）", async () => {
  if (existsSync(join(ROOT, "tools", "setup", "type3.mjs"))) return;
  const r = await run(["--type", "city", "--city", "cities/x", "--pipeline-only"], { runner: stubRunner().runner });
  assert.equal(r.code, 2);
});

test("visit-static：保留網域與帶路徑、埠號的網址在寫檔前被擋下，不產生輸出目錄（結束碼 1）", async () => {
  const dir = tmp();
  try {
    const bads = ["https://my-site.invalid", "https://localhost", "https://intranet.local", "https://my-site.example.com/blog", "https://my-site.example.com:8443", "https://192.168.0.1"];
    for (const url of bads) {
      const ans = join(dir, "a.json");
      writeFileSync(ans, JSON.stringify({ type: "visit-static", site: { name: { zh: "測試" }, url } }), "utf8");
      const out = join(dir, "out-" + bads.indexOf(url));
      const r = await run(["--answers", ans, "--out", out], { runner: createRunner({ env: {} }) });
      assert.equal(r.code, 1, url);
      assert.match(r.err, /答案：site\.url：網址不合格/, url);
      assert.equal(existsSync(out), false, "不得寫出半成品：" + url);
    }
    // 合格網址仍通過驗證
    assert.deepEqual(validateAnswers({ type: "visit-static", site: { name: { zh: "測試" }, url: "https://my-site.example.com" } }), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
