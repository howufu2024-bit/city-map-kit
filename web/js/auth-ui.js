// 登入介面（N1）：工具列的登入鈕與一個對話框，裡面依序切換各個畫面——
// 登入（LINE、Google、本機模擬）、帳號選單、我的收藏、我的投稿、新增景點投稿、我的行程、行程編輯與分享、刪除帳號。
// 所有來自 API 或使用者的文字一律用 textContent 或表單的 value 寫入，不用 innerHTML 拼接（店名可含 < >）；innerHTML 只放固定的內嵌 SVG。
import { CATEGORY_ZH, STORAGE_KEYS } from "./config.js";
import { SITE } from "./site.js";
import { CITY } from "./city.js";
import { tr, EN, catName, districtName, poiName, FOOD_CATS, SPOT_CATS } from "./i18n.js";
import { readKey, writeKey, toast, copyText } from "./store.js";
import { errorText } from "./auth.js";
import { LIMITS, validateSubmission, validateCredentials, tripPayload, moveItem, addStop, draftFromTrip, shareLink } from "./auth-core.js";

const CATEGORIES = [...FOOD_CATS, ...SPOT_CATS];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function btn(cls, text, onClick) {
  const b = el("button", cls, text);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}

const ICON = {
  user: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.4" r="3.8" fill="currentColor"/><path d="M4.6 20c.6-4 3.6-6 7.4-6s6.8 2 7.4 6z" fill="currentColor"/></svg>`,
  up: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 14.5 12 8.5 18 14.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  down: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9.5 12 15.5 18 9.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

const PROVIDER = { password: tr("帳號密碼", "Username and password"), line: "LINE", google: "Google", mock: tr("模擬登入", "Mock sign-in") };
const SUB_STATUS = {
  pending: [tr("審核中", "Under review"), "wait"],
  approved: [tr("已核准", "Approved"), "ok"],
  rejected: [tr("未通過", "Not approved"), "no"],
  publishing: [tr("上架中", "Publishing"), "wait"],
  published: [tr("已上架", "Published"), "ok"],
  failed: [tr("上架失敗", "Publishing failed"), "no"],
};
const VIS = {
  link: tr("僅連結可見", "Link only"),
  pending: tr("公開審核中", "Public review pending"),
  public: tr("已公開", "Public"),
  rejected: tr("公開申請未通過", "Public request not approved"),
};
const FIELD_ERR = {
  required: tr("必填", "Required"),
  tooLong: tr("字數超過上限", "Too long"),
  badUrl: tr("必須是 https 開頭的網址（Google 地圖連結或官網）", "Must be an https link (a Google Maps link or the official site)"),
  badCategory: tr("請選擇分類", "Choose a category"),
  badUsername: tr("帳號名稱須為 3 至 32 個英文字母、數字或 _ . -", "Username must be 3 to 32 letters, digits or _ . -"),
  pwShort: tr("密碼長度須為 8 至 128 個字元", "Password must be 8 to 128 characters"),
  pwLong: tr("密碼長度須為 8 至 128 個字元", "Password must be 8 to 128 characters"),
  pwControl: tr("密碼不可含控制字元", "Password must not contain control characters"),
  pwSameAsUser: tr("密碼不可與帳號名稱相同", "Password must differ from the username"),
  nameLong: tr("顯示名稱最多 60 字", "Display name is limited to 60 characters"),
  mismatch: tr("兩次輸入的密碼不一致", "The two passwords do not match"),
};
const fmtDate = (ms) => new Date(ms).toLocaleDateString(EN ? "en" : "zh-TW");

export function createAuthUi({ auth, favs, getPoi, onShowPoi, onPreview }) {
  const app = document.getElementById("app");
  const loginBtn = document.getElementById("btn-login");

  // ── 行程草稿：存在 localStorage，關掉分頁後還在；登出與刪除帳號時清掉 ──
  let draft = null;
  try {
    const d = JSON.parse(readKey(STORAGE_KEYS.tripDraft) || "null");
    if (d && typeof d === "object" && Array.isArray(d.stops)) draft = { id: d.id || null, title: String(d.title || ""), stops: d.stops.filter((s) => s && typeof s.poi === "string").map((s) => ({ poi: s.poi, arrive: s.arrive || "", stay: s.stay || "" })), share_token: d.share_token || null, visibility: d.visibility || null, review_note: d.review_note || null };
  } catch {
    draft = null;
  }
  const saveDraft = () => writeKey(STORAGE_KEYS.tripDraft, draft ? JSON.stringify(draft) : null);
  const newDraft = () => ({ id: null, title: tr(`我的${SITE.city.zh}行程`, `My ${SITE.city.en} trip`), stops: [], share_token: null, visibility: null, review_note: null });
  const poiLabel = (id) => {
    const p = getPoi(id);
    return p ? poiName(p, null) : id;
  };

  // ── 工具列按鈕 ──
  function paintButton() {
    const s = auth.status;
    loginBtn.hidden = !(s === "in" || s === "out");
    if (loginBtn.hidden) return;
    loginBtn.replaceChildren();
    const me = auth.me;
    if (s === "in" && me) {
      const av = el("span", "acct-av");
      if (me.avatar_url) {
        const img = el("img");
        img.alt = "";
        img.referrerPolicy = "no-referrer";
        img.width = 24;
        img.height = 24;
        img.addEventListener("error", () => (av.innerHTML = ICON.user), { once: true });
        img.src = me.avatar_url;
        av.append(img);
      } else av.innerHTML = ICON.user;
      loginBtn.append(av, el("span", "acct-name", me.display_name));
      if (draft?.stops.length) loginBtn.append(el("i", "acct-badge", String(draft.stops.length)));
      const label = tr(`帳號：${me.display_name}`, `Account: ${me.display_name}`);
      loginBtn.setAttribute("aria-label", label);
      loginBtn.title = label;
    } else {
      const ic = el("span", "acct-av");
      ic.innerHTML = ICON.user;
      loginBtn.append(ic, el("span", "acct-name", tr("登入", "Sign in")));
      loginBtn.setAttribute("aria-label", tr("登入", "Sign in"));
      loginBtn.title = tr("登入", "Sign in");
    }
    loginBtn.classList.toggle("on", s === "in");
  }

  // ── 對話框外殼 ──
  const box = el("div", "acct");
  box.hidden = true;
  const card = el("div", "acct-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-labelledby", "acct-title");
  box.append(card);
  app.append(box);
  let returnFocus = null;
  let seq = 0; // 畫面序號：非同步載入完成時，畫面已換掉就不再寫入

  function frame(title, back = null) {
    seq++;
    card.replaceChildren();
    const head = el("header", "acct-head");
    if (back) {
      const b = btn("acct-back", `‹ ${back.label}`, back.go);
      head.append(b);
    }
    const h = el("h2", "", title);
    h.id = "acct-title";
    h.tabIndex = -1;
    const x = btn("acct-x", "×", hide);
    x.setAttribute("aria-label", tr("關閉", "Close"));
    head.append(h, x);
    const body = el("div", "acct-body");
    card.append(head, body);
    card.scrollTop = 0;
    return body;
  }
  const focusTitle = () => card.querySelector("#acct-title")?.focus({ preventScroll: true });
  const errBox = () => {
    const p = el("p", "acct-err");
    p.setAttribute("role", "alert");
    p.hidden = true;
    return p;
  };
  const showErr = (p, msg) => {
    p.textContent = msg;
    p.hidden = !msg;
  };
  const backTo = (label, go) => ({ label, go });
  const toMenu = backTo(tr("帳號", "Account"), () => viewMenu());

  async function load(body, work, render) {
    const my = seq;
    const wait = el("p", "acct-muted", tr("載入中…", "Loading…"));
    body.append(wait);
    try {
      const data = await work();
      if (my !== seq) return;
      wait.remove();
      render(data);
    } catch (e) {
      if (my !== seq) return;
      wait.remove();
      const p = errBox();
      showErr(p, errorText(e));
      body.append(p);
    }
  }

  // 登入前的同意說明：兩個詞是連結，英文模式連英文頁（只用 createElement 與 textContent 組成）
  function consentNote() {
    const p = el("p", "acct-consent");
    const link = (href, text) => {
      const a = el("a", "", text);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      return a;
    };
    const terms = link(EN ? "/en/terms/" : "/terms/", tr("服務條款", "Terms of Service"));
    const privacy = link(EN ? "/en/privacy/" : "/privacy/", tr("隱私權政策", "Privacy Policy"));
    if (EN) p.append("By signing in, you agree to the ", terms, " and ", privacy, ".");
    else p.append("登入即表示你同意", terms, "與", privacy);
    return p;
  }

  // ── 登入 ──
  function viewLogin() {
    const body = frame(tr("登入", "Sign in"));
    body.append(el("p", "acct-note", tr("登入後可以收藏景點、跨裝置同步集章、投稿新景點，並分享自己的一日行程。用 LINE 或 Google 登入時，只會儲存登入服務給的使用者代號、顯示名稱與頭像網址；用帳號密碼登入時，只會儲存帳號名稱、顯示名稱與加密後的密碼。都不收 email。", "Sign in to save places, sync stamps across devices, submit new places and share your own day trip. With LINE or Google we only store the user ID, display name and avatar URL from the sign-in service. With a username and password we only store the username, display name and an encrypted password hash. We never collect your email.")));
    const methods = auth.methods;
    if (methods.includes("password")) {
      const f = el("form", "acct-form");
      f.noValidate = true;
      const u = textField(f, tr("帳號名稱", "Username"), { max: 64 });
      u.autocomplete = "username";
      u.autocapitalize = "none";
      u.spellcheck = false;
      const p = textField(f, tr("密碼", "Password"), { type: "password", max: 256 });
      p.autocomplete = "current-password";
      const gErr = errBox();
      const go = btn("acct-btn primary", tr("登入", "Sign in"));
      go.type = "submit";
      f.append(gErr, go);
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        showErr(gErr, "");
        if (!u.value.trim() || !p.value) return showErr(gErr, tr("請輸入帳號名稱與密碼", "Enter your username and password"));
        go.disabled = true;
        try {
          const m = await auth.passwordLogin(u.value.trim(), p.value);
          toast(tr(`登入成功，${m.display_name}`, `Signed in as ${m.display_name}`));
        } catch (err) {
          showErr(gErr, errorText(err));
          go.disabled = false;
        }
      });
      body.append(f);
      const links = el("p", "acct-links");
      if (auth.registration !== "closed") links.append(btn("acct-link", tr("註冊新帳號", "Create an account"), () => viewRegister()));
      links.append(btn("acct-link", tr("忘記密碼", "Forgot password"), () => viewReset()));
      body.append(links);
    }
    if (methods.includes("line") || methods.includes("google")) {
      const list = el("div", "acct-list");
      if (methods.includes("line")) list.append(btn("acct-provider line", tr("用 LINE 登入", "Sign in with LINE"), () => location.assign(auth.loginUrl("line"))));
      if (methods.includes("google")) list.append(btn("acct-provider google", tr("用 Google 登入", "Sign in with Google"), () => location.assign(auth.loginUrl("google"))));
      body.append(list);
    }
    body.append(consentNote());
    if (auth.mockEnabled) {
      const f = el("form", "acct-mock");
      f.append(el("h3", "acct-sub", tr("本機模擬登入（只在 localhost 顯示）", "Local mock sign-in (shown on localhost only)")));
      const nameIn = textField(f, tr("顯示名稱", "Display name"), { value: tr("測試使用者", "Test user"), max: 60 });
      const subIn = textField(f, tr("帳號代號", "Account ID"), { value: "tester", max: 60 });
      const go = btn("acct-btn", tr("模擬登入", "Mock sign-in"));
      go.type = "submit";
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        location.assign(auth.mockUrl(nameIn.value.trim() || "tester", subIn.value.trim() || "tester"));
      });
      f.append(go);
      body.append(f);
    }
    focusTitle();
  }

  // 密碼欄位：textField 加上 password 型態與 autocomplete
  function pwField(form, label, { hint = "", ac = "new-password" } = {}) {
    const inp = textField(form, label, { type: "password", max: 256, hint });
    inp.autocomplete = ac;
    return inp;
  }

  // Cloudflare Turnstile：動態載入一次，之後重用
  let turnstileLoad = null;
  function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (!turnstileLoad) {
      turnstileLoad = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        s.async = true;
        s.onload = () => resolve(window.turnstile);
        s.onerror = () => {
          turnstileLoad = null;
          reject(new Error("turnstile"));
        };
        document.head.append(s);
      });
    }
    return turnstileLoad;
  }

  // ── 註冊 ──
  function viewRegister() {
    const body = frame(tr("註冊新帳號", "Create an account"), backTo(tr("登入", "Sign in"), () => viewLogin()));
    const f = el("form", "acct-form");
    f.noValidate = true;
    const u = textField(f, tr("帳號名稱", "Username"), { max: 64, hint: tr("3 至 32 個英文字母、數字或 _ . -，登入用，不能更改。", "3 to 32 letters, digits or _ . - . Used to sign in and cannot be changed.") });
    u.autocomplete = "username";
    u.autocapitalize = "none";
    u.spellcheck = false;
    const dn = textField(f, tr("顯示名稱", "Display name"), { max: 60, hint: tr("其他人看到的名字，可用中文。", "The name other people see. Any language works.") });
    dn.autocomplete = "nickname";
    const p1 = pwField(f, tr("密碼", "Password"), { hint: tr("8 至 128 個字元。", "8 to 128 characters.") });
    const p2 = pwField(f, tr("再輸入一次密碼", "Enter the password again"));
    const needTs = auth.registration === "turnstile" && !!auth.turnstileSiteKey;
    let token = "";
    let widget = null;
    const tsBox = el("div", "acct-turnstile");
    const tsNote = el("p", "acct-muted", tr("請先完成人機驗證", "Please complete the human check first"));
    const gErr = errBox();
    const go = btn("acct-btn primary", tr("註冊", "Create account"));
    go.type = "submit";
    if (needTs) {
      go.disabled = true;
      f.append(tsBox, tsNote);
    }
    f.append(gErr, go);
    const my = seq;
    if (needTs) {
      loadTurnstile().then(
        (ts) => {
          if (my !== seq) return;
          const lock = () => {
            token = "";
            go.disabled = true;
            tsNote.hidden = false;
          };
          widget = ts.render(tsBox, {
            sitekey: auth.turnstileSiteKey,
            action: "register",
            callback: (t) => {
              token = t;
              go.disabled = false;
              tsNote.hidden = true;
            },
            "expired-callback": lock,
            "error-callback": lock,
          });
        },
        () => showErr(gErr, tr("無法載入人機驗證，請檢查網路後重試。", "Could not load the human check. Check your connection and try again."))
      );
    }
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr(gErr, "");
      const { values, errors } = validateCredentials({ username: u.value, password: p1.value, display_name: dn.value });
      u._err(errors.username);
      p1._err(errors.password);
      dn._err(errors.display_name);
      p2._err(!errors.password && p1.value !== p2.value ? "mismatch" : "");
      const first = [u, dn, p1, p2].find((x) => x.getAttribute("aria-invalid") === "true");
      if (first) return first.focus();
      if (needTs && !token) return showErr(gErr, tr("請先完成人機驗證", "Please complete the human check first"));
      go.disabled = true;
      try {
        const m = await auth.register({ username: u.value, password: p1.value, display_name: values.display_name || u.value.trim(), turnstile_token: token });
        toast(tr(`註冊成功，歡迎 ${m.display_name}`, `Account created. Welcome, ${m.display_name}`));
      } catch (err) {
        showErr(gErr, errorText(err));
        if (needTs) {
          token = "";
          tsNote.hidden = false;
          try {
            window.turnstile?.reset(widget);
          } catch {
            // 元件已被移除時忽略
          }
        } else go.disabled = false;
      }
    });
    body.append(f);
    focusTitle();
  }

  // ── 忘記密碼（沒有寄信功能，靠站長在後台產生的重設碼）──
  function viewReset() {
    const body = frame(tr("忘記密碼", "Forgot password"), backTo(tr("登入", "Sign in"), () => viewLogin()));
    body.append(el("p", "acct-note", tr("本站沒有寄信功能。請聯絡站長，在後台為你產生重設碼，再回到這裡設定新密碼。重設碼 24 小時內有效，只能用一次。", "This site cannot send email. Ask the site owner to generate a reset code for you in the admin console, then come back here to set a new password. The code is valid for 24 hours and works once.")));
    const f = el("form", "acct-form");
    f.noValidate = true;
    const u = textField(f, tr("帳號名稱", "Username"), { max: 64 });
    u.autocomplete = "username";
    u.autocapitalize = "none";
    u.spellcheck = false;
    const code = textField(f, tr("重設碼", "Reset code"), { max: 64 });
    code.autocapitalize = "none";
    code.spellcheck = false;
    const p1 = pwField(f, tr("新密碼", "New password"), { hint: tr("8 至 128 個字元。", "8 to 128 characters.") });
    const p2 = pwField(f, tr("再輸入一次新密碼", "Enter the new password again"));
    const gErr = errBox();
    const go = btn("acct-btn primary", tr("設定新密碼", "Set new password"));
    go.type = "submit";
    f.append(gErr, go);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr(gErr, "");
      const { errors } = validateCredentials({ username: u.value, password: p1.value, display_name: "" });
      u._err(errors.username);
      p1._err(errors.password);
      p2._err(!errors.password && p1.value !== p2.value ? "mismatch" : "");
      code._err(code.value.trim() ? "" : "required");
      const first = [u, code, p1, p2].find((x) => x.getAttribute("aria-invalid") === "true");
      if (first) return first.focus();
      go.disabled = true;
      try {
        await auth.resetPassword({ username: u.value, code: code.value.trim(), new_password: p1.value });
        toast(tr("密碼已重設，已為你登入", "Password reset. You are now signed in."));
      } catch (err) {
        showErr(gErr, errorText(err));
        go.disabled = false;
      }
    });
    body.append(f);
    focusTitle();
  }

  // ── 變更密碼 ──
  function viewChangePassword() {
    const body = frame(tr("變更密碼", "Change password"), toMenu);
    const f = el("form", "acct-form");
    f.noValidate = true;
    const cur = pwField(f, tr("目前密碼", "Current password"), { ac: "current-password" });
    const p1 = pwField(f, tr("新密碼", "New password"), { hint: tr("8 至 128 個字元。", "8 to 128 characters.") });
    const p2 = pwField(f, tr("再輸入一次新密碼", "Enter the new password again"));
    const gErr = errBox();
    const go = btn("acct-btn primary", tr("變更密碼", "Change password"));
    go.type = "submit";
    f.append(gErr, go);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr(gErr, "");
      const { errors } = validateCredentials({ username: "", password: p1.value, display_name: "" });
      cur._err(cur.value ? "" : "required");
      p1._err(errors.password);
      p2._err(!errors.password && p1.value !== p2.value ? "mismatch" : "");
      const first = [cur, p1, p2].find((x) => x.getAttribute("aria-invalid") === "true");
      if (first) return first.focus();
      go.disabled = true;
      try {
        await auth.changePassword(cur.value, p1.value);
        toast(tr("密碼已變更，其他裝置已登出", "Password changed. Other devices were signed out."));
        viewMenu();
      } catch (err) {
        showErr(gErr, errorText(err));
        go.disabled = false;
      }
    });
    body.append(f);
    focusTitle();
  }

  // 表單欄位：回傳 input（label 與 input 以 for 關聯）
  let fieldN = 0;
  function textField(form, label, { value = "", max = 100, type = "text", ph = "", textarea = false, hint = "" } = {}) {
    const id = `acct-f${++fieldN}`;
    const wrap = el("div", "acct-field");
    const lab = el("label", "", label);
    lab.htmlFor = id;
    const inp = el(textarea ? "textarea" : "input");
    inp.id = id;
    if (!textarea) inp.type = type;
    else inp.rows = 3;
    inp.maxLength = max;
    inp.value = value;
    inp.autocomplete = "off";
    if (ph) inp.placeholder = ph;
    wrap.append(lab, inp);
    if (hint) {
      const h = el("small", "", hint);
      h.id = `${id}-h`;
      inp.setAttribute("aria-describedby", h.id);
      wrap.append(h);
    }
    const err = el("small", "acct-ferr");
    err.id = `${id}-e`;
    err.hidden = true;
    wrap.append(err);
    inp._err = (code) => {
      err.textContent = code ? FIELD_ERR[code] || code : "";
      err.hidden = !code;
      inp.setAttribute("aria-invalid", code ? "true" : "false");
      if (code) inp.setAttribute("aria-describedby", `${id}-e`);
    };
    form.append(wrap);
    return inp;
  }

  // ── 帳號選單 ──
  function viewMenu() {
    const me = auth.me;
    if (!me) return viewLogin();
    const body = frame(tr("我的帳號", "My account"));
    const who = el("div", "acct-who");
    const av = el("span", "acct-av big");
    if (me.avatar_url) {
      const img = el("img");
      img.alt = "";
      img.referrerPolicy = "no-referrer";
      img.width = 48;
      img.height = 48;
      img.addEventListener("error", () => (av.innerHTML = ICON.user), { once: true });
      img.src = me.avatar_url;
      av.append(img);
    } else av.innerHTML = ICON.user;
    const nm = el("div", "acct-who-t");
    nm.append(el("b", "", me.display_name), el("small", "", tr(`以 ${PROVIDER[me.provider] || me.provider} 登入`, `Signed in with ${PROVIDER[me.provider] || me.provider}`)));
    who.append(av, nm);
    body.append(who);
    const list = el("div", "acct-list");
    const item = (text, go, cls = "") => {
      const b = btn(`acct-item ${cls}`, text, go);
      list.append(b);
      return b;
    };
    item(tr("投稿新景點", "Submit a new place"), () => viewSubmit(), "lead");
    item(tr("我的收藏", "Saved places"), viewFavs);
    item(tr("我的投稿", "My submissions"), viewSubs);
    const t = item(tr("我的行程", "My trips"), viewTrips);
    if (draft?.stops.length) t.append(el("em", "", tr(`編輯中 ${draft.stops.length} 站`, `Editing: ${draft.stops.length} ${draft.stops.length === 1 ? "stop" : "stops"}`)));
    // 管理者才顯示審核後台入口（後台只有中文版）；網址由 /api/me 的 admin_url 提供，公開程式不寫死後台路徑
    const adminUrl = me.is_admin && typeof me.admin_url === "string" && me.admin_url.startsWith("/") && !me.admin_url.startsWith("//") ? me.admin_url : "";
    if (adminUrl) item(tr("審核後台", "Review console"), () => location.assign(adminUrl));
    if (me.has_password) item(tr("變更密碼", "Change password"), viewChangePassword);
    item(tr("登出", "Sign out"), doLogout);
    item(tr("刪除帳號", "Delete account"), viewDelete, "danger");
    body.append(list);
    focusTitle();
  }

  async function doLogout() {
    try {
      await auth.logout();
      draft = null;
      saveDraft();
      hide();
      toast(tr("已登出", "Signed out"));
    } catch (e) {
      toast(errorText(e));
    }
  }

  // ── 我的收藏 ──
  function viewFavs() {
    const body = frame(tr("我的收藏", "Saved places"), toMenu);
    load(
      body,
      () => auth.request("GET", "/api/favorites"),
      ({ favorites }) => {
        if (!favorites.length) {
          body.append(el("p", "acct-muted", tr("還沒有收藏。在景點卡按「收藏」就會出現在這裡。", "Nothing saved yet. Tap Save on a place card and it will show up here.")));
          return;
        }
        const ul = el("ul", "acct-rows");
        for (const f of favorites) {
          const p = getPoi(f.poi);
          const li = el("li", "acct-row");
          const go = btn("acct-row-main", "", () => {
            hide();
            onShowPoi(f.poi);
          });
          go.append(el("b", "", p ? poiName(p, null) : f.poi), el("small", "", p ? [districtName(p.district), catName(p.category)].join(" · ") : tr("地圖上已沒有這個景點", "No longer on the map")));
          if (!p) go.disabled = true;
          const del = btn("acct-ico", "", async () => {
            try {
              await auth.request("DELETE", `/api/favorites/${encodeURIComponent(f.poi)}`);
              if (favs.has(f.poi)) favs.toggle(f.poi);
              li.remove();
              if (!ul.children.length) viewFavs();
            } catch (e) {
              toast(errorText(e));
            }
          });
          del.innerHTML = ICON.trash;
          del.setAttribute("aria-label", tr("取消收藏", "Remove from saved"));
          del.title = tr("取消收藏", "Remove from saved");
          li.append(go, del);
          ul.append(li);
        }
        body.append(ul);
      }
    );
    focusTitle();
  }

  // ── 我的投稿 ──
  function viewSubs() {
    const body = frame(tr("我的投稿", "My submissions"), toMenu);
    const add = btn("acct-btn primary", tr("投稿新景點", "Submit a new place"), () => viewSubmit());
    body.append(add);
    load(
      body,
      () => auth.request("GET", "/api/submissions/mine"),
      ({ submissions }) => {
        if (!submissions.length) {
          body.append(el("p", "acct-muted", tr("還沒有投稿。", "No submissions yet.")));
          return;
        }
        const ul = el("ul", "acct-rows cards");
        for (const s of submissions) {
          const li = el("li", "acct-sub-card");
          const [label, tone] = SUB_STATUS[s.status] || [s.status, "wait"];
          const top = el("div", "acct-sub-top");
          top.append(el("b", "", s.name), el("span", `acct-chip ${tone}`, label));
          li.append(top);
          li.append(el("small", "", [CATEGORY_ZH[s.category] ? catName(s.category) : s.category, s.address].filter(Boolean).join(" · ")));
          if (s.note) li.append(el("p", "acct-sub-note", s.note));
          if (s.status === "rejected" && s.review_note) li.append(el("p", "acct-sub-why", tr(`未通過原因：${s.review_note}`, `Reason: ${s.review_note}`)));
          else if (s.status === "failed" && s.review_note) li.append(el("p", "acct-sub-why", tr(`失敗原因：${s.review_note}`, `Reason: ${s.review_note}`)));
          const meta = el("div", "acct-sub-meta");
          meta.append(el("span", "", fmtDate(s.created_at)));
          if (/^https:\/\//.test(s.source_url)) {
            const a = el("a", "", tr("來源", "Source"));
            a.href = s.source_url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            meta.append(a);
          }
          li.append(meta);
          const acts = el("div", "acct-acts");
          if (s.status === "pending") {
            acts.append(
              btn("acct-btn quiet", tr("撤回投稿", "Withdraw"), async () => {
                try {
                  await auth.request("DELETE", `/api/submissions/${encodeURIComponent(s.id)}`);
                  viewSubs();
                } catch (e) {
                  toast(errorText(e));
                }
              })
            );
          }
          if (s.status === "published" && s.poi_id && getPoi(s.poi_id)) {
            acts.append(
              btn("acct-btn", tr("在地圖查看", "Show on map"), () => {
                hide();
                onShowPoi(s.poi_id);
              })
            );
          }
          if (acts.children.length) li.append(acts);
          ul.append(li);
        }
        body.append(ul);
      }
    );
    focusTitle();
  }

  // ── 投稿表單 ──
  function viewSubmit(values = {}) {
    const body = frame(tr("投稿新景點", "Submit a new place"), toMenu);
    body.append(el("p", "acct-note", tr("管理者審核通過後，會自動出現在地圖上。每人每日最多投稿 5 筆。", "After an administrator approves it, the place appears on the map automatically. Up to 5 submissions per person per day.")));
    const f = el("form", "acct-form");
    f.noValidate = true;
    const name = textField(f, tr("店名或景點名", "Place name"), { value: values.name || "", max: LIMITS.name });
    const address = textField(f, tr("地址", "Address"), { value: values.address || "", max: LIMITS.address, ph: tr(`${CITY.address_prefix}…`, `${CITY.name_en} …`) });
    // 分類下拉：美食與景點兩組，文字用既有分類名稱
    const catId = `acct-f${++fieldN}`;
    const catWrap = el("div", "acct-field");
    const catLab = el("label", "", tr("分類", "Category"));
    catLab.htmlFor = catId;
    const cat = el("select");
    cat.id = catId;
    const ph = el("option", "", tr("請選擇…", "Choose…"));
    ph.value = "";
    cat.append(ph);
    for (const [label, list] of [[tr("美食", "Food"), FOOD_CATS], [tr("景點", "Sights"), SPOT_CATS]]) {
      const g = el("optgroup");
      g.label = label;
      for (const c of list) {
        const o = el("option", "", catName(c));
        o.value = c;
        g.append(o);
      }
      cat.append(g);
    }
    cat.value = values.category || "";
    const catErr = el("small", "acct-ferr");
    catErr.hidden = true;
    cat._err = (code) => {
      catErr.textContent = code ? FIELD_ERR[code] : "";
      catErr.hidden = !code;
      cat.setAttribute("aria-invalid", code ? "true" : "false");
    };
    catWrap.append(catLab, cat, catErr);
    f.append(catWrap);
    const note = textField(f, tr("一句推薦（選填）", "One-line recommendation (optional)"), { value: values.note || "", max: LIMITS.note, textarea: true });
    const url = textField(f, tr("來源網址", "Source link"), { value: values.source_url || "", max: LIMITS.url, type: "url", ph: "https://", hint: tr("Google 地圖連結或店家官網，必須是 https 開頭。", "A Google Maps link or the official website. Must start with https.") });
    const gErr = errBox();
    const send = btn("acct-btn primary", tr("送出投稿", "Submit"));
    send.type = "submit";
    f.append(gErr, send);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr(gErr, "");
      const { values: v, errors } = validateSubmission({ name: name.value, address: address.value, category: cat.value, note: note.value, source_url: url.value }, CATEGORIES);
      name._err(errors.name);
      address._err(errors.address);
      cat._err(errors.category);
      note._err(errors.note);
      url._err(errors.source_url);
      const first = [name, address, cat, note, url].find((x) => x.getAttribute("aria-invalid") === "true");
      if (first) {
        first.focus();
        return;
      }
      send.disabled = true;
      try {
        await auth.request("POST", "/api/submissions", v);
        viewSubmitted();
      } catch (err) {
        const daily = err.status === 429 && /每日最多投稿/.test(err.message || "");
        showErr(gErr, daily ? tr("今天的投稿已達上限（每人每日 5 筆），明天再試。", "You have reached today's limit of 5 submissions. Please try again tomorrow.") : errorText(err));
        send.disabled = false;
      }
    });
    body.append(f);
    focusTitle();
  }
  function viewSubmitted() {
    const body = frame(tr("投稿已送出", "Submitted"), toMenu);
    const ok = el("p", "acct-ok", tr("已送出，審核通過後會自動出現在地圖上", "Submitted. Once approved, it will appear on the map automatically."));
    ok.setAttribute("role", "status");
    body.append(ok);
    const acts = el("div", "acct-acts");
    acts.append(btn("acct-btn primary", tr("看我的投稿", "View my submissions"), viewSubs), btn("acct-btn", tr("再投一筆", "Submit another"), () => viewSubmit()));
    body.append(acts);
    focusTitle();
  }

  // ── 我的行程 ──
  function viewTrips() {
    const body = frame(tr("我的行程", "My trips"), toMenu);
    const acts = el("div", "acct-acts");
    if (draft && !draft.id && draft.stops.length) acts.append(btn("acct-btn primary", tr(`繼續編輯草稿（${draft.stops.length} 站）`, `Continue draft (${draft.stops.length} ${draft.stops.length === 1 ? "stop" : "stops"})`), () => viewTripEdit()));
    acts.append(
      btn("acct-btn", tr("新增行程", "New trip"), () => {
        draft = newDraft();
        saveDraft();
        paintButton();
        viewTripEdit();
      })
    );
    body.append(acts);
    load(
      body,
      () => auth.request("GET", "/api/trips/mine"),
      ({ trips }) => {
        if (!trips.length) {
          body.append(el("p", "acct-muted", tr("還沒有儲存的行程。按「新增行程」，再到地圖上點景點卡的「加入我的行程」。", "No saved trips yet. Tap New trip, then use Add to my trip on place cards.")));
          return;
        }
        const ul = el("ul", "acct-rows cards");
        for (const t of trips) {
          const li = el("li", "acct-sub-card");
          const top = el("div", "acct-sub-top");
          top.append(el("b", "", t.title), el("span", `acct-chip ${t.visibility === "public" ? "ok" : t.visibility === "rejected" ? "no" : "wait"}`, VIS[t.visibility] || t.visibility));
          li.append(top, el("small", "", tr(`${t.stops.length} 站 · 更新於 ${fmtDate(t.updated_at)}`, `${t.stops.length} stops · updated ${fmtDate(t.updated_at)}`)));
          const a = el("div", "acct-acts");
          a.append(
            btn("acct-btn", tr("編輯與分享", "Edit and share"), () => {
              draft = draftFromTrip(t);
              Object.assign(draft, { share_token: t.share_token, visibility: t.visibility, review_note: t.review_note });
              saveDraft();
              paintButton();
              viewTripEdit();
            }),
            btn("acct-btn quiet", tr("在地圖上看", "View on map"), () => {
              if (onPreview(t, auth.me?.display_name || "")) hide();
            })
          );
          li.append(a);
          ul.append(li);
        }
        body.append(ul);
      }
    );
    focusTitle();
  }

  // 行程編輯：draft 的各欄位直接綁輸入；每次變動寫回 localStorage
  function viewTripEdit(message = "") {
    if (!draft) {
      draft = newDraft();
      saveDraft();
    }
    const body = frame(draft.id ? tr("編輯行程", "Edit trip") : tr("新增行程", "New trip"), backTo(tr("我的行程", "My trips"), viewTrips));
    if (message) {
      const ok = el("p", "acct-ok", message);
      ok.setAttribute("role", "status");
      body.append(ok);
    }
    const f = el("form", "acct-form");
    f.noValidate = true;
    const title = textField(f, tr("行程名稱", "Trip title"), { value: draft.title, max: LIMITS.title });
    title.addEventListener("input", () => {
      draft.title = title.value;
      saveDraft();
    });
    const stopsBox = el("div", "acct-stops");
    const gErr = errBox();
    const renderStops = () => {
      stopsBox.replaceChildren();
      stopsBox.append(el("h3", "acct-sub", tr(`站點（${draft.stops.length} / ${LIMITS.stopsMax}）`, `Stops (${draft.stops.length} / ${LIMITS.stopsMax})`)));
      if (!draft.stops.length) {
        stopsBox.append(el("p", "acct-muted", tr("還沒有站點。關閉這個視窗，在地圖上點景點卡的「加入我的行程」。", "No stops yet. Close this window and tap Add to my trip on a place card.")));
        return;
      }
      const ol = el("ol", "acct-stoplist");
      draft.stops.forEach((s, i) => {
        const li = el("li", "acct-stop");
        const top = el("div", "acct-stop-top");
        top.append(el("span", "acct-no", String(i + 1)));
        const nm = el("span", "acct-stop-name");
        const p = getPoi(s.poi);
        nm.append(el("b", "", poiLabel(s.poi)), el("small", "", p ? [districtName(p.district), catName(p.category)].join(" · ") : ""));
        top.append(nm);
        const mv = (dir, icon, label) => {
          const b = btn("acct-ico", "", () => {
            draft.stops = moveItem(draft.stops, i, dir);
            saveDraft();
            renderStops();
            stopsBox.querySelectorAll(".acct-stop")[i + dir]?.querySelector(dir < 0 ? ".mv-up" : ".mv-down")?.focus();
          });
          b.classList.add(dir < 0 ? "mv-up" : "mv-down");
          b.innerHTML = icon;
          b.setAttribute("aria-label", label);
          b.title = label;
          b.disabled = (dir < 0 && i === 0) || (dir > 0 && i === draft.stops.length - 1);
          return b;
        };
        top.append(mv(-1, ICON.up, tr(`第 ${i + 1} 站上移`, `Move stop ${i + 1} up`)), mv(1, ICON.down, tr(`第 ${i + 1} 站下移`, `Move stop ${i + 1} down`)));
        const rm = btn("acct-ico danger", "", () => {
          draft.stops.splice(i, 1);
          saveDraft();
          paintButton();
          renderStops();
        });
        rm.innerHTML = ICON.trash;
        rm.setAttribute("aria-label", tr(`刪除第 ${i + 1} 站`, `Remove stop ${i + 1}`));
        rm.title = tr("刪除這一站", "Remove this stop");
        top.append(rm);
        const row = el("div", "acct-stop-time");
        const tl = el("label", "", tr("建議抵達", "Arrive"));
        const ti = el("input");
        ti.type = "time";
        ti.value = s.arrive || "";
        ti.addEventListener("input", () => {
          s.arrive = ti.value;
          saveDraft();
        });
        tl.append(ti);
        const sl = el("label", "", tr("停留（分鐘）", "Stay (min)"));
        const si = el("input");
        si.type = "number";
        si.min = String(LIMITS.stayMin);
        si.max = String(LIMITS.stayMax);
        si.step = "5";
        si.inputMode = "numeric";
        si.value = s.stay || "";
        si.addEventListener("input", () => {
          s.stay = si.value;
          saveDraft();
        });
        sl.append(si);
        row.append(tl, sl);
        li.append(top, row);
        ol.append(li);
      });
      stopsBox.append(ol);
    };
    renderStops();
    f.append(stopsBox, gErr);
    const acts = el("div", "acct-acts");
    const save = btn("acct-btn primary", tr("儲存行程", "Save trip"));
    save.type = "submit";
    acts.append(save, btn("acct-btn", tr("在地圖上預覽", "Preview on map"), () => {
      if (!draft.stops.length) return showErr(gErr, tr("先加入至少 1 站", "Add at least one stop first"));
      if (onPreview(draft, auth.me?.display_name || "")) hide();
    }));
    f.append(acts);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr(gErr, "");
      draft.title = title.value;
      const r = tripPayload(draft);
      title._err(r.errors.title);
      if (r.errors.title) return title.focus();
      if (r.errors.stops) return showErr(gErr, r.errors.stops === "tooFew" ? tr("至少要有 1 站", "At least 1 stop is required") : tr(`最多 ${LIMITS.stopsMax} 站`, `At most ${LIMITS.stopsMax} stops`));
      if (r.errors.stopErrors) {
        const i = r.errors.stopErrors.findIndex(Boolean);
        const code = r.errors.stopErrors[i];
        return showErr(gErr, tr(`第 ${i + 1} 站：`, `Stop ${i + 1}: `) + (code === "badTime" ? tr("建議抵達時間格式不正確", "invalid arrival time") : code === "badStay" ? tr(`停留分鐘要是 ${LIMITS.stayMin} 至 ${LIMITS.stayMax} 的整數`, `stay must be a whole number from ${LIMITS.stayMin} to ${LIMITS.stayMax}`) : tr("不是地圖上的景點", "not a place on the map")));
      }
      save.disabled = true;
      try {
        const t = draft.id ? await auth.request("PUT", `/api/trips/${encodeURIComponent(draft.id)}`, r.body) : await auth.request("POST", "/api/trips", r.body);
        draft = Object.assign(draftFromTrip(t), { share_token: t.share_token, visibility: t.visibility, review_note: t.review_note });
        saveDraft();
        paintButton();
        viewTripEdit(tr("已儲存", "Saved"));
      } catch (err) {
        showErr(gErr, errorText(err));
        save.disabled = false;
      }
    });
    body.append(f);
    if (draft.id && draft.share_token) body.append(shareSection());
    focusTitle();
    if (message) card.querySelector(".acct-ok")?.scrollIntoView?.({ block: "nearest" });
  }

  // 分享：連結、申請公開、刪除
  function shareSection() {
    const sec = el("section", "acct-share");
    sec.append(el("h3", "acct-sub", tr("分享", "Share")));
    const link = shareLink(location.origin, location.pathname, draft.share_token, { en: EN, api: auth.mockEnabled && auth.base !== SITE.api ? auth.base : "" });
    const row = el("div", "acct-linkrow");
    const inp = el("input");
    inp.type = "text";
    inp.readOnly = true;
    inp.value = link;
    inp.setAttribute("aria-label", tr("分享連結", "Share link"));
    inp.addEventListener("focus", () => inp.select());
    const cp = btn("acct-btn primary", tr("複製連結", "Copy link"), async () => toast((await copyText(link)) ? tr("已複製連結", "Link copied") : tr("無法複製，請手動複製", "Copy failed. Please copy it by hand.")));
    row.append(inp, cp);
    sec.append(row);
    sec.append(el("p", "acct-note", draft.visibility === "public"
      ? tr("這個行程已公開，列在公開行程清單中。修改內容並儲存後，會回到「僅連結可見」，需要重新申請公開。", "This trip is public and listed. Saving changes puts it back to link only, and you will need to request publishing again.")
      : tr("拿到連結的人才看得到。這個行程不會列在目錄中，也不會被搜尋引擎收錄。修改內容並儲存後，會回到「僅連結可見」。", "Only people with the link can see it. It is not listed anywhere or indexed by search engines. Saving changes puts it back to link only.")));
    const st = el("p", "acct-vis");
    st.append(el("span", "", tr("目前狀態：", "Status: ")), el("b", "", VIS[draft.visibility] || draft.visibility || ""));
    sec.append(st);
    if (draft.visibility === "rejected" && draft.review_note) sec.append(el("p", "acct-sub-why", tr(`未通過原因：${draft.review_note}`, `Reason: ${draft.review_note}`)));
    const gErr = errBox();
    const acts = el("div", "acct-acts");
    if (draft.visibility === "link" || draft.visibility === "rejected") {
      acts.append(
        btn("acct-btn", tr("申請公開", "Request public listing"), async () => {
          try {
            const t = await auth.request("POST", `/api/trips/${encodeURIComponent(draft.id)}/publish-request`, {});
            draft.visibility = t.visibility;
            draft.review_note = t.review_note;
            saveDraft();
            viewTripEdit(tr("已送出公開申請，審核中", "Request sent. Under review."));
          } catch (e) {
            showErr(gErr, errorText(e));
          }
        })
      );
    } else if (draft.visibility === "pending") sec.append(el("p", "acct-muted", tr("審核中：通過後會列入公開行程清單。", "Under review. Once approved it will be listed publicly.")));
    acts.append(btn("acct-btn danger", tr("刪除這個行程", "Delete this trip"), () => viewTripDelete()));
    sec.append(acts, gErr);
    return sec;
  }
  function viewTripDelete() {
    const t = draft;
    const body = frame(tr("刪除行程", "Delete trip"), backTo(tr("回編輯", "Back"), () => viewTripEdit()));
    body.append(el("p", "acct-warn", tr(`確定要刪除「${t.title}」嗎？分享連結會立刻失效，無法復原。`, `Delete "${t.title}"? Its share link stops working immediately. This cannot be undone.`)));
    const gErr = errBox();
    const acts = el("div", "acct-acts");
    acts.append(
      btn("acct-btn danger", tr("確定刪除", "Yes, delete"), async () => {
        try {
          await auth.request("DELETE", `/api/trips/${encodeURIComponent(t.id)}`);
          draft = null;
          saveDraft();
          paintButton();
          toast(tr("已刪除行程", "Trip deleted"));
          viewTrips();
        } catch (e) {
          showErr(gErr, errorText(e));
        }
      }),
      btn("acct-btn", tr("取消", "Cancel"), () => viewTripEdit())
    );
    body.append(acts, gErr);
    focusTitle();
  }

  // ── 刪除帳號：說明刪哪些、保留哪些，再確認一次 ──
  function viewDelete() {
    const body = frame(tr("刪除帳號", "Delete account"), toMenu);
    body.append(el("p", "acct-warn", tr("刪除後無法復原。", "This cannot be undone.")));
    const del = el("ul", "acct-list-plain");
    for (const t of [
      tr("會刪除：登入狀態（所有裝置都會登出）", "Deleted: your sign-in sessions (all devices are signed out)"),
      tr("會刪除：雲端的收藏", "Deleted: your saved places in the cloud"),
      tr("會刪除：雲端的集章紀錄與到場紀錄", "Deleted: your stamp and check-in records in the cloud"),
      tr("會刪除：所有已儲存的行程，分享連結會立刻失效", "Deleted: all saved trips; their share links stop working immediately"),
      tr("會匿名化：你的顯示名稱與頭像，改為「已刪除的使用者」", "Anonymized: your display name and avatar become “Deleted user”"),
      tr("會保留：你投稿過的景點內容（店名、地址等），但已無法連回你本人", "Kept: the content of places you submitted (name, address, etc.), no longer linked to you"),
      tr("不受影響：這台裝置上的本機收藏、集章與到場紀錄", "Not affected: the saved places, stamps and check-ins stored on this device"),
    ]) del.append(el("li", "", t));
    body.append(del);
    const gErr = errBox();
    const acts = el("div", "acct-acts");
    acts.append(
      btn("acct-btn danger", tr("確定刪除帳號", "Yes, delete my account"), async () => {
        try {
          await auth.deleteAccount();
          draft = null;
          saveDraft();
          hide();
          toast(tr("帳號已刪除", "Account deleted"));
        } catch (e) {
          showErr(gErr, errorText(e));
        }
      }),
      btn("acct-btn", tr("取消", "Cancel"), () => viewMenu())
    );
    body.append(acts, gErr);
    focusTitle();
  }

  // ── 開關與焦點循環 ──
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...box.querySelectorAll("button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex='-1']#acct-title")].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const cur = document.activeElement;
    const next = e.shiftKey ? [...f].reverse().find((x) => cur.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING) : f.find((x) => cur.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!box.contains(cur) || !next) {
      e.preventDefault();
      (e.shiftKey ? f[f.length - 1] : f[0]).focus();
    }
  });
  box.addEventListener("click", (e) => e.target === box && hide());

  function show() {
    if (!box.hidden) return;
    const a = document.activeElement;
    returnFocus = a && a !== document.body ? a : null;
    box.hidden = false;
    if (auth.status === "in") viewMenu();
    else viewLogin();
  }
  function hide() {
    if (box.hidden) return false;
    box.hidden = true;
    seq++;
    card.replaceChildren();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
    return true;
  }
  loginBtn.addEventListener("click", show);

  auth.on(() => {
    paintButton();
    if (auth.status === "off") hide();
    else if (!box.hidden) auth.status === "in" ? viewMenu() : viewLogin();
  });

  return {
    show,
    hide,
    get open() {
      return !box.hidden;
    },
    // 景點卡「加入我的行程」：未登入先請登入；已登入加到目前編輯中的行程
    tripAdd: {
      enabled: () => auth.status === "in" || auth.status === "out",
      add(poiId) {
        if (auth.status !== "in") {
          toast(tr("請先登入，才能建立行程", "Sign in to build a trip"));
          show();
          return;
        }
        if (!draft) draft = newDraft();
        const r = addStop(draft, poiId);
        if (!r.added) {
          toast(tr(`一個行程最多 ${LIMITS.stopsMax} 站`, `A trip can have at most ${LIMITS.stopsMax} stops`));
          return;
        }
        draft = r.draft;
        saveDraft();
        paintButton();
        toast(tr(`已加入「${draft.title}」第 ${draft.stops.length} 站`, `Added as stop ${draft.stops.length} of "${draft.title}"`));
      },
    },
  };
}
