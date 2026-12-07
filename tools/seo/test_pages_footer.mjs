// SEO 頁頁尾版權連結與舊網址轉址的設定測試：node --test tools/seo/test_pages_footer.mjs
// 在暫存目錄放一份 tracked 檔的複本（不動專案的 dist/），改寫基準城市設定的 seo 區段後執行 build_dist.mjs：
//   - seo.footer_copy 未設：頁尾不含版權連結與其前的分隔點
//   - seo.footer_copy 已設：頁尾含該連結（文字依語言）
//   - seo.renamed 未設：_redirects 只有固定的 /web 三列；已設：每組轉址有 4 列
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SEP = '<span aria-hidden="true">・</span>';
const OSM = '<a href="https://www.openstreetmap.org/copyright"';

// 複製 tracked 檔（只含組站與 SEO 頁需要的路徑）到暫存目錄
function copyRepo() {
  const dir = mkdtempSync(join(tmpdir(), "seo-foot-"));
  const out = execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--", "data", "web", "tools", "cities", "site.config.json", "package.json"], { encoding: "utf8", maxBuffer: 1 << 28 });
  for (const rel of out.split("\0").filter(Boolean)) {
    if (/\.bak\d*-/.test(rel) || rel.startsWith("cities/matsu/") || rel.startsWith("tools/visit-testsites/")) continue;
    if (!existsSync(join(ROOT, rel))) continue;
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    cpSync(join(ROOT, rel), join(dir, rel));
  }
  return dir;
}
const siteId = () => JSON.parse(readFileSync(join(ROOT, "site.config.json"), "utf8")).id;
const build = (dir) => spawnSync(process.execPath, [join(dir, "tools", "deploy", "build_dist.mjs")], { cwd: dir, encoding: "utf8" });
const setSeo = (dir, fn) => {
  const p = join(dir, "cities", siteId(), "city.config.json");
  const cfg = JSON.parse(readFileSync(p, "utf8"));
  fn(cfg.seo);
  writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
};
const footer = (html) => html.slice(html.indexOf('<footer class="site">'), html.indexOf("</footer>"));

test("seo.footer_copy 與 seo.renamed 未設：頁尾沒有版權連結與多餘分隔點，_redirects 只有固定三列", () => {
  const dir = copyRepo();
  try {
    setSeo(dir, (seo) => {
      delete seo.footer_copy;
      delete seo.renamed;
    });
    const r = build(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const page of ["list/index.html", "en/list/index.html", "privacy/index.html"]) {
      const f = footer(readFileSync(join(dir, "dist", page), "utf8"));
      assert.ok(f.includes(OSM), `${page} 缺地圖資料連結`);
      assert.ok(!f.includes("©2026"), `${page} 不該有版權文字`);
      assert.ok(!f.includes('target="_blank" rel="noopener">©'), page);
      assert.ok(!f.includes(`</a>${SEP}${SEP}`), `${page} 出現連續分隔點`);
      assert.ok(f.includes(`terms/">`) && f.includes(`</a>${SEP}${OSM}`), `${page} 服務條款後應直接接地圖資料連結`);
    }
    assert.equal(readFileSync(join(dir, "dist", "_redirects"), "utf8"), "/web / 301\n/web/ / 301\n/web/* /:splat 301\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("seo.footer_copy 與 seo.renamed 已設：頁尾含該連結（中英文各用自己的文字），_redirects 每組轉址 4 列", () => {
  const dir = copyRepo();
  try {
    setSeo(dir, (seo) => {
      seo.footer_copy = { zh: "©2026 中文版權", en: "©2026 English Copyright", href: "https://example.invalid/" };
      seo.renamed = [["old-slug", "new-slug"]];
    });
    const r = build(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const zh = footer(readFileSync(join(dir, "dist", "list/index.html"), "utf8"));
    const en = footer(readFileSync(join(dir, "dist", "en/list/index.html"), "utf8"));
    assert.ok(zh.includes(`${SEP}<a href="https://example.invalid/" target="_blank" rel="noopener">©2026 中文版權</a>${SEP}${OSM}`), zh);
    assert.ok(en.includes(`${SEP}<a href="https://example.invalid/" target="_blank" rel="noopener">©2026 English Copyright</a>${SEP}${OSM}`), en);
    const red = readFileSync(join(dir, "dist", "_redirects"), "utf8").split("\n").filter(Boolean);
    assert.equal(red.length, 3 + 4);
    assert.ok(red.includes("/poi/old-slug/ /poi/new-slug/ 301") && red.includes("/en/poi/old-slug /en/poi/new-slug/ 301"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
