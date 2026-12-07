// 串門子小卡片（設計見 doc/design-chuanmenzi-20261116.md 第三節）：點小島後顯示站名、城市、網址與「這是另一個網站」的說明。
// 三個階段：idle（按鈕「出發串門子」）→ going（交通工具開出畫面，按鈕停用）→ arrived（標題「抵達 XX」、按鈕「進入 XX 的網站」）。
// 對方網站只在使用者按「進入」的當下由呼叫端 window.open，不在動畫結束時自動開（動畫後才開會被瀏覽器當成彈出視窗擋掉）。
// 所有對方提供的文字（站名、城市、網址）一律 textContent，不進 innerHTML。
import { CHUANMENZI } from "./config.js";
import { EN, VISIT_TXT } from "./i18n.js";
import { UI_ICON } from "./icons.js";
import { siteCity, siteName } from "./visit-core.js";

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function createVisitCard({ onClose, onDepart, onEnter }) {
  const app = document.getElementById("app");
  const box = el("aside", "vcard");
  box.id = "vcard";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "false");
  box.setAttribute("aria-label", VISIT_TXT.dialog);
  box.setAttribute("aria-hidden", "true");
  box.inert = true;
  const close = el("button", "card-close");
  close.type = "button";
  close.setAttribute("aria-label", VISIT_TXT.close);
  close.title = VISIT_TXT.close;
  close.innerHTML = UI_ICON.close;
  close.addEventListener("click", () => onClose());
  const body = el("div", "vcard-body");
  box.append(close, body);
  app.appendChild(box);

  let site = null;
  let phase = "idle";
  let kind = "boat";
  let returnTo = null;

  function render() {
    const hadFocus = box.contains(document.activeElement) && document.activeElement !== close;
    const name = siteName(site, EN);
    const city = siteCity(site, EN);
    body.replaceChildren();
    const tag = el("p", "vcard-tag");
    const dot = el("i");
    dot.style.background = site.color || CHUANMENZI.neutral;
    tag.append(dot, document.createTextNode(VISIT_TXT.tag));
    const title = el("h2", "vcard-title", phase === "arrived" ? VISIT_TXT.arrived(name) : name);
    title.id = "vcard-title";
    title.tabIndex = -1;
    body.append(tag, title);
    if (city) body.append(el("p", "vcard-city", city));
    body.append(el("p", "vcard-url", site.url));
    body.append(el("p", "vcard-note", VISIT_TXT.notice));
    const status = el("p", "vcard-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    if (phase === "going") status.textContent = kind === "plane" ? VISIT_TXT.byPlane : VISIT_TXT.byBoat;
    if (phase === "arrived") status.textContent = VISIT_TXT.opensNew;
    body.append(status);
    const go = el("button", "vcard-go");
    go.type = "button";
    if (phase === "idle") {
      go.textContent = VISIT_TXT.depart;
      go.setAttribute("aria-label", VISIT_TXT.departLabel(name));
      go.addEventListener("click", () => onDepart());
    } else if (phase === "going") {
      go.textContent = VISIT_TXT.departing;
      go.disabled = true;
      go.setAttribute("aria-label", VISIT_TXT.departing);
    } else {
      go.textContent = VISIT_TXT.enter(name);
      go.setAttribute("aria-label", VISIT_TXT.enterLabel(name));
      go.addEventListener("click", () => onEnter());
    }
    body.append(go);
    if (hadFocus) (phase === "going" ? title : go).focus({ preventScroll: true });
  }

  return {
    el: box,
    get open() {
      return !!site;
    },
    get phase() {
      return phase;
    },
    // 開卡（或換成另一座島）：回到 idle
    show(s) {
      const wasOpen = !!site;
      site = s;
      phase = "idle";
      if (!wasOpen) {
        const a = document.activeElement;
        returnTo = a && a !== document.body && !box.contains(a) ? a : null;
      }
      render();
      box.classList.add("open");
      app.classList.add("vcard-open");
      box.setAttribute("aria-hidden", "false");
      box.inert = false;
      document.getElementById("vcard-title")?.focus({ preventScroll: true });
    },
    // 切換階段；going 時帶交通工具（"boat" 或 "plane"）
    setPhase(p, k = kind) {
      if (!site) return;
      phase = p;
      kind = k;
      render();
    },
    hide() {
      if (!site) return;
      site = null;
      const hadFocus = box.contains(document.activeElement);
      box.classList.remove("open");
      app.classList.remove("vcard-open");
      box.setAttribute("aria-hidden", "true");
      box.inert = true;
      body.replaceChildren();
      if (hadFocus && returnTo && returnTo.isConnected) returnTo.focus({ preventScroll: true });
      returnTo = null;
    },
  };
}
