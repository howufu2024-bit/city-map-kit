import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { maskGenerated, maskPublish, maskDatesText, diffManifests, copyTree, productList } from "./regen.mjs";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "regen.mjs");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const run = (...args) => spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8" });
const tmp = (p) => mkdtempSync(join(tmpdir(), p));
const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };

test("遮蔽 generated_at：緊湊輸出與縮排輸出兩種都命中，時間不同的兩檔遮蔽後雜湊相同", () => {
  const compact = '{"generated_at":"2026-11-30T01:02:03+0800","a":1}';
  const compact2 = '{"generated_at":"2026-12-01T09:09:09+0800","a":1}';
  const indented = '{\n  "generated_at": "2026-11-30T01:02:03+0800",\n  "osm_generated_at": "x"\n}';
  const indented2 = '{\n  "generated_at": "2027-01-01T00:00:00+0800",\n  "osm_generated_at": "y"\n}';
  assert.equal(maskGenerated(compact), '{"generated_at":"-","a":1}');
  assert.equal(maskGenerated(indented), '{\n  "generated_at":"-",\n  "osm_generated_at":"-"\n}');
  assert.equal(sha(maskGenerated(compact)), sha(maskGenerated(compact2)));
  assert.equal(sha(maskGenerated(indented)), sha(maskGenerated(indented2)));
});

test("publish/ 鍵的日期遮蔽：accessed、CSV 日期、version 兩組遮蔽後相同；不帶前綴（只做 generated 遮蔽）則不同", () => {
  const pairs = [
    ['{"accessed":"2026-11-30","n":1}', '{"accessed": "2026-12-01","n":1}'],
    ["id,name,date\n1,a,2026-11-30\n", "id,name,date\n1,a,2026-12-01\n"],
    ['{"version":"20261130"}', '{"version":"20261201"}'],
  ];
  for (const [a, b] of pairs) {
    assert.equal(sha(maskPublish(a)), sha(maskPublish(b)), `${a} 與 ${b}`);
    assert.notEqual(sha(maskGenerated(a)), sha(maskGenerated(b)), `未遮蔽時應不同：${a}`);
  }
  const ind1 = '{\n  "accessed": "2026-11-30"\n}', ind2 = '{\n  "accessed": "2026-12-01"\n}';
  assert.equal(sha(maskPublish(ind1)), sha(maskPublish(ind2)));
  assert.equal(maskPublish('{"verified_at":"2026-11-30"}'), '{"verified_at":"DATE"}');
});

test("maskDatesText：lastmod>2026-11-30< 換成 lastmod>DATE<", () => {
  assert.equal(maskDatesText("<lastmod>2026-11-30</lastmod>"), "<lastmod>DATE</lastmod>");
});

test("--mask-dates 就地遮蔽目錄內文字檔", () => {
  const d = tmp("rg-md-");
  put(d, "sitemap.xml", "<url><lastmod>2026-11-30</lastmod></url>");
  put(d, "sub/a.txt", "資料更新日 2026-12-01");
  const r = run("--mask-dates", d);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(d, "sitemap.xml"), "utf8"), "<url><lastmod>DATE</lastmod></url>");
  assert.equal(readFileSync(join(d, "sub/a.txt"), "utf8"), "資料更新日 DATE");
  rmSync(d, { recursive: true, force: true });
});

const key13 = productList();
const mkManifest = (files) => ({ files });

test("diffManifests：鍵集合不同回報；--only-geo 丟掉 publish/ 鍵；內容不同列出檔名", () => {
  const base = Object.fromEntries(key13.map((k) => [k, "h"]));
  const a = mkManifest({ ...base, "publish/data/poi/seed.json": "x" });
  const b = mkManifest({ ...base });
  const d = diffManifests(a, b);
  assert.equal(d.ok, false);
  assert.deepEqual(d.onlyA, ["publish/data/poi/seed.json"]);
  assert.equal(diffManifests(a, b, { onlyGeo: true }).ok, true);
  const c = mkManifest({ ...base, "data/items.json": "other" });
  assert.deepEqual(diffManifests(b, c).changed, ["data/items.json"]);
  assert.equal(key13.length, 13);
});

