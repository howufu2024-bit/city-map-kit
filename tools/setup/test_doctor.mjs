// doctor、共用狀態模組與 toml_lite 測試：node --test tools/setup/test_doctor.mjs
// doctor 只讀檔；測試以替身計算子行程呼叫數（必為 0），並以假值 SECRET-VALUE-XYZ 驗證任何輸出都不含值。
import test from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES, checklist, featureStatus, moduleStatus } from "../../worker/src/setup-status.js";
import { parseDevVars, runDoctor } from "./doctor.mjs";
import { parseToml } from "./toml_lite.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const FIX = "tools/setup/fixtures/doctor";
const SECRET = "SECRET-VALUE-XYZ";
const readJson = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));
const byId = (mods) => Object.fromEntries(mods.map((m) => [m.id, m]));
const doc = (argv, env = {}) => runDoctor(argv, { root: ROOT, env });
const json = (argv, env) => {
  const r = doc([...argv, "--json"], env);
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out);
};

// ---- toml_lite ----
test("toml_lite：區段與鍵值（字串、數字、布林）", () => {
  const p = parseToml('name = "a"\nn = 3\nok = true\n[vars]\nA = "x"\n');
  assert.deepEqual(p.root, { name: "a", n: 3, ok: true });
  assert.deepEqual(p.sections.vars, { A: "x" });
  assert.deepEqual(p.errors, []);
});

test("toml_lite：陣列表 [[...]] 每次出現一個新項目", () => {
  const p = parseToml('[[kv_namespaces]]\nbinding = "A"\n[[kv_namespaces]]\nbinding = "B"\n');
  assert.deepEqual(p.arrays.kv_namespaces, [{ binding: "A" }, { binding: "B" }]);
});

test("toml_lite：引號字串（雙引號跳脫、單引號、引號內的井號）", () => {
  const p = parseToml("[vars]\nA = \"a\\\"b#c\"\nB = 'x#y'\nC = \"z\" # 註解\n");
  assert.equal(p.sections.vars.A, 'a"b#c');
  assert.equal(p.sections.vars.B, "x#y");
  assert.equal(p.sections.vars.C, "z");
});

test("toml_lite：註解行、行尾註解與多行陣列（值以原文保留）", () => {
  const p = parseToml('# 全行註解\nroutes = [{ pattern = "p" }]\nm = [\n  "a", # 註解\n  "b",\n]\nlast = 1\n');
  assert.deepEqual(p.root.routes, { raw: '[{ pattern = "p" }]' });
  assert.equal(typeof p.root.m.raw, "string");
  assert.equal(p.root.last, 1);
  assert.deepEqual(p.errors, []);
});

test("toml_lite：無法解析的行記入 errors，不拋錯", () => {
  const p = parseToml("???\nA = bare_word\n");
  assert.equal(p.errors.length, 2);
});

test("parseDevVars：註解、export 前綴、引號", () => {
  const m = parseDevVars("# c\nA=1\nexport B=\"2\"\nC='3'\n\nbad line\n");
  assert.deepEqual([...m], [["A", "1"], ["B", "2"], ["C", "3"]]);
});

// ---- setup-status：模組狀態表（2.6 節）----
const SITE_API = readJson(`${FIX}/site-api.json`);
const SITE_STATIC = readJson(`${FIX}/site-static.json`);
const hasFrom = (names, vals = {}) => ({ has: (n) => names.includes(n), val: (n) => vals[n] });

test("MODULES 固定 10 筆，每筆有 id、title、when、need、guide", () => {
  assert.equal(MODULES.length, 10);
  assert.deepEqual(MODULES.map((m) => m.id), ["api", "password", "setup_code", "turnstile", "line", "google", "weather", "transit", "visit", "publish"]);
  for (const m of MODULES) assert.ok(m.id && m.title && typeof m.when === "function" && Array.isArray(m.need) && m.guide.startsWith("docs/setup/keys.md"));
});

