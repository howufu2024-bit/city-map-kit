#!/usr/bin/env node
// Worker 恆等差分工具：證明兩個 git 參考（base 與 head）的 worker/ 對同一組請求的輸出完全相同。
//   node tools/deploy/worker_parity.mjs --base <ref> [--head <ref>] --out <報告.json> [--dump <檔>]
// 做法：以 git archive 把兩棵 worker 樹解到暫存目錄，兩棵都換上 head 版的 test/helpers.mjs、d1.mjs、app-helpers.mjs，
//   以同一組假 D1、假 KV、假上游 fetch 分別呼叫兩棵樹 src/index.js 的 fetch handler，逐項比較狀態碼、標頭、本文與匯出值。
// 離線：不連外網、不讀 .dev.vars、不讀任何金鑰（上游金鑰為固定的假值）；報告不含時間戳，重跑可逐位元組比對。
// 結束碼：0 全部相同；1 有差異（逐項列出）；2 參數錯誤或參考不存在；3 工具內部錯誤。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const HELPER_FILES = ["helpers.mjs", "d1.mjs", "app-helpers.mjs"];
// 同一檔在兩樹間必須位元組相同的設定檔（有差異直接列入差異）
const SAME_FILES = ["worker/wrangler.toml", "worker/package.json"];
// --dump 排除的欄位：鍵名符合者視為時間或量測值，不記錄其值（只記錄鍵集合）
export const MEASURE_KEY_RE = /time|updated|date|temp|obs|pop|state|code|desc|nearby|distance|station|wx|cache|expire|^at$|_at$/i;
// 每次隨機的長字串（登入權杖、工作階段值）以固定字串取代後再比較
const TOKEN_RE = /^[A-Za-z0-9_-]{24,}$/;
const FIXED_KEY = "TEST-UPSTREAM-KEY";

function usage(msg) {
  if (msg) console.error(msg);
  console.error("用法：node tools/deploy/worker_parity.mjs --base <ref> [--head <ref>] --out <報告.json> [--dump <檔>]");
  process.exit(2);
}

function parseArgs(argv) {
  const a = { head: "HEAD" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!["--base", "--head", "--out", "--dump"].includes(k)) usage(`未知參數：${k}`);
    const v = argv[++i];
    if (v === undefined || v.startsWith("--")) usage(`${k} 缺少值`);
    a[k.slice(2)] = v;
  }
  if (!a.base) usage("缺少 --base");
  if (!a.out) usage("缺少 --out");
  return a;
}

function git(args, opts = {}) {
  return spawnSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, ...opts });
}

