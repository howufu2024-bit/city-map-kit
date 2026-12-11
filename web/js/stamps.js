// 集章冊：三個分頁（路線、我的足跡、知識章）與單區答題畫面，同一個對話框內切換。
// 路線與我的足跡是到場集章（visits.js、visits-ui.js）；知識章是 N5 闖關集章（38 格）。
// 玩法：選一區 → 從該區 3 題隨機抽 1 題 → 答對蓋章並顯示解說與來源；答錯可換題再試（三題輪流）。
// 紀錄存 localStorage（store.js 的 readKey、writeKey 已包 try/catch），不可用時仍可玩、只是不保存。純函式見 stamps-core.js。
import { CITY } from "./city.js";
import { QUIZ_FILE, STAMPS, STORAGE_KEYS, STAMP_DISTRICTS, SITE_URL } from "./config.js";
import { EN, districtName, stText as T, stampLabel, vText as V } from "./i18n.js";
import { readKey, writeKey, toast } from "./store.js";
import { emptyBook, parseBook, serializeBook, saveBook, hasStamp, award, stampCount, isCorrect, pickQuestion, sanitizeNick, certDateText, certInfo, canDownloadCert, certFileName, certGrid, standaloneStampSvg, NICK_MAX } from "./stamps-core.js";
import { stampSvg } from "./stamp-art.js";
import { renderRoutesTab, renderRouteDetail, renderFootprints } from "./visits-ui.js";
import { certStops } from "./route-cert-core.js";
import { drawRouteCert, canvasBlob, downloadBlob, canShareBlob, shareBlob } from "./route-cert.js";
import { visitDateText } from "./visits-core.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CERT_FONT = `"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", "Heiti TC", sans-serif`;

const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : null);
const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