test("moduleStatus：weather 在 features.weather 為 false 時 off、為 true 且缺鍵時 missing、有鍵時 on", () => {
  const off = byId(moduleStatus({ site: SITE_API, city: { features: { weather: false } }, ...hasFrom([]) }));
  assert.equal(off.weather.state, "off");
  const miss = byId(moduleStatus({ site: SITE_API, city: { features: { weather: true } }, ...hasFrom([]) }));
  assert.equal(miss.weather.state, "missing");
  assert.deepEqual(miss.weather.missing, ["CWA_API_KEY"]);
  const on = byId(moduleStatus({ site: SITE_API, city: { features: { weather: true } }, ...hasFrom(["CWA_API_KEY"]) }));
  assert.equal(on.weather.state, "on");
});

test("moduleStatus：api 以 site.api 判定；password 需要 AUTH_PASSWORD 值為 1；line 任一鍵存在即視為選用", () => {
  const all = ["DB", "CACHE", "ALLOW_ORIGIN", "SITE_ORIGIN"];
  const a = byId(moduleStatus({ site: SITE_STATIC, city: {}, ...hasFrom(all) }));
  assert.equal(a.api.state, "off");
  const b = byId(moduleStatus({ site: SITE_API, city: {}, ...hasFrom(all.slice(0, 2)) }));
  assert.equal(b.api.state, "missing");
  assert.deepEqual(b.api.missing, ["ALLOW_ORIGIN", "SITE_ORIGIN"]);
  const pw0 = byId(moduleStatus({ site: SITE_API, city: {}, ...hasFrom(["AUTH_PASSWORD", "DB"], { AUTH_PASSWORD: "0" }) }));
  assert.equal(pw0.password.state, "off");
  const pw1 = byId(moduleStatus({ site: SITE_API, city: {}, ...hasFrom(["AUTH_PASSWORD", "DB"], { AUTH_PASSWORD: "1" }) }));
  assert.equal(pw1.password.state, "on");
  assert.equal(pw1.setup_code.state, "missing");
  assert.equal(pw1.turnstile.state, "missing");
  const line = byId(moduleStatus({ site: SITE_API, city: {}, ...hasFrom(["LINE_CHANNEL_ID"]) }));
  assert.equal(line.line.state, "missing");
  assert.deepEqual(line.line.missing, ["LINE_CHANNEL_SECRET"]);
  assert.equal(line.google.state, "off");
});

test("moduleStatus：transit、visit、publish 條件", () => {
  const r = byId(moduleStatus({ site: SITE_API, city: { features: { transit: true } }, ...hasFrom(["DB", "GITHUB_REPO", "TDX_CLIENT_ID"]) }));
  assert.equal(r.transit.state, "missing");
  assert.deepEqual(r.transit.missing, ["TDX_CLIENT_SECRET"]);
  assert.equal(r.visit.state, "on");
  assert.equal(r.publish.state, "missing");
  assert.deepEqual(r.publish.missing, ["GITHUB_TOKEN", "PUBLISH_TOKEN"]);
  const s = byId(moduleStatus({ site: SITE_STATIC, city: {}, ...hasFrom(["GITHUB_REPO"]) }));
  assert.equal(s.visit.state, "off");
  assert.equal(s.publish.state, "off");
});

test("featureStatus：city.features 每個鍵一列", () => {
  const f = featureStatus({ features: { quiz: true, stamps: false } });
  assert.deepEqual(f.map((x) => [x.id, x.state]), [["feature:quiz", "on"], ["feature:stamps", "off"]]);
});

