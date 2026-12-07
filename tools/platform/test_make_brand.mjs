import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { BRAND_FILES, renderBrandAssets } from "./make_brand.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const sha = (b) => createHash("sha256").update(b).digest("hex");

function ihdr(buf) {
  assert.ok(buf.subarray(0, 8).equals(SIG), "PNG 簽章");
  assert.equal(buf.toString("ascii", 12, 16), "IHDR");
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}
// 解出指定像素的 RGBA（本產生器的 PNG 一律 8 位元 RGBA、每列濾鏡 0、單一 IDAT）
function pixel(buf, x, y) {
  const { w } = ihdr(buf);
  const len = buf.readUInt32BE(33);
  assert.equal(buf.toString("ascii", 37, 41), "IDAT");
  const raw = inflateSync(buf.subarray(41, 41 + len));
  const o = y * (w * 4 + 1) + 1 + x * 4;
  return [...raw.subarray(o, o + 4)];
}

test("7 個輸出檔的 PNG 簽章與 IHDR 寬高", () => {
  const m = renderBrandAssets({ color: "#4fb3d9" });
  assert.deepEqual([...m.keys()], BRAND_FILES);
  assert.equal(m.size, 7);
  const want = { "img/logo-132.png": [132, 132], "img/logo.png": [512, 512], "img/icon-192.png": [192, 192], "img/icon-512.png": [512, 512], "img/apple-touch-icon.png": [180, 180], "og-image.png": [1200, 630] };
  for (const [rel, [w, h]] of Object.entries(want)) assert.deepEqual(Object.values(ihdr(m.get(rel))), [w, h], rel);
});

test("favicon.ico 影像數 3，尺寸 16、32、48，內嵌 PNG", () => {
  const ico = renderBrandAssets({ color: "#4fb3d9" }).get("favicon.ico");
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 3);
  const sizes = [0, 1, 2].map((i) => ico[6 + 16 * i]);
  assert.deepEqual(sizes, [16, 32, 48]);
  for (let i = 0; i < 3; i++) {
    const off = ico.readUInt32LE(6 + 16 * i + 12);
    assert.deepEqual(Object.values(ihdr(ico.subarray(off))), [sizes[i], sizes[i]]);
  }
});

test("同色兩次輸出逐位元組相同", () => {
  const a = renderBrandAssets({ color: "#ff8fab" });
  const b = renderBrandAssets({ color: "#ff8fab" });
  for (const k of BRAND_FILES) assert.ok(a.get(k).equals(b.get(k)), k);
});

test("不同品牌色的 icon-192 中心像素不同", () => {
  const p1 = pixel(renderBrandAssets({ color: "#4fb3d9" }).get("img/icon-192.png"), 96, 96);
  const p2 = pixel(renderBrandAssets({ color: "#ff8fab" }).get("img/icon-192.png"), 96, 96);
  assert.notDeepEqual(p1, p2);
  assert.equal(p1[3], 255);
});

test("圖示四角透明、og 圖滿版不透明", () => {
  const m = renderBrandAssets({ color: "#4fb3d9" });
  assert.equal(pixel(m.get("img/icon-192.png"), 0, 0)[3], 0);
  assert.equal(pixel(m.get("og-image.png"), 0, 0)[3], 255);
  assert.equal(pixel(m.get("og-image.png"), 1199, 629)[3], 255);
});

test("每個輸出檔的 SHA-256 與 web/ 同路徑檔不同", () => {
  const m = renderBrandAssets({ color: "#4fb3d9" });
  for (const k of BRAND_FILES) {
    const p = join(ROOT, "web", k);
    assert.ok(existsSync(p), `web/${k} 存在`);
    assert.notEqual(sha(m.get(k)), sha(readFileSync(p)), k);
  }
});

test("品牌色格式錯誤即拋出", () => {
  for (const bad of ["red", "#12345", "#gggggg", "", undefined, 5]) assert.throws(() => renderBrandAssets({ color: bad }), /#rrggbb/);
});

test("CLI：--color 加 --out 產生 7 檔，缺參數 exit 2，壞色 exit 1", () => {
  const out = mkdtempSync(join(tmpdir(), "brand-"));
  const script = join(ROOT, "tools", "platform", "make_brand.mjs");
  const ok = spawnSync(process.execPath, [script, "--color", "#4fb3d9", "--out", out], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  for (const k of BRAND_FILES) assert.ok(readFileSync(join(out, k)).length > 0, k);
  assert.equal(spawnSync(process.execPath, [script], { encoding: "utf8" }).status, 2);
  assert.equal(spawnSync(process.execPath, [script, "--color", "red", "--out", out], { encoding: "utf8" }).status, 1);
});
