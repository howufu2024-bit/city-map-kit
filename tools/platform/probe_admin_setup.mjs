// 後台「開站清單」分頁的瀏覽器探針（第 6 階段步驟 10；本機用，需要 Chrome 與外部專案的 playwright-core，同 shot.mjs）。
// 載入後台頁面，攔截所有對外請求：對資料代理網域（SITE.api 的 origin）以 fixture 回應，其餘非本機請求一律中止並記錄，絕不真的連線。
// 用法：node tools/platform/probe_admin_setup.mjs --url http://127.0.0.1:8942/web/admcenter/index.html [選項]
//   --status <碼>        /api/setup/status 的回應狀態：預設 200（fixture），404 或 503 模擬舊版 Worker
//   --override rows=9    把 fixture 的清單改成 9 列（預期斷言失敗，exit 1）
//   --baseline           舊版模式：只點原 4 個分頁，不斷言開站清單（用於改前樹 shots/p6/base-src）
//   --record <檔>        寫出原 4 分頁的請求路徑序列與分頁文字（不含分頁列）
//   --compare <檔>       與另一份 --record 逐分頁比對請求序列與文字，不同即失敗
//   --shot <png>         開站清單載入後截圖（只在 --status 200 時）
//   --fixture <檔>       覆寫 fixture 路徑（預設 tools/platform/fixtures/setup-status.json）
// 全部相符 exit 0，不符 exit 1，用法或環境錯誤 exit 2。輸出一行 JSON。
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { playwrightPaths } from "./local_paths.mjs";

const { PW_DIR, CHROME, problem: PW_PROBLEM } = playwrightPaths(); // 環境變數 PW_DIR、CHROME_PATH，或被忽略的 .local-paths.json（見 local_paths.mjs）
const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => {
  const i = process.argv.indexOf(n);
  return i < 0 ? d : process.argv[i + 1];
};
const flag = (n) => process.argv.includes(n);
const base = arg("--url");
if (!base) {
  console.error("用法：--url <後台頁面網址> [--status 404] [--baseline] [--record 檔] [--compare 檔] [--shot png] [--override rows=9]");
  process.exit(2);
}
if (PW_PROBLEM) {
  console.error(PW_PROBLEM);
  process.exit(2);
}
const statusCode = Number(arg("--status", "200"));
const baseline = flag("--baseline");
const override = arg("--override");
const recordFile = arg("--record");
const compareFile = arg("--compare");
const shotFile = arg("--shot");
const fixturePath = arg("--fixture", join(HERE, "fixtures", "setup-status.json"));
if (!Number.isInteger(statusCode) || (override && override !== "rows=9")) {
  console.error("--status 須為整數；--override 只支援 rows=9");
  process.exit(2);
}
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
if (override === "rows=9") fixture.checklist.push({ ...fixture.checklist[fixture.checklist.length - 1], id: "extra9", title: "多出來的一列" });
const { chromium } = createRequire(import.meta.url)(PW_DIR);

// 資料代理網域取自受測頁面的 web/js/site.js（SITE.api 的 origin），程式內不寫死任何網域；該網域的請求一律由 fixture 回應，不會真的連線
let apiOrigin;
try {
  const src = await (await fetch(new URL("../js/site.js", base))).text();
  apiOrigin = new URL(/"api"\s*:\s*"([^"]+)"/.exec(src)[1]).origin;
} catch (e) {
  console.error("無法從 ../js/site.js 取得 SITE.api：" + e);
  process.exit(2);
}

