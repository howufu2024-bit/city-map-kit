// 通用內容卡模組：選取項目時，依內容 schema（ctx.data.schema）在桌機左側或手機 bottom sheet 顯示該項目的欄位。
// 欄位整理與節點建立在 content-card-core.js（只用 textContent 與 setAttribute 寫入資料）。
import { registerModule } from "../engine/registry.js";
import { createSheet, isMobile } from "../engine/sheet.js";
import { EN, tr } from "../engine/lang.js";
import { districtName } from "../i18n.js";
import { cardModel, buildCardEl } from "./content-card-core.js";

const CLOSE_PATH = "M6 6l12 12M18 6L6 18";

registerModule({
  id: "content-card",
  onSceneReady(ctx) {
    const svc = ctx.services.get("islands");
    const schema = ctx.data.schema;
    const app = document.getElementById("app");

    const box = document.createElement("aside");
    box.className = "ccard";
    box.id = "ccard";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "false");
    box.setAttribute("aria-labelledby", "ccard-title");
    box.setAttribute("aria-hidden", "true");
    box.inert = true;
    const grip = document.createElement("div");
    grip.className = "sheet-grip";
    grip.setAttribute("aria-hidden", "true");
    const close = document.createElement("button");
    close.type = "button";
    close.className = "ccard-close no-drag";
    const label = tr("關閉內容卡", "Close card");
    close.setAttribute("aria-label", label);
    close.title = label;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", CLOSE_PATH);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "2.6");
    path.setAttribute("stroke-linecap", "round");
    svg.append(path);
    close.append(svg);
    const body = document.createElement("div");
    body.className = "ccard-body";
    box.append(grip, close, body);
    app.append(box);
    const sheet = createSheet(box, { grab: box, start: 1 });

    let current = null;
    close.addEventListener("click", () => svc.clear());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && current !== null) svc.clear();
    });

    function show(id) {
      const item = svc.itemById(id);
      const isl = svc.islandById(svc.islandOfItem(id));
      const model = cardModel(item, schema, { en: EN, islandName: isl ? districtName(isl.name, true) : "" });
      body.replaceChildren(buildCardEl(model, document));
      body.scrollTop = 0;
      current = id;
      box.inert = false;
      box.setAttribute("aria-hidden", "false");
      box.classList.add("open");
      app.classList.add("ccard-open");
      if (isMobile()) sheet.set(1, false);
      body.querySelector("#ccard-title")?.setAttribute("tabindex", "-1");
      body.querySelector("#ccard-title")?.focus({ preventScroll: true });
    }
    function hide() {
      current = null;
      box.classList.remove("open");
      box.setAttribute("aria-hidden", "true");
      box.inert = true;
      app.classList.remove("ccard-open");
      body.replaceChildren();
    }
    svc.on((sel) => (sel.item === null ? hide() : sel.item !== current && show(sel.item)));

    const prev = ctx.exposeDebug;
    ctx.exposeDebug = (base) => ({
      ...(prev ? prev(base) : base),
      card: { open: () => current, rows: () => body.querySelectorAll(".ccard-row").length },
    });
  },
});
