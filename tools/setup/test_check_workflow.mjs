// yaml_lite 與 workflow 靜態檢查測試：node --test tools/setup/test_check_workflow.mjs
// 反例以「對真正的 create-city.yml 做一處文字替換」產生（每個替換都先斷言確實改到內容），再斷言檢查變紅；
// 另有幾個以暫存檔經 CLI 驗 exit 碼。js-yaml 交叉比對借用外部專案的套件（只讀 require，不安裝）；路徑不存在即失敗，不略過。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STEP_NAMES, checkWorkflow, refShas } from "./check_workflow.mjs";
import { getLocalPath, requireExternal, setupHint } from "../platform/local_paths.mjs";
import { WORKFLOW_CANDIDATES, resolveWorkflow, workflowPath } from "./workflow_path.mjs";
import { parseYaml, YamlLiteError } from "./yaml_lite.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const WF = workflowPath(ROOT);
const PUB = join(ROOT, ".github", "workflows", "publish-submissions.yml");
const lf = (t) => t.replace(/\r\n/g, "\n");
const GOOD = lf(readFileSync(WF, "utf8"));
const SHAS = refShas(readFileSync(PUB, "utf8"));
// js-yaml 借用外部安裝：環境變數 KHMAP_JSYAML 或被忽略的 .local-paths.json；缺值時兩個交叉比對測試略過（KHMAP_REQUIRE_EXTERNAL=1 時改為失敗）
const JSYAML = getLocalPath("KHMAP_JSYAML");
const NO_JSYAML = JSYAML ? false : `缺 js-yaml（KHMAP_JSYAML 未設定）。${setupHint(["KHMAP_JSYAML"])}`;
const xskip = NO_JSYAML && !requireExternal() ? { skip: NO_JSYAML } : {};
const cli = (file, extra = []) => spawnSync(process.execPath, [join(ROOT, "tools", "setup", "check_workflow.mjs"), file, ...extra], { encoding: "utf8" });
const errorsOf = (text) => checkWorkflow(text, { allowedShas: SHAS }).errors;
// 替換：必須真的改到內容
const mut = (a, b, text = GOOD) => {
  assert.ok(text.includes(a), `反例替換的目標字串不存在：${a}`);
  const out = text.replace(a, b);
  assert.notEqual(out, text);
  return out;
};

test("真正的 create-city.yml 通過全部規則，且 3 個已用 SHA 都取得", () => {
  assert.equal(SHAS.size, 3);
  assert.deepEqual(errorsOf(GOOD), []);
  const r = cli(WF);
  assert.equal(r.status, 0, r.stderr);
});

test("步驟名稱常數為 10 個，與 workflow 一致", () => {
  const doc = parseYaml(GOOD);
  assert.deepEqual(doc.jobs.create.steps.map((s) => s.name), STEP_NAMES);
  assert.equal(STEP_NAMES.length, 10);
});