test("checklist：八項、分組與不適用", () => {
  const mods = moduleStatus({ site: SITE_API, city: { features: { weather: true } }, ...hasFrom([]) });
  const c = checklist({ site: SITE_API, city: {}, facts: { hasAdmin: true, poiCount: 12, loginSet: false, visitEnabled: true, visitJoined: 0, legalPending: 0 }, acks: { site_identity: true, map_preview: true, legal: true }, mods });
  assert.deepEqual(c.map((x) => x.id), ["admin", "site_identity", "map_preview", "poi10", "login", "keys", "visit", "legal"]);
  const m = Object.fromEntries(c.map((x) => [x.id, x.state]));
  assert.deepEqual(m, { admin: "done", site_identity: "done", map_preview: "done", poi10: "done", login: "todo", keys: "todo", visit: "todo", legal: "done" });
  const s = checklist({ site: SITE_STATIC, city: {}, facts: { poiCount: 3 }, acks: {}, mods: moduleStatus({ site: SITE_STATIC, city: {}, ...hasFrom([]) }) });
  const ms = Object.fromEntries(s.map((x) => [x.id, x.state]));
  assert.equal(ms.login, "na");
  assert.equal(ms.visit, "na");
  assert.equal(ms.keys, "na");
  assert.equal(ms.poi10, "todo");
  assert.equal(ms.admin, "unknown");
});

test("setup-status.js 不含城市字面值，也不匯入任何模組", () => {
  const src = readFileSync(join(ROOT, "worker", "src", "setup-status.js"), "utf8");
  assert.ok(!/^\s*import\s/m.test(src));
  assert.ok(!/kaohsiung|高雄|matsu|馬祖/i.test(src));
});

// ---- doctor ----
const FULL = ["--site", `${FIX}/site-api.json`, "--city", `${FIX}/cityA`, "--wrangler", `${FIX}/worker-full.toml`, "--dev-vars", `${FIX}/dev.vars`];

test("doctor：fixture 的模組狀態符合 2.6 節表", () => {
  const r = json(FULL);
  const m = byId(r.modules);
  assert.equal(r.modules.length, MODULES.length);
  assert.equal(m.api.state, "on");
  assert.equal(m.password.state, "on");
  assert.equal(m.setup_code.state, "on");
  assert.equal(m.turnstile.state, "missing");
  assert.deepEqual(m.turnstile.missing, ["TURNSTILE_SECRET_KEY"]);
  assert.equal(m.line.state, "off");
  assert.equal(m.weather.state, "on");
  assert.equal(m.transit.state, "missing");
  assert.equal(m.visit.state, "on");
  assert.equal(m.publish.state, "missing");
  assert.deepEqual(r.features.map((f) => [f.id, f.state]), [["feature:weather", "on"], ["feature:transit", "on"], ["feature:quiz", "on"], ["feature:stamps", "off"]]);
});

test("doctor：weather 在 features.weather 為 false 時 off，為 true 且缺鍵時 missing", () => {
  const off = byId(json(["--site", `${FIX}/site-static.json`, "--city", `${FIX}/cityB`, "--wrangler", `${FIX}/worker-nopw.toml`]).modules);
  assert.equal(off.weather.state, "off");
  assert.equal(off.password.state, "off");
  const miss = byId(json(["--site", `${FIX}/site-api.json`, "--city", `${FIX}/cityA`, "--wrangler", `${FIX}/worker-nopw.toml`]).modules);
  assert.equal(miss.weather.state, "missing");
  assert.equal(miss.password.state, "off", "AUTH_PASSWORD 為 0 時帳密模組不啟用");
});

test("doctor：stdout 與 JSON 皆不含 .dev.vars 與設定檔內的值（SECRET-VALUE-XYZ）", () => {
  const text = doc(FULL);
  assert.equal(text.code, 0, text.err);
  assert.ok(!text.out.includes(SECRET));
  assert.ok(!text.err.includes(SECRET));
  const js = doc([...FULL, "--json"]);
  assert.ok(!js.out.includes(SECRET));
  assert.ok(!js.out.includes("demo.example.invalid"), "也不輸出網址值");
  assert.ok(text.out.includes("缺：TURNSTILE_SECRET_KEY"), "只輸出鍵名");
});

