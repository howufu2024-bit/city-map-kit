// 審核後台「帳號與登入」分頁（第 3 階段）：登入方式與註冊方式設定、帳密使用者列表、產生重設碼、設定角色、建立帳號。
// 所有來自後端與使用者的文字一律用 textContent 或 value 設定，不使用 innerHTML（規則同 admin.js）。
// 後端端點見 worker/src/api-admin-accounts.js。由 admin.js 匯入，傳入它的 api、el、toast，避免重複實作。
import { validateCredentials } from "./auth-core.js";
import { revealable } from "./pw-reveal.js";

const METHOD_ZH = { password: "帳號密碼", line: "LINE", google: "Google" };
const REG_OPTIONS = [
  ["closed", "關閉（只有管理員能建立帳號）"],
  ["turnstile", "開放，加 Cloudflare Turnstile 人機驗證（建議）"],
  ["open", "開放，只靠頻率限制"],
];
const CRED_ERR = {
  badUsername: "帳號名稱須為 3 至 32 個英文字母、數字或 _ . -",
  pwShort: "密碼長度須為 8 至 128 個字元",
  pwLong: "密碼長度須為 8 至 128 個字元",
  pwControl: "密碼不可含控制字元",
  pwSameAsUser: "密碼不可與帳號名稱相同",
  nameLong: "顯示名稱最多 60 字",
};

const fmtTime = (t) => (t ? new Date(t).toLocaleString("zh-TW", { hour12: false }) : "");

