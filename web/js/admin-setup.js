// 審核後台「開站清單」分頁（第 6 階段步驟 10）：開站清單八項（手動項可勾選）與功能狀態面板。
// 資料來自 Worker 的 GET /api/setup/status（worker/src/api-setup.js）；手動項變更時 POST /api/setup/ack。
// 所有來自後端的文字一律用 textContent 或 value 設定，不使用 innerHTML；教學路徑只顯示純文字，不做連結。
// 由 admin.js 匯入，傳入它的 api、el、toast，避免重複實作。這個檔不在地圖主程式（main.js）的匯入圖內。
// 純函式 setupView 不碰 DOM，供 Node 測試。

export const MANUAL_ITEMS = ["site_identity", "map_preview", "legal"];
export const GUIDE_FALLBACK = "docs/setup/keys.md";
export const UNSUPPORTED_TEXT = "這個站台的資料代理尚未提供開站清單（需要新版 Worker 與遷移 0007）";

const ITEM_STATE_ZH = { done: "已完成", todo: "待辦", na: "不適用", unknown: "未知" };
const MODULE_STATE_ZH = { on: "已啟用", off: "未啟用", missing: "缺少金鑰" };
const FEATURE_STATE_ZH = { on: "開啟", off: "關閉" };

const str = (v) => (typeof v === "string" ? v : "");

// status → { rows, modules, features, code, migrationNeeded }
//   rows：開站清單每項 { id, title, state, stateText, manual, checked, note }
//   modules：功能狀態每個模組 { id, title, state, stateText, missing, guide }（guide 只有 missing 才有教學路徑字串）
//   features：城市功能旗標 { id, title, stateText }
export function setupView(status) {
  const s = status && typeof status === "object" ? status : {};
  const rows = (Array.isArray(s.checklist) ? s.checklist : []).map((c) => {
    const state = Object.hasOwn(ITEM_STATE_ZH, c?.state) ? c.state : "unknown";
    return {
      id: str(c?.id),
      title: str(c?.title),
      state,
      stateText: ITEM_STATE_ZH[state],
      manual: MANUAL_ITEMS.includes(c?.id) && state !== "na",
      checked: state === "done",
      note: str(c?.note),
    };
  });
  const modules = (Array.isArray(s.modules) ? s.modules : []).map((m) => {
    const state = Object.hasOwn(MODULE_STATE_ZH, m?.state) ? m.state : "off";
    const missing = Array.isArray(m?.missing) ? m.missing.filter((k) => typeof k === "string") : [];
    const g = str(m?.guide);
    return {
      id: str(m?.id),
      title: str(m?.title),
      state,
      stateText: MODULE_STATE_ZH[state],
      missing,
      guide: state === "missing" ? `教學：${g.startsWith(GUIDE_FALLBACK) ? g : GUIDE_FALLBACK}` : "",
    };
  });
  const features = (Array.isArray(s.features) ? s.features : []).map((f) => {
    const state = f?.state === "on" ? "on" : "off";
    return { id: str(f?.id), title: str(f?.title), state, stateText: FEATURE_STATE_ZH[state] };
  });
  let code = null;
  if (s.setup && typeof s.setup.code_open === "boolean") {
    code = s.setup.code_open
      ? { open: true, text: "第一位管理員設定碼（SETUP_CODE）仍開放：建立管理員、確認能登入後，請盡快刪除 SETUP_CODE secret。" }
      : { open: false, text: "設定碼已失效，可刪除 SETUP_CODE secret。" };
  }
  return { rows, modules, features, code, migrationNeeded: s.migration_needed === true };
}

// 端點不存在或暫時不可用（舊版 Worker 沒有 /api/setup/status、後端未啟用、連不上）時，只顯示提示文字
const isUnsupported = (e) => e && (e.status === 404 || e.status === 503 || e.status === 0);

export async function renderSetupChecklist(box, api, el, toast) {
  box.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
  let status;
  try {
    status = await api("GET", "/api/setup/status");
  } catch (e) {
    if (isUnsupported(e)) box.replaceChildren(el("p", { class: "muted setup-unsupported", text: UNSUPPORTED_TEXT }));
    else box.replaceChildren(el("p", { class: "msg err", text: e?.message || "載入失敗" }));
    return;
  }
  const v = setupView(status);
  const reload = () => renderSetupChecklist(box, api, el, toast);

  const rowEl = (r) => {
    const kids = [];
    if (r.manual) {
      const cb = el("input", { type: "checkbox", id: `setup-ack-${r.id}`, "aria-label": r.title });
      cb.checked = r.checked;
      cb.addEventListener("change", async () => {
        const done = cb.checked;
        cb.disabled = true;
        try {
          await api("POST", "/api/setup/ack", { item: r.id, done });
          toast("已記錄");
          await reload();
        } catch (e) {
          cb.checked = !done;
          cb.disabled = false;
          toast(e?.message || "儲存失敗");
        }
      });
      kids.push(cb);
    }
    kids.push(el("span", { class: "setup-title", text: r.title }), el("span", { class: `badge setup-state ${r.state === "done" ? "ok" : r.state === "todo" ? "bad" : ""}`, text: r.stateText }));
    if (r.note) kids.push(el("span", { class: "muted setup-note", text: r.note }));
    return el("li", { class: `setup-row state-${r.state}`, "data-id": r.id, "data-state": r.state }, kids);
  };

  const modEl = (m) => el("li", { class: `setup-mod state-${m.state}`, "data-id": m.id, "data-state": m.state },
    el("span", { class: "setup-title", text: m.title }),
    el("span", { class: `badge setup-state ${m.state === "on" ? "ok" : m.state === "missing" ? "bad" : ""}`, text: m.stateText }),
    m.state === "missing" ? el("span", { class: "setup-missing", text: `缺少：${m.missing.join("、")}` }) : null,
    m.state === "missing" ? el("span", { class: "muted setup-guide", text: m.guide }) : null);

  const parts = [];
  if (v.code) parts.push(el("p", { class: `msg setup-code${v.code.open ? " err" : ""}`, text: v.code.text }));
  if (v.migrationNeeded) parts.push(el("p", { class: "msg err setup-migration", text: "資料庫尚未套用遷移 0007，手動項目暫時無法儲存。" }));
  parts.push(
    el("section", {}, el("h2", { text: "開站清單" }), el("ul", { class: "setup-list", id: "setup-rows" }, v.rows.map(rowEl))),
    el("section", {}, el("h2", { text: "功能狀態" }), el("ul", { class: "setup-list", id: "setup-mods" }, v.modules.map(modEl))));
  if (v.features.length) {
    parts.push(el("section", {}, el("h2", { text: "城市功能旗標" }),
      el("ul", { class: "setup-list", id: "setup-features" }, v.features.map((f) => el("li", { class: `setup-feature state-${f.state}`, "data-id": f.id },
        el("span", { class: "setup-title", text: f.title }), el("span", { class: `badge setup-state ${f.state === "on" ? "ok" : ""}`, text: f.stateText }))))));
  }
  box.replaceChildren(...parts);
}