test("doctor：環境變數與 --env-names 也算存在；環境變數的值不輸出", () => {
  const env = { TURNSTILE_SECRET_KEY: SECRET, TDX_CLIENT_ID: SECRET };
  const r = doc([...FULL, "--env-names", "TDX_CLIENT_SECRET,GITHUB_TOKEN,PUBLISH_TOKEN", "--json"], env);
  assert.ok(!r.out.includes(SECRET));
  const m = byId(JSON.parse(r.out).modules);
  assert.equal(m.turnstile.state, "on");
  assert.equal(m.transit.state, "on");
  assert.equal(m.publish.state, "on");
});

test("doctor：legal 對含「【待填：」的檔為未完成，其餘檔不算", () => {
  const r = json(FULL);
  assert.deepEqual(r.legal.files, ["privacy.zh.md", "terms.zh.md"]);
  assert.equal(r.legal.pending, 1);
  assert.deepEqual(r.legal.pending_files, ["privacy.zh.md"]);
  const legal = r.checklist.find((c) => c.id === "legal");
  assert.equal(legal.state, "todo");
  assert.match(legal.note, /1 份/);
  const none = json(["--site", `${FIX}/site-static.json`, "--city", `${FIX}/cityB`, "--wrangler", `${FIX}/worker-nopw.toml`]);
  assert.equal(none.legal.pending, null);
});

test("doctor：不啟動任何子行程（child_process 各入口替身呼叫數 0；來源檔不含 child_process）", () => {
  let n = 0;
  const names = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"];
  const orig = Object.fromEntries(names.map((k) => [k, cp[k]]));
  for (const k of names) cp[k] = () => { n++; throw new Error("不應啟動子行程"); };
  try {
    assert.equal(doc(FULL).code, 0);
    assert.equal(doc([...FULL, "--json"]).code, 0);
    assert.equal(doc([]).code, 0);
  } finally {
    for (const k of names) cp[k] = orig[k];
  }
  assert.equal(n, 0);
  for (const f of ["tools/setup/doctor.mjs", "tools/setup/toml_lite.mjs", "worker/src/setup-status.js"]) {
    assert.ok(!/child_process|spawn|execSync|execFile/.test(readFileSync(join(ROOT, f), "utf8")), f);
  }
});

test("doctor：Worker 與 doctor 共用判定（同一組存在集合，moduleStatus 輸出與 doctor 完全相同）", () => {
  const names = ["CACHE", "DB", "ALLOW_ORIGIN", "SITE_ORIGIN", "AUTH_PASSWORD", "ADMIN_IDS", "GITHUB_REPO", "SETUP_CODE", "TURNSTILE_SITE_KEY", "CWA_API_KEY"];
  const city = readJson(`${FIX}/cityA/city.config.json`);
  const direct = moduleStatus({ site: SITE_API, city, has: (n) => names.includes(n), val: (n) => (n === "AUTH_PASSWORD" ? "1" : undefined) });
  assert.deepEqual(json(FULL).modules, direct);
});

test("doctor：設定檔不合格 exit 1（Status、Root Cause、Suggested Fix），用法錯誤 exit 2", () => {
  const bad = doc(["--site", `${FIX}/bad-site.json`]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /Status:.*\nRoot Cause:.*\nSuggested Fix:/);
  const miss = doc([...FULL.slice(0, 6), "--wrangler", `${FIX}/no-such.toml`]);
  assert.equal(miss.code, 1);
  assert.match(miss.err, /不存在/);
  assert.equal(doc(["--nope"]).code, 2);
  assert.equal(doc(["--city"]).code, 2);
});

test("doctor：預設（無參數）讀根目錄站台與預設設定檔，exit 0", () => {
  const r = json([]);
  assert.equal(r.modules.length, MODULES.length);
  const w = r.modules.find((m) => m.id === "weather");
  assert.ok(w.state === "on" || w.state === "missing");
});
