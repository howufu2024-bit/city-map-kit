// 機場與船隻資料的通用化（web/js/vessel-data.js）：高雄的輸出必須與改前（commit 3959d51）逐欄相同，新功能（多機場、跑道方位、資料航線）另測。
// 用法：node --test tools/geo/test_vessel_data.mjs
// 改前的 web/js 以 git archive 解到暫存目錄，與工作目錄的版本各自匯入比對（公開 repo 沒有私人歷史時整檔略過，與 test_city_strings 相同）。
import realTest from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireExternal } from "../platform/local_paths.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BASE = "3959d51";
const hasBase = spawnSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: ROOT, stdio: "ignore" }).status === 0;
if (!hasBase) {
  const msg = `改前基準 commit ${BASE} 不存在於此 repo（公開 repo 不含私人歷史），整檔略過`;
  if (requireExternal()) throw new Error(msg + "；KHMAP_REQUIRE_EXTERNAL=1 時不得略過");
  console.log("skip：" + msg + "（設 KHMAP_REQUIRE_EXTERNAL=1 可改為失敗）");
}
const test = hasBase ? realTest : () => {};

const tmp = mkdtempSync(join(tmpdir(), "vessel-data-"));
const oldTree = join(tmp, "old");
let OLD = null;
if (hasBase) {
  mkdirSync(oldTree);
  // 不經 shell：git archive 的輸出直接餵給解壓目錄內的 tar（不帶 Windows 磁碟機代號的路徑，GNU tar 會把 C: 當成遠端主機）
  const ar = spawnSync("git", ["archive", "--format=tar", BASE, "web/js"], { cwd: ROOT, maxBuffer: 1 << 28 });
  assert.equal(ar.status, 0, String(ar.stderr));
  const ex = spawnSync("tar", ["-x"], { cwd: oldTree, input: ar.stdout });
  assert.equal(ex.status, 0, String(ex.stderr));
  OLD = await import(pathToFileURL(join(oldTree, "web/js/vessel-data.js")).href);
}
const NEW = await import(new URL("../../web/js/vessel-data.js", import.meta.url).href);
const scene = JSON.parse(readFileSync(ROOT + "data/geo/scene.json", "utf8"));
const decor = JSON.parse(readFileSync(ROOT + "data/geo/decor.json", "utf8"));
const norm = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x === Infinity ? "__Inf__" : x)));

test("高雄：checkRoutes、buildRoutes、BOATS 與改前逐欄相同", () => {
  assert.deepEqual(norm(NEW.checkRoutes(scene)), norm(OLD.checkRoutes(scene)));
  assert.deepEqual(norm(NEW.buildRoutes()), norm(OLD.buildRoutes()));
  assert.deepEqual(norm(NEW.ROUTES), norm(OLD.ROUTES));
  assert.deepEqual(norm(NEW.buildBoats()), norm(OLD.BOATS));
  // 高雄的 decor.json 沒有資料航線與資料船隻鍵：傳入 decor 的對應欄位（undefined）時結果仍相同
  assert.equal(decor.vessel_routes, undefined);
  assert.equal(decor.vessel_boats, undefined);
  assert.deepEqual(norm(NEW.buildRoutes(decor.vessel_routes)), norm(OLD.buildRoutes()));
  assert.equal(NEW.buildBoats(decor.vessel_boats), NEW.BOATS);
});

test("高雄：方位 90 度時 airportLayout 與舊版逐欄相同，rel 在格點上輸出相同", () => {
  const a = OLD.airportLayout(scene);
  const b = NEW.airportLayout(scene);
  for (const k of ["isl", "cx", "cz", "half", "width", "lane"]) assert.equal(b[k], a[k], k);
  assert.deepEqual(b.keepout, a.keepout);
  assert.equal(b.heading, 90);
  assert.equal(b.yawOff, 0);
  assert.equal(b.k, 1);
  for (let u = -16; u <= 16; u += 2.5) for (let v = -6; v <= 6; v += 1.5) assert.deepEqual(b.rel(u, v), a.rel(u, v));
  const all = NEW.airportLayouts(scene);
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].keepout, a.keepout);
});

test("高雄：飛機路徑（含每個取樣點與占用跑道區間）與改前逐欄相同", () => {
  assert.deepEqual(norm(NEW.buildPlanePath()), norm(OLD.buildPlanePath()));
  assert.deepEqual(norm(NEW.PLANE_CONTROLS), norm(OLD.PLANE_CONTROLS));
});

