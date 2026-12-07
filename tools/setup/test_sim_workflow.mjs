// workflow 本機模擬測試：node --test tools/setup/test_sim_workflow.mjs
// 純函式案例（if 求值、env 代入、輸入預設值）加上以「迷你來源 repo」實跑的案例（只含攔截腳本與極小的 workflow，不呼叫 Python 與任何雲端指令）。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SIM_GITHUB, SIM_SECRETS, evalIf, parseOutputs, resolveExpr, resolveInputs, runSim, substitute } from "./sim_workflow.mjs";
import { parseYaml } from "./yaml_lite.mjs";
import { workflowPath } from "./workflow_path.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const CTX = { inputs: { city: "matsu", dry_run: "true", commit_data: "true" }, secrets: SIM_SECRETS, github: SIM_GITHUB, steps: { geo: { outputs: { research: "true" } } } };

// ---- if 求值（6 案例）----
test("evalIf：inputs 的 == 與 !=", () => {
  assert.equal(evalIf("inputs.dry_run == 'true'", CTX), true);
  assert.equal(evalIf("inputs.dry_run != 'true'", CTX), false);
  assert.equal(evalIf("inputs.city == 'khmap'", CTX), false);
});
test("evalIf：steps 輸出，缺少的輸出視為空字串", () => {
  assert.equal(evalIf("steps.geo.outputs.research == 'true'", CTX), true);
  assert.equal(evalIf("steps.geo.outputs.research == 'false'", CTX), false);
  assert.equal(evalIf("steps.none.outputs.research == 'true'", CTX), false);
  assert.equal(evalIf("steps.none.outputs.research != 'true'", CTX), true);
});
test("evalIf：&& 全部成立才為真", () => {
  assert.equal(evalIf("inputs.dry_run == 'true' && steps.geo.outputs.research == 'true'", CTX), true);
  assert.equal(evalIf("inputs.dry_run != 'true' && steps.geo.outputs.research == 'true'", CTX), false);
});
test("evalIf：布林輸入名稱（值為 true 才為真）", () => {
  assert.equal(evalIf("inputs.commit_data", CTX), true);
  assert.equal(evalIf("inputs.commit_data", { ...CTX, inputs: { ...CTX.inputs, commit_data: "false" } }), false);
  assert.equal(evalIf("inputs.dry_run != 'true' && inputs.commit_data", CTX), false);
});
test("evalIf：沒有 if 為真；不支援的語法丟錯", () => {
  assert.equal(evalIf(undefined, CTX), true);
  assert.throws(() => evalIf("inputs.a == 'x' || inputs.b", CTX));
  assert.throws(() => evalIf("always()", CTX));
});
test("evalIf：外層的 ${{ }} 包裝可接受", () => {
  assert.equal(evalIf("${{ inputs.dry_run == 'true' }}", CTX), true);
});

// ---- env 代入與輸入 ----
test("substitute：inputs、secrets、github、steps 輸出代入；未知表達式丟錯", () => {
  assert.equal(substitute("${{ inputs.city }}", CTX), "matsu");
  assert.equal(substitute("${{ secrets.SETUP_CODE }}", CTX), SIM_SECRETS.SETUP_CODE);
  assert.equal(substitute("a-${{ github.ref_name }}-b", CTX), "a-sim-branch-b");
  assert.equal(substitute("${{ steps.geo.outputs.research }}", CTX), "true");
  assert.equal(substitute("無表達式", CTX), "無表達式");
  assert.throws(() => substitute("${{ env.X }}", CTX));
  assert.throws(() => resolveExpr("inputs.nope", CTX));
});
test("resolveInputs：預設值、必填、未知輸入", () => {
  const doc = parseYaml(readFileSync(workflowPath(ROOT), "utf8"));
  assert.deepEqual(resolveInputs(doc, { city: "x" }), { city: "x", dry_run: "true", commit_data: "true" });
  assert.deepEqual(resolveInputs(doc, { city: "x", dry_run: "false", commit_data: "false" }), { city: "x", dry_run: "false", commit_data: "false" });
  assert.throws(() => resolveInputs(doc, {}), /city/);
  assert.throws(() => resolveInputs(doc, { city: "x", other: "1" }), /other/);
});
test("parseOutputs：鍵=值逐行，值內的等號保留", () => {
  assert.deepEqual(parseOutputs("research=false\nmessage=a=b\r\n\n"), { research: "false", message: "a=b" });
});
test("模擬 secret 值三個都不同且長度符合 SETUP_CODE 規則", () => {
  assert.equal(new Set(Object.values(SIM_SECRETS)).size, 3);
  assert.ok(SIM_SECRETS.SETUP_CODE.length >= 16);
});

