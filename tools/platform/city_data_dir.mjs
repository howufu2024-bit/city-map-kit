// 城市資料目錄解析（build_items.mjs、tools/routes/check_itineraries.mjs 共用）。
// 規則：--city <城市目錄> 優先，其次環境變數 CITY_DIR，再其次 site.config.json 的 id 對應的 cities/<id>（須有 city.config.json），
// 都沒有時回傳專案的 data/。城市目錄下的資料路徑為 city.config.json 的 data_dir（預設 data），相對城市目錄（同 tools/geo/city.py）。
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// 城市目錄（絕對路徑）；沒有可用城市包時回傳 null
export function cityDir(argv, root) {
  const i = argv.indexOf("--city");
  let dir = i >= 0 ? argv[i + 1] : process.env.CITY_DIR;
  if (!dir && existsSync(join(root, "site.config.json"))) {
    const d = join(root, "cities", JSON.parse(readFileSync(join(root, "site.config.json"), "utf8")).id);
    if (existsSync(join(d, "city.config.json"))) dir = d;
  }
  return dir ? resolve(root, dir) : null;
}

// 城市資料目錄（絕對路徑）；沒有城市包時為 <root>/data
export function cityDataDir(argv, root) {
  const dir = cityDir(argv, root);
  if (!dir) return join(root, "data");
  const cfg = JSON.parse(readFileSync(join(dir, "city.config.json"), "utf8"));
  return resolve(dir, cfg.data_dir ?? "data");
}

// 城市設定（city.config.json）；沒有城市包時回傳 {}
export function cityConfig(argv, root) {
  const dir = cityDir(argv, root);
  return dir ? JSON.parse(readFileSync(join(dir, "city.config.json"), "utf8")) : {};
}
