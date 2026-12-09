// 第三型（旅遊地圖換城市）本機流程（第 6 階段計畫 2.4 節）。
//   生成：由答案產生 cities/<id>/（city.config.json、site.config.json、data/legal/），目錄已有設定時 exit 1，--force 才覆寫設定檔（不碰 data/）。
//   第一段（--pipeline-only）：抓縣界 → 算 osm.bbox、bounds → 抓其餘 OSM → 算 origin、admin.districts → build_geo → propose_groups → build_scene → osm_candidates。
//   第三段（--resume；手冊 type3-city.md 的三段：第一段 = 本檔 --pipeline-only，第二段 = 人工景點研究檔，第三段 = 本檔 --resume）：check_research（--draft 帶 --draft）→ seed_from_research → build_scene（重建，更新景點數）→ place_poi → build_decor → build_vessel_routes（features.vessels 開啟時）→ build_walknet → build_items --city → build_city → 寫 expect.json。
//   缺研究檔時第三段不執行，exit 0，印出並（--status-out 時）寫入 research=false 與指引。
// 所有子行程（Python、Node）經注入的 runner 啟動；本檔不直接啟動任何行程，也不執行任何雲端指令。
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { FEATURE_KEYS, validateCity } from "../platform/build_city_js.mjs";
import { reservedConflict } from "./reserved.mjs";

const json = (o) => JSON.stringify(o, null, 2) + "\n";
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const posix = (p) => String(p).replace(/\\/g, "/");
const roundTo = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

export const RESEARCH_MISSING = (id) =>
  `尚無景點研究檔：請依 docs/CITY-PLAYBOOK.md 第二段產出 cities/${id}/data/poi/research/<檔>.json 並 commit，再重新執行；本次已產生地理資料與 OSM 候選景點（data/poi/candidates.json）`;

// ---------------------------------------------------------------- 座標推導（純函式）
// 縣界 bounds（Overpass 的 minlat、minlon、maxlat、maxlon）→ osm.bbox [S, W, N, E]：向外取整到 0.01
export function computeBbox(b) {
  const lo = (v) => Math.floor(roundTo(v * 100, 6)) / 100;
  const hi = (v) => Math.ceil(roundTo(v * 100, 6)) / 100;
  return [lo(b.minlat), lo(b.minlon), hi(b.maxlat), hi(b.maxlon)];
}
// osm.bbox 各邊外擴 0.05
export function computeBounds(bbox) {
  const [s, w, n, e] = bbox;
  return [roundTo(s - 0.05, 2), roundTo(w - 0.05, 2), roundTo(n + 0.05, 2), roundTo(e + 0.05, 2)];
}
// bounds 中心，小數 4 位：[緯度, 經度]
export function computeOrigin(b) {
  return [roundTo((b.minlat + b.maxlat) / 2, 4), roundTo((b.minlon + b.maxlon) / 2, 4)];
}
// 設定檔內以全 0 表示「尚未算出」
export const isUnsetBox = (v) => !Array.isArray(v) || v.length === 0 || v.every((x) => x === 0);

// 由 groups.json 推出 expect.json（accept_city 的預期）
export function deriveExpect(groups, itemsMin) {
  const gs = groups.groups ?? [];
  const membership = {};
  for (const g of gs) membership[g.name] = [...(g.members ?? [])];
  return {
    islands: gs.map((g) => g.name),
    districtsInclude: gs.flatMap((g) => g.members ?? []),
    membership,
    // 鄉（島）數與區（塊）數：accept_city 與 scene.json 比對。overviewIsles 不推導：全景落在鄉名牌或區名牌哪一層取決於場景尺寸（accept_expect.mjs 對未設者改查「有名牌可看」）
    islandCount: gs.length,
    districtCount: gs.reduce((n, g) => n + (g.members ?? []).length, 0),
    itemsMin,
    errors: 0,
    badResponses: 0,
  };
}

