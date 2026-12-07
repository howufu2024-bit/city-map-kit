// 資料流程重建與比對工具（第 5 階段計畫 3.3 節）：以同一組輸入重建 Python 與 Node 產物，遮蔽時間戳記後逐位元組比對。
// 用法：
//   node tools/platform/regen.mjs --src <來源目錄> --raw <data/raw 來源> --out <輸出目錄> [--python <路徑>] [--profile <基準|city>] [--city <城市目錄>] [--with-publish] [--steps <JSON 或 JSON 檔>]
//   node tools/platform/regen.mjs --diff <manifest A> <manifest B> [--only-geo]
//   node tools/platform/regen.mjs --snapshot <worktree> [--ref <commit>] [--out <輸出目錄>]
//   node tools/platform/regen.mjs --mask-dates <目錄>...
// 輸出：<out>/tree（重建用的樹）、<out>/norm（遮蔽後的產物）、<out>/manifest.json、<out>/logs。
// 本檔不含任何城市字面值：基準城市的 profile 名稱取自根目錄 site.config.json 的 id，資料包目錄由掃描目錄取得（掃描工具的範圍含 tools/）。
import { createHash } from "node:crypto";
import { cpSync, existsSync, realpathSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { getLocalPath, setupHint } from "./local_paths.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE_PROFILE = JSON.parse(readFileSync(join(HERE, "..", "..", "site.config.json"), "utf8")).id;
const DEFAULT_PY = getLocalPath("PYTHON"); // 環境變數 PYTHON 或被忽略的 .local-paths.json；缺值且未給 --python 時 exit 2
const SAMPLE = join(HERE, "fixtures", "publish-sample.json");
const toPosix = (p) => p.split(sep).join("/");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------- 遮蔽
const GEN_RE = /"(generated_at|osm_generated_at)"\s*:\s*"[^"]*"/g;
const ACCESSED_RE = /"(accessed|verified_at)"\s*:\s*"\d{4}-\d{2}-\d{2}"/g;
const DATE_RE = /\d{4}-\d{2}-\d{2}/g;
const VERSION_RE = /(?<!\d)20\d{6}(?!\d)/g;

// 產物遮蔽：時間戳記換成固定字串，統一換行為 LF（Windows 的 autocrlf 與 Python 文字模式會造成 CRLF 差異）。
export function maskGenerated(text) {
  return text.replace(/\r\n/g, "\n").replace(GEN_RE, '"$1":"-"');
}
// 投稿樣本相關檔的日期遮蔽（只套用在 publish/ 鍵）。
export function maskPublish(text) {
  return maskGenerated(text).replace(ACCESSED_RE, '"$1":"DATE"').replace(DATE_RE, "DATE").replace(VERSION_RE, "DATE8");
}
export function maskDatesText(text) {
  return text.replace(DATE_RE, "DATE");
}
const isText = (buf) => !buf.subarray(0, 8000).includes(0);

export function maskDatesDirs(dirs) {
  let n = 0;
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      const buf = readFileSync(p);
      if (!isText(buf)) continue;
      const s = buf.toString("utf8");
      const m = maskDatesText(s);
      if (m !== s) { writeFileSync(p, m); n++; }
    }
  };
  for (const d of dirs) walk(d);
  return n;
}

// ---------------------------------------------------------------- 產物清單
const GEO_FILES = ["land-core.geojson", "water-core.geojson", "roads-core.geojson", "rail-core.geojson", "stations-core.geojson", "districts.geojson", "meta.json", "scene.json", "scene-roads.json", "decor.json", "walknet.json"];
export function productList(dataPrefix = "data") {
  return [...GEO_FILES.map((f) => `${dataPrefix}/geo/${f}`), `${dataPrefix}/poi/poi-scene.json`, `${dataPrefix}/items.json`];
}
const PUBLISH_FILES = ["data/poi/seed.json", "data/poi/poi-en.json", "data/poi/hours.json", "data/poi/poi-scene.json", "data/items.json", "data/geo/decor.json", "data/geo/walknet.json"];

// ---------------------------------------------------------------- 複製來源樹
const TOP_DIRS = ["tools", "data", "web/js", "cities", "exports", "doc/research-20261027"];
const TOP_FILES = ["site.config.json"];
const SKIP_NAME = new Set(["__pycache__", ".git", "node_modules"]);
const BACKUP = /\.bak\d*-/;