test("高雄：keepout 的消費端（裝飾清單篩選）得到與改前相同的清空結果", () => {
  const old = OLD.airportLayout(scene).keepout;
  // engine/decor.js 的篩選條件（單一範圍物件）
  const out = ([x, z]) => x >= old.x0 && x <= old.x1 && z >= old.z0 && z <= old.z1;
  const expected = { houses: decor.houses.filter((h) => !out(h)), trees: decor.trees.filter((t) => !out(t)), props: decor.props.filter((q) => !out(q)) };
  const got = NEW.clearKeepout(decor, NEW.airportLayouts(scene).map((l) => l.keepout));
  assert.deepEqual(got.houses, expected.houses);
  assert.deepEqual(got.trees, expected.trees);
  assert.deepEqual(got.props, expected.props);
  assert.ok(decor.houses.length > got.houses.length, "高雄的機場範圍內確實有被清掉的房子");
  // 沒有任何範圍時原物件回傳
  assert.equal(NEW.clearKeepout(decor, []), decor);
  // 引擎端（decor.js、boot.js）仍只收單一範圍物件，這一步不改它們
  const decorSrc = readFileSync(ROOT + "web/js/engine/decor.js", "utf8");
  assert.match(decorSrc, /x >= keepout\.x0 && x <= keepout\.x1 && z >= keepout\.z0 && z <= keepout\.z1/);
  const travelSrc = readFileSync(ROOT + "web/js/modules/travel.js", "utf8");
  assert.match(travelSrc, /keepout: boxes\.length \? boxes\[0\] : \[\]/);
  assert.match(travelSrc, /if \(CITY\.features\?\.vessels\) ctx\.views\.airport = \(\) => \[vessels\.layout\.cx, vessels\.layout\.cz, 38\]/);
});

const cfg = (over) => ({ lat: 22.5764, lng: 120.3529, district: "小港區", runwayLen: 28, runwayWidth: 1.7, taxiOffset: 1.7, keepoutPad: 1.6, ...over });

test("跑道方位 30 度：跑道端點、右手邊方向與外接框正確", () => {
  const L = NEW.airportLayouts(scene, [cfg({ heading_deg: 30, runwayLen: 15.8, runwayWidth: 0.9, taxiOffset: 1.0, keepoutPad: 1.0 })])[0];
  const [nx, nz] = L.rel(L.half, 0);
  const [sx, sz] = L.rel(-L.half, 0);
  // 跑道全長
  assert.ok(Math.abs(Math.hypot(nx - sx, nz - sz) - 15.8) < 1e-9);
  // 方位角（正北 0、順時針）：atan2(東分量, 北分量)
  const bearing = (Math.atan2(nx - sx, -(nz - sz)) * 180) / Math.PI;
  assert.ok(Math.abs(bearing - 30) < 1e-9, `方位 ${bearing}`);
  // 跑道中心不動、v 軸在跑道右手邊（方位 30 度時指向東南）
  assert.deepEqual(L.rel(0, 0), [L.cx, L.cz]);
  const [rx, rz] = L.rel(0, 1);
  assert.ok(rx > L.cx && rz > L.cz, "右手邊朝東南");
  assert.ok(Math.abs(Math.hypot(rx - L.cx, rz - L.cz) - 1) < 1e-9);
  // 外接框包住旋轉後矩形的四個角，且比同尺寸東西向的框大
  const u0 = -L.half - 1.0 - 1.5;
  const u1 = L.half + 1.0;
  const v0 = -0.9 / 2 - 1.0;
  const v1 = 1.0 + 2.2;
  for (const [u, v] of [[u0, v0], [u1, v0], [u1, v1], [u0, v1]]) {
    const [x, z] = L.rel(u, v);
    assert.ok(x >= L.keepout.x0 - 1e-9 && x <= L.keepout.x1 + 1e-9 && z >= L.keepout.z0 - 1e-9 && z <= L.keepout.z1 + 1e-9);
  }
  assert.equal(Number((L.yawOff).toFixed(9)), Number((Math.PI / 2 - Math.PI / 6).toFixed(9)));
  // 方位 0（正北）：跑道沿 -z，方位 180：沿 +z
  const N = NEW.airportLayouts(scene, [cfg({ heading_deg: 0 })])[0];
  const [n0x, n0z] = N.rel(10, 0);
  assert.ok(Math.abs(n0x - N.cx) < 1e-9 && n0z < N.cz);
  const S = NEW.airportLayouts(scene, [cfg({ heading_deg: 180 })])[0];
  assert.ok(S.rel(10, 0)[1] > S.cz);
});