// ---- 迷你來源 repo 實跑（需要 git 與 Git Bash）----
function miniSource({ npxExit97 = true, withNoRemote = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "khmap-sim-src-"));
  if (withNoRemote) {
    const nr = join(dir, "tools", "setup", "fixtures", "no-remote");
    mkdirSync(nr, { recursive: true });
    for (const f of readdirSync(join(ROOT, "tools", "setup", "fixtures", "no-remote"))) {
      copyFileSync(join(ROOT, "tools", "setup", "fixtures", "no-remote", f), join(nr, f));
      chmodSync(join(nr, f), 0o755);
    }
    if (!npxExit97) writeFileSync(join(nr, "npx"), "#!/bin/sh\nexit 0\n");
  }
  writeFileSync(join(dir, "README.md"), "mini\n");
  const g = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, encoding: "utf8" });
  assert.equal(g("init", "-q").status, 0);
  assert.equal(g("add", "-A").status, 0);
  assert.equal(g("commit", "-q", "-m", "mini").status, 0);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function wf(steps) {
  const dir = mkdtempSync(join(tmpdir(), "khmap-sim-wf-"));
  const file = join(dir, "wf.yml");
  writeFileSync(
    file,
    ["name: mini", "on:", "  workflow_dispatch:", "    inputs:", "      city:", "        required: true", "        type: string", "jobs:", "  create:", "    runs-on: ubuntu-latest", "    steps:", ...steps.split("\n")].join("\n") + "\n"
  );
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function simulate(steps, { source, expectFail, env = {} } = {}) {
  const w = wf(steps);
  const treeBase = mkdtempSync(join(tmpdir(), "khmap-sim-tree-"));
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const r = runSim({ workflow: w.file, tree: join(treeBase, "t"), inputs: { city: "x" }, source, expectFail });
    return { r, tree: join(treeBase, "t") };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    w.cleanup();
    rmSync(treeBase, { recursive: true, force: true });
  }
}

const S = (lines) => lines.map((l) => "      " + l).join("\n");

test("迷你模擬：uses 略過、run 實跑、輸出傳給後續步驟的 if、攔截腳本不被觸發", () => {
  const src = miniSource();
  try {
    const { r } = simulate(
      S([
        "- name: 取得",
        "  uses: actions/checkout@0000000000000000000000000000000000000000",
        "- name: 一",
        "  id: a",
        "  run: echo \"flag=yes\" >> \"$GITHUB_OUTPUT\"",
        "- name: 二",
        "  if: steps.a.outputs.flag == 'yes'",
        "  run: echo ran",
        "- name: 三",
        "  if: steps.a.outputs.flag == 'no'",
        "  run: exit 1",
      ]),
      { source: src.dir }
    );
    assert.equal(r.code, 0, r.err ?? JSON.stringify(r.out));
    const st = r.out.steps;
    assert.match(st[0].reason, /uses 步驟/);
    assert.equal(st[1].status, "ok");
    assert.deepEqual(st[1].outputs, { flag: "yes" });
    assert.equal(st[2].status, "ok");
    assert.equal(st[3].status, "skipped");
    assert.equal(r.out.probe.exit, 97);
    assert.equal(r.out.remote_log_lines, 0);
    assert.deepEqual(r.out.secret_occurrences, { CLOUDFLARE_API_TOKEN: 0, CLOUDFLARE_ACCOUNT_ID: 0, SETUP_CODE: 0 });
  } finally {
    src.cleanup();
  }
});

test("迷你模擬：步驟呼叫 npx 時被攔截腳本記一行並 exit 97，remote.log 行數（扣除探針）為 1，模擬判定違規 exit 1", () => {
  const src = miniSource();
  try {
    const { r } = simulate(S(["- name: 壞", "  run: npx something || true"]), { source: src.dir });
    assert.equal(r.code, 1);
    assert.equal(r.out.remote_log_lines, 1);
    assert.ok(r.out.violations.some((v) => /remote\.log/.test(v)));
  } finally {
    src.cleanup();
  }
});

test("迷你模擬：secret 值出現在輸出時判定違規；env 代入的 secret 在步驟內可用但不得外洩", () => {
  const src = miniSource();
  try {
    const leak = simulate(S(["- name: 外洩", "  env:", "    T: ${{ secrets.SETUP_CODE }}", "  run: echo \"$T\""]), { source: src.dir });
    assert.equal(leak.r.code, 1);
    assert.ok(leak.r.out.secret_occurrences.SETUP_CODE >= 1);
    const ok = simulate(S(["- name: 正常", "  env:", "    T: ${{ secrets.SETUP_CODE }}", "  run: test -n \"$T\""]), { source: src.dir });
    assert.equal(ok.r.code, 0, JSON.stringify(ok.r.out));
    assert.equal(ok.r.out.secret_occurrences.SETUP_CODE, 0);
  } finally {
    src.cleanup();
  }
});