function sameDir(a, b) {
  const real = (p) => { try { return realpathSync.native(p); } catch { return resolve(p); } };
  const x = real(a), y = real(b);
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

export function copyTree(src, dest) {
  src = resolve(src);
  let top = "";
  try { top = execFileSync("git", ["-C", src, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { top = ""; }
  const keep = (rel) => {
    if (rel.startsWith("data/raw/") || rel === "data/raw") return false;
    if (BACKUP.test(rel)) return false;
    if (rel.split("/").some((s) => SKIP_NAME.has(s))) return false;
    return TOP_FILES.includes(rel) || TOP_DIRS.some((d) => rel.startsWith(d + "/"));
  };
  mkdirSync(dest, { recursive: true });
  if (top && sameDir(top, src)) {
    const out = execFileSync("git", ["-C", src, "ls-files", "-co", "--exclude-standard", "-z"], { encoding: "utf8", maxBuffer: 1 << 28 });
    for (const rel of out.split("\0").filter(Boolean)) {
      if (!keep(rel) || !existsSync(join(src, rel))) continue;
      mkdirSync(dirname(join(dest, rel)), { recursive: true });
      cpSync(join(src, rel), join(dest, rel));
    }
    return "git";
  }
  // 非獨立 git 樹（例如位於被忽略的子目錄）：整個目錄複製，ls-files 會得到空樹或不相干的樹。
  const walk = (rel) => {
    const abs = join(src, rel);
    if (!existsSync(abs)) return;
    for (const name of readdirSync(abs)) {
      const r = toPosix(join(rel, name));
      const p = join(src, r);
      if (SKIP_NAME.has(name) || BACKUP.test(name) || r === "data/raw") continue;
      if (statSync(p).isDirectory()) walk(r);
      else if (keep(r)) { mkdirSync(dirname(join(dest, r)), { recursive: true }); cpSync(p, join(dest, r)); }
    }
  };
  for (const d of TOP_DIRS) walk(d);
  for (const f of TOP_FILES) if (existsSync(join(src, f))) cpSync(join(src, f), join(dest, f));
  return "dir";
}

// ---------------------------------------------------------------- 步驟
function defaultSteps(profile, cityDir, PY) {
  const py = (name, script) => ({ name, cmd: [PY, "-u", "-X", "utf8", script] });
  const node = (name, ...args) => ({ name, cmd: ["node", ...args] });
  if (profile === "city") {
    return [py("build_geo", "tools/geo/build_geo.py"), py("build_scene", "tools/geo/build_scene.py"), py("place_poi", "tools/poi/place_poi.py"),
      py("build_decor", "tools/geo/build_decor.py"), py("build_walknet", "tools/geo/build_walknet.py"), node("build_items", "tools/platform/build_items.mjs", "--city", cityDir)];
  }
  return [py("build_geo", "tools/geo/build_geo.py"), py("build_scene", "tools/geo/build_scene.py"), py("place_poi", "tools/poi/place_poi.py"), py("check_poi", "tools/poi/check_poi.py"),
    py("build_decor", "tools/geo/build_decor.py"), py("build_walknet", "tools/geo/build_walknet.py"), py("check_walkers", "tools/geo/check_walkers.py"), py("check_geo", "tools/geo/check_geo.py"),
    py("check_islands", "tools/geo/check_islands.py"), node("build_items", "tools/platform/build_items.mjs"),
    py("check_en", "tools/poi/check_en.py"), py("check_hours", "tools/poi/check_hours.py"), py("check_quiz", "tools/quiz/check_quiz.py"), node("check_routes", "tools/routes/check_routes.mjs")];
}

function runStep(step, cwd, env, logDir) {
  const cmd = step.cmd.slice();
  if (cmd[0] === "node") cmd[0] = process.execPath;
  const t0 = Date.now();
  const r = spawnSync(cmd[0], cmd.slice(1), { cwd, env, encoding: "utf8", maxBuffer: 1 << 28 });
  const sec = (Date.now() - t0) / 1000;
  const text = `${r.stdout || ""}\n${r.stderr || ""}`.trim();
  mkdirSync(logDir, { recursive: true });
  writeFileSync(join(logDir, `${step.name}.log`), text);
  const ok = r.status === 0;
  console.log(`  [${ok ? "ok" : "FAIL"}] ${step.name}（${sec.toFixed(1)} 秒）`);
  if (!ok) console.log(text.split("\n").slice(-30).join("\n"));
  return { name: step.name, seconds: Number(sec.toFixed(1)), ok };
}

function collect(tree, normDir, keys, mask, prefix, files, { required }) {
  for (const rel of keys) {
    const p = join(tree, rel);
    if (!existsSync(p)) {
      if (required) throw new Error(`缺少產物：${rel}`);
      continue;
    }
    const buf = readFileSync(p);
    const norm = isText(buf) ? Buffer.from(mask(buf.toString("utf8")), "utf8") : buf;
    const key = prefix + rel;
    files[key] = sha256(norm);
    const dest = join(normDir, key);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, norm);
  }
}

function listFiles(dir, base = dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(toPosix(relative(base, p)));
  }
  return out.sort();
}

export function regen(o) {
  const PY = o.python || process.env.PY || DEFAULT_PY;
  // 預設步驟與 --with-publish 需要 Python；自訂 --steps 的步驟不一定需要
  if (!PY && (!o.steps || o.withPublish)) { console.error(`未指定 Python：請用 --python <路徑>。${setupHint(["PYTHON"])}`); return 2; }
  const src = resolve(o.src), out = resolve(o.out), raw = resolve(o.raw);
  if (sameDir(src, out)) { console.error("--out 不可等於來源目錄"); return 2; }
  if (!existsSync(raw)) { console.error(`找不到 --raw：${raw}`); return 2; }
  const profile = o.profile || BASE_PROFILE;
  const isCity = profile === "city";
  if (isCity && !o.city) { console.error("--profile city 需要 --city <城市目錄>"); return 2; }
  rmSync(out, { recursive: true, force: true });
  const tree = join(out, "tree");
  const mode = copyTree(src, tree);
  const rawDest = isCity ? join(tree, o.city, "data", "raw") : join(tree, "data", "raw");
  mkdirSync(dirname(rawDest), { recursive: true });
  cpSync(raw, rawDest, { recursive: true });
  const need = ["tools/geo/build_scene.py", ...(isCity ? [] : ["data/poi/seed.json"])];
  for (const f of need) if (!existsSync(join(tree, f))) { console.error(`複製後缺少 ${f}（來源 ${src}，複製方式 ${mode}）`); return 2; }

  let steps = defaultSteps(profile, o.city, PY), productKeys = isCity ? productList(`${o.city}/data`) : productList();
  if (o.steps) {
    const spec = JSON.parse(existsSync(o.steps) ? readFileSync(o.steps, "utf8") : o.steps);
    if (Array.isArray(spec)) steps = spec; else { steps = spec.steps; if (spec.products) productKeys = spec.products; }
  }
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", PY: PY || "", ...(isCity ? { CITY_DIR: join(tree, o.city) } : {}) };
  const logDir = join(out, "logs");
  const timings = [];
  const skippedDirs = TOP_DIRS.filter((d) => !existsSync(join(tree, d)));
  console.log(`regen：${src} → ${out}（${profile}，複製方式 ${mode}${skippedDirs.length ? `，來源缺少 ${skippedDirs.join("、")}，已略過` : ""}）`);
  for (const s of steps) {
    const r = runStep(s, tree, env, logDir);
    timings.push(r);
    if (!r.ok) { writeFileSync(join(out, "timings.json"), JSON.stringify(timings, null, 2)); return 1; }
  }
  const files = {};
  const normDir = join(out, "norm");
  try {
    collect(tree, normDir, productKeys, maskGenerated, "", files, { required: !isCity && !o.steps });
    if (o.withPublish && !isCity) {
      cpSync(SAMPLE, join(tree, "publish-sample.json"));
      const resultPath = join(out, "publish-result.json");
      const r = runStep({ name: "publish_pipeline", cmd: [PY, "-u", "-X", "utf8", "tools/poi/publish_pipeline.py", "--input", join(tree, "publish-sample.json"), "--result", resultPath, "--no-network", "--max", "1"] }, tree, env, logDir);
      timings.push(r);
      if (!r.ok) return 1;
      const res = JSON.parse(readFileSync(resultPath, "utf8"));
      if (res.added !== 1 || !res.results?.[0]?.ok) { console.error(`投稿樣本未成功：${JSON.stringify(res)}`); return 1; }
      const exportKeys = listFiles(join(tree, "exports")).map((f) => `exports/${f}`);
      collect(tree, normDir, [...PUBLISH_FILES, ...exportKeys], maskPublish, "publish/", files, { required: true });
    }
  } catch (e) { console.error(e.message); return 1; }
  const total = timings.reduce((a, t) => a + t.seconds, 0);
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: 1, profile, withPublish: !!o.withPublish, skippedDirs, files, steps: timings, totalSeconds: Number(total.toFixed(1)) }, null, 2) + "\n");
  console.log(`regen 完成：${Object.keys(files).length} 個產物，步驟合計 ${total.toFixed(1)} 秒，manifest：${join(out, "manifest.json")}`);
  return 0;
}

