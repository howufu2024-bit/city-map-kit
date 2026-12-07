// 截圖狀態集合判定（第 5 階段計畫 3.2 節，L-182）。
// 注意：本工具的狀態集合判定為截圖正式門檻（維護者 2026-12-03 決定）；check_shots.mjs 非門檻（說明見 docs/setup/MAINTAINER.md）。
// 軟體繪製的截圖在同一份程式下也會有少數固定狀態；改後圖只要落在「對照組各自出現過的狀態」內即視為與改前相同。
// 用法：node tools/platform/check_shot_states.mjs --ctl <目錄,目錄,...> --head <目錄> --work <目錄>
// 判定每個畫面 S01 至 S15：
//   1. 改後圖的 SHA-256 在對照組任一張的雜湊集合內 → 通過（雜湊相符）。
//   2. 否則以 shot.mjs --compare 算改後圖對每張對照圖的差異像素數，取最小值 dmin 與該次最大通道差 maxd；
//      對照圖兩兩比對取內部最大差異 dint。dmin ≤ dint 且 maxd ≤ 2 → 通過；否則不通過（dint 為 0 時任何差異都不通過）。
// 全部通過 exit 0，否則 exit 1，參數錯誤 exit 2。
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOT = join(HERE, "shot.mjs");
export const SCREENS = Array.from({ length: 15 }, (_, i) => `S${String(i + 1).padStart(2, "0")}`);
export const MAX_CHANNEL_DIFF = 2;

// 純判定函式：ctlHashes 為對照組該畫面全部雜湊；dmin、maxd 為改後圖對對照圖的最小差異像素數與該次最大通道差；dint 為對照組內部最大差異像素數。
export function judgeStates({ ctlHashes, headHash, dmin, maxd, dint }) {
  if (ctlHashes.includes(headHash)) return { pass: true, kind: "hash", text: "通過（雜湊相符）" };
  if (dmin === null || dmin === undefined) return { pass: false, kind: "fail", text: "不通過：雜湊不在對照組且無法比對（缺圖或尺寸不同）" };
  const inner = dint ?? 0;
  if (maxd > MAX_CHANNEL_DIFF) return { pass: false, kind: "fail", text: `不通過：最大通道差 ${maxd} 超過 ${MAX_CHANNEL_DIFF}（dmin ${dmin}、dint ${inner}）` };
  if (dmin > inner) return { pass: false, kind: "fail", text: `不通過：差異 dmin ${dmin} 大於對照組內部最大差異 dint ${inner}` };
  return { pass: true, kind: "diff", text: `通過（差異 d ${dmin} ≤ 內部最大 dint ${inner}）` };
}

const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

// 呼叫 shot.mjs --compare：A、B 兩個目錄各只放需要比的畫面，回傳 { 檔名: {diff, maxd, size, missing} }。
function compareDirs(dirA, dirB, work, tag) {
  mkdirSync(work, { recursive: true });
  const report = join(work, `report-${tag}.json`);
  const r = spawnSync(process.execPath, [SHOT, "--compare", dirA, dirB, "--diff", join(work, `diff-${tag}`), "--report", report], { encoding: "utf8" });
  if (!existsSync(report)) throw new Error(`shot.mjs --compare 沒有產生報告（exit ${r.status}）：${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
  return JSON.parse(readFileSync(report, "utf8"));
}

export function checkStates({ ctl, head, work }) {
  const results = [];
  const ctlHashes = {}, headHashes = {};
  for (const s of SCREENS) {
    ctlHashes[s] = [];
    for (const d of ctl) { const p = join(d, `${s}.png`); if (existsSync(p)) ctlHashes[s].push(sha(p)); }
    const hp = join(head, `${s}.png`);
    headHashes[s] = existsSync(hp) ? sha(hp) : null;
  }
  const need = SCREENS.filter((s) => headHashes[s] && ctlHashes[s].length && !ctlHashes[s].includes(headHashes[s]));
  const verdict = {};
  for (const s of SCREENS) {
    if (!headHashes[s]) verdict[s] = { pass: false, kind: "fail", text: "不通過：改後缺圖" };
    else if (!ctlHashes[s].length) verdict[s] = { pass: false, kind: "fail", text: "不通過：對照組缺圖" };
    else if (ctlHashes[s].includes(headHashes[s])) verdict[s] = judgeStates({ ctlHashes: ctlHashes[s], headHash: headHashes[s] });
  }
  if (need.length) {
    // 只對雜湊不在集合內的畫面做像素比對：把需要的 PNG 複製到暫存目錄再交給 shot.mjs。
    rmSync(work, { recursive: true, force: true });
    const sub = (name, dir) => { const d = join(work, "sub", name); mkdirSync(d, { recursive: true }); for (const s of need) if (existsSync(join(dir, `${s}.png`))) copyFileSync(join(dir, `${s}.png`), join(d, `${s}.png`)); return d; };
    const headSub = sub("head", head);
    const ctlSubs = ctl.map((d, i) => sub(`ctl${i}`, d));
    const dmin = {}, maxdAt = {}, dint = {};
    for (const s of need) { dint[s] = 0; dmin[s] = null; maxdAt[s] = 0; }
    ctlSubs.forEach((cd, i) => {
      let rep;
      try { rep = compareDirs(headSub, cd, work, `head-ctl${i}`); } catch (e) { console.error(e.message); process.exit(2); }
      for (const s of need) {
        const r = rep[`${s}.png`];
        if (!r || r.missing || r.size === false) continue;
        if (dmin[s] === null || r.diff < dmin[s]) { dmin[s] = r.diff; maxdAt[s] = r.maxd; }
      }
    });
    for (let i = 0; i < ctlSubs.length; i++) for (let j = i + 1; j < ctlSubs.length; j++) {
      let rep;
      try { rep = compareDirs(ctlSubs[i], ctlSubs[j], work, `ctl${i}-ctl${j}`); } catch (e) { console.error(e.message); process.exit(2); }
      for (const s of need) { const r = rep[`${s}.png`]; if (r && !r.missing && r.size !== false && r.diff > dint[s]) dint[s] = r.diff; }
    }
    for (const s of need) verdict[s] = judgeStates({ ctlHashes: ctlHashes[s], headHash: headHashes[s], dmin: dmin[s], maxd: maxdAt[s], dint: dint[s] });
  }
  for (const s of SCREENS) results.push({ screen: s, ...verdict[s] });
  return results;
}

function main(argv) {
  const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1]; };
  const ctl = (arg("--ctl") || "").split(",").filter(Boolean).map((p) => resolve(p));
  const head = arg("--head"), work = arg("--work");
  if (!ctl.length || !head || !work) { console.error("用法：--ctl <目錄,目錄,...> --head <目錄> --work <目錄>"); return 2; }
  const results = checkStates({ ctl, head: resolve(head), work: resolve(work) });
  mkdirSync(resolve(work), { recursive: true });
  writeFileSync(join(resolve(work), "states.json"), JSON.stringify(results, null, 2));
  for (const r of results) console.log(`${r.screen}\t${r.text}`);
  const bad = results.filter((r) => !r.pass).length;
  console.log(bad ? `不通過 ${bad} 張` : `全部 ${results.length} 張通過`);
  return bad ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
