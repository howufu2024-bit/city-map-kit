// 管理者 API（呼叫端已確認登入且在 env.ADMIN_IDS 名單內）：投稿審核與公開行程審核。
//   GET  /api/admin/submissions?status=pending      POST /api/admin/submissions/:id/approve|reject
//   POST /api/admin/submissions/:id/retry           body 可帶 publish 補齊或修正上架欄位；狀態必須是 approved 或 failed
//   /api/admin/visit/*  串門子管理（設定開關、名冊列表、加入與移除、封鎖），見 visit.js
//   /api/admin/auth/settings、/api/admin/users*  帳號與登入設定（帳密登入，第 3 階段），見 api-admin-accounts.js
//   GET  /api/admin/trips?visibility=pending        POST /api/admin/trips/:id/approve|reject
// 核准投稿時 body 可帶 publish（上架欄位，驗證見 publish.js）：
//   Worker 設定好 GITHUB_TOKEN 與 GITHUB_REPO 就改為 publishing 並觸發 GitHub Actions；沒設定則維持 approved，回應 auto_publish 為 "unconfigured"。
//   沒帶 publish 的核准只改狀態（不會自動上架）。上架結果由 Actions 呼叫 /api/publish/result 回寫（見 publish.js）。
import { HttpError, clean, jsonNew, matchPath, readJson } from "./util.js";
import { all, audit, first } from "./db.js";
import { submissionOut, tripOut } from "./api-user.js";
import { githubConfigured, onSubmissionApproved as defaultHook, validatePublish } from "./publish.js";
import { handleVisitAdmin } from "./visit.js";
import { handleAccountsAdmin } from "./api-admin-accounts.js";

const SUB_STATUS = ["pending", "approved", "rejected", "publishing", "published", "failed"];
const TRIP_VIS = ["link", "pending", "public", "rejected"];

// 核准投稿後的掛鉤：預設實作在 publish.js（觸發 GitHub Actions）；測試可由 createHandler 注入
export const onSubmissionApproved = defaultHook;

const UNCONFIGURED = "自動上架未設定（Worker 缺少 GITHUB_TOKEN 或 GITHUB_REPO），投稿已核准但尚未上架";
const adminOut = (r) => ({
  ...submissionOut(r),
  publish: r.publish_data ? JSON.parse(r.publish_data) : null,
  publish_error: r.publish_error ?? null,
  run_url: r.run_url ?? null,
  published_at: r.published_at ?? null,
});

function note(b, required) {
  const n = b.review_note === undefined || b.review_note === null ? "" : clean(b.review_note, 300);
  if (n === null) throw new HttpError(400, "審核備註最多 300 字");
  if (required && !n) throw new HttpError(400, "退回時必須填寫原因（review_note）");
  return n || null;
}

// 觸發上架：有設定金鑰才先改成 publishing（避免 Actions 比狀態更新更早讀取），再呼叫掛鉤；掛鉤失敗或拋錯改成 failed
async function startPublish({ env, d }, row) {
  const db = env.DB;
  if (!githubConfigured(env)) {
    try {
      await d.onSubmissionApproved(row, env, d);
    } catch {
      // 未設定時掛鉤不會做事；拋錯不影響核准結果
    }
    // 重試時狀態仍是 failed，提示不能說「已核准」
    const message = row.status === "failed" ? "自動上架未設定（Worker 缺少 GITHUB_TOKEN 或 GITHUB_REPO），本次重試沒有送出，狀態維持上架失敗" : UNCONFIGURED;
    return { row, auto_publish: "unconfigured", message };
  }
  const cur = await first(db, "UPDATE submissions SET status = 'publishing', publish_error = NULL, run_url = NULL, updated_at = ? WHERE id = ? AND status IN ('approved', 'failed') RETURNING *", d.now(), row.id);
  if (!cur) throw new HttpError(409, "這筆投稿目前不能上架");
  let reason = null;
  try {
    const r = await d.onSubmissionApproved(cur, env, d);
    if (!r || !r.ok) reason = (r && r.reason) || "觸發 GitHub Actions 失敗";
  } catch {
    reason = "觸發 GitHub Actions 失敗（連線錯誤）";
  }
  if (reason) {
    const failed = await first(db, "UPDATE submissions SET status = 'failed', publish_error = ?, updated_at = ? WHERE id = ? AND status = 'publishing' RETURNING *", reason, d.now(), cur.id);
    return { row: failed || cur, auto_publish: "failed", message: reason };
  }
  return { row: cur, auto_publish: "dispatched", message: null };
}

