// city_data_dir.mjs 測試：--city、CITY_DIR、site.config.json 預設與城市設定讀取。
import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cityConfig, cityDataDir, cityDir } from "./city_data_dir.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const KEEP = process.env.CITY_DIR;
const restore = () => { if (KEEP === undefined) delete process.env.CITY_DIR; else process.env.CITY_DIR = KEEP; };

test("--city 指定馬祖：資料目錄為 cities/matsu/data", () => {
  delete process.env.CITY_DIR;
  assert.equal(cityDataDir(["node", "x", "--city", "cities/matsu"], ROOT), resolve(ROOT, "cities/matsu/data"));
  assert.equal(cityDir(["node", "x", "--city", "cities/matsu"], ROOT), resolve(ROOT, "cities/matsu"));
  restore();
});

test("環境變數 CITY_DIR 生效，--city 優先於它", () => {
  process.env.CITY_DIR = "cities/matsu";
  assert.equal(cityDataDir(["node", "x"], ROOT), resolve(ROOT, "cities/matsu/data"));
  assert.equal(cityDataDir(["node", "x", "--city", "cities/kaohsiung"], ROOT), resolve(ROOT, "data"));
  restore();
});

test("未指定時依 site.config.json 的城市包，高雄資料目錄為專案 data/", () => {
  delete process.env.CITY_DIR;
  assert.equal(cityDataDir(["node", "x"], ROOT), resolve(ROOT, "data"));
  restore();
});

test("沒有 site.config.json 與城市包時回傳 <root>/data 與空設定", () => {
  delete process.env.CITY_DIR;
  const empty = join(ROOT, "tools", "platform", "fixtures");
  assert.equal(cityDataDir(["node", "x"], empty), join(empty, "data"));
  assert.deepEqual(cityConfig(["node", "x"], empty), {});
  restore();
});

test("cityConfig 讀得到馬祖 research.itineraries.ferries.nb", () => {
  delete process.env.CITY_DIR;
  const c = cityConfig(["node", "x", "--city", "cities/matsu"], ROOT);
  assert.deepEqual(c.research.itineraries.ferries.nb.ends, ["mz-0097", "mz-0056"]);
  assert.equal(c.research.itineraries.ferries.nb.minutes, 20);
  restore();
});
