// 驗算軌道拱橋橋面寬度夠不夠：掃過紅、橘、輕軌所有列車位置，量車廂四角相對橋面中線的橫向外突，
// 與該處橋面半寬（config.js RAIL.bridge，含急彎處加寬 wide）比較；任何一處餘裕 < RAIL.bridge.clearance（0.05）就 exit 1。
// 用法：node tools/transit/check_bridge_clearance.mjs [--print]
//   --print：另外輸出依目前掃描結果算出的 RAIL.bridge.wide 內容（貼進 web/js/config.js），並用它重算一次餘裕
// 計算與 web/js/trains.js 相同（路徑、轉向架、相鄰車廂穿插退讓），只計最近軌道取樣點在該橋上的角（轉到島上軌道的角不在橋面上）。零依賴，Node 18+。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RAIL, TRAINS } from "../../web/js/config.js";
import { scanBridgeOverhang, segmentHalf, neededEnds, bridgeKey } from "../../web/js/rail-clearance-core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const scene = JSON.parse(fs.readFileSync(path.resolve(here, "../../data/geo/scene.json"), "utf8"));
const STEP = 0.02;
const base = RAIL.bridge.width / 2;
const need = RAIL.bridge.clearance;
const flare = RAIL.bridge.flare;
const print = process.argv.includes("--print");

const scans = ["R", "O", "C"].map((line) => ({ line, ...scanBridgeOverhang(scene, line, TRAINS, STEP) }));

function evaluate(wide) {
  const opt = { base, flare, wide };
  let worst = null;
  let widenedSegs = 0;
  let totalSegs = 0;
  for (const sc of scans) {
    for (const { bridge, bins } of sc.stats) {
      bins.forEach((over, i) => {
        const half = segmentHalf(bridge, i, opt);
        totalSegs++;
        if (half > base) widenedSegs++;
        const margin = half - over;
        if (!worst || margin < worst.margin) worst = { margin, over, half, key: bridgeKey(bridge), seg: i, n: bins.length };
      });
    }
  }
  return { worst, widenedSegs, totalSegs };
}

const ref = Math.max(...scans.map((s) => s.maxOut));
console.log(`對照：全線四角離軌道中心線最大距離 ${ref.toFixed(3)}（trains.js scanCars 的 maxOut；含島上軌道，島上沒有橋面）`);
console.log(`基本橋面半寬 ${base.toFixed(3)}，要求餘裕 ${need}，加寬範圍 離橋頭 ${flare}，已設定加寬 ${Object.keys(RAIL.bridge.wide).length} 座橋`);
let r = evaluate(RAIL.bridge.wide);
const w = r.worst;
console.log(`橋面最大外突 ${w.over.toFixed(3)}（${w.key} 第 ${w.seg + 1}/${w.n} 段），該處橋面半寬 ${w.half.toFixed(3)}，餘裕 ${w.margin.toFixed(3)}；加寬段 ${r.widenedSegs}/${r.totalSegs}`);
if (print) {
  const wide = neededEnds(scans.flatMap((s) => s.stats), { base, flare, margin: need });
  console.log("\nRAIL.bridge.wide = " + JSON.stringify(wide, null, 2).replace(/\n\s+/g, " ").replace(/\{ /, "{\n  ").replace(/ \}$/, "\n}") + ";");
  const a = evaluate(wide);
  console.log(`若套用：最小餘裕 ${a.worst.margin.toFixed(3)}（外突 ${a.worst.over.toFixed(3)}，該處半寬 ${a.worst.half.toFixed(3)}）；加寬段 ${a.widenedSegs}/${a.totalSegs}`);
}
const ok = w.margin >= need - 1e-9;
console.log(ok ? `\n通過（最小餘裕 ${w.margin.toFixed(3)} ≥ ${need}）` : `\n不通過：最小餘裕 ${w.margin.toFixed(3)} < ${need}`);
process.exit(ok ? 0 : 1);
