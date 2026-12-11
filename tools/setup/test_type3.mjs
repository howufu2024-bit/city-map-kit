// 第三型本機流程測試：node --test tools/setup/test_type3.mjs
// 子行程一律經假執行器（記錄指令、模擬產生檔），不啟動任何真實 Python 或 Node；真實 Python 的整合另在驗收中執行。
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateCity } from "../platform/build_city_js.mjs";
import { validateTargetSite } from "../platform/build_city.mjs";
import { main } from "./setup.mjs";
import { validateAnswers } from "./wizard.mjs";
import { EMPTY_ROAD_EN, RESEARCH_MISSING, buildCityConfig, buildSiteConfig, computeBbox, computeBounds, computeOrigin, deriveExpect, ensureRoadEn, generate } from "./type3.mjs";
import { countChecks, overviewChecks } from "../platform/accept_expect.mjs";

const ROOT = resolve(join(fileURLToPath(import.meta.url), "..", "..", ".."));
const FIX = join(ROOT, "tools", "setup", "fixtures");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p, o) => {
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify(o));
};

// 暫存根目錄：只放法律條款範本（其餘由假執行器模擬產生）
function tmpRoot() {
  const root = mkdtempSync(join(tmpdir(), "khmap-t3-"));
  mkdirSync(join(root, "templates", "city-kit"), { recursive: true });
  cpSync(join(ROOT, "templates", "city-kit", "legal"), join(root, "templates", "city-kit", "legal"), { recursive: true });
  return root;
}

const COUNTY = { minlat: 25.8863889, minlon: 119.8488889, maxlat: 26.4372222, maxlon: 120.5775 };
const DIST_A = { minlat: 26.0809413, minlon: 119.9089398, maxlat: 26.1753501, maxlon: 119.9738299 };
const DIST_B = { minlat: 26.1867841, minlon: 119.9471011, maxlat: 26.3473543, maxlon: 120.2299118 };

// 假執行器：記錄每次呼叫，並依腳本名模擬產生的檔。failAt 為第幾次呼叫（0 起算）失敗
function fakeRunner(root, { failAt = -1 } = {}) {
  const calls = [];
  const runner = {
    calls,
    run(argv, opts = {}) {
      const i = calls.length;
      const script = basename(argv[1]);
      const rest = argv.slice(2);
      calls.push({ argv, script, rest, env: opts.env, cwd: opts.cwd, liveStderr: opts.liveStderr === true, text: [script, ...rest].join(" ") });
      if (i === failAt) return { status: 3, stdout: "", stderr: "boom" };
      const cityRel = opts.env?.CITY_DIR;
      const data = cityRel ? join(root, cityRel, "data") : null;
      if (script === "fetch_osm.py" && rest[0] === "--only") writeJson(join(data, "raw", "osm", "county.json"), { elements: [{ type: "relation", tags: { name: "示範縣" }, bounds: COUNTY }] });
      if (script === "fetch_osm.py" && rest[0] !== "--only") {
        writeJson(join(data, "raw", "osm", "districts.json"), { elements: [{ type: "relation", tags: { name: "甲區" }, bounds: DIST_A }, { type: "relation", tags: { name: "乙區" }, bounds: DIST_B }] });
      }
      if (script === "propose_groups.py") writeJson(join(data, "geo", "groups.json"), { groups: [{ name: "甲區", members: ["甲"] }, { name: "乙區", members: ["乙", "丙"] }] });
      if (script === "seed_from_research.py") writeJson(join(data, "poi", "seed.json"), [{ id: "a" }, { id: "b" }, { id: "c" }]);
      return { status: 0, stdout: "", stderr: "" };
    },
  };
  return runner;
}

async function run(argv, ctx) {
  let out = "";
  let err = "";
  const code = await main(argv, { write: (s) => (out += s), err: (s) => (err += s), ...ctx });
  return { code, out, err };
}