const OLD_TABS = ["景點投稿", "公開行程申請", "串門子", "帳號與登入"];
const RESPONSES = {
  "/api/me": { id: "u-admin", display_name: "測試管理員", is_admin: true },
  "/auth/methods": { methods: ["password"], setup_needed: false },
  "/api/admin/submissions": { submissions: [] },
  "/api/admin/trips": { trips: [] },
  "/api/visit/status": { enabled: false, joined: [] },
  "/api/admin/auth/settings": { available: ["password"], methods: ["password"], registration: "closed", turnstile_configured: false },
  "/api/admin/users": { users: [] },
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
const ctx = await browser.newContext({ viewport: { width: 960, height: 1000 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
const consoleErrors = [];
const pageErrors = [];
const blocked = []; // 對非本機且非資料代理網域的請求（已中止）
const apiLog = []; // 資料代理請求：{ label, line, body? }
const unmocked = [];
const acks = [];
let label = "boot";

page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});

const cors = (origin) => ({ "access-control-allow-origin": origin || "*", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,PUT,OPTIONS" });
await ctx.route("**/*", async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return route.continue();
  if (u.origin !== apiOrigin) {
    blocked.push(req.method() + " " + req.url());
    return route.abort();
  }
  const origin = req.headers().origin;
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors(origin) });
  const body = req.postData();
  apiLog.push({ label, line: `${req.method()} ${u.pathname}${u.search}`, body });
  const send = (status, json) => route.fulfill({ status, headers: { ...cors(origin), "content-type": "application/json" }, body: JSON.stringify(json) });
  if (u.pathname === "/api/setup/status") {
    if (statusCode !== 200) return send(statusCode, { error: statusCode === 404 ? "找不到" : "後端未啟用" });
    return send(200, fixture);
  }
  if (u.pathname === "/api/setup/ack" && req.method() === "POST") {
    const b = JSON.parse(body || "{}");
    acks.push({ body, parsed: b });
    const row = fixture.checklist.find((c) => c.id === b.item);
    if (row) row.state = b.done ? "done" : "todo";
    return send(200, { ok: true, item: b.item, done: b.done });
  }
  if (Object.hasOwn(RESPONSES, u.pathname)) return send(200, RESPONSES[u.pathname]);
  unmocked.push(`${req.method()} ${u.pathname}`);
  return send(404, { error: "fixture 未提供" });
});

const failures = [];
const check = (name, ok, detail) => {
  if (!ok) failures.push(detail === undefined ? name : `${name}：${detail}`);
};
const rootText = () => page.evaluate(() => [...document.querySelector("#root").children].filter((c) => !c.classList.contains("tabs")).map((c) => c.textContent).join("|"));
const tabLabels = () => page.evaluate(() => [...document.querySelectorAll('#root [role="tab"]')].map((b) => b.textContent));
const settle = async () => {
  await page.waitForTimeout(700);
};

const records = [];
let fatal = null;
let setupInfo = null;
try {
  await page.goto(base, { waitUntil: "load" });
  await page.waitForSelector('#root [role="tab"]', { timeout: 20000 });
  await settle();
  const labels0 = await tabLabels();
  const selected0 = await page.evaluate(() => document.querySelector('#root [role="tab"][aria-selected="true"]')?.textContent);
  records.push({ label: "boot", requests: apiLog.filter((r) => r.label === "boot").map((r) => r.line), text: await rootText() });
  check("預設分頁", selected0 === "景點投稿", selected0);
  if (baseline) check("分頁共 4 個", labels0.length === 4 && OLD_TABS.every((t, i) => labels0[i] === t), labels0.join(","));
  else check("分頁共 5 個，前 4 個依序為原分頁，第 5 個為開站清單", labels0.length === 5 && OLD_TABS.every((t, i) => labels0[i] === t) && labels0[4] === "開站清單", labels0.join(","));

  // 原 4 分頁依序點選（最後回到景點投稿）：各分頁點選後的請求路徑序列與分頁文字
  for (const t of ["公開行程申請", "串門子", "帳號與登入", "景點投稿"]) {
    label = "tab:" + t;
    await page.getByRole("tab", { name: t, exact: true }).click();
    await settle();
    records.push({ label, requests: apiLog.filter((r) => r.label === label).map((r) => r.line), text: await rootText() });
  }

  if (!baseline) {
    label = "tab:開站清單";
    await page.getByRole("tab", { name: "開站清單", exact: true }).click();
    await settle();
    const since = apiLog.filter((r) => r.label === label).map((r) => r.line);
    check("開站清單期間沒有 /api/admin/trips 請求", !since.some((l) => l.includes("/api/admin/trips")), since.join(" ; "));
    check("開站清單期間沒有 /api/admin/submissions 請求", !since.some((l) => l.includes("/api/admin/submissions")), since.join(" ; "));
    check("開站清單請求 /api/setup/status", since.includes("GET /api/setup/status"), since.join(" ; "));
    const selected = await page.evaluate(() => document.querySelector('#root [role="tab"][aria-selected="true"]')?.textContent);
    check("開站清單分頁被選中", selected === "開站清單", selected);
    if (statusCode === 200) {
      const rows = await page.$$eval("#setup-rows > li", (ls) => ls.map((l) => ({ id: l.dataset.id, state: l.dataset.state, cls: l.className, manual: !!l.querySelector('input[type="checkbox"]') })));
      check("清單 8 列", rows.length === 8, String(rows.length));
      check("清單 id 與 fixture 相同", JSON.stringify(rows.map((r) => r.id)) === JSON.stringify(fixture.checklist.slice(0, 8).map((c) => c.id)), rows.map((r) => r.id).join(","));
      for (const r of rows) {
        const exp = fixture.checklist.find((c) => c.id === r.id);
        check(`列 ${r.id} 狀態類別`, exp && r.state === exp.state && r.cls.includes("state-" + exp.state), `${r.state}/${r.cls}`);
      }
      check("手動項 3 列有勾選框", rows.filter((r) => r.manual).length === 3, String(rows.filter((r) => r.manual).length));
      const mods = await page.$$eval("#setup-mods > li", (ls) => ls.map((l) => ({ id: l.dataset.id, state: l.dataset.state, text: l.textContent })));
      check("功能狀態列數等於 fixture modules.length", mods.length === fixture.modules.length, `${mods.length}/${fixture.modules.length}`);
      const miss = mods.find((m) => m.state === "missing");
      check("missing 模組顯示缺少鍵名與教學路徑", !!miss && miss.text.includes("CWA_API_KEY") && miss.text.includes("docs/setup/keys.md#"), miss?.text);
      const codeText = await page.$eval(".setup-code", (e) => e.textContent).catch(() => "");
      check("設定碼仍開放時顯示提醒", fixture.setup?.code_open ? codeText.includes("仍開放") : true, codeText);
      if (shotFile) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: shotFile, fullPage: true });
      }
      // 勾選「地圖預覽」
      const before = acks.length;
      await page.locator("#setup-ack-map_preview").check();
      await settle();
      check("勾選地圖預覽送出一次 POST /api/setup/ack", acks.length === before + 1, String(acks.length - before));
      const lastAck = acks[acks.length - 1];
      check("ack body 為 {\"item\":\"map_preview\",\"done\":true}", lastAck && lastAck.body === JSON.stringify({ item: "map_preview", done: true }), lastAck?.body);
      const after = await page.$eval('#setup-rows > li[data-id="map_preview"]', (l) => l.dataset.state).catch(() => "");
      check("勾選後該列變為已完成", after === "done", after);
      setupInfo = { rows: rows.length, modules: mods.length, acks: acks.map((a) => a.body) };
    } else {
      const msg = await page.$eval(".setup-unsupported", (e) => e.textContent).catch(() => null);
      check("顯示尚未提供開站清單的提示文字", msg === "這個站台的資料代理尚未提供開站清單（需要新版 Worker 與遷移 0007）", String(msg));
      const rows = await page.$$eval("#setup-rows > li", (ls) => ls.length);
      check("沒有清單列", rows === 0, String(rows));
      setupInfo = { unsupported: msg !== null };
    }
  }
} catch (e) {
  fatal = String(e);
}
await browser.close();