// 英文路名檔：新城市沒有人工整理的英文路名時，前端仍會讀 data/geo/road-en.json，缺檔會造成瀏覽器 404 與主控台錯誤。
// 只在不存在時寫出空檔（格式同 cities/matsu/data/geo/road-en.json），已存在不動
export const EMPTY_ROAD_EN = { version: 1, system: "OSM name:en", names: {} };
export function ensureRoadEn(cityDir) {
  const cfgPath = join(cityDir, "city.config.json");
  const dataDir = existsSync(cfgPath) ? readJson(cfgPath).data_dir ?? "data" : "data";
  const geo = join(cityDir, dataDir, "geo");
  const f = join(geo, "road-en.json");
  if (existsSync(f)) return { errors: [] };
  mkdirSync(geo, { recursive: true });
  writeFileSync(f, JSON.stringify(EMPTY_ROAD_EN) + "\n", "utf8");
  return { errors: [] };
}

// ---------------------------------------------------------------- 設定檔產生
const shortName = (zh, en) => ({ zh: zh.replace(/[市縣]$/, ""), en: en.replace(/\s+(City|County)$/, "") });

export function buildCityConfig(a) {
  const c = a.city;
  const archi = c.mode === "archipelago";
  const layout = archi ? { mode: "archipelago", anchor: c.anchor, sea_gap: 4.0, min_ratio: 0.15, min_piece_km2: 0.3, piece_en: {} } : { mode: "merge" };
  const osm = {
    area: c.osm_area,
    city_level: c.city_level,
    district_level: c.district_level,
    bbox: [0, 0, 0, 0],
    queries: archi ? ["county", "coastline", "water", "roads_main", "districts", "islands"] : ["county", "coastline", "water", "roads_main", "districts"],
  };
  if (archi) osm.road_classes = "^(primary|secondary|tertiary|unclassified)$";
  const features = {};
  for (const k of FEATURE_KEYS) features[k] = false;
  return {
    version: 1,
    id: a.site.id,
    name: a.site.name.zh.trim(),
    name_en: a.site.name.en.trim(),
    data_dir: "data",
    osm,
    origin: [0, 0],
    timezone: "Asia/Taipei",
    address_prefix: c.address_prefix,
    bounds: [0, 0, 0, 0],
    admin: { district_suffix: "", district_suffix_en: "", districts: [] },
    layout,
    features,
  };
}

export function buildSiteConfig(a) {
  const s = a.site;
  const zh = s.name.zh.trim();
  const en = s.name.en.trim();
  const sh = shortName(zh, en);
  return {
    version: 1,
    id: s.id,
    url: s.url ?? "",
    api: s.api ?? "",
    endpoints: {},
    name: { zh, zhShort: zh, en, enHeading: en, enCert: en, sub: en.toUpperCase() },
    city: { zh: sh.zh, en: sh.en },
    brand: { color: s.color ?? "#4fb3d9", logo: "/img/logo.png", ogImage: "/og-image.png" },
    card: { center: { lat: 0, lng: 0 } },
    footer: [{ zh: "地圖資料 © OpenStreetMap 貢獻者", en: "Map data © OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright", external: true }],
    modules: ["real-terrain", "travel"],
  };
}

// 寫出城市包。回傳 { errors, writes }
export function generate(a, { root, force = false }) {
  const dir = join(root, "cities", a.site.id);
  const cfgPath = join(dir, "city.config.json");
  if (existsSync(cfgPath) && !force) return { errors: [`城市包已存在：cities/${a.site.id}/city.config.json（保護手工調整；要覆寫設定檔請加 --force，data/ 不受影響）`], writes: [] };
  const writes = [];
  mkdirSync(dir, { recursive: true });
  writeFileSync(cfgPath, json(buildCityConfig(a)), "utf8");
  writes.push(`cities/${a.site.id}/city.config.json`);
  writeFileSync(join(dir, "site.config.json"), json(buildSiteConfig(a)), "utf8");
  writes.push(`cities/${a.site.id}/site.config.json`);
  const legalDst = join(dir, "data", "legal");
  if (!existsSync(legalDst)) {
    const legalSrc = join(root, "templates", "city-kit", "legal");
    mkdirSync(legalDst, { recursive: true });
    cpSync(legalSrc, legalDst, { recursive: true });
    for (const f of readdirSync(legalSrc)) writes.push(`cities/${a.site.id}/data/legal/${f}`);
  }
  return { errors: [], writes };
}

