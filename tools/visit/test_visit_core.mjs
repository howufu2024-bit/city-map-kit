// 串門子小島的純計算測試（web/js/visit-core.js）：前端再驗證、方向、配置。
// 用法：node --test tools/visit/test_visit_core.mjs
// 配置用真實的 data/geo/scene.json 外框與 vessel-data.js 的船隻航線，檢查 30 座與 200 座時不互相重疊、不壓到現有島與航線。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanText, parseSite, parseStatus, directionOf, gapAngle, layoutIslands, distToRings, rayExit } from "../../web/js/visit-core.js";
import { buildRoutes } from "../../web/js/vessel-data.js";
import { CHUANMENZI } from "../../web/js/config.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scene = JSON.parse(readFileSync(root + "data/geo/scene.json", "utf8"));
const rings = [...scene.islands.flatMap((d) => d.polys.map((p) => p[0])), ...(scene.satellites ?? []).map((s) => s.rings[0])];
const center = scene.core.center;
const avoid = Object.values(buildRoutes()).flatMap((r) => r.pts);
const I = CHUANMENZI.island;

const site = (host, over = {}) => ({ site_url: `https://${host}`, name: { zh: `站 ${host}` }, ...over });

test("cleanText：去控制字元與雙向控制字元、合併空白、依碼點截斷", () => {
  assert.equal(cleanText("  a\u0000b‮c  d  ", 40), "a b c d");
  assert.equal(cleanText("x".repeat(100), 40).length, 40);
  assert.equal(Array.from(cleanText("😀".repeat(50), 40)).length, 40);
  assert.equal(cleanText(123, 40), "");
  assert.equal(cleanText("​ \u0007", 40), "");
});

test("parseSite：必填欄位、https、色碼、經緯度成對", () => {
  const s = parseSite(site("a.example.org", { name: { zh: "甲", en: "A" }, city: { zh: "台南", en: "Tainan" }, lat: 22.99, lng: 120.21, color: "#AABBCC" }));
  assert.deepEqual(s, { url: "https://a.example.org", name: { zh: "甲", en: "A" }, city: { zh: "台南", en: "Tainan" }, lat: 22.99, lng: 120.21, color: "#aabbcc" });
  const m = parseSite(site("b.example.org"));
  assert.equal(m.city, null);
  assert.equal(m.lat, null);
  assert.equal(m.color, null);
  assert.equal(parseSite(site("c.example.org", { lat: 22 })).lat, null, "只有 lat 沒有 lng：兩個都不用");
  assert.equal(parseSite(site("c.example.org", { lat: 200, lng: 10 })).lat, null, "超出範圍");
  assert.equal(parseSite(site("d.example.org", { color: "red" })).color, null);
  assert.equal(parseSite(site("d.example.org", { color: "#12345g" })).color, null);
  assert.equal(parseSite(site("d.example.org", { color: "#fff" })).color, null);
  assert.equal(parseSite(site("e.example.org", { name: { zh: "", en: "Only EN" } })).name.en, "Only EN");
});

test("parseSite：不合格的整筆丟掉（非 https、帳密、埠號、IP、javascript、缺站名、非物件）", () => {
  for (const url of ["http://x.example.org", "javascript:alert(1)", "https://u:p@x.example.org", "https://x.example.org:8443", "https://127.0.0.1", "https://1.2.3.4", "https://localhost", "https://x", "data:text/html,hi", "", 5, null, "https://" + "a".repeat(250) + ".org"]) {
    assert.equal(parseSite({ site_url: url, name: { zh: "x" } }), null, String(url));
  }
  assert.equal(parseSite({ site_url: "https://x.example.org" }), null, "沒有 name");
  assert.equal(parseSite({ site_url: "https://x.example.org", name: { zh: "   " } }), null, "站名全是空白");
  assert.equal(parseSite({ site_url: "https://x.example.org", name: "字串" }), null);
  for (const v of [null, undefined, 5, "x", []]) assert.equal(parseSite(v), null);
  assert.equal(parseSite(site("x.example.org/path?q=1#h")).url, "https://x.example.org", "只留 origin");
});

test("parseStatus：開關沒開、joined 不是陣列、去重、站數不限制、不合格者略過", () => {
  const ok = { enabled: true, joined: [site("a.example.org"), site("a.example.org"), site("b.example.org"), { site_url: "http://bad.example.org", name: { zh: "x" } }] };
  assert.deepEqual(parseStatus(ok).map((s) => s.url), ["https://a.example.org", "https://b.example.org"]);
  assert.deepEqual(parseStatus({ ...ok, enabled: false }), []);
  assert.deepEqual(parseStatus({ ...ok, enabled: "true" }), []);
  assert.deepEqual(parseStatus({ enabled: true, joined: "x" }), []);
  assert.deepEqual(parseStatus({ enabled: true }), []);
  for (const v of [null, undefined, 5, "x", []]) assert.deepEqual(parseStatus(v), []);
  assert.equal(parseStatus({ enabled: true, joined: Array.from({ length: 800 }, (_, i) => site(`s${i}.example.org`)) }).length, 800, "站數不限制");
});

test("惡意文字原樣保留為純文字（由 textContent 顯示），不被解析", () => {
  const s = parseSite(site("evil.example.org", { name: { zh: "<script>alert(1)</script>", en: "<img src=x onerror=alert(2)>" } }));
  assert.equal(s.name.zh, "<script>alert(1)</script>");
  assert.equal(s.name.en, "<img src=x onerror=alert(2)>");
});