function answersFile(root, over = {}) {
  const a = readJson(join(FIX, "city.json"));
  const merged = { ...a, ...over, site: { ...a.site, ...(over.site ?? {}) }, city: { ...a.city, ...(over.city ?? {}) } };
  const f = join(root, "answers.json");
  writeFileSync(f, JSON.stringify(merged));
  return f;
}

const ONE = ["fetch_osm.py --only county", "fetch_osm.py", "build_geo.py", "propose_groups.py", "build_scene.py", "osm_candidates.py"];

test("座標推導：bbox 向外取整到 0.01、bounds 外擴 0.05、origin 取中心四捨五入到小數 4 位", () => {
  assert.deepEqual(computeBbox(COUNTY), [25.88, 119.84, 26.44, 120.58]);
  assert.deepEqual(computeBbox({ minlat: 25.88, minlon: 119.84, maxlat: 26.44, maxlon: 120.58 }), [25.88, 119.84, 26.44, 120.58]);
  assert.deepEqual(computeBounds([25.88, 119.84, 26.44, 120.58]), [25.83, 119.79, 26.49, 120.63]);
  assert.deepEqual(computeOrigin(DIST_A), [26.1281, 119.9414]);
});

test("expect.json 由 groups.json 推出 islands、membership、districtsInclude，itemsMin 為 seed 筆數", () => {
  const e = deriveExpect({ groups: [{ name: "甲區", members: ["甲"] }, { name: "乙區", members: ["乙", "丙"] }] }, 7);
  assert.deepEqual(e, { islands: ["甲區", "乙區"], districtsInclude: ["甲", "乙", "丙"], membership: { 甲區: ["甲"], 乙區: ["乙", "丙"] }, islandCount: 2, districtCount: 3, itemsMin: 7, errors: 0, badResponses: 0 });
});

test("答案檔 fixtures/city.json 通過 validateAnswers；產生的站台設定通過 build_city 的站台檢查", () => {
  const a = readJson(join(FIX, "city.json"));
  assert.deepEqual(validateAnswers(a), []);
  const site = buildSiteConfig(a);
  assert.deepEqual(validateTargetSite(site), []);
  assert.deepEqual(site.footer.map((f) => f.href), ["https://www.openstreetmap.org/copyright"]);
  assert.deepEqual(site.modules, ["real-terrain", "travel"]);
  assert.equal(site.api, "");
});

