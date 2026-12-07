// vendor 與原始檔一致性測試：偵測 worker/src 被改了但本包沒重新建置。
// 讀檔一律經 readLf（CRLF 正規化為 LF）：工作樹因 core.autocrlf 可能是 CRLF，索引內為 LF，兩種換行下結果必須相同。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HEADER_JS, HEADER_SQL, JS_FILES, MIGRATIONS, SQL_FILES, VENDOR, computeOutputs, diffOutputs, extractHttpError, readLf } from "../build.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC = join(ROOT, "worker", "src");
const MIG = join(ROOT, "worker", "migrations");

test("vendor 與遷移的內容和 build.mjs 的輸出一致（未重新建置會失敗）", () => {
  assert.deepEqual(diffOutputs(), [], "請執行 node kits/visit-worker/build.mjs");
});

for (const f of JS_FILES) {
  test(`vendor/${f}：除檔頭外與 worker/src/${f} 逐位元組相同`, () => {
    const v = readLf(join(VENDOR, f));
    const header = Buffer.from(HEADER_JS(f));
    assert.ok(v.subarray(0, header.length).equals(header), "檔頭註解不符");
    assert.ok(v.toString("utf8").startsWith("// 自動產生，請勿手改"));
    assert.ok(v.subarray(header.length).equals(readLf(join(SRC, f))));
  });
}

for (const f of SQL_FILES) {
  test(`migrations/${f}：除檔頭外與 worker/migrations/${f} 逐位元組相同`, () => {
    const v = readLf(join(MIGRATIONS, f));
    const header = Buffer.from(HEADER_SQL(f));
    assert.ok(v.subarray(0, header.length).equals(header));
    assert.ok(v.subarray(header.length).equals(readLf(join(MIG, f))));
  });
}

test("vendor/transit.js 的 HttpError 與 worker/src/transit.js 相同", () => {
  const v = readLf(join(VENDOR, "transit.js")).toString("utf8");
  assert.ok(v.startsWith("// 自動產生，請勿手改"));
  assert.ok(v.endsWith(extractHttpError(readLf(join(SRC, "transit.js"))).toString("utf8")));
});

test("vendor 內每個相對 import 都存在（相依沒有漏）", () => {
  const files = readdirSync(VENDOR);
  for (const f of files) {
    const text = readLf(join(VENDOR, f)).toString("utf8");
    for (const m of text.matchAll(/from\s*["']\.\/([^"']+)["']/g)) assert.ok(files.includes(m[1]), `${f} 匯入 ./${m[1]} 找不到`);
  }
});

test("vendor 沒有高雄站專用的相依（users 表、LINE、ADMIN_IDS）", () => {
  for (const f of readdirSync(VENDOR)) {
    const text = readLf(join(VENDOR, f)).toString("utf8");
    assert.ok(!/ADMIN_IDS|line:[U]|FROM users|JOIN users/.test(text), f);
  }
  assert.ok(existsSync(join(MIGRATIONS, "0001_audit_log.sql")));
});

test("遷移依檔名順序：0001（包自己）、0004、0005", () => {
  assert.deepEqual(readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort(), ["0001_audit_log.sql", "0004_visit.sql", "0005_visit_reconfirm.sql"]);
});

test("computeOutputs 涵蓋所有複製清單", () => {
  assert.equal(computeOutputs().size, JS_FILES.length + 2 + SQL_FILES.length); // 另含 vendor/transit.js（擷取）與 vendor/city.js（產生的預設值）
});