function extractTree(ref, dest) {
  mkdirSync(dest, { recursive: true });
  const tarName = "tree.tar";
  const r = git(["archive", "--format=tar", "-o", join(dest, tarName), ref, "worker"]);
  if (r.status !== 0) throw new Error(`git archive ${ref} 失敗：${r.stderr}`);
  // 以暫存目錄為工作目錄解開，避免路徑中的磁碟機代號被當成遠端主機
  const t = spawnSync("tar", ["-xf", tarName], { cwd: dest, encoding: "utf8" });
  if (t.status !== 0) throw new Error(`tar 解開失敗：${t.stderr}`);
  rmSync(join(dest, tarName), { force: true });
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const imp = (p) => import(pathToFileURL(p).href);

// ── 請求矩陣 ───────────────────────────────────────────────

function buildMatrix(ctx) {
  const { districts, origin, T } = ctx;
  const m = [];
  const add = (r) => m.push({ id: m.length + 1, ...r });
  for (const d of districts) add({ method: "GET", path: `/api/weather?district=${encodeURIComponent(d)}` });
  add({ method: "GET", path: `/api/weather?district=${encodeURIComponent("非法區名")}` });
  add({ method: "GET", path: "/api/weather" });
  add({ method: "POST", path: "/api/weather", origin: null });
  add({ method: "GET", path: "/api/no-such-endpoint" });
  // 未登入
  add({ method: "GET", path: "/api/stamps", origin });
  add({ method: "GET", path: "/api/me", origin });
  add({ method: "GET", path: "/api/visit/status", origin });
  // 登入後
  add({ method: "GET", path: "/api/stamps", auth: true, origin });
  const all = Object.fromEntries(districts.map((d) => [d, { t: T, q: "q" }]));
  const extra = { ...all };
  for (let i = 1; i <= 2; i++) extra[`額外區${i}`] = { t: T, q: "" };
  const one = (name, body, o = {}) => add({ method: "POST", path: "/api/stamps/merge", auth: true, origin, body, ...o });
  one("全部合法區", { v: 1, stamps: all });
  one("含未知區", { v: 1, stamps: { ...all, 火星區: { t: T, q: "" } } });
  one("超量", { v: 1, stamps: extra });
  one("格式錯誤", { v: 1, stamps: [] });
  one("v 錯誤", { v: 2, stamps: {} });
  one("時間錯誤", { v: 1, stamps: { [districts[0]]: { t: "x", q: "" } } });
  one("來源不在白名單", { v: 1, stamps: {} }, { origin: "https://not-allowed.example" });
  add({ method: "GET", path: "/api/stamps", auth: true, origin });
  add({ method: "GET", path: "/api/me", auth: true, origin });
  // 不帶 Origin 的寫入
  add({ method: "POST", path: "/api/stamps/merge", auth: true, origin: null, body: { v: 1, stamps: {} } });
  add({ method: "POST", path: "/api/stamps/merge", origin: null, body: { v: 1, stamps: {} } });
  // 預檢
  add({ method: "OPTIONS", path: "/api/stamps/merge", origin });
  add({ method: "OPTIONS", path: "/api/weather", origin });
  return m;
}

// ── 假上游 ─────────────────────────────────────────────────

function buildUpstream(base, mockFetch, T) {
  const { CITY, FORECAST_ID, OBS_ID, DISTRICT_CENTERS } = base;
  const county = CITY.weather?.county ?? CITY.address_prefix;
  const districts = CITY.admin.districts;
  const iso = (ms) => new Date(ms).toISOString().replace("Z", "+00:00");
  const codes = [1, 5, 7, 8, 15, 24];
  const texts = ["晴", "多雲", "陰有雨", "多雲有雷聲"];
  const [bs, bw, bn, be] = CITY.bounds;
  const center = (d) => DISTRICT_CENTERS?.[d] ?? [(bs + bn) / 2, (bw + be) / 2];
  const forecast = (district) => {
    const i = Math.max(0, districts.indexOf(district));
    return {
      success: "true",
      records: {
        Locations: [
          {
            LocationsName: county,
            Location: [
              { LocationName: "旁處", WeatherElement: [] },
              {
                LocationName: district,
                WeatherElement: [
                  { ElementName: "天氣現象", Time: [{ StartTime: iso(T - 3 * 3600e3), EndTime: iso(T), ElementValue: [{ Weather: "晴", WeatherCode: "01" }] }, { StartTime: iso(T), EndTime: iso(T + 3 * 3600e3), ElementValue: [{ Weather: "天氣" + i, WeatherCode: String(codes[i % codes.length]).padStart(2, "0") }] }] },
                  { ElementName: "3小時降雨機率", Time: [{ StartTime: iso(T), EndTime: iso(T + 3 * 3600e3), ElementValue: [{ ProbabilityOfPrecipitation: String((i * 10) % 100) }] }] },
                  { ElementName: "溫度", Time: [{ DataTime: iso(T - 3600e3), ElementValue: [{ Temperature: "30" }] }, { DataTime: iso(T + 600e3), ElementValue: [{ Temperature: String(20 + (i % 10)) }] }] },
                ],
              },
            ],
          },
        ],
      },
    };
  };
  const st = (name, town, lat, lon, temp, weather, cty = county) => ({
    StationName: name,
    StationId: "S" + name,
    ObsTime: { DateTime: "2026-10-25T12:00:00+08:00" },
    GeoInfo: { CountyName: cty, TownName: town, Coordinates: [{ CoordinateName: "WGS84", StationLatitude: lat, StationLongitude: lon }] },
    WeatherElement: { Weather: weather, AirTemperature: temp },
  });
  // 偶數序的行政區有自己的測站；奇數序的沒有（走最近測站），另放離島、缺值、他縣測站
  const stations = [];
  districts.forEach((d, i) => {
    const [la, lo] = center(d);
    if (i % 2 === 0) stations.push(st("測站" + i, d, la + 0.004, lo + 0.003, 20 + (i % 9) + 0.5, texts[i % texts.length]));
    else stations.push(st("鄰站" + i, "旁處" + i, la + 0.02, lo - 0.015, 21 + (i % 7) + 0.2, texts[(i + 1) % texts.length]));
  });
  stations.push(st("離島甲", districts[0], 10.37, 114.35, 29, "晴"));
  stations.push(st("缺值站", districts[0], bs + 0.01, bw + 0.01, -99, "-99"));
  stations.push(st("他縣站", districts[0], bs + 0.01, bw + 0.01, 30, "晴", "他縣"));
  const observation = { success: "true", records: { Station: stations } };
  const calls = [];
  const inner = mockFetch([
    [(u) => FORECAST_ID && u.includes("/" + FORECAST_ID), (u) => ({ body: forecast(new URL(u).searchParams.get("LocationName")) })],
    [(u) => u.includes("/" + OBS_ID), () => ({ body: observation })],
  ]);
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push(`${init.method || "GET"} ${u.origin}${u.pathname}?${[...u.searchParams.entries()].map(([k, v]) => `${k}=${v}`).join("&")} auth=${init.headers?.Authorization ? "yes" : "no"}`);
    return inner(url, init);
  };
  return { fetchImpl, calls, observation };
}