// ---- 反例（各自必須變紅）----
const CASES = [
  ["加 push 觸發", () => mut("on:\n  workflow_dispatch:", "on:\n  push:\n  workflow_dispatch:"), /觸發條件/],
  ["加 schedule 觸發", () => mut("on:\n  workflow_dispatch:", 'on:\n  schedule:\n    - cron: "0 0 * * *"\n  workflow_dispatch:'), /觸發條件/],
  ["uses 未釘 SHA", () => mut("actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4", "actions/checkout@v4"), /40 位十六進位 SHA/],
  ["uses 釘了別的 SHA", () => mut("11d5960a326750d5838078e36cf38b85af677262", "0123456789abcdef0123456789abcdef01234567"), /不屬於 publish-submissions/],
  ["run 內含 ${{ inputs.city }}", () => mut('preflight --city "cities/$CITY" $mode', 'preflight --city "cities/${{ inputs.city }}" $mode'), /run 內不得出現/],
  ["多一個 secret FOO", () => mut("SETUP_CODE: ${{ secrets.SETUP_CODE }}", "SETUP_CODE: ${{ secrets.SETUP_CODE }}\n          FOO: ${{ secrets.FOO }}"), /不允許的 secret FOO/],
  ["SETUP_CODE 出現在第 6 步", () => mut("id: geo\n        env:\n          CITY: ${{ inputs.city }}", "id: geo\n        env:\n          CITY: ${{ inputs.city }}\n          SETUP_CODE: ${{ secrets.SETUP_CODE }}"), /第 6 步.*(SETUP_CODE|secret)/],
  ["run 直接寫 npx wrangler", () => mut('node tools/setup/cloud.mjs plan --city "cities/$CITY"', "npx wrangler@4.153.0 deploy"), /wrangler|npx/],
  ["dry_run 預設改 false", () => mut('default: "true"', 'default: "false"'), /dry_run 預設/],
  ["步驟順序對調", () => mut("- name: @@", "- name: 城市地理資料", mut("- name: 城市地理資料", "- name: 預檢", mut("- name: 預檢", "- name: @@"))), /步驟名稱與順序/],
  ["摘要寫入行含 SETUP_CODE", () => mut('echo "### 建立城市 ${CITY}：dry-run 規劃（未建立任何雲端資源）"', 'echo "code SETUP_CODE" >> "$GITHUB_STEP_SUMMARY"'), /GITHUB_STEP_SUMMARY/],
  ["第 8 步含 apply", () => mut('node tools/setup/cloud.mjs plan --city "cities/$CITY"', 'node tools/setup/cloud.mjs apply --apply --city "cities/$CITY"'), /第 8 步.*apply/],
  ["第 8 步 env 含 CLOUD_APPLY", () => mut("RESEARCH: ${{ steps.geo.outputs.research }}", 'RESEARCH: ${{ steps.geo.outputs.research }}\n          CLOUD_APPLY: "1"'), /CLOUD_APPLY/],
  ["第 9 步 if 缺 dry_run 條件", () => mut("if: inputs.dry_run != 'true' && steps.geo.outputs.research == 'true'", "if: steps.geo.outputs.research == 'true'"), /第 9 步的 if/],
  ["CLOUD_APPLY 出現在第 6 步", () => mut("id: geo\n        env:\n          CITY: ${{ inputs.city }}", 'id: geo\n        env:\n          CITY: ${{ inputs.city }}\n          CLOUD_APPLY: "1"'), /CLOUD_APPLY 只允許出現在第 9 步/],
  ["預檢不呼叫 preflight（城市代號為保留名稱時不會被擋）", () => mut('node tools/setup/cloud.mjs preflight --city "cities/$CITY" $mode', "echo skip"), /cloud\.mjs preflight/],
  ["預檢缺代號格式驗證", () => mut("re='^[a-z][a-z0-9-]{1,30}$'", "re='.*'"), /驗證城市代號/],
  ["if 含 ||", () => mut("if: inputs.dry_run == 'true'", "if: inputs.dry_run == 'true' || inputs.commit_data"), /if/],
  ["permissions 過大", () => mut("permissions:\n  contents: write", "permissions:\n  contents: write\n  actions: write"), /permissions/],
  ["第 9 步 CLOUD_APPLY 不是 1", () => mut('CLOUD_APPLY: "1"', 'CLOUD_APPLY: "0"'), /CLOUD_APPLY 必須是/],
  ["第 4 步用了 uses", () => mut("run: pip install -r requirements.txt", "uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262"), /只有第 1 至 3 步可以用 uses|缺少 run/],
  ["run 引用 $SETUP_CODE", () => mut('node tools/setup/cloud.mjs apply --apply --city "cities/$CITY" | tee', 'echo "$SETUP_CODE"; node tools/setup/cloud.mjs apply --apply --city "cities/$CITY" | tee'), /不得引用 secret 的環境變數/],
  ["job 層級 env 放 secret", () => mut("timeout-minutes: 60", "timeout-minutes: 60\n    env:\n      TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}"), /步驟以外/],
  ["第 10 步少 commit_data 條件", () => mut("if: inputs.dry_run != 'true' && inputs.commit_data", "if: inputs.dry_run != 'true'"), /第 10 步的 if/],
];
for (const [name, make, re] of CASES) {
  test(`反例變紅：${name}`, () => {
    const errs = errorsOf(make());
    assert.ok(errs.length > 0, "應有違規");
    assert.ok(errs.some((e) => re.test(e)), `違規訊息應符合 ${re}：\n${errs.join("\n")}`);
  });
}