// ---------------------------------------------------------------- 比對
export function diffManifests(a, b, { onlyGeo = false } = {}) {
  const pick = (m) => Object.fromEntries(Object.entries(m.files).filter(([k]) => !(onlyGeo && k.startsWith("publish/"))));
  const A = pick(a), B = pick(b);
  const onlyA = Object.keys(A).filter((k) => !(k in B)).sort();
  const onlyB = Object.keys(B).filter((k) => !(k in A)).sort();
  const changed = Object.keys(A).filter((k) => k in B && A[k] !== B[k]).sort();
  // 兩邊略過的來源目錄不同（例如一邊缺 exports/）視為差異
  const skA = [...(a.skippedDirs || [])].sort(), skB = [...(b.skippedDirs || [])].sort();
  const skippedDiff = JSON.stringify(skA) !== JSON.stringify(skB);
  return { ok: !onlyA.length && !onlyB.length && !changed.length && !skippedDiff, onlyA, onlyB, changed, skippedDiff, skippedA: skA, skippedB: skB };
}
const loadManifest = (p) => JSON.parse(readFileSync(statSync(p).isDirectory() ? join(p, "manifest.json") : p, "utf8"));

// ---------------------------------------------------------------- 快照（git 內已提交的產物）
export function snapshot(worktree, ref, outDir) {
  const wt = resolve(worktree), out = resolve(outDir);
  rmSync(out, { recursive: true, force: true });
  const files = {};
  for (const rel of productList()) {
    const buf = execFileSync("git", ["-C", wt, "show", `${ref}:${rel}`], { maxBuffer: 1 << 28 });
    const norm = isText(buf) ? Buffer.from(maskGenerated(buf.toString("utf8")), "utf8") : buf;
    files[rel] = sha256(norm);
    const dest = join(out, "norm", rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, norm);
  }
  writeFileSync(join(out, "manifest.json"), JSON.stringify({ version: 1, profile: BASE_PROFILE, snapshotOf: ref, files }, null, 2) + "\n");
  return files;
}

