// create-city.yml 來源解析器（第 7 階段計畫決策 0.3 第 5 點）。
// 這個 workflow 在維護 repo 可能放在可執行位置（.github/workflows/），也可能被移到非執行位置
// （templates/city-kit/workflows/）。測試與匯出工具一律經本檔取得實際路徑，不寫死位置。
// 依序找第一個存在的檔；兩個位置都不存在時擲出錯誤，訊息列出兩個路徑。
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const WORKFLOW_NAME = "create-city.yml";

// 候選位置（相對根目錄，正斜線），依優先序。
export const WORKFLOW_CANDIDATES = [
  `.github/workflows/${WORKFLOW_NAME}`,
  `templates/city-kit/workflows/${WORKFLOW_NAME}`,
];

// 回傳 { rel, abs }：rel 為相對根目錄的正斜線路徑，abs 為絕對路徑。
export function resolveWorkflow(root = ROOT, candidates = WORKFLOW_CANDIDATES) {
  for (const rel of candidates) {
    const abs = join(root, ...rel.split("/"));
    if (existsSync(abs)) return { rel, abs };
  }
  throw new Error(`找不到 ${WORKFLOW_NAME}：已找過 ${candidates.join("、")}`);
}

export function workflowPath(root = ROOT, candidates = WORKFLOW_CANDIDATES) {
  return resolveWorkflow(root, candidates).abs;
}
