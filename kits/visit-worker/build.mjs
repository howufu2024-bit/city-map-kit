// 串門子 Worker 包的建置腳本：把高雄站的串門子程式與遷移複製進本包，避免維護兩份會漂移的程式。
//   node kits/visit-worker/build.mjs           複製（覆寫 src/vendor/ 與 migrations/ 內的自動產生檔）
//   node kits/visit-worker/build.mjs --check   只比對，不寫檔；有差異結束碼 1（測試與 CI 用）
// 複製清單（逐一查清的相依）：
//   visit.js        → import util.js、db.js、visit-shared.js
//   visit-shared.js → import util.js
//   access-jwt.js   → import util.js
//   util.js         → import transit.js（只用 HttpError；transit.js 本體很大且相依天氣、預算等高雄站專用模組，所以只擷取 HttpError 類別）
//   db.js           → import util.js
//   visit.js        → 另 import city.js（第 5 階段起讀 SITE.url、SITE.visit.directory）：本包不複製高雄站的 city.js，改由本腳本產生固定內容的 vendor/city.js（見 SHIM_CITY）
// 每個檔案的內容是「一行檔頭註解 + 原始檔逐位元組相同的內容」。腳本會檢查複製清單的 import 都有被涵蓋，漏了就中止。
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..", "..", "worker", "src");
const MIG = join(HERE, "..", "..", "worker", "migrations");
export const VENDOR = join(HERE, "src", "vendor");
export const MIGRATIONS = join(HERE, "migrations");

export const JS_FILES = ["visit.js", "visit-shared.js", "access-jwt.js", "util.js", "db.js"];
export const SQL_FILES = ["0004_visit.sql", "0005_visit_reconfirm.sql"];
export const HEADER_JS = (name) => `// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/${name} 複製。要修改請改原始檔，再執行 node kits/visit-worker/build.mjs。\n`;
export const HEADER_SQL = (name) => `-- 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/migrations/${name} 複製。\n`;
export const HEADER_TRANSIT = "// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 從 worker/src/transit.js 擷取 HttpError 類別（util.js 只用到它；transit.js 其餘內容是高雄站專用）。\n";
// 工作樹的換行因 core.autocrlf 可能是 CRLF（git 索引內為 LF）：所有讀入一律先正規化為 LF，輸出也一律 LF，比對才不受換行設定影響。
export const readLf = (p) => Buffer.from(readFileSync(p).toString("utf8").replace(/\r\n/g, "\n"), "utf8");
// vendor/city.js 的固定內容：只供 visit.js 讀 SITE.url、SITE.visit.directory，url 為保留網址 example.invalid（本包實際使用 SITE_URL、VISIT_DIRECTORY 變數，這兩個只是沒設變數時的預設）
export const SHIM_CITY = "// 自動產生，請勿手改：由 kits/visit-worker/build.mjs 產生。worker/src/visit.js 讀 SITE.url 與 SITE.visit.directory，本包不複製站台的 city.js，只提供這兩個預設值；url 預設為保留網址 example.invalid，實際值由變數 SITE_URL 提供。\nexport const SITE = {\n  url: \"https://example.invalid\",\n  visit: { directory: \"https://directory.08009527.xyz\" },\n};\n";
const HTTP_ERROR_RE = /export class HttpError extends Error \{[\s\S]*?\n\}\n/;

// 取出 transit.js 的 HttpError 類別原文
export function extractHttpError(buf) {
  const m = HTTP_ERROR_RE.exec(buf.toString("utf8").replace(/\r\n/g, "\n"));
  if (!m) throw new Error("worker/src/transit.js 找不到 HttpError 類別，請更新 build.mjs");
  return Buffer.from(m[0], "utf8");
}

// 計算應有的輸出：Map(絕對路徑 -> Buffer)
export function computeOutputs() {
  const out = new Map();
  for (const f of JS_FILES) out.set(join(VENDOR, f), Buffer.concat([Buffer.from(HEADER_JS(f)), readLf(join(SRC, f))]));
  out.set(join(VENDOR, "transit.js"), Buffer.concat([Buffer.from(HEADER_TRANSIT), extractHttpError(readLf(join(SRC, "transit.js")))]));
  out.set(join(VENDOR, "city.js"), Buffer.from(SHIM_CITY));
  for (const f of SQL_FILES) out.set(join(MIGRATIONS, f), Buffer.concat([Buffer.from(HEADER_SQL(f)), readLf(join(MIG, f))]));
  checkImports(out);
  return out;
}

// 複製清單內的每個相對 import 都必須也在清單內（或是 transit.js 擷取檔）
function checkImports(out) {
  const have = new Set([...out.keys()].map((p) => basename(p)));
  for (const f of JS_FILES) {
    const text = readLf(join(SRC, f)).toString("utf8");
    for (const m of text.matchAll(/(?:from|import)\s*\(?\s*["']\.\/([^"']+)["']/g)) {
      if (!have.has(m[1])) throw new Error(`${f} 匯入 ./${m[1]}，但它不在複製清單內，請補進 build.mjs`);
    }
  }
}

// 回傳與磁碟不一致的檔案（缺檔或內容不同）
export function diffOutputs(out = computeOutputs()) {
  const bad = [];
  for (const [p, buf] of out) if (!existsSync(p) || !readLf(p).equals(buf)) bad.push(p);
  return bad;
}

export function writeOutputs(out = computeOutputs()) {
  mkdirSync(VENDOR, { recursive: true });
  mkdirSync(MIGRATIONS, { recursive: true });
  for (const [p, buf] of out) writeFileSync(p, buf);
  return [...out.keys()];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--check")) {
    const bad = diffOutputs();
    if (bad.length) {
      console.error("vendor 與原始檔不一致：\n" + bad.join("\n") + "\n請執行 node kits/visit-worker/build.mjs");
      process.exit(1);
    }
    console.log("vendor 與原始檔一致");
  } else {
    for (const p of writeOutputs()) console.log("寫入 " + p);
  }
}
