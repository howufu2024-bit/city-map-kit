import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scan } from "./scan_city.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL = join(HERE, "scan_city.mjs");
const put = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const run = (root, ...a) => spawnSync(process.execPath, [TOOL, "--root", root, ...a], { encoding: "utf8" });
const tmp = () => mkdtempSync(join(tmpdir(), "sc-"));

test("--max 0：含基準城市字串的 x.js exit 1 並列出該行", () => {
  const d = tmp();
  put(d, "web/js/x.js", "const a = 1;\nconst name = \"高雄市\";\n");
  const r = run(d, "--max", "0");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /web\/js\/x\.js:2:/);
});

test("--max 0：只在 test_x.mjs 與 fixtures/a.json、visit-testsites、產生檔時 exit 0", () => {
  const d = tmp();
  put(d, "tools/test_x.mjs", "// 高雄 KRTC\n");
  put(d, "tools/y.test.mjs", "// 08009527\n");
  put(d, "tools/platform/fixtures/a.json", '{"city":"高雄"}\n');
  put(d, "tools/visit-testsites/site/index.html", "<p>高雄</p>\n");
  put(d, "web/js/site.js", "export const SITE = { city: \"高雄\" };\n");
  put(d, "web/js/city.js", "export const CITY = { name: \"高雄\" };\n");
  put(d, "worker/src/city.js", "export const CITY = { name: \"高雄\" };\n");
  const r = run(d, "--max", "0");
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /總計 0 行/);
});

test("landmarks.js 的地標鍵指派行不計，同檔註解行計入", () => {
  const d = tmp();
  put(d, "web/js/landmarks.js", 'L["kaohsiung-station"] = { x: 1 };\n// 這裡是高雄的地標\nL["a"] = 1;\n');
  const r = scan(d);
  assert.equal(r.total, 1);
  assert.equal(r.hits[0].line, 2);
  assert.equal(run(d, "--max", "0").status, 1);
});

test("五個字串各自計數，備份檔與非文字檔略過，無副檔名檔納入", () => {
  const d = tmp();
  put(d, "tools/a.py", "x = 'KRTC'\ny = '08009527'\nz = 'KLRT'\nk = 'Kaohsiung'\nh = '高雄'\n");
  put(d, "tools/noext", "kaohsiung\n");
  put(d, "tools/b.py.bak-20261130", "高雄\n");
  writeFileSync(join(d, "tools/bin.dat"), Buffer.from([0, 1, 2, 0xe9, 0xab, 0x98, 0xe9, 0x9b, 0x84]));
  const r = scan(d);
  assert.equal(r.total, 6);
  const counts = (s) => r.hits.filter((h) => h.strings.includes(s)).length;
  assert.equal(counts("KRTC"), 1);
  assert.equal(counts("08009527"), 1);
  assert.equal(counts("KLRT"), 1);
  assert.equal(r.hits.filter((h) => h.strings.some((s) => /^kaoh/i.test(s))).length, 2);
});

test("掃描工具原始碼本身不含被掃描字串", () => {
  const src = readFileSync(TOOL, "utf8");
  for (const re of [/高雄/, /KRTC/, /KLRT/, /08009527/, /kaohsiung/i]) assert.doesNotMatch(src, re);
});

test("例外 E5：check_engine.mjs 的禁用字規則清單行不計，同檔其他行計入", () => {
  const d = tmp();
  put(d, "tools/platform/check_engine.mjs", "export const RULES = [\n/捷運/, /KRTC/, /KLRT/,\n/高雄/, /Kaohsiung/, /08009527/,\n];\nconst city = \"高雄\";\n");
  const r = scan(d);
  assert.equal(r.total, 1);
  assert.equal(r.hits[0].line, 5);
});
