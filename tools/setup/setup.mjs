// 選型精靈與本機流程（第 6 階段計畫 2.3、2.4 節）。
//   npm run setup                                          互動式
//   npm run setup -- --answers <答案.json> [--out <目錄>] [--dry-run] [--python <路徑>]
//   npm run setup -- --type city --city cities/<id> --pipeline-only|--resume [--draft] [--status-out <檔>]   第三型（步驟 6）
// 只寫本機檔、只跑本機指令；所有外部指令經 runner.mjs。本檔不執行任何雲端指令。
// --dry-run：不寫任何檔、不啟動任何子行程，印出「將寫入的檔」「將執行的本機指令」「將執行的雲端指令」三段清單。
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { createRunner } from "./runner.mjs";
import { loadReserved } from "./reserved.mjs";
import { askAnswers, validateAnswers } from "./wizard.mjs";
import * as type1 from "./type1.mjs";
import * as type2 from "./type2.mjs";
import * as type3 from "./type3.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const USAGE = "用法：npm run setup［-- --answers <答案.json> --out <輸出目錄> [--dry-run] [--python <路徑>]］\n      npm run setup -- --type city --city cities/<id> --pipeline-only|--resume [--draft] [--status-out <檔>]";
const FLAGS = new Set(["--dry-run", "--force", "--pipeline-only", "--resume", "--draft"]);
const VALUE = new Set(["--answers", "--out", "--python", "--type", "--city", "--status-out"]);

export function parseArgs(argv) {
  const o = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) o.flags.add(a);
    else if (VALUE.has(a) && i + 1 < argv.length) o.values[a] = argv[++i];
    else return { error: `未知或缺少值的參數：${a}` };
  }
  return o;
}

const isNonEmptyDir = (d) => existsSync(d) && readdirSync(d).length > 0;

// 顯示用：專案根目錄前綴縮短，印出來的指令可直接貼到終端機
const show = (argv, root) => argv.map((x, i) => (x.startsWith(root) ? x.slice(root.length).replace(/^[\\/]+/, "") : x).replace(/\\/g, "/")).join(" ");

function printPlan(p, write, root) {
  write("將寫入的檔：\n" + (p.writes.length ? p.writes.map((w) => `  ${w}`).join("\n") : "  （無）") + "\n");
  write("將執行的本機指令：\n" + (p.commands.length ? p.commands.map((c) => `  ${show(c, root)}`).join("\n") : "  （無）") + "\n");
  write("將執行的雲端指令（交由 cloud.mjs 或手冊處理，本工具不執行）：\n" + (p.cloud.length ? p.cloud.map((c) => `  ${c}`).join("\n") : "  （無）") + "\n");
}

// main(argv, { root, runner, write, ask }) -> exit code
export async function main(argv, ctx = {}) {
  const root = ctx.root ?? ROOT;
  const write = ctx.write ?? ((s) => process.stdout.write(s));
  const err = ctx.err ?? ((s) => process.stderr.write(s));
  const args = parseArgs(argv);
  if (args.error) {
    err(`${args.error}\n${USAGE}\n`);
    return 2;
  }
  const { flags, values } = args;
  const runner = ctx.runner ?? createRunner({ mode: "real", caller: "setup.mjs", apply: false, env: process.env });
  const reserved = loadReserved(root);

  // 第三型對既有城市包的本機路徑：第一段（--pipeline-only）、第三段（--resume；第二段是人工景點研究檔）
  if (values["--type"] === "city" || flags.has("--pipeline-only") || flags.has("--resume")) {
    return type3.main({ flags, values, root, runner, write, err, reserved });
  }

  let answers;
  if (values["--answers"]) {
    try {
      answers = JSON.parse(readFileSync(resolve(values["--answers"]), "utf8"));
    } catch (e) {
      err(`讀不到答案檔或不是 JSON：${e.message}\n`);
      return 1;
    }
  } else {
    let rl;
    let ask = ctx.ask;
    if (!ask) {
      rl = createInterface({ input: process.stdin, output: process.stdout });
      ask = (q) => rl.question(q + " ");
    }
    try {
      const r = await askAnswers(ask, reserved);
      answers = r.answers;
      if (!values["--out"] && answers.type !== "visit-worker") answers.out = (await ask("輸出目錄：")).trim();
    } finally {
      rl?.close();
    }
  }

  const errs = validateAnswers(answers, reserved);
  if (errs.length) {
    err(errs.join("\n") + "\n");
    return 1;
  }
  if (answers.type === "city") {
    // 第三型：由答案建立 cities/<id>/ 並跑第一段（抓 OSM、分島、建場景、候選景點）；研究檔（第二段）與第三段見 --resume
    if (flags.has("--dry-run")) {
      write("（--dry-run：不寫任何檔、不啟動任何子行程）\n");
      printPlan(type3.plan(answers, { root, python: values["--python"] || process.env.PYTHON || "python" }), write, root);
      return 0;
    }
    return type3.fromAnswers(answers, { root, runner, values, flags, write, err });
  }

  const outRel = values["--out"] ?? answers.out;
  if (!outRel && answers.type !== "visit-worker") {
    err("必須以 --out 或答案檔的 out 指定輸出目錄\n");
    return 1;
  }
  const out = outRel ? resolve(outRel) : "";
  const mod = answers.type === "islands" ? type2 : type1;
  const p = mod.plan(answers, { root, out: outRel ? outRel.replace(/\\/g, "/").replace(/\/+$/, "") : "" });
  if (flags.has("--dry-run")) {
    write("（--dry-run：不寫任何檔、不啟動任何子行程）\n");
    printPlan(p, write, root);
    return 0;
  }
  if (out && isNonEmptyDir(out)) {
    err(`輸出目錄已存在且非空：${outRel}，請換一個目錄\n`);
    return 1;
  }
  mod.apply(answers, { root, out });
  for (const argv2 of p.commands) {
    const r = runner.run(argv2);
    if (r.stdout) write(r.stdout);
    if (r.status !== 0) {
      err(`${r.stderr}本機指令失敗（結束碼 ${r.status}）：${argv2.join(" ")}\n`);
      return 1;
    }
  }
  write(`已完成：${outRel ?? "（無本機檔）"}\n`);
  write("雲端步驟（本工具不執行）：\n" + p.cloud.map((c) => `  ${c}`).join("\n") + "\n");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