test("第一段：指令順序為 2.4 節第 2 點，每條帶 CITY_DIR，Python 直接帶腳本路徑（以 PYTHONUTF8=1 取代 -X utf8），設定回填後通過必填檢查", async () => {
  const root = tmpRoot();
  try {
    const runner = fakeRunner(root);
    const r = await run(["--answers", answersFile(root), "--python", "PYX"], { root, runner });
    assert.equal(r.code, 0, r.err + r.out);
    assert.deepEqual(runner.calls.map((c) => c.text), ONE);
    for (const c of runner.calls) {
      assert.equal(c.env.CITY_DIR, "cities/demo-county");
      assert.equal(c.argv[0], "PYX");
      assert.equal(c.env.PYTHONUTF8, "1");
      assert.match(c.argv[1], /\.py$/);
      assert.equal(c.cwd, root);
    }
    const cfg = readJson(join(root, "cities", "demo-county", "city.config.json"));
    assert.deepEqual(cfg.osm.bbox, [25.88, 119.84, 26.44, 120.58]);
    assert.deepEqual(cfg.bounds, [25.83, 119.79, 26.49, 120.63]);
    assert.deepEqual(cfg.origin, [26.1618, 120.2132]); // merge 模式：縣界中心
    assert.deepEqual(cfg.admin.districts, ["甲區", "乙區"]);
    assert.equal(cfg.admin.district_suffix, "區");
    assert.doesNotThrow(() => validateCity(cfg));
    assert.equal(cfg.data_dir, "data");
    assert.ok(Object.values(cfg.features).every((v) => v === false));
    const site = readJson(join(root, "cities", "demo-county", "site.config.json"));
    assert.deepEqual(site.card.center, { lat: cfg.origin[0], lng: cfg.origin[1] });
    assert.ok(existsSync(join(root, "cities", "demo-county", "data", "legal", "privacy.zh.md")));
    assert.match(r.out, /CITY-PLAYBOOK\.md/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("archipelago：origin 取錨點鄉 bounds 中心，並寫 layout 必填欄位", async () => {
  const root = tmpRoot();
  try {
    const runner = fakeRunner(root);
    const f = answersFile(root, { city: { mode: "archipelago", anchor: "甲區" } });
    const r = await run(["--answers", f, "--python", "PYX"], { root, runner });
    assert.equal(r.code, 0, r.err);
    const cfg = readJson(join(root, "cities", "demo-county", "city.config.json"));
    assert.deepEqual(cfg.origin, [26.1281, 119.9414]);
    assert.equal(cfg.layout.mode, "archipelago");
    assert.equal(cfg.layout.anchor, "甲區");
    assert.doesNotThrow(() => validateCity(cfg));
    assert.ok(cfg.osm.queries.includes("islands"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("第一段：第 k 條指令失敗時其後不執行且 exit 1，並印出步驟名與重跑指令", async () => {
  for (let k = 0; k < ONE.length; k++) {
    const root = tmpRoot();
    try {
      const runner = fakeRunner(root, { failAt: k });
      const r = await run(["--answers", answersFile(root), "--python", "PYX"], { root, runner });
      assert.equal(r.code, 1, `k=${k}`);
      assert.equal(runner.calls.length, k + 1, `k=${k}`);
      assert.match(r.err, /失敗（結束碼 3）/);
      assert.match(r.err, /npm run setup -- --type city --city cities\/demo-county --pipeline-only/);
      assert.match(r.err, /PYTHON/);
      assert.doesNotMatch(r.err, /PYTHONUTF8=1 python /);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("groups.json 已存在時略過 propose_groups", async () => {
  const root = tmpRoot();
  try {
    const dir = join(root, "cities", "demo-county");
    const runner = fakeRunner(root);
    writeJson(join(dir, "data", "geo", "groups.json"), { groups: [] });
    const a = readJson(answersFile(root));
    assert.deepEqual(generate(a, { root }).errors, []);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--pipeline-only", "--python", "PYX"], { root, runner });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(runner.calls.map((c) => c.text), ONE.filter((x) => x !== "propose_groups.py"));
    assert.match(r.out, /略過 propose_groups/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("city.config.json 已存在且無 --force：exit 1、不動檔案；--force 只覆寫設定檔、不碰 data/", async () => {
  const root = tmpRoot();
  try {
    const f = answersFile(root);
    const dir = join(root, "cities", "demo-county");
    const run1 = fakeRunner(root);
    assert.equal((await run(["--answers", f, "--python", "PYX"], { root, runner: run1 })).code, 0);
    writeFileSync(join(dir, "city.config.json"), '{"手工":true}\n');
    writeFileSync(join(dir, "data", "keep.txt"), "x");
    const run2 = fakeRunner(root);
    const r = await run(["--answers", f, "--python", "PYX"], { root, runner: run2 });
    assert.equal(r.code, 1);
    assert.match(r.err, /城市包已存在/);
    assert.equal(run2.calls.length, 0);
    assert.equal(readFileSync(join(dir, "city.config.json"), "utf8"), '{"手工":true}\n');
    const run3 = fakeRunner(root);
    assert.equal((await run(["--answers", f, "--force", "--python", "PYX"], { root, runner: run3 })).code, 0);
    assert.equal(readJson(join(dir, "city.config.json")).id, "demo-county");
    assert.equal(readFileSync(join(dir, "data", "keep.txt"), "utf8"), "x");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--dry-run（第三型）：不寫任何檔、不啟動子行程，列出三段清單與第一段指令", async () => {
  const root = tmpRoot();
  try {
    const f = answersFile(root);
    const before = readdirSync(root, { recursive: true }).sort();
    const runner = fakeRunner(root);
    const r = await run(["--answers", f, "--dry-run"], { root, runner });
    assert.equal(r.code, 0, r.err);
    assert.equal(runner.calls.length, 0);
    assert.ok(!existsSync(join(root, "cities")));
    assert.match(r.out, /將寫入的檔：[\s\S]*cities\/demo-county\/city\.config\.json/);
    assert.match(r.out, /將執行的本機指令：[\s\S]*fetch_osm\.py --only county[\s\S]*osm_candidates\.py/);
    assert.match(r.out, /cloud\.mjs plan --city cities\/demo-county/);
    assert.deepEqual(readdirSync(root, { recursive: true }).sort(), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 第三段（--resume）需要已產生第一段的城市包
async function prepared(root, researchFiles = ["r1.json"]) {
  const runner = fakeRunner(root);
  assert.equal((await run(["--answers", answersFile(root), "--python", "PYX"], { root, runner })).code, 0);
  for (const f of researchFiles) writeJson(join(root, "cities", "demo-county", "data", "poi", "research", f), []);
}

const TWO = ["check_research.py cities/demo-county/data/poi/research/r1.json", "seed_from_research.py cities/demo-county/data/poi/research/r1.json", "build_scene.py", "place_poi.py", "build_decor.py", "build_walknet.py", "build_items.mjs --city cities/demo-county", "build_city.mjs --city cities/demo-county --out dist-city/demo-county"];

test("第三段：指令順序為 2.4 節第 3 點，寫出 expect.json（islands、membership、itemsMin）", async () => {
  const root = tmpRoot();
  try {
    await prepared(root);
    const runner = fakeRunner(root);
    const status = join(root, "st", "out.status");
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX", "--status-out", status], { root, runner });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(runner.calls.map((c) => c.text), TWO);
    for (const c of runner.calls) assert.equal(c.env.CITY_DIR === "cities/demo-county" || c.argv[0] === "node", true);
    const e = readJson(join(root, "cities", "demo-county", "expect.json"));
    assert.deepEqual(e.islands, ["甲區", "乙區"]);
    assert.deepEqual(e.membership, { 甲區: ["甲"], 乙區: ["乙", "丙"] });
    assert.deepEqual(e.districtsInclude, ["甲", "乙", "丙"]);
    assert.equal(e.itemsMin, 3);
    assert.equal(readFileSync(status, "utf8").trim(), "research=true");
    assert.match(r.out, /accept_city\.mjs/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("第三段：features.vessels 開啟時 build_vessel_routes 緊接 build_decor 之後；關閉時不執行", async () => {
  const root = tmpRoot();
  try {
    await prepared(root);
    const cfgPath = join(root, "cities", "demo-county", "city.config.json");
    const cfg = readJson(cfgPath);
    cfg.features.vessels = true;
    cfg.vessels = { airport: { lat: 1, lng: 1, district: "甲", runwayLen: 10, runwayWidth: 1, taxiOffset: 1, keepoutPad: 1 } }; // validateCity：vessels 開啟時需有 vessels.airport 或 vessels.airports[]，逐座檢查必要欄位
    writeJson(cfgPath, cfg);
    const runner = fakeRunner(root);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner });
    assert.equal(r.code, 0, r.err);
    const want = [...TWO];
    want.splice(want.indexOf("build_decor.py") + 1, 0, "build_vessel_routes.py");
    assert.deepEqual(runner.calls.map((c) => c.text), want);
    assert.equal(runner.calls.find((c) => c.text === "build_vessel_routes.py").env.CITY_DIR, "cities/demo-county");
    // 第 k 條失敗時其後不執行（build_vessel_routes 失敗不得繼續到 build_walknet）
    const k = want.indexOf("build_vessel_routes.py");
    const rr = fakeRunner(root, { failAt: k });
    const x = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: rr });
    assert.equal(x.code, 1);
    assert.equal(rr.calls.length, k + 1);
    // 關閉：不執行
    cfg.features.vessels = false;
    writeJson(cfgPath, cfg);
    const off = fakeRunner(root);
    assert.equal((await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: off })).code, 0);
    assert.deepEqual(off.calls.map((c) => c.text), TWO);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("第三段：--draft 傳給 check_research；第 k 條失敗時其後不執行且 exit 1", async () => {
  const root = tmpRoot();
  try {
    await prepared(root);
    const runner = fakeRunner(root);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--draft", "--python", "PYX"], { root, runner });
    assert.equal(r.code, 0, r.err);
    assert.equal(runner.calls[0].text, "check_research.py --draft cities/demo-county/data/poi/research/r1.json");
    for (let k = 0; k < TWO.length; k++) {
      const rr = fakeRunner(root, { failAt: k });
      const x = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: rr });
      assert.equal(x.code, 1, `k=${k}`);
      assert.equal(rr.calls.length, k + 1, `k=${k}`);
      assert.match(x.err, /npm run setup -- --type city --city cities\/demo-county --resume（Python/, `k=${k}`);
    }
    const rd = fakeRunner(root, { failAt: 0 });
    const xd = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--draft", "--python", "PYX"], { root, runner: rd });
    assert.match(xd.err, /--resume --draft（Python/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("第三段：expect.json 已存在時保留，--force 才重新推導", async () => {
  const root = tmpRoot();
  try {
    await prepared(root);
    const p = join(root, "cities", "demo-county", "expect.json");
    writeFileSync(p, '{"手工":1}\n');
    const base = ["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"];
    const r = await run(base, { root, runner: fakeRunner(root) });
    assert.equal(r.code, 0);
    assert.match(r.out, /已存在，保留/);
    assert.equal(readFileSync(p, "utf8"), '{"手工":1}\n');
    assert.equal((await run([...base, "--force"], { root, runner: fakeRunner(root) })).code, 0);
    assert.deepEqual(readJson(p).islands, ["甲區", "乙區"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("缺研究檔：--resume exit 0、不啟動任何子行程、stdout 含 docs/CITY-PLAYBOOK.md、狀態檔 research=false", async () => {
  const root = tmpRoot();
  try {
    await prepared(root, []);
    const runner = fakeRunner(root);
    const status = join(root, "new.status");
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--status-out", status], { root, runner });
    assert.equal(r.code, 0, r.err);
    assert.equal(runner.calls.length, 0);
    assert.match(r.out, /docs\/CITY-PLAYBOOK\.md/);
    const st = readFileSync(status, "utf8");
    assert.match(st, /^research=false$/m);
    assert.ok(st.includes(RESEARCH_MISSING("demo-county")));
    assert.ok(!existsSync(join(root, "dist-city")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("第一段（--pipeline-only）也寫狀態檔：無研究檔 research=false、有研究檔 research=true", async () => {
  const root = tmpRoot();
  try {
    await prepared(root, []);
    const f1 = join(root, "s1");
    assert.equal((await run(["--type", "city", "--city", "cities/demo-county", "--pipeline-only", "--python", "PYX", "--status-out", f1], { root, runner: fakeRunner(root) })).code, 0);
    assert.match(readFileSync(f1, "utf8"), /^research=false$/m);
    writeJson(join(root, "cities", "demo-county", "data", "poi", "research", "r.json"), []);
    const f2 = join(root, "s2");
    assert.equal((await run(["--type", "city", "--city", "cities/demo-county", "--pipeline-only", "--python", "PYX", "--status-out", f2], { root, runner: fakeRunner(root) })).code, 0);
    assert.equal(readFileSync(f2, "utf8").trim(), "research=true");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("研究檔有兩個以上：exit 1 並要求合併；備份檔（.bak-*）不算研究檔", async () => {
  const root = tmpRoot();
  try {
    await prepared(root, ["a.json", "b.json"]);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: fakeRunner(root) });
    assert.equal(r.code, 1);
    assert.match(r.err, /合併成一個檔/);
    rmSync(join(root, "cities", "demo-county", "data", "poi", "research", "b.json"));
    writeFileSync(join(root, "cities", "demo-county", "data", "poi", "research", "a.json.bak-20261203"), "[]");
    const runner = fakeRunner(root);
    const x = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner });
    assert.equal(x.code, 0, x.err);
    assert.match(runner.calls[0].text, /research\/a\.json$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Python 路徑：--python 優先，再看環境變數 PYTHON，都沒有用 python", async () => {
  const root = tmpRoot();
  const saved = process.env.PYTHON;
  try {
    await prepared(root, []);
    const go = async (extra) => {
      const rr = fakeRunner(root);
      await run(["--type", "city", "--city", "cities/demo-county", "--pipeline-only", ...extra], { root, runner: rr });
      return rr.calls[0].argv[0];
    };
    process.env.PYTHON = "ENVPY";
    assert.equal(await go(["--python", "ARGPY"]), "ARGPY");
    assert.equal(await go([]), "ENVPY");
    delete process.env.PYTHON;
    assert.equal(await go([]), "python");
  } finally {
    if (saved === undefined) delete process.env.PYTHON;
    else process.env.PYTHON = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test("保留代號與缺城市包：--city 指向的城市包 id 為保留名稱 exit 1；找不到設定 exit 1；兩旗標同時或都沒有 exit 2", async () => {
  const root = tmpRoot();
  try {
    mkdirSync(join(root, "cities", "khmap"), { recursive: true });
    writeJson(join(root, "cities", "khmap", "city.config.json"), { id: "khmap" });
    cpSync(join(ROOT, "templates", "city-kit", "reserved-names.json"), join(root, "templates", "city-kit", "reserved-names.json"));
    const runner = fakeRunner(root);
    const a = await run(["--type", "city", "--city", "cities/khmap", "--pipeline-only"], { root, runner });
    assert.equal(a.code, 1);
    assert.match(a.err, /衝突/);
    const b = await run(["--type", "city", "--city", "cities/nope", "--pipeline-only"], { root, runner });
    assert.equal(b.code, 1);
    assert.equal((await run(["--type", "city", "--city", "cities/khmap", "--pipeline-only", "--resume"], { root, runner })).code, 2);
    assert.equal((await run(["--type", "city", "--city", "cities/khmap"], { root, runner })).code, 2);
    assert.equal(runner.calls.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("法律條款範本：四檔存在、含「【待填：」、不含上游營運者與城市用語", () => {
  const dir = join(ROOT, "templates", "city-kit", "legal");
  assert.deepEqual(readdirSync(dir).sort(), ["privacy.en.md", "privacy.zh.md", "terms.en.md", "terms.zh.md"]);
  for (const f of readdirSync(dir)) {
    const t = readFileSync(join(dir, f), "utf8");
    assert.ok(t.includes("【待填："), f);
    assert.ok(!/高雄|霍家|huobest|08009527|khmap/i.test(t), f);
  }
});

test("buildCityConfig：merge 與 archipelago 的設定通過除座標回填外的必填欄位", () => {
  const a = readJson(join(FIX, "city.json"));
  for (const c of [a.city, { ...a.city, mode: "archipelago", anchor: "甲區" }]) {
    const cfg = buildCityConfig({ ...a, city: c });
    cfg.admin.districts = ["甲區"];
    assert.doesNotThrow(() => validateCity(cfg));
    assert.equal(cfg.layout.mode, c.mode);
  }
});

// ---------------------------------------------------------------- 第 14 至 16 步修正輪

test("修正 1：只有 groups.json 的暫存城市，推出的 expect 與手算一致（鄉數、區數、membership、不含 overviewIsles）", () => {
  const root = tmpRoot();
  try {
    const groups = { groups: [{ name: "甲鄉", members: ["甲島", "甲小島"] }, { name: "乙鄉", members: ["乙島"] }, { name: "丙鄉", members: ["丙島", "丁島", "戊島"] }] };
    writeJson(join(root, "cities", "only-groups", "data", "geo", "groups.json"), groups);
    const e = deriveExpect(readJson(join(root, "cities", "only-groups", "data", "geo", "groups.json")), 12);
    assert.deepEqual(e, {
      islands: ["甲鄉", "乙鄉", "丙鄉"],
      districtsInclude: ["甲島", "甲小島", "乙島", "丙島", "丁島", "戊島"],
      membership: { 甲鄉: ["甲島", "甲小島"], 乙鄉: ["乙島"], 丙鄉: ["丙島", "丁島", "戊島"] },
      islandCount: 3,
      districtCount: 6,
      itemsMin: 12,
      errors: 0,
      badResponses: 0,
    });
    assert.equal("overviewIsles" in e, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("修正 1：以馬祖 groups.json 推導，islands、districtsInclude、membership 與 cities/matsu/expect.json 相同", () => {
  const groups = readJson(join(ROOT, "cities", "matsu", "data", "geo", "groups.json"));
  const want = readJson(join(ROOT, "cities", "matsu", "expect.json"));
  const e = deriveExpect(groups, want.itemsMin);
  assert.deepEqual(e.islands, want.islands);
  assert.deepEqual(e.districtsInclude, want.districtsInclude);
  assert.deepEqual(e.membership, want.membership);
  assert.equal(e.islandCount, 4);
  assert.equal(e.districtCount, 8);
});

test("修正 1：accept_city 的全景斷言——有 overviewIsles 時照舊嚴格，未設時改查「有名牌可看」，區名牌層級的新城市不再誤判", () => {
  const islands = ["甲鄉", "乙鄉"];
  const names = (rows) => rows.filter(([, w, g]) => JSON.stringify(w) !== JSON.stringify(g)).map(([n]) => n);
  // 馬祖式（overviewIsles = 4）：全景顯示鄉名牌
  const strict = { islands, overviewIsles: 2 };
  assert.deepEqual(names(overviewChecks(strict, { isle: [{ text: "甲鄉", inView: true }, { text: "乙鄉", inView: true }], sub: [] })), []);
  assert.ok(names(overviewChecks(strict, { isle: [], sub: [{ text: "甲", inView: true }] })).length >= 2);
  // 新城市式（overviewIsles 未設）：全景落在區名牌層級（試跑實況：鄉名牌 0、區名牌 6）
  const adaptive = { islands };
  assert.deepEqual(names(overviewChecks(adaptive, { isle: [], sub: Array.from({ length: 6 }, (_, i) => ({ text: `區${i}`, inView: true })) })), []);
  assert.deepEqual(names(overviewChecks(adaptive, { isle: [{ text: "甲鄉", inView: true }], sub: [] })), []);
  // 仍會抓到錯誤：全景什麼名牌都沒有、鄉名牌不在島名單、鄉名牌在畫面外
  assert.deepEqual(names(overviewChecks(adaptive, { isle: [], sub: [] })), ["桌機全景有名牌可看（鄉名牌或區名牌）"]);
  assert.deepEqual(names(overviewChecks(adaptive, { isle: [{ text: "丙鄉", inView: true }], sub: [] })), ["桌機全景顯示的鄉名牌都在島名單內"]);
  assert.deepEqual(names(overviewChecks(adaptive, { isle: [{ text: "甲鄉", inView: false }], sub: [] })), ["桌機全景鄉名牌皆在畫面內"]);
  // 鄉數與區數
  const scene = { islands: [{}, {}], districts: [{}, {}, {}] };
  assert.deepEqual(names(countChecks({ islandCount: 2, districtCount: 3 }, scene)), []);
  assert.equal(names(countChecks({ islandCount: 4, districtCount: 3 }, scene)).length, 1);
  assert.deepEqual(countChecks({}, scene), []);
});

test("修正 2：第一段與第三段後 data/geo/road-en.json 存在且格式同馬祖；已存在的檔不被覆寫", async () => {
  const root = tmpRoot();
  try {
    const runner = fakeRunner(root);
    assert.equal((await run(["--answers", answersFile(root), "--python", "PYX"], { root, runner })).code, 0);
    const f = join(root, "cities", "demo-county", "data", "geo", "road-en.json");
    assert.ok(existsSync(f), "第一段後缺 road-en.json");
    assert.deepEqual(readJson(f), EMPTY_ROAD_EN);
    assert.deepEqual(readJson(f), readJson(join(ROOT, "cities", "matsu", "data", "geo", "road-en.json")));
    // 已存在不覆寫
    writeFileSync(f, '{"version":1,"system":"手工","names":{"中山路":"Zhongshan Rd."}}');
    writeJson(join(root, "cities", "demo-county", "data", "poi", "research", "r1.json"), []);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: fakeRunner(root) });
    assert.equal(r.code, 0, r.err);
    assert.equal(readJson(f).names["中山路"], "Zhongshan Rd.");
    // 刪掉後第三段補回
    rmSync(f);
    assert.equal((await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--force", "--python", "PYX"], { root, runner: fakeRunner(root) })).code, 0);
    assert.deepEqual(readJson(f), EMPTY_ROAD_EN);
    assert.deepEqual(ensureRoadEn(join(root, "cities", "demo-county")), { errors: [] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("修正 4：兩個 fetch_osm 步驟以 liveStderr 啟動（進度即時顯示），其餘步驟不用", async () => {
  const root = tmpRoot();
  try {
    const runner = fakeRunner(root);
    assert.equal((await run(["--answers", answersFile(root), "--python", "PYX"], { root, runner })).code, 0);
    assert.deepEqual(runner.calls.map((c) => [c.script, c.liveStderr]), [["fetch_osm.py", true], ["fetch_osm.py", true], ["build_geo.py", false], ["propose_groups.py", false], ["build_scene.py", false], ["osm_candidates.py", false]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("修正 5：第三段（--resume）結尾印「第三段完成」，不再印「第二段完成」；第一段印「第一段完成」", async () => {
  const root = tmpRoot();
  try {
    await prepared(root);
    const r = await run(["--type", "city", "--city", "cities/demo-county", "--resume", "--python", "PYX"], { root, runner: fakeRunner(root) });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /第三段完成。本機預覽與驗收/);
    assert.doesNotMatch(r.out, /第二段完成/);
    const one = await run(["--answers", answersFile(root), "--force", "--python", "PYX"], { root, runner: fakeRunner(root) });
    assert.match(one.out, /第一段完成/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("修正 3：accept_city 與同類工具的 playwright-core 與 Chrome 路徑經 local_paths.mjs 取得（環境變數 PW_DIR、CHROME_PATH 或被忽略的 .local-paths.json），檔內不含磁碟機代號開頭的絕對路徑", () => {
  for (const f of ["accept_city", "accept_islands", "shot", "smoke", "probe_admin_setup", "probe_islands", "probe_lite"]) {
    const t = readFileSync(join(ROOT, "tools", "platform", `${f}.mjs`), "utf8");
    assert.match(t, /import \{ playwrightPaths \} from "\.\/local_paths\.mjs";/, f);
    assert.match(t, /const \{ PW_DIR, CHROME, problem: PW_PROBLEM \} = playwrightPaths\(\);/, f);
    assert.doesNotMatch(t, /["'`][A-Za-z]:[\\/]/, `${f} 含磁碟機代號開頭的絕對路徑`);
  }
});

test("D8 步驟 10：accept_city 的行程斷言只在 expect.json 有 itineraries 時執行，且檢查行程數、路線鈕、清單項數、折線 mesh；馬祖 expect.json 預期 2 條", () => {
  const t = readFileSync(join(ROOT, "tools", "platform", "accept_city.mjs"), "utf8");
  assert.match(t, /if \(EXPECT\.itineraries !== undefined\) \{/);
  for (const k of ["data/itineraries.json 行程數等於 itineraries", "路線鈕顯示狀態", "路線清單的一日行程項數等於 itineraries", "選取第一條行程後折線 mesh 存在"]) assert.ok(t.includes(k), k);
  const matsu = JSON.parse(readFileSync(join(ROOT, "cities", "matsu", "expect.json"), "utf8"));
  assert.equal(matsu.itineraries, 2);
  const kh = join(ROOT, "cities", "kaohsiung", "expect.json");
  if (existsSync(kh)) assert.equal(JSON.parse(readFileSync(kh, "utf8")).itineraries, undefined);
});
