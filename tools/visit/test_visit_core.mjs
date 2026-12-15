// 串門子小島的純計算測試（web/js/visit-core.js）：前端再驗證、方向、配置。
// 用法：node --test tools/visit/test_visit_core.mjs
// 配置用真實的 data/geo/scene.json 外框與 vessel-data.js 的船隻航線，檢查 30 座與 200 座時不互相重疊、不壓到現有島與航線。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanText, parseSite, parseStatus, directionOf, gapAngle, layoutIslands, distToRings, rayExit, isAvoidUi } from "../../web/js/visit-core.js";
import { buildRoutes } from "../../web/js/vessel-data.js";
import { CHUANMENZI } from "../../web/js/config.js";
import { CITY } from "../../web/js/city.js";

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
  // 只計排版本身；check 逐點比對航線（1000 × 2000 餘點）不計入，避免機器忙時被檢查本身拖過門檻
  const t = Date.now();
  const placed = layoutIslands(mixed(1000), { rings, center, avoid });
  const ms = Date.now() - t;
  check(placed, "1000 座");
  assert.ok(ms < 5000, `1000 座花了 ${ms} ms`);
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

// ══ 步驟 7c（馬祖內容擴充 5.4 節）：群島版型的本站位置、中心在群島外時以凸包求外緣 ══
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { archipelagoCenter, convexHull } from "../../web/js/visit-core.js";
import { toWorld as realToWorld } from "../../web/js/vessel-data.js";
import { requireExternal } from "../platform/local_paths.mjs";

const directory = JSON.parse(readFileSync(root + "tools/visit/fixtures/directory-sites.json", "utf8")).sites.map(parseSite);
const matsuScene = JSON.parse(readFileSync(root + "cities/matsu/data/geo/scene.json", "utf8"));
const matsuCfg = JSON.parse(readFileSync(root + "cities/matsu/city.config.json", "utf8"));
const matsuSite = JSON.parse(readFileSync(root + "cities/matsu/site.config.json", "utf8"));
const matsuGeo = matsuSite.card.center;
const kaohsiung = { lat: 22.63, lng: 120.3 }; // 根目錄 site.config.json 的 card.center
// 與 web/js/vessel-data.js 的 toWorld 同公式，原點換成馬祖（測試環境載入的 config 是高雄的原點）
const toWorldAt = (origin) => (lat, lng, xf) => {
  const x = ((lng - origin[1]) * Math.cos((origin[0] * Math.PI) / 180) * 111320) / 100;
  const z = (-(lat - origin[0]) * 110574) / 100;
  return [(x - xf.origin[0]) * xf.scale + xf.offset[0], (z - xf.origin[1]) * xf.scale + xf.offset[1]];
};
const matsuToWorld = toWorldAt(matsuCfg.origin);
const matsuRings = [...matsuScene.islands.flatMap((d) => d.polys.map((p) => p[0])), ...(matsuScene.satellites ?? []).map((s) => s.rings[0])];
const inHull = (hull, [x, z]) => {
  let inside = true;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) inside = false;
  }
  return inside;
};

test("測試用的 toWorld 公式在高雄原點下與 vessel-data.js 的 toWorld 結果相同", () => {
  const xf = { origin: [3, -4], scale: 0.5, offset: [10, 20] };
  assert.deepEqual(toWorldAt(CITY.origin)(22.7, 120.4, xf), realToWorld(22.7, 120.4, xf));
});

test("archipelagoCenter：馬祖本站名片座標取在南竿鄉浮島的世界座標，不是 core.center", () => {
  const c = archipelagoCenter(matsuScene.islands, matsuGeo, matsuToWorld);
  assert.ok(c && Number.isFinite(c[0]) && Number.isFinite(c[1]));
  const nan = matsuScene.islands.find((d) => d.name === "南竿鄉");
  assert.deepEqual(c, matsuToWorld(matsuGeo.lat, matsuGeo.lng, nan.xform), "用南竿鄉的 xform 換算");
  assert.notDeepEqual(c, matsuScene.core.center);
  assert.ok(Math.hypot(c[0] - matsuScene.core.center[0], c[1] - matsuScene.core.center[1]) > 20, "core.center 離本站很遠");
  // 座標落在某浮島島面內時直接取該島（北竿的機場附近）
  const beigan = matsuScene.islands.find((d) => d.name === "北竿鄉");
  const inBeigan = archipelagoCenter(matsuScene.islands, { lat: 26.2242, lng: 120.0028 }, matsuToWorld);
  assert.deepEqual(inBeigan, matsuToWorld(26.2242, 120.0028, beigan.xform));
  assert.equal(archipelagoCenter([], matsuGeo, matsuToWorld), null);
});