test("--diff 命令列：鍵集合不同 exit 1，加 --only-geo 且 13 個鍵相同 exit 0", () => {
  const d = tmp("rg-df-");
  const base = Object.fromEntries(key13.map((k) => [k, "h"]));
  put(d, "a/manifest.json", JSON.stringify({ files: { ...base, "publish/x": "1" } }));
  put(d, "b/manifest.json", JSON.stringify({ files: base }));
  assert.equal(run("--diff", join(d, "a/manifest.json"), join(d, "b/manifest.json")).status, 1);
  const r = run("--diff", join(d, "a"), join(d, "b"), "--only-geo");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  put(d, "c/manifest.json", JSON.stringify({ files: { ...base, "data/items.json": "z" } }));
  const bad = run("--diff", join(d, "b"), join(d, "c"));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /data\/items\.json/);
  rmSync(d, { recursive: true, force: true });
});

// 暫存來源：兩支 node 腳本各寫一個含時間戳記的 JSON（一個緊湊、一個縮排）。
function mkSrc(valueA = 1) {
  const src = tmp("rg-src-");
  put(src, "tools/geo/build_scene.py", "# 空檔，只讓複製後檢查通過\n");
  put(src, "data/poi/seed.json", "[]\n");
  put(src, "tools/gen_a.mjs", `import fs from "node:fs"; fs.mkdirSync("data/geo",{recursive:true}); fs.writeFileSync("data/geo/a.json", JSON.stringify({generated_at:new Date().toISOString(), v:${valueA}}));\n`);
  put(src, "tools/gen_b.mjs", 'import fs from "node:fs"; fs.writeFileSync("data/geo/b.json", JSON.stringify({generated_at:new Date().toISOString(), osm_generated_at:"t", w:2}, null, 2));\n');
  const raw = tmp("rg-raw-");
  put(raw, "osm/x.json", "{}");
  const steps = JSON.stringify({ steps: [{ name: "a", cmd: ["node", "tools/gen_a.mjs"] }, { name: "b", cmd: ["node", "tools/gen_b.mjs"] }], products: ["data/geo/a.json", "data/geo/b.json"] });
  return { src, raw, steps };
}

test("regen --steps：跑兩次 manifest 相同，--diff exit 0；改產物內容後 --diff exit 1 且列出檔名", async () => {
  const { src, raw, steps } = mkSrc(1);
  const out = tmp("rg-out-");
  const r1 = run("--src", src, "--raw", raw, "--out", join(out, "r1"), "--steps", steps);
  assert.equal(r1.status, 0, r1.stdout + r1.stderr);
  await new Promise((r) => setTimeout(r, 1100)); // 讓兩次時間戳記不同
  const r2 = run("--src", src, "--raw", raw, "--out", join(out, "r2"), "--steps", steps);
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  const m1 = JSON.parse(readFileSync(join(out, "r1/manifest.json"), "utf8")), m2 = JSON.parse(readFileSync(join(out, "r2/manifest.json"), "utf8"));
  assert.deepEqual(m1.files, m2.files);
  assert.ok(m1.steps.length === 2 && typeof m1.steps[0].seconds === "number");
  assert.ok(existsSync(join(out, "r1/tree/data/raw/osm/x.json")), "raw 應複製到樹內 data/raw");
  assert.equal(run("--diff", join(out, "r1/manifest.json"), join(out, "r2/manifest.json")).status, 0);
  const other = mkSrc(99);
  const r3 = run("--src", other.src, "--raw", other.raw, "--out", join(out, "r3"), "--steps", other.steps);
  assert.equal(r3.status, 0);
  const d = run("--diff", join(out, "r1/manifest.json"), join(out, "r3/manifest.json"));
  assert.equal(d.status, 1);
  assert.match(d.stdout, /data\/geo\/a\.json/);
  assert.doesNotMatch(d.stdout, /data\/geo\/b\.json/);
});

test("regen：缺少 seed.json exit 2；步驟失敗 exit 1", () => {
  const { src, raw, steps } = mkSrc(1);
  rmSync(join(src, "data/poi/seed.json"));
  const out = tmp("rg-e-");
  assert.equal(run("--src", src, "--raw", raw, "--out", join(out, "x"), "--steps", steps).status, 2);
  const ok = mkSrc(1);
  const bad = JSON.stringify({ steps: [{ name: "boom", cmd: ["node", "-e", "process.exit(3)"] }], products: [] });
  assert.equal(run("--src", ok.src, "--raw", ok.raw, "--out", join(out, "y"), "--steps", bad).status, 1);
});

