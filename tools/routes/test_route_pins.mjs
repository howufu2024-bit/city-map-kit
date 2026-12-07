// 路線編號牌純函式測試（web/js/route-pins-core.js）：標籤、分群、遲滯、觸控範圍、清單面板定位。
// 另帶 5 個故意寫壞的版本，測試必須對它們回報失敗，否則這支測試本身無效。
// 用法：node tools/routes/test_route_pins.mjs（全過且壞版本都被抓到 exit 0，否則 exit 1）
//       node tools/routes/test_route_pins.mjs --mutant（只跑第一個壞版本，預期 exit 1）
import * as real from "../../web/js/route-pins-core.js";

const pts = (...xy) => xy.map(([x, y], i) => ({ i, x, y }));
const groups = (m) => [...new Set([...m.values()].map((L) => L.ids.join(",")))].sort();

function checks(api) {
  const bad = [];
  const eq = (name, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) bad.push(`${name}：預期 ${JSON.stringify(b)} 實得 ${JSON.stringify(a)}`);
  };
  // 標籤
  eq("標籤：兩站", api.pinLabel([1, 2]), "1・2");
  eq("標籤：連續三站以上用破折", api.pinLabel([3, 4, 5]), "3–5");
  eq("標籤：不連續", api.pinLabel([1, 2, 5, 6]), "1・2・5・6");
  eq("標籤：連續與零星混合", api.pinLabel([1, 3, 4, 5, 8]), "1・3–5・8");
  eq("標籤：亂序輸入", api.pinLabel([6, 5, 1, 2]), "1・2・5・6");
  // 分群（視覺尺寸 27 px）
  eq("相距 20 px 合併、60 px 不合併", groups(api.clusterPins(pts([100, 100], [120, 100], [200, 100]))), ["0,1", "2"]);
  eq("相距剛好 27 px 不合併", groups(api.clusterPins(pts([100, 100], [127, 100]))), ["0", "1"]);
  eq("相距 26 px 合併", groups(api.clusterPins(pts([100, 100], [126, 100]))), ["0,1"]);
  eq("x 近但 y 遠不合併", groups(api.clusterPins(pts([100, 100], [100, 160]))), ["0", "1"]);
  eq("鏈狀相連（每對 20 px）全併成一群", groups(api.clusterPins(pts([0, 0], [20, 0], [40, 0], [60, 0]))), ["0,1,2,3"]);
  const m = api.clusterPins(pts([100, 100], [110, 100], [300, 300]));
  eq("代表牌為最小站索引，偏移為群中心", [m.get(1).lead, m.get(0).dx, m.get(0).dy, m.get(0).label], [0, 5, 0, "1・2"]);
  eq("單顆牌無偏移", [m.get(2).ids.length, m.get(2).dx], [1, 0]);
  // 遲滯：原本合併的牌，距離 30 px（> 27、< 35）仍維持合併；原本分開的不會合併
  const prevMerged = new Map([[0, 0], [1, 0]]);
  eq("遲滯：已合併者 30 px 仍合併", groups(api.clusterPins(pts([100, 100], [130, 100]), prevMerged)), ["0,1"]);
  eq("遲滯：已合併者 36 px 拆開", groups(api.clusterPins(pts([100, 100], [136, 100]), prevMerged)), ["0", "1"]);
  eq("遲滯：原本分開者 30 px 不合併", groups(api.clusterPins(pts([100, 100], [130, 100]), new Map([[0, -1], [1, -2]]))), ["0", "1"]);
  // 觸控：44 px 範圍
  eq("觸控：相距 35 px 合併（視覺尺寸下不併）", [groups(api.clusterPins(pts([100, 100], [135, 100]), new Map(), true)), groups(api.clusterPins(pts([100, 100], [135, 100])))], [["0,1"], ["0", "1"]]);
  eq("觸控：相距 44 px 不合併", groups(api.clusterPins(pts([100, 100], [144, 100]), new Map(), true)), ["0", "1"]);
  {
    // 任意排列：觸控模式下，未合併的單顆牌彼此的 44 px 範圍不重疊
    let s = 7;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let t = 0; t < 30; t++) {
      const p = pts(...Array.from({ length: 10 }, () => [rnd() * 200, rnd() * 200]));
      const g = api.clusterPins(p, new Map(), true);
      const singles = [...g.values()].filter((L) => L.ids.length === 1).map((L) => p[L.lead]);
      for (let a = 0; a < singles.length; a++) for (let b = a + 1; b < singles.length; b++) {
        if (Math.abs(singles[a].x - singles[b].x) < 44 && Math.abs(singles[a].y - singles[b].y) < 44) bad.push(`觸控：單顆牌 ${singles[a].i} 與 ${singles[b].i} 的 44 px 範圍重疊`);
      }
    }
  }
  // 面板定位
  const vp = { w: 375, h: 812 };
  const size = { w: 200, h: 300 };
  const inside = (r) => r.x >= 8 && r.y >= 8 && r.x + size.w <= vp.w - 8 && r.y + size.h <= vp.h - 8;
  let r = api.placePanel({ l: 180, t: 500, r: 220, b: 524 }, size, vp, []);
  eq("定位：空間足夠時在牌上方", [r.side, inside(r), r.y + size.h <= 500], ["up", true, true]);
  r = api.placePanel({ l: 180, t: 20, r: 220, b: 44 }, size, vp, []);
  eq("定位：靠上緣改往下", [r.side, inside(r)], ["down", true]);
  r = api.placePanel({ l: 2, t: 400, r: 30, b: 424 }, size, vp, []);
  eq("定位：靠左緣時夾在可視區內", inside(r), true);
  // 工具列蓋住右上：牌在右側時，面板不可落在工具列矩形內
  const tools = { l: 300, t: 8, r: 367, b: 300 };
  r = api.placePanel({ l: 320, t: 330, r: 344, b: 354 }, size, vp, [tools]);
  eq("定位：避開右上工具列", [r.hit, r.y >= 300 || r.x + size.w <= 300 || r.x >= 367], [0, true]);
  r = api.placePanel({ l: 180, t: 330, r: 204, b: 354 }, size, vp, [{ l: 0, t: 0, r: 375, b: 300 }]);
  eq("定位：上方被整排遮擋時改往下", r.side, "down");
  return bad;
}

