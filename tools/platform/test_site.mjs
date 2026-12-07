// 站台身分一致性檢查：site.config.json 與 web/js/site.js、靜態 HTML、manifest、JS 常數必須一致。
// 靜態 HTML 第 2 階段不模板化（第 5 階段處理），只做檢查。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderSiteJs } from "./build_site.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const site = JSON.parse(read("site.config.json"));
const html = read("web/index.html");
const decode = (s) => s.replace(/&amp;/g, "&");

test("site.js 與 site.config.json 一致", () => {
  assert.equal(read("web/js/site.js").replace(/\r\n/g, "\n"), renderSiteJs(ROOT));
});

test("index.html：title、canonical、hreflang、og、twitter", () => {
  const url = site.url;
  assert.match(html, new RegExp(`<title data-en="${site.name.en.replace(/&/g, "&amp;")}">${site.name.zh}</title>`));
  assert.ok(html.includes(`<link rel="canonical" href="${url}">`));
  assert.ok(html.includes(`<link rel="alternate" hreflang="zh-Hant-TW" href="${url}">`));
  assert.ok(html.includes(`<link rel="alternate" hreflang="en" href="${url}?lang=en">`));
  assert.ok(html.includes(`<link rel="alternate" hreflang="x-default" href="${url}">`));
  assert.ok(html.includes(`<meta property="og:site_name" content="${site.name.zh}">`));
  assert.ok(html.includes(`<meta property="og:title" content="${site.name.zh}">`));
  assert.ok(html.includes(`<meta property="og:url" content="${url}">`));
  const og = url.replace(/\/$/, "") + site.brand.ogImage;
  assert.ok(html.includes(`<meta property="og:image" content="${og}">`));
  assert.ok(html.includes(`<meta name="twitter:title" content="${site.name.zh}">`));
  assert.ok(html.includes(`<meta name="twitter:image" content="${og}">`));
});

test("index.html：ld+json", () => {
  const m = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
  const ld = JSON.parse(m[1]);
  assert.equal(ld.name, site.name.zh);
  assert.equal(ld.alternateName, site.name.en);
  assert.equal(ld.url, site.url);
  assert.equal(ld.publisher.name, site.name.zh);
  assert.equal(ld.publisher.logo, site.url.replace(/\/$/, "") + site.brand.logo);
});

test("index.html：品牌卡與頁尾", () => {
  assert.ok(html.includes(`<h1 data-en="${site.name.enHeading}">${site.name.zh}</h1>`));
  assert.ok(html.includes(`<p class="brand-sub">${site.name.sub.replace(/&/g, "&amp;")}</p>`));
  const foot = html.match(/<footer class="foot">([\s\S]*?)<\/footer>/)[1];
  const links = [...foot.matchAll(/<a ([^>]*)>([^<]*)<\/a>/g)].map((m) => ({ attrs: m[1], text: decode(m[2]) }));
  assert.equal(links.length, site.footer.length);
  site.footer.forEach((f, i) => {
    const { attrs, text } = links[i];
    assert.equal(text, f.zh);
    assert.ok(attrs.includes(`href="${f.href}"`), `${f.zh} href`);
    if (f.hrefEn) assert.ok(attrs.includes(`data-en-href="${f.hrefEn}"`));
    if (f.en) assert.ok(decode(attrs).includes(`data-en="${f.en}"`));
    if (f.external) assert.ok(attrs.includes('target="_blank"'));
  });
});

test("manifest 與後台標題", () => {
  const mf = JSON.parse(read("web/manifest.webmanifest"));
  assert.equal(mf.name, site.name.zh);
  assert.equal(mf.short_name, site.name.zhShort);
  assert.ok(read("web/admcenter/index.html").includes(`<title>審核後台｜${site.name.zh}</title>`));
});

test("JS 常數引用 site.config.json", async () => {
  const cfg = await import("../../web/js/config.js");
  assert.equal(cfg.AUTH.api, site.api);
  assert.equal(cfg.SITE_URL, site.url);
  assert.equal(cfg.WEATHER.url, site.api + site.endpoints.weather);
  assert.equal(cfg.TRAINS.liveUrl, site.api + site.endpoints.transit);
  assert.deepEqual(cfg.CHUANMENZI.center, site.card.center);
  assert.equal(cfg.UI_COLORS.peach, site.brand.color);
});

test("build_site --config --out：寫出內容與 web/js/site.js 去除 CRLF 後相同；只給 --config 時 exit 2", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "build-site-"));
  try {
    const tool = path.join(ROOT, "tools", "platform", "build_site.mjs");
    const out = path.join(dir, "site.js");
    const r = spawnSync(process.execPath, [tool, "--config", path.join(ROOT, "site.config.json"), "--out", out], { encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(fs.readFileSync(out, "utf8").replace(/\r\n/g, "\n"), read("web/js/site.js").replace(/\r\n/g, "\n"));
    const bad = spawnSync(process.execPath, [tool, "--config", path.join(ROOT, "site.config.json")], { encoding: "utf8" });
    assert.equal(bad.status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
