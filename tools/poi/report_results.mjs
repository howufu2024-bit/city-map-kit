// 自動上架 workflow 的最後一步：把 publish_pipeline.py 的結果與後段步驟（建置、測試、部署、push）的成敗回寫到 Worker。
//   node tools/poi/report_results.mjs report publish-result.json [pending.json]   以環境變數 KHMAP_API_BASE、PUBLISH_TOKEN、RUN_URL、*_OUTCOME 回寫（不印出任何金鑰）；結果檔不存在時改用 pending.json 把每一筆回寫為失敗
//   node tools/poi/report_results.mjs message publish-result.json  印出 commit 訊息（標明投稿 id 與景點 id）
// 規則：資料流程成功的投稿，只有在 建置、SEO 測試、驗證測試、部署、push 全部成功時才回寫 published；
//       任何一步失敗（不部署、不 push，或部署後 push 失敗）都改回寫 failed，附失敗步驟與 Actions 執行網址。
import { readFileSync } from "node:fs";

// 後段步驟依執行順序；outcome 為 GitHub Actions 的 steps.<id>.outcome（success、failure、cancelled、skipped）
export const LATE_STEPS = [
  ["build", "建置網站（build_dist）"],
  ["seotest", "SEO 頁測試（test_pages）"],
  ["tests", "登入與 Worker 測試"],
  ["deploy", "部署到 Cloudflare（wrangler deploy）"],
  ["push", "把資料變更 push 回 master"],
];

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// 回傳要送給 /api/publish/result 的內容陣列
export function buildReports(result, outcomes, runUrl) {
  const bad = LATE_STEPS.find(([k]) => outcomes[k] && outcomes[k] !== "success" && outcomes[k] !== "skipped");
  const deployed = outcomes.deploy === "success";
  return (result.results || []).map((r) => {
    const base = { id: r.id, run_url: runUrl };
    if (!r.ok) return { ...base, status: "failed", error: cut(r.error || "資料流程失敗", 780) };
    if (outcomes.pipeline && outcomes.pipeline !== "success") return { ...base, status: "failed", error: "資料流程總控執行失敗，詳見 Actions 執行紀錄" };
    if (bad) {
      const note = deployed && bad[0] === "push" ? "網站已部署，但資料變更沒有 push 回 master，請檢查 Actions 紀錄並人工處理" : `${bad[1]}失敗，未部署`;
      return { ...base, status: "failed", error: cut(`${note}（${bad[0]}：${outcomes[bad[0]]}）`, 780) };
    }
    if (!deployed) return { ...base, status: "failed", error: "部署步驟沒有成功執行，詳見 Actions 執行紀錄" };
    return { ...base, status: "published", poi_id: r.poi_id };
  });
}

export function commitMessage(result) {
  const ok = (result.results || []).filter((r) => r.ok);
  const head = `自動上架：${ok.map((r) => r.poi_id).join("、")}（${ok.length} 筆使用者投稿）`;
  return [head, "", ...ok.map((r) => `- ${r.poi_id}（${r.slug}）：投稿 ${r.id}`)].join("\n");
}

async function post(base, token, body) {
  let last = "";
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(`${base}/api/publish/result`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.ok) return true;
      last = `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500) break;
    } catch (e) {
      last = String(e.message || e).slice(0, 80);
    }
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  console.error(`回寫失敗（投稿 ${body.id}）：${last}`);
  return false;
}

async function main() {
  const [mode, file, pendingFile] = process.argv.slice(2);
  let result;
  try {
    result = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // 資料流程總控沒有產出結果檔（例如執行中途崩潰）：用待上架清單把每一筆回寫為失敗，投稿才不會一直卡在上架中
    if (mode !== "report" || !pendingFile) throw new Error(`讀不到結果檔：${file}`);
    const pending = JSON.parse(readFileSync(pendingFile, "utf8")).submissions || [];
    result = { results: pending.map((s) => ({ id: s.id, ok: false, error: "資料流程總控沒有產出結果（執行中途失敗），詳見 Actions 執行紀錄" })) };
  }
  if (mode === "message") return process.stdout.write(commitMessage(result) + "\n");
  if (mode !== "report") throw new Error("用法：report_results.mjs report|message <publish-result.json>");
  const { KHMAP_API_BASE: base, PUBLISH_TOKEN: token, RUN_URL: runUrl } = process.env;
  if (!base || !token) throw new Error("缺少 KHMAP_API_BASE 或 PUBLISH_TOKEN");
  const outcomes = { pipeline: process.env.PIPELINE_OUTCOME };
  for (const [k] of LATE_STEPS) outcomes[k] = process.env[`${k.toUpperCase()}_OUTCOME`];
  const reports = buildReports(result, outcomes, runUrl);
  let failedPost = 0;
  for (const r of reports) {
    process.stdout.write(`回寫 ${r.id}：${r.status}${r.poi_id ? " " + r.poi_id : ""}${r.error ? "（" + r.error + "）" : ""}\n`);
    if (!(await post(base.replace(/\/+$/, ""), token, r))) failedPost++;
  }
  if (failedPost) process.exit(1);
}

if (/[\\/]report_results\.mjs$/.test(process.argv[1] || "")) {
  main().catch((e) => {
    console.error(String(e.message || e));
    process.exit(1);
  });
}