// ---------------------------------------------------------------- 設定回填（第一段中途）
function relBounds(file, match) {
  if (!existsSync(file)) return { error: `找不到 OSM 快取：${file}` };
  const els = readJson(file).elements ?? [];
  const e = els.find((x) => x.type === "relation" && x.bounds && match(x));
  return e ? { bounds: e.bounds, element: e } : { error: `OSM 快取內找不到符合的行政區（${file}）` };
}

function rawFile(cityDir, cfg, name) {
  return join(cityDir, cfg.data_dir ?? "data", "raw", "osm", `${name}.json`);
}

// 縣界取得後：寫 osm.bbox、bounds（只在未設時）
export function fillBbox(cityDir) {
  const p = join(cityDir, "city.config.json");
  const cfg = readJson(p);
  let changed = false;
  if (isUnsetBox(cfg.osm?.bbox)) {
    const r = relBounds(rawFile(cityDir, cfg, "county"), () => true);
    if (r.error) return { errors: [r.error] };
    cfg.osm.bbox = computeBbox(r.bounds);
    changed = true;
  }
  if (isUnsetBox(cfg.bounds)) {
    cfg.bounds = computeBounds(cfg.osm.bbox);
    changed = true;
  }
  if (changed) writeFileSync(p, json(cfg), "utf8");
  return { errors: [] };
}

// 其餘 OSM 查詢完成後：寫 admin.districts、district_suffix、origin（只在未設時），並把 site.config.json 的 card.center 對到 origin
export function fillRest(cityDir) {
  const p = join(cityDir, "city.config.json");
  const cfg = readJson(p);
  let changed = false;
  const dFile = rawFile(cityDir, cfg, "districts");
  if (!Array.isArray(cfg.admin?.districts) || cfg.admin.districts.length === 0) {
    if (!existsSync(dFile)) return { errors: [`找不到 OSM 快取：${dFile}`] };
    const names = [];
    for (const e of readJson(dFile).elements ?? []) if (e.type === "relation" && e.tags?.name && !names.includes(e.tags.name)) names.push(e.tags.name);
    if (!names.length) return { errors: [`OSM 快取內沒有任何行政區（${dFile}），請檢查 osm.area、city_level、district_level`] };
    cfg.admin.districts = names;
    const last = names.map((n) => n[n.length - 1]);
    if (cfg.admin.district_suffix === "" && last.every((c) => c === last[0]) && "區鄉鎮市".includes(last[0])) cfg.admin.district_suffix = last[0];
    changed = true;
  }
  if (isUnsetBox(cfg.origin)) {
    let r;
    if (cfg.layout?.mode === "archipelago") {
      r = relBounds(dFile, (x) => x.tags?.name === cfg.layout.anchor);
      if (r.error) return { errors: [`找不到錨點鄉「${cfg.layout.anchor}」的行政區邊界：${r.error}`] };
    } else {
      r = relBounds(rawFile(cityDir, cfg, "county"), () => true);
      if (r.error) return { errors: [r.error] };
    }
    cfg.origin = computeOrigin(r.bounds);
    changed = true;
  }
  if (changed) writeFileSync(p, json(cfg), "utf8");
  const sp = join(cityDir, "site.config.json");
  if (existsSync(sp)) {
    const site = readJson(sp);
    const ctr = site.card?.center;
    if (ctr && ctr.lat === 0 && ctr.lng === 0) {
      site.card.center = { lat: cfg.origin[0], lng: cfg.origin[1] };
      writeFileSync(sp, json(site), "utf8");
    }
  }
  return { errors: [] };
}

