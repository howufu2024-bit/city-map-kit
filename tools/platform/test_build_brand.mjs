// build_brand.mjs：頁尾與 manifest 由站台設定產生，且由根目錄設定產生的結果與現行檔相同（高雄輸出不變的證據）。
import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyAdminTitle, applyBrand, renderFooter, renderManifest } from "./build_brand.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "tools", "platform", "build_brand.mjs");
const lf = (t) => t.replace(/\r\n/g, "\n");
const site = JSON.parse(readFileSync(join(ROOT, "site.config.json"), "utf8"));
const run = (args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};

test("renderFooter(根目錄設定) 等於 web/index.html 的頁尾區塊", () => {
  const html = lf(readFileSync(join(ROOT, "web", "index.html"), "utf8"));
  const m = html.match(/<footer class="foot">[\s\S]*?<\/footer>/);
  assert.ok(m);
  assert.equal(renderFooter(site), m[0]);
});

test("renderManifest(根目錄設定) 等於 web/manifest.webmanifest", () => {
  assert.equal(renderManifest(site), lf(readFileSync(join(ROOT, "web", "manifest.webmanifest"), "utf8")));
});

test("build_brand --check：現況 exit 0；暫存設定刪掉一個 footer 項目後 exit 1", () => {
  assert.equal(run(["--check"]).status, 0);
  const dir = mkdtempSync(join(tmpdir(), "bb-"));
  const bad = JSON.parse(JSON.stringify(site));
  bad.footer.splice(1, 1);
  const p = join(dir, "site.config.json");
  writeFileSync(p, JSON.stringify(bad));
  const r = run(["--check", "--site", p]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("頁尾"));
  assert.equal(run([]).status, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("build_brand --check：manifest 被改動 exit 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "bb-"));
  mkdirSync(join(dir, "admcenter"), { recursive: true });
  cpSync(join(ROOT, "web", "index.html"), join(dir, "index.html"));
  cpSync(join(ROOT, "web", "admcenter", "index.html"), join(dir, "admcenter", "index.html"));
  writeFileSync(join(dir, "manifest.webmanifest"), renderManifest(site).replace("standalone", "browser"));
  const r = run(["--check", "--web", dir]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes("manifest"));
  rmSync(dir, { recursive: true, force: true });
});

test("applyBrand：換頁尾與圖示路徑，保留換行格式；目標網址為空時圖示用站內路徑", () => {
  const html = readFileSync(join(ROOT, "web", "index.html"), "utf8");
  const dst = { url: "", name: { zh: "測試市" }, brand: { logo: "/img/logo.png", ogImage: "/og-image.png" }, footer: [{ zh: "只有一項", href: "/x/" }] };
  const out = applyBrand(html, dst, { srcSite: site });
  assert.ok(out.includes('<a href="/x/">只有一項</a>'));
  assert.ok(!out.includes("文字版目錄"));
  assert.ok(out.includes('<meta property="og:image" content="/og-image.png">'));
  assert.ok(out.includes('<meta name="twitter:image" content="/og-image.png">'));
  assert.ok(out.includes('"logo":"/img/logo.png"'));
  assert.equal(out.includes("\r\n"), html.includes("\r\n"));
  const withUrl = applyBrand(html, { ...dst, url: "https://x.example.test/", brand: { ogImage: "/og2.png" } }, { srcSite: site });
  assert.ok(withUrl.includes('content="https://x.example.test/og2.png"'));
  const small = applyBrand(html, { ...dst, brand: { logoSmall: "/img/mini.png" } }, { srcSite: site });
  assert.ok(small.includes('src="./img/mini.png"'));
  assert.ok(!small.includes("logo-132.png"));
});

test("applyAdminTitle：只換 title 內的站名；同名不動", () => {
  const html = '<title>審核後台｜甲站</title><p>甲站</p>';
  assert.equal(applyAdminTitle(html, { name: { zh: "甲站" } }, { name: { zh: "乙站" } }), '<title>審核後台｜乙站</title><p>甲站</p>');
  assert.equal(applyAdminTitle(html, { name: { zh: "甲站" } }, { name: { zh: "甲站" } }), html);
});

test("renderFooter：空清單、跳脫、外部連結屬性順序", () => {
  assert.equal(renderFooter({ footer: [] }), '<footer class="foot">\n  </footer>');
  const f = renderFooter({ footer: [{ zh: "A&B", en: "A<B", href: "https://e.test/?a=1&b=2", hrefEn: "/en/", external: true }] });
  assert.ok(f.includes('<a href="https://e.test/?a=1&amp;b=2" data-en-href="/en/" target="_blank" rel="noopener" data-en="A&lt;B">A&amp;B</a>'));
});