export async function handleAdminApi(c) {
  const { request, url, env, d, user } = c;
  const db = env.DB;
  const m = request.method;
  const path = url.pathname;
  const now = d.now();
  let p;

  if (path === "/api/admin/submissions" && m === "GET") {
    const status = url.searchParams.get("status") || "pending";
    if (!SUB_STATUS.includes(status)) throw new HttpError(400, "status 不是有效的狀態");
    const rows = await all(db, "SELECT s.*, u.display_name AS submitter FROM submissions s JOIN users u ON u.id = s.user_id WHERE s.status = ? ORDER BY s.created_at ASC LIMIT 200", status);
    return jsonNew({ submissions: rows.map((r) => ({ ...adminOut(r), submitter: r.submitter })) });
  }
  if ((p = matchPath("/api/admin/submissions/:id/:verb", path)) && m === "POST" && (p.verb === "approve" || p.verb === "reject")) {
    const approve = p.verb === "approve";
    const b = await readJson(request);
    const reviewNote = note(b, !approve);
    let publish = null;
    if (approve && b.publish !== undefined && b.publish !== null) {
      const sub = await first(db, "SELECT name, address, category FROM submissions WHERE id = ?", p.id);
      if (sub) publish = JSON.stringify(validatePublish(b.publish, sub));
    }
    const row = await first(db, "UPDATE submissions SET status = ?, review_note = ?, publish_data = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' RETURNING *", approve ? "approved" : "rejected", reviewNote, publish, now, now, p.id);
    if (!row) {
      if (!(await first(db, "SELECT id FROM submissions WHERE id = ?", p.id))) throw new HttpError(404, "找不到這筆投稿");
      throw new HttpError(409, "這筆投稿已經審核過");
    }
    await audit(db, user.id, `submission.${p.verb}`, row.id, { review_note: reviewNote }, now).run();
    if (approve && row.publish_data) {
      const r = await startPublish(c, row);
      return jsonNew({ ...adminOut(r.row), auto_publish: r.auto_publish, message: r.message });
    }
    if (approve) {
      try {
        await d.onSubmissionApproved(row, env, d);
      } catch {
        // 沒有上架欄位時掛鉤不做事；拋錯不影響核准結果
      }
    }
    return jsonNew(adminOut(row));
  }
  if ((p = matchPath("/api/admin/submissions/:id/retry", path)) && m === "POST") {
    const b = await readJson(request);
    const cur = await first(db, "SELECT * FROM submissions WHERE id = ?", p.id);
    if (!cur) throw new HttpError(404, "找不到這筆投稿");
    if (cur.status !== "approved" && cur.status !== "failed") throw new HttpError(409, "只有已核准或上架失敗的投稿可以重試上架");
    let publish = cur.publish_data;
    if (b.publish !== undefined && b.publish !== null) publish = JSON.stringify(validatePublish(b.publish, cur));
    if (!publish) throw new HttpError(409, "尚未補齊上架欄位，請在 publish 帶上欄位");
    const row = await first(db, "UPDATE submissions SET publish_data = ?, updated_at = ? WHERE id = ? AND status IN ('approved', 'failed') RETURNING *", publish, now, p.id);
    if (!row) throw new HttpError(409, "這筆投稿目前不能重試上架");
    await audit(db, user.id, "submission.retry", row.id, null, now).run();
    const r = await startPublish(c, row);
    return jsonNew({ ...adminOut(r.row), auto_publish: r.auto_publish, message: r.message });
  }

  if (path === "/api/admin/trips" && m === "GET") {
    const vis = url.searchParams.get("visibility") || "pending";
    if (!TRIP_VIS.includes(vis)) throw new HttpError(400, "visibility 不是有效的值");
    const rows = await all(db, "SELECT t.*, u.display_name AS owner_name FROM trips t JOIN users u ON u.id = t.user_id WHERE t.visibility = ? ORDER BY t.updated_at ASC LIMIT 200", vis);
    return jsonNew({ trips: rows.map((r) => ({ ...tripOut(r), owner_name: r.owner_name })) });
  }
  if ((p = matchPath("/api/admin/trips/:id/:verb", path)) && m === "POST" && (p.verb === "approve" || p.verb === "reject")) {
    const approve = p.verb === "approve";
    const reviewNote = note(await readJson(request), !approve);
    const row = await first(db, "UPDATE trips SET visibility = ?, review_note = ?, updated_at = ? WHERE id = ? AND visibility = 'pending' RETURNING *", approve ? "public" : "rejected", reviewNote, now, p.id);
    if (!row) {
      if (!(await first(db, "SELECT id FROM trips WHERE id = ?", p.id))) throw new HttpError(404, "找不到這個行程");
      throw new HttpError(409, "這個行程不在待審狀態");
    }
    await audit(db, user.id, `trip.${p.verb}`, row.id, { review_note: reviewNote }, now).run();
    return jsonNew(tripOut(row));
  }
  if (path.startsWith("/api/admin/visit/")) return handleVisitAdmin(c); // 串門子：見 visit.js
  if (path.startsWith("/api/admin/auth/") || path.startsWith("/api/admin/users")) return handleAccountsAdmin(c); // 帳號與登入設定：見 api-admin-accounts.js
  return null;
}