const mutants = {
  "螢幕距離放大 1.8 倍（該合併的沒合併）": { ...real, clusterPins: (it, pv, tc) => real.clusterPins(it.map((p, i) => ({ ...p, x: p.x * 1.8 })), pv, tc) },
  "沒有遲滯（忽略 prev）": { ...real, clusterPins: (it, pv, tc) => real.clusterPins(it, new Map(), tc) },
  "觸控也用視覺尺寸": { ...real, clusterPins: (it, pv) => real.clusterPins(it, pv, false) },
  "標籤連續三站不用破折": { ...real, pinLabel: (n) => [...n].sort((a, b) => a - b).join("・") },
  "面板不避開遮擋物": { ...real, placePanel: (a, s, v, av, g, m) => real.placePanel(a, s, v, [], g, m) },
};

if (process.argv.includes("--mutant")) {
  const f = checks(Object.values(mutants)[0]);
  console.log(`壞版本失敗 ${f.length} 項（預期大於 0，exit 1）`);
  process.exit(f.length ? 1 : 0);
}
const f = checks(real);
for (const x of f) console.log("  失敗：" + x);
console.log(f.length ? `正式版失敗 ${f.length} 項` : "正式版全部通過");
let missed = 0;
for (const [name, api] of Object.entries(mutants)) {
  const n = checks(api).length;
  console.log(`  壞版本「${name}」：抓到 ${n} 項失敗${n ? "" : "（沒抓到，測試無效）"}`);
  if (!n) missed++;
}
const ok = !f.length && !missed;
console.log(ok ? "通過" : "未通過");
process.exit(ok ? 0 : 1);
