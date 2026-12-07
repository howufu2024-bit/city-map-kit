// 文件檢查（第 6 階段步驟 13）：7 份文件的存在、指令路徑、連結與錨點、與程式的一致性、禁用詞、本機路徑。
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { FIRST_QUESTION } from "./wizard.mjs";
import { resolveWorkflow } from "./workflow_path.mjs";

const ROOT = resolve(join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const DOCS = ["docs/SETUP.md", "docs/setup/type1-visit.md", "docs/setup/type2-islands.md", "docs/setup/type3-city.md", "docs/setup/keys.md", "docs/setup/MAINTAINER.md", "docs/CITY-PLAYBOOK.md"];
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const text = (rel) => read(rel).replace(/\r\n/g, "\n");

// GitHub 風格標題錨點
const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
function anchorsOf(rel) {
  const t = text(rel);
  const set = new Set();
  for (const m of t.matchAll(/^#{1,6}\s+(.+)$/gm)) set.add(slug(m[1]));
  for (const m of t.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) set.add(m[1]);
  return set;
}

test("7 份文件存在", () => {
  for (const d of DOCS) assert.ok(existsSync(join(ROOT, d)), `缺少 ${d}`);
});

test("文件內每個 node tools/、node kits/ 與 tools 腳本路徑都存在", () => {
  for (const d of DOCS) {
    const t = text(d);
    for (const m of t.matchAll(/node\s+((?:tools|kits)\/[\w./-]+)/g)) assert.ok(existsSync(join(ROOT, m[1])), `${d}：不存在的路徑 ${m[1]}`);
    for (const m of t.matchAll(/\b(tools\/[\w-]+\/[\w-]+\.(?:mjs|py))\b/g)) assert.ok(existsSync(join(ROOT, m[1])), `${d}：不存在的路徑 ${m[1]}`);
  }
});

test("每個相對連結指向存在的檔與錨點", () => {
  for (const d of DOCS) {
    const t = text(d);
    for (const m of t.matchAll(/\]\(([^)\s]+)\)/g)) {
      const href = m[1];
      if (/^(https?:|mailto:)/.test(href)) continue;
      const [file, frag] = href.split("#");
      const target = file ? join(dirname(join(ROOT, d)), file) : join(ROOT, d);
      assert.ok(existsSync(target), `${d}：連結目標不存在 ${href}`);
      if (frag && target.endsWith(".md")) {
        const rel = relative(ROOT, target).split(sep).join("/");
        assert.ok(anchorsOf(rel).has(decodeURIComponent(frag)), `${d}：錨點不存在 ${href}`);
      }
    }
  }
});

test("setup-status.js 的每個 guide 錨點都在 keys.md 有同名錨點", () => {
  const src = read("worker/src/setup-status.js");
  const guides = [...src.matchAll(/\$\{GUIDE\}#([\w-]+)/g)].map((m) => m[1]);
  assert.ok(guides.length >= 10);
  const keys = anchorsOf("docs/setup/keys.md");
  for (const g of guides) assert.ok(keys.has(g), `keys.md 缺少錨點 ${g}`);
});

test("type3-city.md 的 secret 名稱集合等於 workflow 的 secret 集合", () => {
  const wf = text(resolveWorkflow(ROOT).rel);
  const inWf = new Set([...wf.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]));
  const doc = text("docs/setup/type3-city.md");
  const block = /<!-- secrets:start -->([\s\S]*?)<!-- secrets:end -->/.exec(doc);
  assert.ok(block, "缺少 secrets 標記區塊");
  const inDoc = new Set([...block[1].matchAll(/^\|\s*`(\w+)`/gm)].map((m) => m[1]));
  assert.deepEqual([...inDoc].sort(), [...inWf].sort());
});

test("SETUP.md 的四型順序等於 wizard.mjs 第一題", () => {
  const t = text("docs/SETUP.md");
  const rows = [...t.matchAll(/^\|\s*(\d)\s*\|\s*([^|]+?)\s*\|\s*`([\w-]+)`/gm)].map((m) => m[2]);
  assert.deepEqual(rows, FIRST_QUESTION.options);
});

test("MAINTAINER.md 的截圖門檻敘述與兩支工具檔頭一致", () => {
  const t = text("docs/setup/MAINTAINER.md");
  assert.ok(/check_shot_states\.mjs/.test(t) && /正式門檻/.test(t));
  assert.ok(/check_shots\.mjs/.test(t) && /非門檻/.test(t));
  const head = (f) => read(f).split(/\r?\n/).slice(0, 3).join("\n");
  assert.equal((head("tools/platform/check_shots.mjs").match(/非門檻/g) ?? []).length, 1);
  assert.equal((head("tools/platform/check_shot_states.mjs").match(/正式門檻/g) ?? []).length, 1);
});

test("四個禁用詞在 7 份文件出現 0 次", () => {
  const words = ["\u4e5f\u8a31", "\u53ef\u80fd", "\u5927\u6982", "\u901a\u5e38"];
  for (const d of DOCS) for (const w of words) assert.equal(text(d).includes(w), false, `${d} 含禁用詞 ${w}`);
});

test("文件不含本機絕對路徑、Emoji 與 secret 樣式字串", () => {
  for (const d of DOCS) {
    // 唯一的例外：type2-islands.md 的 Windows 版 Chrome 預設安裝路徑範例（CHROME_PATH 的說明用，不是本機路徑）
    const t = text(d).split("C:/Program Files/Google/Chrome/Application/chrome.exe").join("");
    assert.equal(/\b[A-Za-z]:[\x5c/]/.test(t), false, `${d} 含磁碟機路徑`);
    assert.equal(/\p{Emoji_Presentation}/u.test(t), false, `${d} 含 Emoji`);
    assert.equal(/github_pat_|sim-setup-code/.test(t), false, `${d} 含疑似 secret`);
  }
});

// ---------------------------------------------------------------- 第 14 至 16 步修正輪：手冊敘述與程式一致
test("第三段輸出用語：type3.mjs 印「第三段完成」，手冊與口令不再出現「第二段完成」", () => {
  assert.ok(read("tools/setup/type3.mjs").includes("第三段完成。本機預覽與驗收"));
  assert.equal(read("tools/setup/type3.mjs").includes("第二段完成"), false);
  for (const d of DOCS) assert.equal(text(d).includes("第二段完成"), d === "docs/setup/type3-city.md" ? text(d).includes("不會輸出「第二段完成」") : false, `${d} 的「第二段完成」用法`);
  assert.ok(text("docs/setup/type3-city.md").includes("第三段完成。本機預覽與驗收"));
  assert.ok(text("docs/CITY-PLAYBOOK.md").includes("輸出「第三段完成。」"));
});

test("手冊的環境變數、逾時與離線快取檔名與程式一致", () => {
  const doc = text("docs/setup/type3-city.md");
  for (const f of ["accept_city", "accept_islands", "shot", "smoke", "probe_islands"]) {
    const t = read(`tools/platform/${f}.mjs`);
    assert.ok(t.includes("playwrightPaths") && t.includes("local_paths.mjs"), `${f}.mjs 未經 local_paths.mjs 取 PW_DIR、CHROME_PATH`);
  }
  assert.ok(doc.includes("`PW_DIR`") && doc.includes("`CHROME_PATH`"));
  const fo = read("tools/geo/fetch_osm.py");
  assert.ok(fo.includes("OVERPASS_MAX_TIME', '300'") && fo.includes("range(6)") && fo.includes("--only") && fo.includes("[fetch_osm] "), "fetch_osm.py 的逾時、重試或進度行與手冊不符");
  assert.ok(doc.includes("300 秒") && doc.includes("最多 6 次") && doc.includes("`OVERPASS_MAX_TIME`") && doc.includes("`OVERPASS_ENDPOINTS`") && doc.includes("--only roads_main"));
  const queries = read("tools/geo/fetch_osm.py");
  for (const n of ["county", "coastline", "water", "roads_main", "districts", "islands"]) {
    assert.ok(queries.includes(`'${n}':`), `fetch_osm.py 沒有查詢 ${n}`);
    assert.ok(doc.includes(`\`${n}.json\``), `手冊沒列 ${n}.json`);
  }
  assert.ok(read("tools/poi/osm_candidates.py").includes("poi_candidates.json") && doc.includes("`poi_candidates.json`"));
});

test("SETUP.md：Windows 背景啟動與停止、JSON 驗證指令、--out 相對位置都有寫", () => {
  const t = text("docs/SETUP.md");
  for (const k of ["Start-Process node", "Stop-Process", "taskkill", "Get-NetTCPConnection", "LISTENING", "VALID", "../my-site"]) assert.ok(t.includes(k), `SETUP.md 缺 ${k}`);
  assert.ok(text("docs/setup/type1-visit.md").includes("demo.html") && text("docs/setup/type1-visit.md").includes("固定印 `/web/`"));
  const t2 = text("docs/setup/type2-islands.md");
  for (const k of ["刪除一座島", "新增一座島", "`evidence`", "`official`", "`thematic`", "`pending`", "`island:<島 id>`"]) assert.ok(t2.includes(k), `type2-islands.md 缺 ${k}`);
});

test("type3-city.md：walknet 警示說明、占位英文名、road-en、截圖前綴都有寫，且對應程式字串存在", () => {
  const t = text("docs/setup/type3-city.md");
  for (const k of ["無法修補", "口袋節點", "沒有停靠點的景點", "Nangan 1", "road-en.json", "`matsu-`", "overviewIsles"]) assert.ok(t.includes(k), `type3-city.md 缺 ${k}`);
  const wn = read("tools/geo/build_walknet.py");
  for (const k of ["無法修補", "口袋節點", "沒有停靠點的景點"]) assert.ok(wn.includes(k), `build_walknet.py 沒有 ${k}`);
  assert.ok(read("tools/platform/accept_city.mjs").includes("matsu-desktop-overview.png"));
});

// ---------------------------------------------------------------- 第 7 階段試架修正：手冊與程式一致
test("試架修正：手冊敘述的退避、保留網域、示範頁、探針範例與程式一致", () => {
  const fo = read("tools/geo/fetch_osm.py");
  assert.ok(fo.includes("BACKOFF = [5.0, 15.0, 30.0, 60.0, 60.0]") && fo.includes("OVERPASS_BACKOFF"), "fetch_osm.py 的退避與手冊不符");
  const t3 = text("docs/setup/type3-city.md");
  assert.ok(t3.includes("5、15、30、60、60 秒") && t3.includes("--only <名稱>") && t3.includes("--pipeline-only") && t3.includes("`OVERPASS_BACKOFF`"));
  assert.ok(t3.includes("路徑含空格") && text("docs/SETUP.md").includes("路徑含空格") && text("docs/SETUP.md").includes("`PYTHON` 環境變數"));
  const t1 = text("docs/setup/type1-visit.md");
  for (const k of ["`.invalid`", "`localhost`", "../answers-visit.json", "5 筆", "顯示 3 張"]) assert.ok(t1.includes(k), `type1-visit.md 缺 ${k}`);
  const wr = read("kits/widget/README.md");
  assert.ok(wr.includes("tools/dev-server.mjs") && !wr.includes("http-server"), "kits/widget/README.md 仍寫 http-server");
  assert.ok(!read("kits/widget/demo.html").includes("http-server") && read("kits/widget/demo.html").includes('<link rel="icon" href="data:,">'));
  const t2 = text("docs/setup/type2-islands.md");
  for (const k of ["--expect '{\"islands\":12", "C:/Program Files/Google/Chrome/Application/chrome.exe", "`PW_DIR`", "改寫 `layout.json`", "`preset`", "`seed`", "`scale`"]) assert.ok(t2.includes(k), `type2-islands.md 缺 ${k}`);
  assert.equal(t2.includes("尚未把這個探針納入手冊試跑"), false);
  assert.ok(read("tools/platform/probe_islands.mjs").includes("--expect '{\"islands\":12"));
});