// ---------------------------------------------------------------- 步驟組裝與執行
// 失敗時印的重跑指令：直接印 setup 的形式，Python 由環境變數 PYTHON 決定（手冊步驟 0），不寫死 python
function rerunHint(cityRel, mode) {
  return `npm run setup -- --type city --city ${cityRel} ${mode}（Python 以環境變數 PYTHON 指定：Git Bash \`export PYTHON=<路徑>\`，PowerShell \`$env:PYTHON = "<路徑>"\`；或加 --python <路徑>）`;
}

function researchFiles(dataDir) {
  const d = join(dataDir, "poi", "research");
  if (!existsSync(d)) return [];
  return readdirSync(d).filter((f) => f.endsWith(".json") && statSync(join(d, f)).isFile()).sort();
}

function makeCtx({ root, runner, values, cityRel, rerun }) {
  const python = values["--python"] || process.env.PYTHON || "python";
  const env = { ...process.env, CITY_DIR: cityRel, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const py = (name, script, ...args) => ({ name, argv: [python, join(root, ...script.split("/")), ...args], env, show: rerun ?? `CITY_DIR=${cityRel} PYTHONUTF8=1 python ${script}${args.length ? " " + args.join(" ") : ""}` });
  const nodeStep = (name, script, ...args) => ({ name, argv: ["node", join(root, ...script.split("/")), ...args], env: process.env, show: rerun ?? `node ${script} ${args.join(" ")}`.trim() });
  return { py, nodeStep, runner, root };
}

// 依序執行；items 為 { step } 或 { hook(): { errors } }。第一個失敗即停止，回傳 { ok, message }
function execute(items, ctx, write, err) {
  for (const it of items) {
    if (it.hook) {
      const r = it.hook();
      if (r.errors.length) {
        err(r.errors.join("\n") + "\n");
        return false;
      }
      continue;
    }
    const s = it.step;
    if (it.when && !it.when()) {
      write(`略過 ${s.name}\n`);
      continue;
    }
    write(`執行 ${s.name}\n`);
    const r = ctx.runner.run(s.argv, { env: s.env, cwd: ctx.root, ...(s.liveStderr ? { liveStderr: true } : {}) });
    if (r.stdout) write(r.stdout.endsWith("\n") ? r.stdout : r.stdout + "\n");
    if (r.status !== 0) {
      if (r.stderr) err(r.stderr.endsWith("\n") ? r.stderr : r.stderr + "\n");
      err(`步驟「${s.name}」失敗（結束碼 ${r.status}）。排除原因後可重跑：${s.show}\n`);
      return false;
    }
  }
  return true;
}

export function stageOneItems(ctx, cityDir, cityRel) {
  const { py } = ctx;
  const cfg = () => readJson(join(cityDir, "city.config.json"));
  return [
    { step: { ...py("fetch_osm（縣界）", "tools/geo/fetch_osm.py", "--only", "county"), liveStderr: true } },
    { hook: () => fillBbox(cityDir) },
    { step: { ...py("fetch_osm（其餘查詢）", "tools/geo/fetch_osm.py"), liveStderr: true } },
    { hook: () => fillRest(cityDir) },
    { step: py("build_geo", "tools/geo/build_geo.py") },
    { step: py("propose_groups", "tools/geo/propose_groups.py"), when: () => !existsSync(join(cityDir, cfg().data_dir ?? "data", "geo", "groups.json")) },
    { step: py("build_scene", "tools/geo/build_scene.py") },
    { hook: () => ensureRoadEn(cityDir) },
    { step: py("osm_candidates", "tools/poi/osm_candidates.py") },
  ];
}

function writeStatus(file, lines) {
  if (!file) return;
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(resolve(file), lines.join("\n") + "\n", "utf8");
}

export function runStageOne({ root, runner, values, flags, cityRel, write, err }) {
  const cityDir = resolve(root, cityRel);
  const cfg = readJson(join(cityDir, "city.config.json"));
  const ctx = makeCtx({ root, runner, values, cityRel, rerun: rerunHint(cityRel, "--pipeline-only") });
  if (!execute(stageOneItems(ctx, cityDir, cityRel), ctx, write, err)) return 1;
  const dataDir = resolve(cityDir, cfg.data_dir ?? "data");
  const has = researchFiles(dataDir).length > 0;
  writeStatus(values["--status-out"], [`research=${has}`, ...(has ? [] : [`message=${RESEARCH_MISSING(cfg.id)}`])]);
  write("第一段完成：地理資料、場景與 OSM 候選景點已產生。\n");
  if (has) write(`已有研究檔，下一步：npm run setup -- --type city --city ${cityRel} --resume${flags.has("--draft") ? " --draft" : ""}\n`);
  else write(RESEARCH_MISSING(cfg.id) + "\n");
  return 0;
}

export function runStageTwo({ root, runner, values, flags, cityRel, write, err }) {
  const cityDir = resolve(root, cityRel);
  const cfg = readJson(join(cityDir, "city.config.json"));
  const dataDir = resolve(cityDir, cfg.data_dir ?? "data");
  const files = researchFiles(dataDir);
  if (files.length === 0) {
    const msg = RESEARCH_MISSING(cfg.id);
    writeStatus(values["--status-out"], ["research=false", `message=${msg}`]);
    write(msg + "\n");
    return 0;
  }
  if (files.length > 1) {
    err(`研究檔有 ${files.length} 個（${files.join("、")}）：seed_from_research 一次只吃一個研究檔，請先合併成一個檔再重跑\n`);
    return 1;
  }
  const rel = posix(relative(root, join(dataDir, "poi", "research", files[0])));
  const draft = flags.has("--draft");
  const ctx = makeCtx({ root, runner, values, cityRel, rerun: rerunHint(cityRel, "--resume" + (draft ? " --draft" : "")) });
  const { py, nodeStep } = ctx;
  const outRel = `dist-city/${cfg.id}`;
  const items = [
    { step: py("check_research", "tools/poi/check_research.py", ...(draft ? ["--draft"] : []), rel) },
    { step: py("seed_from_research", "tools/poi/seed_from_research.py", rel) },
    // build_scene 讀 seed.json 算各島、各區的景點數（islands[].poi、districts[].poi）；第一段沒有 seed.json，故種子寫好後要重建一次
    { step: py("build_scene（依種子更新景點數）", "tools/geo/build_scene.py") },
    { step: py("place_poi", "tools/poi/place_poi.py") },
    { step: py("build_decor", "tools/geo/build_decor.py") },
    // 船隻航線（vessel_routes、vessel_boats 寫進 decor.json）：vessels 關閉時略過，沿用內建航線的城市 decor.json 不得出現這兩鍵
    ...(cfg.features?.vessels ? [{ step: py("build_vessel_routes", "tools/geo/build_vessel_routes.py") }] : []),
    { step: py("build_walknet", "tools/geo/build_walknet.py") },
    { hook: () => ensureRoadEn(cityDir) },
    { step: nodeStep("build_items", "tools/platform/build_items.mjs", "--city", cityRel) },
    { step: nodeStep("build_city", "tools/platform/build_city.mjs", "--city", cityRel, "--out", outRel) },
  ];
  if (!execute(items, ctx, write, err)) return 1;
  // expect.json：已存在時保留（保護站長的手工調整），--force 才覆寫
  const expectPath = join(cityDir, "expect.json");
  if (existsSync(expectPath) && !flags.has("--force")) write(`expect.json 已存在，保留：${cityRel}/expect.json（要重新推導請加 --force）\n`);
  else {
    const seedCount = readJson(join(dataDir, "poi", "seed.json")).length;
    const groups = readJson(join(dataDir, "geo", "groups.json"));
    writeFileSync(expectPath, json(deriveExpect(groups, seedCount)), "utf8");
    write(`已寫入 ${cityRel}/expect.json\n`);
  }
  writeStatus(values["--status-out"], ["research=true"]);
  write("第三段完成。本機預覽與驗收：\n");
  write(`  ROOT=${outRel} PORT=<埠> node tools/dev-server.mjs\n`);
  write(`  node tools/platform/accept_city.mjs --url http://127.0.0.1:<埠>/web/ --expect ${cityRel}/expect.json --shots shots/${cfg.id}\n`);
  return 0;
}

// 乾跑清單（setup --dry-run）：回傳 { writes, commands, cloud }，格式同其他型別
export function plan(a, { root, python = "python" }) {
  const id = a.site.id;
  const cityRel = `cities/${id}`;
  const ctx = makeCtx({ root, runner: null, values: { "--python": python }, cityRel });
  const writes = [`${cityRel}/city.config.json`, `${cityRel}/site.config.json`, ...["privacy", "terms"].flatMap((k) => ["zh", "en"].map((l) => `${cityRel}/data/legal/${k}.${l}.md`)), `${cityRel}/data/raw/osm/*.json（OSM 快取）`, `${cityRel}/data/geo/*`, `${cityRel}/data/poi/candidates.json`];
  const commands = stageOneItems(ctx, resolve(root, cityRel), cityRel).filter((i) => i.step).map((i) => i.step.argv);
  return { writes, commands, cloud: [`node tools/setup/cloud.mjs plan --city ${cityRel}`] };
}

// 由答案檔（或互動答案）建立城市包並跑第一段
export function fromAnswers(a, { root, runner, values, flags, write, err }) {
  const g = generate(a, { root, force: flags.has("--force") });
  if (g.errors.length) {
    err(g.errors.join("\n") + "\n");
    return 1;
  }
  write("已建立城市包：\n" + g.writes.map((w) => `  ${w}`).join("\n") + "\n");
  return runStageOne({ root, runner, values, flags, cityRel: `cities/${a.site.id}`, write, err });
}

// --type city / --pipeline-only / --resume 入口
export function main({ flags, values, root, runner, write, err, reserved = [] }) {
  const cityArg = values["--city"];
  const pipeline = flags.has("--pipeline-only");
  const resume = flags.has("--resume");
  if (!cityArg || pipeline === resume) {
    err("第三型用法：npm run setup -- --type city --city cities/<id> --pipeline-only|--resume [--draft] [--status-out <檔>] [--python <路徑>]（兩者擇一）\n");
    return 2;
  }
  const cityRel = posix(cityArg).replace(/\/+$/, "");
  const cityDir = resolve(root, cityRel);
  const cfgPath = join(cityDir, "city.config.json");
  if (!existsSync(cfgPath)) {
    err(`找不到 ${cityRel}/city.config.json：請先以答案檔建立城市包（npm run setup -- --answers <答案.json>）\n`);
    return 1;
  }
  const cfg = readJson(cfgPath);
  const conflict = reservedConflict(cfg.id, reserved);
  if (conflict) {
    err(conflict + "\n");
    return 1;
  }
  // 第一段尚未回填 admin.districts 時以占位名通過必填檢查，其餘欄位照實檢查
  try {
    validateCity({ ...cfg, admin: { ...cfg.admin, districts: cfg.admin?.districts?.length ? cfg.admin.districts : ["（待由 OSM 回填）"] } });
  } catch (e) {
    err(`${e.message}\n`);
    return 1;
  }
  const args = { root, runner, values, flags, cityRel, write, err };
  return pipeline ? runStageOne(args) : runStageTwo(args);
}
