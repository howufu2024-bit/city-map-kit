// 第二型抽象群島產生器。
// CLI：node tools/layout/abstract.mjs --src <目錄> --out <目錄>
// 讀 <src>/layout.json、<src>/content.json（有 <src>/content-schema.json 時一併檢查項目型態），
// 寫出 scene.json、items.json、walknet.json、links.json、decor.json。任一驗證錯誤 exit 1、逐行印出、不寫任何檔。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createNet } from "../../web/js/walk-core.js";
import { validateLayout } from "./hex.mjs";
import { buildScene } from "./scene.mjs";
import { validateContent, contentNotices, buildItemsJson } from "./place.mjs";
import { buildWalknet, routeLinks, buildLinksJson } from "./net.mjs";

export const OUTPUT_FILES = ["scene.json", "items.json", "walknet.json", "links.json", "decor.json"];

// 產生五份資料。回傳 { errors, notices, scene, items, walknet, links, decor }；errors 非空時資料欄位為 null
export function generate({ layout, content, schema = null }) {
  const fail = (errors, notices = []) => ({ errors, notices, scene: null, items: null, walknet: null, links: null, decor: null });
  let errors = validateLayout(layout);
  if (errors.length) return fail(errors);
  const notices = contentNotices(content);
  errors = validateContent(content, layout, schema);
  if (errors.length) return fail(errors, notices);
  const built = buildScene(layout, content);
  if (built.errors.length) return fail(built.errors, notices);
  const placed = buildItemsJson(built.scene, layout, content);
  if (placed.errors.length) return fail(placed.errors, notices);
  const walknet = buildWalknet(built.scene, placed.items.items, layout);
  const net = createNet(walknet);
  const ctx = { islandIds: layout.islands.map((i) => i.id), itemIds: placed.items.items.map((i) => i.id) };
  const routed = routeLinks(net, content.links || [], ctx);
  if (routed.errors.length) return fail(routed.errors, notices);
  const decor = { generated_by: "tools/layout/abstract.mjs", houses: [], trees: [], props: [], routes: [], boats: [] };
  return { errors: [], notices, scene: built.scene, items: placed.items, walknet, links: buildLinksJson(routed.links), decor };
}

function readJson(path, label) {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) };
  } catch (e) {
    return { error: `${label}：${e.code === "ENOENT" ? "找不到檔案" : "JSON 解析失敗"}：${path}` };
  }
}

// 寫出五個檔（緊湊 JSON 加換行，鍵順序固定）
export function writeOutputs(out, result) {
  mkdirSync(out, { recursive: true });
  const parts = { "scene.json": result.scene, "items.json": result.items, "walknet.json": result.walknet, "links.json": result.links, "decor.json": result.decor };
  for (const name of OUTPUT_FILES) writeFileSync(join(out, name), `${JSON.stringify(parts[name])}\n`, "utf8");
}

export function main(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i += 2) opt[argv[i]] = argv[i + 1];
  if (!opt["--src"] || !opt["--out"]) {
    console.error("用法：node tools/layout/abstract.mjs --src <目錄> --out <目錄>");
    return 1;
  }
  const src = resolve(opt["--src"]);
  const lay = readJson(join(src, "layout.json"), "layout");
  const con = readJson(join(src, "content.json"), "content");
  const sch = existsSync(join(src, "content-schema.json")) ? readJson(join(src, "content-schema.json"), "content-schema") : { value: null };
  const loadErrors = [lay.error, con.error, sch.error].filter(Boolean);
  if (loadErrors.length) {
    console.error(loadErrors.join("\n"));
    return 1;
  }
  const result = generate({ layout: lay.value, content: con.value, schema: sch.value });
  for (const n of result.notices) process.stdout.write(`${n}\n`);
  if (result.errors.length) {
    console.error(result.errors.join("\n"));
    return 1;
  }
  writeOutputs(resolve(opt["--out"]), result);
  process.stdout.write(`已產生 ${OUTPUT_FILES.length} 個檔：島 ${result.scene.satellites.length}、項目 ${result.items.items.length}、橋 ${result.scene.bridges.length}、協作線 ${result.links.links.length}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