test("多座機場：每座各自的島、方位、架數；全部範圍都被清掉", () => {
  const cfgs = [cfg({ id: "a", heading_deg: 30, planes: 1 }), cfg({ id: "b", district: "旗津區", lat: 22.6, lng: 120.27, heading_deg: 90, planes: 2 })];
  const ls = NEW.airportLayouts(scene, cfgs);
  assert.equal(ls.length, 2);
  assert.deepEqual(ls.map((l) => l.id), ["a", "b"]);
  assert.deepEqual(ls.map((l) => l.planes), [1, 2]);
  assert.notEqual(ls[0].isl, ls[1].isl);
  assert.equal(ls[1].yawOff, 0);
  const boxes = ls.map((l) => l.keepout);
  const cleared = NEW.clearKeepout(decor, boxes);
  const inBox = (b, [x, z]) => x >= b.x0 && x <= b.x1 && z >= b.z0 && z <= b.z1;
  for (const key of ["houses", "trees", "props"]) {
    assert.ok(cleared[key].every((p) => !boxes.some((b) => inBox(b, p))), key);
    assert.equal(cleared[key].length, decor[key].filter((p) => !boxes.some((b) => inBox(b, p))).length, key);
  }
  // 沒設 planes 時用全域預設
  assert.equal(NEW.airportLayouts(scene, [cfg({})])[0].planes, 2);
  assert.deepEqual(NEW.airportLayouts(scene, []), []);
});

test("飛機路徑依跑道長度等比縮放（水平座標），基準長度不變", () => {
  const base = NEW.buildPlanePath(18, cfg({}));
  assert.deepEqual(norm(base), norm(OLD.buildPlanePath()));
  const small = NEW.buildPlanePath(18, cfg({ runwayLen: 14, runwayWidth: 0.9 }));
  const maxX = (p) => Math.max(...p.rows.map((r) => Math.abs(r.x)));
  const maxZ = (p) => Math.max(...p.rows.map((r) => Math.abs(r.z)));
  assert.ok(Math.abs(maxX(small) / maxX(base) - 0.5) < 0.02);
  assert.ok(Math.abs(maxZ(small) / maxZ(base) - 0.5) < 0.02);
  // 高度不縮放
  const maxY = (p) => Math.max(...p.rows.map((r) => r.y));
  assert.ok(Math.abs(maxY(small) - maxY(base)) < 1e-9);
  assert.ok(small.runway.length >= 2, "仍有起飛與降落兩段占用跑道的區間");
});

test("資料航線與資料船隻優先於內建；資料不合格時回到內建", () => {
  const data = { x1: { loop: false, port: "甲港", portEn: "Port A", pts: [[0, 0], [10, 0], [20, 5]] }, x2: { loop: true, port: "乙港", portEn: "Port B", pts: [[0, 10], [5, 14], [10, 10], [5, 6]] } };
  const r = NEW.buildRoutes(data);
  assert.deepEqual(Object.keys(r), ["x1", "x2"]);
  assert.equal(r.x1.port, "甲港");
  assert.equal(r.x1.closed, false);
  assert.equal(r.x2.closed, true);
  assert.ok(r.x1.pts.length > 100 && r.x1.len > 20);
  // 沒有內建的航線 id 混進來
  for (const id of Object.keys(NEW.ROUTES)) assert.equal(r[id], undefined, id);
  for (const bad of [null, undefined, {}, [], "x", { y: { pts: [[0, 0]] } }, { y: { pts: "ab" } }, { y: { pts: [[0, 0], [NaN, 1]] } }, { ...data, bad: { pts: [] } }]) {
    assert.deepEqual(Object.keys(NEW.buildRoutes(bad)), Object.keys(NEW.ROUTES), JSON.stringify(bad));
  }
  const boats = [{ id: "b1", kind: "ferry", route: "x1", speed: 1.3, phase: 0, name: ["渡輪", "Ferry"] }];
  assert.equal(NEW.buildBoats(boats), boats);
  for (const bad of [null, undefined, [], {}, "x"]) assert.equal(NEW.buildBoats(bad), NEW.BOATS);
  // 資料航線也能做岸線檢查（沿用 checkRoutes）
  const chk = NEW.checkRoutes(scene, r);
  assert.deepEqual(chk.map((c) => c.id), ["x1", "x2"]);
});

test("airportConfigs：沒有 airports 時由舊格式 airport 組成單元素陣列", () => {
  const c = NEW.airportConfigs();
  assert.equal(c.length, 1);
  assert.equal(c[0].district, "小港區");
});
