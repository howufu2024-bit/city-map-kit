// 保留名稱（第 6 階段計畫 2.3 節）：防止新城市的代號與衍生資源名稱，和上游正式站的 Cloudflare 資源撞名。
// 來源：templates/city-kit/reserved-names.json 的固定清單，加上執行期讀取的雲端設定檔（name、database_name；檔名清單在同一個 JSON 的 config_files）。
// 只讀檔、不啟動子行程。設定檔只取兩個鍵，用逐行比對，不做完整 TOML 解析。
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DERIVED_SUFFIXES = ["cache", "db", "api", "map"];

const TOML_KEY = /^\s*(name|database_name)\s*=\s*"([^"]+)"/;
const JSONC_NAME = /^\s*"name"\s*:\s*"([^"]+)"/;

// 回傳 [{ name, source }]，name 已轉小寫、去重（同名保留第一個來源）
export function loadReserved(root) {
  const out = new Map();
  const add = (name, source) => {
    const n = String(name).toLowerCase();
    if (n && !out.has(n)) out.set(n, source);
  };
  const fixed = join(root, "templates", "city-kit", "reserved-names.json");
  if (existsSync(fixed)) {
    const j = JSON.parse(readFileSync(fixed, "utf8"));
    for (const n of j.names ?? []) add(n, "templates/city-kit/reserved-names.json");
  }
  const files = existsSync(fixed) ? (JSON.parse(readFileSync(fixed, "utf8")).config_files ?? []) : [];
  for (const rel of files) {
    const p = join(root, rel);
    if (!existsSync(p)) continue;
    const re = rel.endsWith(".jsonc") ? JSONC_NAME : TOML_KEY;
    for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = re.exec(line);
      if (m) add(m[m.length - 1], rel);
    }
  }
  return [...out].map(([name, source]) => ({ name, source }));
}

// 代號與四個衍生名稱：<id>、<id>-cache、<id>-db、<id>-api、<id>-map
export const derivedNames = (id) => [id, ...DERIVED_SUFFIXES.map((s) => `${id}-${s}`)];

// 命中回傳「代號 <id> 與既有資源名稱 <名稱> 衝突，請換一個代號」，沒有衝突回傳 null
export function reservedConflict(id, reserved) {
  const names = new Set(reserved.map((r) => (typeof r === "string" ? r : r.name).toLowerCase()));
  for (const n of derivedNames(String(id).toLowerCase())) {
    if (names.has(n)) return `代號 ${id} 與既有資源名稱 ${n} 衝突，請換一個代號`;
  }
  return null;
}
