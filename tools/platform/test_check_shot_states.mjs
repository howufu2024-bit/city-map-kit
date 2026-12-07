import test from "node:test";
import assert from "node:assert/strict";
import { judgeStates, SCREENS } from "./check_shot_states.mjs";

test("judgeStates：雜湊相符通過", () => {
  const r = judgeStates({ ctlHashes: ["a", "b"], headHash: "b" });
  assert.equal(r.pass, true);
  assert.equal(r.kind, "hash");
});

test("judgeStates：dmin 不大於 dint 且 maxd 為 2 通過", () => {
  const r = judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: 5, maxd: 2, dint: 8 });
  assert.equal(r.pass, true);
  assert.equal(r.kind, "diff");
  assert.equal(judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: 8, maxd: 2, dint: 8 }).pass, true);
});

test("judgeStates：dint 為 0 而 dmin 為 1 不通過", () => {
  const r = judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: 1, maxd: 1, dint: 0 });
  assert.equal(r.pass, false);
  assert.match(r.text, /^不通過/);
});

test("judgeStates：maxd 為 3 不通過；dmin 大於 dint 不通過；無法比對不通過", () => {
  assert.equal(judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: 1, maxd: 3, dint: 100 }).pass, false);
  assert.equal(judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: 9, maxd: 1, dint: 8 }).pass, false);
  assert.equal(judgeStates({ ctlHashes: ["a"], headHash: "z", dmin: null, maxd: 0, dint: 0 }).pass, false);
});

test("SCREENS 為 S01 至 S15", () => {
  assert.equal(SCREENS.length, 15);
  assert.equal(SCREENS[0], "S01");
  assert.equal(SCREENS[14], "S15");
});
