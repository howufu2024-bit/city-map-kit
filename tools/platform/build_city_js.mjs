// 由 cities/<id>/city.config.json 產生 web/js/city.js（瀏覽器）與 worker/src/city.js（Worker）。
// 用法：node tools/platform/build_city_js.mjs [--city cities/<id>] [--site site.config.json]   寫出兩個產生檔
//       node tools/platform/build_city_js.mjs --check                                               內容不一致即 exit 1
//       node tools/platform/build_city_js.mjs --city <dir> --site <檔> --web-out <檔> --worker-out <檔>  寫到指定位置（build_city.mjs 用）
// 格式比照 build_site.mjs：2 格縮排、鍵依設定檔原順序、不寫時間戳記。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FEATURE_KEYS = ["transit", "weather", "theme_roads", "vessels", "landmarks", "quiz", "itineraries", "stamp_routes", "routes", "stamps"];
const WEB_DROP = ["data_dir", "osm", "placement", "ferries", "post_publish", "meta_notes", "research", "seo", "decor"];

const fail = (field, why) => { throw new Error(`city.config：${field}：${why}`); };
const isStr = (v) => typeof v === "string" && v.length > 0;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isBox = (v) => Array.isArray(v) && v.length === 4 && v.every(isNum);

// 必填檢查。缺少或型別錯誤丟出 Error（訊息「city.config：<欄位>：<原因>」）
export function validateCity(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) fail("(根)", "必須是物件");
  if (cfg.version !== 1) fail("version", "必須是 1");
  for (const k of ["id", "name", "name_en", "data_dir", "timezone", "address_prefix"]) if (!isStr(cfg[k])) fail(k, "必須是非空字串");
  const osm = cfg.osm;
  if (!osm || typeof osm !== "object") fail("osm", "缺少");
  if (!isStr(osm.area)) fail("osm.area", "必須是非空字串");
  for (const k of ["city_level", "district_level"]) if (!Number.isInteger(osm[k])) fail(`osm.${k}`, "必須是整數");
  if (!isBox(osm.bbox)) fail("osm.bbox", "必須是 4 個數字 [S, W, N, E]");
  if (!Array.isArray(cfg.origin) || cfg.origin.length !== 2 || !cfg.origin.every(isNum)) fail("origin", "必須是 [緯度, 經度]");
  if (!isBox(cfg.bounds)) fail("bounds", "必須是 4 個數字 [S, W, N, E]");
  const ad = cfg.admin;
  if (!ad || typeof ad !== "object") fail("admin", "缺少");
  if (typeof ad.district_suffix !== "string") fail("admin.district_suffix", "必須是字串");
  if (typeof ad.district_suffix_en !== "string") fail("admin.district_suffix_en", "必須是字串");
  if (!Array.isArray(ad.districts) || !ad.districts.length || !ad.districts.every(isStr)) fail("admin.districts", "必須是非空字串陣列");
  const ly = cfg.layout;
  if (!ly || typeof ly !== "object") fail("layout", "缺少");
  if (ly.mode !== "handmade" && ly.mode !== "archipelago" && ly.mode !== "merge") fail("layout.mode", "必須是 handmade、archipelago 或 merge");
  if (ly.mode === "archipelago") {
    if (!isStr(ly.anchor)) fail("layout.anchor", "archipelago 必填（非空字串）");
    for (const k of ["sea_gap", "min_ratio", "min_piece_km2"]) if (!isNum(ly[k])) fail(`layout.${k}`, "archipelago 必填（數字）");
  }
  // labels（選填）：名牌行為開關。poi_offsets（布林）為 true 時，景點名牌被擋住會改試正上方、正下方（見 web/js/engine/labels.js）
  if (cfg.labels !== undefined) {
    if (!cfg.labels || typeof cfg.labels !== "object" || Array.isArray(cfg.labels)) fail("labels", "必須是物件");
    for (const k of Object.keys(cfg.labels)) if (k !== "poi_offsets") fail(`labels.${k}`, "不認得的鍵（只有 poi_offsets）");
    if (cfg.labels.poi_offsets !== undefined && typeof cfg.labels.poi_offsets !== "boolean") fail("labels.poi_offsets", "必須是 true 或 false");
  }
  const ft = cfg.features;
  if (!ft || typeof ft !== "object") fail("features", "缺少");
  for (const k of FEATURE_KEYS) if (typeof ft[k] !== "boolean") fail(`features.${k}`, "必須是 true 或 false");
  if (ft.transit) {
    const t = cfg.transit;
    if (!t || typeof t !== "object") fail("transit", "features.transit 為 true 時必填");
    if (!Array.isArray(t.systems) || !t.systems.length || !t.systems.every((s) => s && isStr(s.id))) fail("transit.systems", "必須是含 id 的物件陣列");
    if (!Array.isArray(t.station_networks)) fail("transit.station_networks", "必須是陣列");
    if (!isStr(t.liveposition_system)) fail("transit.liveposition_system", "必須是非空字串");
  }
  if (ft.weather) {
    const w = cfg.weather;
    if (!w || typeof w !== "object") fail("weather", "features.weather 為 true 時必填");
    for (const k of ["cwa_dataset", "county", "default_district"]) if (!isStr(w[k])) fail(`weather.${k}`, "必須是非空字串");
    if (!isBox(w.mainland_bbox)) fail("weather.mainland_bbox", "必須是 4 個數字");
  }
  if (ft.theme_roads) {
    const p = cfg.theme_roads && cfg.theme_roads.prefixes;
    if (!Array.isArray(p) || !p.length || !p.every(isStr)) fail("theme_roads.prefixes", "features.theme_roads 為 true 時必填（非空字串陣列）");
  }
  if (ft.vessels) {
    const v = cfg.vessels;
    if (!v || typeof v !== "object") fail("vessels", "features.vessels 為 true 時必填");
    const hasMany = Array.isArray(v.airports) && v.airports.length > 0;
    if (v.airports !== undefined && !hasMany) fail("vessels.airports", "設定時必須是非空陣列");
    if (!hasMany && (!v.airport || typeof v.airport !== "object")) fail("vessels.airport", "必填（或改設 vessels.airports 非空陣列）");
    const chkAirport = (a, at) => {
      if (!a || typeof a !== "object") fail(at, "必須是物件");
      if (!isStr(a.district)) fail(`${at}.district`, "必須是非空字串");
      for (const k of ["lat", "lng", "runwayLen", "runwayWidth", "taxiOffset", "keepoutPad"]) if (!isNum(a[k])) fail(`${at}.${k}`, "必須是數字");
      if (a.heading_deg !== undefined && !isNum(a.heading_deg)) fail(`${at}.heading_deg`, "必須是數字");
      if (a.planes !== undefined && !(Number.isInteger(a.planes) && a.planes >= 0)) fail(`${at}.planes`, "必須是非負整數");
    };
    if (hasMany) v.airports.forEach((a, i) => chkAirport(a, `vessels.airports[${i}]`));
    else chkAirport(v.airport, "vessels.airport");
  }
}