export function createStamps({ onShowPoi = () => {}, visits = null, getSeed = () => null } = {}) {
  // 登入同步（auth.js）：新蓋章時通知；整冊讀寫由 getBook、setBook 提供
  let onAward = () => {};
  const app = document.getElementById("app");
  const valid = new Set(STAMP_DISTRICTS);
  const colorOf = (name) => STAMPS.palette[STAMP_DISTRICTS.indexOf(name) % STAMPS.palette.length];

  // ── 紀錄 ──
  let book = emptyBook();
  {
    const raw = readKey(STORAGE_KEYS.stamps);
    if (raw) {
      const r = parseBook(raw, valid);
      book = r.book;
      if (r.migrated) writeKey(STORAGE_KEYS.stamps, serializeBook(book));
    }
  }
  // 能不能存：寫入再刪除一個探測鍵；不能存時對話框顯示提示
  const probeKey = `${STORAGE_KEYS.stamps}.probe`;
  const storageOk = writeKey(probeKey, "1") && (writeKey(probeKey, null), true);
  const save = () => saveBook(book, STORAGE_KEYS.stamps, writeKey);

  // ── 題庫（第一次開啟時才載入） ──
  let quizP = null;
  // features.quiz 為 false 的城市：不載 quiz.json、沒有知識章分頁
  const QUIZ_ON = !!CITY.features?.quiz;
  const loadQuiz = () =>
    (quizP ??= (QUIZ_ON ? fetch(QUIZ_FILE) : Promise.reject(new Error("quiz off")))
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => (j?.districts ? j.districts : null))
      .catch(() => null));

  // ── 證書：canvas 繪製成 PNG 下載；暱稱只留在這個分頁的記憶體，不存 localStorage、不上傳 ──
  let nick = "";
  const loadImg = (src) =>
    new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error("image"));
      im.src = src;
    });
  async function drawCert(info, name) {
    const W = 1200;
    const H = 1600;
    const cv = document.createElement("canvas");
    cv.width = W;
    cv.height = H;
    const g = cv.getContext("2d");
    if (!g) throw new Error("canvas");
    const full = info.full;
    // 底與外框：一般為粉橘雙線，集滿為金色漸層框加四角星
    g.fillStyle = full ? "#fff6dc" : "#fffaf2";
    g.fillRect(0, 0, W, H);
    const frame = g.createLinearGradient(0, 0, W, H);
    if (full) {
      frame.addColorStop(0, "#f7d774");
      frame.addColorStop(0.5, "#b8861b");
      frame.addColorStop(1, "#f3c65e");
    } else {
      frame.addColorStop(0, "#ff8fab");
      frame.addColorStop(1, "#ffb26b");
    }
    g.strokeStyle = frame;
    g.lineWidth = full ? 26 : 14;
    g.strokeRect(36, 36, W - 72, H - 72);
    g.lineWidth = full ? 6 : 4;
    g.strokeRect(full ? 76 : 62, full ? 76 : 62, W - (full ? 152 : 124), H - (full ? 152 : 124));
    if (full) {
      g.fillStyle = frame;
      for (const [x, y] of [[96, 96], [W - 96, 96], [96, H - 96], [W - 96, H - 96]]) {
        g.beginPath();
        for (let k = 0; k < 10; k++) {
          const r = k % 2 ? 14 : 34;
          const a = (Math.PI / 5) * k - Math.PI / 2;
          g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
        }
        g.closePath();
        g.fill();
      }
    }
    const ink = "#4a3b35";
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillStyle = full ? "#8a5a00" : "#d9577a";
    g.font = `900 64px ${CERT_FONT}`;
    g.fillText(T("certTitle"), W / 2, 190);
    if (full) {
      const gold = g.createLinearGradient(300, 230, 900, 330);
      gold.addColorStop(0, "#f3c65e");
      gold.addColorStop(0.5, "#b8861b");
      gold.addColorStop(1, "#f3c65e");
      g.fillStyle = gold;
      g.font = `900 ${EN ? 76 : 128}px ${CERT_FONT}`;
      g.fillText(T("certTitleFull"), W / 2, 335);
    }
    let y = full ? 420 : 300;
    if (name) {
      g.fillStyle = ink;
      const line = T("certName", { name });
      let px = 46;
      g.font = `800 ${px}px ${CERT_FONT}`;
      while (g.measureText(line).width > W - 240 && px > 24) g.font = `800 ${--px}px ${CERT_FONT}`;
      g.fillText(line, W / 2, y);
      y += 30;
    }
    y += 50;
    g.fillStyle = ink;
    g.font = `900 56px ${CERT_FONT}`;
    g.fillText(T("certProgress", { n: info.n, total: info.total }), W / 2, y);
    // 章：只畫已集的，版面由 certGrid 算
    const top = y + 40;
    const box = { x: 130, y: top, w: W - 260, h: H - 250 - top };
    const grid = certGrid(info.n, box, 14, info.n <= 6 ? 230 : info.n <= 15 ? 190 : 170);
    const imgs = await Promise.all(
      info.names.map((d) => loadImg("data:image/svg+xml;charset=utf-8," + encodeURIComponent(standaloneStampSvg(stampSvg(d, stampLabel(d)), colorOf(d), 200))).catch(() => null))
    );
    info.names.forEach((_, i) => {
      const c = grid.cells[i];
      if (imgs[i]) g.drawImage(imgs[i], c.x, c.y, grid.size, grid.size);
    });
    // 日期、站名、網址
    g.fillStyle = "#6d5a50";
    g.font = `700 34px ${CERT_FONT}`;
    g.fillText(T("certDate", { date: certDateText(Date.now()) }), W / 2, H - 180);
    g.fillStyle = full ? "#8a5a00" : "#d9577a";
    g.font = `900 40px ${CERT_FONT}`;
    g.fillText(T("certSite"), W / 2, H - 128);
    g.fillStyle = "#6d5a50";
    g.font = `700 30px ${CERT_FONT}`;
    g.fillText(SITE_URL, W / 2, H - 88);
    return cv;
  }
  async function downloadCert() {
    const info = certInfo(book, STAMP_DISTRICTS, STAMPS.total);
    if (!canDownloadCert(info)) return;
    try {
      const cv = await drawCert(info, nick);
      const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
      if (!blob) throw new Error("blob");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = certFileName(info);
      a.rel = "noopener";
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast(T("certDone"));
    } catch {
      toast(T("certFail"));
    }
  }

  // ── 對話框 ──
  const box = el("div", "stamps");
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "stamps-title");
  const card = el("div", "stamps-card");
  box.append(card);
  app.append(box);
  let returnTo = null;
  let view = { name: "book" };
  let tab = "routes"; // routes、foot、quiz
  const sessions = new Map(); // 區名 → 該區本次已抽過的題目 id（三題輪流）

  const stampEl = (name, got, cls = "") => {
    const s = el("span", `stamp ${got ? "got" : "none"} ${cls}`);
    if (got) s.style.setProperty("--sc", colorOf(name));
    s.innerHTML = stampSvg(name, stampLabel(name));
    return s;
  };
  const focusTitle = () => card.querySelector("#stamps-title")?.focus({ preventScroll: true });
  const closeBtn = () => {
    const b = el("button", "stamps-x", "×");
    b.type = "button";
    b.dataset.act = "close";
    b.setAttribute("aria-label", T("close"));
    b.addEventListener("click", hide);
    return b;
  };

  // 集章冊
  const TABS = visits ? ["routes", "foot", ...(QUIZ_ON ? ["quiz"] : [])] : QUIZ_ON ? ["quiz"] : [];
  const TAB_TEXT = { routes: () => V("tabRoutes"), foot: () => V("tabFoot"), quiz: () => V("tabQuiz") };
  function tabBar() {
    const bar = el("div", "stamps-tabs");
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", V("tabs"));
    const pick = (id) => {
      tab = id;
      renderBook();
      card.querySelector(`#stamps-tab-${id}`)?.focus({ preventScroll: true });
    };
    for (const id of TABS) {
      const b = el("button", `stamps-tab${tab === id ? " on" : ""}`, TAB_TEXT[id]());
      b.type = "button";
      b.id = `stamps-tab-${id}`;
      b.dataset.tab = id;
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(tab === id));
      b.tabIndex = tab === id ? 0 : -1;
      b.addEventListener("click", () => pick(id));
      b.addEventListener("keydown", (e) => {
        const i = TABS.indexOf(id);
        const j = e.key === "ArrowRight" ? (i + 1) % TABS.length : e.key === "ArrowLeft" ? (i - 1 + TABS.length) % TABS.length : e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : -1;
        if (j < 0) return;
        e.preventDefault();
        pick(TABS[j]);
      });
      bar.append(b);
    }
    return bar;
  }
  const vctx = () => ({
    visits,
    getSeed,
    onOpenRoute: (id) => renderRoute(id),
    onCert: (id) => renderRouteCert(id),
    onBack: () => {
      renderBook();
      card.querySelector("#stamps-tab-routes")?.focus({ preventScroll: true });
    },
    onShowPoi: (id) => {
      hide();
      onShowPoi(id);
    },
  });
  // 路線詳情（路線分頁內的下一層）
  function renderRoute(id) {
    const route = visits?.routeById(id);
    if (!route) return renderBook();
    tab = "routes";
    view = { name: "route", id };
    card.replaceChildren();
    const head = el("header", "stamps-head");
    const h = el("h2", "", T("title"));
    h.id = "stamps-title";
    h.tabIndex = -1;
    head.append(h, closeBtn());
    card.append(head, tabBar());
    if (!visits.saved) card.append(el("p", "stamps-warn", V("noSave")));
    const pane = el("div", "stamps-pane");
    pane.setAttribute("role", "tabpanel");
    pane.setAttribute("aria-labelledby", "stamps-tab-routes");
    card.append(pane);
    renderRouteDetail(pane, route, vctx());
    card.querySelector("#vr-title")?.focus({ preventScroll: true });
  }
  // 路線證書畫面：預覽、暱稱、下載與分享。暱稱沿用知識章證書的記憶體變數 nick，不存、不傳
  let certSeq = 0;
  let previewUrl = null;
  const dropPreview = () => {
    certSeq++;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null;
  };
  function renderRouteCert(id) {
    const route = visits?.routeById(id);
    if (!route || visits.data.routes[id] === undefined) return renderRoute(id);
    dropPreview();
    tab = "routes";
    view = { name: "cert", id };
    card.replaceChildren();
    const seed = getSeed();
    const nm = (x) => {
      const d = seed?.get(x);
      return d ? (EN ? d.name_en || d.name : d.name) : x;
    };
    const rName = EN ? route.name_en || route.name : route.name;
    const stops = certStops(route, (x) => visits.get(x), nm, (x) => seed?.get(x)?.category ?? "");
    const doneAt = visits.data.routes[id];
    const head = el("header", "stamps-head");
    const back = el("button", "stamps-back", `‹ ${V("rcBack")}`);
    back.type = "button";
    back.dataset.act = "cert-back";
    back.addEventListener("click", () => {
      dropPreview();
      renderRoute(id);
    });
    head.append(back, closeBtn());
    const h = el("h2", "stamps-title2", V("rcHeading", { name: rName }));
    h.id = "stamps-title";
    h.tabIndex = -1;
    card.append(head, h);
    if (!stops.length) {
      card.append(el("p", "stamps-warn", V("rcNoStamps")));
      focusTitle();
      return;
    }
    const fig = el("div", "rc-preview");
    const img = el("img");
    img.width = 1080;
    img.height = 1350;
    img.alt = V("rcPreviewAlt", { name: rName, date: visitDateText(doneAt), n: stops.length });
    img.hidden = true;
    const wait = el("p", "stamps-muted", V("rcDrawing"));
    fig.append(wait, img);
    const box2 = el("div", "stamps-cert");
    const nickLab = el("label", "stamps-nick");
    nickLab.append(el("span", "", V("rcNick")));
    const nickIn = el("input");
    nickIn.type = "text";
    nickIn.id = "rc-nick";
    nickIn.maxLength = NICK_MAX;
    nickIn.autocomplete = "off";
    nickIn.spellcheck = false;
    nickIn.value = nick;
    nickIn.setAttribute("aria-describedby", "rc-nick-hint");
    nickLab.append(nickIn);
    const dl = el("button", "stamps-btn primary", V("rcDownload"));
    dl.type = "button";
    dl.dataset.act = "rc-download";
    dl.disabled = true;
    dl.setAttribute("aria-label", V("rcDownloadLabel"));
    const sh = el("button", "stamps-btn", V("rcShare"));
    sh.type = "button";
    sh.dataset.act = "rc-share";
    sh.hidden = true;
    sh.setAttribute("aria-label", V("rcShareLabel"));
    const hint = el("p", "stamps-nick-hint", V("rcNickHint"));
    hint.id = "rc-nick-hint";
    box2.append(nickLab, dl, sh, hint);
    card.append(fig, box2);
    focusTitle();

    let blob = null;
    let timer = 0;
    async function refresh() {
      const my = ++certSeq;
      dl.disabled = true;
      sh.hidden = true;
      blob = null;
      try {
        const cv = await drawRouteCert({ name: rName, color: route.color, doneAt, stops, total: route.pois.length, nick });
        const b = await canvasBlob(cv);
        if (!b) throw new Error("blob");
        if (my !== certSeq) return;
        blob = b;
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = URL.createObjectURL(b);
        img.src = previewUrl;
        img.hidden = false;
        wait.hidden = true;
        dl.disabled = false;
        sh.hidden = !canShareBlob(b, id);
      } catch {
        if (my !== certSeq) return;
        wait.hidden = false;
        wait.textContent = T("certFail");
      }
    }
    nickIn.addEventListener("input", () => {
      nick = sanitizeNick(nickIn.value);
      clearTimeout(timer);
      timer = setTimeout(refresh, 300);
    });
    nickIn.addEventListener("blur", () => {
      nickIn.value = nick = sanitizeNick(nickIn.value);
    });
    dl.addEventListener("click", () => {
      if (!blob) return;
      downloadBlob(blob, id);
      toast(T("certDone"));
    });
    sh.addEventListener("click", async () => {
      if (!blob) return;
      try {
        await shareBlob(blob, id, V("rcShareTitle", { name: rName }), V("rcShareText", { name: rName, url: SITE_URL }));
      } catch {
        toast(V("rcShareFail"));
      }
    });
    refresh();
  }
  function renderBook(confirmClear = false) {
    view = { name: "book" };
    card.replaceChildren();
    const head = el("header", "stamps-head");
    const h = el("h2", "", T("title"));
    h.id = "stamps-title";
    h.tabIndex = -1;
    const n = stampCount(book, STAMP_DISTRICTS);
    let countText = T("count", { n, total: STAMPS.total });
    if (visits && tab === "routes") countText = V("routesCount", { n: visits.routes.filter((r) => visits.state(r).earned).length, total: visits.routes.length });
    else if (visits && tab === "foot") countText = V("footCount", { n: Object.keys(visits.data.visits).filter((id) => !getSeed() || getSeed().has(id)).length });
    const cnt = el("p", "stamps-count", countText);
    cnt.setAttribute("aria-live", "polite");
    head.append(h, cnt, closeBtn());
    card.append(head);
    if (visits) card.append(tabBar());
    if (visits && tab !== "quiz") {
      if (!visits.saved) card.append(el("p", "stamps-warn", V("noSave")));
      const pane = el("div", "stamps-pane");
      pane.setAttribute("role", "tabpanel");
      pane.setAttribute("aria-labelledby", `stamps-tab-${tab}`);
      card.append(pane);
      if (tab === "routes") renderRoutesTab(pane, vctx());
      else renderFootprints(pane, vctx());
      return;
    }
    card.append(el("p", "stamps-hint", T("hint")));
    if (!storageOk) card.append(el("p", "stamps-warn", T("noSave")));
    const grid = el("div", "stamps-grid");
    for (const name of STAMP_DISTRICTS) {
      const got = hasStamp(book, name);
      const b = el("button", `stamp-cell ${got ? "got" : "none"}`);
      b.type = "button";
      b.dataset.district = name;
      b.setAttribute("aria-label", T(got ? "cellGot" : "cellNone", { name: districtName(name, true) }));
      b.append(stampEl(name, got));
      b.addEventListener("click", () => renderChallenge(name, false));
      grid.append(b);
    }
    card.append(grid);
    // 證書：有 1 章以上才能下載；暱稱選填，最長 NICK_MAX 字，只畫在證書上
    const certBox = el("div", "stamps-cert");
    const nickLab = el("label", "stamps-nick");
    nickLab.append(el("span", "", T("certNick")));
    const nickIn = el("input");
    nickIn.type = "text";
    nickIn.id = "stamps-nick";
    nickIn.maxLength = NICK_MAX;
    nickIn.autocomplete = "off";
    nickIn.spellcheck = false;
    nickIn.value = nick;
    nickIn.setAttribute("aria-describedby", "stamps-nick-hint");
    nickIn.addEventListener("input", () => {
      nick = sanitizeNick(nickIn.value);
    });
    nickLab.append(nickIn);
    const dl = el("button", "stamps-btn primary", T("certBtn"));
    dl.type = "button";
    dl.dataset.act = "cert";
    dl.disabled = !canDownloadCert({ n });
    dl.setAttribute("aria-label", T("certBtnLabel"));
    dl.addEventListener("click", () => {
      nickIn.value = nick = sanitizeNick(nickIn.value);
      downloadCert();
    });
    const hintId = el("p", "stamps-nick-hint", n > 0 ? T("certNickHint") : T("certNeed"));
    hintId.id = "stamps-nick-hint";
    certBox.append(nickLab, dl, hintId);
    card.append(certBox);
    const foot = el("footer", "stamps-foot");
    if (confirmClear) {
      const ask = el("p", "stamps-ask", T("clearAsk"));
      ask.setAttribute("role", "alert");
      const yes = el("button", "stamps-btn danger", T("clearYes"));
      const no = el("button", "stamps-btn", T("clearNo"));
      yes.type = "button";
      no.type = "button";
      yes.dataset.act = "clear-yes";
      no.dataset.act = "clear-no";
      yes.addEventListener("click", () => {
        book = emptyBook();
        save();
        sessions.clear();
        renderBook();
        toast(T("cleared"));
        focusTitle();
      });
      no.addEventListener("click", () => {
        renderBook();
        card.querySelector('[data-act="clear"]')?.focus();
      });
      foot.append(ask, yes, no);
    } else {
      const clr = el("button", "stamps-btn quiet", T("clear"));
      clr.type = "button";
      clr.dataset.act = "clear";
      clr.disabled = n === 0;
      clr.addEventListener("click", () => {
        renderBook(true);
        card.querySelector('[data-act="clear-no"]')?.focus();
      });
      foot.append(clr);
    }
    card.append(foot);
  }

  // 單區答題。replay 為 true 時略過「已蓋章回顧」直接抽新題
  async function renderChallenge(name, replay) {
    tab = "quiz";
    view = { name: "challenge", district: name };
    card.replaceChildren();
    const got = hasStamp(book, name);
    const head = el("header", "stamps-head");
    const back = el("button", "stamps-back", `‹ ${T("back")}`);
    back.type = "button";
    back.dataset.act = "back";
    back.addEventListener("click", () => {
      renderBook();
      focusTitle();
    });
    head.append(back, closeBtn());
    const h = el("h2", "stamps-title2", T("challenge", { name: districtName(name, true) }));
    h.id = "stamps-title";
    h.tabIndex = -1;
    const top = el("div", "stamps-top");
    top.append(stampEl(name, got, "big"), h);
    card.append(head, top);
    const body = el("div", "stamps-body");
    card.append(body);
    focusTitle();
    body.append(el("p", "stamps-muted", T("loading")));
    const quiz = await loadQuiz();
    if (view.district !== name || view.name !== "challenge") return;
    const qs = quiz?.[name]?.questions;
    body.replaceChildren();
    if (!qs?.length) {
      body.append(el("p", "stamps-warn", T("loadFail")));
      return;
    }
    if (got && !replay) {
      const q0 = qs.find((x) => x.id === book.stamps[name].q);
      if (q0) {
        showQuestion(body, name, q0, true);
      } else {
        body.append(el("p", "stamps-right", T("got")), againButton(name));
      }
      return;
    }
    const r = pickQuestion(qs, sessions.get(name) ?? [], Math.random);
    sessions.set(name, r.tried);
    showQuestion(body, name, r.q, false);
  }

  function againButton(name) {
    const b = el("button", "stamps-btn", T("replay"));
    b.type = "button";
    b.dataset.act = "replay";
    b.addEventListener("click", () => renderChallenge(name, true));
    return b;
  }

  // 題目與選項；solved 為 true 時直接顯示解說（回顧已蓋章的題目）
  function showQuestion(body, name, q, solved) {
    const wrap = el("div", "stamps-q");
    wrap.dataset.qid = q.id;
    const opts = EN ? q.options_en : q.options;
    const qEl = el("p", "stamps-qtext", EN ? q.q_en : q.q);
    qEl.id = "stamps-qtext";
    const list = el("div", "stamps-opts");
    list.setAttribute("role", "group");
    list.setAttribute("aria-labelledby", "stamps-qtext");
    const msg = el("div", "stamps-msg");
    msg.setAttribute("aria-live", "polite");
    const btns = opts.map((o, i) => {
      const b = el("button", "stamps-opt", o);
      b.type = "button";
      b.dataset.i = String(i);
      list.append(b);
      return b;
    });
    wrap.append(qEl, list, msg);
    body.append(wrap);

    const reveal = (headline) => {
      msg.replaceChildren(el("p", "stamps-right", headline));
      const ex = el("div", "stamps-explain");
      ex.append(el("h3", "", T("explain")), el("p", "", EN ? q.explain_en : q.explain));
      const src = el("div", "stamps-src");
      src.append(el("h3", "", T("sources")));
      const ul = el("ul");
      for (const u of q.sources || []) {
        const href = safeUrl(u);
        if (!href) continue;
        const a = el("a", "", host(href));
        a.href = href;
        a.target = "_blank";
        a.rel = "noopener";
        const li = el("li");
        li.append(a);
        ul.append(li);
      }
      src.append(ul);
      const acts = el("div", "stamps-acts");
      if (q.poi) {
        const p = el("button", "stamps-btn", T("showPoi"));
        p.type = "button";
        p.dataset.act = "poi";
        p.addEventListener("click", () => {
          hide();
          onShowPoi(q.poi);
        });
        acts.append(p);
      }
      acts.append(againButton(name));
      msg.append(ex, src, acts);
    };
    const mark = (i, ok) => {
      btns[i].classList.add(ok ? "right" : "wrong");
      btns[i].setAttribute("aria-label", `${opts[i]} ${ok ? (EN ? "(correct)" : "（正解）") : EN ? "(wrong)" : "（錯誤）"}`);
    };
    if (solved) {
      btns.forEach((b) => (b.disabled = true));
      mark(q.answer, true);
      reveal(T("got"));
      return;
    }
    btns.forEach((b, i) =>
      b.addEventListener("click", () => {
        if (isCorrect(q, i)) {
          btns.forEach((x) => (x.disabled = true));
          mark(i, true);
          book = award(book, name, q.id, Date.now());
          save();
          onAward(name, book.stamps[name]);
          const big = card.querySelector(".stamp.big");
          if (big) {
            big.classList.remove("none");
            big.classList.add("got", "pop");
            big.style.setProperty("--sc", colorOf(name));
          }
          reveal(T("right"));
        } else {
          // 答錯就鎖住整題，只能換一題再試（不能靠刪去法在同一題拿章）
          btns.forEach((x) => (x.disabled = true));
          mark(i, false);
          msg.replaceChildren(el("p", "stamps-wrong", T("wrong")));
          const next = el("button", "stamps-btn primary", T("another"));
          next.type = "button";
          next.dataset.act = "another";
          next.addEventListener("click", () => renderChallenge(name, true));
          msg.append(next);
          next.focus({ preventScroll: true });
        }
      })
    );
  }

  // Tab 焦點循環（對話框內）：依 DOM 順序找下一個、上一個可聚焦元素，到頭尾時繞回另一端（標題本身 tabindex -1 也算在順序內）
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...box.querySelectorAll("button:not([disabled]), a[href], input:not([disabled])")].filter((x) => x.offsetParent !== null);
    if (!f.length) return;
    const cur = document.activeElement;
    const FOLLOW = Node.DOCUMENT_POSITION_FOLLOWING;
    const next = e.shiftKey ? [...f].reverse().find((x) => cur.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_PRECEDING) : f.find((x) => cur.compareDocumentPosition(x) & FOLLOW);
    if (!box.contains(cur) || !next) {
      e.preventDefault();
      (e.shiftKey ? f[f.length - 1] : f[0]).focus();
    }
  });
  box.addEventListener("click", (e) => e.target === box && hide());

  // show()：集章冊（預設「路線」分頁）；show("某區")：該區答題；show({ route: id })：路線詳情；show({ tab: "foot" })：指定分頁
  function show(arg = null) {
    const district = typeof arg === "string" ? arg : null;
    const routeId = arg && typeof arg === "object" ? arg.route : null;
    const certId = arg && typeof arg === "object" ? arg.cert : null;
    const wantTab = arg && typeof arg === "object" && TABS.includes(arg.tab) ? arg.tab : null;
    const go = () => {
      if (district && valid.has(district)) renderChallenge(district, false);
      else if (certId && visits?.routeById(certId)) renderRouteCert(certId);
      else if (routeId && visits?.routeById(routeId)) renderRoute(routeId);
      else {
        if (wantTab) tab = wantTab;
        renderBook();
        focusTitle();
      }
    };
    if (!box.hidden) {
      if (district || routeId || certId || wantTab) go();
      return;
    }
    const a = document.activeElement;
    returnTo = a && a !== document.body ? a : null;
    box.hidden = false;
    if (!(district && valid.has(district)) && !routeId && !certId && !wantTab) tab = visits ? "routes" : "quiz"; // quiz 關閉時 visits 必有值（travel.js 一律建立）
    go();
  }
  function hide() {
    if (box.hidden) return false;
    dropPreview();
    box.hidden = true;
    card.replaceChildren();
    if (returnTo?.isConnected) returnTo.focus({ preventScroll: true });
    returnTo = null;
    return true;
  }

  // 到場蓋章後：集章冊開著且停在路線或足跡頁時重畫，進度即時更新
  visits?.on(() => {
    if (box.hidden) return;
    if (view.name === "route") renderRoute(view.id);
    else if (view.name === "book" && tab !== "quiz") {
      const keep = card.scrollTop;
      renderBook();
      card.scrollTop = keep;
    }
  });

  return {
    show,
    hide,
    get open() {
      return !box.hidden;
    },
    get count() {
      return stampCount(book, STAMP_DISTRICTS);
    },
    has: (name) => hasStamp(book, name),
    getBook: () => book,
    // 以合併後的集章冊取代本機紀錄；集章冊開著時重畫
    setBook(next) {
      book = next;
      save();
      if (!box.hidden && view.name === "book") renderBook();
    },
    setOnAward(fn) {
      onAward = fn;
    },
    openRoute: (id) => show({ route: id }),
    openRouteCert: (id) => show({ cert: id }),
  };
}
