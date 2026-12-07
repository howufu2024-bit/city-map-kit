import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { IDS, judge } from "./check_shots.mjs";

const TOOL = join(dirname(fileURLToPath(import.meta.url)), "check_shots.mjs");
const zero = () => Object.fromEntries(IDS.map((id) => [`${id}.png`, { size: true, diff: 0, big: 0, maxd: 0, bbox: null }]));
const run = (report, noise) => {
  const d = mkdtempSync(join(tmpdir(), "cs-"));
  try {
    writeFileSync(join(d, "r.json"), JSON.stringify(report));
    writeFileSync(join(d, "n.json"), JSON.stringify(noise));
    return spawnSync(process.execPath, [TOOL, "--report", join(d, "r.json"), "--noise", join(d, "n.json")], { encoding: "utf8" });
  } finally { rmSync(d, { recursive: true, force: true }); }
};

test("全部 0 差異：exit 0", () => {
  assert.equal(run(zero(), zero()).status, 0);
});

test("S01 差 1 像素：exit 1", () => {
  const r = zero(); r["S01.png"] = { size: true, diff: 1, big: 0, maxd: 1, bbox: [0, 0, 0, 0] };
  const res = run(r, zero());
  assert.equal(res.status, 1);
  assert.match(res.stdout, /S01\t不通過/);
});

test("S03 差 101 像素、通道差 2：exit 0；差 102：exit 1；通道差 3：exit 1", () => {
  const mk = (diff, maxd) => { const r = zero(); r["S03.png"] = { size: true, diff, big: 0, maxd, bbox: [0, 0, 1, 1] }; return r; };
  assert.equal(run(mk(101, 2), zero()).status, 0);
  assert.equal(run(mk(102, 2), zero()).status, 1);
  assert.equal(run(mk(101, 3), zero()).status, 1);
});

test("S10 上限取 max(雜訊, 995)", () => {
  const mk = (diff) => { const r = zero(); r["S10.png"] = { size: true, diff, big: 0, maxd: 2, bbox: [0, 0, 1, 1] }; return r; };
  assert.equal(run(mk(995), zero()).status, 0);
  assert.equal(run(mk(996), zero()).status, 1);
  const n = zero(); n["S10.png"].diff = 1200;
  assert.equal(run(mk(1200), n).status, 0);
  assert.equal(run(mk(1201), n).status, 1);
});

test("缺畫面、尺寸不同判為不通過", () => {
  const r = zero(); delete r["S05.png"]; r["S06.png"] = { size: false };
  const j = judge(r, zero());
  assert.equal(j.find((x) => x.id === "S05").ok, false);
  assert.equal(j.find((x) => x.id === "S06").ok, false);
});