// ── 單一樹的執行 ───────────────────────────────────────────

const normStr = (s) => (typeof s === "string" && TOKEN_RE.test(s) ? "<TOKEN>" : s);
function normJson(v) {
  if (Array.isArray(v)) return v.map(normJson);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normJson(x)]));
  return normStr(v);
}
function normHeaders(h) {
  const o = {};
  for (const [k, v] of h.entries()) {
    if (k === "date") continue;
    o[k] = v.replace(/=([A-Za-z0-9_-]{20,})/g, "=<TOKEN>");
  }
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function runTree(dir, shared) {
  const w = join(dir, "worker");
  const mod = await imp(join(w, "test", "app-helpers.mjs"));
  const helpers = await imp(join(w, "test", "helpers.mjs"));
  const { createHandler } = await imp(join(w, "src", "index.js"));
  const weather = await imp(join(w, "src", "weather.js"));
  const app = await mod.setupApp();
  const cookie = await app.loginAs("alice", "愛麗絲");
  app.env.CWA_API_KEY = FIXED_KEY;
  app.env.ALLOW_ORIGIN = shared.allowOrigin;
  const up = buildUpstream({ ...(await imp(join(w, "src", "city.js"))), ...weather }, helpers.mockFetch, app.now());
  const handle = createHandler({ fetchImpl: up.fetchImpl, now: app.now, pbkdf2Iterations: 1000, onSubmissionApproved: async () => {} });
  const results = [];
  for (const r of shared.matrix) {
    const headers = {};
    if (r.origin) headers.origin = r.origin;
    if (r.auth) headers.cookie = cookie;
    let body;
    if (r.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(r.body);
    }
    const res = await handle(new Request(`https://worker.test${r.path}`, { method: r.method, headers, body }), app.env);
    const text = await res.text();
    let parsed = text;
    if ((res.headers.get("content-type") || "").includes("json")) {
      try {
        parsed = normJson(JSON.parse(text));
      } catch {
        parsed = text;
      }
    }
    results.push({ status: res.status, headers: normHeaders(res.headers), body: parsed });
  }
  return { results, upstream: up.calls, observation: up.observation, weather, mod: await imp(join(w, "src", "api-user.js")) };
}

// ── 非時間欄位與鍵集合（--dump）──────────────────────────────

function keySet(v, prefix = "", out = new Set()) {
  if (Array.isArray(v)) {
    if (v.length) keySet(v[0], prefix + "[]", out);
    else out.add(prefix + "[]");
  } else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const p = prefix ? `${prefix}.${k}` : k;
      out.add(p);
      keySet(x, p, out);
    }
  }
  return out;
}
function stableValues(v, prefix = "", out = {}) {
  if (Array.isArray(v)) {
    if (v.length) stableValues(v[0], prefix + "[]", out);
  } else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (MEASURE_KEY_RE.test(k)) continue;
      stableValues(x, prefix ? `${prefix}.${k}` : k, out);
    }
  } else if (prefix) out[prefix] = v;
  return out;
}