test("迷你模擬：繼承環境中的真實機密被清除，不流進步驟", () => {
  const src = miniSource();
  try {
    const { r } = simulate(S(["- name: 檢查", "  run: test -z \"$CLOUDFLARE_API_TOKEN\" && test -z \"$SETUP_CODE\" && test -z \"$CLOUD_APPLY\" && test \"$npm_config_offline\" = true && case \"$CLOUD_RUNNER\" in record:*) true;; *) false;; esac"]), {
      source: src.dir,
      env: { CLOUDFLARE_API_TOKEN: "ambient-real-token", SETUP_CODE: "ambient-code", CLOUD_APPLY: "1", CLOUD_RUNNER: "real" },
    });
    assert.equal(r.code, 0, JSON.stringify(r.out));
    assert.equal(r.out.steps[0].status, "ok");
  } finally {
    src.cleanup();
  }
});

test("迷你模擬：--expect-fail 符合時 exit 0，其後步驟略過；不符時 exit 1", () => {
  const src = miniSource();
  try {
    const steps = S(["- name: 一", "  run: exit 3", "- name: 二", "  run: echo never"]);
    const a = simulate(steps, { source: src.dir, expectFail: 1 });
    assert.equal(a.r.code, 0, JSON.stringify(a.r.out));
    assert.equal(a.r.out.steps[0].exit, 3);
    assert.match(a.r.out.steps[1].reason, /第 1 步失敗/);
    const b = simulate(steps, { source: src.dir, expectFail: 2 });
    assert.equal(b.r.code, 1);
    const c = simulate(steps, { source: src.dir });
    assert.equal(c.r.code, 1);
  } finally {
    src.cleanup();
  }
});

test("探針失敗：npx 腳本不是 exit 97 或缺少攔截腳本時 exit 2，不執行任何步驟", () => {
  for (const opt of [{ npxExit97: false }, { withNoRemote: false }]) {
    const src = miniSource(opt);
    try {
      const w = wf(S(["- name: 不該執行", "  run: echo hi > ran.txt"]));
      const treeBase = mkdtempSync(join(tmpdir(), "khmap-sim-tree-"));
      try {
        const r = runSim({ workflow: w.file, tree: join(treeBase, "t"), inputs: { city: "x" }, source: src.dir });
        assert.equal(r.code, 2, JSON.stringify(opt));
        assert.equal(r.out, null);
        assert.ok(!existsSync(join(treeBase, "t", "repo", "ran.txt")), "探針失敗時不得執行任何步驟");
      } finally {
        rmSync(treeBase, { recursive: true, force: true });
        w.cleanup();
      }
    } finally {
      src.cleanup();
    }
  }
});

test("暫存樹保護：非空目錄與來源本身都拒絕（exit 2），來源 repo 不被改動", () => {
  const src = miniSource();
  const w = wf(S(["- name: 一", "  run: echo hi"]));
  const base = mkdtempSync(join(tmpdir(), "khmap-sim-tree-"));
  try {
    writeFileSync(join(base, "keep.txt"), "x");
    const r1 = runSim({ workflow: w.file, tree: base, inputs: { city: "x" }, source: src.dir });
    assert.equal(r1.code, 2);
    assert.match(r1.err, /非空/);
    const r2 = runSim({ workflow: w.file, tree: src.dir, inputs: { city: "x" }, source: src.dir });
    assert.equal(r2.code, 2);
    const st = spawnSync("git", ["status", "--short"], { cwd: src.dir, encoding: "utf8" });
    assert.equal(st.stdout.trim(), "");
    assert.equal(readFileSync(join(base, "keep.txt"), "utf8"), "x");
  } finally {
    rmSync(base, { recursive: true, force: true });
    w.cleanup();
    src.cleanup();
  }
});

test("靜態：sim_workflow.mjs 預設以 record: 強制模式與離線設定，且 PATH 攔截目錄在最前面", () => {
  const t = readFileSync(join(ROOT, "tools", "setup", "sim_workflow.mjs"), "utf8");
  assert.match(t, /CLOUD_RUNNER: `record:/);
  assert.match(t, /npm_config_offline: "true"/);
  assert.match(t, /npm_config_registry: "http:\/\/127\.0\.0\.1:9\/"/);
  assert.match(t, /const parts = \[noRemote\]/);
});
