// 由 site.config.json 產生 web/js/site.js（瀏覽器與 Node 共用的站台身分常數）。
// 不在瀏覽器 fetch、不用 JSON import attributes：config.js 被多支 Node 測試與工具匯入，也要相容較舊的瀏覽器。
// 用法：node tools/platform/build_site.mjs          寫出 web/js/site.js
//       node tools/platform/build_site.mjs --check  內容不一致即 exit 1
//       node tools/platform/build_site.mjs --config <site.config.json> --out <site.js>  由指定設定檔寫到指定位置（第二型站組站用）
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SITE_CONFIG_PATH = join(ROOT, "site.config.json");
export const SITE_JS_PATH = join(ROOT, "web", "js", "site.js");

export function renderSiteJs(root = ROOT, configPath = join(root, "site.config.json")) {
  const cfg = JSON.parse(readFileSync(configPath, "utf8"));
  return `// 由 site.config.json 產生，勿手改。重新產生：node tools/platform/build_site.mjs\nexport const SITE = ${JSON.stringify(cfg, null, 2)};\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argOf = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
  const config = argOf("--config"), out = argOf("--out");
  if (config || out) {
    if (!config || !out) { console.error("--config 與 --out 必須同時指定"); process.exit(2); }
    writeFileSync(resolve(out), renderSiteJs(ROOT, resolve(config)));
    console.log(`已寫出 ${out}`);
    process.exit(0);
  }
  const text = renderSiteJs();
  if (process.argv.includes("--check")) {
    const cur = existsSync(SITE_JS_PATH) ? readFileSync(SITE_JS_PATH, "utf8").replace(/\r\n/g, "\n") : null; // 工作目錄可能被 git 換成 CRLF
    if (cur !== text) { console.error("web/js/site.js 與 site.config.json 不一致，請執行 node tools/platform/build_site.mjs"); process.exit(1); }
    console.log("site.js 一致");
  } else {
    writeFileSync(SITE_JS_PATH, text);
    console.log("已寫出 web/js/site.js");
  }
}