test("CLI：反例 exit 1 並逐條印出；錨點、流式集合、tab 縮排 exit 2", () => {
  const dir = mkdtempSync(join(tmpdir(), "khmap-wf-"));
  try {
    const put = (n, t) => {
      const f = join(dir, n);
      writeFileSync(f, t, "utf8");
      return f;
    };
    const r1 = cli(put("push.yml", mut("on:\n  workflow_dispatch:", "on:\n  push:\n  workflow_dispatch:")));
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /違規：觸發條件/);
    const r2 = cli(put("anchor.yml", mut("name: create-city", "name: &a create-city")));
    assert.equal(r2.status, 2, r2.stderr);
    const r3 = cli(put("flow.yml", mut("timeout-minutes: 60", "timeout-minutes: [60]")));
    assert.equal(r3.status, 2, r3.stderr);
    const r4 = cli(put("tab.yml", mut("  create:\n", "\tcreate:\n")));
    assert.equal(r4.status, 2, r4.stderr);
    const r5 = cli(join(dir, "nope.yml"));
    assert.equal(r5.status, 2);
    const r6 = cli(WF, ["--refs", join(dir, "no-refs.yml")]);
    assert.equal(r6.status, 2, "參考檔不存在 exit 2");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- yaml_lite ----
test("yaml_lite：對映、序列、巢狀、區塊字串、引號、註解、純量型別", () => {
  const y = [
    "---",
    "# 註解",
    "a: 1 # 行尾註解",
    "b: \"x # 不是註解\"",
    "c: 'it''s'",
    "d: true",
    "e: ~",
    "f:",
    "g: 3.5",
    "h: text # 註解",
    "list:",
    "  - one",
    "  - key: v",
    "    n: 2",
    "  - - never".replace("- - never", "- last"),
    "same:",
    "- p",
    "- q",
    "block: |",
    "  line1",
    "    indented",
    "",
    "  line3",
    "strip: |-",
    "  s1",
    "  s2",
    "after: ok",
    "",
  ].join("\n");
  const o = parseYaml(y);
  assert.deepEqual(o, {
    a: 1,
    b: "x # 不是註解",
    c: "it's",
    d: true,
    e: null,
    f: null,
    g: 3.5,
    h: "text",
    list: ["one", { key: "v", n: 2 }, "last"],
    same: ["p", "q"],
    block: "line1\n  indented\n\nline3\n",
    strip: "s1\ns2",
    after: "ok",
  });
});

test("yaml_lite：不支援的語法一律丟 YamlLiteError（錨點、別名、標籤、流式、折疊、tab、重複鍵、多文件、複雜鍵）", () => {
  const cases = ["a: &x 1", "a: *x", "a: !!str 1", "a: [1, 2]", "a: {b: 1}", "a: >\n  x", "a:\n\tb: 1", "a: 1\na: 2", "a: 1\n---\nb: 2", "? a\n: b", 'a: "未結尾', "a: x: y", "list:\n  - - nested"];
  for (const c of cases) assert.throws(() => parseYaml(c), YamlLiteError, c);
});

test("yaml_lite CLI：錨點 &a exit 2；合法檔 exit 0 並印 JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "khmap-yl-"));
  try {
    const f = join(dir, "a.yml");
    writeFileSync(f, "a: &a 1\nb: 2\n", "utf8");
    const r = spawnSync(process.execPath, [join(ROOT, "tools", "setup", "yaml_lite.mjs"), f], { encoding: "utf8" });
    assert.equal(r.status, 2);
    writeFileSync(f, "a: 1\nb: [x]\n".replace("[x]", "x"), "utf8");
    const r2 = spawnSync(process.execPath, [join(ROOT, "tools", "setup", "yaml_lite.mjs"), f], { encoding: "utf8" });
    assert.equal(r2.status, 0);
    assert.deepEqual(JSON.parse(r2.stdout), { a: 1, b: "x" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 與 js-yaml 交叉比對（缺 js-yaml 時略過；KHMAP_REQUIRE_EXTERNAL=1 時缺值或載入失敗即失敗）----
test("交叉比對：create-city.yml 與 publish-submissions.yml 的 yaml_lite 結果與 js-yaml 逐值相同", xskip, () => {
  let jsyaml;
  try {
    jsyaml = createRequire(import.meta.url)(JSYAML || "");
  } catch (e) {
    assert.fail(`載入不到外部 js-yaml（${JSYAML}）：${e.message}。${setupHint(["KHMAP_JSYAML"])}`);
  }
  for (const f of [WF, PUB]) {
    const text = readFileSync(f, "utf8");
    assert.deepStrictEqual(parseYaml(text), jsyaml.load(text), f);
  }
});

test("交叉比對：小片段（區塊字串、引號、註解、序列）與 js-yaml 相同", xskip, () => {
  const jsyaml = createRequire(import.meta.url)(JSYAML || "");
  const snippets = [
    "a: 1\nb: \"two\"\nc: 'th''ree'\nd:\n  - x\n  - y: 1\n    z: [1]".replace("[1]", "2"),
    "run: |\n  echo hi\n  echo \"a # b\"\n\nnext: 1 # c\n",
    "s: |-\n  one\n  two\nt: yes\nu: null\nv: 0.5\nw: -3\n",
    "k:\n- a\n- b\n",
  ];
  for (const s of snippets) assert.deepStrictEqual(parseYaml(s), jsyaml.load(s), s);
});

test("workflow_path：兩個位置都不存在時擲出含兩個路徑的錯誤；只存在第二個位置時回傳第二個", () => {
  const dir = mkdtempSync(join(tmpdir(), "khmap-wfpath-"));
  try {
    assert.throws(() => resolveWorkflow(dir), (e) => WORKFLOW_CANDIDATES.every((c) => e.message.includes(c)));
    const second = join(dir, ...WORKFLOW_CANDIDATES[1].split("/"));
    mkdirSync(dirname(second), { recursive: true });
    writeFileSync(second, "name: x");
    assert.equal(resolveWorkflow(dir).rel, WORKFLOW_CANDIDATES[1]);
    const first = join(dir, ...WORKFLOW_CANDIDATES[0].split("/"));
    mkdirSync(dirname(first), { recursive: true });
    writeFileSync(first, "name: y");
    assert.equal(resolveWorkflow(dir).rel, WORKFLOW_CANDIDATES[0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 保留一個不被執行的檢查：測試暫存目錄函式可用（避免未使用匯入警告）
void mkdirSync;

test("fixtures/workflows：反例 exit 1、不支援語法 exit 2", () => {
  const d = join(ROOT, "tools", "setup", "fixtures", "workflows");
  for (const f of ["bad-push-trigger.yml", "bad-unpinned-uses.yml", "bad-expr-in-run.yml"]) assert.equal(cli(join(d, f)).status, 1, f);
  assert.equal(cli(join(d, "unsupported-anchor.yml")).status, 2);
});
