// 第一型（串門子）分支（第 6 階段計畫 2.3 節）。
//   visit-static：把 kits/static/template/ 填好名片與狀態檔，輸出到 <out>/，再以 kits/static/check.mjs --local 自查。
//   visit-worker：沒有本機檔，只印出雲端指令的入口（交給 cloud.mjs plan --kit visit-worker）。
// 本檔只寫本機檔；外部指令（自查）由呼叫端經 runner 執行。
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const CARD_REL = ".well-known/khmap-card.json";
const STATUS_REL = "api/visit/status";

// 目錄內全部檔案的相對路徑（正斜線、排序）
export function listFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out.sort();
}

// 站網址轉為 origin（結尾斜線去掉）。名冊只接受 https 網域根網址。
export const originOf = (url) => new URL(url).origin;

// 依答案產生名片與狀態檔內容（物件）
export function buildCardFiles(a) {
  const s = a.site;
  const origin = originOf(s.url);
  const zh = s.name.zh.trim();
  const en = (s.name.en ?? "").trim() || zh;
  const card = { protocol: "khmap-visit/1", site_url: origin, api_url: origin, name: { zh, en } };
  const cz = (s.city?.zh ?? "").trim();
  const ce = (s.city?.en ?? "").trim();
  if (cz || ce) card.city = { zh: cz || ce, en: ce || cz };
  if (typeof s.lat === "number" && typeof s.lng === "number") {
    card.lat = s.lat;
    card.lng = s.lng;
  }
  card.color = s.color ?? "#ff8fab";
  card.kind = s.kind ?? "other";
  const status = { protocol: "khmap-visit/1", enabled: true, site_url: origin, joined: [] };
  return { card, status };
}

const json = (o) => JSON.stringify(o, null, 2) + "\n";

// 計畫：回傳將寫入的檔、將執行的本機指令（argv）、雲端步驟說明；不寫任何檔
export function plan(a, { root, out }) {
  if (a.type === "visit-worker") {
    return { writes: [], commands: [], cloud: ["node tools/setup/cloud.mjs plan --kit visit-worker    （只印出指令，不執行；步驟見 kits/visit-worker/README.md 第三節）"] };
  }
  const tpl = join(root, "kits", "static", "template");
  const dir = readJsonSafe(join(root, "site.config.json"))?.visit?.directory ?? "";
  return {
    writes: listFiles(tpl).map((f) => `${out}/${f}`),
    commands: [["node", join(root, "kits", "static", "check.mjs"), "--local", out]],
    cloud: [`把 ${out} 的全部檔案（含 .well-known 資料夾）上傳到你的靜態主機，網址必須是 ${originOf(a.site.url)}`, dir ? `上傳後到名冊登記頁登記：${dir.replace(/\/+$/, "")}/register` : "上傳後到名冊登記頁登記"],
  };
}

function readJsonSafe(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

// 寫出檔案：複製範本、覆寫名片與狀態檔
export function apply(a, { root, out }) {
  if (a.type !== "visit-static") return;
  const tpl = join(root, "kits", "static", "template");
  mkdirSync(out, { recursive: true });
  cpSync(tpl, out, { recursive: true });
  const { card, status } = buildCardFiles(a);
  writeFileSync(join(out, CARD_REL), json(card), "utf8");
  writeFileSync(join(out, STATUS_REL), json(status), "utf8");
}

export { CARD_REL, STATUS_REL };