// 主控台錯誤：404 或 503 案例中，瀏覽器對該回應自己印的「Failed to load resource」屬網路層記錄、不是頁面程式寫的錯誤，單獨列出不計入
const isNetLog = (t) => /^Failed to load resource: the server responded with a status of (404|503)/.test(t);
const netLogs = statusCode !== 200 ? consoleErrors.filter(isNetLog) : [];
const realConsoleErrors = consoleErrors.filter((t) => !netLogs.includes(t));
check("主控台錯誤 0", realConsoleErrors.length === 0, realConsoleErrors.join(" ; "));
check("頁面例外 0", pageErrors.length === 0, pageErrors.join(" ; "));
check("沒有對非本機非資料代理網域的請求", blocked.length === 0, blocked.join(" ; "));
check("沒有 fixture 未提供的 API 請求", unmocked.length === 0, unmocked.join(" ; "));
if (fatal) failures.push("例外：" + fatal);

if (recordFile) writeFileSync(recordFile, JSON.stringify({ tabs: OLD_TABS, steps: records }, null, 2) + "\n");
if (compareFile) {
  const other = JSON.parse(readFileSync(compareFile, "utf8"));
  check("比對：步驟數相同", other.steps.length === records.length, `${other.steps.length}/${records.length}`);
  records.forEach((r, i) => {
    const o = other.steps[i];
    if (!o) return;
    check(`比對 ${r.label} 標籤`, o.label === r.label, o.label);
    check(`比對 ${r.label} 請求路徑序列`, JSON.stringify(o.requests) === JSON.stringify(r.requests), `${JSON.stringify(o.requests)} vs ${JSON.stringify(r.requests)}`);
    check(`比對 ${r.label} 文字`, o.text === r.text, `${o.text.slice(0, 60)} vs ${r.text.slice(0, 60)}`);
  });
}

console.log(JSON.stringify({ ok: failures.length === 0, status: statusCode, baseline, requests: records.map((r) => ({ label: r.label, n: r.requests.length })), setup: setupInfo, netLogs: netLogs.length, blocked: blocked.length, failures }));
process.exit(failures.length ? 1 : 0);
