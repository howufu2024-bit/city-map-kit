// 本機借用路徑解析（第 7 階段計畫決策 0.3 第 6 點）。
// 瀏覽器工具與部分測試會借用外部安裝的套件（playwright-core、Chrome、js-yaml、Python）。
// 本檔不含任何本機絕對路徑；值的來源依序為：
//   1. 環境變數 PW_DIR、CHROME_PATH、KHMAP_JSYAML、PYTHON
//   2. 本機設定檔：環境變數 KHMAP_LOCAL_PATHS 指定的檔；未設時為專案根目錄的 .local-paths.json（已列入 .gitignore，不提交）
//   3. 都沒有就回傳 null，由呼叫端決定略過或報錯
// 設定檔格式：{ "PW_DIR": "...", "CHROME_PATH": "...", "KHMAP_JSYAML": "...", "PYTHON": "..." }
// 環境變數 KHMAP_REQUIRE_EXTERNAL=1 時，需要外部資源的測試缺值要失敗而不是略過。
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const LOCAL_KEYS = ["PW_DIR", "CHROME_PATH", "KHMAP_JSYAML", "PYTHON"];

// 本機設定檔路徑（不檢查是否存在）。
export function localFilePath(env = process.env, root = ROOT) {
  return env.KHMAP_LOCAL_PATHS ? resolve(env.KHMAP_LOCAL_PATHS) : join(root, ".local-paths.json");
}

// 讀本機設定檔；不存在、不是 JSON、不是物件都回傳空物件。
export function readLocalFile(env = process.env, root = ROOT) {
  const p = localFilePath(env, root);
  if (!existsSync(p)) return {};
  try {
    const v = JSON.parse(readFileSync(p, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

// 取單一鍵的值：環境變數優先，其次本機設定檔，皆無回傳 null。
export function getLocalPath(key, opts = {}) {
  const env = opts.env || process.env;
  const root = opts.root || ROOT;
  if (typeof env[key] === "string" && env[key] !== "") return env[key];
  const v = readLocalFile(env, root)[key];
  return typeof v === "string" && v !== "" ? v : null;
}

export function requireExternal(env = process.env) {
  return env.KHMAP_REQUIRE_EXTERNAL === "1";
}

// 設定方式說明（缺值時印給使用者）。
export function setupHint(keys = LOCAL_KEYS, opts = {}) {
  const file = localFilePath(opts.env || process.env, opts.root || ROOT);
  return `請設定環境變數 ${keys.join("、")}，或寫入本機設定檔 ${file}（JSON，鍵名同環境變數，此檔不提交）。`;
}

// 瀏覽器工具共用：取得 playwright-core 資料夾與 Chrome 執行檔。
// 回傳 { PW_DIR, CHROME, problem }；problem 為 null 表示兩者都可用，否則是要印出的說明（呼叫端以 exit 2 結束）。
export function playwrightPaths(opts = {}) {
  const PW_DIR = getLocalPath("PW_DIR", opts);
  const CHROME = getLocalPath("CHROME_PATH", opts);
  const bad = [];
  if (!PW_DIR || !existsSync(join(PW_DIR, "package.json"))) bad.push(`playwright-core（PW_DIR=${PW_DIR ?? "未設定"}）`);
  if (!CHROME || !existsSync(CHROME)) bad.push(`Chrome（CHROME_PATH=${CHROME ?? "未設定"}）`);
  const problem = bad.length ? `找不到 ${bad.join("、")}。${setupHint(["PW_DIR", "CHROME_PATH"], opts)}` : null;
  return { PW_DIR, CHROME, problem };
}