// ── 主流程 ─────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv.slice(2));
  for (const [name, ref] of [["base", args.base], ["head", args.head]]) {
    const r = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (r.status !== 0) {
      console.error(`${name} 參考不存在：${ref}（目前目錄的 git 歷史中找不到；公開版匯出樹沒有歷史時屬預期）`);
      process.exit(2);
    }
  }
  const tmp = mkdtempSync(join(tmpdir(), "wparity-"));
  const keep = !!process.env.WORKER_PARITY_KEEP;
  try {
    const bDir = join(tmp, "b");
    const hDir = join(tmp, "h");
    extractTree(args.base, bDir);
    extractTree(args.head, hDir);
    const diffs = [];
    // 兩棵樹都換上 head 版的測試輔助檔
    for (const f of HELPER_FILES) {
      const src = join(hDir, "worker", "test", f);
      if (!existsSync(src)) throw new Error(`head 樹缺少 worker/test/${f}`);
      mkdirSync(join(bDir, "worker", "test"), { recursive: true });
      copyFileSync(src, join(bDir, "worker", "test", f));
    }
    for (const f of SAME_FILES) {
      const a = existsSync(join(bDir, f)) ? readFileSync(join(bDir, f)) : null;
      const b = existsSync(join(hDir, f)) ? readFileSync(join(hDir, f)) : null;
      if ((a && sha(a)) !== (b && sha(b))) diffs.push(`檔案內容不同：${f}`);
    }
    for (const sub of ["worker/migrations"]) {
      const list = (d) => (existsSync(join(d, sub)) ? readdirSync(join(d, sub)).filter((n) => statSync(join(d, sub, n)).isFile()).sort() : []);
      const lb = list(bDir);
      const lh = list(hDir);
      if (!isDeepStrictEqual(lb, lh)) diffs.push(`${sub} 檔案清單不同`);
      else for (const n of lh) if (sha(readFileSync(join(bDir, sub, n))) !== sha(readFileSync(join(hDir, sub, n)))) diffs.push(`${sub}/${n} 內容不同`);
    }
    // 允許來源取自設定檔的 vars
    const toml = readFileSync(join(hDir, "worker", "wrangler.toml"), "utf8");
    const am = toml.match(/^\s*ALLOW_ORIGIN\s*=\s*"([^"]*)"/m);
    if (!am) throw new Error("worker/wrangler.toml 找不到 ALLOW_ORIGIN");
    const allowOrigin = am[1];
    const origin = allowOrigin.split(",").map((s) => s.trim()).filter(Boolean)[0];
    const cityMod = await imp(join(hDir, "worker", "src", "city.js"));
    const districts = cityMod.CITY.admin.districts;
    const T = Date.parse("2026-10-25T04:00:00Z") - 1000;
    const matrix = buildMatrix({ districts, origin, T });
    const shared = { matrix, allowOrigin };

    const base = await runTree(bDir, shared);
    const head = await runTree(hDir, shared);

    const rows = [];
    matrix.forEach((r, i) => {
      const a = base.results[i];
      const b = head.results[i];
      const same = isDeepStrictEqual(a, b);
      const label = `#${r.id} ${r.method} ${r.path}${r.auth ? " (登入)" : ""}${r.origin === null ? " (無 Origin)" : ""}`;
      rows.push({ id: r.id, method: r.method, path: r.path, auth: !!r.auth, status_base: a.status, status_head: b.status, same });
      if (a.status !== b.status) diffs.push(`${label} 狀態碼 ${a.status} → ${b.status}`);
      if (!isDeepStrictEqual(a.headers, b.headers)) diffs.push(`${label} 標頭不同：${JSON.stringify(a.headers)} → ${JSON.stringify(b.headers)}`);
      if (!isDeepStrictEqual(a.body, b.body)) diffs.push(`${label} 本文不同：${JSON.stringify(a.body)} → ${JSON.stringify(b.body)}`);
    });
    if (!isDeepStrictEqual(base.upstream, head.upstream)) diffs.push("上游請求紀錄不同");

    // 匯出值
    const exportsCheck = {};
    const baseDistricts = base.weather.DISTRICTS;
    const headKeys = head.mod.STAMP_KEYS ?? head.weather.DISTRICTS;
    exportsCheck.stamp_keys_same_reference_as_districts = head.mod.STAMP_KEYS === undefined ? null : head.mod.STAMP_KEYS === head.weather.DISTRICTS;
    exportsCheck.stamp_keys_equal_base_districts = isDeepStrictEqual([...headKeys], [...baseDistricts]);
    exportsCheck.district_centers_equal = isDeepStrictEqual(base.weather.DISTRICT_CENTERS, head.weather.DISTRICT_CENTERS);
    let obsSame = 0;
    for (const d of baseDistricts) {
      const x = base.weather.parseObservation(base.observation, d);
      const y = head.weather.parseObservation(base.observation, d);
      if (isDeepStrictEqual(x, y)) obsSame++;
      else diffs.push(`parseObservation(${d}) 不同：${JSON.stringify(x)} → ${JSON.stringify(y)}`);
    }
    exportsCheck.parse_observation_same = obsSame;
    exportsCheck.parse_observation_total = baseDistricts.length;
    if (exportsCheck.stamp_keys_same_reference_as_districts === false) diffs.push("STAMP_KEYS 與 DISTRICTS 不是同一個參考");
    if (!exportsCheck.stamp_keys_equal_base_districts) diffs.push("head 的 STAMP_KEYS 與 base 的 DISTRICTS 內容不同");
    if (!exportsCheck.district_centers_equal) diffs.push("DISTRICT_CENTERS 內容不同");

    const report = {
      base: args.base,
      head: args.head,
      request_count: matrix.length,
      upstream_request_count: base.upstream.length,
      diff_count: diffs.length,
      exports: exportsCheck,
      requests: rows,
      diffs,
    };
    mkdirSync(dirname(resolve(args.out)), { recursive: true });
    writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n");

    if (args.dump) {
      const dump = { measure_key_pattern: MEASURE_KEY_RE.source, note: "未登入 GET 請求在 base 樹的輸出：狀態碼、鍵集合（陣列取第一個元素）、非時間與非量測欄位值", requests: {} };
      matrix.forEach((r, i) => {
        if (r.method !== "GET" || r.auth) return;
        const a = base.results[i];
        dump.requests[`${r.method} ${r.path}`] = { status: a.status, keys: [...keySet(a.body)].sort(), values: stableValues(a.body) };
      });
      mkdirSync(dirname(resolve(args.dump)), { recursive: true });
      writeFileSync(args.dump, JSON.stringify(dump, null, 2) + "\n");
      console.log(`dump 排除欄位（鍵名符合）：${MEASURE_KEY_RE.source}`);
    }

    console.log(`請求數 ${matrix.length}；上游請求 ${base.upstream.length}；匯出值 parseObservation ${obsSame}/${baseDistricts.length}；差異 ${diffs.length}`);
    if (diffs.length) {
      for (const d of diffs) console.log("差異：" + d);
      process.exitCode = 1;
    } else console.log("全部相同");
  } finally {
    if (!keep) rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    else console.log(`保留暫存目錄：${tmp}`);
  }
}

main().catch((e) => {
  console.error("工具內部錯誤：" + (e?.stack || e));
  process.exit(3);
});