// ---------------------------------------------------------------- 命令列
function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
  const has = (n) => argv.includes(n);
  if (has("--mask-dates")) {
    const i = argv.indexOf("--mask-dates");
    const dirs = argv.slice(i + 1).filter((x) => !x.startsWith("--"));
    if (!dirs.length) { console.error("用法：--mask-dates <目錄>..."); return 2; }
    console.log(`已遮蔽 ${maskDatesDirs(dirs)} 個檔案的日期`);
    return 0;
  }
  if (has("--diff")) {
    const i = argv.indexOf("--diff");
    const [pa, pb] = [argv[i + 1], argv[i + 2]];
    if (!pa || !pb) { console.error("用法：--diff <manifest A> <manifest B> [--only-geo]"); return 2; }
    const d = diffManifests(loadManifest(pa), loadManifest(pb), { onlyGeo: has("--only-geo") });
    if (d.ok) { console.log("manifest 相同"); return 0; }
    for (const k of d.changed) console.log(`內容不同：${k}`);
    for (const k of d.onlyA) console.log(`只在 A：${k}`);
    for (const k of d.onlyB) console.log(`只在 B：${k}`);
    if (d.skippedDiff) console.log(`略過的來源目錄不同：A=[${d.skippedA.join("、")}]、B=[${d.skippedB.join("、")}]`);
    return 1;
  }
  if (has("--snapshot")) {
    const wt = arg("--snapshot");
    const ref = arg("--ref") || "544f554";
    const out = arg("--out") || join(wt, "shots", "p5", "py-committed");
    const files = snapshot(wt, ref, out);
    console.log(`快照 ${ref}：${Object.keys(files).length} 個產物，寫入 ${join(out, "manifest.json")}`);
    return 0;
  }
  const src = arg("--src"), raw = arg("--raw"), out = arg("--out");
  if (!src || !raw || !out) { console.error("用法：--src <目錄> --raw <data/raw> --out <目錄> [--python <路徑> --profile ... --city ... --with-publish --steps ...]；另有 --diff、--snapshot、--mask-dates"); return 2; }
  return regen({ src, raw, out, python: arg("--python"), profile: arg("--profile"), city: arg("--city"), withPublish: has("--with-publish"), steps: arg("--steps") });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