test("directionOf：東南西北與沒有經緯度、同一地點", () => {
  const c = CHUANMENZI.center;
  const at = (lat, lng) => parseSite({ ...site("d.example.org"), lat, lng });
  const near = (a, b) => assert.ok(Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 0.02, `${a} vs ${b}`); // 角度差（-π 與 π 是同一方向）
  near(directionOf(at(c.lat, c.lng + 1)), 0); // 東：+x
  near(directionOf(at(c.lat + 1, c.lng)), -Math.PI / 2); // 北：-z
  near(directionOf(at(c.lat, c.lng - 1)), Math.PI); // 西
  near(directionOf(at(c.lat - 1, c.lng)), Math.PI / 2); // 南：+z
  assert.equal(directionOf(parseSite(site("n.example.org"))), null);
  assert.equal(directionOf(at(c.lat, c.lng)), null, "與本站同一點，方向沒有意義");
  assert.ok(directionOf(at(22.99, 120.21)) < 0, "台南在高雄的北邊（z 為負）");
});

test("gapAngle：沒有已用方向取正北；有已用方向取最大空檔中央", () => {
  assert.equal(gapAngle([]), -Math.PI / 2);
  const a = gapAngle([0]);
  assert.ok(Math.abs(a - Math.PI) < 1e-9);
  const b = gapAngle([0, Math.PI / 2, Math.PI]);
  assert.ok(Math.abs(b - (Math.PI * 3) / 2) < 1e-9, "三個方向之間最大的空檔在 π 到 2π 之間");
});

function check(placed, label) {
  // 兩兩至少 spacing、離每個外框至少 clear、離每個航線取樣點至少 avoid、不在任何島內
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    assert.ok(distToRings(rings, p.x, p.z) >= I.clear - 1e-6, `${label}：第 ${i} 座離陸地 ${distToRings(rings, p.x, p.z).toFixed(1)} < ${I.clear}`);
    for (const [ax, az] of avoid) assert.ok(Math.hypot(ax - p.x, az - p.z) >= I.avoid - 1e-6, `${label}：第 ${i} 座壓到航線`);
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(placed[j].x - p.x, placed[j].z - p.z) >= I.spacing - 1e-6, `${label}：第 ${j}、${i} 座重疊`);
  }
}

const cities = [[25.04, 121.56], [24.15, 120.67], [22.99, 120.21], [23.57, 119.57], [22.76, 121.14], [35.68, 139.69], [24.43, 118.32], [26.21, 127.68], [23.98, 121.6], [23.48, 120.45]];
const mixed = (n) => Array.from({ length: n }, (_, i) => parseSite(i % 3 === 2 ? site(`n${i}.example.org`) : site(`c${i}.example.org`, { lat: cities[i % cities.length][0] + (i % 7) * 0.01, lng: cities[i % cities.length][1] })));

test("配置：30 座混合（許多同方向、一部分沒有經緯度）不重疊、不壓到島與航線", () => {
  const placed = layoutIslands(mixed(30), { rings, center, avoid });
  assert.equal(placed.length, 30);
  check(placed, "30 座");
  assert.ok(placed.some((p) => p.ring > 0), "同方向的有排到更外圈");
});

test("配置：200 座與 1000 座也排得開（1000 座在 5 秒內算完）", () => {
  check(layoutIslands(mixed(200), { rings, center, avoid }), "200 座");
  const t = Date.now();
  check(layoutIslands(mixed(1000), { rings, center, avoid }), "1000 座");
  assert.ok(Date.now() - t < 5000, `1000 座花了 ${Date.now() - t} ms`);
});

test("配置：先放的不受後放的影響（新增一站時既有小島不搬家），結果可重現", () => {
  const sites = mixed(12);
  const a = layoutIslands(sites.slice(0, 8), { rings, center, avoid });
  const b = layoutIslands(sites, { rings, center, avoid });
  assert.deepEqual(b.slice(0, 8), a);
  assert.deepEqual(layoutIslands(sites, { rings, center, avoid }), b);
});

test("配置：方向正確（台南在北側、屏東外海的東方在東側），沒有經緯度的補在空檔", () => {
  const north = parseSite(site("tn.example.org", { lat: 22.99, lng: 120.21 }));
  const east = parseSite(site("te.example.org", { lat: 22.63, lng: 121.5 }));
  const none = parseSite(site("nn.example.org"));
  const [a, b, c] = layoutIslands([north, east, none], { rings, center, avoid });
  assert.ok(a.z < center[1], "台南的小島在中心北側（z 較小）");
  assert.ok(b.x > center[0] && Math.abs(b.z - center[1]) < Math.abs(b.x - center[0]), "東方的小島在中心東側");
  assert.ok(Math.hypot(c.x - a.x, c.z - a.z) > I.spacing && Math.hypot(c.x - b.x, c.z - b.z) > I.spacing, "沒有經緯度的站不與其他站擠在一起");
  // 第一座沒有經緯度的站放在正北
  const [only] = layoutIslands([none], { rings, center, avoid });
  assert.ok(Math.abs(only.angle + Math.PI / 2) < 1e-9);
});

test("rayExit：中心往外的射線穿出陸地的距離為正；射線在陸地外時為 0", () => {
  assert.ok(rayExit(rings, center, 1, 0) > 20);
  assert.equal(rayExit([[[1000, 1000], [1001, 1000], [1001, 1001]]], [0, 0], -1, 0), 0);
});
