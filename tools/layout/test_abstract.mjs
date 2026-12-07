import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { generate, OUTPUT_FILES } from "./abstract.mjs";

const here = (p) => new URL(p, import.meta.url);
const load = (name) => JSON.parse(readFileSync(here(`./fixtures/${name}`), "utf8"));
const CLI = fileURLToPath(new URL("./abstract.mjs", import.meta.url));

const withLinks = (content) => ({
  ...content,
  links: [
    { id: "L1", from: "island:sleep", to: "island:early", carry: { zh: "枕頭", en: "Pillow" }, evidence: "official" },
    { id: "L2", from: "item:ear-02", to: "item:slp-03", evidence: "pending" },
  ],
});

// 在暫存目錄建立來源（layout.json + content.json）
function makeSrc(layoutFile, content) {
  const dir = mkdtempSync(join(tmpdir(), "abs-src-"));
  writeFileSync(join(dir, "layout.json"), JSON.stringify(load(layoutFile)));
  writeFileSync(join(dir, "content.json"), JSON.stringify(content));
  return dir;
}

const runCli = (src, out) => {
  try {
    const stdout = execFileSync(process.execPath, [CLI, "--src", src, "--out", out], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout };
  } catch (e) {
    return { status: e.status, stdout: String(e.stdout), stderr: String(e.stderr) };
  }
};
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("generate：同輸入兩次結果 deepStrictEqual", () => {
  const input = () => ({ layout: load("hex-3.json"), content: withLinks(load("content-hex-3.json")) });
  assert.deepStrictEqual(generate(input()), generate(input()));
});

test("generate：scene 結構符合引擎格式", () => {
  const r = generate({ layout: load("hex-3.json"), content: withLinks(load("content-hex-3.json")) });
  assert.deepEqual(r.errors, []);
  assert.equal(r.scene.satellites.length, 3);
  for (const k of ["islands", "districts", "seams", "water", "rail", "stations"]) assert.deepEqual(r.scene[k], []);
  assert.equal(r.scene.core.center.length, 2);
  assert.equal(r.scene.core.bounds.length, 4);
  assert.deepEqual(r.scene.core.center0, r.scene.core.center);
  assert.equal(r.scene.bridges.length, 3);
  assert.equal(r.scene.satellites[0].isl, 0);
  assert.deepEqual(r.scene.satellites[0].label, r.scene.satellites[0].center);
  assert.equal(r.scene.satellites[0].count, 4);
  for (const k of ["houses", "trees", "props", "routes", "boats"]) assert.deepEqual(r.decor[k], []);
  assert.equal(r.links.links.length, 2);
  assert.equal(r.items.items.length, 11);
  assert.equal(r.walknet.stops.length, 0);
  assert.doesNotMatch(JSON.stringify(r), /\d{4}-\d{2}-\d{2}T/);
});

test("generate：free 版型可產生", () => {
  const r = generate({ layout: load("free-5.json"), content: load("content-free-5.json") });
  assert.deepEqual(r.errors, []);
  assert.equal(r.scene.satellites.length, 5);
  assert.equal(r.scene.bridges.length, 5);
});

test("generate：壞 layout 或壞 content 回傳 errors 且不產生資料", () => {
  const bad = load("hex-3.json");
  bad.islands[0].color = 9;
  const r = generate({ layout: bad, content: load("content-hex-3.json") });
  assert.ok(r.errors.length > 0);
  assert.equal(r.scene, null);
  const c = load("content-hex-3.json");
  c.items[0].model = "rocket";
  assert.ok(generate({ layout: load("hex-3.json"), content: c }).errors.length > 0);
});

test("CLI：同輸入跑兩次，5 個檔逐位元組相同", () => {
  const src = makeSrc("hex-3.json", withLinks(load("content-hex-3.json")));
  const outA = mkdtempSync(join(tmpdir(), "abs-a-"));
  const outB = mkdtempSync(join(tmpdir(), "abs-b-"));
  assert.equal(runCli(src, outA).status, 0);
  assert.equal(runCli(src, outB).status, 0);
  for (const name of OUTPUT_FILES) {
    assert.ok(existsSync(join(outA, name)), name);
    assert.equal(sha(join(outA, name)), sha(join(outB, name)), `${name} 兩次輸出不同`);
  }
});

test("CLI：壞 layout 時 exit 1 且不寫輸出檔", () => {
  const src = makeSrc("hex-3.json", load("content-hex-3.json"));
  const lay = load("hex-3.json");
  lay.islands[1].hex = [9, 9];
  writeFileSync(join(src, "layout.json"), JSON.stringify(lay));
  const out = join(mkdtempSync(join(tmpdir(), "abs-bad-")), "out");
  const r = runCli(src, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^layout：islands：/m);
  assert.equal(existsSync(out), false);
});

test("CLI：缺 content.json 時 exit 1", () => {
  const src = mkdtempSync(join(tmpdir(), "abs-miss-"));
  cpSync(here("./fixtures/hex-3.json"), join(src, "layout.json"));
  const out = join(mkdtempSync(join(tmpdir(), "abs-miss-out-")), "out");
  const r = runCli(src, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /content：找不到檔案/);
  assert.equal(existsSync(out), false);
});

test("CLI：dayCycle 保留鍵印出提示後忽略", () => {
  const c = withLinks(load("content-hex-3.json"));
  c.dayCycle = { early: [6, 9] };
  const src = makeSrc("hex-3.json", c);
  const out = join(mkdtempSync(join(tmpdir(), "abs-dc-")), "out");
  const r = runCli(src, out);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /content：dayCycle 第 4 階段不處理/);
});

test("CLI：content-schema.json 存在時檢查項目型態", () => {
  const src = makeSrc("hex-3.json", load("content-hex-3.json"));
  writeFileSync(join(src, "content-schema.json"), JSON.stringify({ version: 1, types: { other: {} } }));
  const out = join(mkdtempSync(join(tmpdir(), "abs-sch-")), "out");
  const r = runCli(src, out);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /schema 沒有型態/);
});