test("convexHull：方形加內部點、共線點", () => {
  const h = convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [5, 0], [2, 3]]);
  assert.equal(h.length, 4);
  assert.deepEqual(convexHull([[1, 1], [2, 2]]), [[1, 1], [2, 2]]);
});

test("馬祖：高雄站的小島在全部島外框的凸包外、南邊（z 大於莒光鄉最南的點）、離島外框至少 clear", () => {
  const center = archipelagoCenter(matsuScene.islands, matsuGeo, matsuToWorld);
  const hull = convexHull(matsuRings.flat());
  const juguang = matsuScene.islands.find((d) => d.name === "莒光鄉");
  const juguangMaxZ = Math.max(...juguang.polys.flatMap((p) => p[0].map((q) => q[1])));
  const kh = parseSite({ ...site("kh.example.org"), ...kaohsiung });
  const [p] = layoutIslands([kh], { rings: matsuRings, center, avoid: [], geo: matsuGeo });
  assert.ok(!inHull(hull, [p.x, p.z]), "在凸包外");
  assert.ok(p.z > juguangMaxZ, `z ${p.z.toFixed(1)} 應大於莒光鄉最南 ${juguangMaxZ.toFixed(1)}`);
  assert.ok(distToRings(matsuRings, p.x, p.z) >= I.clear - 1e-6);
  // 名冊現況（高雄、測試站 A、B；馬祖自己與本站同一點不算方向）：全部不重疊、離島外框至少 clear
  const placed = layoutIslands(directory, { rings: matsuRings, center, avoid: [], geo: matsuGeo });
  assert.equal(placed.length, 4);
  for (let i = 0; i < placed.length; i++) {
    assert.ok(distToRings(matsuRings, placed[i].x, placed[i].z) >= I.clear - 1e-6, `第 ${i} 座離島外框`);
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(placed[i].x - placed[j].x, placed[i].z - placed[j].z) >= I.spacing - 1e-6, `第 ${i}、${j} 座重疊`);
  }
  const khPlaced = placed[3];
  assert.ok(khPlaced.z > juguangMaxZ, "名冊裡的高雄站也在南邊");
});

test("凸包：中心在兩座島之間的水道（射線一座島都碰不到）時，小島放在凸包外緣之外，不塞進水道", () => {
  const rings = [[[0, 0], [10, 0], [10, 30], [0, 30]], [[40, 0], [50, 0], [50, 30], [40, 30]]];
  const center = [25, 15];
  const north = parseSite({ ...site("n.example.org"), lat: 30, lng: 120 });
  const geo = { lat: 29, lng: 120 }; // 對方在正北
  const [p] = layoutIslands([north], { rings, center, avoid: [], geo });
  assert.ok(p.z < 0, `應在凸包（z 0 至 30）北緣之外，實際 z ${p.z}`);
  assert.ok(distToRings(rings, p.x, p.z) >= I.clear - 1e-6);
});