test("來源為另一 git 樹中被忽略的子目錄時，複製結果含全部檔案（不是空樹）", () => {
  const top = tmp("rg-git-");
  const sh = (...a) => execFileSync("git", a, { cwd: top, encoding: "utf8" });
  sh("init", "-q");
  put(top, ".gitignore", "sub/\n");
  put(top, "README.md", "x\n");
  sh("add", "-A");
  sh("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i");
  const src = join(top, "sub");
  for (const f of ["tools/geo/build_scene.py", "data/poi/seed.json", "web/js/x.js", "site.config.json", "tools/a.bak-20261130", "data/raw/osm/y.json", "exports/p/out.json"]) put(src, f, "x\n");
  const dest = join(tmp("rg-dst-"), "tree");
  const mode = copyTree(src, dest);
  assert.equal(mode, "dir");
  for (const f of ["tools/geo/build_scene.py", "data/poi/seed.json", "web/js/x.js", "site.config.json", "exports/p/out.json"]) assert.ok(existsSync(join(dest, f)), f);
  assert.ok(!existsSync(join(dest, "tools/a.bak-20261130")), "備份檔不複製");
  assert.ok(!existsSync(join(dest, "data/raw")), "data/raw 另由 --raw 提供");
});

test("來源為獨立 git 樹時只複製 ls-files 列出的檔（被忽略的不複製）", () => {
  const top = tmp("rg-git2-");
  const sh = (...a) => execFileSync("git", a, { cwd: top, encoding: "utf8" });
  sh("init", "-q");
  put(top, ".gitignore", "ignored.json\n");
  put(top, "tools/geo/build_scene.py", "x\n");
  put(top, "data/a.json", "{}\n");
  put(top, "data/ignored.json", "{}\n");
  put(top, "doc/readme.md", "x\n");
  sh("add", "-A");
  sh("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "i");
  put(top, "data/untracked.json", "{}\n");
  const dest = join(tmp("rg-dst2-"), "tree");
  assert.equal(copyTree(top, dest), "git");
  assert.ok(existsSync(join(dest, "data/a.json")) && existsSync(join(dest, "data/untracked.json")));
  assert.ok(!existsSync(join(dest, "data/ignored.json")));
  assert.ok(!existsSync(join(dest, "doc/readme.md")));
});

test("regen：來源缺 exports 與研究工作目錄時 exit 0，manifest 記錄略過的目錄；--diff 在兩邊略過清單不同時視為差異", () => {
  const { src, raw, steps } = mkSrc(1);
  const out = tmp("rg-skip-");
  const r = run("--src", src, "--raw", raw, "--out", join(out, "a"), "--steps", steps);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /已略過/);
  const m = JSON.parse(readFileSync(join(out, "a/manifest.json"), "utf8"));
  assert.ok(Array.isArray(m.skippedDirs) && m.skippedDirs.includes("exports") && m.skippedDirs.includes("doc/research-20261027"), JSON.stringify(m.skippedDirs));
  // 補上 exports 後重跑：略過清單變少，與前一次比對視為差異
  put(src, "exports/p/out.json", "{}\n");
  const r2 = run("--src", src, "--raw", raw, "--out", join(out, "b"), "--steps", steps);
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  const d = run("--diff", join(out, "a/manifest.json"), join(out, "b/manifest.json"));
  assert.equal(d.status, 1);
  assert.match(d.stdout, /略過的來源目錄不同/);
  assert.equal(run("--diff", join(out, "a/manifest.json"), join(out, "a/manifest.json")).status, 0);
  assert.equal(diffManifests({ files: {}, skippedDirs: ["x"] }, { files: {}, skippedDirs: ["x"] }).ok, true);
  assert.equal(diffManifests({ files: {} }, { files: {}, skippedDirs: [] }).ok, true);
  assert.equal(diffManifests({ files: {}, skippedDirs: ["x"] }, { files: {}, skippedDirs: [] }).ok, false);
});

test("regen：沒有 --python、PY、PYTHON 與本機設定檔時 exit 2 並印出設定方式；給 --python 後不再因此失敗", () => {
  const { src, raw } = mkSrc(1);
  const out = tmp("rg-py-");
  const env = { ...process.env, PY: "", PYTHON: "", KHMAP_LOCAL_PATHS: join(out, "none.json") };
  const r = spawnSync(process.execPath, [TOOL, "--src", src, "--raw", raw, "--out", join(out, "x")], { encoding: "utf8", env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--python/);
  assert.match(r.stderr, /PYTHON/);
  // 給 --python（步驟用替身，不會呼叫它）：不因缺 Python 而 exit 2
  const steps = JSON.stringify({ steps: [{ name: "noop", cmd: ["node", "-e", "0"] }], products: [] });
  const r2 = spawnSync(process.execPath, [TOOL, "--src", src, "--raw", raw, "--out", join(out, "y"), "--python", "x-python", "--steps", steps], { encoding: "utf8", env });
  assert.notEqual(r2.status, 2, r2.stdout + r2.stderr);
});