// 章面圖示代號（web/js/stamp-art.js 的 const I 內的鍵）：stamps.icons 的值必須是其中之一
export function stampIconCodes() {
  const src = readFileSync(join(ROOT, "web", "js", "stamp-art.js"), "utf8");
  const body = src.slice(src.indexOf("const I = {"), src.indexOf("\n};", src.indexOf("const I = {")));
  return [...body.matchAll(/^  (\w+): `/gm)].map((m) => m[1]);
}

// stamps 區段（選填）檢查：districts 為 order.districts 的非空子集且不重複；unit 為 {zh, en} 非空字串；icons 的鍵屬於集章單位、值為既有圖示代號。
// 須在 resolveCity 之後呼叫（order.districts 可能由 groups.json 推得）
export function validateStamps(resolved) {
  const st = resolved.stamps;
  if (st === undefined) return;
  if (!st || typeof st !== "object" || Array.isArray(st)) fail("stamps", "必須是物件");
  const all = resolved.order.districts;
  let units = all;
  if (st.districts !== undefined) {
    if (!Array.isArray(st.districts) || !st.districts.length || !st.districts.every(isStr)) fail("stamps.districts", "必須是非空字串陣列");
    if (new Set(st.districts).size !== st.districts.length) fail("stamps.districts", "不得有重複");
    const bad = st.districts.filter((d) => !all.includes(d));
    if (bad.length) fail("stamps.districts", `必須是 order.districts 的子集，不在其中：${bad.join("、")}`);
    units = st.districts;
  }
  if (st.unit !== undefined) {
    if (!st.unit || typeof st.unit !== "object" || Array.isArray(st.unit)) fail("stamps.unit", "必須是物件 {zh, en}");
    for (const k of ["zh", "en"]) if (!isStr(st.unit[k])) fail(`stamps.unit.${k}`, "必須是非空字串");
  }
  if (st.icons !== undefined) {
    if (!st.icons || typeof st.icons !== "object" || Array.isArray(st.icons)) fail("stamps.icons", "必須是物件");
    const codes = stampIconCodes();
    for (const [k, v] of Object.entries(st.icons)) {
      if (!units.includes(k)) fail(`stamps.icons.${k}`, "鍵必須是集章單位（stamps.districts，未設時為 order.districts）之一");
      if (!codes.includes(v)) fail(`stamps.icons.${k}`, `圖示代號 ${JSON.stringify(v)} 不存在於 stamp-art.js`);
    }
  }
}

// order、names_en 未設時，由 <data_dir>/geo/groups.json 推得
function deriveFromGroups(cfg, cityDir) {
  const gp = join(cityDir, cfg.data_dir, "geo", "groups.json");
  if (!existsSync(gp)) fail("order", `未設定且找不到 ${gp}，無法推導`);
  const g = JSON.parse(readFileSync(gp, "utf8"));
  const groups = g.groups || [];
  const islands = groups.map((x) => x.name);
  const districts = groups.flatMap((x) => x.members || []);
  const en = {};
  if (Array.isArray(g.pieces)) {
    for (const p of g.pieces) if (p.en) en[p.name] = p.en;
  } else {
    for (const x of groups) if (x.en && (x.members || []).length === 1) en[x.members[0]] = x.en;
  }
  return { islands, districts, en };
}

// 補齊 order、names_en（已設定的欄位優先，未設定的由 groups.json 推得）。回傳新物件；未設定時接在原物件末尾
export function resolveCity(cfg, cityDir) {
  const out = JSON.parse(JSON.stringify(cfg));
  const need = !out.order || !out.order.islands || !out.order.districts || !out.names_en || !out.names_en.districts;
  const d = need ? deriveFromGroups(out, cityDir) : null;
  out.order = { islands: out.order?.islands ?? d?.islands, districts: out.order?.districts ?? d?.districts };
  out.names_en = { districts: out.names_en?.districts ?? d?.en ?? {}, islands_short: out.names_en?.islands_short ?? {} };
  return out;
}

export function renderCityJs(cfg, cityDir) {
  validateCity(cfg);
  const r = resolveCity(cfg, cityDir);
  validateStamps(r);
  const web = {};
  for (const k of Object.keys(r)) if (!WEB_DROP.includes(k)) web[k] = r[k];
  return `// 由 cities/${cfg.id}/city.config.json 產生，勿手改。重新產生：node tools/platform/build_city_js.mjs\nexport const CITY = ${JSON.stringify(web, null, 2)};\n`;
}

export function renderWorkerCityJs(cfg, siteCfg, cityDir) {
  validateCity(cfg);
  const r = resolveCity(cfg, cityDir);
  validateStamps(r);
  const c = { id: r.id, address_prefix: r.address_prefix, bounds: r.bounds, admin: r.admin };
  // 集章單位集合（stamps.districts，否則 order.districts）與 admin.districts 集合不同時才寫入 stamp_districts（不看 features.stamps）；
  // 兩集合相同（例如 38 區城市）不加鍵，Worker 讀 CITY.stamp_districts ?? DISTRICTS
  const stampUnits = r.stamps?.districts ?? r.order.districts;
  const sortedJson = (a) => JSON.stringify([...a].sort());
  if (sortedJson(stampUnits) !== sortedJson(r.admin.districts)) c.stamp_districts = [...stampUnits];
  c.features = r.features; // 第 6 階段步驟 9：setup 狀態端點讀功能旗標
  if (r.features.weather) { const { station_en, ...w } = r.weather; void station_en; c.weather = w; }
  if (r.features.transit) {
    const loop_lines = {};
    for (const s of r.transit.systems) if (s.ref_prefix) loop_lines[s.id] = s.lines[0];
    c.transit = { systems: r.transit.systems.map((s) => s.id), liveposition_system: r.transit.liveposition_system, loop_lines };
  }
  const site = { url: siteCfg.url };
  if (siteCfg.visit) site.visit = siteCfg.visit;
  if (siteCfg.name) site.name = siteCfg.name; // 步驟 9：setup 狀態端點的站名確認
  if (siteCfg.modules) site.modules = siteCfg.modules; // 步驟 9：模組啟用條件（visit 等）
  return `// 由 cities/${cfg.id}/city.config.json 與 site.config.json 產生，勿手改。重新產生：node tools/platform/build_city_js.mjs\nexport const CITY = ${JSON.stringify(c, null, 2)};\nexport const SITE = ${JSON.stringify(site, null, 2)};\n`;
}

export function buildCityJs({ cityDir, sitePath }) {
  const cfg = JSON.parse(readFileSync(join(cityDir, "city.config.json"), "utf8"));
  const siteCfg = JSON.parse(readFileSync(sitePath, "utf8"));
  return { web: renderCityJs(cfg, cityDir), worker: renderWorkerCityJs(cfg, siteCfg, cityDir) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argOf = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
  const sitePath = resolve(ROOT, argOf("--site") || "site.config.json");
  // 未指定城市時：環境變數 CITY_DIR，再退回 site.config.json 的 id 對應的 cities/<id>（與 tools/geo/city.py 相同）
  const siteId = JSON.parse(readFileSync(sitePath, "utf8")).id;
  const cityDir = resolve(ROOT, argOf("--city") || process.env.CITY_DIR || `cities/${siteId}`);
  const webOut = resolve(ROOT, argOf("--web-out") || "web/js/city.js");
  const workerOut = resolve(ROOT, argOf("--worker-out") || "worker/src/city.js");
  let built;
  try { built = buildCityJs({ cityDir, sitePath }); } catch (e) { console.error(e.message); process.exit(1); }
  if (process.argv.includes("--check")) {
    let bad = 0;
    for (const [p, text] of [[webOut, built.web], [workerOut, built.worker]]) {
      const cur = existsSync(p) ? readFileSync(p, "utf8").replace(/\r\n/g, "\n") : null; // 工作目錄可能被 git 換成 CRLF
      if (cur !== text) { console.error(`${p} 與設定不一致，請執行 node tools/platform/build_city_js.mjs`); bad = 1; }
    }
    if (bad) process.exit(1);
    console.log("city.js 一致");
  } else {
    writeFileSync(webOut, built.web);
    writeFileSync(workerOut, built.worker);
    console.log(`已寫出 ${webOut}\n已寫出 ${workerOut}`);
  }
}