// ── 高雄恆等：改前（commit 3959d51）的 visit-core.js 與現在的版本，對同一批站與方向輸出完全相同 ──
const BASE = "3959d51";
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: root, stdio: "ignore" }).status === 0;
if (!hasBase) {
  const msg = `改前基準 commit ${BASE} 不存在於此 repo（公開 repo 不含私人歷史），高雄恆等測試略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg);
}
test("高雄恆等：未改動的函式（方向、空檔、射線、距離、解析）與改前輸出相同", { skip: !hasBase }, async () => {
  const tmp = mkdtempSync(join(tmpdir(), "visit-core-"));
  mkdirSync(join(tmp, "old"));
  const ar = spawnSync("git", ["archive", "--format=tar", BASE, "web/js"], { cwd: root, maxBuffer: 1 << 28 });
  assert.equal(ar.status, 0, String(ar.stderr));
  assert.equal(spawnSync("tar", ["-x"], { cwd: join(tmp, "old"), input: ar.stdout }).status, 0);
  const OLD = await import(pathToFileURL(join(tmp, "old", "web/js/visit-core.js")).href);
  // D9 步驟 2 起 layoutIslands 的位置刻意改變（小島移到整個島群凸包外、放大），不再與改前比對位置；其餘函式仍須逐項相同
  const sweep = Array.from({ length: 72 }, (_, i) => parseSite({ ...site(`s${i}.example.org`), lat: CHUANMENZI.center.lat + 2 * Math.sin((i * 5 * Math.PI) / 180), lng: CHUANMENZI.center.lng + 2 * Math.cos((i * 5 * Math.PI) / 180) }));
  for (const s of [...sweep, ...directory, ...mixed(30)]) {
    assert.equal(directionOf(s), OLD.directionOf(s), s.url);
    assert.deepEqual(parseSite({ site_url: s.url, name: s.name, lat: s.lat, lng: s.lng }), OLD.parseSite({ site_url: s.url, name: s.name, lat: s.lat, lng: s.lng }));
  }
  const angles = sweep.map((s) => directionOf(s));
  assert.equal(gapAngle(angles), OLD.gapAngle(angles));
  assert.equal(rayExit(rings, center, 1, 0), OLD.rayExit(rings, center, 1, 0));
  assert.equal(distToRings(rings, 5, 5), OLD.distToRings(rings, 5, 5));
  for (const f of ["directionOf", "gapAngle", "rayExit", "distToRings", "parseSite", "parseStatus", "cleanText", "siteName", "siteCity"]) assert.equal(typeof OLD[f], typeof (await import("../../web/js/visit-core.js"))[f], f);
});

// ══ D9 步驟 2：小島移到整個島群凸包外、放大、限制在全景畫面內 ══
import { sceneRadius, islandScale, scaleIsland, polyContains } from "../../web/js/visit-core.js";

const khHull = convexHull(rings.flat());
const khR = sceneRadius(rings);
const mzR = sceneRadius(matsuRings);
const hullDist = (hull, p) => (polyContains(hull, p[0], p[1]) ? -distToRings([hull], p[0], p[1]) : distToRings([hull], p[0], p[1]));
const toward = (c, p) => Math.atan2(p.z - c[1], p.x - c[0]);
const angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

test("放大：倍率隨場景尺寸，不小於 scaleMin、不大於 scaleMax；scaleIsland 同乘各項尺寸", () => {
  const sKh = islandScale(khR);
  assert.ok(sKh > 1.5 && sKh <= I.scaleMax, `高雄倍率 ${sKh}`);
  assert.equal(islandScale(mzR), I.scaleMin, "馬祖場景小，取下限 scaleMin");
  assert.equal(I.scaleMin, 1.3);
  assert.equal(islandScale(1e6), I.scaleMax);
  assert.equal(islandScale(0), I.scaleMin);
  const sc = scaleIsland(I, sKh);
  for (const k of ["radius", "spacing", "clear", "avoid", "hit"]) assert.ok(Math.abs(sc[k] - I[k] * sKh) < 1e-9, k);
  assert.equal(sc.hitPx, I.hitPx);
  assert.equal(sc.gapK, I.gapK);
});

test("凸包外：高雄與馬祖，名冊現況與 30 座混合，全部在凸包外且離凸包邊至少 radius + gapK × 場景尺寸、離島外框至少 clear", () => {
  for (const [name, rs, c, geo, R, sites] of [["高雄", rings, center, undefined, khR, [...directory, ...mixed(30)]], ["馬祖", matsuRings, archipelagoCenter(matsuScene.islands, matsuGeo, matsuToWorld), matsuGeo, mzR, directory]]) {
    const hull = convexHull(rs.flat());
    const isl = scaleIsland(I, islandScale(R));
    const placed = layoutIslands(sites, { rings: rs, center: c, avoid: name === "高雄" ? avoid : [], island: isl, geo });
    for (const [i, p] of placed.entries()) {
      assert.equal(p.fit, "full", `${name} 第 ${i} 座`);
      const g = hullDist(hull, [p.x, p.z]);
      assert.ok(g >= isl.radius + I.gapK * R - 1e-6, `${name} 第 ${i} 座離凸包 ${g.toFixed(2)}`);
      assert.ok(distToRings(rs, p.x, p.z) >= isl.clear - 1e-6);
      for (let j = 0; j < i; j++) assert.ok(Math.hypot(placed[j].x - p.x, placed[j].z - p.z) >= isl.spacing - 1e-6, `${name} 第 ${j}、${i} 座重疊`);
    }
  }
});

test("凸包外：島與島之間的凹口不算外圍（高雄北方的小島不落在海線島與大岡山島之間）", () => {
  const mz = parseSite({ ...site("mz.example.org"), lat: 26.1281, lng: 119.9414 });
  const isl = scaleIsland(I, islandScale(khR));
  const [p] = layoutIslands([mz], { rings, center, avoid, island: isl });
  assert.ok(hullDist(khHull, [p.x, p.z]) >= isl.radius + I.gapK * khR - 1e-6);
  assert.ok(angDiff(toward(center, p), p.dir) < 1e-9, "沒有畫面限制時方向不偏離");
});

// 畫面：以世界座標的軸對齊矩形當作 frame（visit.js 實際用的是全景鏡頭的地面四邊形，介面相同：(x, z) => boolean）
const rectFrame = (x0, z0, x1, z1) => {
  const poly = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  return (x, z) => polyContains(poly, x, z);
};

test("畫面內：frame 內放得下偏好間隔時照常；放不下時沿同方向往內收（tight），仍在凸包外且至少 radius + minGapK × 場景尺寸", () => {
  const isl = scaleIsland(I, islandScale(khR));
  const north = parseSite({ ...site("n.example.org"), lat: 40, lng: CHUANMENZI.center.lng }); // 正北
  const need = isl.radius + I.gapK * khR;
  const min = isl.radius + I.minGapK * khR;
  // 畫面是正北方的一條窄帶（偏離方向就出畫面），上緣在凸包北緣外 (need + min) / 2 處：偏好間隔放不下，最小間隔放得下
  const hullTopAtCenter = center[1] - rayExit([khHull], center, 0, -1);
  const topEdge = hullTopAtCenter - (need + min) / 2;
  const frame = rectFrame(center[0] - 3, topEdge, center[0] + 3, 1e4);
  const [p] = layoutIslands([north], { rings, center, avoid: [], island: isl, frame });
  assert.equal(p.fit, "tight");
  assert.ok(frame(p.x, p.z));
  const g = hullDist(khHull, [p.x, p.z]);
  assert.ok(g >= min - 1e-6 && g < need, `離凸包 ${g.toFixed(2)}，最小 ${min.toFixed(2)}、偏好 ${need.toFixed(2)}`);
  assert.ok(angDiff(toward(center, p), p.dir) < 1e-9, "同方向");
  // 畫面放得下偏好間隔：同 fit full，位置與沒有畫面限制時相同
  const wide = rectFrame(-1e4, -1e4, 1e4, 1e4);
  assert.deepEqual(layoutIslands([north], { rings, center, avoid: [], island: isl, frame: wide }), layoutIslands([north], { rings, center, avoid: [], island: isl }));
});

test("畫面內：該方向在凸包外完全放不下時，偏離方向找最近的放得下的位置（不超過 maxDev），仍在凸包外並在畫面內", () => {
  const isl = scaleIsland(I, islandScale(khR));
  const north = parseSite({ ...site("n.example.org"), lat: 40, lng: CHUANMENZI.center.lng });
  const hullTop = Math.min(...khHull.map((q) => q[1]));
  const frame = rectFrame(-1e4, hullTop + 1, 1e4, 1e4); // 畫面上緣在凸包北緣之內：正北方沒有凸包外的位置
  const [p] = layoutIslands([north], { rings, center, avoid: [], island: isl, frame });
  assert.ok(p.fit === "full" || p.fit === "tight", p.fit);
  assert.ok(frame(p.x, p.z));
  assert.ok(hullDist(khHull, [p.x, p.z]) >= isl.radius + I.minGapK * khR - 1e-6, "在凸包外");
  const dev = angDiff(p.angle, p.dir);
  assert.ok(dev > 0.05 && dev <= I.maxDev + 1e-9, `偏離 ${dev}`);
  // 偏離方向是放得下的最小偏離：比它小的偏離一律放不下（逐步驗證 0.05 弧度內的所有更小偏離，凸包外且在畫面內的點都不存在）
  const ux = (a) => [Math.cos(a), Math.sin(a)];
  for (let d = 0; d < dev - 0.06; d += 0.05) {
    for (const sign of [1, -1]) {
      const [cx, cz] = ux(p.dir + sign * d);
      let ok = false;
      for (let r = 0; r < 600; r += 1) {
        const x = center[0] + cx * r;
        const z = center[1] + cz * r;
        if (frame(x, z) && hullDist(khHull, [x, z]) >= isl.radius + I.minGapK * khR && distToRings(rings, x, z) >= isl.clear) ok = true;
      }
      assert.ok(!ok, `偏離 ${(sign * d).toFixed(2)} 其實放得下`);
    }
  }
});

test("畫面內優先：偏離範圍內都放不下時，同方向取畫面內最遠的點（fit = frame，可在凸包內），離島外框仍至少 clear", () => {
  const isl = scaleIsland(I, islandScale(khR));
  const north = parseSite({ ...site("n.example.org"), lat: 40, lng: CHUANMENZI.center.lng });
  // 畫面只框住一小塊海面：在核心島群內部、離島外框夠遠的一塊水域（高雄港內海或同等位置）
  const c = center;
  const frame = rectFrame(c[0] - 5, c[1] - 120, c[0] + 5, c[1] - 100);
  const [p] = layoutIslands([north], { rings, center, avoid: [], island: isl, frame });
  if (p.fit === "frame") {
    assert.ok(frame(p.x, p.z));
    assert.ok(distToRings(rings, p.x, p.z) >= isl.clear - 1e-6);
  } else {
    assert.equal(p.fit, "free", "畫面內完全放不下時不限畫面");
  }
  // 畫面外完全沒有位置（frame 永遠 false）：fit = free，仍回傳位置且在凸包外
  const [q] = layoutIslands([north], { rings, center, avoid: [], island: isl, frame: () => false });
  assert.equal(q.fit, "free");
  assert.ok(hullDist(khHull, [q.x, q.z]) >= isl.radius + I.minGapK * khR - 1e-6);
});

test("畫面內：先放的不受後放的影響（有 frame 時新增一站，既有小島不搬家），結果可重現", () => {
  const isl = scaleIsland(I, islandScale(khR));
  const hullTop = Math.min(...khHull.map((q) => q[1]));
  const frame = rectFrame(-1e4, hullTop - 40, 1e4, 1e4);
  const sites = mixed(12);
  const a = layoutIslands(sites.slice(0, 7), { rings, center, avoid, island: isl, frame });
  const b = layoutIslands(sites, { rings, center, avoid, island: isl, frame });
  assert.deepEqual(b.slice(0, 7), a);
  assert.deepEqual(layoutIslands(sites, { rings, center, avoid, island: isl, frame }), b);
  for (const [i, p] of b.entries()) {
    if (p.fit !== "free" && p.fit !== "frame") assert.ok(frame(p.x, p.z), `第 ${i} 座在畫面內`);
    for (let j = 0; j < i; j++) assert.ok(Math.hypot(b[j].x - p.x, b[j].z - p.z) >= isl.spacing - 1e-6, `第 ${j}、${i} 座重疊`);
  }
});

test("放大後的小島仍避開航線取樣點（avoid 同乘倍率）", () => {
  const isl = scaleIsland(I, islandScale(khR));
  const placed = layoutIslands(mixed(30), { rings, center, avoid, island: isl });
  for (const p of placed) for (const [ax, az] of avoid) assert.ok(Math.hypot(ax - p.x, az - p.z) >= isl.avoid - 1e-6);
});

test("isAvoidUi：全螢幕遮罩與 modal 對話框不算要避讓的介面（首次造訪說明開著時小島不得被擠到畫面外）", () => {
  const W = 1440;
  const H = 900;
  // 常駐元件（品牌卡、工具列）要避讓
  assert.equal(isAvoidUi({ left: 16, top: 16, right: 360, bottom: 120 }, W, H), true);
  assert.equal(isAvoidUi({ left: 0, top: 820, right: 1440, bottom: 900 }, W, H), true);
  // 全螢幕遮罩（.help，inset: 0）不算
  assert.equal(isAvoidUi({ left: 0, top: 0, right: 1440, bottom: 900 }, W, H), false);
  // modal 對話框內的元件（說明卡、略過鈕）不算
  assert.equal(isAvoidUi({ left: 540, top: 250, right: 900, bottom: 650 }, W, H, true), false);
  // 零尺寸不算
  assert.equal(isAvoidUi({ left: 10, top: 10, right: 10, bottom: 40 }, W, H), false);
  // 寬滿版但不高的元件（底部列）仍要避讓
  assert.equal(isAvoidUi({ left: 0, top: 0, right: 1440, bottom: 400 }, W, H), true);
});
