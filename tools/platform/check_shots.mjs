// 依第 4 階段計畫 6.1 第 3 點（第 2 階段計畫附錄 A 標準）判定 shot.mjs --compare 的報告。
// 注意：本工具為單輪雜訊容差，非門檻，僅供參考；正式門檻是 check_shot_states.mjs（說明見 docs/setup/MAINTAINER.md）。
// 用法：node tools/platform/check_shots.mjs --report <report.json> --noise <noise.json>
//   S01、S02、S04 至 S09、S11 至 S15：差異像素 0
//   S03：差異像素 <= max(noise 的 S03, 101)，最大通道差 <= 2
//   S10：差異像素 <= max(noise 的 S10, 995)，最大通道差 <= 2
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const IDS = Array.from({ length: 15 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
export const TOLERANT = { S03: { floor: 101, maxd: 2 }, S10: { floor: 995, maxd: 2 } };

// 回傳 [{ id, ok, reason }]
export function judge(report, noise) {
  return IDS.map((id) => {
    const r = report[`${id}.png`];
    if (!r) return { id, ok: false, reason: "報告缺少此畫面" };
    if (r.missing) return { id, ok: false, reason: "比對目錄缺少此畫面" };
    if (r.size === false) return { id, ok: false, reason: "尺寸不同" };
    const tol = TOLERANT[id];
    if (!tol) return r.diff === 0 ? { id, ok: true } : { id, ok: false, reason: `差異像素 ${r.diff}，要求 0` };
    const n0 = noise?.[`${id}.png`]?.diff ?? 0;
    const limit = Math.max(n0, tol.floor);
    if (r.diff > limit) return { id, ok: false, reason: `差異像素 ${r.diff}，上限 ${limit}` };
    if ((r.maxd ?? 0) > tol.maxd) return { id, ok: false, reason: `最大通道差 ${r.maxd}，上限 ${tol.maxd}` };
    return { id, ok: true };
  });
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const rf = arg("--report"), nf = arg("--noise");
  if (!rf || !nf) { console.error("用法：--report <報告.json> --noise <雜訊報告.json>"); process.exit(2); }
  const results = judge(JSON.parse(readFileSync(rf, "utf8")), JSON.parse(readFileSync(nf, "utf8")));
  for (const r of results) console.log(`${r.id}\t${r.ok ? "通過" : "不通過：" + r.reason}`);
  const bad = results.filter((r) => !r.ok).length;
  console.log(bad ? `截圖比對不通過：${bad} 張` : "截圖比對通過：15 張");
  process.exit(bad ? 1 : 0);
}