export async function renderAccounts(box, api, el, toast) {
  box.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
  let settings;
  try {
    settings = await api("GET", "/api/admin/auth/settings");
  } catch (e) {
    box.replaceChildren(el("p", { class: "msg err", text: e.message }));
    return;
  }

  // ── 登入方式與註冊方式 ──
  const methodBoxes = {};
  const checks = el("div", { class: "checks" });
  for (const m of ["password", "line", "google"]) {
    const ok = settings.available.includes(m);
    const cb = el("input", { type: "checkbox", disabled: !ok });
    cb.checked = ok && settings.methods.includes(m);
    methodBoxes[m] = cb;
    checks.append(el("label", {}, cb, el("span", { text: METHOD_ZH[m] + (ok ? "" : "（Worker 尚未設定金鑰）"), class: ok ? "" : "muted" })));
  }
  const regRadios = {};
  const regBox = el("div", { class: "checks" });
  for (const [id, text] of REG_OPTIONS) {
    const r = el("input", { type: "radio", name: "reg-mode", value: id });
    r.checked = settings.registration === id;
    regRadios[id] = r;
    const note = id === "turnstile" && !settings.turnstile_configured ? "（尚未設定 Turnstile 金鑰）" : "";
    regBox.append(el("label", {}, r, el("span", { text: text + note })));
  }
  const setMsg = el("p", { class: "msg err", hidden: true });
  const save = el("button", { class: "primary", text: "儲存設定", onclick: async () => {
    setMsg.hidden = true;
    const methods = Object.keys(methodBoxes).filter((m) => methodBoxes[m].checked);
    const registration = REG_OPTIONS.map(([id]) => id).find((id) => regRadios[id].checked) || settings.registration;
    save.disabled = true;
    try {
      await api("PUT", "/api/admin/auth/settings", { methods, registration });
      toast("已儲存");
    } catch (e) {
      setMsg.textContent = e.message;
      setMsg.hidden = false;
    }
    save.disabled = false;
  } });
  const settingsCard = el("article", { class: "card" },
    el("h3", { text: "登入方式" }), checks,
    el("h3", { text: "註冊方式" }), regBox,
    el("div", { class: "actions" }, save), setMsg);

  // ── 重設碼顯示區 ──
  const codeBox = el("div", { "aria-live": "polite" });
  const showCode = (username, r) => {
    const code = el("code", { text: r.code });
    codeBox.replaceChildren(el("div", { class: "card" },
      el("h3", { text: `「${username}」的重設碼` }),
      el("p", {}, code),
      el("p", { class: "muted", text: "這組重設碼只會顯示這一次，請直接交給使用者。24 小時內有效。" }),
      el("p", { class: "muted", text: `到期時間：${fmtTime(r.expires_at)}` }),
      el("div", { class: "actions" },
        el("button", { text: "複製", onclick: async () => {
          try {
            await navigator.clipboard.writeText(r.code);
            toast("已複製重設碼");
          } catch {
            toast("無法複製，請手動選取");
          }
        } }),
        el("button", { class: "chip", text: "關閉", onclick: () => codeBox.replaceChildren() }))));
  };

  // ── 帳號列表 ──
  const listBox = el("div", { "aria-live": "polite" });
  const q = el("input", { type: "text", "aria-label": "帳號名稱開頭", maxlength: "32", placeholder: "帳號名稱開頭" });
  async function loadUsers() {
    listBox.replaceChildren(el("p", { class: "muted", text: "載入中…" }));
    let res;
    try {
      res = await api("GET", `/api/admin/users?q=${encodeURIComponent(q.value.trim())}`);
    } catch (e) {
      listBox.replaceChildren(el("p", { class: "msg err", text: e.message }));
      return;
    }
    if (!res.users.length) return listBox.replaceChildren(el("p", { class: "muted", text: "沒有符合的帳號。" }));
    listBox.replaceChildren(...res.users.map((u) => {
      const locked = u.locked_until && u.locked_until > Date.now();
      const isAdmin = u.role === "admin";
      const msg = el("p", { class: "msg err", hidden: true });
      return el("article", { class: "card" },
        el("h3", { text: u.username }),
        el("div", { class: "row" },
          el("span", { text: u.display_name }),
          el("span", { class: `badge ${isAdmin ? "ok" : ""}`, text: isAdmin ? "管理員" : "一般使用者" }),
          locked ? el("span", { class: "badge bad", text: `鎖定到 ${fmtTime(u.locked_until)}` }) : null,
          el("span", { text: `建立：${fmtTime(u.created_at)}` })),
        el("div", { class: "actions" },
          el("button", { text: "產生重設碼", onclick: async () => {
            msg.hidden = true;
            try {
              showCode(u.username, await api("POST", `/api/admin/users/${encodeURIComponent(u.id)}/reset-code`, {}));
            } catch (e) {
              msg.textContent = e.message;
              msg.hidden = false;
            }
          } }),
          el("button", { text: isAdmin ? "取消管理員" : "設為管理員", onclick: async () => {
            msg.hidden = true;
            try {
              await api("POST", `/api/admin/users/${encodeURIComponent(u.id)}/role`, { role: isAdmin ? "member" : "admin" });
              toast("已更新角色");
              loadUsers();
            } catch (e) {
              msg.textContent = e.message;
              msg.hidden = false;
            }
          } })),
        msg);
    }));
  }
  const searchForm = el("form", { class: "actions", onsubmit: (ev) => {
    ev.preventDefault();
    loadUsers();
  } }, q, el("button", { type: "submit", text: "搜尋" }));

  // ── 建立帳號 ──
  const cu = el("input", { type: "text", autocomplete: "off", autocapitalize: "none", maxlength: "64" });
  const cd = el("input", { type: "text", autocomplete: "off", maxlength: "60" });
  const cp = el("input", { type: "password", autocomplete: "new-password", maxlength: "256" });
  const cMsg = el("p", { class: "msg err", hidden: true });
  const createForm = el("form", { class: "fields", onsubmit: async (ev) => {
    ev.preventDefault();
    cMsg.hidden = true;
    const { values, errors } = validateCredentials({ username: cu.value, password: cp.value, display_name: cd.value });
    const first = errors.username || errors.password || errors.display_name;
    if (first) {
      cMsg.textContent = CRED_ERR[first] || first;
      cMsg.hidden = false;
      return;
    }
    try {
      await api("POST", "/api/admin/users", { username: cu.value, password: cp.value, display_name: values.display_name || values.username });
      toast("已建立帳號");
      cu.value = "";
      cd.value = "";
      cp.value = "";
      loadUsers();
    } catch (e) {
      cMsg.textContent = e.message;
      cMsg.hidden = false;
    }
  } },
  el("div", { class: "two" },
    el("label", { class: "f" }, el("span", { text: "帳號名稱" }), cu),
    el("label", { class: "f" }, el("span", { text: "顯示名稱" }), cd)),
  el("label", { class: "f" }, el("span", { text: "初始密碼（8 至 128 個字元）" }), revealable(cp)),
  el("div", { class: "actions" }, el("button", { type: "submit", text: "建立帳號" })), cMsg);

  box.replaceChildren(
    settingsCard,
    el("h2", { text: "帳號" }), searchForm, codeBox, listBox,
    el("h2", { text: "建立帳號" }), createForm);
  loadUsers();
}
