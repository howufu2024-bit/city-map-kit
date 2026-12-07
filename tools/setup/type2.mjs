// 第二型（島嶼風格）分支（第 6 階段計畫 2.3 節）。
//   <out>/src/   = templates/policy-islands/ 填好站名、代號、網址、品牌色（島形選 free 時把版型轉為自由座標）
//   <out>/site/  = tools/platform/build_islands.mjs 的組站輸出（由呼叫端經 runner 執行）
// 本檔只寫本機檔，不啟動子行程。
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HEX_DEFAULTS, HEX_DIRS } from "../layout/hex.mjs";
import { listFiles } from "./type1.mjs";

const json = (o) => JSON.stringify(o, null, 2) + "\n";
const round2 = (n) => Math.round(n * 100) / 100;
export const FREE_STRETCH = 1.8;

// hex 版型轉自由座標：座標用與 hex 版型相同的軸座標換算再放大 FREE_STRETCH 倍（自由版型的島半徑依項目數變大，間距要夠才不重疊），橋接取六鄰格相鄰的島
export function toFreeLayout(layout) {
  const sp = HEX_DEFAULTS.spacing * FREE_STRETCH;
  const at = new Map(layout.islands.map((i) => [`${i.hex[0]},${i.hex[1]}`, i.id]));
  const seen = new Set();
  const bridges = [];
  for (const i of layout.islands) {
    for (const [dq, dr] of HEX_DIRS) {
      const other = at.get(`${i.hex[0] + dq},${i.hex[1] + dr}`);
      if (!other) continue;
      const pair = [i.id, other].sort();
      const k = pair.join("|");
      if (!seen.has(k)) {
        seen.add(k);
        bridges.push(pair);
      }
    }
  }
  return {
    version: 1,
    preset: "free",
    seed: layout.seed,
    scale: layout.scale,
    bridges,
    islands: layout.islands.map((i) => ({ id: i.id, name: i.name, en: i.en, color: i.color, pos: [round2(Math.sqrt(3) * sp * (i.hex[0] + i.hex[1] / 2)), round2(1.5 * sp * i.hex[1])] })),
  };
}

// 依答案改寫範本的 site.config.json（只換身分欄位，其餘沿用範本）
export function buildSiteConfig(tpl, a) {
  const s = a.site;
  const zh = s.name.zh.trim();
  const en = s.name.en.trim();
  return { ...tpl, id: s.id, url: s.url ?? "", name: { ...tpl.name, zh, zhShort: zh, en, enHeading: en, enCert: en, sub: en.toUpperCase() }, brand: { ...tpl.brand, color: s.color ?? tpl.brand.color } };
}

export function plan(a, { root, out }) {
  const tpl = join(root, "templates", "policy-islands");
  return {
    writes: [...listFiles(tpl).map((f) => `${out}/src/${f}`), `${out}/site/（build_islands.mjs 組站輸出：index.html、style.css、islands.css、favicon.ico、js/、data/）`],
    commands: [["node", join(root, "tools", "platform", "build_islands.mjs"), "--src", join(out, "src"), "--out", join(out, "site")]],
    cloud: [`把 ${out}/site/ 的內容以靜態方式上傳（GitHub Pages 或 Workers 靜態資產）；本機預覽：ROOT=${out}/site PORT=<埠> node tools/dev-server.mjs`],
  };
}

export function apply(a, { root, out }) {
  const tpl = join(root, "templates", "policy-islands");
  const src = join(out, "src");
  mkdirSync(src, { recursive: true });
  cpSync(tpl, src, { recursive: true });
  const cfg = buildSiteConfig(JSON.parse(readFileSync(join(tpl, "site.config.json"), "utf8")), a);
  writeFileSync(join(src, "site.config.json"), json(cfg), "utf8");
  if (a.shape === "free") writeFileSync(join(src, "layout.json"), json(toFreeLayout(JSON.parse(readFileSync(join(tpl, "layout.json"), "utf8")))), "utf8");
}
